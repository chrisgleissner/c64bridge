// Who a stream belongs to: what this server stops, gives back and leaves alone when several clients use one device.
import dgram from "node:dgram";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { forgetUserStream } from "../src/streamTargets.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { shortBackOff, withTakeOver } from "./helpers/streamTakeOver.mjs";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";

shortBackOff(test);
const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const WIFI_ONLY = { ethernet: false };
const OTHER = "127.0.0.2:9";
const OPTIONS = { audio: { sampleRate: 48000, channelMode: "auto" }, video: { frameInterval: 1, palette: 0 } };
const CAPTURE = { audio: ["c64_sound", { op: "capture_samples", count: 384 }], video: ["c64_graphics", { op: "capture_frame", count: 2 }] };

const withDevice = (wifi, body, takeOver = "1") => withTakeOver(takeOver, () => onDevice(wifi, body));
async function onDevice(wifi, body) {
  const mock = await startMockC64Server({ wifiStreams: wifi });
  const client = new C64Client(mock.baseUrl);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const call = async (tool, args) => {
    const result = await toolRegistry.invoke(tool, args, ctx);
    return { error: result.isError ? result.content.map((part) => part.text ?? "").join(" ") : null, data: result.structuredContent?.data, text: result.content[0]?.text };
  };
  const { state } = mock;
  try {
    return await body({ client, call, state, wifi: state.wifiStreams, log: () => state.streamActionLog.map((e) => `${e.action} ${e.stream}`) });
  } finally {
    await client.releaseVideoCapture();
    await mock.close();
    for (const stream of ["video", "audio", "debug"]) for (const link of ["ethernet", "wifi"]) forgetUserStream(stream, link);
  }
}

async function closedPort() {
  const socket = dgram.createSocket("udp4");
  await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Calls `then` when a stream of `client` is open: the server knows the sender, and a packet arrived if it waits for one. */
function onOpen(client, then) {
  const open = client.startCaptureStream.bind(client);
  client.startCaptureStream = async (...args) => { const capture = await open(...args); then(); return capture; };
}
async function until(condition) {
  for (const end = Date.now() + 10_000; !condition(); await pause(2)) if (Date.now() > end) throw new Error("condition not met in time");
}

for (const [stream, option] of [["audio", { sampleRate: 24000, channelMode: "mono" }], ["video", { frameInterval: 5 }]]) {
  test(`a wired ${stream} stream started with Wi-Fi options is restarted after a capture that replaced it`, () => withDevice({}, async ({ call, state }) => {
    const target = `127.0.0.1:${await closedPort()}`;
    assert.match((await call("c64_stream", { op: "start", stream, target, ...option })).text, /no effect/);
    const [tool, args] = CAPTURE[stream];
    const captured = await call(tool, { ...args, interface: "ethernet" });
    assert.match(captured.data.warnings.join(" "), /started with c64_stream was restarted/);
    assert.deepEqual([state.streams[stream].active, state.streams[stream].target], [true, target]);
  }));

  test(`[A:TOOL-766d] stop leaves the ${stream} stream of a client that took it over, and says so; naming its receiver ends it`, () => withDevice(WIFI_ONLY, async ({ call, wifi, log }) => {
    await call("c64_stream", { op: "start", stream, target: `127.0.0.1:${await closedPort()}` });
    wifi.redirect(stream, OTHER, OPTIONS[stream]);
    const stopped = await call("c64_stream", { op: "stop", stream });
    assert.match(stopped.text, /goes to 127\.0\.0\.2:9.*left running/);
    assert.equal(wifi.streams[stream].receiver, OTHER);
    assert.ok(!log().includes(`stop_wifi ${stream}`));
    const second = await call("c64_stream", { op: "stop", stream, target: OTHER });
    assert.match(second.text, /went to 127\.0\.0\.2:9 and was stopped/);
    assert.equal(wifi.streams[stream], null);
  }));

  test(`${stream}: a capture whose stream another client redirects names that client, not the signal, and leaves its stream`, () => withDevice(WIFI_ONLY, async ({ client, wifi }) => {
    const capture = stream === "audio" ? client.captureSamples({ count: 65_000 }) : client.captureFrames({ count: 4 });
    const failed = capture.then(() => "no error", (error) => error.message);
    for (let i = 0; i < 200 && !wifi.streams[stream]; i += 1) await pause(2);
    wifi.redirect(stream, OTHER, OPTIONS[stream]);
    const message = await failed;
    assert.match(message, /Another client redirected the (video|audio) stream over Wi-Fi to 127\.0\.0\.2:9/);
    assert.ok(!/signal|firewall/.test(message), message);
    assert.equal(wifi.streams[stream].receiver, OTHER);
  }));

  for (const [name, answer] of [["an error", { status: 503, text: "The WiFi stream hardware has not released its buffer yet" }], ["no answer", "none"]]) {
    test(`a takeover of ${stream} whose start gets ${name} gives the stream back`, () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
      wifi.redirect(stream, OTHER, { ...OPTIONS[stream] });
      wifi.startAnswer = (_stream, ip) => (ip === OTHER ? "ok" : answer);
      const [tool, args] = CAPTURE[stream];
      const failed = await call(tool, args);
      assert.ok(failed.error);
      if (typeof answer === "object") assert.match(failed.error, /not released its buffer/);
      assert.equal(wifi.streams[stream]?.receiver, OTHER);
    }));
  }

  test(`${stream}: a stream that another client took over is not restarted over it after a failed takeover`, () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
    await call("c64_stream", { op: "start", stream, target: `127.0.0.1:${await closedPort()}` });
    wifi.redirect(stream, OTHER, OPTIONS[stream]);
    wifi.drop = () => true;
    const [tool, args] = CAPTURE[stream];
    assert.match((await call(tool, args)).error, /no packet arrives here/);
    assert.equal(wifi.streams[stream].receiver, OTHER);
  }));
}

