// The record of each stream that this server started: what ends it, what is given back, and what a result says about it.
import { spawn } from "node:child_process";
import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { runHttpExchange } from "../src/mcp/httpCancellation.js";
import { forgetUserStream } from "../src/streamTargets.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const WIFI_ONLY = { ethernet: false };
const OTHER = "127.0.0.2:9";
const THIRD = "127.0.0.1:19";
const FAILED = { status: 503, text: "The WiFi stream hardware has not released its buffer yet" };
const OPTIONS = { audio: { sampleRate: 48000, channelMode: "auto" }, video: { frameInterval: 1, palette: 0 } };
const CAPTURE = { audio: ["c64_sound", { op: "capture_samples", count: 384 }], video: ["c64_graphics", { op: "capture_frame", count: 2 }] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition, ms = 10_000) {
  for (const end = Date.now() + ms; !condition(); await pause(3)) if (Date.now() > end) throw new Error("condition not met in time");
}

async function withDevice(wifi, body) {
  const mock = await startMockC64Server({ wifiStreams: wifi });
  const client = new C64Client(mock.baseUrl);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const call = async (tool, args, more = {}) => {
    const result = await toolRegistry.invoke(tool, args, { ...ctx, ...more });
    return { error: result.isError ? result.content.map((part) => part.text ?? "").join(" ") : null, data: result.structuredContent?.data, text: result.content[0]?.text };
  };
  const { state } = mock;
  const dir = fs.mkdtempSync(path.join(process.env.C64BRIDGE_STATE_DIR, "out-"));
  // Receiver of the stream on each interface, or null.
  const receivers = (stream) => ({ wired: state.streams[stream]?.active ? state.streams[stream].target : null, wifi: state.wifiStreams.streams[stream]?.receiver ?? null });
  try {
    return await body({ mock, client, call, state, dir, receivers, wifi: state.wifiStreams, log: () => state.streamActionLog.map((e) => `${e.action} ${e.stream}`) });
  } finally {
    state.wifiStreams.stopAnswer = () => "ok";
    await client.releaseVideoCapture().catch(noop);
    await mock.close();
    for (const stream of ["video", "audio", "debug"]) for (const link of ["ethernet", "wifi"]) forgetUserStream(stream, link);
  }
}

for (const link of ["ethernet", "wifi"]) {
  test(`a host name as target does not make another receiver on the same port ours (${link})`, () => withDevice({}, async ({ call, state, wifi, receivers }) => {
    const key = link === "wifi" ? "wifi" : "wired";
    const start = () => call("c64_stream", { op: "start", stream: "audio", target: "localhost:11001", interface: link });
    const stop = () => call("c64_stream", { op: "stop", stream: "audio" });
    await start();
    if (link === "wifi") wifi.redirect("audio", "127.0.0.2:11001", OPTIONS.audio);
    else state.streams.audio.target = "127.0.0.2:11001";
    const left = await stop();
    assert.equal(receivers("audio")[key], "127.0.0.2:11001");
    assert.match(left.text, /goes to 127\.0\.0\.2:11001.*left running/);
    await call("c64_stream", { op: "stop", stream: "audio", interface: link });
    await start();
    assert.match((await stop()).text, new RegExp(`over ${link === "wifi" ? "Wi-Fi" : "Ethernet"} to localhost:11001 was stopped`));
    assert.equal(receivers("audio")[key], null, "its own stream is stopped");
  }));
}

test("a give-back that fails is reported by capture_sequence and by the next result after a keepalive", () => withDevice(WIFI_ONLY, async ({ client, call, wifi, dir }) => {
  wifi.startAnswer = (_stream, ip) => (ip === OTHER ? FAILED : "ok");
  wifi.redirect("video", OTHER, OPTIONS.video);
  const sequence = await call("c64_graphics", { op: "capture_sequence", frames: 3, outputDir: path.join(dir, "a"), takeOver: true });
  assert.equal(sequence.error, null);
  assert.match(sequence.data.warnings.join(" "), /could not be restarted toward 127\.0\.0\.2:9: .*not released its buffer/);
  wifi.redirect("video", OTHER, OPTIONS.video);
  await client.captureFrames({ count: 2, reuseSession: true, keepAliveMs: 1, stream: { takeOver: true } });
  await until(() => client.c64uVideoCaptureSession === null);
  const next = await call("c64_graphics", { op: "capture_frame" });
  assert.match(next.data.warnings.join(" "), /could not be restarted toward 127\.0\.0\.2:9/);
  assert.equal((await call("c64_graphics", { op: "capture_frame" })).data.warnings, undefined, "a note is shown once");
}));

