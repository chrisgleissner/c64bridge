import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import fs from "node:fs";
import { startViceMockServer } from "../src/vice/mockServer.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";

// Observed Display Get of x64sc 3.10 PAL (the READY screen): header values and the rectangles in the buffer.
const recorded = JSON.parse(fs.readFileSync(new URL("./fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json", import.meta.url), "utf8")).display;

// HARD06 VICE-6: a VICE frame is cropped to the inner area VICE reports, so its size does not
// depend on what the screen shows (a black border used to change it). VICE-8: only an empty frame
// is retried; a monitor error is reported at once.

function viceClient(displayGet) {
  const backend = Object.create(ViceBackend.prototype);
  let calls = 0;
  backend.withMonitor = async (fn) => fn({ displayGet: async () => { calls += 1; return displayGet(calls); } });
  Object.defineProperty(backend, "type", { value: "vice" });
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  return { client, calls: () => calls };
}

/** A 10 x 6 canvas, inner area 4 x 2 at (3, 2); `fill` is the colour of every pixel. */
function snapshot(fill) {
  return { debugWidth: 10, debugHeight: 6, offsetX: 3, offsetY: 2, innerWidth: 4, innerHeight: 2, bitsPerPixel: 8, pixels: new Uint8Array(60).fill(fill) };
}

test("frames of different content have the size of the inner area", async () => {
  for (const fill of [0, 6]) {
    const { client } = viceClient(() => snapshot(fill));
    const { frames, warnings } = await client.captureFrames({ count: 1 });
    assert.equal(frames[0].width, 4);
    assert.equal(frames[0].height, 2);
    assert.equal(warnings, undefined);
  }
});

test("includeBorder returns the whole canvas", async () => {
  const { client } = viceClient(() => snapshot(0));
  const { frames } = await client.captureFrames({ count: 1, includeBorder: true });
  assert.equal(frames[0].width, 10);
  assert.equal(frames[0].height, 6);
});

test("several frames of a stopped CPU come with a warning that they are one picture", async () => {
  const { client } = viceClient(() => snapshot(1));
  const backend = await client.facadePromise;
  backend.isCpuStopped = () => true;
  assert.ok((await client.captureFrames({ count: 2 })).warnings[0].includes("CPU is stopped"));
  assert.equal((await client.captureFrames({ count: 1 })).warnings, undefined);
});

test("a stop during the capture is reported", async () => {
  let stopped = false;
  const { client } = viceClient((call) => { stopped = call > 1; return snapshot(1); });
  const backend = await client.facadePromise;
  backend.isCpuStopped = () => stopped;
  backend.debugSessionOpen = () => true; // the checkpoint that stops the CPU
  const { frames, warnings } = await client.captureFrames({ count: 3 });
  assert.match(warnings[0], /not consecutive video frames: a debugger checkpoint is set/);
  assert.ok(warnings[1].includes("after the stop"));
  assert.deepEqual(frames.map((frame) => frame.frameNumber), [null, null, null]);
});

/** A monitor whose raster stops once for each condition that is armed; the picture shows how often it reached line 13. */
function steppingMonitor({ jammed = false } = {}) {
  let handler = () => {};
  let condition = "";
  let videoFrame = 0;
  const live = new Set();
  const monitor = {
    live, cpuRunning: false,
    setUnsolicitedHandler(fn) { handler = fn; },
    decodeCheckpoint: () => ({ id: 1, hit: true }),
    async checkpointCreate() { live.add(1); return { id: 1 }; },
    async checkpointDelete(id) { live.delete(id); },
    async checkpointSetCondition(_id, expression) { condition = expression; },
    async exitMonitor() {
      monitor.cpuRunning = true;
      if (jammed || live.size === 0) return;
      setImmediate(() => {
        monitor.cpuRunning = false;
        if (condition === "RL >= $000D") videoFrame += 1;
        handler(0x11, Buffer.alloc(1));
        handler(0x62, Buffer.alloc(2));
      });
    },
    async displayGet() { return snapshot(videoFrame); },
  };
  return monitor;
}

