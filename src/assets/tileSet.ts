// The colours of a whole tile set in multicolor: the background, two shared colours, and one from 0 to 7 for each character.
// Surfaces (materials.ts) and pictures are first drawn with all 16 colours; then the background and the shared colours are
// those with which both lose least, and each character of a picture gets the own colour that it needs itself.
import { TRANSPARENT } from "./model.js";
import { colorError } from "./tileColors.js";

export interface Surface { readonly coloring: (colors: readonly number[]) => { readonly cost: number } }
export interface TileSetOptions {
  readonly width: number;
  readonly height: number;
  /** Backgrounds to choose from, and what each costs by itself. */
  readonly papers: ReadonlyArray<{ readonly color: number; readonly cost: number }>;
  readonly shared?: readonly [number, number];
  /** One own colour for the whole tile instead of one for each character. */
  readonly whole?: boolean;
}
export interface TileSetColors { readonly paper: number; readonly shared: readonly [number, number]; /** For each surface the four colours that it can have. */ readonly surfaces: number[][]; readonly pictures: Int8Array[] }

const CELL = 8;
/** A lost part of a picture against a changed surface. */
const PICTURES = 4;
/** What neighbours cost that get one colour, for each pixel along their border. */
const MELT = 0.3;

/** A part in the colour of the background looks like a hole. */
const THROUGH = 0.2;

/** A character of a picture, over all steps of its movement: the pixels of each colour, and how long each two touch. TRANSPARENT is the last colour. */
interface Character { readonly counts: ReadonlyArray<readonly [color: number, share: number]>; readonly borders: ReadonlyArray<readonly [a: number, b: number, length: number]> }
const GROUND = 16;

function charactersOf(cells: readonly Int8Array[], { width, height, whole }: TileSetOptions): Character[] {
  const wide = whole ? width : CELL, high = whole ? height : CELL, all = (width * height * cells.length) / 2;
  const out: Character[] = [];
  for (let top = 0; top < height; top += high) for (let left = 0; left < width; left += wide) {
    const counts = new Map<number, number>(), borders = new Map<number, number>();
    for (const cell of cells) {
      const at = (x: number, y: number): number => { const color = cell[y * width + x]!; return color === TRANSPARENT ? GROUND : color; };
      for (let y = top; y < top + high; y += 1) for (let x = left; x < left + wide; x += 2) {
        const here = at(x, y);
        if (here !== GROUND) counts.set(here, (counts.get(here) ?? 0) + 1 / all);
        for (const [i, j] of [[x + 2, y], [x, y + 1]] as const) {
          if (i >= width || j >= height) continue;
          const there = at(i, j);
          if (there !== here) { const key = Math.min(here, there) * 17 + Math.max(here, there); borders.set(key, (borders.get(key) ?? 0) + 1 / all); }
        }
      }
    }
    out.push({ counts: [...counts], borders: [...borders].map(([key, length]) => [Math.floor(key / 17), key % 17, length] as const) });
  }
  return out;
}

const ERRORS = Array.from({ length: 16 }, (_, wanted) => Array.from({ length: 16 }, (__, got) => colorError(wanted, got)));

/** The best colour for each wanted one among `colors`, the first of which is the background. */
function fit({ counts, borders }: Character, colors: readonly number[], map: Int8Array, usual?: Int8Array): number {
  map[GROUND] = colors[0]!;
  let cost = 0;
  const errorOf = (wanted: number, got: number): number => ERRORS[wanted]![got]! + (usual && wanted && usual[wanted]! >= 0 ? 0.4 * ERRORS[usual[wanted]!]![got]! : 0);
  for (const [wanted, share] of counts) {
    let low = Infinity, pick = 0;
    for (const got of colors) {
      let one = (errorOf(wanted, got) + (got === colors[0] && wanted !== got ? THROUGH : 0)) * share;
      for (const [a, b, length] of borders) {
        const other = a === wanted ? b : b === wanted ? a : -1;
        // Parts that are already placed, and the ground: a border that goes is a lost outline.
        if (other >= 0 && map[other] === got) one += MELT * length * (other === GROUND ? (wanted === colors[0] ? 0 : 1) : Math.min(1, 4 * ERRORS[wanted]![other]!));
      }
      if (one < low) { low = one; pick = got; }
    }
    map[wanted] = pick;
    cost += low;
  }
  return cost;
}

function bestOwn(character: Character, colors: readonly number[], map: Int8Array, usual?: Int8Array): { cost: number; own: number } {
  let cost = Infinity, own = 0;
  for (let color = 0; color < 8; color += 1) {
    map.fill(-1);
    const one = fit(character, [...colors, color], map, usual);
    if (one < cost) { cost = one; own = color; }
  }
  return { cost, own };
}

/** `groups` are the pictures, each with the steps of its movement, in all colours of the C64. */
export function chooseTileSet(surfaces: readonly Surface[], groups: ReadonlyArray<readonly Int8Array[]>, options: TileSetOptions): TileSetColors {
  const { width, height } = options;
  const pictures = groups.map((cells) => charactersOf(cells, options).map((character) => ({ ...character, counts: [...character.counts].sort((a, b) => b[1] - a[1]) })));
  const map = new Int8Array(17);
  let least = Infinity, paper = options.papers[0]!.color, shared: readonly [number, number] = [0, 1];
  for (const { color, cost } of options.papers) {
    for (let a = 0; a < 16; a += 1) for (let b = a + 1; b < 16; b += 1) {
      if (options.shared ? a !== Math.min(...options.shared) || b !== Math.max(...options.shared) : a === color || b === color) continue;
      let sum = cost;
      for (const characters of pictures) {
        for (const character of characters) sum += character.counts.length ? PICTURES * bestOwn(character, [color, a, b], map).cost : 0;
        if (sum >= least) break;
      }
      for (const { coloring } of surfaces) {
        if (sum >= least) break;
        let low = Infinity;
        for (let own = 0; own < 8; own += 1) low = Math.min(low, coloring([color, a, b, own]).cost);
        sum += low;
      }
      if (sum < least) { least = sum; paper = color; shared = [a, b]; }
    }
  }
  const common = [paper, ...shared];
  return {
    paper, shared,
    surfaces: surfaces.map(({ coloring }) => Array.from({ length: 8 }, (_, own) => [...common, own]).reduce((best, one) => (coloring(one).cost < coloring(best).cost ? one : best))),
    pictures: groups.flatMap((cells, group) => {
      const characters = pictures[group]!;
      // What a colour becomes in most of the picture, so that a part keeps its colour across the characters.
      const votes = Array.from({ length: 16 }, () => new Float64Array(16));
      for (const character of characters) {
        const { own } = bestOwn(character, common, map);
        map.fill(-1);
        fit(character, [...common, own], map);
        for (const [wanted, share] of character.counts) votes[wanted]![map[wanted]!]! += share;
      }
      const usual = Int8Array.from(votes, (vote) => { const most = Math.max(...vote); return most > 0 ? vote.indexOf(most) : -1; });
      const maps = characters.map((character) => {
        const { own } = bestOwn(character, common, map, usual), to = new Int8Array(17).fill(-1);
        fit(character, [...common, own], to, usual);
        return to;
      });
      const across = options.whole ? 1 : width / CELL;
      return cells.map((cell) => cell.map((color, p) => {
        if (color === TRANSPARENT) return color;
        const x = p % width, y = Math.floor(p / width);
        return maps[options.whole ? 0 : Math.floor(y / CELL) * across + Math.floor(x / CELL)]![color]!;
      }));
    }),
  };
}
