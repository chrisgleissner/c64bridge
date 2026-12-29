// c64_sound: SIDSource and file operations that need no device.
import fs from "node:fs";
import path from "node:path";
import { assert, findRepoFile, repoFile } from "../lib.mjs";

/** Shared inputs: a composed score and copies of the repository's SID, MOD and MIDI examples. */
export async function inputs(c) {
  if (c.shared.sound) return c.shared.sound;
  const dir = path.join(c.work, "sound");
  fs.mkdirSync(dir, { recursive: true });
  const score = path.join(dir, "score.yaml");
  await c.must("c64_sidsource", { op: "compose", style: "chiptune", seed: 7, outputPath: score, overwrite: true });
  const sid = path.join(dir, "Biosphere.sid");
  fs.copyFileSync(repoFile("data/sound/examples/Biosphere.sid"), sid);
  const mod = path.join(dir, "tin_robot.mod");
  fs.copyFileSync(findRepoFile("examples", "tin_robot.mod"), mod);
  const mid = path.join(dir, "harbour_lights.mid");
  fs.copyFileSync(findRepoFile("examples", "harbour_lights.mid"), mid);
  return (c.shared.sound = { dir, score, sid, mod, mid, text: fs.readFileSync(score, "utf8") });
}

const J = (v) => JSON.stringify(v);
const out = (c, name) => path.join(c.shared.sound.dir, name);