test("a start that replaces the user's own Wi-Fi stream and fails gives that stream back", () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
  const target = `127.0.0.1:${await closedPort()}`;
  await call("c64_stream", { op: "start", stream: "audio", target, channelMode: "mono" });
  wifi.startAnswer = (_stream, ip) => (ip === target ? "ok" : { status: 500, text: "Out of memory" });
  assert.match((await call("c64_stream", { op: "start", stream: "audio", target: "127.0.0.1:19" })).error, /Out of memory/);
  assert.deepEqual([wifi.streams.audio.receiver, wifi.streams.audio.channelMode], [target, "mono"]);
}));

test("a stream that cannot be given back is named in the error", () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
  wifi.redirect("audio", OTHER, OPTIONS.audio);
  wifi.startAnswer = () => ({ status: 500, text: "Out of memory" });
  const { error } = await call("c64_sound", { op: "capture_samples", count: 384 });
  assert.match(error, /Out of memory.*stream could not be restarted toward 127\.0\.0\.2:9: .*Out of memory/);
}));

test("a wired stream that another client redirected is not stopped, on firmware that lists its streams", () => withDevice({}, async ({ call, state }) => {
  await call("c64_stream", { op: "start", stream: "audio", target: `127.0.0.1:${await closedPort()}` });
  state.streams.audio.target = OTHER;
  assert.match((await call("c64_stream", { op: "stop", stream: "audio" })).text, /over Ethernet goes to 127\.0\.0\.2:9.*left running/);
  assert.equal(state.streams.audio.active, true);
}));

test("cancelling a capture that took a stream over gives it back", () => withDevice(WIFI_ONLY, async ({ client, wifi }) => {
  for (const cancelWhileStarting of [true, false]) {
    wifi.redirect("audio", OTHER, OPTIONS.audio);
    wifi.drop = () => cancelWhileStarting;
    const abort = new AbortController();
    const failed = client.captureSamples({ count: 65_000, signal: abort.signal }).then(() => null, (error) => error);
    for (let i = 0; i < 200 && wifi.streams.audio?.receiver === OTHER; i += 1) await pause(2);
    await pause(100);
    abort.abort();
    assert.equal((await failed).name, "AbortError");
    assert.equal(wifi.streams.audio.receiver, OTHER);
  }
}));

