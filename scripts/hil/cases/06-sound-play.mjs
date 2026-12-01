// c64_sound: operations that play on the active backend, with audio or SID-register evidence.
import fs from "node:fs";
import path from "node:path";
import { assert, sleep } from "../lib.mjs";
import { inputs } from "./04-sound-offline.mjs";

const J = (v) => JSON.stringify(v);
const bytesOf = (v) => Buffer.from(String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, ""), "hex");
export const sidRegs = async (c) => bytesOf((await c.must("c64_memory", { op: "read", address: "$D400", length: 29 })).val);
const STREAM = (c) => !c.isVice && !c.isU2; // PCM capture is available on C64U/U64 only

/** RMS of a capture_samples result (16-bit stereo PCM). */
async function rms(c, count = 8192) {
  const r = await c.must("c64_sound", { op: "capture_samples", count, encoding: "base64" }, { timeoutMs: 60000 });
  const d = r.val;
  const b64 = d.samples?.data ?? d.data ?? d.pcm ?? d.base64;
  assert.ok(b64, `no PCM in capture_samples result: ${J(d).slice(0, 300)}`);
  const raw = typeof b64 === "string" && b64.startsWith("[") ? Buffer.from((r.text.match(/"data":"([A-Za-z0-9+/=]{100,})"/) ?? [])[1] ?? "", "base64") : Buffer.from(b64, "base64");
  let sum = 0, n = 0;
  for (let k = 0; k + 1 < raw.length; k += 2) { const v = raw.readInt16LE(k); sum += v * v; n++; }
  return { rms: Math.sqrt(sum / Math.max(1, n)), samples: n };
}

/** Evidence that the SID is producing sound: a gate bit and a frequency on any voice (registers), or PCM energy. */
export async function assertSound(c, label) {
  // U2 family: no audio stream, and the SID registers read back as $FF through DMA, so there is no evidence to check.
  if (c.isU2) return;
  if (STREAM(c)) {
    let best = 0;
    for (let t = 0; t < 4; t++) { best = Math.max(best, (await rms(c)).rms); if (best > 200) break; await sleep(300); }
    assert.ok(best > 200, `${label}: no audio energy (RMS ${best.toFixed(1)})`);
    return;
  }
  let seen = false;
  for (let t = 0; t < 10 && !seen; t++) {
    const r = await sidRegs(c);
    seen = [0, 7, 14].some((o) => (r[o + 4] & 1) && (r[o] | r[o + 1]) !== 0) && (r[24] & 15) > 0;
    if (!seen) await sleep(150);
  }
  assert.ok(seen, `${label}: no gated voice with a frequency in the SID registers`);
}

export async function assertQuiet(c, label) {
  if (c.isU2) return;
  if (STREAM(c)) {
    await sleep(700); // the capture stream lags the SID by a few hundred milliseconds
    const q = await rms(c);
    assert.ok(q.rms < 80, `${label}: audio still present (RMS ${q.rms.toFixed(1)})`);
    return;
  }
  const r = await sidRegs(c);
  assert.ok(![0, 7, 14].some((o) => r[o + 4] & 1), `${label}: a voice gate is still set`);
}

