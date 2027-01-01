// Named pictures that are drawn in the pixels of a multicolor sprite. An outline that is made small for 24x21 loses what a
// sprite needs, such as an eye of one pixel; these replace the usual picture of a name in that size and mode only.
// data/graphics/sprites.bin holds them, packed by scripts/pictures/sprites.mjs, which describes the form of the sources.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import type { Drawing } from "./drawing.js";
import { TRANSPARENT, luminance } from "./model.js";
import { movedSamples } from "./pictureMotion.js";
import { findPicture, type PictureItem } from "./pictures.js";

const WIDTH = 12, HEIGHT = 21;
const CLEAR = -1, BLACK = 0, WHITE = 1, OWN = 2;
type Pixels = Int8Array;

export interface PixelSprite {
  readonly name: string;
  /** The own colour that it has unless the caller gives one. */
  readonly color: number;
  /** 12 x 21 pixels: -1 transparent, 0 black, 1 white, 2 the own colour. */
  readonly still: Pixels;
  /** The key pictures of its own movements. */
  readonly moves: ReadonlyMap<string, readonly Pixels[]>;
}

let sprites: ReadonlyMap<string, PixelSprite> | undefined;
/** The drawn sprites by the picture that they stand for, so that every synonym of a name finds them. */
export function pixelSprites(): ReadonlyMap<string, PixelSprite> {
  if (sprites) return sprites;
  const packed = JSON.parse(brotliDecompressSync(readFileSync(new URL("../../data/graphics/sprites.bin", import.meta.url))).toString("utf8")) as Array<[string, number, string, Record<string, Array<string | number>>]>;
  const pixels = (text: string): Pixels => Int8Array.from(text, (one) => ".01c".indexOf(one) - 1);
  return (sprites = new Map(packed.map(([name, color, text, moves]) => {
    const still = pixels(text);
    return [findPicture(name).picture.id, { name, color, still, moves: new Map(Object.entries(moves).map(([move, keys]) => {
      const drawn: Pixels[] = [];
      for (const key of keys) drawn.push(key === 0 ? still : typeof key === "number" ? drawn[key - 1]! : pixels(key));
      return [move, drawn];
    })) }];
  })));
}

/** A drawing of names whose pictures are drawn in pixels where the server has them so. They need no credit. */
export function withPixelSprites<T extends Drawing>(drawing: T): T {
  if (!drawing.names) return drawing;
  const changed = new Map<unknown, PictureItem>();
  const names = drawing.names.map((item) => {
    const sprite = item.markup === undefined && !item.material && !item.picture.winged ? pixelSprites().get(item.picture.id) : undefined;
    if (!sprite) return item;
    const own: PictureItem = { ...item, sprite, picture: { ...item.picture, id: `o:${sprite.name}`, author: "" } };
    changed.set(item, own);
    return own;
  });
  return { ...drawing, names, pictures: drawing.pictures?.map((picture) => changed.get(picture) ?? picture) };
}

const mirrored = (pixels: Pixels): Pixels => pixels.map((_, p) => pixels[p - (p % WIDTH) + WIDTH - 1 - (p % WIDTH)]!);

/** What another movement shows when the sprite has no pictures of the one that is asked for. */
const INSTEAD: Readonly<Record<string, string>> = { run: "walk", walk: "run", turn: "spin" };

/** The still sprite, or `count` steps of a movement. */
export const stillPixels = ({ still }: PixelSprite, flip: boolean): Pixels => (flip ? mirrored(still) : still);
export function movingPixels(sprite: PixelSprite, motion: string, count: number, flip: boolean): Pixels[] {
  const keys = sprite.moves.get(motion) ?? sprite.moves.get(INSTEAD[motion] ?? "");
  const steps = keys
    // A door opens and closes again in one round, as every other movement ends where it begins.
    ? Array.from({ length: count }, (_, i) => keys[motion === "open" ? Math.round((keys.length - 1) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / count))) : Math.floor((i * keys.length) / count)]!)
    : bent(sprite.still, motion, count);
  return flip ? steps.map(mirrored) : steps;
}

