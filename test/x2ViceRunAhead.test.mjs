import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { parseTimeline, runScenario } from "../src/testing/scenario.js";
import { ViceScenarioDriver } from "../src/testing/scenarioRunnerVice.js";
import { captureConsecutiveViceFrames, FramesNotSteppedError } from "../src/testing/viceFrameCapture.js";
import { crashFrameOfRaster, RunAhead, standsStillSince, withoutRedraw } from "../src/testing/viceRunAhead.js";
import { fakeVice } from "./helpers/fakeVice.mjs";

// The run through many frames with one write must give what one stop per frame gives. The fake VICE plays the same
// program for both ways; `holdsBatch: false` selects the one with a stop per frame.

const RASTER = { kind: "raster", line: 100 };
/** For a clock that never comes again. */
const SILENT = { frameTimeoutMs: 1500 };
const LABEL = { kind: "address", address: 0x0900, label: "tick" };

/** Runs to each of `visits` and returns what the driver saw, or the error with its frame and report. */
async function play(clock, visits, program, options = {}) {
  const monitor = fakeVice(program);
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "snapshot", path: "x.vsf" }, clock, bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => "/",
    // Only a clock that never comes needs a short time; a busy computer can keep the others waiting.
    firstFrameTimeoutMs: 20_000, frameTimeoutMs: 20_000, ...options,
  });
  const seen = [];
  let error;
  try {
    await driver.start({ lastFrame: visits.at(-1) });
    for (const frame of visits) {
      await driver.waitForFrame(frame);
      seen.push([frame, monitor.videoFrame, (await driver.observer.readMemory(0xfb, 1))[0], monitor.cpuRunning, await driver.observer.frameHash()]);
    }
  } catch (caught) {
    error = { name: caught.constructor.name, message: caught.message, report: caught.report };
  }
  await driver.finish();
  assert.equal(monitor.checkpoints.size, 0);
  assert.equal(monitor.cpuRunning, true);
  assert.equal(monitor.resources.get("RefreshOnBreak"), 1);
  return { seen, error, monitor };
}

async function bothWays(clock, visits, program = {}, options) {
  const stepped = await play(clock, visits, { ...program, holdsBatch: false }, options);
  const ahead = await play(clock, visits, { ...program, holdsBatch: true }, options);
  assert.deepEqual(ahead.seen, stepped.seen);
  // After a clock that no longer comes, the place of the CPU depends on the time of the look.
  const plain = (error) => error && { ...error, message: error.message.replace(/the CPU was at \S+/, "") };
  assert.deepEqual(plain(ahead.error), plain(stepped.error));
  return ahead;
}

test("a raster clock reaches the same frames with one write as with a stop per frame", async () => {
  const { seen, monitor } = await bothWays(RASTER, [0, 1, 2, 50, 51, 400, 1000]);
  assert.deepEqual(seen.map(([, video]) => video), [2, 3, 4, 52, 53, 402, 1002]);
  assert.ok(monitor.batches.some(({ commands }) => commands > 500), "300 stops go out in one write");
});

test("a label clock reaches the same frames, also when it runs in every third video frame only", async () => {
  const { seen } = await bothWays(LABEL, [0, 1, 2, 50, 700]);
  assert.deepEqual(seen.map(([, , count]) => count), [1, 2, 3, 51, 701 & 0xff]);
  const slow = await bothWays(LABEL, [0, 5, 100], { ticksIn: (frame) => frame % 3 === 0 });
  assert.deepEqual(slow.seen.map(([, video]) => video), [3, 18, 303]);
});

test("a BRK between two visits is reported with the frame, the address and the stack of its moment", async () => {
  for (const line of [20, 60, 140, 220]) {
    for (const [clock, frame] of [[RASTER, 40], [LABEL, 40], [RASTER, 3], [LABEL, 3]]) {
      const { error } = await bothWays(clock, [0, 1, 200], { brk: { frame, line } });
      assert.equal(error.name, "ProgramCrashError");
      assert.equal(error.report.verdict, "brk");
      assert.equal(error.report.pc.address, "$0910");
    }
  }
});

test("the BRK handler reached without a BRK is no crash", async () => {
  for (const line of [20, 60, 220]) {
    for (const clock of [RASTER, LABEL]) {
      const { seen, error } = await bothWays(clock, [0, 60, 90], { handlerAt: { frame: 30, line } });
      assert.equal(error, undefined);
      assert.equal(seen.length, 3);
    }
  }
});