for (const [name, answer] of [["an error", FAILED], ["no answer", "none"]]) {
  test(`auto reports a wired stop that gets ${name}, and the wired stream does not stay`, () => withDevice({ wiredArrives: false }, async ({ call, wifi, receivers }) => {
    let failures = 1;
    wifi.stopAnswer = (_stream, link) => (link === "ethernet" && failures-- > 0 ? answer : "ok");
    const captured = await call(...CAPTURE.audio);
    assert.equal(captured.error, null, captured.error);
    assert.deepEqual(receivers("audio"), { wired: null, wifi: null });
    if (typeof answer === "object") assert.match(captured.data.warnings.join(" "), /over Ethernet could not be stopped: .*not released/);
  }));

  for (const stream of ["audio", "video"]) test(`a ${stream} capture whose stop gets ${name} is cleaned up on the next use, without takeOver and with the give-back`, () => withDevice(WIFI_ONLY, async ({ call, wifi, receivers }) => {
    wifi.redirect(stream, OTHER, OPTIONS[stream]);
    let failures = 9;
    wifi.stopAnswer = () => (failures-- > 0 ? answer : "ok");
    const [tool, args] = CAPTURE[stream];
    // The start of the other stream would end this one as well, so it fails too.
    if (typeof answer === "object") wifi.startAnswer = (_stream, target) => (target === OTHER && failures > 0 ? answer : "ok");
    const first = await call(tool, { ...args, takeOver: true });
    if (typeof answer === "object") {
      // Sound whose stream goes on is an error, a picture has a warning.
      assert.match(stream === "audio" ? first.error : first.data.warnings.join(" "), /over Wi-Fi could not be stopped/);
      assert.match(stream === "audio" ? first.error : first.data.warnings.join(" "), /toward 127\.0\.0\.2:9 does not run until then/);
      assert.equal((stream === "audio" ? first.error : first.data.warnings.join(" ")).split("not released").length, 2, "the reason is given once");
      assert.notEqual(receivers(stream).wifi, OTHER);
      failures = 0;
      const second = await call(tool, args);
      assert.match(second.error, /goes to 127\.0\.0\.2:9, and the device serves one receiver/, "the stream was given back first");
      const third = await call(tool, { ...args, takeOver: true });
      assert.equal(third.error, null, third.error);
    } else assert.equal(first.error, null, first.error);
    assert.equal(receivers(stream).wifi, OTHER);
  }));
}

test("a session whose stop fails is no other receiver for the next capture, and nothing goes to its closed port", () => withDevice(WIFI_ONLY, async ({ call, wifi, dir }) => {
  let failures = 1;
  wifi.stopAnswer = () => (failures-- > 0 ? FAILED : "ok");
  const sequence = await call("c64_graphics", { op: "capture_sequence", frames: 3, outputDir: path.join(dir, "a") });
  assert.match(sequence.data.warnings.join(" "), /could not be stopped/);
  const closed = wifi.streams.video.receiver;
  const next = await call("c64_graphics", { op: "capture_frame", count: 2, takeOver: true });
  assert.equal(next.error, null, next.error);
  assert.ok(!(next.data.warnings ?? []).join(" ").includes(closed), String(next.data.warnings));
  assert.equal(wifi.streams.video, null);
}));

