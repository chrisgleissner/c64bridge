// A picture of one ink beside coloured ones: light falls from the upper left, so its upper left rim is lighter and its lower
// right rim darker, and the thin gaps inside, which are its lines, become dark lines. Works on the samples of a picture.
import { VIC_PALETTE } from "../vicBitmap.js";
import { spread, type Samples } from "./pictureReduce.js";

/** For each C64 colour its shadow and its light. */
const TONES: ReadonlyArray<readonly [number, number]> = [
  [0, 11], [12, 1], [9, 10], [14, 1], [11, 10], [11, 13], [0, 14], [8, 1], [9, 7], [11, 8], [2, 15], [0, 12], [11, 15], [5, 1], [6, 3], [12, 1],
];

const WINGS = [15, 12];

/** `columnWidth` is the width of a pixel: 2 in multicolor. `lineColor` is the colour of the gaps inside; default: the shadow. */
export function toned({ width, height, data }: Samples, color: number, samples: number, columnWidth = 2, lineColor?: number): Samples {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p += 1) mask[p] = data[p * 4 + 3]! < 128 ? 0 : 1;
  const wide = samples * columnWidth;
  const rx = Math.round(wide * 0.45), ry = Math.round(samples * 0.7);
  const closed = spread(spread(mask, width, height, rx, ry, true), width, height, rx, ry, false);
  // A line narrower than a pixel would lose against its surroundings.
  const gap = closed.map((on, p) => (on && !mask[p] ? 1 : 0));
  const lines = spread(gap, width, height, Math.round(wide * 0.12), Math.round(samples * 0.14), true);
  // Dark colours are lost on a dark screen: the next lighter one carries the picture, and they are its shadow.
  color = { 0: 11, 6: 14, 9: 8, 11: 12 }[color] ?? color;
  const ink = color;
  const [shade, light] = TONES[color]!;
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= width || y >= height ? 0 : closed[y * width + x]!);
  const dx = Math.round(wide * 0.55), dy = Math.round(samples * 0.8);
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const p = y * width + x;
    if (!closed[p]) continue;
    // Wings keep their greys.
    const wing = WINGS.find((grey) => grey !== ink && mask[p] && VIC_PALETTE[grey]!.every((value, i) => value === data[p * 4 + i]));
    if (wing !== undefined) { out.set([...VIC_PALETTE[wing]!, 255], p * 4); continue; }
    const dark = !at(x + dx, y + dy), bright = !at(x - dx, y - dy);
    const tone = lines[p] ? lineColor ?? shade : dark === bright ? color : dark ? shade : light;
    out.set([...VIC_PALETTE[tone]!, 255], p * 4);
  }
  return { width, height, data: out };
}
