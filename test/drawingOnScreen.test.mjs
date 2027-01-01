// Still drawings of `pixels` and `svg` in a real VICE: the screen shows what the preview of the answer shows.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { sheetOf, stillProgram, screenOf, differing } from "./helpers/drawingVice.mjs";

const skip = realVice ? false : "no real VICE";
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), "still-"));

const SHIP = "...11.\n..122.\n.11111\n11.11.";
const SHIP_SVG = '<svg viewBox="0 0 24 21"><circle cx="12" cy="10" r="9" fill="#813338"/><rect x="8" y="6" width="8" height="5" fill="#ffffff"/></svg>';
const SCENE_SVG = '<svg viewBox="0 0 320 200"><rect width="320" height="120" fill="#6abfc6"/><rect y="120" width="320" height="80" fill="#56ac4d"/>'
  + '<circle cx="250" cy="45" r="28" fill="#edf171"/><path d="M60 130L110 70L160 130Z" fill="#813338"/></svg>';
const SCENE_PIXELS = Array.from({ length: 25 }, (_, y) => `${"e".repeat(20 + y)}${"55".repeat(20)}`.slice(0, 40)).join("\n");

test("real VICE: still sprites and charsets of pixels and svg show their preview", { timeout: 600_000, skip }, async () => {
  const dir = out();
  try {
    await realViceSession({ port: 6585, display: ":185" }, async (call, request) => {
      for (const [name, source, mode] of [["hires", { pixels: SHIP }, "hires"], ["multi", { pixels: SHIP, mirror: "x" }, "multicolor"], ["svg", { svg: SHIP_SVG }, "hires"]]) {
        const answer = await request("c64_graphics", { op: "convert_sprites", ...source, mode, outputDir: dir, name });
        const data = answer.structuredContent.data;
        const sheet = await sheetOf(answer);
        const paper = sheet.at(0, 0);
        const registers = { 0xd000: 124, 0xd001: 130, 0xd010: 0, 0xd017: 0, 0xd01d: 0, 0xd015: 1, 0xd01c: mode === "multicolor" ? 1 : 0, 0xd027: data.colors[0], 0xd025: data.sharedColors?.[0] ?? 0, 0xd026: data.sharedColors?.[1] ?? 0, 0x07f8: 0xc0, 0xd020: paper, 0xd021: paper };
        await call("c64_program", { op: "upload_run_asm", path: stillProgram(dir, { registers, at: 0x3000, bytes: fs.readFileSync(path.join(dir, `${name}.bin`)).subarray(0, 64) }) });
        const seen = await screenOf(call);
        const scale = sheet.width / 24;
        assert.equal(differing(seen, 100, 80, 24, 21, (x, y) => sheet.at(x * scale, y * scale)), 0, name);
      }
      for (const [name, source] of [["glyphs", { pixels: "A:\n.111\n1...1\n11111\n1...1\n\nB:\n1111\n1..1\n111\n1..1\n1111" }], ["sheet", { svg: '<svg viewBox="0 0 32 8"><circle cx="4" cy="4" r="4" fill="#fff"/><rect x="9" y="1" width="6" height="6" fill="#fff"/><path d="M16 8L20 0L24 8Z" fill="#fff"/></svg>' }]]) {
        const answer = await request("c64_graphics", { op: "convert_font", ...source, outputDir: dir, name });
        const glyphs = answer.structuredContent.data.glyphs;
        const bytes = fs.readFileSync(path.join(dir, `${name}.bin`));
        const sheet = await sheetOf(answer);
        const scale = sheet.width / (Math.min(16, glyphs) * 9 - 1);
        // A derived font shows only its upper half; the other half is the same reversed.
        const shown = glyphs === 256 && name === "glyphs" ? 128 : glyphs;
        const screen = Array.from({ length: shown }, (_, g) => [0x0400 + Math.floor(g / 16) * 40 + (g % 16), g]);
        const registers = { 0xd015: 0, 0xd018: 0x1c, 0xd020: 6, 0xd021: 6 };
        for (const [address, code] of screen) Object.assign(registers, { [address]: code, [address - 0x0400 + 0xd800]: 1 });
        await call("c64_program", { op: "upload_run_asm", path: stillProgram(dir, { registers, at: 0x3000, bytes }) });
        const seen = await screenOf(call);
        let wrong = 0;
        for (let g = 0; g < shown; g += 1) {
          wrong += differing(seen, (g % 16) * 8, Math.floor(g / 16) * 8, 8, 8, (x, y) => sheet.at(((g % 16) * 9 + x) * scale, (Math.floor(g / 16) * 9 + y) * scale));
        }
        assert.equal(wrong, 0, name);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real VICE: still PETSCII screens and bitmaps of pixels and svg show their preview", { timeout: 600_000, skip }, async () => {
  const dir = out();
  try {
    await realViceSession({ port: 6586, display: ":186" }, async (call, request) => {
      const whole = async (what) => {
        const answer = await request("c64_graphics", what);
        const sheet = await sheetOf(answer);
        assert.equal(sheet.width, 320, what.op);
        let seen;
        // The viewer program needs a few frames to be loaded and started.
        for (let i = 0; i < 40; i += 1) {
          seen = await screenOf(call);
          if (differing(seen, 0, 0, 320, 200, sheet.at) === 0) break;
        }
        assert.equal(differing(seen, 0, 0, 320, 200, sheet.at), 0, `${what.op} ${Object.keys(what).join()}`);
        return answer.structuredContent.data;
      };
      await whole({ op: "render_petscii_art", svg: SCENE_SVG });
      await whole({ op: "render_petscii_art", pixels: SCENE_PIXELS });
      for (const format of ["hires", "multicolor"]) {
        await whole({ op: "render_bitmap", svg: SCENE_SVG, format });
        await whole({ op: "render_bitmap", pixels: SCENE_PIXELS, format });
      }
      // The .prg that a drawing writes shows the same screen when it runs by itself.
      const prg = path.join(dir, "scene.prg");
      const answer = await request("c64_graphics", { op: "render_petscii_art", svg: SCENE_SVG, outputPath: prg, dryRun: true });
      const sheet = await sheetOf(answer);
      await call("c64_program", { op: "run_prg", path: prg });
      let wrong = -1;
      for (let i = 0; i < 40 && wrong !== 0; i += 1) wrong = differing(await screenOf(call), 0, 0, 320, 200, sheet.at);
      assert.equal(wrong, 0, "prg");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
