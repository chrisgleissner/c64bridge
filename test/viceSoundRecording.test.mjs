// The recording of VICE's own sound, against a monitor that behaves as sound.c and soundwav.c do (see the real-VICE test).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { recordViceSound, wavFile } from "../src/vice/soundRecording.js";

const originalPlatform = getPlatformStatus().id;
test.after(() => setPlatform(originalPlatform));
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const RATE = 44_100;

/** A stereo or mono square wave of 440 Hz behind the settling swing of 0.1 s. */
function viceWav(seconds, channels) {
  const frames = Math.round((seconds + 0.1) * RATE);
  const samples = new Int16Array(frames * channels);
  for (let i = 0; i < frames; i += 1) {
    const value = i < RATE / 10 ? -15_000 : Math.sin((2 * Math.PI * 440 * i) / RATE) * 8_000;
    for (let c = 0; c < channels; c += 1) samples[i * channels + c] = value;
  }
  return wavFile({ samples, channels });
}

/** The resources and the two monitors of a VICE. `produce` is what the CPU run writes into the recording file. */
function fakeVice({ warp = true, produce = (file) => fs.writeFileSync(file, viceWav(1.2, 1)), resources = {} } = {}) {
  const state = new Map(Object.entries({
    Sound: 0, SoundVolume: 80, SoundSampleRate: 48_000, Speed: 100, SoundDeviceName: "dummy", SoundDeviceArg: "",
    SoundRecordDeviceName: "", MonitorServer: 0, MonitorServerAddress: "ip4://127.0.0.1:6510", ...resources,
  }));
  const before = new Map(state);
  const log = [];
  const vice = { state, before, log, warp, running: false, server: undefined, during: undefined };
  const listen = (port) => {
    vice.server = net.createServer((socket) => {
      let pending = "";
      socket.on("data", (data) => {
        pending += data;
        for (let end; (end = pending.indexOf("\n")) >= 0;) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          const cleared = /^resset "(\w+)" "\\x00"$/.exec(line);
          if (cleared) state.set(cleared[1], "");
          else if (line === "warp") socket.write(`Warp mode is ${vice.warp ? "on" : "off"}.\n`);
          else if (line === "warp off" || line === "warp on") vice.warp = line === "warp on";
          else if (line.startsWith("print $")) socket.write(`\t${Number.parseInt(line.slice(7), 16)}\n`);
        }
      });
    });
    return new Promise((resolve) => vice.server.listen(port, "127.0.0.1", resolve));
  };
  vice.listen = listen;
  vice.client = {
    async resourceGet(name) { return { type: typeof state.get(name) === "string" ? "string" : "int", value: state.get(name) }; },
    async resourceSet(name, value) {
      if (value === "") throw new Error("BM error 0x80 (incorrect command length)");
      log.push([name, value]);
      state.set(name, value);
      if (name !== "MonitorServer") return;
      if (value === 1) await listen(Number(/:(\d+)$/.exec(state.get("MonitorServerAddress"))[1]));
      else await new Promise((resolve) => vice.server.close(resolve));
    },
    async exitMonitor() {
      vice.running = true;
      vice.during = { warp: vice.warp, ...Object.fromEntries(state) };
      produce(state.get("SoundDeviceArg"));
    },
    async info() { vice.running = false; },
  };
  return vice;
}

const assertRestored = (vice, warp = true) => {
  assert.deepEqual(Object.fromEntries(vice.state), Object.fromEntries(vice.before));
  assert.equal(vice.warp, warp);
  assert.equal(vice.running, false);
  assert.equal(vice.server.listening, false);
  if (vice.during) assert.ok(!fs.existsSync(path.dirname(vice.during.SoundDeviceArg)), "the temporary directory is gone");
};

test("a recording drops the settling swing, runs without warp at double speed and leaves VICE as it was", async () => {
  const vice = fakeVice();
  const { samples, channels } = await recordViceSound(vice.client, { seconds: 1 });
  assert.equal(channels, 1);
  assert.equal(samples.length, RATE);
  assert.ok(Math.max(...samples.map(Math.abs)) <= 8_000, "the first 0.1 s is not in it");
  const { warp, Sound, SoundDeviceName, SoundSampleRate, Speed, SoundVolume } = vice.during;
  assert.deepEqual([warp, Sound, SoundDeviceName, SoundSampleRate, Speed, SoundVolume], [false, 1, "wav", 88_200, 200, 100]);
  assertRestored(vice);
});

