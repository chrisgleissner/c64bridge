// PETSCII animations played by their routine in a real VICE: at each step of two loops the screen is the picture of that
// step in the answer's contact sheet, a call takes no more cycles than the answer says, and the .prg never shows a torn
// frame.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { sheetOf, screenOf, differing } from "./helpers/drawingVice.mjs";

const skip = realVice ? false : "no real VICE";

/** Waits for a flag, calls `<name>_animate` at raster line 251 and times it with CIA 2 timer A. */
const stepper = (name, animation) => `*=$0801
    .word $080b, 10
    .byte $9e
    .text "2061"
    .byte 0, 0, 0
    sei
    ldx #${name}_anim_${animation}
    jsr ${name}_init
    lda #0
    sta $02
main:
    lda $02
    beq main
wait:
    lda $d012
    cmp #251
    bne wait
    lda #$ff
    sta $dd04
    sta $dd05
    lda #$11
    sta $dd0e
    ldx #${name}_anim_${animation}
    jsr ${name}_animate
    lda #0
    sta $dd0e
    lda $dd04
    sta $03
    lda $dd05
    sta $04
    lda #0
    sta $02
    jmp main
.include "${name}.inc"
`;

const CHARS = "at 10,5\na:\n ● \n╱█╲ |2\n╱ ╲ |6\nb = a:\n2: ─█─ |2\n3: │ │ |6\nanim w: a b @6\nanim go: a right 1 x5 @4";

