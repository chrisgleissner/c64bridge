// Colour choice and packing for the FLI modes: the VIC-II reads screen RAM again on every raster line, so each cell has
// its own screen colours on each line. "afli" is the hires form, "fli" the multicolour form, which also sets $D021 per
// line. src/assets/fliViewer.ts shows the result; docs: data/graphics/vic-spec.md.
import { convertStrip, STRIP_REGISTERS, STRIP_UNCOVERED, STRIP_WIDTH, type FliStrip } from "./vicFliStrip.js";
import { refine, type RefineUnit } from "./vicRefine.js";
import {
  bestPair, CellCosts, PAIR, PAIRS, perceptualError, renderPixels, segments, spaces, TWO_COLORS,
  type DitherMode, type Rgb, type TargetPicture,
} from "./vicConvert.js";

export type FliMode = "fli" | "afli";

export interface FliData {
  /** Eight screen RAMs of 1000 bytes; picture line y uses the one with number y % 8. */
  readonly screens: Uint8Array;
  /**
   * One colour per picture line for the three left character columns, where the VIC-II cannot read screen RAM in time:
   * the colour of the covering sprite (afli) or $D021 (fli, where it is the background of the whole line).
   */
  readonly lineColors: Uint8Array;
  /** Whether a sprite covers the left columns (afli). */
  readonly sprite: boolean;
  /** Two sprites with pixels of their own cover the left columns instead; lineColors is then unused (afli). */
  readonly strip?: FliStrip;
}

export interface FliPicture extends FliData {
  readonly bitmapData: Uint8Array;
  readonly colorRam: Uint8Array;
}

/** Character columns at the left edge whose colours the VIC-II does not get from screen RAM. */
export const FLI_BUG_COLUMNS = 3;
/** The last raster line that can start a c-access is $F7: the lines from 196 on show the colours of line 196. */
const LAST_FETCH_LINE = 196;
/** Lines on which the viewer rewrites the sprite position and therefore keeps the colour of the line above. */
export const keepsSpriteColor = (line: number): boolean => line >= 10 && line < 199 && (line - 10) % 21 === 0;

/** The picture lines that share one pair of screen colours. */
const UNITS: ReadonlyArray<readonly number[]> = Array.from({ length: LAST_FETCH_LINE + 1 }, (_, y) => (y < LAST_FETCH_LINE ? [y] : [196, 197, 198, 199]));

/** Sweeps of the search that follows error diffusion in multicolour FLI, and choices of a unit that it tries after the first. */
const REFINE_PASSES = 4;
const REFINE_KEPT = 12;
/** Sweeps for hires FLI, before and after the sprites of the left columns are chosen. */
const AFLI_PASSES = 3;
const AFLI_LAST_PASSES = 2;
/** Colour pairs of a unit that the search tries in multicolour FLI: those with the smallest mix error. */
const REFINE_PAIRS = 24;
/** Pairs of a unit that the search still tries after its first sweep in hires FLI. */
const AFLI_KEPT = 6;
const ALL_COLORS = Array.from({ length: 16 }, (_, color) => color);
/** The numbers of the REFINE_PAIRS smallest costs. */
const closest = (costs: ArrayLike<number>, numbers = Array.from({ length: PAIRS.length }, (_, i) => i)): number[] => numbers
  .sort((a, b) => costs[a]! - costs[b]!).slice(0, REFINE_PAIRS);
const EVERY_COLOR = Array.from({ length: 16 }, (_, color) => [color]);

/** The nearest palette colour to the mean of the pixels. */
function meanColor(picture: TargetPicture, lab: Float64Array, y: number, width: number): number {
  const mean = [0, 0, 0];
  for (let x = 0; x < width; x += 1) for (let c = 0; c < 3; c += 1) mean[c]! += picture.lab[(y * picture.width + x) * 3 + c]! / width;
  let best = 0;
  let least = Infinity;
  for (let color = 0; color < 16; color += 1) {
    const distance = (mean[0]! - lab[color * 3]!) ** 2 + (mean[1]! - lab[color * 3 + 1]!) ** 2 + (mean[2]! - lab[color * 3 + 2]!) ** 2;
    if (distance < least) { least = distance; best = color; }
  }
  return best;
}

