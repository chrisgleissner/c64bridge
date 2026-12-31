// c64_sound record_analyze on VICE records the sound that VICE computes (no audio hardware, no PortAudio).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const originalPlatform = getPlatformStatus().id;
test.before(() => setPlatform("vice"));
test.after(() => setPlatform(originalPlatform));
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const SETTINGS = ["Sound", "SoundVolume", "SoundSampleRate", "Speed", "SoundDeviceName", "SoundDeviceArg", "SoundRecordDeviceName", "MonitorServer", "MonitorServerAddress"];

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

async function withVice(vice, args, fn) {
  const names = ["VICE_TEST_TARGET", "VICE_BINARY", "VICE_PORT", "VICE_HOST", "VICE_WARP", "VICE_VISIBLE", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { VICE_BINARY: vice.binary });
  for (const name of names.filter((name) => name.startsWith("XDG_"))) if (vice.env[name] !== undefined) process.env[name] = vice.env[name];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vice-sound-test-"));
  try {
    await withViceLock(async () => {
      const backend = new ViceBackend({ host: "127.0.0.1", port: await freePort(), visible: false, args });
      const client = new C64Client("http://127.0.0.1:1");
      client.facadePromise = Promise.resolve(backend);
      client.activeType = "vice";
      const call = (name, callArgs, signal) => toolRegistry.invoke(name, callArgs, { client, logger, platform: getPlatformStatus(), ...(signal ? { signal } : {}) });
      const settings = () => backend.withMonitor(async (monitor) => {
        const values = {};
        for (const name of SETTINGS) values[name] = (await monitor.resourceGet(name)).value;
        return values;
      });
      const poke = async (address, bytes) => assert.ok(!(await call("c64_memory", { op: "write", address, bytes: `$${Buffer.from(bytes).toString("hex")}` })).isError);
      /** Sawtooth with instant attack and full sustain on voice 1 to 3, volume 15. */
      const note = async (voice, frequency, clock = 985_248) => {
        const register = Math.round((frequency * 16_777_216) / clock);
        await poke(`$${(0xd400 + (voice - 1) * 7).toString(16)}`, [register & 255, register >> 8, 0, 8, 0x21, 0, 0xf0]);
        await poke("$D418", [15]);
      };
      const record = async (callArgs, signal) => {
        const result = await call("c64_sound", { op: "record_analyze", ...callArgs }, signal);
        return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
      };
      try {
        await backend.readMemory(0x0400, 1);
        await fn({ backend, call, settings, poke, note, record, directory });
      } finally {
        await ViceBackend.endAllSessions();
        await backend.poweroff().catch(() => {});
      }
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const sounding = (data) => data.analysis.voices[0].detected_notes.filter((entry) => entry.note !== null);
function assertNote(data, name, seconds) {
  assert.equal(data.analysis.source, "vice");
  assert.ok(Math.abs(data.analysis.durationSeconds - seconds) < 0.001, `${data.analysis.durationSeconds} s`);
  const longest = sounding(data).sort((a, b) => b.duration_ms - a.duration_ms)[0];
  assert.equal(longest?.note, name, JSON.stringify(data.analysis.voices));
  assert.ok(Math.abs(longest.deviation_cents) < 10, `${longest.deviation_cents} cents`);
  assert.ok(longest.duration_ms > seconds * 800, `${longest.duration_ms} ms`);
}

knowledgeTest(["SWV-310"], "record_analyze on VICE hears the note that the SID plays, from each voice, and silence as silence", async (t) => {
  const vice = gateVice(t);
  if (!vice) return;
  await withVice(vice, [], async ({ settings, poke, note, record }) => {
    const before = await settings();
    assert.equal((await record({ durationSeconds: 1 })).data.analysis.pitch.verdict, "silent");
    await note(1, 440);
    assertNote((await record({ durationSeconds: 2 })).data, "A4", 2);
    for (const [voice, frequency, name] of [[2, 261.63, "C4"], [3, 659.26, "E5"]]) {
      await poke("$D400", new Array(21).fill(0));
      await note(voice, frequency);
      assertNote((await record({ durationSeconds: 1.5 })).data, name, 1.5);
    }
    await note(1, 440);
    await note(2, 554.37);
    const chord = (await record({ durationSeconds: 1.5 })).data.analysis;
    assert.notEqual(chord.pitch.verdict, "silent");
    assert.ok(chord.global_metrics.max_rms > 0.05);
    assert.deepEqual(await settings(), before, "VICE has its settings again");
  });
});

test("record_analyze on VICE keeps the settings after a cancel, with the sound off, paused, for two calls and for a WAV file", async (t) => {
  const vice = gateVice(t);
  if (!vice) return;
  await withVice(vice, [], async ({ backend, call, settings, note, record, directory }) => {
    await note(1, 440);
    await backend.withMonitor((monitor) => monitor.resourceSet("Sound", 0));
    const before = await settings();

    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 1_500);
    const started = Date.now();
    const cancelled = await record({ durationSeconds: 60 }, cancel.signal);
    assert.equal(cancelled.result.isError, true);
    assert.match(cancelled.result.content[0].text, /cancel/i);
    assert.ok(Date.now() - started < 20_000, "the cancellation ended the recording");
    assert.deepEqual(await settings(), before);

    const [first, second] = await Promise.all([record({ durationSeconds: 1 }), record({ durationSeconds: 1 })]);
    assertNote(first.data, "A4", 1);
    assertNote(second.data, "A4", 1);
    assert.deepEqual(await settings(), before, "the sound is off again");

    assert.ok(!(await call("c64_system", { op: "pause" })).isError);
    const paused = await record({ durationSeconds: 1 });
    assert.equal(paused.result.isError, true);
    assert.match(paused.result.content[0].text, /Resume/);
    assert.ok(backend.isCpuStopped(), "still paused");
    assert.ok(!(await call("c64_system", { op: "resume" })).isError);

    const outputPath = path.join(directory, "tune.wav");
    const kept = await record({ durationSeconds: 1, outputPath });
    assert.equal(kept.data.capture.outputPath, fs.realpathSync(outputPath));
    const wav = fs.readFileSync(outputPath);
    assert.equal(wav.toString("latin1", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(24), 44_100);
    assert.equal(wav.length, 44 + 44_100 * 2 * wav.readUInt16LE(22));
    const refused = await record({ durationSeconds: 1, outputPath });
    assert.match(refused.result.content[0].text, /overwrite/);
    assert.ok(!(await record({ durationSeconds: 0.5, outputPath, overwrite: true })).result.isError);
    assert.ok(fs.statSync(outputPath).size < wav.length);
  });
});

test("record_analyze on an NTSC VICE hears the note", async (t) => {
  const vice = gateVice(t);
  if (!vice) return;
  await withVice(vice, ["-ntsc"], async ({ note, record }) => {
    await note(1, 440, 1_022_727);
    assertNote((await record({ durationSeconds: 2 })).data, "A4", 2);
  });
});
