// The three left character columns of hires FLI, where the VIC-II cannot read screen RAM and shows light grey: two
// sprites with pixels of their own cover them. The hires sprite in front has one colour, the multicolour sprite behind it
// has three, and where both are transparent the light grey shows. src/assets/fliViewer.ts can change one of the four
// colours on most lines; this module chooses the colours and the pixels. Docs: data/graphics/vic-spec.md.
import { CellCosts, PAIR, PAIRS, segments, spaces, toOklab, type DitherMode, type Rgb, type TargetPicture } from "./vicConvert.js";

export const STRIP_WIDTH = 24;
/** Light grey: the VIC-II reads $FF instead of screen RAM. */
export const STRIP_UNCOVERED = 15;
/** Register 0 is the colour of the hires sprite ($D027); 1 to 3 are $D025, $D028 and $D026, the bit pairs 1 to 3. */
export const STRIP_REGISTERS = 4;
const SPRITE_ROWS = 21;

export interface FliStrip {
  /** 24 x 200 palette indices. */
  readonly pixels: Uint8Array;
  /** Four colours per line. From one line to the next at most one changes, and only where stripColorMayChange says so. */
  readonly colors: Uint8Array;
}

/** From this line on the VIC-II reads another bank, which makes room for the sprite data. */
export const STRIP_BANK_LINE = 104;
/** On one line of eight the viewer has no cycles for a store: it loads the value that the line STRIP_LOAD_LEAD later stores. */
export const isStripLoadLine = (line: number): boolean => line % 8 === 1;
export const STRIP_LOAD_LEAD = 4;

/**
 * Lines that write a sprite position instead of a colour: line -> sprite and the line on which the sprite starts again.
 * The write must come after the start of the running sprite and before its last line.
 */
export const STRIP_RESTARTS: ReadonlyMap<number, { readonly sprite: 0 | 1; readonly start: number }> = (() => {
  const restarts = new Map<number, { sprite: 0 | 1; start: number }>();
  for (let start = SPRITE_ROWS; start < 200; start += SPRITE_ROWS) {
    let line = start - 11;
    for (const sprite of [0, 1] as const) {
      while (isStripLoadLine(line) || line === STRIP_BANK_LINE || restarts.has(line)) line += 1;
      restarts.set(line, { sprite, start });
    }
  }
  return restarts;
})();

/** Whether the viewer can change one of the four colours on this line. */
export const stripColorMayChange = (line: number): boolean => line > 0 && !isStripLoadLine(line) && line !== STRIP_BANK_LINE && !STRIP_RESTARTS.has(line);

/** Partial solutions that the search for the first colours keeps on each line. */
const BEAM = 64;
/** Sweeps of the search that follows, and lines after which it gives up a colour that has not lowered the error. */
const PASSES = 1;
const PATIENCE = 12;

/** The costs of one line for any four colours, each combination computed once. */
function lineCosts(picture: TargetPicture, lab: Float64Array, segment: Float64Array | undefined): (colors: number) => number {
  let y = 0;
  let costs = new CellCosts(picture, [], lab, segment);
  const known = new Map<number, number>();
  const set: number[] = [];
  const compute = (state: number): number => {
    let sum = 0;
    if (costs.pair) {
      // Dithered: what the best two of the five colours can mix.
      let mask = 1 << STRIP_UNCOVERED;
      for (let r = 0; r < STRIP_REGISTERS; r += 1) mask |= 1 << ((state >> (4 * r)) & 15);
      set.length = 0;
      for (let a = 0; a < 16; a += 1) {
        if (!(mask & (1 << a))) continue;
        for (let b = a; b < 16; b += 1) if (mask & (1 << b) && (b > a || mask === 1 << a)) set.push(PAIR[a * 16 + b]!);
      }
      for (let at = 0; at < costs.pair.length; at += PAIRS.length) {
        let least = Infinity;
        for (let i = 0; i < set.length; i += 1) if (costs.pair[at + set[i]!]! < least) least = costs.pair[at + set[i]!]!;
        sum += least;
      }
      return sum;
    }
    for (let at = 0; at < costs.single.length; at += 32) {
      const front = state & 15;
      let least = Infinity;
      for (let r = 0; r < STRIP_REGISTERS; r += 1) {
        const color = r === 0 ? STRIP_UNCOVERED : (state >> (4 * r)) & 15;
        const value = Math.min(costs.single[at + color]!, costs.single[at + front]!) + Math.min(costs.single[at + 16 + color]!, costs.single[at + 16 + front]!);
        if (value < least) least = value;
      }
      sum += least;
    }
    return sum;
  };
  return (key) => {
    const line = Math.floor(key / 65536);
    if (line !== y || known.size === 0) {
      y = line;
      known.clear();
      costs = new CellCosts(picture, Array.from({ length: STRIP_WIDTH }, (_, x) => y * picture.width + x), lab, segment);
    }
    const state = key & 65535;
    let value = known.get(state);
    if (value === undefined) known.set(state, value = compute(state));
    return value;
  };
}