test("a one-shot capture, a recording and a start end a prepared session and give back what it replaced", () => withDevice(WIFI_ONLY, async ({ client, call, wifi }) => {
  const prepare = async () => {
    wifi.redirect("video", OTHER, OPTIONS.video);
    await client.prepareVideoCapture({ keepAliveMs: 5_000 });
    assert.notEqual(wifi.streams.video.receiver, OTHER);
  };
  await prepare();
  assert.equal((await client.captureFrames({ count: 2 })).frames.length, 2);
  assert.equal(wifi.streams.video.receiver, OTHER);
  await prepare();
  await client.recordVideo({ durationMs: 200, fps: 10 });
  assert.equal(wifi.streams.video.receiver, OTHER);
  await prepare();
  assert.equal((await call("c64_stream", { op: "start", stream: "video", target: "127.0.0.1:19" })).error, null);
  assert.equal(wifi.streams.video.receiver, "127.0.0.1:19");
}));

test("a one-shot capture over Ethernet gives back the Wi-Fi stream that a session replaced", () => withDevice({}, async ({ client, call, wifi }) => {
  const target = `127.0.0.1:${await closedPort()}`;
  await call("c64_stream", { op: "start", stream: "video", target, interface: "wifi" });
  await client.prepareVideoCapture({ keepAliveMs: 5_000, stream: { interface: "wifi" } });
  await client.captureFrames({ count: 2, stream: { interface: "ethernet" } });
  assert.equal(wifi.streams.video?.receiver, target);
}));

test("an option of another kind of stream is refused on either interface", () => withDevice({}, async ({ call, log }) => {
  for (const [stream, option] of [["video", { sampleRate: 24000 }], ["video", { channelMode: "mono" }], ["audio", { frameInterval: 2 }], ["audio", { palette: true }],
    ["debug", { channelMode: "mono" }], ["debug", { palette: true }], ["debug", { frameInterval: 2 }], ["debug", { sampleRate: 48000 }]]) {
    for (const link of [undefined, "ethernet", ...(stream === "debug" ? [] : ["wifi"])]) {
      const { error } = await call("c64_stream", { op: "start", stream, target: OTHER, ...option, ...(link ? { interface: link } : {}) });
      assert.match(error ?? "", new RegExp(`${Object.keys(option)[0]} is not an option of the ${stream} stream`), `${stream} ${link}`);
    }
  }
  assert.deepEqual(log(), []);
}));

test("a recording that ends early says that it is shorter than requested", () => withDevice({ ...WIFI_ONLY, drop: (_stream, number) => number > 60 }, async ({ call, state }) => {
  state.audioSignal = { frequency: 440, sampleRate: 48000, amplitude: 9000, leftOffset: 0, rightOffset: 0, rightGain: 1 };
  const { data, error } = await call("c64_sound", { op: "record_analyze", durationSeconds: 1 });
  assert.equal(error, null, error);
  // The packets before the server knows the sender do not count, so the length depends on how fast the start is.
  assert.match(data.capture.warnings.join(" "), /recording is 0\.[0-4]\d s long instead of 1 s/);
  assert.equal(data.capture.missingMs, Math.round(1000 - data.analysis.durationSeconds * 1000));
}));

test("a recording that lost much of its sound gives no verdict on pitch or silence", () => withDevice({ ...WIFI_ONLY, drop: (_stream, number) => number % 3 !== 0 }, async ({ call }) => {
  const { data, error } = await call("c64_sound", { op: "record_analyze", durationSeconds: 1 });
  assert.equal(error, null, error);
  assert.equal(data.analysis.pitch.verdict, "undecided");
  assert.match(data.analysis.pitch.reason, /lost over Wi-Fi/);
}));

