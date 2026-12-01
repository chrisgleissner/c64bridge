// Minimal animated GIF writer for capture_sequence. Frames are palette indexes (VIC-II colours 0..15), so each
// frame needs only the 4-bit LZW codes of the GIF89a format. Output is deterministic.
import { Buffer } from "node:buffer";
import { VIC_PALETTE } from "../vicBitmap.js";

const MIN_CODE_SIZE = 4;

/** LZW-compresses palette indexes (values 0..15) into GIF image data sub-blocks, terminator included. */
export function lzwSubBlocks(pixels: Uint8Array): Buffer {
  const clear = 1 << MIN_CODE_SIZE;
  const end = clear + 1;
  const bytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let codeSize = MIN_CODE_SIZE + 1;
  const emit = (code: number): void => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };
  let dictionary = new Map<number, number>();
  let next = end + 1;
  const reset = (): void => {
    dictionary = new Map();
    next = end + 1;
    codeSize = MIN_CODE_SIZE + 1;
  };
  emit(clear);
  let prefix = pixels[0]! & 0x0f;
  for (let i = 1; i < pixels.length; i += 1) {
    const value = pixels[i]! & 0x0f;
    const key = (prefix << 4) | value;
    const found = dictionary.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dictionary.set(key, next);
      if (next === (1 << codeSize) && codeSize < 12) codeSize += 1;
      next += 1;
    } else {
      emit(clear);
      reset();
    }
    prefix = value;
  }
  if (pixels.length > 0) emit(prefix);
  emit(end);
  if (bitCount > 0) bytes.push(bitBuffer & 0xff);
  const blocks: number[] = [MIN_CODE_SIZE];
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  blocks.push(0);
  return Buffer.from(blocks);
}

/** One frame's image descriptor and data, ready to be placed in a GIF stream. */
export function gifFrame(width: number, height: number, pixels: Uint8Array, delayCentiseconds: number): Buffer {
  const control = Buffer.from([0x21, 0xf9, 0x04, 0x00, delayCentiseconds & 0xff, (delayCentiseconds >> 8) & 0xff, 0x00, 0x00]);
  const descriptor = Buffer.alloc(10);
  descriptor[0] = 0x2c;
  descriptor.writeUInt16LE(width, 5);
  descriptor.writeUInt16LE(height, 7);
  return Buffer.concat([control, descriptor, lzwSubBlocks(pixels)]);
}

/** Complete looping GIF from frames made with `gifFrame`. */
export function assembleGif(width: number, height: number, frames: readonly Buffer[]): Buffer {
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "latin1");
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  header[10] = 0x80 | 0x70 | (MIN_CODE_SIZE - 1);
  const palette = Buffer.alloc(16 * 3);
  VIC_PALETTE.slice(0, 16).forEach(([r, g, b], index) => { palette[index * 3] = r; palette[index * 3 + 1] = g; palette[index * 3 + 2] = b; });
  const loop = Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "latin1"), 0x03, 0x01, 0x00, 0x00, 0x00]);
  return Buffer.concat([header, palette, loop, ...frames, Buffer.from([0x3b])]);
}