interface Step { readonly state: number; readonly cost: number; readonly before: Step | undefined }

/** The colours per line with the smallest sum of line costs, as far as a beam search finds them. */
function firstColors(picture: TargetPicture, lab: Float64Array, segment: Float64Array | undefined): Uint8Array {
  const costOf = lineCosts(picture, lab, segment);
  let beam: Step[] = [];
  for (let y = 0; y < 200; y += 1) {
    const next = new Map<number, Step>();
    const offer = (state: number, before: Step | undefined): void => {
      const known = next.get(state);
      const sum = before?.cost ?? 0;
      if (known && known.cost <= sum) return;
      const cost = sum + costOf(y * 65536 + state);
      if (!known || cost < known.cost) next.set(state, { state, cost, before });
    };
    if (y === 0) {
      // The order of the three colours of the multicolour sprite does not matter.
      for (let front = 0; front < 16; front += 1) {
        for (let a = 0; a < 16; a += 1) for (let b = a; b < 16; b += 1) for (let c = b; c < 16; c += 1) offer(front | (a << 4) | (b << 8) | (c << 12), undefined);
      }
    }
    for (const step of beam) {
      offer(step.state, step);
      if (!stripColorMayChange(y)) continue;
      for (let r = 0; r < STRIP_REGISTERS; r += 1) {
        for (let color = 0; color < 16; color += 1) offer((step.state & ~(15 << (4 * r))) | (color << (4 * r)), step);
      }
    }
    beam = [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, y === 0 ? BEAM * 8 : BEAM);
  }
  const colors = new Uint8Array(200 * STRIP_REGISTERS);
  let step: Step | undefined = beam[0];
  for (let y = 199; y >= 0; y -= 1) {
    for (let r = 0; r < STRIP_REGISTERS; r += 1) colors[y * STRIP_REGISTERS + r] = (step!.state >> (4 * r)) & 15;
    step = step!.before;
  }
  return colors;
}

/** Without dithering every pixel takes the nearest colour that the sprites allow there. */
function nearestPixels(picture: TargetPicture, lab: Float64Array, colors: Uint8Array): Uint8Array {
  const out = new Uint8Array(STRIP_WIDTH * 200);
  for (let y = 0; y < 200; y += 1) {
    const { single } = new CellCosts(picture, Array.from({ length: STRIP_WIDTH }, (_, x) => y * picture.width + x), lab, undefined);
    const front = colors[y * STRIP_REGISTERS]!;
    for (let x = 0; x < STRIP_WIDTH; x += 2) {
      let least = Infinity;
      for (let r = 0; r < STRIP_REGISTERS; r += 1) {
        const color = r === 0 ? STRIP_UNCOVERED : colors[y * STRIP_REGISTERS + r]!;
        const pick = [0, 1].map((i) => (single[(x + i) * 16 + front]! < single[(x + i) * 16 + color]! ? front : color));
        const value = single[x * 16 + pick[0]!]! + single[(x + 1) * 16 + pick[1]!]!;
        if (value < least) { least = value; out.set(pick, y * STRIP_WIDTH + x); }
      }
    }
  }
  return out;
}