test("exact finds a missing packet over Ethernet too", async () => {
  const socket = dgram.createSocket("udp4");
  let timer;
  let skip = true;
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({
    type: "c64u",
    async streamStart(_stream, target) {
      const [host, port] = target.split(":");
      let number = 65530; // the numbers have 16 bits
      timer = setInterval(() => {
        const packet = Buffer.alloc(770);
        packet.writeUInt16LE(number & 0xffff, 0);
        if (!skip || number !== 65538) socket.send(packet, Number(port), host);
        number += 1;
      }, 2);
      return { success: true };
    },
    async streamStop() { clearInterval(timer); return { success: true }; },
    async configGet() { return {}; },
  });
  try {
    await assert.rejects(() => client.captureSamples({ count: 192 * 20, exact: true }), /1 sound packet\(s\) .*over Ethernet.*not exact/);
    assert.equal((await client.captureSamples({ count: 192 * 20 })).samplePairs, 192 * 20, "without exact, wired sound is as it was");
    skip = false;
    assert.equal((await client.captureSamples({ count: 192 * 20, exact: true })).samplePairs, 192 * 20);
  } finally {
    socket.close();
  }
});

test("[A:TOOL-766d] a stream that is redirected after its first packets is named the same way by every kind of capture", () => withDevice(WIFI_ONLY, async ({ client, wifi }) => {
  const captures = {
    samples: ["audio", () => client.captureSamples({ count: 40_000, timeoutMs: 1_000 })],
    frames: ["video", () => client.captureFrames({ count: 6 })],
    session: ["video", () => client.captureFrames({ count: 6, reuseSession: true, keepAliveMs: 5_000 })],
  };
  let opened = false;
  onOpen(client, () => { opened = true; });
  for (const [name, [stream, run]] of Object.entries(captures)) {
    opened = false;
    // The packets stop after the capture began, however many the start took, so it cannot finish before the redirection.
    wifi.drop = () => opened;
    const failed = run().then(() => "no error", (error) => error.message);
    await until(() => opened);
    wifi.redirect(stream, OTHER, OPTIONS[stream]);
    const message = await failed;
    assert.match(message, /The capture failed\. Another client redirected the/, name);
    assert.ok(!/signal/.test(message), message);
    assert.equal(wifi.streams[stream].receiver, OTHER, name);
    wifi.redirect(stream, "127.0.0.1:1", OPTIONS[stream]);
    wifi.streams[stream] = null;
  }
  opened = false;
  const recording = client.recordVideo({ durationMs: 3_000, fps: 10, stallMs: 300 });
  wifi.drop = () => false;
  await until(() => opened);
  await pause(300);
  wifi.redirect("video", OTHER, OPTIONS.video);
  const warnings = (await recording).warnings.join(" ");
  assert.match(warnings, /shorter than requested/);
  assert.match(warnings, /Another client redirected the video stream.*left running/);
  assert.equal(wifi.streams.video.receiver, OTHER);
}));

test("a capture whose stream was stopped by somebody says so", () => withDevice(WIFI_ONLY, async ({ client, wifi }) => {
  let opened = false;
  onOpen(client, () => { opened = true; });
  const failed = client.captureSamples({ count: 40_000 }).then(() => "no error", (error) => error.message);
  await until(() => opened);
  wifi.redirect("audio", OTHER, OPTIONS.audio);
  wifi.streams.audio = null;
  assert.match(await failed, /does not send the audio stream over Wi-Fi any more/);
}));

test("on VICE a note says that the stream options have no effect", async () => {
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({ type: "vice" });
  client.captureViceFrames = async () => ({ backend: "vice", frames: [], source: "emulator", warnings: ["one"] });
  const captured = await client.captureFrames({ stream: { interface: "wifi" } });
  assert.deepEqual(captured.warnings, ["one", "interface has no effect on VICE, which sends no streams."]);
  assert.deepEqual((await client.captureFrames({ stream: {} })).warnings, ["one"]);
});
