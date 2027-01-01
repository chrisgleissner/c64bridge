// Terrain and building materials by name, drawn by rule or by hand (tilePack.ts): svg:"sand, lava, mossy brick". Each tile continues at all four
// sides, because every rule works on a surface that is closed in both directions. No foreign picture is used.
import type { Picture, Shape } from "./pictures.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { TRANSPARENT } from "./model.js";
import { labOf } from "./pictureReduce.js";
import { TILE_COLUMNS, keysOf, tilePack, type PackedSurface } from "./tilePack.js";

/** A point of the tile in pixels, the size of the tile, and the time of a movement from 0 to 1. Gives the number of a colour. */
type Rule = (x: number, y: number, tile: Tile) => number;
interface Tile { readonly w: number; readonly h: number; readonly t: number }
export interface Version { readonly word: string; readonly colors: string; readonly rule: Rule; readonly moves?: boolean; /** What it is drawn as where the tile set has no fitting colours. */ readonly instead?: Version }
export interface Material { readonly names: readonly string[]; readonly versions: readonly Version[]; readonly ground?: boolean }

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

// Numbers of a rule: 0 the surface, 1 its light, 2 its shadow, 3 what else there is, HOLE where the background shows.
// A surface covers a large part of a map, so it is calm: one plain colour with a few marks in groups, no single noise.
export const HOLE = -1;

/** A pattern drawn by hand: 16 rows of 8 double pixels, "." the surface, "_" a hole. Other sizes repeat or stretch it. */
const pattern = (text: string): ((x: number, y: number, tile: Tile) => number) => {
  const rows = text.trim().split(/\s+/);
  const at = rows.map((row) => Array.from(row, (sign) => (sign === "_" ? HOLE : sign === "." ? 0 : Number(sign))));
  return (x, y, { w, h }) => {
    const column = Math.floor((wrap(x, w) * 8 * parts(w, 16)) / w + 1e-6), row = Math.floor((wrap(y, h) * 16 * parts(h, 16)) / h + 1e-6);
    return at[row % rows.length]![column % rows[0]!.length]!;
  };
};
/** The same, moving by its own size in one round: sideways, each half of the rows in its own direction, or down. */
const drifting = (text: string): Rule => { const still = pattern(text); return (x, y, tile) => still(x + (wrap((y * parts(tile.h, 16) * 2) / tile.h, 2) < 1 ? 1 : -1) * tile.t * tile.w, y, tile); };
const falling = (text: string, up = false): Rule => { const still = pattern(text); return (x, y, tile) => still(x, y + (up ? tile.t : -tile.t) * tile.h, tile); };

const dots = pattern(`
  ........ ..22.... ........ ......1. ........ ........ .1...... .....22. ........ ........ .22..... ........ ....1... ........ ......22 ........`);
const ripples = pattern(`
  ........ ..222... .2...2.. 2.....22 ........ ........ ........ ........ ........ 22....2. ..2..2.2 ...22... ........ ........ ........ ........`);
const surf = drifting(`
  ........ .11...1. 1..112.. ........ ........ ........ ........ ........ ........ ...11..1 .11..12. ........ ........ ........ ........ ........`);
const swell = drifting(`
  ........ ........ ..111... ........ ........ ........ ........ ........ ........ ........ 11.....1 ........ ........ ........ ........ ........`);
const surge = drifting(`
  ........ .11...1. 1221112. ..2...22 ........ .....11. ...11..1 ........ .1....11 1.1111.. 2....... ........ ..11.... 11..1... ........ ........`);
const calm = pattern(`
  ........ ........ ........ .1111... ........ ........ ........ ........ ........ ........ ........ .....111 ........ ........ ........ ........`);
const bubbles = falling(`
  ........ ..11.... .1..1... .1.21... .1..1... ..11.... ........ ......1. ........ 1......1 .1....1. .1....12 1......1 ........ ...1.... ........`, true);
