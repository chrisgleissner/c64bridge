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