test("a wired stream that another client started during a capture is not overwritten by the give-back", () => withDevice({}, async ({ client, call, state, wifi, receivers }) => {
  await call("c64_stream", { op: "start", stream: "audio", target: THIRD, interface: "ethernet" });
  // The other client starts between the stop of the capture and the give-back.
  wifi.stopAnswer = () => { setTimeout(() => { state.streams.audio = { active: true, target: OTHER, address: "127.0.0.1", packetsSent: 0 }; }, 0); return "ok"; };
  const facade = await client.facadePromise;
  const stop = facade.streamStop.bind(facade);
  facade.streamStop = async (stream) => { const result = await stop(stream); await until(() => state.streams.audio.target === OTHER); return result; };
  const captured = await client.captureSamples({ count: 384 });
  assert.equal(receivers("audio").wired, OTHER);
  assert.match(captured.warnings.join(" "), /not restarted toward 127\.0\.0\.1:19, because the device now sends .* to 127\.0\.0\.2:9/);
}));

test("a silent recording with loss does not say that sound is present, and gives no pitch deviation", () => withDevice({ ...WIFI_ONLY, drop: (_stream, number) => number % 5 === 1 }, async ({ call, state }) => {
  const analyze = { op: "analyze", durationSeconds: 1, request: "is the music accurate, does it sound right?" };
  state.audioSignal = { frequency: 440, sampleRate: 48000, amplitude: 0, leftOffset: 0, rightOffset: 0, rightGain: 1 };
  const silent = await call("c64_sound", analyze);
  assert.equal(silent.error, null, silent.error);
  assert.ok(!/Sound is present/.test(silent.text), silent.text);
  assert.match(silent.text, /No sound was detected in what arrived, but \d+ % .*lost over Wi-Fi/);
  state.audioSignal = { frequency: 440, sampleRate: 48000, amplitude: 9000, leftOffset: 0, rightOffset: 0, rightGain: 1 };
  const loud = await call("c64_sound", analyze);
  assert.match(loud.text, /Sound is present, but there is no verdict/);
  assert.ok(!/cents deviation/.test(loud.text), loud.text);
  const { data } = await call("c64_sound", { op: "record_analyze", durationSeconds: 1 });
  assert.equal(data.analysis.global_metrics.average_pitch_deviation, null);
}));

test("[A:TOOL-766e] stop names every stream with its receiver, and a stop that fails does not keep the other one from being tried", () => withDevice({}, async ({ call, wifi, state, receivers }) => {
  const both = async () => { for (const link of ["ethernet", "wifi"]) await call("c64_stream", { op: "start", stream: "audio", target: THIRD, interface: link }); };
  await both();
  const stopped = await call("c64_stream", { op: "stop", stream: "audio" });
  assert.match(stopped.text, /over Ethernet to 127\.0\.0\.1:19 was stopped\. .*over Wi-Fi to 127\.0\.0\.1:19 was stopped\./);
  await both();
  wifi.redirect("audio", OTHER, OPTIONS.audio);
  const mixed = await call("c64_stream", { op: "stop", stream: "audio" });
  assert.match(mixed.text, /over Ethernet to 127\.0\.0\.1:19 was stopped\. .*over Wi-Fi goes to 127\.0\.0\.2:9, .*left running/);
  assert.deepEqual(mixed.data.interfaces, ["ethernet"]);
  wifi.redirect("audio", THIRD, OPTIONS.audio);
  await both();
  wifi.stopAnswer = (_stream, link) => (link === "ethernet" ? FAILED : "ok");
  const failed = await call("c64_stream", { op: "stop", stream: "audio" });
  assert.match(failed.error, /over Ethernet to 127\.0\.0\.1:19 could not be stopped: .*not released.*over Wi-Fi to 127\.0\.0\.1:19 was stopped/);
  assert.deepEqual(receivers("audio"), { wired: THIRD, wifi: null });
  wifi.stopAnswer = () => "ok";
  assert.match((await call("c64_stream", { op: "stop", stream: "audio" })).text, /over Ethernet to 127\.0\.0\.1:19 was stopped/, "the stop that failed is not forgotten");
  // A stream that this server did not start is named on either interface.
  state.streams.audio = { active: true, target: OTHER, address: "127.0.0.1", packetsSent: 0 };
  assert.match((await call("c64_stream", { op: "stop", stream: "audio", interface: "ethernet" })).text, /over Ethernet went to 127\.0\.0\.2:9 and was stopped/);
  assert.match((await call("c64_stream", { op: "stop", stream: "audio" })).text, /over Ethernet was not running/);
}));