const sour = drifting(`
  ........ .11...1. 1..111.. ........ ....2... ........ ........ ........ ........ ...11..1 .11..11. ........ .2...... ........ ........ ........`);
const melt = drifting(`
  ..222... .22222.. 2211122. 2111122. .222222. ..222..2 .....222 2...2222 2222.211 222..221 22....22 ........ ...22... ........ ........ ........`);
const veins: Rule = (x, y, tile) => {
  const { edge } = stones(x, y, tile, 8, 8, 5);
  const heat = 0.5 + 0.5 * Math.sin(TURN * (tile.t + patches(x, y, tile, 8, 9)));
  return edge < 1.3 ? (edge < heat - 0.35 ? 1 : 2) : 0;
};
const streams = falling(`
  .1....2. .1....2. .1..2... .1..2..1 ....2..1 ....2..1 ..2.2..1 ..2....1 ..2....1 ..2..1.1 .....1.. .....1.. 2....1.. 2....1.. 2....... 2.....2.`);

const tufts = pattern(`
  ........ .1.1.... ..1..... ........ ........ .......2 ....1.1. .....1.. ........ .2...... ........ ..1.1... ...1.... ........ ......2. ........`);
const tallGrass = pattern(`
  ..1...2. .11..12. .1...1.. .12..1.2 ..2....2 ......1. ...1..11 2..1..1. 21.12.1. .1..2... .1...... .1..1..1 1...12.1 12..1..1 .2..1... ..1...2.`);
const flowers = pattern(`
  ........ ..3..... .323.... ..3..... ........ .....1.1 ......1. ........ ........ .....3.. ....323. .....3.. ........ .1.1.... ..1..... ........`);
const thicket = pattern(`
  ........ 2.2..... 222...1. .2...... .....2.2 .1...222 ......2. ........ ..2.2... ..222..1 ...2.... 2......2 2......2 2..1...2 ........ ....1...`);
/** Round clumps of leaves, lit from the upper left, with the dark of the gaps below them. */
const clumps: Rule = (x, y, tile) => {
  const { edge, dx, dy } = stones(x, y, tile, 8, 5.4, 7, 0.75);
  return edge < 1.3 ? 2 : dx * 0.5 + dy < -0.6 ? 1 : 0;
};

const clods = pattern(`
  ........ .11..... ........ .....2.. ........ 2....... .......1 ......1. ........ ...2.... ........ ........ .1...... .....22. ........ ........`);
const cracks: Rule = (x, y, tile) => (stones(x, y, tile, 8, 8, 31, 0.9).edge < 1.1 ? 2 : 0);
const fieldStones = pattern(`
  ........ ..13.... .1333... .33332.. ..222... ........ ......1. .....133 2....333 ......22 ........ ........ .13..... 1332.... .22..... ........`);
const gravel = pattern(`
  ........ .11...2. .1.2.... ..22.11. .....1.2 2.....22 ...1.... ..11.... ..2.2... 1......1 12...11. 2....1.2 .....22. ..1..... .11.2... ..2.....`);

const rubble = pattern(`
  11111211 .....2.. .....2.. .....2.. 22222222 11211112 ..2....2 ..222222 ..2.1111 ..2..... ..2..... 22222222 11112111 ....2... ....2... 22222222`);
const blocks = (wide: number, high: number, lit = true): Rule => (x, y, tile) => {
  const { u, v } = courses(x, y, tile, wide, high);
  if (v >= high - 1 || u < 2) return 2;
  return lit && (v < 1 || u < 4) ? 1 : 0;
};
/** Bricks with one of another tone here and there. */
const bricks: Rule = (x, y, tile) => {
  const { u, v, id } = courses(x, y, tile, 8, 4);
  return v >= 3 || u < 2 ? 2 : id % 7 === 2 ? 1 : 0;
};
/** A crack that runs down through the stones. */
const split = pattern(`
  .....2.. ....22.. ....2... ...22... ...2.... ...22... ....2... ....22.. .....2.. .....22. ......2. .....22. .....2.. ........ ........ .....2..`);