/** Samples of a pixel in each direction of the moved sprite, and how much denser the still one is. */
const SAMPLES = 8, DENSE = 2;

/** The still picture bent as a drawing of the caller is; each pixel takes what fills most of it, and the line around it stays closed. */
function bent(still: Pixels, motion: string, count: number): Pixels[] {
  const cell = { width: WIDTH * 2 * SAMPLES, height: HEIGHT * SAMPLES, samples: SAMPLES };
  const width = cell.width * DENSE, height = cell.height * DENSE, data = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p += 1) {
    const role = still[Math.floor(p / width / (SAMPLES * DENSE)) * WIDTH + Math.floor((p % width) / (2 * SAMPLES * DENSE))]!;
    if (role !== CLEAR) { data[p * 4] = role; data[p * 4 + 3] = 255; }
  }
  return movedSamples({ width, height, data }, motion, count, cell).map(({ data: moved }) => {
    const votes = new Uint16Array(WIDTH * HEIGHT * 4);
    for (let p = 0; p < moved.length / 4; p += 1) {
      const at = Math.floor(p / cell.width / SAMPLES) * WIDTH + Math.floor((p % cell.width) / (2 * SAMPLES));
      votes[at * 4 + (moved[p * 4 + 3] ? moved[p * 4]! : 3)]! += 1;
    }
    const out = Int8Array.from({ length: WIDTH * HEIGHT }, (_, at) => {
      const [black, white, own, clear] = votes.subarray(at * 4, at * 4 + 4) as unknown as [number, number, number, number];
      return clear > SAMPLES * SAMPLES ? CLEAR : black >= white && black >= own ? BLACK : white >= own ? WHITE : OWN;
    });
    return out.map((role, at) => (role === CLEAR && beside(at).some((other) => out[other]! > BLACK) ? BLACK : role));
  });
}

/** The pixels at the four sides, without those beyond the sprite. */
const beside = (at: number): number[] => [at % WIDTH ? at - 1 : -1, at % WIDTH < WIDTH - 1 ? at + 1 : -1, at - WIDTH, at + WIDTH].filter((p) => p >= 0 && p < WIDTH * HEIGHT);

/** The pixels in C64 colours, 24 x 21: two shared colours and one that only this sprite has. */
export function paintedPixels(sprite: PixelSprite, pixels: Pixels, shared: readonly [number, number], color?: number): Int8Array {
  // A white thing that is asked for in red is red, and its small parts turn white. Black is lost in the line around it.
  const count = (role: number): number => sprite.still.reduce((sum, one) => sum + (one === role ? 1 : 0), 0);
  const mostlyWhite = count(WHITE) > count(OWN);
  const swapped = color !== undefined && color !== 1 && mostlyWhite;
  const own = color === undefined || (color === 1 && mostlyWhite) ? sprite.color : color === 0 ? 11 : color;
  const [dark, light] = luminance(shared[0]) <= luminance(shared[1]) ? shared : [shared[1], shared[0]];
  const lined = shared.includes(0);
  // The own colour of the sprite is free when the thing has a shared one.
  const free = shared.includes(own);
  const white = shared.includes(1) ? (own === 1 ? 15 : 1) : free ? 1 : light;
  const colors = [lined ? 0 : dark, swapped ? own : white, swapped ? white : own];
  // Without black there is no line around the picture.
  const edge = (at: number): boolean => { const sides = beside(at); return sides.length < 4 || sides.some((p) => pixels[p] === CLEAR); };
  return Int8Array.from({ length: 2 * WIDTH * HEIGHT }, (_, p) => {
    const at = p >> 1, role = pixels[at]!;
    return role === CLEAR || (role === BLACK && !lined && edge(at)) ? TRANSPARENT : colors[role]!;
  });
}
