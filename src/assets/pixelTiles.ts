// Named things that are drawn in the pixels of a multicolor tile of 16x16: an outline that is made small for a tile loses its
// fronds, planks and stripes. Each pixel has the colour that it should have; the tile set gives it the nearest one that its
// character can have (tileSet.ts). Surfaces that are drawn in pixels are materials (materials.ts).
import type { Drawing } from "./drawing.js";
import { TRANSPARENT } from "./model.js";
import { colorsOf } from "./materials.js";
import type { PictureItem } from "./pictures.js";
import { bentPixels } from "./pixelSprites.js";
import { TILE_COLUMNS, keysOf, tilePack } from "./tilePack.js";
import { sameHue } from "./tileColors.js";

type Pixels = Int8Array;
export interface PixelTile {
  readonly name: string;
  /** 8 x 16 colours, TRANSPARENT where the ground shows. */
  readonly still: Pixels;
  readonly moves: ReadonlyMap<string, readonly Pixels[]>;
}

let tiles: ReadonlyMap<string, PixelTile> | undefined;
export function pixelTiles(): ReadonlyMap<string, PixelTile> {
  const pixels = (text: string): Pixels => Int8Array.from(text, (sign) => (sign === "." ? TRANSPARENT : parseInt(sign, 16)));
  return (tiles ??= new Map(tilePack().things.map(([name, still, moves]) => [name, { name, still: pixels(still), moves: new Map(Object.entries(moves).map(([move, keys]) => [move, keysOf(still, keys).map(pixels)])) }])));
}

/** A drawing of names whose things are drawn as tiles where the server has them so. They need no credit. */
export function withPixelTiles<T extends Drawing>(drawing: T): T {
  if (!drawing.names) return drawing;
  const changed = new Map<unknown, PictureItem>();
  const names = drawing.names.map((item) => {
    const drawnTile = item.tile === undefined || item.picture.winged ? undefined : pixelTiles().get(item.tile);
    if (!drawnTile) return item;
    const own: PictureItem = { ...item, drawnTile, picture: { ...item.picture, id: `o:${drawnTile.name}`, author: "" } };
    changed.set(item, own);
    return own;
  });
  return { ...drawing, names, pictures: drawing.pictures?.map((picture) => changed.get(picture) ?? picture) };
}

/** 16 x 16 colours, mirrored, and with `color` instead of the main one and its shades. */
function painted({ still }: PixelTile, pixels: Pixels, flip: boolean, color?: number): Pixels {
  const counts = new Uint16Array(16);
  for (const one of still) if (one > 1) counts[one]! += 1;
  const main = counts.indexOf(Math.max(...counts));
  const others = [...counts.keys()].filter((one) => counts[one] && one !== main && sameHue(one, main));
  const shades = color === undefined ? [] : [main, ...others].map((one) => [one, colorsOf({ colors: main.toString(16) + one.toString(16) }, color)[one === main ? 0 : 1]!] as const);
  const to = new Map(shades);
  return Int8Array.from({ length: 2 * pixels.length }, (_, p) => {
    const x = (p % (2 * TILE_COLUMNS)) >> 1, one = pixels[Math.floor(p / (2 * TILE_COLUMNS)) * TILE_COLUMNS + (flip ? TILE_COLUMNS - 1 - x : x)]!;
    return to.get(one) ?? one;
  });
}

/** The still tile, or `count` steps of a movement: its own key pictures, or its pixels bent. */
export const stillTile = (tile: PixelTile, flip: boolean, color?: number): Pixels => painted(tile, tile.still, flip, color);
export function movingTile(tile: PixelTile, motion: string, count: number, flip: boolean, color?: number): Pixels[] {
  const keys = tile.moves.get(motion);
  const steps = keys ? Array.from({ length: count }, (_, i) => keys[Math.floor((i * keys.length) / count)]!) : bentPixels(tile.still, TILE_COLUMNS, motion, count);
  return steps.map((step) => painted(tile, step, flip, color));
}