const cracked = (rule: Rule): Rule => (x, y, tile) => (split(x, y, tile) === 2 ? 2 : rule(x, y, tile));
const broken = (rule: Rule): Rule => (x, y, tile) => (patches(x, y, tile, 6, 17) > 0.7 ? 2 : rule(x, y, tile));
/** Moss that hangs down from the joints. */
const moss = pattern(`
  .333.... 3333...3 .33..... .3...... ........ ........ ........ ........ ....3333 ...33333 ....3.33 ......3. ........ ........ ........ ........`);
const mossy = (rule: Rule): Rule => (x, y, tile) => (moss(x, y, tile) === 3 ? 3 : rule(x, y, tile));

const plank = pattern(`
  11111111 ........ ..222... ........ .....22. ........ ........ 22222222 11112111 ....2... ....2..2 .22.2... ....2... 2...2.2. ....2... 22222222`);
const uprightPlank = pattern(`
  1..21..2 1..21..2 1.221..2 1..21..2 1..222.2 1..21..2 1..21.22 1..21.22 1..21..2 12.21..2 12.21..2 12.21..2 1..21..2 22.21..2 1..21.22 1..21..2`);
/** Round logs on each other; every second one shows its cut end. */
const logs = pattern(`
  1.11..11 ........ ..222... ........ .....22. ........ ........ 22222222 22221.11 2112.... 1111.22. 1221.... 1221...2 1111.... 2112.... 22222222`);
const canes = pattern(`
  1..21..2 1..21..2 1..21..2 1..21..2 22221..2 11121..2 1..21..2 1..21..2 1..21..2 1..21..2 1..21..2 1..22222 1..21112 1..21..2 1..21..2 1..21..2`);
const stakes = pattern(`
  ________ _1.__1._ 1..21..2 1..21..2 1..21..2 1.221..2 22222222 1..21..2 1..21..2 1..21.22 1..21..2 1..21..2 1.221..2 1..21..2 1..21..2 1..21..2`);
const panes = pattern(`
  11111112 1......2 1...1..2 1..1...2 1.1..1.2 1...1..2 1..1...2 1......2 1......2 1......2 1....1.2 1...1..2 1..1...2 1......2 1......2 22222222`);
/** Flat stones in trodden earth. */
const slabs: Rule = (x, y, tile) => { const { edge, dy } = stones(x, y, tile, 10.7, 8, 23, 0.7); return edge < 1.5 ? 2 : dy < -1.6 ? 1 : 0; };

const fence = pattern(`
  ________ .___.___ 1.__1.__ 1.__1.__ 1.111.11 1...1... 1.221.22 1.__1.__ 1.__1.__ 1.__1.__ 1.111.11 1...1... 1.221.22 1.__1.__ 1.__1.__ 22__22__`);
const railing = pattern(`
  _1___1__ 1.2_1.2_ _.___.__ 11111111 2.222.22 _.___.__ _.___.__ _.___.__ _.___.__ _.___.__ _.___.__ _.___.__ 11111111 2.222.22 _.___.__ _.___.__`);

const glints = pattern(`
  ........ .....1.. ....1... ....11.. ......1. ........ ........ .1...... 1....... ........ ........ .....2.. ....2... ........ ........ ........`);
const drifts = pattern(`
  ........ ........ ...111.. ..1...11 11...... ........ ........ ........ ........ ........ 2.....22 .2222... ........ ........ ........ ........`);
const flakes = pattern(`
  ........ ........ ..11.... ........ ........ ......2. ........ ........ ........ 1....... ........ .....11. ........ ........ ..2..... ........`);
