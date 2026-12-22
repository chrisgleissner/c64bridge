// PNG files of captured frames. A capture writes hundreds of them, so speed counts more than the last byte: at the
// highest compression level a picture full of text takes 30 to 200 ms of processor time, at the level used here about 3 ms.
import { Buffer } from "node:buffer";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { VIC_PALETTE } from "../vicBitmap.js";
import { pngFile } from "./output.js";

/** Level 6 needs more than twice the time of this one for files that are a tenth smaller. */
const LEVEL = 5;
const deflate = promisify<Buffer, zlib.ZlibOptions, Buffer>(zlib.deflate);

/** The bytes R, G, B, A of each palette index as one number in the byte order of this computer. */
const COLOURS = new Uint32Array(Uint8Array.from(VIC_PALETTE.flatMap(([r, g, b]) => [r, g, b, 0xff])).buffer);

/** RGBA PNG of palette indexes, one per byte; indexes above 15 use their low four bits. Compresses on a thread of the pool. */
export async function encodeIndexedPng(width: number, height: number, pixels: Uint8Array): Promise<Buffer> {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const row = new Uint32Array(width);
  const bytes = new Uint8Array(row.buffer);
  for (let y = 0; y < height; y += 1) {
    const from = y * width;
    for (let x = 0; x < width; x += 1) row[x] = COLOURS[pixels[from + x]! & 0x0f]!;
    raw.set(bytes, y * (width * 4 + 1) + 1); // the byte before it is 0: no filter
  }
  return pngFile(width, height, await deflate(raw, { level: LEVEL }));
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