export default {
  "c64_sidsource.compose": {
    async run(c) {
      const i = await inputs(c);
      assert.match(i.text, /sidsource:/);
      const a = out(c, "comp-a.yaml"), b = out(c, "comp-b.yaml"), d = out(c, "comp-c.yaml");
      await c.must("c64_sidsource", { op: "compose", style: "funk", seed: 3, outputPath: a, overwrite: true });
      await c.must("c64_sidsource", { op: "compose", style: "funk", seed: 3, outputPath: b, overwrite: true });
      await c.must("c64_sidsource", { op: "compose", style: "funk", seed: 4, outputPath: d, overwrite: true });
      assert.equal(fs.readFileSync(a, "utf8"), fs.readFileSync(b, "utf8"), "same seed must give the same score");
      assert.notEqual(fs.readFileSync(a, "utf8"), fs.readFileSync(d, "utf8"), "a different seed must give a different score");
      await c.mustFail("c64_sidsource", { op: "compose", style: "funk", seed: 3, outputPath: a }, /exist|overwrite/i);
    },
  },
  "c64_sidsource.formats": {
    async run(c) {
      const r = await c.must("c64_sidsource", { op: "formats" });
      const t = J(r.val).toLowerCase();
      for (const f of ["sid", "mod", "midi", "sidsource"]) assert.ok(t.includes(f), `format ${f} not listed`);
    },
  },
  "c64_sidsource.inspect": {
    async run(c) {
      const i = await inputs(c);
      assert.match(J((await c.must("c64_sidsource", { op: "inspect", inputPath: i.sid })).val), /biosphere/i);
      assert.match(J((await c.must("c64_sidsource", { op: "inspect", inputPath: i.mod })).val), /mod/i);
      assert.match(J((await c.must("c64_sidsource", { op: "inspect", inputPath: i.mid })).val), /mid/i);
      assert.match(J((await c.must("c64_sidsource", { op: "inspect", inputPath: i.score })).val), /sidsource/i);
    },
  },
  "c64_sidsource.validate": {
    async run(c) {
      const i = await inputs(c);
      const ok = await c.must("c64_sidsource", { op: "validate", sidsource: i.text });
      assert.doesNotMatch(J(ok.val), /"valid":\s*false/);
      const bad = await c.call("c64_sidsource", { op: "validate", sidsource: "sidsource: 9.9\nnonsense: true\n" });
      assert.ok(!bad.ok || /\bvalid"?:\s*false|error/i.test(bad.text), `invalid score accepted: ${bad.text.slice(0, 200)}`);
    },
  },
  "c64_sidsource.lint": {
    weak: "checks only that a result is returned",
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sidsource", { op: "lint", sidsource: i.text });
      assert.ok(J(r.val).length > 10);
    },
  },
  "c64_sidsource.format": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "fmt.yaml");
      await c.must("c64_sidsource", { op: "format", sidsource: i.text, outputPath: o, overwrite: true });
      assert.match(fs.readFileSync(o, "utf8"), /sidsource:/);
      // Formatting is idempotent.
      const o2 = out(c, "fmt2.yaml");
      await c.must("c64_sidsource", { op: "format", sidsource: fs.readFileSync(o, "utf8"), outputPath: o2, overwrite: true });
      assert.equal(fs.readFileSync(o2, "utf8"), fs.readFileSync(o, "utf8"), "format is not idempotent");
    },
  },
  "c64_sidsource.convert": {
    async run(c) {
      const i = await inputs(c);
      const sid = out(c, "conv.sid");
      await c.must("c64_sidsource", { op: "convert", inputPath: i.score, to: "sid", outputPath: sid, overwrite: true });
      assert.match(fs.readFileSync(sid).subarray(0, 4).toString("latin1"), /^(PSID|RSID)$/);
      const mod = out(c, "conv-mod.yaml");
      const r = await c.must("c64_sidsource", { op: "convert", inputPath: i.mod, to: "sidsource", outputPath: mod, overwrite: true });
      assert.match(fs.readFileSync(mod, "utf8"), /sidsource:/);
      assert.match(J(r.val), /loss|lost|approx|warning/i, "a MOD conversion should report losses");
      const mid = out(c, "conv-mid.yaml");
      await c.must("c64_sidsource", { op: "convert", inputPath: i.mid, to: "sidsource", outputPath: mid, overwrite: true });
      assert.match(fs.readFileSync(mid, "utf8"), /sidsource:/);
      await c.mustFail("c64_sidsource", { op: "convert", inputPath: i.score, to: "sid", outputPath: sid }, /exist|overwrite/i);
    },
  },
  "c64_sidsource.compile": {
    async run(c) {
      const i = await inputs(c);
      const prg = out(c, "comp.prg");
      await c.must("c64_sidsource", { op: "compile", sidsource: i.text, output: "prg", outputPath: prg, overwrite: true });
      const b = fs.readFileSync(prg);
      assert.ok(b.length > 100, "PRG too small");
      const sid = out(c, "comp.sid");
      await c.must("c64_sidsource", { op: "compile", sidsource: i.text, output: "sid", outputPath: sid, overwrite: true });
      assert.match(fs.readFileSync(sid).subarray(0, 4).toString("latin1"), /^(PSID|RSID)$/);
      const gd = out(c, "game");
      const g = await c.must("c64_sidsource", { op: "compile", sidsource: i.text, output: "game", origin: 0x4000, dataOrigin: 0x6000, outputDir: gd, assembler: "64tass", relocation: true, symbols: ["vice"], overwrite: true });
      assert.ok(fs.readdirSync(gd).length >= 2, `game files: ${fs.readdirSync(gd)}`);
      assert.ok(J(g.val).length > 50);
      const lim = await c.call("c64_sidsource", { op: "compile", sidsource: i.text, output: "game", origin: 0x4000, dataOrigin: 0x6000, outputDir: out(c, "game2"), maxCycles: 5, overwrite: true });
      assert.ok(!lim.ok || /cycle|budget|exceed/i.test(lim.text), "maxCycles 5 was not enforced");
    },
  },
  "c64_sidsource.transform": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "tr.yaml");
      await c.must("c64_sidsource", { op: "transform", action: "transpose", semitones: 2, sidsource: i.text, outputPath: o, overwrite: true });
      assert.notEqual(fs.readFileSync(o, "utf8"), i.text, "transpose changed nothing");
      const t = out(c, "tr-tempo.yaml");
      await c.must("c64_sidsource", { op: "transform", action: "set_tempo", bpm: 90, sidsource: i.text, outputPath: t, overwrite: true });
      assert.match(fs.readFileSync(t, "utf8"), /90/);
    },
  },
  "c64_sidsource.retarget": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "rt.yaml");
      const r = await c.must("c64_sidsource", { op: "retarget", sidsource: i.text, system: "NTSC", model: "8580", outputPath: o, overwrite: true });
      assert.match(fs.readFileSync(o, "utf8"), /NTSC/);
      assert.ok(J(r.val).length > 20);
    },
  },
  "c64_sidsource.reconstruct": {
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sidsource", { op: "reconstruct", inputPath: i.sid, durationSeconds: 6, outputPath: out(c, "recon.yaml"), overwrite: true }, { timeoutMs: 300000 });
      assert.match(J(r.val), /verdict/i);
    },
    timeoutMs: 320000,
  },
  "c64_sidsource.analyze_music": {
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sidsource", { op: "analyze_music", sidsource: i.text });
      assert.match(J(r.val), /key|tempo|form/i);
    },
  },
  "c64_sidsource.compare": {
    async run(c) {
      const i = await inputs(c);
      const same = await c.must("c64_sidsource", { op: "compare", inputPath: i.score, comparePath: i.score, level: "T1" });
      assert.doesNotMatch(J(same.val), /"(identical|equal|match(es)?)":\s*false/i);
      const o = out(c, "cmp-other.yaml");
      await c.must("c64_sidsource", { op: "transform", action: "transpose", semitones: 5, sidsource: i.text, outputPath: o, overwrite: true });
      const diff = await c.must("c64_sidsource", { op: "compare", inputPath: i.score, comparePath: o, level: "T1" });
      assert.notEqual(J(diff.val), J(same.val), "different scores compared as the same");
    },
  },
  "c64_sidsource.sid_info": {
    async run(c) {
      const i = await inputs(c);
      const r = await c.must("c64_sidsource", { op: "sid_info", inputPath: i.sid });
      assert.match(J(r.val), /biosphere/i);
    },
  },
  "c64_sidsource.sid_edit": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "edited.sid");
      await c.must("c64_sidsource", { op: "sid_edit", inputPath: i.sid, action: "header", fields: { name: "HIL EDIT", author: "HIL" }, outputPath: o, overwrite: true });
      assert.match(J((await c.must("c64_sidsource", { op: "sid_info", inputPath: o })).val), /HIL EDIT/);
      assert.match(J((await c.must("c64_sidsource", { op: "sid_info", inputPath: i.sid })).val), /biosphere/i, "original was modified");
    },
  },
  "c64_sidsource.preserve": {
    async run(c) {
      const i = await inputs(c);
      const dir = out(c, "preserve");
      await c.must("c64_sidsource", { op: "preserve", inputPath: i.sid, action: "create", outputDir: dir, durationSeconds: 5, includeOriginal: true, rightsPermitted: true }, { timeoutMs: 300000 });
      assert.ok(fs.readdirSync(dir).length >= 2, `bundle: ${fs.readdirSync(dir)}`);
      const v = await c.must("c64_sidsource", { op: "preserve", inputPath: dir, action: "verify" }, { timeoutMs: 300000 });
      assert.doesNotMatch(J(v.val), /"(ok|valid|verified|passed)":\s*false/i);
    },
    timeoutMs: 320000,
  },
  "c64_sidsource.complete": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "cont.yaml");
      await c.must("c64_sidsource", { op: "complete", action: "continue", bars: 2, sidsource: i.text, outputPath: o, overwrite: true });
      assert.ok(fs.statSync(o).size > 100);
      assert.notEqual(fs.readFileSync(o, "utf8"), i.text);
    },
  },
  "c64_sidsource.render": {
    async run(c) {
      const i = await inputs(c);
      const wav = out(c, "mix.wav");
      await c.must("c64_sidsource", { op: "render", inputPath: i.score, durationSeconds: 3, outputPath: wav, overwrite: true }, { timeoutMs: 300000 });
      const b = fs.readFileSync(wav);
      assert.equal(b.subarray(0, 4).toString(), "RIFF");
      assert.equal(b.subarray(8, 12).toString(), "WAVE");
      assert.ok(b.length > 40000, `WAV only ${b.length} bytes`);
      // Not silent.
      let peak = 0; for (let k = 44; k + 1 < b.length; k += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(k)));
      assert.ok(peak > 500, `rendered audio is silent (peak ${peak})`);
      const solo = out(c, "solo.wav");
      await c.must("c64_sidsource", { op: "render", inputPath: i.score, action: "solo", voice: 1, durationSeconds: 3, outputPath: solo, overwrite: true }, { timeoutMs: 300000 });
      assert.equal(fs.readFileSync(solo).subarray(0, 4).toString(), "RIFF");
    },
    timeoutMs: 400000,
  },
  "c64_sidsource.extract_instruments": {
    async run(c) {
      const i = await inputs(c);
      const o = out(c, "instr.yaml");
      await c.must("c64_sidsource", { op: "extract_instruments", inputPath: i.score, name: "hil", outputPath: o, overwrite: true });
      assert.match(fs.readFileSync(o, "utf8"), /instrument/i, "no instruments in the library file");
    },
  },
  "c64_sidsource.sample_render": {
    async run(c) {
      await inputs(c);
      const dir = out(c, "sample");
      const r = await c.must("c64_sidsource", { op: "sample_render", outputDir: dir });
      const wav = fs.readdirSync(dir).find((f) => f.endsWith(".wav"));
      assert.ok(wav, `no WAV in ${fs.existsSync(dir) ? fs.readdirSync(dir) : "missing dir"}: ${J(r.val).slice(0, 200)}`);
      const b = fs.readFileSync(path.join(dir, wav));
      assert.equal(b.subarray(0, 4).toString(), "RIFF");
      assert.ok(b.length > 1000, "WAV is nearly empty");
    },
  },
};
