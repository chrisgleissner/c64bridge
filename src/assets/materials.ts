// Terrain and building materials by name, drawn by rule: svg:"sand, lava, mossy brick". Each tile continues at all four
// sides, because every rule works on a surface that is closed in both directions. No foreign picture is used.
import type { Picture, Shape } from "./pictures.js";
import { VIC_PALETTE } from "../vicBitmap.js";

/** A point of the tile in pixels, the size of the tile, and the time of a movement from 0 to 1. Gives the number of a colour. */
type Rule = (x: number, y: number, tile: Tile) => number;
interface Tile { readonly w: number; readonly h: number; readonly t: number }
export interface Version { readonly word: string; readonly colors: string; readonly rule: Rule; readonly moves?: boolean }
export interface Material { readonly names: readonly string[]; readonly versions: readonly Version[] }

const TURN = 2 * Math.PI;
const wrap = (value: number, by: number): number => ((value % by) + by) % by;
/** A fixed random number from 0 to 1 for a place. */
function dice(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 311, 374761393) ^ Math.imul(y + 97, 668265263) ^ Math.imul(seed + 11, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const parts = (size: number, each: number): number => Math.max(1, Math.round(size / each));

/** Soft patches of about `size` pixels, 0 to 1. */
function patches(x: number, y: number, { w, h }: Tile, size: number, seed: number): number {
  const nx = parts(w, size), ny = parts(h, size);
  const u = (x / w) * nx, v = (y / h) * ny, i = Math.floor(u), j = Math.floor(v);
  const ease = (f: number): number => f * f * (3 - 2 * f);
  const at = (a: number, b: number): number => dice(wrap(a, nx), wrap(b, ny), seed);
  const fx = ease(u - i), fy = ease(v - j);
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
}

/** Irregular stones of about `size`: how far the nearest border is, the place inside the stone, and its number. */
function stones(x: number, y: number, { w, h }: Tile, sizeX: number, sizeY: number, seed: number, loose = 0.7): { edge: number; dx: number; dy: number; id: number } {
  const nx = Math.max(2, parts(w, sizeX)), ny = Math.max(2, parts(h, sizeY));
  const cx = w / nx, cy = h / ny;
  const i0 = Math.floor(x / cx), j0 = Math.floor(y / cy);
  let first = Infinity, second = Infinity, dx = 0, dy = 0, id = 0;
  for (let j = j0 - 2; j <= j0 + 2; j += 1) for (let i = i0 - 2; i <= i0 + 2; i += 1) {
    const a = wrap(i, nx), b = wrap(j, ny);
    const px = (i + 0.5 + (ny % 2 === 0 && b % 2 ? 0.5 : 0) + (dice(a, b, seed) - 0.5) * loose) * cx, py = (j + 0.5 + (dice(a, b, seed + 1) - 0.5) * loose) * cy;
    const d = Math.hypot((x - px) * (sizeY / sizeX), y - py);
    if (d < first) { second = first; first = d; dx = x - px; dy = y - py; id = b * nx + a; } else if (d < second) second = d;
  }
  return { edge: second - first, dx, dy, id };
}

/** Courses of blocks, each course half a block further: the place inside the block, and its number. */
function courses(x: number, y: number, { w, h }: Tile, blockW: number, blockH: number, shifted = true): { u: number; v: number; id: number } {
  y = wrap(y, h);
  const nx = parts(w, blockW), ny = parts(h, blockH);
  const cx = w / nx, cy = h / ny, row = Math.floor(y / cy);
  const along = wrap(x + (shifted && row % 2 ? cx / 2 : 0), w);
  return { u: along % cx, v: y % cy, id: row * 31 + Math.floor(along / cx) };
}

const pixel = (x: number, y: number, { w, h }: Tile): readonly [number, number] => [Math.floor(wrap(x, w) / 2), Math.floor(wrap(y, h))];
/** Single pixels here and there. */
const specks = (x: number, y: number, tile: Tile, seed: number, share: number): boolean => { const [a, b] = pixel(x, y, tile); return dice(a, b, seed) < share; };

// Colours of a rule: 0 the surface, 1 its light, 2 its shadow, 3 what else there is.
const grain = (light: number, dark: number, seed: number): Rule => (x, y, tile) => (specks(x, y, tile, seed, dark) ? 2 : specks(x, y, tile, seed + 7, light) ? 1 : 0);
const ripples: Rule = (x, y, tile) => {
  const { w, h } = tile;
  const s = wrap(y + 1.6 * Math.sin((TURN * x) / w) + 0.8 * Math.sin((2 * TURN * x) / w + 1), h / parts(h, 5.3));
  return s < 1 ? 2 : s < 2 ? 1 : specks(x, y, tile, 3, 0.04) ? 2 : 0;
};
const waves = (size: number, length: number): Rule => (x, y, { w, h, t }) => {
  const rows = Math.max(2, parts(h, size) & ~1), high = h / rows, row = Math.floor(y / high);
  const at = x / w + (row % 2 ? 0.5 : 0) + (row % 2 ? -t : t);
  const crest = y - row * high - high / 2 + 1.3 * Math.cos(TURN * at * parts(w, 16));
  const on = Math.cos(TURN * at * parts(w, 16));
  return Math.abs(crest) < 0.55 && on > length ? 1 : Math.abs(crest - 1) < 0.55 && on > length + 0.35 ? 2 : 0;
};
const glow: Rule = (x, y, tile) => {
  const n = patches(x, y, tile, 8, 21) * 0.5 + patches(x, y, tile, 4, 33) * 0.5 + 0.1 * Math.sin(TURN * (tile.t + patches(x, y, tile, 8, 4) * 1.5));
  return n > 0.53 ? 1 : n > 0.42 ? 2 : 0;
};
const veins: Rule = (x, y, tile) => {
  const { edge } = stones(x, y, tile, 8, 8, 5);
  const heat = 0.5 + 0.5 * Math.sin(TURN * (tile.t + patches(x, y, tile, 8, 9)));
  return edge < 1 + heat ? (edge < 0.5 + heat * 0.8 ? 1 : 2) : 0;
};
const blades = (light: number, dark: number, long: number, seed = 1): Rule => (x, y, tile) => {
  const { h } = tile, [a, b] = pixel(x, y, tile);
  // A blade is a short upright stroke: its foot is rolled, and the pixels above belong to it.
  for (let k = 0; k < long; k += 1) {
    const foot = dice(a, wrap(b + k, h), seed);
    if (foot < light / long) return 1;
    if (foot > 1 - dark / long) return 2;
  }
  return 0;
};
const flowers: Rule = (x, y, tile) => {
  const { dx, dy, id } = stones(x, y, tile, 8, 8, 12, 0.5);
  const ax = Math.abs(Math.floor(dx / 2 + 0.5)), ay = Math.abs(Math.round(dy));
  if (id % 2 === 0 && ax + ay <= 1) return ax + ay === 0 ? 2 : 3;
  return blades(0.3, 0, 2)(x, y, tile);
};
const masonry = (sizeX: number, sizeY: number, joint: number, seed: number, loose = 0.7): Rule => (x, y, tile) => {
  const { edge, dx, dy, id } = stones(x, y, tile, sizeX, sizeY, seed, loose);
  if (edge < joint) return 2;
  const rim = dx * (sizeY / sizeX) + dy;
  return rim < -sizeY * 0.22 ? 1 : specks(x, y, tile, seed + id, 0.05) ? 2 : 0;
};
const cracks: Rule = (x, y, tile) => { const { edge } = stones(x, y, tile, 8, 8, 31, 0.9); return edge < 0.9 ? 2 : edge < 2 ? 1 : 0; };
const blocks = (wide: number, high: number, shifted = true): Rule => (x, y, tile) => {
  const { u, v, id } = courses(x, y, tile, wide, high, shifted);
  if (v >= high - 1 || u < 2) return 2;
  return v < 1 || u < 4 && wide > 8 ? 1 : specks(x, y, tile, id, 0.05) ? 2 : 0;
};
/** Some other colour over a rule, in patches. */
const over = (rule: Rule, share: number, seed: number): Rule => (x, y, tile) => (patches(x, y, tile, 5, seed) * 0.8 + dice(...pixel(x, y, tile), seed) * 0.2 > 1 - share ? 3 : rule(x, y, tile));
const broken = (rule: Rule): Rule => (x, y, tile) => (patches(x, y, tile, 6, 17) > 0.7 ? 2 : rule(x, y, tile));
const boards = (upright: boolean): Rule => (x, y, tile) => {
  const [along, across] = upright ? [wrap(y, tile.h), wrap(x, tile.w)] : [wrap(x, tile.w), wrap(y, tile.h)];
  const long = upright ? tile.h : tile.w, size = (upright ? tile.w : tile.h) / parts(upright ? tile.w : tile.h, 8);
  const board = Math.floor(across / size), v = across - board * size, line = upright ? 2 : 1;
  if (v >= size - line) return 2;
  const end = wrap(along - (board % 2 ? long / 2 : 0), long);
  if (end < (upright ? 1 : 2)) return 2;
  if (v < line) return 1;
  const row = Math.floor(v / line);
  return dice(Math.floor(along / 5), row + board * 9, 3) < 0.22 ? 2 : dice(Math.floor(along / 6), row + board * 9, 8) < 0.15 ? 1 : 0;
};
const glints: Rule = (x, y, { w, h }) => { const d = wrap(x + y * (w / h), w); return d < 2 ? 1 : d > 6 && d < 8 && wrap(y, h) < h * 0.6 ? 1 : d > 11 && d < 13 && wrap(y, h) > h * 0.3 ? 2 : 0; };
const plate: Rule = (x, y, { w, h }) => {
  const u = wrap(x, Math.min(w, 16)), v = wrap(y, Math.min(h, 16)), a = Math.min(w, 16), b = Math.min(h, 16);
  if (u >= a - 2 || v >= b - 1) return 2;
  if (u < 2 || v < 1) return 1;
  const near = (p: number, size: number, step: number): number => (p < size / 2 ? p - step : size - 1 - step - p);
  const rivetX = near(u, a, 2), rivetY = near(v, b, 2);
  return rivetX >= 1 && rivetX < 4 && rivetY >= 0 && rivetY < 2 ? (rivetY < 1 === v < b / 2 ? 1 : 2) : 0;
};
const grate: Rule = (x, y) => { const u = wrap(x, 8), v = wrap(y, 8); return u < 2 ? (v < 1 ? 1 : 0) : v < 2 ? (v < 1 ? 1 : 0) : 2; };
const studs: Rule = (x, y) => { const u = wrap(x + (Math.floor(y / 4) % 2 ? 4 : 0), 8), v = wrap(y, 4); return v >= 1 && v < 3 && u >= 2 && u < 6 ? (v < 2 ? 1 : 2) : 0; };
/** Overlapping shingles of 8 x 4 pixels: a gap between two, and a round end over the next course. */
const shingles: Rule = (x, y, tile) => {
  const { u, v } = courses(x, y, tile, 8, 4);
  const column = Math.floor(u / 2), row = Math.floor((v * 4) / (tile.h / parts(tile.h, 4)));
  if (row === 3) return column === 0 ? 0 : 2;
  return column === 2 ? 2 : row === 0 || (column === 3 && row === 1) ? 1 : 0;
};
/** Rounded stones side by side. */
const cobbles: Rule = (x, y, tile) => {
  const { u, v, id } = courses(x, y, tile, 8, 8);
  const column = Math.floor(u / 2), row = Math.floor(v);
  if (row === 7 || column === 3 || ((row === 0 || row === 6) && column === (id % 2 ? 0 : 2))) return 2;
  return row < 2 && column < 2 ? 1 : row > 4 && column === 2 ? 3 : 0;
};
/** Stones of a wall without order, on 16 x 16 pixels: left, top, width, height. */
const RUBBLE = [[0, 0, 10, 5], [10, 0, 6, 8], [0, 5, 6, 6], [6, 5, 4, 3], [6, 8, 10, 4], [-2, 11, 8, 5], [6, 12, 8, 4]] as const;
/** Larger blocks in shifted columns, for rock that grew. */
const ROCKS = [[0, 0, 8, 9], [8, 4, 8, 7], [0, 9, 8, 7], [8, 11, 8, 9]] as const;
const blocky = (list: ReadonlyArray<readonly [number, number, number, number]>, bent: number): Rule => (x0, y0, tile) => {
  const { w, h } = tile;
  const sx = (x0 * 16 * parts(w, 16)) / w, sy = (y0 * 16 * parts(h, 16)) / h;
  const x = wrap(sx + bent * 2 * Math.sin((TURN * sy) / 16 + 1), 16), y = wrap(sy + bent * 1.5 * Math.sin((TURN * sx) / 16), 16);
  for (const [left, top, wide, high] of list) {
    const u = wrap(x - left, 16), v = wrap(y - top, 16);
    if (v >= high || u >= wide) continue;
    // The corners are off, so that no straight line goes through.
    if (v >= high - 1 || u >= wide - 2 || (v < 1 && u < 2)) return 2;
    return v < 1 + bent || (u < 2 && v < high - 2 - bent) ? 1 : specks(x0, y0, tile, left + top + 9, 0.06) ? 2 : 0;
  }
  return 2;
};
const rubble = blocky(RUBBLE, 0), cavern = blocky(ROCKS, 1);
const pebbles = (ground: Rule): Rule => (x, y, tile) => {
  const { dx, dy, id } = stones(x, y, tile, 8, 5.4, 15, 0.6);
  const column = Math.floor(dx / 2 + 0.5), row = Math.round(dy);
  if (id % 4 !== 3 && column >= 0 && column <= 1 && row >= -1 && row <= 1) return row > 0 ? 2 : row < 0 && column === 0 ? 1 : 3;
  return ground(x, y, tile);
};
const straw: Rule = (x, y, tile) => { const v = wrap(y, 8); return v >= 7 ? 2 : blades(0.35, 0.3, 4, 6)(x, y, tile); };
const squares = (size: number, two: boolean): Rule => (x, y) => {
  const u = wrap(x, size), v = wrap(y, size);
  if (two) return (Math.floor(x / size) + Math.floor(y / size)) % 2 ? 2 : 0;
  return u >= size - 2 || v >= size - 1 ? 2 : u < 2 || v < 1 ? 1 : 0;
};
const marble: Rule = (x, y, tile) => {
  const s = Math.sin(TURN * (x / tile.w + y / tile.h) + 5 * patches(x, y, tile, 8, 14));
  return Math.abs(s) < 0.13 ? 2 : s > 0.75 ? 1 : 0;
};
const carpet: Rule = (x, y) => { const d = Math.abs(wrap(x, 16) - 8) + Math.abs(wrap(y, 16) - 8); return d < 2 ? 1 : d >= 5 && d < 7 ? 1 : d >= 14 ? 2 : 0; };
const stars: Rule = (x, y, tile) => {
  const { dx, dy, id } = stones(x, y, tile, 8, 8, 44, 0.9);
  const near = Math.floor(dx / 2 + 0.5) === 0 && Math.round(dy) === 0;
  return near ? (id % 3 ? 2 : 1) : 0;
};
/** Puffs of two clouds: middle, height and radius on 16 x 16 pixels; their lower side is flat and shaded. */
const PUFFS = [[[3, 5, 2.4], [6.5, 3.5, 3.2], [10, 5, 2.4]], [[11, 13, 2], [14, 12, 2.6], [17, 13, 2]]] as const;
const clouds: Rule = (x, y, { w, h }) => {
  const sx = wrap((x * 16 * parts(w, 16)) / w, 16), sy = wrap((y * 16 * parts(h, 16)) / h, 16);
  for (const puffs of PUFFS) for (const shift of [0, 16]) {
    const floor = puffs[0][1] + 1.2;
    if (sy < floor && puffs.some(([px, py, r]) => Math.hypot((sx + shift - px) * 0.8, sy - py) < r)) return sy > floor - 1.2 ? 2 : 1;
  }
  return 0;
};
const facets: Rule = (x, y, tile) => { const { edge, dx, dy, id } = stones(x, y, tile, 8, 8, 8, 0.8); return edge < 0.8 ? 1 : dx + dy < -1 && id % 2 ? 1 : dx > dy ? 2 : 0; };
const falling: Rule = (x, y, { w, h, t }) => { const a = Math.floor(wrap(x, w) / 2), v = wrap(y - t * h, h); const n = dice(a, 0, 5) * h; const d = wrap(v - n, h); return d < h * 0.3 ? 1 : d > h * 0.6 && dice(a, 1, 5) < 0.6 ? 2 : 0; };
const belt: Rule = (x, y, { h, t, w }) => { const v = wrap(y, h); if (v < 1 || v >= h - 1) return 1; return wrap(x - t * w + Math.abs(v - h / 2), 8) < 4 ? 0 : 2; };
const panel: Rule = (x, y, { w, h }) => {
  const u = wrap(x, Math.min(16, w)), v = wrap(y, Math.min(16, h));
  if (u < 2 || v < 1) return 1;
  if (u >= 14 || v >= 15) return 2;
  if (v >= 4 && v < 6 && u >= 4 && u < 12) return wrap(u, 4) < 2 ? 3 : 2;
  return v >= 9 && v < 13 && u >= 4 && u < 12 ? (v % 2 < 1 ? 2 : 0) : 0;
};

const M = (names: string, ...versions: ReadonlyArray<readonly [word: string, colors: string, rule: Rule, moves?: boolean]>): Material => ({ names: names.split(", "), versions: versions.map(([word, colors, rule, moves]) => ({ word, colors, rule, ...(moves ? { moves } : {}) })) });

/** Names, then versions: their word, the colours of the numbers that the rule gives, the rule. */
export const MATERIALS: readonly Material[] = [
  M("sand, desert, beach", ["", "718", grain(0.07, 0.12, 2)], ["rippled", "718", ripples], ["dark", "879", grain(0.08, 0.12, 2)], ["wet", "989", grain(0.15, 0, 2)]),
  M("water, sea, ocean, river, pond, lake, pool, stream, puddle", ["", "6e3", waves(8, -0.2), true], ["deep", "6e0", waves(8, 0.45), true], ["shallow", "e31", waves(8, -0.2), true], ["foamy", "613", waves(5.4, -0.3), true], ["still", "6ee", waves(8, 0.2)]),
  M("acid, poison, slime, toxic water", ["", "5d7", waves(8, -0.2), true], ["bubbling", "57d", glow, true]),
  M("lava, magma", ["", "278", glow, true], ["crusted", "978", veins, true]),
  M("waterfall", ["", "6e3", falling, true]),
  M("grass, meadow, lawn", ["", "5db", blades(0.3, 0.16, 2)], ["tall", "5d0", blades(0.5, 0.3, 4)], ["dry", "879", blades(0.35, 0.2, 2)], ["flowery", "5d71", flowers], ["dark", "b50", blades(0.4, 0.2, 2)]),
  M("earth, dirt, soil, ground", ["", "980", grain(0.13, 0.1, 5)], ["cracked", "890", cracks], ["muddy", "9b8", ripples], ["stony", "9f0c", pebbles(grain(0, 0.08, 5))]),
  M("path, gravel, gravel path, trail, footpath, pebbles", ["", "87bf", pebbles(grain(0, 0.06, 5))], ["grey", "b10f", pebbles(grain(0, 0.06, 5))], ["sandy", "719c", pebbles(grain(0, 0.06, 5))]),
  M("stone, stone wall, rock wall", ["", "cfb", rubble], ["mossy", "cfb5", over(rubble, 0.4, 6)], ["block", "cfb", blocks(16, 8)], ["cracked", "cfb", broken(blocks(16, 8))], ["brown", "980", rubble]),
  M("dungeon wall, castle wall", ["", "cfb", blocks(16, 8)], ["mossy", "cfb5", over(blocks(16, 8), 0.4, 6)], ["dark", "bc0", blocks(16, 8)]),
  M("brick, bricks, brick wall, wall", ["", "2a0", blocks(8, 4)], ["large", "2af", blocks(16, 8)], ["grey", "cf0", blocks(8, 4)], ["mossy", "2a05", over(blocks(8, 4), 0.4, 6)], ["broken", "2a0", broken(blocks(8, 4))]),
  M("cobble, cobblestone, cobblestones, pavement, street, road", ["", "cf0b", cobbles], ["brown", "9809", cobbles], ["blue", "e366", cobbles]),
  M("wood, planks, boards, wooden floor", ["", "980", boards(false)], ["upright", "980", boards(true)], ["light", "879", boards(false)], ["grey", "cfb", boards(false)]),
  M("ice", ["", "31e", glints], ["cracked", "31e", cracks]),
  M("snow", ["", "1fe", grain(0.08, 0.05, 9)], ["drifted", "1fe", ripples]),
  M("metal, steel, iron", ["", "cfb", plate], ["rusty", "8792", over(plate, 0.3, 4)], ["blue", "6e0", plate], ["studded", "cfb", studs]),
  M("grate, grid, grille, metal grid", ["", "cf0", grate], ["rusty", "870", grate]),
  M("leaves, foliage, hedge, bush, jungle", ["", "5d0", masonry(5.4, 5.4, 0.9, 7, 0.9)], ["autumn", "872", masonry(5.4, 5.4, 0.9, 7, 0.9)], ["dark", "b50", masonry(5.4, 5.4, 0.9, 7, 0.9)]),
  M("cave wall, cave, rock face, cliff", ["", "980", cavern], ["grey", "bc0", cavern], ["blue", "6e0", cavern]),
  M("roof, roof tiles, shingles", ["", "2a0", shingles], ["blue", "6e0", shingles], ["brown", "980", shingles], ["thatched", "879", straw]),
  M("scales", ["", "5d0", shingles], ["red", "2a0", shingles]),
  M("floor, floor tiles, tiles, tiled floor", ["", "cfb", squares(8, false)], ["checkered", "1b0", squares(8, true)], ["blue", "6e0", squares(8, false)], ["large", "cfb", squares(16, false)]),
  M("marble", ["", "f1c", marble], ["dark", "bc0", marble], ["green", "5d0", marble]),
  M("carpet, rug", ["", "279", carpet], ["blue", "67e", carpet]),
  M("space, starry sky, stars, night sky", ["", "01c", stars], ["blue", "61e", stars]),
  M("sky, clouds", ["", "e1f", clouds], ["pale", "31f", clouds]),
  M("crystal, crystals, gems", ["", "41e", facets], ["green", "5d3", facets], ["blue", "613", facets]),
  M("hay, straw, wheat, thatch", ["", "789", blades(0.35, 0.3, 4, 6)]),
  M("conveyor, conveyor belt, assembly line", ["", "bf0", belt, true]),
  M("machine wall, tech panel, circuit panel, control panel", ["", "cfb2", panel], ["blue", "6e03", panel]),
];

export const MATERIAL_STEPS = 4;
const byName = new Map(MATERIALS.flatMap((material) => material.names.map((name) => [name, material] as const)));
export const materialNames = (): string[] => [...byName.keys()];
export const materialOf = (name: string): Material | undefined => byName.get(name);
export const moves = (material: Material, version: number): boolean => material.versions[version]!.moves === true;

/** One tile as colours of the C64, `pixelWidth` 2 for multicolor. */
export function paintMaterial(material: Material, version: number, width: number, height: number, pixelWidth: number, t = 0, color?: number): Int8Array {
  const { colors, rule } = material.versions[version]!;
  const out = new Int8Array(width * height);
  for (let p = 0; p < out.length; p += 1) {
    const x = p % width, y = (p - x) / width;
    const which = rule((Math.floor(x / pixelWidth) + 0.5) * pixelWidth, y + 0.5, { w: width, h: height, t });
    out[p] = which === 0 && color !== undefined ? color : parseInt(colors[which]!, 16);
  }
  return out;
}

/** The tile as a picture of rectangles, for sprites, screens and <use>. */
export function materialPicture(material: Material, version: number, t = 0): Picture {
  const width = 24, height = 24;
  const pixels = paintMaterial(material, version, width, height, 2, t);
  const shapes: Shape[] = [];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width;) {
    const color = pixels[y * width + x]!;
    let to = x;
    while (to < width && pixels[y * width + to] === color) to += 1;
    const [r, g, b] = VIC_PALETTE[color]!;
    shapes.push({ color: (r << 16) | (g << 8) | b, commands: [["M", x, y], ["L", to, y], ["L", to, y + 1], ["L", x, y + 1], ["Z"]] });
    x = to;
  }
  return { id: `m:${material.names[0]}`, width, height, mono: false, natural: 1, evenOdd: false, author: "", shapes };
}
