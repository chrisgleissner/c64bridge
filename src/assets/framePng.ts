// PNG files of captured frames. A capture writes hundreds of them, so speed counts more than the last byte: at the
// highest compression level a picture full of text takes 30 to 200 ms of processor time, at the level used for files about 3 ms.
import { Buffer } from "node:buffer";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { VIC_PALETTE } from "../vicBitmap.js";
import { pngFile } from "./output.js";

/** Level 6 needs more than twice the time of this one for files that are a tenth smaller. */
const LEVEL = 5;
const deflate = promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.deflate);

const PALETTE = Uint8Array.from(VIC_PALETTE.flat());

/**
 * PNG with a palette and four bits per pixel; indexes above 15 use their low four bits. Compresses on a thread of the pool.
 * `level` 9 is for a picture in an answer: some clients hand its base64 to the model as text, where each byte costs tokens.
 */
export async function encodeIndexedPng(width: number, height: number, pixels: Uint8Array, level = LEVEL): Promise<Buffer> {
  const stride = Math.ceil(width / 2) + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const from = y * width;
    const to = y * stride + 1; // the byte before it is 0: no filter
    for (let x = 0; x < width; x += 1) raw[to + (x >> 1)]! |= (pixels[from + x]! & 0x0f) << (x & 1 ? 0 : 4);
  }
  return pngFile(width, height, await deflate(raw, { level }), PALETTE);
}

/** Compressions that run at the same time; the pool of Node has four threads by default. */
const PARALLEL = 4;

/**
 * The PNG of every frame, in order. A picture that stands still is encoded once. `onEncoded` gets the number of finished
 * frames and may throw to end the work.
 */
export async function encodeFrames(frames: ReadonlyArray<{ readonly width: number; readonly height: number; readonly pixels: Uint8Array }>, onEncoded?: (count: number) => void): Promise<Buffer[]> {
  const files = new Array<Promise<Buffer>>(frames.length);
  let next = 0;
  let encoded = 0;
  const work = async () => {
    while (next < frames.length) {
      const index = next;
      next += 1;
      const { width, height, pixels } = frames[index]!;
      const before = frames[index - 1];
      const same = before !== undefined && before.width === width && before.height === height && Buffer.compare(before.pixels, pixels) === 0;
      files[index] = same ? files[index - 1]! : encodeIndexedPng(width, height, pixels);
      await files[index];
      encoded += 1;
      try { onEncoded?.(encoded); } catch (error) { next = frames.length; throw error; }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return Promise.all(files);
}