test("[A:TOOL-766f] a wired video start says that it ended the debug stream, and the other way round", () => withDevice({}, async ({ call, state }) => {
  await call("c64_stream", { op: "start", stream: "debug", target: OTHER });
  const frame = await call("c64_graphics", { op: "capture_frame", count: 2 });
  assert.match(frame.data.warnings.join(" "), /debug stream to 127\.0\.0\.2:9 ended, because the wired video and debug streams share hardware/);
  assert.equal(state.streams.debug.active, false);
  await call("c64_stream", { op: "start", stream: "video", target: THIRD, interface: "ethernet" });
  assert.match((await call("c64_stream", { op: "start", stream: "debug", target: OTHER })).text, /video stream to 127\.0\.0\.1:19 ended/);
}));

test("note_on names $02A6 only when the clock came from there", () => withDevice({}, async ({ client, call }) => {
  assert.ok(!JSON.stringify((await call("c64_sound", { op: "note_on", note: "A4" })).data).includes("$02A6"));
  client.readClockSystem = async () => null;
  assert.match((await call("c64_sound", { op: "note_on", note: "A4" })).data.systemReminder, /\$02A6/);
}));

test("cancelling a sequence ends it early and gives the stream back", () => withDevice(WIFI_ONLY, async ({ call, wifi, dir }) => {
  wifi.redirect("video", OTHER, OPTIONS.video);
  const abort = new AbortController();
  const started = Date.now();
  const running = call("c64_graphics", { op: "capture_sequence", frames: 1000, outputDir: path.join(dir, "a"), takeOver: true }, { signal: abort.signal });
  await until(() => wifi.streams.video?.receiver !== OTHER);
  await pause(300);
  abort.abort();
  assert.match(JSON.stringify(await running), /cancelled/);
  assert.ok(Date.now() - started < 8_000);
  assert.equal(wifi.streams.video.receiver, OTHER);
}));

/** The server as a process of its own, with a capture that has taken a stream over. */
async function serverWithCapture(mock, stream, args, stateDir) {
  const config = path.join(stateDir, "config.json");
  fs.writeFileSync(config, JSON.stringify({ c64u: { baseUrl: mock.baseUrl } }));
  const built = path.join(repoRoot, "dist", "index.js");
  const entry = process.env.C64BRIDGE_TEST_BUILT === "1" ? [built] : ["--import", "tsx/esm", path.join(repoRoot, "src", "mcp-server.ts")];
  const child = spawn(process.execPath, entry, {
    cwd: repoRoot, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, C64BRIDGE_SKIP_AUTO_START: "0", C64BRIDGE_CONFIG: config, C64BRIDGE_STATE_DIR: stateDir, C64_MODE: "c64u", C64BRIDGE_ACCESS: "full", C64_TEST_TARGET: "mock" },
  });
  let err = "";
  let out = "";
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.stdout.on("data", (chunk) => { out += chunk; });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve(code ?? signal)));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  await until(() => err.includes("running on stdio"), 60_000);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  await until(() => out.includes('"id":1'), 60_000);
  send({ method: "notifications/initialized" });
  mock.state.wifiStreams.redirect(stream, OTHER, OPTIONS[stream]);
  const [tool, ...rest] = args;
  send({ id: 2, method: "tools/call", params: { name: tool, arguments: rest[0] } });
  await until(() => ![undefined, OTHER].includes(mock.state.wifiStreams.streams[stream]?.receiver), 60_000);
  await pause(300);
  return { child, exited };
}

const LONG = (dir) => ({
  record_analyze: ["audio", ["c64_sound", { op: "record_analyze", durationSeconds: 10, takeOver: true }]],
  record: ["video", ["c64_graphics", { op: "record", durationMs: 20_000, takeOver: true, outputPath: path.join(dir, "x.gif") }]],
  capture_sequence: ["video", ["c64_graphics", { op: "capture_sequence", frames: 600, takeOver: true, outputDir: path.join(dir, "x") }]],
});

