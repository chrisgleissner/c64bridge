/** The pictures of a run in one image, at full size so that the text on them can be read. */
import { indexedToRgba } from "../../assets/sequence.js";
import type { BorderFrame } from "../borderProfile.js";

export function sheet(pictures: readonly BorderFrame[]): { width: number; height: number; data: Uint8Array } {
  const columns = pictures.length <= 2 ? pictures.length : pictures.length <= 4 ? 2 : 3;
  const gap = 2;
  const { width: w, height: h } = pictures[0]!;
  const width = columns * (w + gap) - gap;
  const height = Math.ceil(pictures.length / columns) * (h + gap) - gap;
  const data = new Uint8Array(width * height * 4);
  for (let index = 3; index < data.length; index += 4) data[index] = 0xff;
  pictures.forEach((picture, index) => {
    const rgba = indexedToRgba(picture.pixels, w, h);
    const left = (index % columns) * (w + gap);
    const top = Math.floor(index / columns) * (h + gap);
    for (let row = 0; row < h; row += 1) data.set(rgba.subarray(row * w * 4, (row + 1) * w * 4), ((top + row) * width + left) * 4);
  });
  return { width, height, data };
}

/** Without pictures that show the same as the one before; the last one stays, because it shows the end. */
export function different<T extends { readonly picture: BorderFrame }>(pictures: readonly T[]): T[] {
  return pictures.filter(({ picture }, index) => {
    const next = pictures[index + 1]?.picture;
    return !next || next.width !== picture.width || next.height !== picture.height || !Buffer.from(next.pixels.buffer, next.pixels.byteOffset, next.pixels.length).equals(Buffer.from(picture.pixels.buffer, picture.pixels.byteOffset, picture.pixels.length));
  });
}

const WIDEST = 760;

/** The part `[left, top, width, height]` of a picture, each pixel as a square of the largest size that fits. */
export function enlarge({ width, height, pixels }: BorderFrame, [left = 0, top = 0, wide = width, high = height]: readonly number[]): BorderFrame {
  const x = Math.min(left, width - 1), y = Math.min(top, height - 1);
  const w = Math.max(1, Math.min(wide, width - x)), h = Math.max(1, Math.min(high, height - y));
  const scale = Math.max(1, Math.min(8, Math.floor(WIDEST / w), Math.floor(WIDEST / h)));
  const out = new Uint8Array(w * h * scale * scale);
  for (let row = 0; row < h * scale; row += 1) {
    const from = (y + Math.floor(row / scale)) * width + x;
    for (let column = 0; column < w * scale; column += 1) out[row * w * scale + column] = pixels[from + Math.floor(column / scale)]!;
  }
  return { width: w * scale, height: h * scale, pixels: out };
}
