// data/graphics/tiles.bin: the background tiles that are drawn in C64 pixels, as scripts/pictures/tiles.mjs packs them. The
// surfaces are materials (materials.ts) whose pattern is drawn; the things stand on a ground (pixelTiles.ts).
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

/** 8 double-width pixels by 16 rows. */
export const TILE_COLUMNS = 8, TILE_ROWS = 16;
/** The 128 signs of a key picture, or for one that came before in the movement its number: 0 the still picture. */
type Keys = ReadonlyArray<string | number>;
/** Signs: "." the surface, "1" to "3" its marks, "_" a hole; `colors` are the best colours for 0 to 3. It moves by key pictures or as a whole. */
export type PackedSurface = readonly [name: string, colors: string, ground: 0 | 1, still: string, move: Keys | "drift" | "fall" | "rise" | 0, also: readonly string[]];
/** Signs: "." the ground, "0" to "f" a colour. `facts` are words that are true of it: a jetty is wooden. */
export type PackedThing = readonly [name: string, still: string, moves: Readonly<Record<string, Keys>>, also: readonly string[], facts: readonly string[]];
interface TilePack { readonly surfaces: readonly PackedSurface[]; readonly things: readonly PackedThing[] }

let packed: TilePack | undefined;
export const tilePack = (): TilePack => (packed ??= JSON.parse(brotliDecompressSync(readFileSync(new URL("../../data/graphics/tiles.bin", import.meta.url))).toString("utf8")) as TilePack);

/** The key pictures of a movement as their signs. */
export function keysOf(still: string, keys: Keys): string[] {
  const drawn: string[] = [];
  for (const key of keys) drawn.push(key === 0 ? still : typeof key === "number" ? drawn[key - 1]! : key);
  return drawn;
}
