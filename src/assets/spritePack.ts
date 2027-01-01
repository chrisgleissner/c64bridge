// data/graphics/sprites.bin: the sprites that are drawn in C64 pixels, as scripts/pictures/sprites.mjs packs them. The names
// (pictures.ts) and the drawing (pixelSprites.ts) read the same list.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

/** 252 pixels of a picture in one text: "." transparent, "0" black, "1" white, "c" the own colour. */
export type PackedSprite = readonly [name: string, color: number, still: string, moves: Readonly<Record<string, ReadonlyArray<string | number>>>, also?: readonly string[]];
export const SPRITE_COLUMNS = 12;

let packed: readonly PackedSprite[] | undefined;
export const spritePack = (): readonly PackedSprite[] => (packed ??= JSON.parse(brotliDecompressSync(readFileSync(new URL("../../data/graphics/sprites.bin", import.meta.url))).toString("utf8")) as PackedSprite[]);