test("a JAM is reported with the frame in which the CPU stood still, also in the last one", async () => {
  for (const frame of [3, 40, 89, 91]) {
    for (const line of [60, 220]) {
      const { error } = await bothWays(RASTER, [0, 89], { jam: { frame, line } });
      if (frame < 91) assert.equal(error.report.verdict, "jam");
    }
  }
  const { error } = await bothWays(LABEL, [0, 90], { jam: { frame: 40, line: 60 } }, SILENT);
  assert.equal(error.report.verdict, "jam");
});

test("a clock that no longer comes is a timeout of the first frame without it", async () => {
  const { error } = await bothWays(LABEL, [0, 90], { ticksIn: (frame) => frame < 40 }, SILENT);
  assert.equal(error.name, "FrameClockTimeoutError");
  assert.match(error.message, /frame 38/);
});

test("a cancelled run ends after VICE has worked off the write", async () => {
  const controller = new AbortController();
  const program = { onStop: (fake) => { if (fake.stops === 20) controller.abort(new Error("cancelled")); } };
  const { error, monitor } = await play(RASTER, [0, 200], program, { signal: controller.signal });
  assert.equal(error.message, "cancelled");
  assert.ok(monitor.stops >= 200);
});

test("a raster line at the top and a monitor without batches are stepped", async () => {
  const { seen } = await bothWays({ kind: "raster", line: 13 }, [0, 5]);
  assert.equal(seen.length, 2);
  const { monitor } = await play({ kind: "raster", line: 13 }, [0, 5], {});
  assert.ok(monitor.batches.length === 1);
});

test("a command that VICE refuses ends the run with its error", async () => {
  const monitor = fakeVice();
  await assert.rejects(new RunAhead().run(monitor, [() => [Promise.reject(new Error("refused"))]], { timeoutMs: 100, clockOnly: false }), /refused/);
  await assert.rejects(new RunAhead().run(monitor, [() => []], { timeoutMs: 100, clockOnly: false, signal: AbortSignal.abort(new Error("before")) }), /before/);
});

test("the crash frame of a raster clock and the frame since which the CPU stands still", () => {
  const start = (pc) => ({ clock: false, brk: false, pc });
  const brk = (line) => ({ clock: false, brk: true, line });
  assert.equal(crashFrameOfRaster(10, [brk(150)], 0, 100), 11);
  assert.equal(crashFrameOfRaster(10, [start(1), brk(50)], 1, 100), 11);
  assert.equal(crashFrameOfRaster(10, [start(1), brk(150)], 1, 100), 12);
  assert.equal(crashFrameOfRaster(10, [start(1), start(2), brk(undefined)], 2, 100), 13);
  assert.equal(standsStillSince([]), undefined);
  assert.equal(standsStillSince([start(1), start(2)]), undefined);
  assert.equal(standsStillSince([start(1), start(2), start(2)]), 2);
});

test("the redraw of the window is off for the run only, and only where it was on", async () => {
  for (const redraw of [0, 1, null]) {
    const monitor = fakeVice({ redraw });
    const restore = await withoutRedraw(monitor);
    assert.equal(monitor.resources.get("RefreshOnBreak"), redraw === null ? undefined : 0);
    await restore();
    assert.equal(monitor.resources.get("RefreshOnBreak"), redraw ?? undefined);
  }
});

test("a scenario gives the same result both ways, and the assertions of a frame are read together", async () => {
  const timeline = [40, 90, 200].map((frame) => ({ frame, assert: [
    { memory: { at: "$FB", type: "u8", equals: frame + 1 } },
    { memory: { at: "$FE66", type: "u8", equals: 0x20 } },
    { memory: { at: "$FE67", type: "u8", equals: 0 } },
    { frameHash: "00000000" },
  ] }));
  const run = async (holdsBatch) => {
    const monitor = fakeVice({ holdsBatch });
    let waiting = 0;
    let together = 0;
    const read = monitor.memGet;
    monitor.memGet = async (start, end) => { if (start !== 0) { waiting += 1; together = Math.max(together, waiting); } try { return await read(start, end); } finally { if (start !== 0) waiting -= 1; } };
    const driver = new ViceScenarioDriver(monitor, { source: { kind: "snapshot", path: "x.vsf" }, clock: LABEL, bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => "/" });
    const result = await runScenario(parseTimeline(timeline, 201), driver, { maxFrames: 201 });
    return { result, together };
  };
  const [ahead, stepped] = [await run(true), await run(false)];
  assert.deepEqual(ahead.result, stepped.result);
  assert.equal(ahead.result.failed.length, 6);
  assert.deepEqual(ahead.result.failed.slice(0, 2).map(({ frame, kind }) => [frame, kind]), [[40, "memory"], [40, "frameHash"]]);
  assert.equal(ahead.together, 3);
});