const plate: Rule = (x, y, { w, h }) => {
  const u = wrap(x, Math.min(w, 16)), v = wrap(y, Math.min(h, 16)), a = Math.min(w, 16), b = Math.min(h, 16);
  if (u >= a - 2 || v >= b - 1) return 2;
  if (u < 2 || v < 1) return 1;
  const near = (p: number, size: number, step: number): number => (p < size / 2 ? p - step : size - 1 - step - p);
  const rivetX = near(u, a, 2), rivetY = near(v, b, 2);
  return rivetX >= 1 && rivetX < 4 && rivetY >= 0 && rivetY < 2 ? (rivetY < 1 === v < b / 2 ? 1 : 2) : 0;
};
const rust = pattern(`
  ........ ........ ..33.... .3333... ..333... ...3.... ........ ......33 3....333 ......33 ........ ........ ...33... ...3.... ........ ........`);
const rusty = (rule: Rule): Rule => (x, y, tile) => (rust(x, y, tile) === 3 ? 3 : rule(x, y, tile));
const grate: Rule = (x, y) => { const u = wrap(x, 8), v = wrap(y, 8); return u < 2 ? (v < 1 ? 1 : 0) : v < 2 ? (v < 1 ? 1 : 0) : 2; };
const studs = pattern(`
  ........ .11..... .122.... ..2..... ........ ........ ........ ........ ........ .....11. .....122 ......2. ........ ........ ........ ........`);
/** Overlapping rounded tiles, each course half a tile further. */
const shingles = pattern(`
  2.1111.2 2......2 .2....2. 1.2222.1 11.22.11 ...22... ..2..2.. 22.11.22`);
/** Rounded stones side by side. */
const cobbles: Rule = (x, y, tile) => {
  const { u, v, id } = courses(x, y, tile, 8, 8);
  const column = Math.floor(u / 2), row = Math.floor(v);
  if (row === 7 || column === 3 || ((row === 0 || row === 6) && column === (id % 2 ? 0 : 2))) return 2;
  return row < 2 && column < 2 ? 1 : row > 4 && column === 2 ? 3 : 0;
};
/** Large rocks that grew, lit from above. */
const cavern = pattern(`
  ..222... 22.11222 2.1111.2 ..11...2 .......2 2......2 22....22 .222222. 1112211. 11.2111. ...211.. ...2.... 2..22... 2222.... .222.... ...22..2`);
const straw = pattern(`
  ...1.... ...1..1. .1....1. .1...... .1...... .....1.. 2....1.2 22222222 .1...... .1...1.. .....1.. ...1.1.. ...1.... .......1 ..2....1 22222222`);
const stalks = pattern(`
  .1...2.. .1...2.. .1...2.1 .....2.1 ..2....1 ..2.1..1 ..2.1... 2...1... 2...1.2. 2.1...2. 2.1...2. ..1...2. ..1..... .....1.. ...2.1.. ...2.1..`);
const squares = (size: number, two: boolean): Rule => (x, y) => {
  if (two) return (Math.floor(x / size) + Math.floor(y / size)) % 2 ? 2 : 0;
  const u = wrap(x, size), v = wrap(y, size);
  return u >= size - 2 || v >= size - 1 ? 2 : v < 1 && u < 2 || size > 8 && (u < 2 || v < 1) ? 1 : 0;
};
const marble = pattern(`
  ....1... ....11.. .....1.. .....1.. ......1. ..2...1. .2.....1 .2.....1 ........ 1....... 1...2... 11.22... .1...... .1...... ..11.... ...1....`);
const carpet: Rule = (x, y) => { const d = Math.abs(wrap(x, 16) - 8) + Math.abs(wrap(y, 16) - 8); return d < 2 ? 1 : d >= 5 && d < 7 ? 1 : d >= 14 ? 2 : 0; };
const stars = pattern(`
  ........ .2...... ........ .....1.. ........ ........ ........ ..1..... ........ .......2 ........ ........ ....2... ........ 1....... ........`);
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
/** Cut stones, the left side in the light and the right one in the shadow. */
const facets = pattern(`
  222.1222 22..1.22 2..11..2 2..1...2 22.1..22 222..222 22222222 .12222.. ..1222.. .1.22..1 1..22..1 ..2222.1 .222222. 22222222 22222222 22222222`);
