// Animations that the drawing operations write, played by their own routine in a real VICE: the screen at each step is the
// picture of that step in the answer's contact sheet.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { screenOf, differing } from "./helpers/drawingVice.mjs";

const indexOf = new Map(VIC_PALETTE.map((rgb, i) => [rgb.join(), i]));

async function sheetOf(result) {
  const png = await Jimp.read(Buffer.from(result.content.find((part) => part.type === "image").data, "base64"));
  const { data, width } = png.bitmap;
  return { width, at: (x, y) => indexOf.get([...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)].join()) };
}

/** Waits for a flag, then steps at raster line 251, outside the visible lines. */
const stepper = (setup, step) => `*=$0801
    .word $080b, 10
    .byte $9e
    .text "2061"
    .byte 0, 0, 0
    sei
${setup}
main:
    lda $02
    beq main
wait:
    lda $d012
    cmp #251
    bne wait
${step}
    lda #0
    sta $02
    jmp main
`;

const skip = realVice ? false : "no real VICE";

test("[A:TOOL-999r] real VICE: a sprite animation played by its routine shows the sheet, two loops", { timeout: 600_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "anim-"));
  try {
    await realViceSession({ port: 6581, display: ":181" }, async (call, request) => {
      const pixels = "a:\n....11\n...1221\n..111111\n..1..1\n\nb = a:\n4: .1....1\n\nc = a right 2:\n\nanim walk: a b c b @1";
      const answer = await request("c64_graphics", { op: "convert_sprites", pixels, outputDir: out, name: "hero" });
      const data = answer.structuredContent.data;
      const sheet = await sheetOf(answer);
      const scale = sheet.width / (4 * 25 - 1);
      const paper = sheet.at(0, 0);
      const setup = `    lda #${paper}\n    sta $d020\n    sta $d021\n    ldx #0\nclear:\n    lda #$20\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne clear\n`
        + `    lda #124\n    sta $d000\n    lda #130\n    sta $d001\n    lda #0\n    sta $d010\n    sta $d017\n    sta $d01d\n    sta $02\n    lda #1\n    sta $d015\n    sta $d01c\n`
        + `    lda #${data.sharedColors[0]}\n    sta $d025\n    lda #${data.sharedColors[1]}\n    sta $d026\n    lda #${data.colors[0]}\n    sta $d027`;
      fs.writeFileSync(path.join(out, "main.asm"), `${stepper(setup, "    ldx #hero_anim_walk\n    jsr hero_step\n    sta $07f8")}*=$3000\n.include "hero.inc"\n`);
      await call("c64_program", { op: "upload_run_asm", path: path.join(out, "main.asm") });
      for (let step = 0; step < 8; step += 1) {
        await call("c64_memory", { op: "write", address: "$0002", bytes: "$01" });
        await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0002", bytes: "$00" }, timeoutMs: 20_000 });
        const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
        const seen = Buffer.from(screen.frames[0].pixels.data, "base64");
        let wrong = 0;
        // The frame of the step is the cell of the sheet's one row.
        for (let y = 0; y < 21; y += 1) {
          for (let x = 0; x < 24; x += 1) if (seen[(80 + y) * 320 + 100 + x] !== sheet.at(((step % 4) * 25 + x) * scale, y * scale)) wrong += 1;
        }
        assert.equal(wrong, 0, `step ${step}: ${wrong} pixels differ`);
      }
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("[A:TOOL-999s] real VICE: animated tiles show the sheet, with rewritten characters and with switched sets", { timeout: 600_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "anim-"));
  try {
    await realViceSession({ port: 6582, display: ":182" }, async (call, request) => {
      const pixels = "wall:\n11111111\n1...1...\n11111111\n..1...1.\n\nwater:\n..66....\n.6..6...\n\nfire:\n...2....\n..272...\n.27772..\n\nflame = fire flip:\n\nanim flow: water left 2 @1\nanim burn: fire flame @1";
      for (const animation of ["chars", "sets"]) {
        const answer = await request("c64_graphics", { op: "convert_tiles", pixels, animation, outputDir: out, name: "land", overwrite: true });
        const sheet = await sheetOf(answer);
        const columns = 4;
        const scale = sheet.width / (columns * 9 - 1);
        const place = [0, 1, 2].map((i) => `    lda land_tile_chars+${i}\n    sta ${1024 + i}\n    lda land_tile_colors+${i}\n    sta ${55296 + i}\n`).join("");
        const setup = `    lda #0\n    sta $02\n    sta $d020\n    sta $d021\n    ldx #0\nclear:\n    lda #$20\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne clear\n${place}    lda #$18\n    sta $d018`;
        fs.writeFileSync(path.join(out, "main.asm"), `${stepper(setup, "    jsr land_animate")}*=$2000\n.include "land.inc"\n`);
        await call("c64_program", { op: "upload_run_asm", path: path.join(out, "main.asm") });
        for (let step = 1; step <= 8; step += 1) {
          await call("c64_memory", { op: "write", address: "$0002", bytes: "$01" });
          await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0002", bytes: "$00" }, timeoutMs: 20_000 });
          const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
          const seen = Buffer.from(screen.frames[0].pixels.data, "base64");
          // Tile, row of the sheet and frame that the tile shows now.
          for (const [tile, row, frame] of [[0, 0, 0], [1, 1, (step - 1) % 4], [2, 2, (step - 1) % 2]]) {
            let wrong = 0;
            for (let y = 0; y < 8; y += 1) {
              for (let x = 0; x < 8; x += 1) if (seen[y * 320 + tile * 8 + x] !== sheet.at((frame * 9 + x) * scale, (row * 9 + y) * scale)) wrong += 1;
            }
            assert.equal(wrong, 0, `${animation} step ${step} tile ${tile}: ${wrong} pixels differ`);
          }
        }
      }
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("[A:TOOL-999t] real VICE: @12fps shows each picture for 4 or 5 video frames on PAL and 5 on NTSC", { timeout: 600_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "anim-"));
  try {
    for (const [system, hz, port] of [["-pal", 50, 6583], ["-ntsc", 60, 6584]]) {
      await realViceSession({ port, display: `:${port - 6400}`, viceArgs: system }, async (call) => {
        await call("c64_graphics", { op: "convert_sprites", pixels: "a:\n1\n\nb:\n11\n\nc:\n111\n\nanim w: a b c @12fps", outputDir: out, name: "hero", overwrite: true });
        // One call of the routine per video frame, 120 frames, with what it returns logged at $2000.
        const program = `*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text "2061"\n    .byte 0, 0, 0\n    sei\n    lda #0\n    sta $02\nmain:\nleave:\n    lda $d012\n    cmp #251\n    beq leave\nwait:\n    lda $d012\n    cmp #251\n    bne wait\n    ldx #0\n    jsr hero_step\n    ldy $02\n    sta $2000,y\n    inc $02\n    lda $02\n    cmp #120\n    bne main\ndone:\n    jmp done\n*=$3000\n.include "hero.inc"\n`;
        fs.writeFileSync(path.join(out, "count.asm"), program);
        await call("c64_program", { op: "upload_run_asm", path: path.join(out, "count.asm") });
        await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0002", bytes: "$78" }, timeoutMs: 60_000 });
        const log = Buffer.from((await call("c64_memory", { op: "read", address: "$2000", length: 120 })).hexData.slice(1), "hex");
        const runs = [];
        log.forEach((value, i) => { if (i && value === log[i - 1]) runs[runs.length - 1] += 1; else runs.push(1); });
        const whole = runs.slice(0, -1);
        assert.ok(whole.every((n) => n === Math.floor(hz / 12) || n === Math.ceil(hz / 12)), `${system}: ${whole.join()}`);
        assert.equal(whole.slice(0, 12).reduce((a, b) => a + b, 0), hz, `${system}: 12 pictures take a second`);
      });
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("[A:TOOL-999y] real VICE: pictures of an animated svg equal the preview and last as asked on PAL and NTSC", { timeout: 600_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "anim-"));
  const ship = '<svg viewBox="0 0 24 21"><path d="M12 1L19 18L12 14L5 18Z" fill="#ffffff"><animateTransform attributeName="transform" type="rotate" from="0 12 10.5" to="360 12 10.5" dur="1s" repeatCount="indefinite"/></path></svg>';
  try {
    for (const [model, frames, port] of [["-pal", 5, 6583], ["-ntsc", 6, 6584]]) {
      await realViceSession({ port, display: `:${port - 6400}`, viceArgs: model }, async (call, request) => {
        const answer = await request("c64_graphics", { op: "convert_sprites", svg: ship, anim: "turn: @10fps", outputDir: out, name: "ship", overwrite: true });
        const data = answer.structuredContent.data;
        const sheet = await sheetOf(answer);
        const columns = 8;
        const scale = sheet.width / (columns * 25 - 1);
        const paper = sheet.at(0, 0);
        const setup = `    lda #${paper}\n    sta $d020\n    sta $d021\n    ldx #0\nclear:\n    lda #$20\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne clear\n`
          + `    lda #124\n    sta $d000\n    lda #130\n    sta $d001\n    lda #0\n    sta $d010\n    sta $d017\n    sta $d01d\n    sta $d01c\n    sta $02\n    lda #1\n    sta $d015\n    lda #${data.colors[0]}\n    sta $d027\n`
          + "    ldx #ship_anim_turn\n    jsr ship_step\n    sta $07f8\n    sta $04";
        // Calls once per video frame until the picture changes; $03 counts the video frames of the one before.
        const step = `    lda #0
    sta $03
frame:
    lda $d012
    cmp #251
    beq frame
line:
    lda $d012
    cmp #251
    bne line
    inc $03
    ldx #ship_anim_turn
    jsr ship_step
    cmp $04
    beq frame
    sta $04
    sta $07f8`;
        fs.writeFileSync(path.join(out, "main.asm"), `${stepper(setup, step)}*=$3000\n.include "ship.inc"\n`);
        await call("c64_program", { op: "upload_run_asm", path: path.join(out, "main.asm") });
        const lasted = [];
        for (let picture = 1; picture <= 12; picture += 1) {
          await call("c64_memory", { op: "write", address: "$0002", bytes: "$01" });
          await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0002", bytes: "$00" }, timeoutMs: 20_000 });
          const count = await call("c64_memory", { op: "read", address: "$0003", length: 1 });
          lasted.push(parseInt(JSON.stringify(count).match(/"\$([0-9A-F]{2})"/i)[1], 16));
          const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
          const seen = Buffer.from(screen.frames[0].pixels.data, "base64");
          const shownNow = picture % 10;
          let wrong = 0;
          for (let y = 0; y < 21; y += 1) {
            for (let x = 0; x < 24; x += 1) if (seen[(80 + y) * 320 + 100 + x] !== sheet.at(((shownNow % columns) * 25 + x) * scale, (Math.floor(shownNow / columns) * 22 + y) * scale)) wrong += 1;
          }
          assert.equal(wrong, 0, `${model} picture ${shownNow}: ${wrong} pixels differ`);
        }
        // The first one began before the loop started to count.
        assert.deepEqual(lasted.slice(1), Array(11).fill(frames), model);
      });
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("real VICE: free-running animations show only whole frames", { timeout: 600_000, skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "anim-"));
  try {
    await realViceSession({ port: 6589, display: ":189" }, async (call) => {
      // Solid frames that differ everywhere, changed every video frame: half of an old and half of a new one would show.
      const solid = (colour, rows, width) => Array.from({ length: rows }, () => colour.repeat(width)).join("\n");
      const sprite = await call("c64_graphics", { op: "convert_sprites", pixels: `a:\n${solid("1", 21, 24)}\n\nb:\n${solid("1.", 21, 12)}\n\nanim w: a b @1`, mode: "hires", outputDir: out, name: "hero", overwrite: true });
      assert.equal(sprite.frames, 2);
      const tile = await call("c64_graphics", { op: "convert_tiles", pixels: `a:\n${solid("1", 8, 8)}\n\nb:\n${solid("1.1.1.1.", 8, 1)}\n\nanim t: a b @1`, outputDir: out, name: "land", overwrite: true });
      assert.equal(tile.animatedChars, 1);
      const setup = "    ldx #0\nclear:\n    lda #$20\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne clear\n"
        + "    lda #0\n    sta $d020\n    sta $d021\n    sta $d010\n    sta $d017\n    sta $d01d\n    sta $d01c\n    lda #124\n    sta $d000\n    lda #130\n    sta $d001\n    lda #1\n    sta $d015\n    sta $d027\n    sta $d800\n    lda #0\n    sta $0400\n    lda #$18\n    sta $d018";
      const program = `*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text "2061"\n    .byte 0, 0, 0\n    sei\n${setup}\nmain:\nleave:\n    lda $d012\n    cmp #251\n    beq leave\nwait:\n    lda $d012\n    cmp #251\n    bne wait\n    jsr land_animate\n    ldx #0\n    jsr hero_step\n    sta $07f8\n    jmp main\n*=$2000\n.include "land.inc"\n*=$3000\n.include "hero.inc"\n`;
      fs.writeFileSync(path.join(out, "free.asm"), program);
      await call("c64_program", { op: "upload_run_asm", path: path.join(out, "free.asm") });
      const seen = new Set();
      for (let i = 0; i < 40; i += 1) {
        const screen = await screenOf(call);
        // Every other column of the second frame is empty.
        const shows = (left, top, width, height) => [0, 1].find((frame) => differing(screen, left, top, width, height, (x) => (frame && x % 2 ? 0 : 1)) === 0);
        const both = [shows(0, 0, 8, 8), shows(100, 80, 24, 21)];
        // Until the program has started, the screen is BASIC's.
        if (!seen.size && both.includes(undefined)) continue;
        assert.ok(both.every((frame) => frame !== undefined), `capture ${i} has a torn picture`);
        seen.add(`${both}`);
      }
      assert.ok(seen.size > 1, [...seen].join(" "));
    });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
