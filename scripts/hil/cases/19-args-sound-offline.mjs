// Arguments that change behaviour: SIDSource and file operations that need no device (run once, on VICE).
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { assert, makePng } from "../lib.mjs";
import { inputs } from "./04-sound-offline.mjs";

const J = (v) => JSON.stringify(v);
const SKIP = { hw: "offline operation; its arguments are exercised once, on VICE" };

/** The composed score reduced to voice 1 (bass) so that the other voices are free for completion. */
function oneVoice(c, i) {
  const doc = YAML.parse(i.text);
  doc.voices = doc.voices.filter((v) => v.id === 1);
  for (const t of doc.timeline ?? []) for (const k of Object.keys(t.layers ?? {})) if (k !== "v1") delete t.layers[k];
  const f = path.join(i.dir, "onevoice.yaml");
  fs.writeFileSync(f, YAML.stringify(doc));
  return f;
}
const out = (i, n) => path.join(i.dir, n);
const read = (f) => fs.readFileSync(f, "utf8");

export default {
  "(args) sound score editing: complete, transform and compose options": {
    skip: SKIP,
    timeoutMs: 300000,
    async run(c) {
      const i = await inputs(c);
      const one = oneVoice(c, i);
      // compose: profile, root, system, cycleBudget, includeScore.
      const comp = (await c.must("c64_sidsource", { op: "compose", style: "funk", profile: "funk-vc-dorian", root: "D2", system: "NTSC", cycleBudget: 20000, seed: 11, includeScore: true, outputPath: out(i, "cmp.yaml"), overwrite: true })).val;
      assert.match(read(out(i, "cmp.yaml")), /NTSC/, "system NTSC is not in the score");
      assert.ok(J(comp).length > read(out(i, "cmp.yaml")).length / 2, "includeScore returned no score text");
      const pal = (await c.must("c64_sidsource", { op: "compose", style: "funk", profile: "funk-vc-dorian", root: "D2", system: "PAL", seed: 11, outputPath: out(i, "cmp-pal.yaml"), overwrite: true })).val;
      assert.notEqual(read(out(i, "cmp.yaml")), read(out(i, "cmp-pal.yaml")), "system changed nothing");
      // complete: harmonise (voice, target, harmony), accompany (bass, drums, instrument, seed, verify), continue (after, at, includeScore),
      // fill-section (section).
      const h = (await c.must("c64_sidsource", { op: "complete", action: "harmonise", inputPath: one, voice: 1, target: 2, harmony: "line", outputPath: out(i, "h-line.yaml"), overwrite: true })).val;
      const a = (await c.must("c64_sidsource", { op: "complete", action: "harmonise", inputPath: one, voice: 1, target: 2, harmony: "arp", outputPath: out(i, "h-arp.yaml"), overwrite: true })).val;
      assert.notEqual(read(out(i, "h-line.yaml")), read(out(i, "h-arp.yaml")), "harmony line and arp are the same");
      assert.ok(YAML.parse(read(out(i, "h-line.yaml"))).voices.length === 2, "harmonise added no voice");
      const acc = (await c.must("c64_sidsource", { op: "complete", action: "accompany", inputPath: one, bass: 2, drums: 3, seed: 3, verify: true, instrument: "lib:lead_pwm", outputPath: out(i, "acc3.yaml"), overwrite: true })).val;
      const acc4 = (await c.must("c64_sidsource", { op: "complete", action: "accompany", inputPath: one, bass: 2, drums: 3, seed: 4, outputPath: out(i, "acc4.yaml"), overwrite: true })).val;
      assert.equal(YAML.parse(read(out(i, "acc3.yaml"))).voices.length, 3, "accompany should add the bass and drum voices");
      assert.ok(J(acc).length > 50 && J(a).length > 50 && J(h).length > 50 && J(acc4).length > 50);
      const cont = (await c.must("c64_sidsource", { op: "complete", action: "continue", inputPath: i.score, bars: 2, after: "B", includeScore: true, outputPath: out(i, "cont-after.yaml"), overwrite: true })).val;
      assert.equal(cont.addedBars, 2);
      assert.ok(J(cont).includes("sidsource"), "includeScore returned no score");
      await c.call("c64_sidsource", { op: "complete", action: "continue", inputPath: i.score, bars: 2, at: 1, outputPath: out(i, "cont-at.yaml"), overwrite: true });
      const fill = (await c.must("c64_sidsource", { op: "complete", action: "fill-section", inputPath: one, section: "Z9", outputPath: out(i, "fill.yaml"), overwrite: true })).val;
      assert.equal(fill.addedBars, 8);
      assert.ok(YAML.parse(read(out(i, "fill.yaml"))).timeline.some((t) => t.section === "Z9"), "the new section Z9 is not in the timeline");
      // transform: order, scope, seed, maxShift, grid, factor, from/to, includeScore, inputPath.
      const order = (await c.must("c64_sidsource", { op: "transform", action: "restructure", inputPath: i.score, order: ["B", "A1", "A2"], outputPath: out(i, "order.yaml"), overwrite: true })).val;
      assert.deepEqual(YAML.parse(read(out(i, "order.yaml"))).timeline.map((t) => t.section), ["B", "A1", "A2"]);
      const sc = (await c.must("c64_sidsource", { op: "transform", action: "scale_tempo", inputPath: i.score, factor: 0.5, includeScore: true, outputPath: out(i, "t2.yaml"), overwrite: true })).val;
      assert.equal(YAML.parse(read(out(i, "t2.yaml"))).tempo, YAML.parse(i.text).tempo * 0.5);
      assert.ok(J(sc).includes("sidsource"));
      const sub = (await c.must("c64_sidsource", { op: "transform", action: "substitute_instrument", inputPath: i.score, from: "lib:bass_pluck", to: "lib:lead_pwm", scope: { voices: ["1"] }, outputPath: out(i, "sub.yaml"), overwrite: true })).val;
      assert.match(read(out(i, "sub.yaml")), /lead_pwm/);
      const hum = (await c.must("c64_sidsource", { op: "transform", action: "humanise", inputPath: i.score, seed: 5, maxShift: 0.05, outputPath: out(i, "hum.yaml"), overwrite: true })).val;
      const q = (await c.must("c64_sidsource", { op: "transform", action: "quantise", inputPath: i.score, grid: 0.25, outputPath: out(i, "q.yaml"), overwrite: true })).val;
      assert.ok(J(hum).length > 50 && J(q).length > 50 && J(order).length > 50 && J(sub).length > 50);
    },
  },
  "(args) sound conversion and analysis options: from, song, system, model, sids, voices, strict, verify, durations": {
    skip: SKIP,
    timeoutMs: 400000,
    async run(c) {
      const i = await inputs(c);
      // inspect/formats/lint/validate/format with inputPath, from, sidsource, loop, includeScore.
      assert.match(J((await c.must("c64_sidsource", { op: "inspect", sidsource: i.text, from: "sidsource" })).val), /sidsource/i);
      const wrong = await c.call("c64_sidsource", { op: "inspect", inputPath: i.sid, from: "sidsource" });
      assert.ok(!wrong.ok || !/biosphere/i.test(wrong.text), "from sidsource should not read a SID file as a score");
      assert.equal((await c.must("c64_sidsource", { op: "formats", from: "midi" })).val.format.id, "midi");
      assert.ok(J((await c.must("c64_sidsource", { op: "validate", inputPath: i.score })).val).length > 10);
      const lintLoop = (await c.must("c64_sidsource", { op: "lint", inputPath: i.score, loop: true })).val;
      const lintOnce = (await c.must("c64_sidsource", { op: "lint", inputPath: i.score, loop: false })).val;
      assert.ok(J(lintLoop).length > 10 && J(lintOnce).length > 10);
      const fmt = (await c.must("c64_sidsource", { op: "format", inputPath: i.score, includeScore: true, outputPath: path.join(i.dir, "fmt-in.yaml"), overwrite: true })).val;
      assert.ok(J(fmt).includes("sidsource"), "includeScore returned no score");
      // convert: song, durationSeconds, system, model, sids, voices, strict, verify, includeScore.
      const conv = async (extra, name) => (await c.must("c64_sidsource", { op: "convert", inputPath: i.sid, from: "sid", to: "sidsource", outputPath: path.join(i.dir, name), overwrite: true, ...extra }, { timeoutMs: 300000 })).val;
      const c1 = await conv({ song: 1, durationSeconds: 4, system: "PAL", model: "6581", includeScore: true }, "cv1.yaml");
      assert.ok(J(c1).includes("sidsource") && fs.existsSync(path.join(i.dir, "cv1.yaml")));
      // sids and voices apply to MOD, MIDI and MusicXML input; a SID input refuses them.
      const refused = await c.call("c64_sidsource", { op: "convert", inputPath: i.sid, to: "sidsource", sids: 2, outputPath: path.join(i.dir, "refused.yaml"), overwrite: true });
      assert.ok(!refused.ok && /MOD, MIDI and MusicXML/.test(refused.text));
      const m1 = (await c.must("c64_sidsource", { op: "convert", inputPath: i.mod, to: "sidsource", sids: 1, voices: 3, system: "NTSC", model: "8580", outputPath: path.join(i.dir, "mod1.yaml"), overwrite: true })).val;
      const m2 = (await c.must("c64_sidsource", { op: "convert", inputPath: i.mod, to: "sidsource", sids: 2, voices: 6, system: "NTSC", model: "8580", outputPath: path.join(i.dir, "mod2.yaml"), overwrite: true })).val;
      assert.equal(YAML.parse(read(path.join(i.dir, "mod1.yaml"))).sids?.length ?? 1, 1);
      assert.equal(YAML.parse(read(path.join(i.dir, "mod2.yaml"))).sids.length, 2, "sids 2 did not give two SIDs");
      assert.ok(J(m1).length > 20 && J(m2).length > 20);
      const strict = await c.call("c64_sidsource", { op: "convert", inputPath: i.mod, to: "sidsource", strict: true, outputPath: path.join(i.dir, "strict.yaml"), overwrite: true });
      assert.ok(!strict.ok || !fs.existsSync(path.join(i.dir, "strict.yaml")) || /strict|loss/i.test(strict.text), "strict wrote a lossy conversion");
      const ver = await conv({ durationSeconds: 3, verify: true }, "cv-verify.yaml");
      assert.match(J(ver), /verif/i, "verify reported nothing");
      const sidIn = await c.must("c64_sidsource", { op: "convert", sidsource: i.text, to: "sid", outputPath: path.join(i.dir, "from-text.sid"), overwrite: true });
      assert.match(fs.readFileSync(path.join(i.dir, "from-text.sid")).subarray(0, 4).toString("latin1"), /^(PSID|RSID)$/);
      // compile: inputPath, loop, song, zeroPage, forDevice (offline: uses the default clock).
      await c.must("c64_sidsource", { op: "compile", inputPath: i.score, output: "prg", loop: false, song: 0, zeroPage: 0xf0, outputPath: path.join(i.dir, "c-zp.prg"), overwrite: true });
      await c.must("c64_sidsource", { op: "compile", inputPath: i.score, output: "prg", loop: true, zeroPage: 0x02, outputPath: path.join(i.dir, "c-loop.prg"), overwrite: true });
      assert.notEqual(fs.readFileSync(path.join(i.dir, "c-zp.prg")).toString("hex"), fs.readFileSync(path.join(i.dir, "c-loop.prg")).toString("hex"), "loop and zeroPage changed nothing in the PRG");
      await c.must("c64_sidsource", { op: "compile", inputPath: i.score, output: "prg", forDevice: true, outputPath: path.join(i.dir, "c-dev.prg"), overwrite: true });
      // compile_play dry run: cpg alias, format json, output sid.
      const json = JSON.stringify(YAML.parse(i.text));
      const cpJson = path.join(i.dir, `cp-json-${Date.now()}.sid`), cpCpg = path.join(i.dir, `cp-cpg-${Date.now()}.prg`);
      await c.must("c64_sound", { op: "compile_play", sidsource: json, format: "json", output: "sid", dryRun: true, configure: false, outputPath: cpJson });
      assert.match(fs.readFileSync(cpJson).subarray(0, 4).toString("latin1"), /^(PSID|RSID)$/);
      await c.must("c64_sound", { op: "compile_play", cpg: i.text, dryRun: true, outputPath: cpCpg });
      assert.ok(fs.statSync(cpCpg).size > 100);
      // retarget: budgets, allowChanges, sids, forDevice, includeScore, inputPath.
      const rt = (await c.must("c64_sidsource", { op: "retarget", inputPath: i.score, budgetCycles: 100000, budgetBytes: 40000, allowChanges: true, sids: 1, forDevice: true, includeScore: true, outputPath: path.join(i.dir, "rt2.yaml"), overwrite: true })).val;
      assert.ok(J(rt).length > 100);
      const tight = await c.call("c64_sidsource", { op: "retarget", inputPath: i.score, budgetCycles: 10, allowChanges: false, outputPath: path.join(i.dir, "rt3.yaml"), overwrite: true });
      assert.ok(!tight.ok || /budget|cycle|exceed|loss|change/i.test(tight.text), "a 10-cycle budget was accepted without allowChanges");
      // analyze_music / compare / reconstruct / render / extract_instruments with song, from, duration, model.
      assert.match(J((await c.must("c64_sidsource", { op: "analyze_music", inputPath: i.sid, song: 1, durationSeconds: 5 }, { timeoutMs: 300000 })).val), /key|tempo|form/i);
      const cmp = (await c.must("c64_sidsource", { op: "compare", inputPath: i.sid, comparePath: i.sid, song: 1, durationSeconds: 3, ladder: true, level: "T1" }, { timeoutMs: 300000 })).val;
      assert.ok(J(cmp).length > 20);
      const cmpText = (await c.must("c64_sidsource", { op: "compare", sidsource: i.text, comparePath: i.score, level: "T1" }, { timeoutMs: 300000 })).val;
      assert.ok(J(cmpText).length > 20);
      const rc = (await c.must("c64_sidsource", { op: "reconstruct", inputPath: i.sid, from: "sid", song: 1, system: "PAL", durationSeconds: 4, includeScore: true, outputPath: path.join(i.dir, "rc2.yaml"), overwrite: true }, { timeoutMs: 300000 })).val;
      assert.match(J(rc), /verdict/i);
      const wav6581 = path.join(i.dir, "m6581.wav"), wav8580 = path.join(i.dir, "m8580.wav");
      await c.must("c64_sidsource", { op: "render", inputPath: i.sid, from: "sid", song: 1, model: "6581", durationSeconds: 2, outputPath: wav6581, overwrite: true }, { timeoutMs: 300000 });
      await c.must("c64_sidsource", { op: "render", inputPath: i.sid, from: "sid", song: 1, model: "8580", durationSeconds: 2, outputPath: wav8580, overwrite: true }, { timeoutMs: 300000 });
      assert.notEqual(fs.readFileSync(wav6581).toString("hex"), fs.readFileSync(wav8580).toString("hex"), "the SID model made no difference to the render");
      const odir = path.join(i.dir, "render-dir");
      await c.must("c64_sidsource", { op: "render", sidsource: i.text, action: "stems", durationSeconds: 2, outputDir: odir, overwrite: true }, { timeoutMs: 300000 });
      assert.ok(fs.readdirSync(odir).some((f) => f.endsWith(".wav")), "outputDir got no WAV");
      const ei = (await c.must("c64_sidsource", { op: "extract_instruments", sidsource: i.text, name: "lib2", author: "HIL", licence: "CC0", includeScore: true, outputPath: path.join(i.dir, "lib2.yaml"), overwrite: true })).val;
      assert.match(read(path.join(i.dir, "lib2.yaml")), /HIL/);
      assert.match(read(path.join(i.dir, "lib2.yaml")), /CC0/);
      const eiSid = await c.must("c64_sidsource", { op: "extract_instruments", inputPath: i.sid, from: "sid", song: 1, durationSeconds: 4, outputPath: path.join(i.dir, "lib3.yaml"), overwrite: true }, { timeoutMs: 300000 });
      assert.ok(J(ei).length > 50 && J(eiSid.val).length > 50);
      // sample_render: definition and rate.
      const sdir = path.join(i.dir, "sr");
      const sr = await c.call("c64_sidsource", { op: "sample_render", definition: { name: "tone", waveform: "sine", frequency: 440, duration: 0.2 }, rate: 8000, outputDir: sdir });
      assert.ok(sr.ok || /definition|sample/i.test(sr.text));
      // convert_sample platform and reuOffset.
      const wavIn = path.join(i.dir, "tone.wav");
      const n = 4000, data = Buffer.alloc(n * 2);
      for (let k = 0; k < n; k++) data.writeInt16LE(Math.round(Math.sin(k / 6) * 9000), k * 2);
      const hdr = Buffer.alloc(44); hdr.write("RIFF", 0); hdr.writeUInt32LE(36 + data.length, 4); hdr.write("WAVEfmt ", 8); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22); hdr.writeUInt32LE(8000, 24); hdr.writeUInt32LE(16000, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write("data", 36); hdr.writeUInt32LE(data.length, 40);
      fs.writeFileSync(wavIn, Buffer.concat([hdr, data]));
      const cs = async (extra, d) => (await c.must("c64_sound", { op: "convert_sample", inputPath: wavIn, outputDir: path.join(i.dir, d), name: "t", sampleRate: 8000, bits: 8, overwrite: true, ...extra })).val;
      const u64 = await cs({ platform: "u64", reuOffset: 0 }, "cs-u64");
      const c64u = await cs({ platform: "c64u", reuOffset: 4096 }, "cs-c64u");
      const consts = (d) => fs.readdirSync(path.join(i.dir, d)).filter((f) => !/\.(raw|pcm|bin|smp)$/i.test(f)).map((f) => read(path.join(i.dir, d, f))).join("\n");
      assert.notEqual(consts("cs-u64"), consts("cs-c64u"), "platform and reuOffset changed none of the generated constants");
      assert.ok(J(u64).length > 30 && J(c64u).length > 30);
    },
  },
  "(args) sid files: header edit, songlengths, info sources, preservation levels": {
    skip: SKIP,
    timeoutMs: 400000,
    async run(c) {
      const i = await inputs(c);
      // sid_edit songlength: durations written to a Songlengths database; sid_info reads it back through songlengthsPath.
      const db = path.join(i.dir, "Songlengths.md5");
      fs.writeFileSync(db, "[Database]\n; /DEMO/x.sid\n00000000000000000000000000000000=0:10\n");
      const ed = (await c.must("c64_sidsource", { op: "sid_edit", inputPath: i.sid, action: "songlength", durations: "3:05", songlengthsPath: db, hvscPath: "/DEMO/Biosphere.sid", outputPath: path.join(i.dir, "sl-out.md5"), overwrite: true })).val;
      assert.equal(ed.result, "added");
      assert.match(read(path.join(i.dir, "sl-out.md5")), /3:05/);
      assert.doesNotMatch(read(db), /3:05/, "the original database was changed");
      const info = (await c.must("c64_sidsource", { op: "sid_info", inputPath: i.sid, songlengthsPath: path.join(i.dir, "sl-out.md5"), hvscPath: "/DEMO/Biosphere.sid" })).val;
      assert.match(J(info), /3:05|185/, `song lengths not read back: ${J(info).slice(0, 300)}`);
      // hvscDir: the SID is found below the HVSC root by its relative path; the database is read from songlengthsPath.
      const viaDir = (await c.must("c64_sidsource", { op: "sid_info", inputPath: i.sid, hvscDir: i.dir, songlengthsPath: path.join(i.dir, "sl-out.md5") })).val;
      assert.match(J(viaDir), /3:05|185/, `hvscDir lookup failed: ${J(viaDir).slice(0, 300)}`);
      const edDir = (await c.must("c64_sidsource", { op: "sid_edit", inputPath: i.sid, action: "songlength", durations: "2:00", songlengthsPath: db, hvscDir: i.dir, outputPath: path.join(i.dir, "sl-dir.md5"), overwrite: true })).val;
      assert.equal(edDir.result, "added");
      // sid_info with a STIL file.
      const stil = path.join(i.dir, "STIL.txt");
      fs.writeFileSync(stil, "/Biosphere.sid\nCOMMENT: hil stil note\n");
      const withStil = (await c.must("c64_sidsource", { op: "sid_info", inputPath: i.sid, stilPath: stil, hvscPath: "/Biosphere.sid" })).val;
      assert.match(J(withStil), /hil stil note/, "the STIL comment was not found");
      // preserve: level, ladder, song, overwrite, stilPath.
      const dir = path.join(i.dir, "pres2");
      fs.rmSync(dir, { recursive: true, force: true });
      await c.must("c64_sidsource", { op: "preserve", inputPath: i.sid, action: "create", outputDir: dir, song: 1, durationSeconds: 3, level: "T1", ladder: true, stilPath: stil, hvscPath: "/Biosphere.sid", hvscDir: i.dir, includeOriginal: true, rightsPermitted: true }, { timeoutMs: 300000 });
      const again = await c.call("c64_sidsource", { op: "preserve", inputPath: i.sid, action: "create", outputDir: dir, song: 1, durationSeconds: 3 }, { timeoutMs: 300000 });
      assert.ok(!again.ok && /exist|overwrite/i.test(again.text), "a second preserve into the same folder should be refused");
      await c.must("c64_sidsource", { op: "preserve", inputPath: i.sid, action: "create", outputDir: dir, song: 1, durationSeconds: 3, overwrite: true }, { timeoutMs: 300000 });
    },
  },
};