const belt: Rule = (x, y, { h, t, w }) => { const v = wrap(y, h); if (v < 1 || v >= h - 1) return 1; return wrap(x - t * w + Math.abs(v - h / 2), 8) < 4 ? 0 : 2; };
const panel: Rule = (x, y, { w, h }) => {
  const u = wrap(x, Math.min(16, w)), v = wrap(y, Math.min(16, h));
  if (u < 2 || v < 1) return 1;
  if (u >= 14 || v >= 15) return 2;
  if (v >= 4 && v < 6 && u >= 4 && u < 12) return wrap(u, 4) < 2 ? 3 : 2;
  return v >= 9 && v < 13 && u >= 4 && u < 12 ? (v % 2 < 1 ? 2 : 0) : 0;
};

const M = (names: string, ...versions: ReadonlyArray<readonly [word: string, colors: string, rule: Rule, moves?: boolean]>): Material => ({ names: names.split(", "), versions: versions.map(([word, colors, rule, moves]) => ({ word, colors, rule, ...(moves ? { moves } : {}) })) });
/** The version at `index` with another look for a tile set without its colours. */
const or = (material: Material, index: number, colors: string, rule: Rule): Material => ({ ...material, versions: material.versions.map((version, i) => (i === index ? { ...version, instead: { word: version.word, colors, rule } } : version)) });
/** What things stand on: its colour can be the background of the pictures of a list. */
const G = (...material: Parameters<typeof M>): Material => ({ ...M(...material), ground: true });

