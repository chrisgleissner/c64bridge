// Arguments that change behaviour: sound operations that play on the active backend.
import fs from "node:fs";
import path from "node:path";
import { assert, sleep } from "../lib.mjs";
import { inputs } from "./04-sound-offline.mjs";
import { assertQuiet, assertSound, sidRegs } from "./06-sound-play.mjs";

const J = (v) => JSON.stringify(v);

export default {
  "(args) sound playback: play options, note_on frequency and system, generate options, presets, audition effects": {
    timeoutMs: 400000,
    async run(c) {
      const i = await inputs(c);
      const silence = async () => { await c.must("c64_sound", { op: "silence_all" }); };
      // play: inline sidwave, song, voices, sids, system, from, configure, outputDir, durationSeconds.
      const p = (await c.must("c64_sound", { op: "play", sidwave: i.text, from: "sidwave", song: 0, system: "PAL", configure: true, durationSeconds: 8, outputDir: path.join(c.work, "play-out") }, { timeoutMs: 180000 })).val;
      assert.ok(J(p).length > 30);
      await assertSound(c, "play sidwave inline");
      await silence();
      // sids and voices apply to a MOD file (it is converted to a score first).
      const mod = await c.call("c64_sound", { op: "play", inputPath: i.mod, sids: 1, voices: 3, durationSeconds: 6 }, { timeoutMs: 240000 });
      assert.ok(mod.ok, mod.text.slice(0, 300));
      await assertSound(c, "play mod with sids and voices");
      await silence();
      const sidPlay = await c.call("c64_sound", { op: "play", inputPath: i.sid, from: "sid", song: 1, system: "PAL", configure: false, durationSeconds: 6 }, { timeoutMs: 180000 });
      assert.ok(sidPlay.ok || /sid/i.test(sidPlay.text), sidPlay.text.slice(0, 300));
      await silence();
      // pipeline accepts the legacy cpg input in place of sidwave.
      const legacy = (await c.must("c64_sound", { op: "pipeline", cpg: i.text, waitBeforeCaptureMs: 300, analysisDurationSeconds: 1 }, { timeoutMs: 240000 })).val;
      assert.ok(J(legacy).length > 50);
      await silence();
      // note_on frequencyHz and system: 440 Hz is $1D45 on PAL and $1CD6 on NTSC; the registers show it on VICE.
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      for (const [system, reg] of [["PAL", 7493], ["NTSC", 7218]]) {
        await c.must("c64_sound", { op: "note_on", voice: 1, frequencyHz: 440, system, waveform: "tri", sustain: 15 });
        if (c.isVice) { const r = await sidRegs(c); assert.ok(Math.abs((r[0] | (r[1] << 8)) - reg) <= 2, `440 Hz on ${system}: ${(r[0] | (r[1] << 8))} vs ${reg}`); }
      }
      await silence();
      // generate: pattern, root, tempoMs, waveform, preset, system, includeScore, configure.
      const g1 = (await c.must("c64_sound", { op: "generate", seed: 2, root: "D3", pattern: "0 3 7 12", tempoMs: 120, waveform: "saw", preset: "expression", system: "PAL", includeScore: true, configure: true, steps: 8 }, { timeoutMs: 180000 })).val;
      assert.ok(J(g1).length > 100);
      await assertSound(c, "generate with options");
      await silence();
      // play_preset: includeScore, configure, platforms, restoreActiveBackend, verification timing.
      const pp = (await c.must("c64_sound", { op: "play_preset", preset: "acid_line", includeScore: true, configure: true, platforms: [c.isVice ? "vice" : c.isU2 ? "u2" : "c64u"], restoreActiveBackend: true, verify: !c.isU2 && !c.isVice, analysisDurationSeconds: 1, waitBeforeCaptureMs: 500 }, { timeoutMs: 240000 })).val;
      assert.ok(J(pp).length > 100);
      await assertSound(c, "play_preset acid_line");
      await silence();
      // audition_sfx: sidwave score with effects, effect index, voice; and inputPath.
      const sfxScore = path.join(c.work, "sfx.yaml");
      fs.writeFileSync(sfxScore, `sidwave: "1.4"\ntitle: sfx\ntempo: 120\nmode: PAL\nspeed: 1\nvoices:\n  - id: 1\n    name: V1\n    instrument: "lib:lead_pwm"\n    patterns:\n      p:\n        groove: "C4 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~"\n        length: 0.25\n        bars: 1\neffects:\n  blip:\n    priority: 4\n    steps:\n      - { freq: 2000, wave: pulse, pulse: 0.5, adsr: [0, 0, 12, 4] }\n      - { freq: 1000 }\n      - { gate: false, wait: 2 }\ntimeline:\n  - section: A\n    bars: 1\n    layers:\n      v1: p\n`);
      const au = await c.call("c64_sound", { op: "audition_sfx", inputPath: sfxScore, effect: 0, voice: 2 }, { timeoutMs: 180000 });
      assert.ok(au.ok, `audition_sfx with effect and voice: ${au.text.slice(0, 300)}`);
      assert.match(J(au.data), /cycle|accepted|started/i);
      const au2 = await c.call("c64_sound", { op: "audition_sfx", sidwave: fs.readFileSync(sfxScore, "utf8"), effect: 0 }, { timeoutMs: 180000 });
      assert.ok(au2.ok, au2.text.slice(0, 300));
      await silence();
    },
  },
  "(args) sound verification: pipeline silence checks, analyze and record_analyze options": {
    skip: { vice: "needs the Ultimate audio stream (silence and recording checks)", u2: "needs the Ultimate audio stream" },
    timeoutMs: 400000,
    async run(c) {
      const i = await inputs(c);
      // pipeline with silence checks before and after.
      await c.must("c64_sound", { op: "silence_all" });
      const r = (await c.must("c64_sound", { op: "pipeline", sidwave: i.text, output: "prg", configure: true, waitBeforeCaptureMs: 500, analysisDurationSeconds: 1, expectedSidwave: i.text, verifySilenceBefore: true, verifySilenceAfter: true, silenceDurationSeconds: 1, silenceRmsThreshold: 0.02, silenceWaitMs: 300, postSilenceWaitMs: 300 }, { timeoutMs: 300000 })).val;
      assert.match(J(r), /silence/i, "the silence checks are not in the result");
      // analyze with a recording: durationSeconds, expectedSidwave, request.
      await c.must("c64_sound", { op: "set_volume", volume: 15 });
      await c.must("c64_sound", { op: "note_on", voice: 1, note: "A3", waveform: "saw", sustain: 15 });
      const an = (await c.must("c64_sound", { op: "analyze", durationSeconds: 1, request: "does it sound right", expectedSidwave: i.text }, { timeoutMs: 120000 })).val;
      assert.match(J(an), /verdict|sounds|match|rms|level/i, J(an).slice(0, 300));
      const ra = (await c.must("c64_sound", { op: "record_analyze", durationSeconds: 1, expectedSidwave: i.text }, { timeoutMs: 120000 })).val;
      assert.ok(J(ra).length > 100);
      await c.must("c64_sound", { op: "silence_all" });
    },
  },
};