test("[A:TOOL-696c] several frames of a running CPU are consecutive and numbered, and the capture leaves the CPU running", async () => {
  const { client } = viceClient(() => snapshot(0));
  const backend = await client.facadePromise;
  const monitor = steppingMonitor();
  backend.isCpuStopped = () => false;
  backend.debugSessionOpen = () => false;
  backend.withExclusiveMonitor = (fn) => fn(monitor);
  const { frames, warnings } = await client.captureFrames({ count: 4 });
  assert.deepEqual(frames.map((frame) => frame.pixels[0]), [1, 2, 3, 4]);
  assert.deepEqual(frames.map((frame) => frame.frameNumber), [0, 1, 2, 3]);
  assert.equal(warnings, undefined);
  assert.equal(monitor.live.size, 0);
  assert.equal(monitor.cpuRunning, true);
  await assert.rejects(() => client.captureFrames({ count: 4, signal: AbortSignal.abort(new Error("cancelled")) }), /cancelled/);
});

test("a jammed CPU is captured without steps, and the result says so", async () => {
  const { client } = viceClient(() => snapshot(3));
  const backend = await client.facadePromise;
  const monitor = steppingMonitor({ jammed: true });
  backend.isCpuStopped = () => false;
  backend.debugSessionOpen = () => false;
  backend.withExclusiveMonitor = (fn) => fn(monitor);
  const { frames, warnings } = await client.captureFrames({ count: 2 });
  assert.deepEqual(frames.map((frame) => frame.frameNumber), [null, null]);
  assert.match(warnings[0], /executed no instruction for 5 s/);
  assert.equal(monitor.live.size, 0);
});

test("a monitor error is not retried", async () => {
  const { client, calls } = viceClient(() => { throw new Error("VICE session lost: connection reset"); });
  const started = Date.now();
  await assert.rejects(() => client.captureFrames({ count: 1 }), /session lost/);
  assert.equal(calls(), 1);
  assert.ok(Date.now() - started < 500);
});

test("an empty frame is retried until VICE renders one", async () => {
  const { client, calls } = viceClient((call) => (call < 2 ? { ...snapshot(0), pixels: new Uint8Array(0) } : snapshot(1)));
  const { frames } = await client.captureFrames({ count: 1 });
  assert.equal(frames[0].width, 4);
  assert.equal(calls(), 2);
});

test("an inner area outside the canvas returns the whole canvas with a warning", async () => {
  const { client } = viceClient(() => ({ ...snapshot(1), offsetX: 8, innerWidth: 4 }));
  const { frames, warnings } = await client.captureFrames({ count: 1 });
  assert.equal(frames[0].width, 10);
  assert.equal(frames[0].height, 6);
  assert.equal(warnings?.length, 1);
  assert.match(warnings[0], /inner screen area \(4 x 2 at 8,2\) outside its 10 x 6 canvas/);
});

test("a backend switch during the capture does not change the backend it reads", async () => {
  const { client, calls } = viceClient(() => snapshot(1));
  const vice = client.facadePromise;
  let reads = 0;
  Object.defineProperty(client, "facadePromise", {
    configurable: true,
    get: () => (reads++ === 0 ? vice : Promise.resolve({ type: "c64u" })),
  });
  const { backend, frames } = await client.captureFrames({ count: 1 });
  assert.equal(backend, "vice");
  assert.equal(frames[0].width, 4);
  assert.equal(calls(), 1);
});