/** Names, then versions: their word, the best colours for the numbers that the rule gives, the rule. */
const RULED: readonly Material[] = [
  G("sand, desert, beach", ["", "718", dots], ["rippled", "718", ripples], ["dark", "879", dots], ["wet", "989", dots]),
  M("water, sea, ocean, river, pond, lake, pool, stream, puddle", ["", "6e3", surf, true], ["deep", "6e0", swell, true], ["shallow", "e31", surf, true], ["foamy", "613", surge, true], ["still", "6ee", calm]),
  M("acid, poison, slime, toxic water", ["", "5d7", sour, true], ["bubbling", "5d7", bubbles, true]),
  // Molten rock between dark plates needs only one bright colour.
  or(M("lava, magma", ["", "278", melt, true], ["crusted", "978", veins, true]), 0, "b77", veins),
  M("waterfall", ["", "6e3", streams, true]),
  G("grass, meadow, lawn", ["", "5db", tufts], ["tall", "5db", tallGrass], ["dry", "879", tufts], ["flowery", "5d71", flowers], ["dark", "5db", thicket]),
  G("earth, dirt, soil, ground", ["", "980", clods], ["cracked", "890", cracks], ["muddy", "9b8", ripples], ["stony", "98bc", fieldStones]),
  G("path, trail, footpath", ["", "879", clods], ["stone", "cf9", slabs], ["grey", "cfb", clods], ["sandy", "718", clods]),
  G("gravel, gravel path, pebbles", ["", "cfb", gravel], ["brown", "879", gravel], ["sandy", "718", gravel]),
  M("stone, stone wall, rock wall", ["", "cfb", rubble], ["mossy", "cfb5", mossy(rubble)], ["block", "cfb", blocks(16, 8)], ["cracked", "cfb", cracked(blocks(16, 8, false))], ["brown", "980", rubble]),
  M("dungeon wall, castle wall", ["", "cfb", blocks(16, 8)], ["mossy", "cfb5", mossy(blocks(16, 8))], ["dark", "bc0", blocks(16, 8)]),
  M("brick, bricks, brick wall, wall", ["", "2af", bricks], ["large", "2af", blocks(16, 8)], ["grey", "cf0", bricks], ["mossy", "2af5", mossy(bricks)], ["broken", "2a0", broken(bricks)]),
  G("cobble, cobblestone, cobblestones, pavement, street, road", ["", "cfbc", cobbles], ["brown", "8798", cobbles], ["blue", "e36e", cobbles]),
  M("wood, planks, boards", ["", "8a9", plank], ["upright", "8a9", uprightPlank], ["light", "718", plank], ["grey", "cfb", plank]),
  M("log wall, log cabin wall, timber wall, wall of logs", ["", "879", logs], ["dark", "980", logs]),
  M("bamboo wall, bamboo, bamboo fence", ["", "718", canes], ["green", "5d0", canes]),
  M("palisade, stockade, palisade wall, wooden palisade", ["", "879", stakes], ["dark", "980", stakes]),
  M("sandstone, sandstone wall, sandstone block", ["", "718", blocks(16, 8)]),
  M("glass wall, glass block, glass pane", ["", "31e", panes]),
  M("fence, wooden fence, picket fence, garden fence", ["", "879", fence], ["white", "1fc", fence], ["iron", "cfb", railing]),
  G("ice", ["", "31e", glints], ["cracked", "3e1", cracks]),
  G("snow", ["", "1fe", flakes], ["drifted", "1fe", drifts]),
  M("metal, steel, iron", ["", "cfb", plate], ["rusty", "cfb8", rusty(plate)], ["blue", "6e0", plate], ["studded", "cfb", studs]),
  M("grate, grid, grille, metal grid", ["", "cf0", grate], ["rusty", "870", grate]),
  M("leaves, foliage, hedge, jungle", ["", "5d0", clumps], ["autumn", "872", clumps], ["dark", "b50", clumps]),
  M("cave wall, cave, rock face, cliff", ["", "980", cavern], ["grey", "cfb", cavern], ["blue", "6e0", cavern]),
  M("roof, roof tiles, shingles", ["", "2a0", shingles], ["blue", "6e0", shingles], ["brown", "980", shingles], ["thatched", "789", straw]),
  M("scales", ["", "5d0", shingles], ["red", "2a0", shingles]),
  G("floor, floor tiles, tiles, tiled floor", ["", "cfb", squares(8, false)], ["checkered", "1b0", squares(8, true)], ["blue", "6e0", squares(8, false)], ["large", "cfb", squares(16, false)]),
  G("marble", ["", "f1c", marble], ["dark", "bc0", marble], ["green", "5d0", marble]),
  G("carpet, rug", ["", "279", carpet], ["blue", "67e", carpet]),
  G("space, starry sky, stars, night sky", ["", "01c", stars], ["blue", "61e", stars]),
  G("sky, clouds", ["", "e1f", clouds], ["pale", "31f", clouds]),
  M("crystal, crystals, gems", ["", "410", facets], ["green", "5d0", facets], ["blue", "e16", facets]),
  M("hay, straw, wheat, thatch", ["", "718", stalks]),
  M("conveyor, conveyor belt, assembly line", ["", "bf0", belt, true]),
  M("machine wall, tech panel, circuit panel, control panel", ["", "cfb2", panel], ["blue", "6e03", panel]),
];