for (const [name, op] of [["SIGTERM", "record_analyze"], ["SIGTERM", "record"], ["SIGTERM", "capture_sequence"], ["stdin", "record"], ["stdin", "record_analyze"], ["stdin", "capture_sequence"]]) {
  test(`[A:TOOL-766g] ${name === "stdin" ? "a closed stdin" : name} during ${op} ends the stream and gives the replaced one back`, () => withDevice(WIFI_ONLY, async ({ mock, receivers }) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-stream-"));
    try {
      const [stream, args] = LONG(stateDir)[op];
      const { child, exited } = await serverWithCapture(mock, stream, args, stateDir);
      const at = Date.now();
      if (name === "stdin") child.stdin.end(); else child.kill(name);
      assert.equal(await exited, name === "stdin" ? 0 : 143);
      assert.ok(Date.now() - at < 5_000, `${Date.now() - at} ms`);
      assert.equal(receivers(stream).wifi, OTHER);
    } finally { fs.rmSync(stateDir, { recursive: true, force: true }); }
  }));
}

test("[A:TOOL-766h] a stream that a killed server left is replaced without takeOver, and nothing is given back", () => withDevice(WIFI_ONLY, async ({ mock, call, wifi, receivers }) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-stream-"));
  try {
    const [stream, args] = LONG(stateDir).record_analyze;
    const { child, exited } = await serverWithCapture(mock, stream, args, stateDir);
    const left = receivers(stream).wifi;
    assert.match((await call(...CAPTURE.audio)).error, /takeOver: true/, "a server that lives keeps its stream");
    child.kill("SIGKILL");
    await exited;
    assert.equal(receivers(stream).wifi, left);
    assert.ok(!fs.existsSync(path.join(stateDir, "streams")), "no file is written");
    const next = await call(...CAPTURE.audio);
    assert.equal(next.error, null, next.error);
    assert.deepEqual(next.data.warnings, [`The audio stream over Wi-Fi went to ${left}, where no program of this computer receives it, and was replaced.`]);
    assert.equal(receivers(stream).wifi, null);
  } finally { fs.rmSync(stateDir, { recursive: true, force: true }); }
}));

test("[A:TOOL-766h] only a free port of this computer lets a start replace a stream without takeOver", () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
  const program = dgram.createSocket("udp4");
  await new Promise((resolve) => program.bind(0, "0.0.0.0", resolve));
  const { port } = program.address();
  wifi.redirect("audio", `127.0.0.1:${port}`, OPTIONS.audio);
  assert.match((await call(...CAPTURE.audio)).error, /takeOver: true/, "a program receives there");
  await new Promise((resolve) => program.close(resolve));
  wifi.redirect("audio", `127.0.0.2:${port}`, OPTIONS.audio);
  assert.match((await call(...CAPTURE.audio)).error, /takeOver: true/, "the address is none of this computer");
  wifi.redirect("audio", `127.0.0.1:${port}`, OPTIONS.audio);
  assert.match((await call("c64_stream", { op: "start", stream: "audio", target: THIRD })).text, /where no program of this computer receives it/);
}));

for (const [stream, tool, args] of [
  ["audio", "c64_sound", { op: "capture_samples", count: 384 }], ["video", "c64_graphics", { op: "capture_frame", count: 2 }],
  ["video", "c64_graphics", { op: "record", durationMs: 1000 }], ["video", "c64_debug", { op: "profile_border", markers: [{ color: 2, name: "a" }], idleColor: 0, frames: 2 }],
]) {
  test(`cancelling ${args.op} while auto waits for the first wired packet ends the wired stream and gives the user's one back`, () => withDevice({ wiredArrives: false }, async ({ call, receivers }) => {
    await call("c64_stream", { op: "start", stream, target: THIRD, interface: "ethernet" });
    const abort = new AbortController();
    const running = call(tool, args, { signal: abort.signal });
    await until(() => receivers(stream).wired !== THIRD);
    await pause(200);
    abort.abort();
    assert.match(JSON.stringify(await running), /cancel|abort/i);
    assert.deepEqual(receivers(stream), { wired: THIRD, wifi: null });
  }));
}

