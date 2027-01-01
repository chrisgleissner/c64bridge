// Picture conversion for the VIC-II bitmap modes. Each 8x8 cell gets the colours with the smallest error in OKLab, over
// all combinations that the mode allows; a dithered picture is judged by what the colours of a cell can mix.
import { refine, type RefineUnit } from "./vicRefine.js";

export type Rgb = readonly [number, number, number];
export type DitherMode = "none" | "ordered" | "diffusion";

/** The colours that x64sc 3.10 shows with its default settings (internal VIC-II palette), as Palette Get returns them. */
export const VICE_DEFAULT_PALETTE: readonly Rgb[] = "000000 ffffff af3c58 7ef3d6 aa40f5 62d532 2c3dec ffff46 b7631e 775300 ee7b95 626262 949494 b7ff86 7385ff cdcdcd"
  .split(" ")
  .map((value) => { const rgb = parseInt(value, 16); return [rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff] as const; });

const LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/** Writes the OKLab values of a linear RGB colour to out[at..at+2]. */
export function toOklab(r: number, g: number, b: number, out: Float64Array, at: number): void {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[at] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[at + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

interface PaletteSpaces { readonly linear: Float64Array; readonly lab: Float64Array }

export function spaces(palette: readonly Rgb[]): PaletteSpaces {
  const linear = new Float64Array(48);
  const lab = new Float64Array(48);
  palette.forEach((rgb, i) => {
    for (let c = 0; c < 3; c += 1) linear[i * 3 + c] = LINEAR[rgb[c]!]!;
    toOklab(linear[i * 3]!, linear[i * 3 + 1]!, linear[i * 3 + 2]!, lab, i * 3);
  });
  return { linear, lab };
}

export interface TargetPicture {
  readonly width: number;
  readonly height: number;
  /** Linear RGB and OKLab of the colour that each pixel should show. */
  readonly linear: Float64Array;
  readonly lab: Float64Array;
  /** Palette index of a pixel that is exactly a palette colour or transparent, else -1. */
  readonly exact: Int8Array;
}

/**
 * The colours to reach on a screen with `palette`. A pixel whose RGB value is a colour of `reference` or of `palette`
 * means that colour index; a transparent pixel means `fill`.
 */
export function targetPicture(
  width: number, height: number, rgba: Uint8Array, palette: readonly Rgb[], reference: readonly Rgb[], fill: number,
): TargetPicture {
  const shown = spaces(palette);
  const indexOf = new Map<number, number>();
  for (const list of [palette, reference]) {
    list.forEach(([r, g, b], i) => indexOf.set((r << 16) | (g << 8) | b, i));
  }
  const linear = new Float64Array(width * height * 3);
  const lab = new Float64Array(width * height * 3);
  const exact = new Int8Array(width * height);
  for (let p = 0; p < width * height; p += 1) {
    const r = rgba[p * 4]!, g = rgba[p * 4 + 1]!, b = rgba[p * 4 + 2]!;
    const index = rgba[p * 4 + 3]! < 64 ? fill : indexOf.get((r << 16) | (g << 8) | b) ?? -1;
    exact[p] = index;
    for (let c = 0; c < 3; c += 1) {
      linear[p * 3 + c] = index >= 0 ? shown.linear[index * 3 + c]! : LINEAR[c === 0 ? r : c === 1 ? g : b]!;
    }
    if (index >= 0) lab.set(shown.lab.subarray(index * 3, index * 3 + 3), p * 3);
    else toOklab(linear[p * 3]!, linear[p * 3 + 1]!, linear[p * 3 + 2]!, lab, p * 3);
  }
  return { width, height, linear, lab, exact };
}

/** Weight of the grain that two mixed colours of very different brightness or hue leave visible. */
const MIX_PENALTY = 0.02;
/** Colour pairs a <= b; PAIR[a * 16 + b] is the number of the pair. */
export const PAIRS: ReadonlyArray<readonly [number, number]> = Array.from({ length: 16 }, (_, a) => Array.from({ length: 16 - a }, (__, i) => [a, a + i] as const)).flat();
export const PAIR = new Uint8Array(256);
PAIRS.forEach(([a, b], i) => { PAIR[a * 16 + b] = i; PAIR[b * 16 + a] = i; });

/** Squared OKLab distance from a pixel to what a pair of colours can show, and the share of the second colour. */
function mixError(lab: Float64Array, p: number, palette: Float64Array, a: number, b: number): { error: number; share: number } {
  const ax = palette[a * 3]!, ay = palette[a * 3 + 1]!, az = palette[a * 3 + 2]!;
  const vx = palette[b * 3]! - ax, vy = palette[b * 3 + 1]! - ay, vz = palette[b * 3 + 2]! - az;
  const qx = lab[p * 3]! - ax, qy = lab[p * 3 + 1]! - ay, qz = lab[p * 3 + 2]! - az;
  const length = vx * vx + vy * vy + vz * vz;
  const share = length > 0 ? Math.max(0, Math.min(1, (qx * vx + qy * vy + qz * vz) / length)) : 0;
  const dx = qx - share * vx, dy = qy - share * vy, dz = qz - share * vz;
  return { error: dx * dx + dy * dy + dz * dz + MIX_PENALTY * length * share * (1 - share), share };
}

/** The segments between the colours of PAIRS in OKLab: start, direction and what the projection needs. */
export function segments(palette: Float64Array): Float64Array {
  const out = new Float64Array(PAIRS.length * 8);
  PAIRS.forEach(([a, b], k) => {
    for (let c = 0; c < 3; c += 1) {
      out[k * 8 + c] = palette[a * 3 + c]!;
      out[k * 8 + 3 + c] = palette[b * 3 + c]! - palette[a * 3 + c]!;
    }
    const length = out[k * 8 + 3]! ** 2 + out[k * 8 + 4]! ** 2 + out[k * 8 + 5]! ** 2;
    out[k * 8 + 6] = length;
    out[k * 8 + 7] = length > 0 ? 1 / length : 0;
  });
  return out;
}

/** The pairs of two different colours. */
export const TWO_COLORS: ReadonlyArray<readonly [number, number]> = PAIRS.filter(([a, b]) => a !== b);

/** The pixels of an 8x8 cell of a 320 or 160 wide picture. */
const cellPixels = (cell: number, width: number): number[] => Array.from({ length: width / 5 }, (_, i) =>
  (Math.floor(cell / 40) * 8 + Math.floor(i / (width / 40))) * width + (cell % 40) * (width / 40) + (i % (width / 40)));

/** Slots of the pairs of the set that cost() is looking at. */
const slots = new Int32Array(8);

/** The costs of one cell: per pixel and colour, or per pixel and pair of colours when the picture is dithered. */
export class CellCosts {
  readonly single: Float64Array;
  readonly pair: Float64Array | undefined;

  constructor(picture: TargetPicture, pixels: readonly number[], palette: Float64Array, segment: Float64Array | undefined) {
    const n = pixels.length;
    const single = new Float64Array(n * 16);
    const pair = segment ? new Float64Array(n * PAIRS.length) : undefined;
    this.single = single;
    this.pair = pair;
    for (let i = 0; i < n; i += 1) {
      const p = pixels[i]!;
      const x = picture.lab[p * 3]!, y = picture.lab[p * 3 + 1]!, z = picture.lab[p * 3 + 2]!;
      for (let c = 0; c < 16; c += 1) {
        const dx = x - palette[c * 3]!, dy = y - palette[c * 3 + 1]!, dz = z - palette[c * 3 + 2]!;
        single[i * 16 + c] = dx * dx + dy * dy + dz * dz;
      }
      if (!pair) continue;
      // An exact pixel is never mixed.
      const exact = picture.exact[p]! >= 0;
      for (let k = 0; k < PAIRS.length; k += 1) {
        const ends = PAIRS[k]!;
        const first = single[i * 16 + ends[0]]!, second = single[i * 16 + ends[1]]!;
        let best = first < second ? first : second;
        if (!exact) {
          const at = k * 8;
          const vx = segment![at + 3]!, vy = segment![at + 4]!, vz = segment![at + 5]!;
          const qx = x - segment![at]!, qy = y - segment![at + 1]!, qz = z - segment![at + 2]!;
          const share = (qx * vx + qy * vy + qz * vz) * segment![at + 7]!;
          if (share > 0 && share < 1) {
            const dx = qx - share * vx, dy = qy - share * vy, dz = qz - share * vz;
            const mixed = dx * dx + dy * dy + dz * dz + MIX_PENALTY * segment![at + 6]! * share * (1 - share);
            if (mixed < best) best = mixed;
          }
        }
        pair[i * PAIRS.length + k] = best;
      }
    }
  }

  /** Error of the cell with these colours; stops early once it reaches `limit`. */
  cost(colors: readonly number[], limit: number): number {
    const table = this.pair ?? this.single;
    const stride = this.pair ? PAIRS.length : 16;
    let count = 0;
    if (this.pair) {
      for (let a = 0; a < colors.length; a += 1) {
        for (let b = a + 1; b < colors.length; b += 1) slots[count++] = PAIR[colors[a]! * 16 + colors[b]!]!;
      }
    } else {
      for (let a = 0; a < colors.length; a += 1) slots[count++] = colors[a]!;
    }
    let sum = 0;
    for (let row = 0; row < table.length && sum < limit; row += stride) {
      let least = table[row + slots[0]!]!;
      for (let k = 1; k < count; k += 1) {
        const value = table[row + slots[k]!]!;
        if (value < least) least = value;
      }
      sum += least;
    }
    return sum;
  }

  /** The `count` colours that are nearest or second nearest to the most pixels. */
  likely(count: number): number[] {
    const votes = new Float64Array(16);
    for (let i = 0; i < this.single.length; i += 16) {
      let first = 0, second = 1;
      if (this.single[i + 1]! < this.single[i]!) { first = 1; second = 0; }
      for (let c = 2; c < 16; c += 1) {
        if (this.single[i + c]! < this.single[i + first]!) { second = first; first = c; }
        else if (this.single[i + c]! < this.single[i + second]!) second = c;
      }
      votes[first] += 2;
      votes[second] += 1;
    }
    return Array.from({ length: 16 }, (_, c) => c).sort((a, b) => votes[b]! - votes[a]! || a - b).slice(0, count);
  }
}

/** The best colours of a hires cell. */
export function bestPair(costs: CellCosts): number[] {
  let best = [0, 0];
  let least = Infinity;
  for (const [a, b] of PAIRS) {
    const cost = costs.cost([a, b], least);
    if (cost < least) { least = cost; best = [a, b]; }
  }
  return best;
}

/** The best three colours of a multicolor cell out of `candidates`, next to the background colour. */
function bestTriple(costs: CellCosts, background: number, candidates: readonly number[]): { colors: number[]; cost: number } {
  const others = candidates.filter((c) => c !== background);
  let best = [background, ...others.slice(0, 3)];
  let least = costs.cost(best, Infinity);
  for (let i = 0; i < others.length; i += 1) {
    for (let j = i + 1; j < others.length; j += 1) {
      for (let k = j + 1; k < others.length; k += 1) {
        const set = [background, others[i]!, others[j]!, others[k]!];
        const cost = costs.cost(set, least);
        if (cost < least) { least = cost; best = set; }
      }
    }
  }
  return { colors: best, cost: least };
}

/** Candidates per cell while the background colour is searched; the chosen background is then searched with all colours. */
const BACKGROUND_SEARCH_CANDIDATES = 8;

function chooseBackground(cells: readonly CellCosts[], dithered: boolean): number {
  // A dithered picture has no rare colour that decides the choice, so every third cell is enough there.
  const sample = dithered ? cells.filter((_, i) => i % 3 === 0) : cells;
  const likely = sample.map((cell) => cell.likely(BACKGROUND_SEARCH_CANDIDATES));
  let best = 0;
  let least = Infinity;
  for (let background = 0; background < 16; background += 1) {
    let total = 0;
    for (let i = 0; i < sample.length && total < least; i += 1) total += bestTriple(sample[i]!, background, likely[i]!).cost;
    if (total < least) { least = total; best = background; }
  }
  return best;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Largest error per channel (linear light) that diffusion carries on, so colours out of reach do not smear. */
const MAX_ERROR = 0.5;

/** Colour pairs of a hires cell that the search tries: those with the smallest mix error. */
const HIRES_TRIED = 32;
/** Sweeps of the search that follows error diffusion, and the colour sets of a cell that it tries after the first sweep. */
const CELL_PASSES = 5;
const CELL_KEPT = 16;

export interface CellPicture {
  /** One palette index per pixel of the target picture. */
  readonly pixels: Uint8Array;
  readonly background: number;
}

/**
 * Converts a 320x200 (hires) or 160x200 (multicolor) target picture. `background` is the multicolor background colour;
 * without it the one with the smallest total error is taken.
 */
export function convertCells(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode, background?: number): CellPicture {
  const { width } = picture;
  const multicolor = width === 160;
  const cellWidth = width / 40;
  const shown = spaces(palette);
  const segment = dither === "none" ? undefined : segments(shown.lab);
  const cells = Array.from({ length: 1000 }, (_, cell) => new CellCosts(picture, cellPixels(cell, width), shown.lab, segment));
  const common = multicolor ? background ?? chooseBackground(cells, dither !== "none") : 0;
  const all = Array.from({ length: 16 }, (_, c) => c);
  const colors = cells.map((cell) => (multicolor ? bestTriple(cell, common, all).colors : bestPair(cell)));

  const pixels = renderPixels(picture, palette, dither, (x, y) => colors[(y >> 3) * 40 + Math.floor(x / cellWidth)]!);
  if (dither === "diffusion") {
    const likely = multicolor ? [] : cells.map((cell) => {
      const error = new Map(TWO_COLORS.map((pair) => [pair, cell.cost(pair, Infinity)]));
      return [...TWO_COLORS].sort((a, b) => error.get(a)! - error.get(b)!).slice(0, HIRES_TRIED);
    });
    refine(picture, palette, pixels, cells.map((_, cell): RefineUnit => {
      const own = colors[cell]!;
      const trial = [...own];
      return {
        pixels: cellPixels(cell, width),
        choices: multicolor ? 48 : likely[cell]!.length,
        // Multicolour: one of the three free colours becomes another one.
        setOf: multicolor ? (choice) => { for (let i = 1; i < 4; i += 1) trial[i] = i - 1 === choice >> 4 ? choice & 15 : own[i]!; return trial; } : (choice) => likely[cell]![choice]!,
        take: (choice) => { if (multicolor) own[1 + (choice >> 4)] = choice & 15; else colors[cell] = [...likely[cell]![choice]!]; },
      };
    }), CELL_PASSES, CELL_KEPT);
  }
  return { pixels, background: common };
}

/**
 * One palette index per pixel, out of the colours that `setAt` allows there. A set of one colour is fixed: the pixel
 * takes it and passes no error on.
 */
export function renderPixels(
  picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode, setAt: (x: number, y: number) => readonly number[],
): Uint8Array {
  const { width } = picture;
  const shown = spaces(palette);
  const out = new Uint8Array(width * picture.height);
  const work = dither === "diffusion" ? Float64Array.from(picture.linear) : picture.linear;
  const probe = new Float64Array(3);
  for (let y = 0; y < picture.height; y += 1) {
    const backwards = dither === "diffusion" && (y & 1) === 1;
    for (let step = 0; step < width; step += 1) {
      const x = backwards ? width - 1 - step : step;
      const p = y * width + x;
      const set = setAt(x, y);
      if (set.length === 1) { out[p] = set[0]!; continue; }
      const exact = picture.exact[p]!;
      if (exact >= 0 && set.includes(exact)) { out[p] = exact; continue; }
      if (dither === "ordered" && exact < 0) {
        let least = Infinity;
        let share = 0;
        let pair = [set[0]!, set[0]!];
        for (let i = 0; i < set.length; i += 1) {
          for (let j = i + 1; j < set.length; j += 1) {
            const mix = mixError(picture.lab, p, shown.lab, set[i]!, set[j]!);
            if (mix.error < least) { least = mix.error; share = mix.share; pair = [set[i]!, set[j]!]; }
          }
        }
        out[p] = share > (BAYER4[(y & 3) * 4 + (x & 3)]! + 0.5) / 16 ? pair[1]! : pair[0]!;
        continue;
      }
      if (dither === "diffusion") {
        toOklab(Math.max(0, Math.min(1, work[p * 3]!)), Math.max(0, Math.min(1, work[p * 3 + 1]!)), Math.max(0, Math.min(1, work[p * 3 + 2]!)), probe, 0);
      } else {
        probe.set(picture.lab.subarray(p * 3, p * 3 + 3));
      }
      let best = set[0]!;
      let least = Infinity;
      for (const c of set) {
        const distance = (probe[0]! - shown.lab[c * 3]!) ** 2 + (probe[1]! - shown.lab[c * 3 + 1]!) ** 2 + (probe[2]! - shown.lab[c * 3 + 2]!) ** 2;
        if (distance < least) { least = distance; best = c; }
      }
      out[p] = best;
      if (dither !== "diffusion" || exact >= 0) continue;
      const ahead = backwards ? -1 : 1;
      for (let c = 0; c < 3; c += 1) {
        const error = Math.max(-MAX_ERROR, Math.min(MAX_ERROR, work[p * 3 + c]! - shown.linear[best * 3 + c]!));
        if (x + ahead >= 0 && x + ahead < width) work[(p + ahead) * 3 + c]! += error * (7 / 16);
        if (y + 1 >= picture.height) continue;
        if (x - ahead >= 0 && x - ahead < width) work[(p + width - ahead) * 3 + c]! += error * (3 / 16);
        work[(p + width) * 3 + c]! += error * (5 / 16);
        if (x + ahead >= 0 && x + ahead < width) work[(p + width + ahead) * 3 + c]! += error * (1 / 16);
      }
    }
  }
  return out;
}

const BLUR = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];

/** OKLab values of a linear RGB picture after a 5 x 5 blur. */
function softened(source: Float64Array, width: number, height: number): Float64Array {
  const pass = (from: Float64Array, step: number, length: number, stride: number, lines: number): Float64Array => {
    const out = new Float64Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      for (let i = 0; i < length; i += 1) {
        const at = line * stride + i * step;
        const a = at - Math.min(i, 2) * step, b = at - Math.min(i, 1) * step;
        const d = at + Math.min(length - 1 - i, 1) * step, e = at + Math.min(length - 1 - i, 2) * step;
        for (let c = 0; c < 3; c += 1) {
          out[at * 3 + c] = BLUR[0]! * from[a * 3 + c]! + BLUR[1]! * from[b * 3 + c]! + BLUR[2]! * from[at * 3 + c]!
            + BLUR[3]! * from[d * 3 + c]! + BLUR[4]! * from[e * 3 + c]!;
        }
      }
    }
    return out;
  };
  const image = pass(pass(source, 1, width, width, height), width, height, 1, width);
  for (let p = 0; p < width * height; p += 1) toOklab(image[p * 3]!, image[p * 3 + 1]!, image[p * 3 + 2]!, image, p * 3);
  return image;
}

const softTargets = new WeakMap<TargetPicture, Float64Array>();

/**
 * Mean OKLab distance, times 100, between a target picture and palette indices of the same size, both after a small blur
 * in linear light: what is seen from a normal distance, where the two colours of a dither pattern mix.
 */
export function perceptualError(target: TargetPicture, pixels: Uint8Array, palette: readonly Rgb[]): number {
  const { width, height } = target;
  const shown = spaces(palette);
  const image = new Float64Array(width * height * 3);
  for (let p = 0; p < width * height; p += 1) {
    for (let c = 0; c < 3; c += 1) image[p * 3 + c] = shown.linear[pixels[p]! * 3 + c]!;
  }
  let left = softTargets.get(target);
  if (!left) softTargets.set(target, left = softened(target.linear, width, height));
  const right = softened(image, width, height);
  let sum = 0;
  for (let p = 0; p < width * height; p += 1) {
    const l = left[p * 3]! - right[p * 3]!, a = left[p * 3 + 1]! - right[p * 3 + 1]!, b = left[p * 3 + 2]! - right[p * 3 + 2]!;
    sum += Math.sqrt(l * l + a * a + b * b);
  }
  return (100 * sum) / (width * height);
}