/** A canvas laid out like the recorded Display Get: border colour in the displayed area, background colour in its rectangle, 0 elsewhere. */
function recordedSnapshot() {
  const { DW, DH, XO, YO, IW, IH, BP, displayedArea: area, backgroundRect: bg, borderColor, backgroundColor } = recorded;
  const pixels = new Uint8Array(DW * DH);
  const inside = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
  for (let y = 0; y < DH; y += 1) for (let x = 0; x < DW; x += 1) pixels[y * DW + x] = inside(bg, x, y) ? backgroundColor : inside(area, x, y) ? borderColor : 0;
  return { debugWidth: DW, debugHeight: DH, offsetX: XO, offsetY: YO, innerWidth: IW, innerHeight: IH, bitsPerPixel: BP, pixels };
}

knowledgeTest(["MON-136"], "the default crop of an x64sc PAL frame is the 320 x 200 background rectangle, which starts one row above YO", async () => {
  const { client } = viceClient(() => recordedSnapshot());
  const { frames, warnings } = await client.captureFrames({ count: 1 });
  assert.deepEqual([frames[0].width, frames[0].height], [recorded.IW, recorded.IH]);
  assert.ok(frames[0].pixels.every((p) => p === recorded.backgroundColor), "no border row and no row of the background is missing");
  assert.equal(warnings, undefined);
});

knowledgeTest(["MON-137"], "area displayed returns the 384 x 272 displayed area, the size of the C64U stream", async () => {
  const { client } = viceClient(() => recordedSnapshot());
  const { frames, warnings } = await client.captureFrames({ count: 1, area: "displayed" });
  const { w, h } = recorded.displayedArea;
  assert.deepEqual([frames[0].width, frames[0].height], [w, h]);
  const px = (x, y) => frames[0].pixels[y * w + x];
  assert.equal(px(0, 0), recorded.borderColor);
  assert.equal(px(w - 1, h - 1), recorded.borderColor);
  assert.equal(px(recorded.backgroundRect.x - recorded.displayedArea.x, recorded.backgroundRect.y - recorded.displayedArea.y), recorded.backgroundColor);
  assert.equal(px(recorded.backgroundRect.x - recorded.displayedArea.x - 1, recorded.backgroundRect.y - recorded.displayedArea.y), recorded.borderColor);
  assert.ok(!frames[0].pixels.includes(0) || recorded.borderColor === 0, "no pixel outside the displayed area");
  assert.equal(warnings, undefined);
});

knowledgeTest(["MON-137"], "area canvas returns the whole 504 x 312 canvas, and includeBorder is the same as area canvas", async () => {
  const { client } = viceClient(() => recordedSnapshot());
  for (const options of [{ area: "canvas" }, { includeBorder: true }]) {
    const { frames } = await client.captureFrames({ count: 1, ...options });
    assert.deepEqual([frames[0].width, frames[0].height], [recorded.DW, recorded.DH]);
  }
});

knowledgeTest(["MON-137"], "area displayed on a canvas of another size returns the whole canvas with a warning", async () => {
  const { client } = viceClient(() => snapshot(1));
  const { frames, warnings } = await client.captureFrames({ count: 1, area: "displayed" });
  assert.deepEqual([frames[0].width, frames[0].height], [10, 6]);
  assert.match(warnings[0], /displayed area is known only for a 504 x 312 canvas/);
});

test("a pause counts as an open debug session, and an exclusive connection can boot the machine", async () => {
  const mock = await startViceMockServer();
  const backend = new ViceBackend({ host: "127.0.0.1", port: mock.port });
  backend.manageProcess = false;
  try {
    assert.equal(backend.debugSessionOpen(), false);
    const ready = await backend.withExclusiveMonitor((_client, { bootToBasic }) => bootToBasic());
    assert.equal(ready.promptOk, true);
    await backend.pause();
    assert.equal(backend.debugSessionOpen(), true);
    await assert.rejects(() => backend.withExclusiveMonitor(async () => {}), /debug session is open/);
    await backend.resume();
    assert.equal(backend.debugSessionOpen(), false);
  } finally {
    await ViceBackend.endAllSessions();
    await mock.stop();
  }
});