test("a matrix on one backend takes no picture of the frames that nobody compares", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-x2-"));
  try {
    const file = (name, content) => { fs.writeFileSync(path.join(dir, name), content); return path.join(dir, name); };
    const prgPath = file("game.prg", Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00, 0x60]));
    const symbolsFile = file("game.lbl", "al C:080d .frame_tick\n");
    const scenarioPath = file("steps.json", JSON.stringify([{ frame: 90, assert: [{ memory: { at: "$FB", type: "u8", equals: 91 } }] }]));
    const pictures = {};
    for (const [name, backend] of [["one", ["vice"]], ["two", ["vice", "c64u"]]]) {
      const monitor = fakeVice({ tick: 0x080d });
      pictures[name] = 0;
      const displayGet = monitor.displayGet;
      monitor.displayGet = () => { pictures[name] += 1; return displayGet(); };
      const result = await toolRegistry.invoke("c64_test", { op: "matrix", scenarioPath, program: { prgPath, symbolsFile }, frameClock: { label: "frame_tick" }, maxFrames: 91, axes: { backend } }, {
        client: { viceExclusiveMonitor: (fn) => fn(monitor, { bootToBasic: async () => ({ promptOk: true }) }), getAvailableBackends: () => ["vice"] },
        platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {},
      });
      const [vice] = result.structuredContent.data.configurations;
      assert.equal(vice.status, "passed", JSON.stringify(result.structuredContent.data));
    }
    assert.deepEqual(pictures, { one: 0, two: 91 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------------ capture

/** The backend resumes the CPU when the connection closes. */
const backendOf = (monitor) => ({
  debugSessionOpen: () => false,
  withExclusiveMonitor: async (fn) => { try { return await fn(monitor); } finally { if (!monitor.cpuRunning) await monitor.exitMonitor(); } },
});
const shown = ({ pixels }) => pixels[0] + 16 * pixels[16 * 504 + 104];

async function capture(count, program, signal) {
  const monitor = fakeVice(program);
  await monitor.exitMonitor();
  const pictures = await captureConsecutiveViceFrames(backendOf(monitor), count, signal);
  assert.equal(monitor.cpuRunning, true);
  assert.equal(monitor.checkpoints.size, 0);
  assert.equal(monitor.resources.get("RefreshOnBreak"), 1);
  return { numbers: pictures.map(shown), monitor };
}

test("the queued capture returns every video frame once, like the capture with a stop per frame", async () => {
  for (const program of [{ holdsBatch: true }, { holdsBatch: false }, { history: false }, { standard: 9 }]) {
    const { numbers } = await capture(250, program);
    assert.deepEqual(numbers, numbers.map((_, index) => (numbers[0] + index) % 256), JSON.stringify(program));
  }
  assert.equal((await capture(1, {})).numbers.length, 1);
});

test("a capture that missed a frame is taken again with a stop per frame", async () => {
  const { numbers, monitor } = await capture(60, { skipFrameAt: 100 });
  assert.deepEqual(numbers, numbers.map((_, index) => (numbers[0] + index) % 256));
  assert.ok(numbers[0] > 100, "the second capture starts after the first one");
  assert.ok(monitor.stops > 180);
});

test("a cancelled capture works off its queue and leaves the CPU running", async () => {
  const controller = new AbortController();
  const monitor = fakeVice({ onStop: (fake) => { if (fake.stops === 20) controller.abort(new Error("cancelled")); } });
  await assert.rejects(captureConsecutiveViceFrames(backendOf(monitor), 700, controller.signal), /cancelled/);
  assert.equal(monitor.cpuRunning, true);
  assert.equal(monitor.resources.get("RefreshOnBreak"), 1);
  assert.ok(monitor.videoFrame < 400);
});

test("a VICE without a picture is reported", async () => {
  const monitor = fakeVice();
  monitor.displayGet = async () => ({ pixels: new Uint8Array(0) });
  await assert.rejects(captureConsecutiveViceFrames(backendOf(monitor), 3), FramesNotSteppedError);
});