test("a note of a cancelled call is shown once, to its own session, and only while it holds", () => withDevice(WIFI_ONLY, async ({ call, wifi }) => {
  const as = (session, run) => runHttpExchange({ headers: session ? { "mcp-session-id": session } : {} }, new EventEmitter(), run);
  const cancelled = async (session) => {
    wifi.startAnswer = (_stream, target) => (target === THIRD ? FAILED : "ok");
    const abort = new AbortController();
    const running = as(session, () => call("c64_sound", { op: "capture_samples", count: 60_000 }, { signal: abort.signal }));
    await until(() => wifi.streams.audio && wifi.streams.audio.receiver !== THIRD);
    abort.abort();
    assert.match((await running).error, /cancel/i);
    assert.equal(wifi.streams.audio, null);
  };
  const start = () => { wifi.startAnswer = () => "ok"; return as("a", () => call("c64_stream", { op: "start", stream: "audio", target: THIRD })); };
  const capture = (session) => as(session, () => call(...CAPTURE.audio)).then((result) => (result.data.warnings ?? []).join(" "));
  await start();
  await cancelled("a");
  assert.equal(await capture("b"), "");
  assert.equal(await capture(undefined), "");
  assert.match(await capture("a"), /could not be restarted toward 127\.0\.0\.1:19/);
  assert.equal(await capture("a"), "", "it is shown once");
  await start();
  await cancelled("a");
  assert.ok(!/could not/.test((await start()).text), "a start changes what the note says");
  assert.ok(!/could not/.test(await capture("a")));
  await cancelled("a");
  assert.ok(!/could not/.test((await as("a", () => call("c64_stream", { op: "stop", stream: "audio" }))).text));
  assert.equal(await capture("a"), "");
  await start();
  await cancelled(undefined);
  assert.equal(await capture(undefined), "", "a client without a session cannot be told apart from another one");
}));

test("a capture that fails names the wired stream of another client that it ended", () => withDevice({ wiredArrives: false, wifi: false }, async ({ call, state }) => {
  for (const link of ["auto", "ethernet"]) {
    state.streams.audio = { active: true, target: OTHER, address: "127.0.0.2", packetsSent: 0 };
    const { error } = await call("c64_sound", { op: "capture_samples", count: 384, interface: link });
    assert.match(error, /went to 127\.0\.0\.2:9, which gets it no more/, link);
  }
}));

test("[A:TOOL-766i] a call that is missing is asked once, and again after the device was away or got other firmware", async () => {
  const mock = await startMockC64Server();
  let away = false;
  let version = "3.14";
  const requests = [];
  const proxy = http.createServer(async (request, response) => {
    requests.push(request.url.replace(/\?.*/, ""));
    if (away) return response.destroy();
    if (request.url === "/v1/info") return response.setHeader("Content-Type", "application/json").end(JSON.stringify({ product: "Ultimate 64", firmware_version: version, errors: [] }));
    const answer = await fetch(mock.baseUrl + request.url, { method: request.method });
    response.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") ?? "application/json" }).end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const client = new C64Client(`http://127.0.0.1:${proxy.address().port}`);
  const asked = async () => {
    requests.length = 0;
    for (let i = 0; i < 2; i += 1) { await client.captureFrames({ count: 1 }); await client.captureSamples({ count: 384 }); }
    return ["/v1/streams", "/v1/machine:screenshot"].map((url) => requests.filter((each) => each === url).length);
  };
  try {
    await client.info();
    assert.deepEqual(await asked(), [1, 1]);
    await client.info();
    assert.deepEqual(await asked(), [0, 0]);
    version = "3.15";
    await client.info();
    assert.deepEqual(await asked(), [1, 1]);
    away = true;
    await assert.rejects(() => client.info());
    away = false;
    await pause(3_100);
    assert.deepEqual(await asked(), [1, 1]);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
    await mock.close();
  }
});