const linePixels = (width: number, y: number, column: number, cellWidth: number): number[] =>
  Array.from({ length: cellWidth }, (_, x) => y * width + column * cellWidth + x);

function withStrip(pixels: Uint8Array, strip: FliStrip): Uint8Array {
  const out = Uint8Array.from(pixels);
  for (let y = 0; y < 200; y += 1) out.set(strip.pixels.subarray(y * STRIP_WIDTH, (y + 1) * STRIP_WIDTH), y * 320);
  return out;
}

/** Whether the left columns are exact with one colour per line. */
const oneColorIsExact = (picture: TargetPicture, lineColors: Uint8Array): boolean =>
  picture.exact.every((color, p) => p % 320 >= STRIP_WIDTH || color === lineColors[Math.floor(p / 320)]);

/** Two pixels of the strip share a colour of the multicolour sprite; each of them may show the hires sprite instead. */
function stripUnits(colors: Uint8Array): RefineUnit[] {
  return Array.from({ length: 200 * (STRIP_WIDTH / 2) }, (_, n) => {
    const y = Math.floor(n / (STRIP_WIDTH / 2)), p = y * 320 + (n % (STRIP_WIDTH / 2)) * 2;
    const sets = [STRIP_UNCOVERED, ...colors.subarray(y * STRIP_REGISTERS + 1, (y + 1) * STRIP_REGISTERS)].map((behind) => [behind, colors[y * STRIP_REGISTERS]!]);
    return { pixels: [p, p + 1], choices: sets.length, setOf: (choice: number) => sets[choice]!, take: () => {} };
  });
}

/** Two sprites for the left columns, unless one colour per line is already exact or the whole picture gets no closer. */
function betterStrip(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode, pixels: Uint8Array): FliStrip | undefined {
  if (pixels.every((color, p) => p % 320 >= STRIP_WIDTH || picture.exact[p] === color)) return undefined;
  const strip = convertStrip(picture, palette, dither, pixels);
  return perceptualError(picture, withStrip(pixels, strip), palette) < perceptualError(picture, pixels, palette) ? strip : undefined;
}

function convertAfli(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode): { pixels: Uint8Array; data: FliPicture } {
  const shown = spaces(palette);
  const lineColors = new Uint8Array(200);
  for (let y = 0; y < 200; y += 1) {
    lineColors[y] = keepsSpriteColor(y) ? lineColors[y - 1]! : meanColor(picture, shown.lab, y, STRIP_WIDTH);
  }
  const sets: Array<readonly number[]> = Array.from({ length: 200 * 40 }, () => [0, 0]);
  let pixels: Uint8Array;
  let strip: FliStrip | undefined;
  if (dither === "diffusion") {
    pixels = renderPixels(picture, palette, dither, () => ALL_COLORS);
    const units: RefineUnit[] = [];
    for (const lines of UNITS) {
      for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
        const start = pixels[lines[0]! * 320 + column * 8]!;
        for (const y of lines) sets[y * 40 + column] = [start, start];
        units.push({
          pixels: lines.flatMap((y) => linePixels(320, y, column, 8)),
          choices: TWO_COLORS.length,
          setOf: (choice) => TWO_COLORS[choice]!,
          take: (choice) => { for (const y of lines) sets[y * 40 + column] = TWO_COLORS[choice]!; },
        });
      }
    }
    refine(picture, palette, pixels, units, AFLI_PASSES, AFLI_KEPT);
    if (oneColorIsExact(picture, lineColors)) {
      for (let y = 0; y < 200; y += 1) pixels.fill(lineColors[y]!, y * 320, y * 320 + STRIP_WIDTH);
      refine(picture, palette, pixels, units, AFLI_LAST_PASSES, AFLI_KEPT);
    } else {
      strip = convertStrip(picture, palette, dither, pixels);
      pixels = withStrip(pixels, strip);
      refine(picture, palette, pixels, [...stripUnits(strip.colors), ...units], AFLI_LAST_PASSES, AFLI_KEPT);
      for (let y = 0; y < 200; y += 1) strip.pixels.set(pixels.subarray(y * 320, y * 320 + STRIP_WIDTH), y * STRIP_WIDTH);
    }
  } else {
    const segment = dither === "none" ? undefined : segments(shown.lab);
    for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
      for (const lines of UNITS) {
        const pair = bestPair(new CellCosts(picture, lines.flatMap((y) => linePixels(320, y, column, 8)), shown.lab, segment));
        for (const y of lines) sets[y * 40 + column] = pair;
      }
    }
    pixels = renderPixels(picture, palette, dither, (x, y) => (x < STRIP_WIDTH ? EVERY_COLOR[lineColors[y]!]! : sets[y * 40 + (x >> 3)]!));
    strip = betterStrip(picture, palette, dither, pixels);
    if (strip) pixels = withStrip(pixels, strip);
  }
  const bitmapData = new Uint8Array(8000);
  const screens = new Uint8Array(8000);
  for (let y = 0; y < 200; y += 1) {
    for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
      const cell = (y >> 3) * 40 + column;
      const [low, high] = sets[y * 40 + column] as [number, number];
      if (y <= LAST_FETCH_LINE) screens[(y & 7) * 1000 + cell] = (high << 4) | low;
      let byte = 0;
      for (let x = 0; x < 8; x += 1) byte = (byte << 1) | (high !== low && pixels[y * 320 + column * 8 + x] === high ? 1 : 0);
      bitmapData[cell * 8 + (y & 7)] = byte;
    }
  }
  const data = { screens, lineColors, sprite: true, bitmapData, colorRam: new Uint8Array(1000) };
  return { pixels, data: strip ? { ...data, strip } : data };
}