export const MATERIAL_STEPS = 4;
/** More names for a material, or for one of its versions: a wooden wall is no brick, and a frozen lake is no water. */
const ALSO: ReadonlyArray<readonly [material: string, version: string, names: string]> = [
  ["ice", "", "ice block, thin ice"], ["cave wall", "blue", "ice cave wall, ice cave"],
  ["snow", "", "deep snow, snowy path, snowy road, snowy ground"], ["snow", "drifted", "snowdrift, snow drift"],
  ["water", "", "water surface"], ["water", "deep", "seabed"], ["earth", "muddy", "mud, swamp ground, river bank, mud floor"],
  ["earth", "", "farmland, field, dirt ground"], ["earth", "muddy", "plowed field, ploughed field"], ["earth", "stony", "rocky ground, stony ground, rubble, debris"], ["earth", "cracked", "dry earth, dry ground"],
  ["grass", "dry", "dead grass"], ["grass", "flowery", "flower bed, flower meadow, flower field"], ["grass", "dark", "forest floor, moss, forest ground"], ["leaves", "autumn", "leaf litter, fallen leaves"],
  ["leaves", "", "vineyard, hedgerow"], ["leaves", "", "moss wall"], ["hay", "", "hay bale, wheat field, corn field, grain field, straw floor"], ["roof", "thatched", "straw roof, thatch roof"], ["roof", "", "tiled roof"], ["roof", "blue", "slate roof"],
  ["sand", "rippled", "dune, dunes, quicksand"], ["sand", "", "desert sand, desert ground"], ["sand", "wet", "shore, river shore"],
  ["path", "", "dirt path, earth path, mud path, muddy path, forest path, country path, dirt road, earth road, mud road, forest road, country road, dirt track"],
  ["path", "sandy", "sand path, desert path, beach path, sandy road, sand road, desert road"], ["path", "stone", "paved path, stone road, flagstone path, stepping stones"],
  ["cobble", "", "cobbled path, cobbled street, cobbled road"], ["floor", "large", "stone floor, flagstones, flagstone floor, castle floor, dungeon floor, sidewalk, concrete, concrete floor"],
  ["floor", "checkered", "checkerboard, chessboard, chess board, kitchen floor"], ["brick", "", "brick floor"], ["brick", "broken", "cracked brick, cracked brick wall"],
  ["stone", "block", "stone brick, stone bricks, stone brick wall, stone block, concrete wall"], ["stone", "brown", "mud wall, clay wall"], ["sandstone", "", "adobe wall, limestone"],
  ["wood", "", "wooden wall, wooden path, wooden road, wooden ground, wooden plank, wooden board, plank wall, board wall, wood plank"], ["wood", "upright", "wooden floor, plank floor, boardwalk, floorboards, parquet"],
  ["metal", "", "metal plate, metal panel, hull plating, spaceship wall, spaceship floor, space station wall, space station floor"], ["fence", "iron", "iron bars, prison bars, railing, metal fence"], ["grate", "", "vent, air vent, chain link fence"],
  ["machine wall", "", "circuit board, computer wall"], ["glass wall", "", "glass"],
];
/** The rule of a tile that is drawn by hand. */
function drawnRule([, , , still, move]: PackedSurface): Rule {
  const rows = (text: string): string => text.match(new RegExp(`.{${TILE_COLUMNS}}`, "g"))!.join(" ");
  if (move === "drift") return drifting(rows(still));
  if (move === "fall" || move === "rise") return falling(rows(still), move === "rise");
  if (move === 0) return pattern(rows(still));
  const keys = keysOf(still, move).map((key) => pattern(rows(key)));
  return (x, y, tile) => keys[Math.floor(wrap(tile.t, 1) * keys.length + 1e-6)]!(x, y, tile);
}