export default {
  "c64_sound.set_volume": {
    async run(c) {
      const r = await c.must("c64_sound", { op: "set_volume", volume: 9, filterMode: 0 });
      assert.equal(r.val.appliedVolume, 9);
      if (c.isVice) assert.equal((await sidRegs(c))[24] & 15, 9);
      else if (!c.isU2) assert.ok((await c.must("c64_sound", { op: "silence_all" })).ok);
      await c.mustFail("c64_sound", { op: "set_volume", volume: 99 });
    },
  },
  "c64_sound.note_on": {
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      await c.must("c64_sound", { op: "note_on", voice: 2, note: "A4", waveform: "pulse", pulseWidth: 2048, attack: 0, decay: 0, sustain: 15, release: 0 });
      if (c.isVice) {
        const r = await sidRegs(c);
        assert.equal(r[7] | (r[8] << 8), 7493, "A4 frequency register (PAL)");
        assert.ok(r[11] & 1 && r[11] & 0x40, "voice 2 gate and pulse waveform");
      }
      await assertSound(c, "note_on");
      await c.must("c64_sound", { op: "silence_all" });
    },
  },
  "c64_sound.note_off": {
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      await c.must("c64_sound", { op: "note_on", voice: 1, note: "C4", waveform: "saw", attack: 0, decay: 0, sustain: 15, release: 0 });
      await c.must("c64_sound", { op: "note_off", voice: 1 });
      if (c.isVice) assert.equal((await sidRegs(c))[4] & 1, 0, "gate still set after note_off");
      await c.must("c64_sound", { op: "silence_all" });
    },
  },
  "c64_sound.silence_all": {
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      for (const v of [1, 2, 3]) await c.must("c64_sound", { op: "note_on", voice: v, note: "E4", waveform: "tri", sustain: 15 });
      await c.must("c64_sound", { op: "silence_all", verify: true });
      await assertQuiet(c, "silence_all");
    },
  },
  "c64_sound.reset": {
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      await c.must("c64_sound", { op: "note_on", voice: 1, note: "G4", waveform: "pulse", sustain: 15 });
      await c.must("c64_sound", { op: "reset", hard: true });
      await assertQuiet(c, "reset");
      if (c.isVice) assert.equal((await sidRegs(c)).slice(0, 25).every((b) => b === 0), true, "hard reset did not clear the registers");
    },
  },
  "c64_sound.capture_samples": {
    skip: { vice: "unsupported per c64://platform/status", u2: "unsupported per c64://platform/status" },
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      const quiet = await rms(c, 4096);
      await c.must("c64_sound", { op: "note_on", voice: 1, note: "A3", waveform: "saw", sustain: 15 });
      await sleep(300);
      const loud = await rms(c, 4096);
      await c.must("c64_sound", { op: "silence_all" });
      assert.ok(quiet.samples > 1000, "too few samples");
      assert.ok(loud.rms > quiet.rms * 3 + 50, `tone RMS ${loud.rms.toFixed(0)} not above quiet RMS ${quiet.rms.toFixed(0)}`);
    },
  },
  "c64_sound.play": {
    weak: { u2: "no audio evidence exists on the U2 (registers read $FF, no stream)" },
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sound", { op: "play", inputPath: i.score, durationSeconds: 10 }, { timeoutMs: 120000 });
      assert.ok(J(r.val).length > 20);
      await assertSound(c, "play score");
      if (!c.isVice) {
        await c.must("c64_sound", { op: "silence_all" });
      }
    },
  },
  "c64_sound.generate": {
    async run(c) {
      const r = await c.must("c64_sound", { op: "generate", seed: 5, style: "chiptune", steps: 8 }, { timeoutMs: 120000 });
      assert.ok(J(r.val).length > 20);
      await assertSound(c, "generate");
    },
  },
  "c64_sound.compile_play": {
    async run(c) {
      const i = await inputs(c);
      const dry = await c.must("c64_sound", { op: "compile_play", sidwave: i.text, dryRun: true, outputPath: path.join(i.dir, "cp.prg") });
      assert.ok(fs.statSync(path.join(i.dir, "cp.prg")).size > 100, "dry run PRG missing");
      assert.ok(J(dry.val).length > 20);
      await c.must("c64_sound", { op: "compile_play", sidwave: i.text }, { timeoutMs: 120000 });
      await assertSound(c, "compile_play");
    },
  },
  "c64_sound.play_preset": {
    async run(c) {
      const r = await c.must("c64_sound", { op: "play_preset", preset: "chiptune_drive", verify: false }, { timeoutMs: 120000 });
      assert.ok(J(r.val).length > 20);
      await assertSound(c, "play_preset");
    },
  },
  "c64_sound.pipeline": {
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sound", { op: "pipeline", sidwave: i.text, waitBeforeCaptureMs: 500, analysisDurationSeconds: 1 }, { timeoutMs: 180000 });
      assert.ok(J(r.val).length > 50);
      if (c.isVice) await assertSound(c, "pipeline"); // the score keeps playing after the analysis
    },
    timeoutMs: 200000,
  },
  "c64_sound.analyze": {
    async run(c) {
      const i = await inputs(c);
      // A host WAV needs no device: analyse a rendered score.
      const wav = path.join(i.dir, "an.wav");
      await c.must("c64_sound", { op: "render", inputPath: i.score, durationSeconds: 3, outputPath: wav, overwrite: true }, { timeoutMs: 300000 });
      const r = await c.must("c64_sound", { op: "analyze", wavPath: wav });
      assert.ok(J(r.val).length > 50);
      assert.doesNotMatch(J(r.val), /silent":\s*true|"silence":\s*true/i);
    },
    timeoutMs: 320000,
  },
  "c64_sound.record_analyze": {
    weak: "checks only that a result is returned",
    skip: { vice: "needs a host microphone or the Ultimate audio stream; not available in the harness", u2: "unsupported: no audio stream on the U2 family and no host microphone in the harness" },
    async run(c) {
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      await c.must("c64_sound", { op: "note_on", voice: 1, note: "A3", waveform: "saw", sustain: 15 });
      const r = await c.must("c64_sound", { op: "record_analyze", durationSeconds: 1 }, { timeoutMs: 120000 });
      await c.must("c64_sound", { op: "silence_all" });
      assert.ok(J(r.val).length > 50);
    },
  },
  "c64_sound.audition_sfx": {
    needsRunner: true,
    async run(c) {
      const r = await c.must("c64_sound", { op: "audition_sfx", sfxPreset: "shot" }, { timeoutMs: 120000 });
      assert.match(J(r.val), /cycle|accepted|started/i);
    },
  },
  "c64_sound.play_sid_file": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const i = await inputs(c);
      await c.must("c64_disk", { op: "upload", inputPath: i.sid, path: c.deviceDir, overwrite: true });
      await c.must("c64_sound", { op: "play_sid_file", path: `${c.deviceDir}/Biosphere.sid`, songnr: 1 }, { timeoutMs: 120000 });
      await sleep(1500);
      await assertSound(c, "play_sid_file");
      await c.must("c64_sound", { op: "silence_all" });
      if (!c.runnerBroken) await c.detach(); // the Ultimate SID player keeps the machine until a PRG starts
    },
  },
  "c64_sound.play_mod_file": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const i = await inputs(c);
      await c.must("c64_disk", { op: "upload", inputPath: i.mod, path: c.deviceDir, overwrite: true });
      await c.must("c64_sound", { op: "play_mod_file", path: `${c.deviceDir}/tin_robot.mod` }, { timeoutMs: 120000 });
      await sleep(1500);
      if (STREAM(c)) assert.ok((await rms(c)).rms > 100, "no MOD audio");
      if (!c.runnerBroken) await c.detach(); // the Ultimate MOD player keeps the machine until a PRG starts
    },
  },
};