test("a text monitor that VICE already has stays on, and warp stays off", async () => {
  const port = await new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
  const vice = fakeVice({ warp: false, resources: { MonitorServer: 1, MonitorServerAddress: `ip4://127.0.0.1:${port}`, SoundDeviceName: "" } });
  await vice.listen(port);
  await recordViceSound(vice.client, { seconds: 1 });
  assert.ok(!vice.log.some(([name]) => name.startsWith("MonitorServer")));
  assert.deepEqual(Object.fromEntries(vice.state), Object.fromEntries(vice.before));
  assert.equal(vice.warp, false);
  assert.ok(vice.server.listening);
  await new Promise((resolve) => vice.server.close(resolve));
});

test("a cancelled, a stalled and a mute recording put everything back and say what to do", async () => {
  const cancel = new AbortController();
  let vice = fakeVice({ produce: () => cancel.abort(new DOMException("cancelled", "AbortError")) });
  await assert.rejects(recordViceSound(vice.client, { seconds: 30, signal: cancel.signal }), { name: "AbortError" });
  assertRestored(vice);
  vice = fakeVice({ produce: (file) => fs.writeFileSync(file, viceWav(0.2, 1)) });
  await assert.rejects(recordViceSound(vice.client, { seconds: 30, stallMs: 100 }), /stopped producing sound: close/);
  assertRestored(vice);
  vice = fakeVice({ produce: () => {} });
  await assert.rejects(recordViceSound(vice.client, { seconds: 1, stallMs: 100 }), /must run on this computer/);
  assertRestored(vice);
});

test("a recording of VICE's own is not replaced", async () => {
  const vice = fakeVice({ resources: { SoundRecordDeviceName: "wav" } });
  await assert.rejects(recordViceSound(vice.client, { seconds: 1 }), /stop that recording/);
  assert.deepEqual(vice.log, []);
});

/** c64_sound on a VICE backend whose monitor is the fake one. */
function call(vice, type = "vice") {
  setPlatform("vice");
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({ type, withExclusiveMonitor: (fn) => fn(vice.client) });
  client.activeType = type;
  return (args, platform = type) => toolRegistry.invoke("c64_sound", args, { client, logger, rag: {}, setPlatform, platform: { id: platform, features: [], limitedFeatures: [] } });
}

knowledgeTest(["SWV-310"], "record_analyze on VICE names VICE as the source, hears both channels and keeps the WAV file", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vice-sound-mock-"));
  try {
    const vice = fakeVice({ produce: (file) => fs.writeFileSync(file, viceWav(1.2, 2)) });
    const invoke = call(vice);
    const outputPath = path.join(directory, "tune.wav");
    const result = await invoke({ op: "record_analyze", durationSeconds: 1, outputPath, interface: "wifi" });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.analysis.source, "vice");
    assert.equal(data.analysis.durationSeconds, 1);
    assert.equal(data.analysis.voices[0].detected_notes[0].note, "A4");
    assert.equal(data.capture.outputPath, fs.realpathSync(outputPath));
    assert.match(data.capture.warnings[0], /interface/);
    assert.equal(fs.statSync(outputPath).size, 44 + RATE * 4);

    const mono = JSON.parse((await call(fakeVice())({ op: "record_analyze", durationSeconds: 1 })).content[0].text);
    assert.equal(mono.analysis.voices[0].detected_notes[0].note, "A4");
    assert.equal(mono.capture, undefined);

    const refused = await invoke({ op: "record_analyze", durationSeconds: 1, outputPath });
    assert.match(refused.content[0].text, /pass overwrite: true/);
    const replaced = await call(fakeVice())({ op: "record_analyze", durationSeconds: 1, outputPath, overwrite: true });
    assert.equal(replaced.isError, undefined, JSON.stringify(replaced.content));
    assert.equal(fs.statSync(outputPath).size, 44 + RATE * 2);
    const unwritable = await call(fakeVice())({ op: "record_analyze", durationSeconds: 1, outputPath: path.join(outputPath, "below-a-file.wav") });
    assert.equal(unwritable.isError, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a long recording and outputPath are for VICE only", async () => {
  const long = await call(fakeVice())({ op: "record_analyze", durationSeconds: 60 }, "c64u");
  assert.match(long.content[0].text, /above 30 needs the vice backend/);
  const u2 = await call(fakeVice(), "u2")({ op: "record_analyze", durationSeconds: 1, outputPath: path.join(os.tmpdir(), "never-written.wav") });
  assert.match(u2.content[0].text, /outputPath needs the vice backend/);
});

test("an analysis on VICE that cannot record reports the reason of VICE, not the microphone", async () => {
  const vice = fakeVice({ resources: { SoundRecordDeviceName: "wav" } });
  const result = await call(vice)({ op: "analyze", durationSeconds: 1 });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No measurement: VICE is recording sound itself/);
  assert.doesNotMatch(result.content[0].text, /microphone|naudiodon/);
});