/** The materials by rule, those that are drawn by hand with their drawing, and the materials that are only drawn. */
function withDrawn(ruled: readonly Material[]): { materials: Material[]; also: Array<(typeof ALSO)[number]> } {
  const materials = [...ruled], also = [...ALSO];
  for (const surface of tilePack().surfaces) {
    const [name, colors, ground, , move, more] = surface;
    const drawn = { colors, rule: drawnRule(surface), ...(move ? { moves: true } : {}) };
    const [known, knownWord] = ALSO.find(([, , names]) => names.split(", ").includes(name)) ?? [];
    const at = materials.findIndex(({ names, versions }) => (known !== undefined ? names.includes(known) : versions.some(({ word }) => names.some((one) => `${word} ${one}`.trim() === name))));
    if (at < 0) { materials.push({ names: [name, ...more], versions: [{ word: "", ...drawn }], ...(ground ? { ground: true } : {}) }); continue; }
    const material = materials[at]!;
    const index = material.versions.findIndex(({ word }) => (known !== undefined ? word === knownWord : material.names.some((one) => `${word} ${one}`.trim() === name)));
    materials[at] = { ...material, versions: material.versions.map(({ moves: _, ...version }, i) => (i === index ? { ...version, ...drawn } : material.versions[i]!)) };
    if (more.length) also.push([material.names[0]!, material.versions[index]!.word, more.join(", ")]);
  }
  return { materials, also };
}
const { materials: MATERIALS, also: NAMED } = withDrawn(RULED);
export { MATERIALS };
const byName = new Map(MATERIALS.flatMap((material) => material.names.map((name) => [name, material] as const)));
/** Names of two words that mean a material by its first one: a metal wall is metal and no brick. */
const compounds = new Map<string, Material>([
  ...MATERIALS.flatMap((material) => material.names.flatMap((name) => [`${name} wall`, ...(material.names.includes("stone") || material.names.includes("brick") ? [] : [`${name} floor`, `${name} ground`]), ...(material.ground || material.names.includes("wood") ? [`${name} path`, `${name} road`] : [])].map((compound) => [compound, material] as const))),
  ...byName.get("water")!.names.flatMap((name) => ["frozen", "icy", "iced"].map((word) => [`${word} ${name}`, byName.get("ice")!] as const)),
  ...NAMED.flatMap(([name, word, names]) => {
    const material = byName.get(name)!, version = material.versions.find((one) => one.word === word)!;
    const usual = { ...material, versions: [version, ...material.versions.filter((one) => one !== version)] };
    return names.split(", ").map((also) => [also, usual] as const);
  }),
]);
export const materialNames = (): string[] => [...byName.keys()];
export const materialOf = (name: string): Material | undefined => byName.get(name) ?? compounds.get(name);
export const moves = (material: Material, version: number): boolean => material.versions[version]!.moves === true;

/** The next lighter and the next darker colour of each, for a material in another colour: "blue brick". */
const LIGHTER = [11, 1, 10, 1, 10, 13, 14, 1, 10, 8, 1, 12, 15, 1, 3, 1], DARKER = [0, 15, 9, 14, 6, 11, 0, 8, 9, 0, 2, 0, 11, 5, 6, 12];
const LIGHTNESS = VIC_PALETTE.map(([r, g, b]) => labOf(r, g, b)[0]);
const isNeutral = (color: number): boolean => [0, 1, 11, 12, 15].includes(color);

/** The best colours for the numbers of a rule; with `color` the surface has that colour, and its light and shadow follow. */
export function colorsOf({ colors }: Pick<Version, "colors">, color?: number): number[] {
  const own = Array.from(colors, (sign) => parseInt(sign, 16));
  if (color === undefined) return own;
  return own.map((one, i) => {
    if (i === 0) return color;
    if (i === 3) return one;
    const shade = LIGHTNESS[one]! > LIGHTNESS[own[0]!]! ? LIGHTER[color]! : DARKER[color]!;
    return isNeutral(one) && !isNeutral(own[0]!) && one !== color ? one : shade;
  });
}

/** One tile as the numbers of its rule, `pixelWidth` 2 for multicolor. */
export function materialParts({ rule }: Version, width: number, height: number, pixelWidth: number, t = 0): Int8Array {
  return Int8Array.from({ length: width * height }, (_, p) => {
    const x = p % width, y = (p - x) / width;
    return rule((Math.floor(x / pixelWidth) + 0.5) * pixelWidth, y + 0.5, { w: width, h: height, t });
  });
}

/** One tile as colours of the C64. */
export function paintMaterial(material: Material, version: number, width: number, height: number, pixelWidth: number, t = 0, colors: readonly number[] = colorsOf(material.versions[version]!)): Int8Array {
  return materialParts(material.versions[version]!, width, height, pixelWidth, t).map((part) => (part === HOLE ? TRANSPARENT : colors[part]!));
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
    if (color === TRANSPARENT) { x = to; continue; }
    const [r, g, b] = VIC_PALETTE[color]!;
    shapes.push({ color: (r << 16) | (g << 8) | b, commands: [["M", x, y], ["L", to, y], ["L", to, y + 1], ["L", x, y + 1], ["Z"]] });
    x = to;
  }
  return { id: `m:${material.names[0]}`, width, height, mono: false, natural: 1, evenOdd: false, author: "", shapes };
}