/** Rounds of choosing colour RAM per cell and then $D021 per line; the search after diffusion adjusts both again. */
const FLI_PASSES = 1;
/** Colours that are tried as colour RAM, background or screen colour: those nearest to the most pixels concerned. */
const FLI_CANDIDATES = 12;

function convertMulticolorFli(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode): { pixels: Uint8Array; data: FliPicture } {
  const shown = spaces(palette);
  const segment = dither === "none" ? undefined : segments(shown.lab);
  // Error of each pixel for each pair of colours, as a symmetric 16 x 16 table; the diagonal is the single colour.
  const table = new Float32Array(160 * 200 * 256);
  for (let y = 0; y < 200; y += 1) {
    const costs = new CellCosts(picture, Array.from({ length: 160 }, (_, x) => y * 160 + x), shown.lab, segment);
    for (let x = 0; x < 160; x += 1) {
      for (let a = 0; a < 16; a += 1) {
        for (let b = 0; b < 16; b += 1) {
          table[(y * 160 + x) * 256 + a * 16 + b] = costs.pair
            ? costs.pair[x * PAIRS.length + PAIR[a * 16 + b]!]!
            : Math.min(costs.single[x * 16 + a]!, costs.single[x * 16 + b]!);
        }
      }
    }
  }

  /** The colours that are nearest or second nearest to the most of these pixels. */
  const likely = (pixels: readonly number[], count: number): number[] => {
    const votes = new Float64Array(16);
    for (const p of pixels) {
      let first = 0, second = 1;
      if (table[p * 256 + 17]! < table[p * 256]!) { first = 1; second = 0; }
      for (let c = 2; c < 16; c += 1) {
        const value = table[p * 256 + c * 17]!;
        if (value < table[p * 256 + first * 17]!) { second = first; first = c; }
        else if (value < table[p * 256 + second * 17]!) second = c;
      }
      votes[first]! += 2;
      votes[second]! += 1;
    }
    return Array.from({ length: 16 }, (_, c) => c).sort((a, b) => votes[b]! - votes[a]! || a - b).slice(0, REFINE_PAIRS);
  };
  // The screen colours that are tried for each unit, and colour RAM and background per cell and line.
  const screenCandidates: number[][] = [];
  for (const lines of UNITS) {
    for (let column = 0; column < 40; column += 1) {
      screenCandidates[lines[0]! * 40 + column] = likely(lines.flatMap((y) => linePixels(160, y, column, 4)), FLI_CANDIDATES).sort((a, b) => a - b);
    }
  }
  const cellCandidates = Array.from({ length: 1000 }, (_, cell) => likely(
    Array.from({ length: 8 }, (_, i) => linePixels(160, Math.floor(cell / 40) * 8 + i, cell % 40, 4)).flat(), FLI_CANDIDATES,
  ));
  const lineCandidates = Array.from({ length: 200 }, (_, y) => likely(linePixels(160, y, 0, 160), FLI_CANDIDATES));

  const background = new Uint8Array(200);
  const colorRam = new Uint8Array(1000);
  const withShared = new Float64Array(16);
  const sums = new Float64Array(256);
  let chosen = 0;
  /**
   * The error of one column of a unit with colour RAM `c` and the two screen colours that fit best; stores those in
   * `chosen`. `limit` ends the search early.
   */
  const unitCost = (lines: readonly number[], column: number, c: number, limit: number): number => {
    const tried = screenCandidates[lines[0]! * 40 + column]!;
    sums.fill(0);
    for (const y of lines) {
      const g = background[y]!;
      for (let x = 0; x < 4; x += 1) {
        const at = (y * 160 + column * 4 + x) * 256;
        const base = table[at + g * 16 + c]!;
        for (const a of tried) withShared[a] = Math.min(base, table[at + g * 16 + a]!, table[at + c * 16 + a]!);
        for (let i = 0; i < tried.length; i += 1) {
          const a = tried[i]!;
          const first = withShared[a]!;
          for (let j = i; j < tried.length; j += 1) {
            const b = tried[j]!;
            let value = table[at + a * 16 + b]!;
            if (first < value) value = first;
            if (withShared[b]! < value) value = withShared[b]!;
            sums[a * 16 + b]! += value;
          }
        }
      }
    }
    let least = limit;
    for (let i = 0; i < tried.length; i += 1) {
      for (let j = i; j < tried.length; j += 1) {
        const a = tried[i]!, b = tried[j]!;
        if (sums[a * 16 + b]! < least) { least = sums[a * 16 + b]!; chosen = a * 16 + b; }
      }
    }
    return least;
  };

  for (let y = 0; y < 200; y += 1) background[y] = meanColor(picture, shown.lab, y, 160);
  for (let pass = 0; pass < FLI_PASSES; pass += 1) {
    for (let cell = 0; cell < 1000; cell += 1) {
      const column = cell % 40;
      if (column < FLI_BUG_COLUMNS) continue;
      const row = Math.floor(cell / 40);
      const units = UNITS.filter((lines) => lines[0]! >> 3 === row);
      let least = Infinity;
      for (const c of cellCandidates[cell]!) {
        let total = 0;
        for (let u = 0; u < units.length && total < least; u += 1) total += unitCost(units[u]!, column, c, Infinity);
        if (total < least) { least = total; colorRam[cell] = c; }
      }
    }
    for (let y = 0; y < 200; y += 1) {
      const lines = UNITS[Math.min(y, LAST_FETCH_LINE)]!;
      let best = background[y]!;
      let least = Infinity;
      for (const g of lineCandidates[y]!) {
        background[y] = g;
        let total = 0;
        for (let x = 0; x < FLI_BUG_COLUMNS * 4; x += 1) total += table[(y * 160 + x) * 256 + g * 17]!;
        for (let column = FLI_BUG_COLUMNS; column < 40 && total < least; column += 1) {
          total += unitCost(lines, column, colorRam[(y >> 3) * 40 + column]!, Infinity);
        }
        if (total < least) { least = total; best = g; }
      }
      background[y] = best;
    }
  }

  const sets: number[][] = Array.from({ length: 200 * 40 }, () => [0]);
  const screens = new Uint8Array(8000);
  for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
    for (const lines of UNITS) {
      const cell = (lines[0]! >> 3) * 40 + column;
      unitCost(lines, column, colorRam[cell]!, Infinity);
      const a = chosen >> 4, b = chosen & 15;
      screens[(lines[0]! & 7) * 1000 + cell] = chosen;
      for (const y of lines) sets[y * 40 + column] = [background[y]!, a, b, colorRam[cell]!];
    }
  }
  const pixels = renderPixels(picture, palette, dither, (x, y) => (x < FLI_BUG_COLUMNS * 4 ? EVERY_COLOR[background[y]!]! : sets[y * 40 + (x >> 2)]!));
  if (dither === "diffusion") {
    const set = [0, 0, 0, 0];
    const fill = (g: number, pair: number, c: number): number[] => {
      set[0] = g;
      set[1] = pair >> 4;
      set[2] = pair & 15;
      set[3] = c;
      return set;
    };
    const pairAt = (y: number, column: number): number => screens[(Math.min(y, LAST_FETCH_LINE) & 7) * 1000 + (y >> 3) * 40 + column]!;
    const resolve = (y: number, column: number): void => {
      sets[y * 40 + column] = [...fill(background[y]!, pairAt(y, column), colorRam[(y >> 3) * 40 + column]!)];
    };
    const units: RefineUnit[] = [];
    for (const lines of UNITS) {
      for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
        const cell = (lines[0]! >> 3) * 40 + column;
        unitCost(lines, column, colorRam[cell]!, Infinity);
        const tried = screenCandidates[lines[0]! * 40 + column]!;
        const numbers = closest(sums, tried.flatMap((a, i) => tried.slice(i).map((b) => a * 16 + b)));
        units.push({
          pixels: lines.flatMap((y) => linePixels(160, y, column, 4)),
          choices: REFINE_PAIRS,
          setOf: (choice, i) => fill(background[lines[i >> 2]!]!, numbers[choice]!, colorRam[cell]!),
          take: (choice) => {
            screens[(lines[0]! & 7) * 1000 + cell] = numbers[choice]!;
            for (const y of lines) resolve(y, column);
          },
        });
      }
    }
    for (let cell = 0; cell < 1000; cell += 1) {
      const column = cell % 40;
      if (column < FLI_BUG_COLUMNS) continue;
      const lines = Array.from({ length: 8 }, (_, i) => (cell - column) / 5 + i);
      units.push({
        pixels: lines.flatMap((y) => linePixels(160, y, column, 4)),
        choices: FLI_CANDIDATES,
        setOf: (choice, i) => {
          const y = lines[i >> 2]!;
          return fill(background[y]!, pairAt(y, column), cellCandidates[cell]![choice]!);
        },
        take: (choice) => {
          const c = cellCandidates[cell]![choice]!;
          colorRam[cell] = c;
          for (const y of lines) resolve(y, column);
        },
      });
    }
    for (let y = 0; y < 200; y += 1) {
      units.push({
        pixels: linePixels(160, y, 0, 160),
        choices: FLI_CANDIDATES,
        setOf: (choice, i) => {
          const column = i >> 2;
          const g = lineCandidates[y]![choice]!;
          return column < FLI_BUG_COLUMNS ? EVERY_COLOR[g]! : fill(g, pairAt(y, column), colorRam[(y >> 3) * 40 + column]!);
        },
        take: (choice) => {
          background[y] = lineCandidates[y]![choice]!;
          for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) resolve(y, column);
        },
      });
    }
    refine(picture, palette, pixels, units, REFINE_PASSES, REFINE_KEPT);
  }
  const bitmapData = new Uint8Array(8000);
  for (let y = 0; y < 200; y += 1) {
    for (let column = FLI_BUG_COLUMNS; column < 40; column += 1) {
      const cell = (y >> 3) * 40 + column;
      let byte = 0;
      // Index in the set is the bit pair: %00 $D021, %01 and %10 screen RAM, %11 colour RAM.
      for (let x = 0; x < 4; x += 1) byte = (byte << 2) | sets[y * 40 + column]!.indexOf(pixels[y * 160 + column * 4 + x]!);
      bitmapData[cell * 8 + (y & 7)] = byte;
    }
  }
  return { pixels, data: { screens, lineColors: background, sprite: false, bitmapData, colorRam } };
}

/** Converts a 320x200 (afli) or 160x200 (fli) target picture. `pixels` has the size of the target. */
export function convertFli(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode): { pixels: Uint8Array; data: FliPicture } {
  return picture.width === 160 ? convertMulticolorFli(picture, palette, dither) : convertAfli(picture, palette, dither);
}