const BLUR = [1, 4, 6, 4, 1].map((value) => value / 16);
/** Share of the blurred pixel `at` that comes from pixel `from`, in a row of `size` pixels whose ends repeat. */
function blurShare(at: number, from: number, size: number): number {
  let sum = 0;
  for (let k = -2; k <= 2; k += 1) if (Math.max(0, Math.min(size - 1, at + k)) === from) sum += BLUR[k + 2]!;
  return sum;
}
/** Autocorrelation of the blur for the pixels from - 4 to from + 4. */
const correlation = (size: number): Float64Array[] => Array.from({ length: size }, (_, from) => Float64Array.from({ length: 9 }, (__, i) => {
  let sum = 0;
  for (let at = Math.max(0, from - 2); at <= Math.min(size - 1, from + 2); at += 1) sum += blurShare(at, from, size) * blurShare(at, from + i - 4, size);
  return sum;
}));

/**
 * Direct binary search over the strip: each line that may change a colour tries every colour in every register, with the
 * best pixels for it, and keeps what lowers the error of the blurred picture the most. `full` holds the 320 x 200
 * palette indices of the picture, whose other columns stay as they are.
 */
function searchStrip(picture: TargetPicture, palette: readonly Rgb[], full: Uint8Array, colors: Uint8Array): Uint8Array {
  const { linear } = spaces(palette);
  const around = STRIP_WIDTH + 6;
  const alongX = correlation(320), alongY = correlation(200);
  const pixels = new Uint8Array(STRIP_WIDTH * 200);
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < STRIP_WIDTH; x += 1) pixels[y * STRIP_WIDTH + x] = full[y * 320 + x]!;

  // Per pixel of the strip: the blurred difference seen through the blur, and the weight of linear RGB in OKLab there.
  const gradient = new Float64Array(STRIP_WIDTH * 200 * 3);
  const spread = (x: number, y: number, r: number, g: number, b: number): void => {
    for (let dy = Math.max(-4, -y); dy <= Math.min(4, 199 - y); dy += 1) {
      const down = alongY[y]![dy + 4]!;
      for (let u = Math.max(0, x - 4); u <= Math.min(STRIP_WIDTH - 1, x + 4); u += 1) {
        const at = ((y + dy) * STRIP_WIDTH + u) * 3, share = down * alongX[x]![u - x + 4]!;
        gradient[at]! += share * r;
        gradient[at + 1]! += share * g;
        gradient[at + 2]! += share * b;
      }
    }
  };
  const weight = new Float64Array(STRIP_WIDTH * 200 * 9);
  const lab = new Float64Array(12);
  const step = 0.02;
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < around; x += 1) {
      const p = y * 320 + x, color = full[p]! * 3;
      spread(x, y, linear[color]! - picture.linear[p * 3]!, linear[color + 1]! - picture.linear[p * 3 + 1]!, linear[color + 2]! - picture.linear[p * 3 + 2]!);
      if (x >= STRIP_WIDTH) continue;
      const soft = [0, 0, 0];
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const q = Math.max(0, Math.min(199, y + dy)) * 320 + Math.max(0, x + dx);
          for (let c = 0; c < 3; c += 1) soft[c]! += BLUR[dy + 2]! * BLUR[dx + 2]! * picture.linear[q * 3 + c]!;
        }
      }
      for (let i = 0; i < 4; i += 1) toOklab(soft[0]! + (i === 1 ? step : 0), soft[1]! + (i === 2 ? step : 0), soft[2]! + (i === 3 ? step : 0), lab, i * 3);
      for (let i = 0; i < 9; i += 1) {
        const a = Math.floor(i / 3) * 3 + 3, b = (i % 3) * 3 + 3;
        for (let c = 0; c < 3; c += 1) weight[(y * STRIP_WIDTH + x) * 9 + i]! += (lab[a + c]! - lab[c]!) * (lab[b + c]! - lab[c]!) / (step * step);
      }
    }
  }

  const put = (x: number, y: number, to: number): void => {
    const at = y * STRIP_WIDTH + x, from = pixels[at]!;
    if (from === to) return;
    pixels[at] = to;
    spread(x, y, linear[to * 3]! - linear[from * 3]!, linear[to * 3 + 1]! - linear[from * 3 + 1]!, linear[to * 3 + 2]! - linear[from * 3 + 2]!);
  };
  /** Gives line y the best pixels for its colours and returns by how much the error changes. */
  const paint = (y: number): number => {
    let total = 0;
    const colorsAt = y * STRIP_REGISTERS;
    const front = colors[colorsAt]!;
    const down = alongY[y]![4]!;
    for (let x = 0; x < STRIP_WIDTH; x += 2) {
      const at = y * STRIP_WIDTH + x;
      const from1 = pixels[at]! * 3, from2 = pixels[at + 1]! * 3;
      const g1 = at * 3, g2 = g1 + 3, w1 = at * 9, w2 = w1 + 9;
      const self1 = down * alongX[x]![4]!, self2 = down * alongX[x + 1]![4]!, both = down * alongX[x]![5]!;
      let least = Infinity, best1 = 0, best2 = 0;
      for (let r = 0; r < STRIP_REGISTERS; r += 1) {
        const color = r === 0 ? STRIP_UNCOVERED : colors[colorsAt + r]!;
        let cost1 = Infinity, pick1 = 0, cost2 = Infinity, pick2 = 0;
        for (let i = 0; i < 2; i += 1) {
          const c = i === 0 ? color : front;
          const red = linear[c * 3]! - linear[from1]!, green = linear[c * 3 + 1]! - linear[from1 + 1]!, blue = linear[c * 3 + 2]! - linear[from1 + 2]!;
          const r2 = 2 * gradient[g1]! + self1 * red, gr2 = 2 * gradient[g1 + 1]! + self1 * green, b2 = 2 * gradient[g1 + 2]! + self1 * blue;
          const value = red * (weight[w1]! * r2 + weight[w1 + 1]! * gr2 + weight[w1 + 2]! * b2)
            + green * (weight[w1 + 3]! * r2 + weight[w1 + 4]! * gr2 + weight[w1 + 5]! * b2)
            + blue * (weight[w1 + 6]! * r2 + weight[w1 + 7]! * gr2 + weight[w1 + 8]! * b2);
          if (value < cost1) { cost1 = value; pick1 = c; }
        }
        // The second pixel sees what the first one has added.
        const red1 = both * (linear[pick1 * 3]! - linear[from1]!), green1 = both * (linear[pick1 * 3 + 1]! - linear[from1 + 1]!), blue1 = both * (linear[pick1 * 3 + 2]! - linear[from1 + 2]!);
        for (let i = 0; i < 2; i += 1) {
          const c = i === 0 ? color : front;
          const red = linear[c * 3]! - linear[from2]!, green = linear[c * 3 + 1]! - linear[from2 + 1]!, blue = linear[c * 3 + 2]! - linear[from2 + 2]!;
          const r2 = 2 * (gradient[g2]! + red1) + self2 * red, gr2 = 2 * (gradient[g2 + 1]! + green1) + self2 * green, b2 = 2 * (gradient[g2 + 2]! + blue1) + self2 * blue;
          const value = red * (weight[w2]! * r2 + weight[w2 + 1]! * gr2 + weight[w2 + 2]! * b2)
            + green * (weight[w2 + 3]! * r2 + weight[w2 + 4]! * gr2 + weight[w2 + 5]! * b2)
            + blue * (weight[w2 + 6]! * r2 + weight[w2 + 7]! * gr2 + weight[w2 + 8]! * b2);
          if (value < cost2) { cost2 = value; pick2 = c; }
        }
        if (cost1 + cost2 < least) { least = cost1 + cost2; best1 = pick1; best2 = pick2; }
      }
      total += least;
      put(x, y, best1);
      put(x + 1, y, best2);
    }
    return total;
  };
  const paintAll = (times: number): number => {
    let change = 0;
    for (let i = 0; i < times; i += 1) for (let y = 0; y < 200; y += 1) change += paint(y);
    return change;
  };
  const fill = (register: number, from: number, to: number, color: number): void => {
    for (let y = from; y < to; y += 1) colors[y * STRIP_REGISTERS + register] = color;
  };
  /** The line at which the colour that the register has on line y ends. */
  const endOf = (register: number, y: number): number => {
    let end = y + 1;
    while (end < 200 && colors[end * STRIP_REGISTERS + register] === colors[y * STRIP_REGISTERS + register]) end += 1;
    return end;
  };

  paintAll(4);
  for (let pass = 0; pass < PASSES; pass += 1) {
    for (let y = 0; y < 200; y += 1) {
      if (y > 0 && !stripColorMayChange(y)) continue;
      const at = y * STRIP_REGISTERS;
      // The register that changes on this line, if any, keeps its colour when another one changes instead.
      const own = y === 0 ? -1 : [0, 1, 2, 3].findIndex((r) => colors[at + r] !== colors[at - STRIP_REGISTERS + r]);
      const ends = [0, 1, 2, 3].map((r) => endOf(r, y));
      const now = [0, 1, 2, 3].map((r) => colors[at + r]!);
      const take = (register: number, color: number): void => {
        if (own >= 0 && own !== register) fill(own, y, ends[own]!, colors[at - STRIP_REGISTERS + own]!);
        fill(register, y, ends[register]!, color);
      };
      let least = -1e-9;
      let taken: { register: number; color: number; pixels: Uint8Array; gradient: Float64Array } | undefined;
      const end = Math.max(...ends);
      const top = Math.max(0, y - 4) * STRIP_WIDTH * 3, bottom = Math.min(200, end + 4) * STRIP_WIDTH * 3;
      const savedPixels = pixels.slice(y * STRIP_WIDTH, end * STRIP_WIDTH);
      const savedGradient = gradient.slice(top, bottom);
      const savedColors = colors.slice(at, end * STRIP_REGISTERS);
      for (let register = 0; register < STRIP_REGISTERS; register += 1) {
        const stop = Math.max(ends[register]!, own >= 0 ? ends[own]! : 0);
        for (let color = 0; color < 16; color += 1) {
          if (color === now[register]) continue;
          take(register, color);
          let change = 0;
          let line = y;
          for (; line < stop && (line < y + PATIENCE || change < 0); line += 1) change += paint(line);
          if (line === stop) for (line = y; line < stop; line += 1) change += paint(line);
          else change = Infinity;
          if (change < least) {
            least = change;
            taken = { register, color, pixels: pixels.slice(y * STRIP_WIDTH, end * STRIP_WIDTH), gradient: gradient.slice(top, bottom) };
          }
          pixels.set(savedPixels, y * STRIP_WIDTH);
          gradient.set(savedGradient, top);
          colors.set(savedColors, at);
        }
      }
      if (!taken) continue;
      take(taken.register, taken.color);
      pixels.set(taken.pixels, y * STRIP_WIDTH);
      gradient.set(taken.gradient, top);
    }
    paintAll(2);
  }
  return pixels;
}

/** The colours and pixels of the two sprites for a converted 320 x 200 picture, whose other columns stay as they are. */
export function convertStrip(picture: TargetPicture, palette: readonly Rgb[], dither: DitherMode, full: Uint8Array): FliStrip {
  const shown = spaces(palette);
  const colors = firstColors(picture, shown.lab, dither === "none" ? undefined : segments(shown.lab));
  return { pixels: dither === "none" ? nearestPixels(picture, shown.lab, colors) : searchStrip(picture, palette, full, colors), colors };
}
