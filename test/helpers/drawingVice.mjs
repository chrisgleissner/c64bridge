// What the real-VICE tests of drawings share: the preview of an answer as colour indexes, a program that sets up the
// screen, and the comparison of the two.
import { Buffer } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { Jimp } from "jimp";
import { VIC_PALETTE } from "../../src/vicBitmap.js";

const indexOf = new Map(VIC_PALETTE.map((rgb, i) => [rgb.join(), i]));

export async function sheetOf(result) {
  const png = await Jimp.read(Buffer.from(result.content.find((part) => part.type === "image").data, "base64"));
  const { data, width, height } = png.bitmap;
  return { width, height, at: (x, y) => indexOf.get([...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)].join()) };
}

/** A program that clears the screen, writes `registers` (address: value), has `bytes` at `at` and then waits. */
export function stillProgram(dir, { registers, at, bytes }) {
  const pokes = Object.entries(registers).map(([address, value]) => `    lda #${value}\n    sta ${Number(address)}`).join("\n");
  const data = Array.from({ length: Math.ceil(bytes.length / 16) }, (_, i) => `    .byte ${[...bytes.subarray(i * 16, i * 16 + 16)].join(",")}`).join("\n");
  const file = path.join(dir, "still.asm");
  fs.writeFileSync(file, `*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text "2061"\n    .byte 0, 0, 0\n    sei\n    ldx #0\nclear:\n    lda #$20\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne clear\n${pokes}\ndone:\n    jmp done\n*=${at}\n${data}\n`);
  return file;
}

/** One picture of the 320x200 window, a colour index per pixel. */
export async function screenOf(call) {
  const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
  return Buffer.from(screen.frames[0].pixels.data, "base64");
}

/** How many pixels of the rectangle at `left`, `top` differ from `expected(x, y)`. */
export function differing(seen, left, top, width, height, expected) {
  let wrong = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if ((seen[(top + y) * 320 + left + x] & 15) !== expected(x, y)) wrong += 1;
  }
  return wrong;
}
