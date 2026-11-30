// Animated GIF output for recorded C64 frames.
import { Buffer } from "node:buffer";
import { GifWriter } from "omggif";
import { VIC_PALETTE } from "./vicBitmap.js";

export interface GifFrame {
  /** One palette index (0-15) per byte, width * height bytes. */
  readonly pixels: Uint8Array;
  /** Time this frame stays on screen, in milliseconds. */
  readonly durationMs: number;
}

/** GIF delays count hundredths of a second; browsers show anything below 2 as 10. */
const MIN_DELAY_CS = 2;

/**
 * Encodes indexed frames as a looping GIF. The C64's fixed 16-colour palette is the global colour
 * table, so no colour quantisation takes place and every pixel keeps its exact C64 colour.
 */
export function encodeGif(frames: readonly GifFrame[], width: number, height: number): Buffer {
  if (frames.length === 0) throw new Error("A GIF needs at least one frame");
  const palette = VIC_PALETTE.map(([r, g, b]) => (r << 16) | (g << 8) | b);
  // LZW output stays below 1.5 bytes per pixel with 4-bit pixels; the rest covers headers and block framing.
  const capacity = 1024 + frames.length * (Math.ceil(width * height * 1.5) + 1024);
  const buffer = Buffer.alloc(capacity);
  const writer = new GifWriter(buffer, width, height, { palette, loop: 0 });
  for (const frame of frames) {
    if (frame.pixels.length < width * height) throw new Error("A frame has fewer pixels than the GIF size");
    const indexed = new Uint8Array(width * height);
    for (let i = 0; i < indexed.length; i += 1) indexed[i] = frame.pixels[i]! & 0x0f;
    writer.addFrame(0, 0, width, height, indexed, { delay: Math.max(MIN_DELAY_CS, Math.round(frame.durationMs / 10)) });
  }
  const end = writer.end();
  return Buffer.from(buffer.subarray(0, end));
}