test("real VICE: a PETSCII animation shows its sheet over two loops and takes no more cycles than stated", { timeout: 900_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "petscii-"));
  try {
    await realViceSession({ port: 6587, display: ":187" }, async (call, request) => {
      const answer = await request("c64_graphics", { op: "render_petscii_art", chars: CHARS, outputPath: path.join(out, "man.prg"), dryRun: true });
      const data = answer.structuredContent.data;
      const sheet = await sheetOf(answer);
      // Both animations side by side, cut to the 7 x 3 cells that they use.
      const [width, height] = [56, 24];
      const columns = Math.floor(400 / (width + 1));
      const scale = sheet.width / (columns * (width + 1) - 1);
      const paper = data.backgroundColor;
      for (const [animation, first, steps] of [["w", 0, 2], ["go", 2, 5]]) {
        fs.writeFileSync(path.join(out, "main.asm"), stepper("man", animation));
        await call("c64_program", { op: "upload_run_asm", path: path.join(out, "main.asm") });
        const cycles = [];
        for (let call_ = 0; call_ < steps * 2 * 16 && cycles.length < steps * 2; call_ += 1) {
          await call("c64_memory", { op: "write", address: "$0002", bytes: "$01" });
          await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0002", bytes: "$00" }, timeoutMs: 20_000 });
          const timer = Buffer.from((await call("c64_memory", { op: "read", address: "$0003", length: 2 })).hexData.slice(1), "hex");
          const spent = 0xffff - (timer[0] + 256 * timer[1]);
          assert.ok(spent <= data.largestStep.cycles, `${animation}: ${spent} cycles, stated ${data.largestStep.cycles}`);
          // A call that only counts video frames is short; one that writes a step is not.
          const step = cycles.length % steps;
          const screen = await screenOf(call);
          const index = first + step;
          const picture = (seen) => differing(seen, 80, 40, width, height, (x, y) => sheet.at(((index % columns) * (width + 1) + x) * scale, (Math.floor(index / columns) * (height + 1) + y) * scale));
          if (call_ % (animation === "w" ? 6 : 4) === 0) {
            assert.equal(picture(screen), 0, `${animation} step ${step}, loop ${Math.floor(cycles.length / steps) + 1}`);
            const outside = screen.filter((color, p) => (color & 15) !== paper && (p % 320 < 80 || p % 320 >= 80 + width || p < 40 * 320 || p >= 64 * 320));
            assert.equal(outside.length, 0, `${animation} step ${step}: pixels outside the object`);
            cycles.push(spent);
          }
        }
        assert.equal(cycles.length, steps * 2);
      }
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("real VICE: the .prg of a whole-screen PETSCII animation runs by itself and shows only whole pictures", { timeout: 900_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "petscii-"));
  try {
    await realViceSession({ port: 6588, display: ":188" }, async (call, request) => {
      const rows = (character, colour) => Array.from({ length: 25 }, () => `${character.repeat(39)} |${colour}`).join("\n");
      const chars = `a:\n${rows("A", 1)}\nb:\n${rows("B", 7)}\nanim w: a b @5`;
      const answer = await request("c64_graphics", { op: "render_petscii_art", chars, outputPath: path.join(out, "full.prg"), dryRun: true });
      const data = answer.structuredContent.data;
      assert.equal(data.tearFree.pal, true);
      const bytes = fs.readFileSync(path.join(out, "full.bin"));
      const { petsciiPixels } = await import("../src/assets/petsciiScreen.js");
      const pictures = [0, 2000].map((at) => petsciiPixels(bytes.subarray(at, at + 1000), bytes.subarray(at + 1000, at + 2000), data.backgroundColor));
      await call("c64_program", { op: "run_prg", path: path.join(out, "full.prg") });
      const seen = new Set();
      for (let i = 0; i < 60; i += 1) {
        const screen = await screenOf(call);
        const which = pictures.findIndex((picture) => differing(screen, 0, 0, 320, 200, (x, y) => picture[y * 320 + x]) === 0);
        // Until the program has started, the screen is BASIC's.
        if (which < 0 && seen.size === 0) continue;
        assert.ok(which >= 0, `capture ${i} is neither picture`);
        seen.add(which);
      }
      assert.deepEqual([...seen].sort(), [0, 1]);
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("real VICE: at 60 pictures per second NTSC shows every step, and PAL skips steps without leaving parts of them", { timeout: 300_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "petscii-"));
  try {
    await realViceSession({ port: 6589, display: ":189" }, async (_call, request) => {
      const answer = await request("c64_graphics", { op: "render_petscii_art", chars: "at 10,5\na:\n●█\nanim go: a right 1 x11 @60fps", outputPath: path.join(out, "fast.prg"), dryRun: true });
      const stated = answer.structuredContent.data.largestStep.cycles;
      fs.writeFileSync(path.join(out, "main.asm"), `*=$0801
    .word $080b, 10
    .byte $9e
    .text "2061"
    .byte 0, 0, 0
    sei
here:
    jmp here
.include "fast.inc"
`);
      const code = `
        run(5);
        for (const [system, hz] of [[1, 50], [0, 60]]) {
          poke(0x2a6, system);
          call("fast_init", { x: 0 });
          const seen = []; let most = 0, step = 0;
          for (let i = 0; i < 61; i += 1) {
            most = Math.max(most, call("fast_animate", { x: 0 }).cycles);
            const used = bytes(0x400, 1000).flatMap((code, at) => (code === 32 ? [] : [at]));
            seen.push(used.length === 2 && used[1] === used[0] + 1 ? used[0] - 210 : "torn " + used);
          }
          for (let i = 0; i < 60; i += 1) step = Math.max(step, call("fast_step", { x: 0 }).cycles);
          log(JSON.stringify({ hz, most, step, seen }));
        }`;
      const text = (await request("c64_program", { op: "run_js", path: path.join(out, "main.asm"), code })).content[0].text;
      const runs = [...text.matchAll(/\{"hz".*?\]\}/g)].map(([line]) => JSON.parse(line));
      assert.equal(runs.length, 2, text);
      const statedStep = Number(/step once[^]*?At most (\d+) cycles/.exec(fs.readFileSync(path.join(out, "fast.inc"), "utf8"))[1]);
      for (const { hz, most, step, seen } of runs) {
        assert.ok(step <= statedStep && step > 50, `step: ${step} cycles, stated ${statedStep}`);
        assert.deepEqual(seen, Array.from({ length: 61 }, (_, i) => Math.floor((i * 60) / hz) % 11), `${hz} Hz`);
        assert.ok(most <= stated, `${most} cycles, stated ${stated}`);
      }
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("[A:TOOL-999r] real VICE: two objects with sequences of their own rates run at the same time", { timeout: 300_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "objects-"));
  try {
    await realViceSession({ port: 6590, display: ":190" }, async (_call, request) => {
      await request("c64_graphics", { op: "convert_sprites", pixels: "a:\n1\n\nb:\n11\n\nc:\n111\n\nanim slow: a b @5fps\nanim fast: b c @10fps", outputDir: out, name: "two" });
      fs.writeFileSync(path.join(out, "main.asm"), "*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text \"2061\"\n    .byte 0, 0, 0\n    sei\nhere:\n    jmp here\n*=$3000\n.include \"two.inc\"\n");
      const code = `
        poke(0xd011, 0x0b); run(5); poke(0x2a6, 1); // without the cycles that the VIC-II takes on visible lines
        const changes = [0, 0], last = [-1, -1]; let most = 0;
        for (let i = 0; i < 100; i += 1) [[0, 0], [1, 7]].forEach(([x, y], k) => {
          const { a, cycles } = call("two_step_object", { x, y }); most = Math.max(most, cycles);
          if (last[k] !== -1 && a !== last[k]) changes[k] += 1;
          last[k] = a;
        });
        log(JSON.stringify({ changes, most }));`;
      const text = (await request("c64_program", { op: "run_js", path: path.join(out, "main.asm"), code })).content[0].text;
      const { changes, most } = JSON.parse(/\{"changes".*\}/.exec(text)?.[0] ?? assert.fail(text));
      assert.deepEqual(changes, [9, 19]);
      const stated = Number(/object 0-7[^\n]*at most (\d+) cycles/.exec(fs.readFileSync(path.join(out, "two.inc"), "utf8"))[1]);
      assert.ok(most <= stated, `${most} cycles, stated ${stated}`);
    });
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
