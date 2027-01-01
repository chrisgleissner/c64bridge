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
