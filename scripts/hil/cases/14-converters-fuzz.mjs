// convert_sample, convert_upic, convert_led, c64_test fuzz and the run_scenario audio assertion
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, makePng, repoFile } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

/** Mono 16-bit PCM WAV, a sine of `freq` Hz. */
function wav(rate, seconds, freq) {
  const n = Math.floor(rate * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 12000), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return { file: Buffer.concat([h, data]), samples: n };
}

const SOUND_PROG = (voice2) => `*=$0801
 .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
 sei
 lda #$0f
 sta $d418
 lda #$00
 sta $d405
 lda #$f0
 sta $d406
 lda #$1c
 sta $d401
 lda #$40
 sta $d400
 lda #$11
 sta $d404
${voice2 ? " lda #$00\n sta $d40c\n lda #$f0\n sta $d40d\n lda #$10\n sta $d408\n lda #$11\n sta $d40b\n" : ""}loop: jmp loop
`;

export default {
  "c64_sound.convert_sample": {
    async run(c) {
      const w = wav(8000, 0.5, 440);
      const input = path.join(c.work, "tone.wav");
      fs.writeFileSync(input, w.file);
      const out = path.join(c.work, "sample");
      const r = (await c.must("c64_sound", { op: "convert_sample", inputPath: input, outputDir: out, name: "tone", sampleRate: 8000, bits: 8, channels: "mono", overwrite: true })).val;
      const files = fs.readdirSync(out);
      assert.ok(files.length >= 2, `files: ${files}`);
      const pcm = files.find((f) => /\.(raw|pcm|bin|smp)$/i.test(f));
      assert.ok(pcm, `no PCM file in ${files}`);
      // 0.5 s at 8000 Hz, 8 bits, mono: about 4000 bytes.
      const size = fs.statSync(path.join(out, pcm)).size;
      assert.ok(size > 3500 && size < 4500, `PCM size ${size}, expected about 4000`);
      assert.ok(J(r).length > 30);
      // Same input and options: identical bytes (deterministic).
      const out2 = path.join(c.work, "sample2");
      await c.must("c64_sound", { op: "convert_sample", inputPath: input, outputDir: out2, name: "tone", sampleRate: 8000, bits: 8, channels: "mono", overwrite: true });
      assert.equal(fs.readFileSync(path.join(out2, pcm)).toString("hex"), fs.readFileSync(path.join(out, pcm)).toString("hex"));
      await c.mustFail("c64_sound", { op: "convert_sample", inputPath: path.join(c.work, "missing.wav"), outputDir: out, name: "x", overwrite: true });
    },
  },
  "c64_graphics.convert_upic": {
    async run(c) {
      const img = path.join(c.work, "upic.png");
      fs.writeFileSync(img, makePng(160, 100, (x, y) => [(x * 3) & 255, (y * 5) & 255, ((x + y) * 2) & 255]));
      const out = path.join(c.work, "upic");
      const r = (await c.must("c64_graphics", { op: "convert_upic", inputPath: img, outputDir: out, name: "hilpic", overwrite: true })).val;
      const files = fs.readdirSync(out);
      const upic = files.find((f) => f.endsWith(".upic"));
      assert.ok(upic, `files: ${files}`);
      assert.ok(fs.statSync(path.join(out, upic)).size > 1000, "Upic file too small");
      assert.ok(J(r).length > 30);
    },
  },
  "c64_graphics.convert_led": {
    async run(c) {
      const out = path.join(c.work, "led");
      const r = (await c.must("c64_graphics", { op: "convert_led", outputDir: out, name: "hilled", target: "case", effect: "gradient", colors: ["#ff0000", "#0000ff"], frames: 16, overwrite: true })).val;
      const files = fs.readdirSync(out);
      assert.ok(files.length >= 1, `files: ${files}`);
      const out2 = path.join(c.work, "led2");
      await c.must("c64_graphics", { op: "convert_led", outputDir: out2, name: "hilled", target: "case", effect: "gradient", colors: ["#ff0000", "#0000ff"], frames: 16, overwrite: true });
      for (const f of files) assert.equal(fs.readFileSync(path.join(out2, f)).toString("hex"), fs.readFileSync(path.join(out, f)).toString("hex"), `${f} differs between identical conversions`);
      const k = await c.must("c64_graphics", { op: "convert_led", outputDir: path.join(c.work, "led3"), name: "kbd", target: "keyboard", effect: "rainbow", frames: 8, overwrite: true });
      assert.ok(J(k.val).length > 30 && J(r).length > 30);
    },
  },
  "c64_test.fuzz": {
    timeoutMs: 300000,
    async run(c) {
      const file = repoFile("test/fixtures/gd2/scenario/sprite.asm");
      const built = await assemble(fs.readFileSync(file, "utf8"), { dir: path.join(c.work, "fz"), name: "sprite", fileName: file });
      const request = (dir) => ({ op: "fuzz", program: { prgPath: built.prgPath, symbolsFile: built.symbolsFile }, frameClock: { label: "frame_tick" }, seed: 3, runs: 2, framesPerRun: 120, stateHash: [{ at: "$D000", length: 1 }], softlockFrames: 100, outputDir: path.join(c.work, dir) });
      const a = (await c.must("c64_test", request("fz-a"), { timeoutMs: 280000 })).val;
      assert.equal(a.crashed ?? 0, 0, J(a).slice(0, 400));
      assert.equal(a.runs ?? a.runCount ?? 2, 2);
      const b = (await c.must("c64_test", request("fz-b"), { timeoutMs: 280000 })).val;
      // The same seed gives the same input and outcome. The coverage numbers come from sampled CPU history and may differ.
      const core = (v) => J({ seed: v.seed, runs: v.runsCompleted, crashed: v.crashed, softlocked: v.softlocked, survival: v.survival, inputDigest: v.inputDigest });
      assert.equal(core(a), core(b), "same seed, different fuzz input or outcome");
      assert.ok(a.inputDigest, "no input digest");
      await c.mustFail("c64_test", { ...request("fz-c"), softlockFrames: 500 }, /softlockFrames cannot exceed framesPerRun/);
    },
  },
  "(test) run_scenario audio assertion reads the SID": {
    skip: { u2: "run_scenario is unsupported on the U2 per c64://platform/status" },
    timeoutMs: 300000,
    async run(c) {
      const dir = path.join(c.work, "au");
      const loud = await assemble(SOUND_PROG(false), { dir, name: "loud", fileName: "loud.asm" });
      const quiet = await assemble("*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n sei\n lda #$0f\n sta $d418\nloop: jmp loop\n", { dir, name: "quiet", fileName: "quiet.asm" });
      const run = (built, assertions, extra = {}) => c.must("c64_test", { op: "run_scenario", program: { prgPath: built.prgPath }, frameClock: { rasterLine: 251 }, maxFrames: 40, timeline: [{ frame: 25, assert: assertions }], ...extra }, { timeoutMs: 280000 });
      const active = c.isVice ? [{ audio: { voice: 1, active: true } }, { audio: { voice: 2, active: false } }] : [{ audio: { active: true, levelMin: 10 } }];
      const ok = (await run(loud, active)).val;
      assert.equal(ok.passed, true, J(ok.failed ?? ok).slice(0, 500));
      const silent = (await run(quiet, c.isVice ? [{ audio: { voice: 1, active: true } }] : [{ audio: { active: true, levelMin: 10 } }])).val;
      assert.equal(silent.passed, false, "an audio assertion passed on a silent program");
      assert.ok(silent.failed.some((f) => f.kind === "audio"), J(silent.failed).slice(0, 300));
    },
  },
  "c64_graphics.analyze_motion": {
    async run(c) {
      // A synthetic sequence (offline op): frame 1 repeats frame 0, frames 2 and 3 differ from their predecessor.
      const dir = path.join(c.work, "motion");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const frame = (shift) => makePng(64, 40, (x, y) => (Math.abs(x - 10 - shift) < 6 && y > 10 && y < 30 ? [255, 255, 255] : [0, 0, 128]));
      const shifts = [0, 0, 8, 16];
      const files = shifts.map((sh, i) => { const f = `frame_${String(i).padStart(4, "0")}.png`; fs.writeFileSync(path.join(dir, f), frame(sh)); return f; });
      fs.writeFileSync(path.join(dir, "sequence.json"), JSON.stringify({ version: 1, backend: "vice", source: "emulator", width: 64, height: 40, frameCount: 4, files, frameNumbers: [null, null, null, null], framesMissingInStream: null, streamGaps: [], incompleteFrames: [] }));
      const r = (await c.must("c64_graphics", { op: "analyze_motion", sequenceDir: dir, scroll: true, detail: true })).val;
      assert.equal(r.frames, 4);
      assert.deepEqual(r.programDuplicateFrames, [1]);
      assert.ok(r.changedPixels.max > 0 && r.changedPixels.min === 0, J(r.changedPixels));
      await c.mustFail("c64_graphics", { op: "analyze_motion", sequenceDir: path.join(c.work, "no-such-sequence") });
    },
  },
};
