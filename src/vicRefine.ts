// Direct binary search: starting from a converted picture, every group of pixels that shares its colours tries each
// allowed colour set and keeps the one that lowers the error of the blurred picture. Error diffusion alone cannot follow
// colour sets that change from cell to cell or on every raster line.
//
// The error is the squared distance in CIELAB and OKLab after a blur in linear light, as from a normal viewing distance.
// Both spaces are a matrix, a curve per channel and a second matrix, so the difference of two colours is exactly
// J * (difference in linear RGB), where J holds the secant slopes of the curve between the two. The weight J'J is taken
// again before every pass and is therefore exact for the colours that the pass starts with.
import type { Rgb, TargetPicture } from "./vicConvert.js";
import { spaces } from "./vicConvert.js";

export interface RefineUnit {
  /** Indices of the pixels of the picture that change together. */
  readonly pixels: readonly number[];
  /** The colour sets that these pixels may take; `setOf` gives the set of one pixel. */
  readonly choices: number;
  readonly setOf: (choice: number, pixel: number) => readonly number[];
  /** Called with the choice that was taken. */
  readonly take: (choice: number) => void;
}

const WIDTH = 320;
const HEIGHT = 200;
/** Standard deviation of the blur, in screen pixels. */
const SIGMA = 1.2;
const RADIUS = 3;
/** The blur, offsets -RADIUS to RADIUS. */
const BLUR = (() => {
  const raw = Array.from({ length: 2 * RADIUS + 1 }, (_, i) => Math.exp(-((i - RADIUS) ** 2) / (2 * SIGMA * SIGMA)));
  const sum = raw.reduce((a, b) => a + b);
  return Float64Array.from(raw, (value) => value / sum);
})();
const TAPS = BLUR.length;
/** Autocorrelation of the blur, offsets -2 * RADIUS to 2 * RADIUS. */
const REACH = 2 * RADIUS;
const AUTO = Float64Array.from({ length: 2 * REACH + 1 }, (_, i) => {
  let sum = 0;
  for (let k = 0; k < TAPS; k += 1) sum += BLUR[k]! * (BLUR[k + i - REACH] ?? 0);
  return sum;
});
/** A perceptual space: linear RGB to three responses, the curve of each, and the responses to the coordinates. */
interface PerceptualSpace {
  readonly responses: readonly number[];
  readonly curve: (value: number) => number;
  readonly slope: (value: number) => number;
  readonly coordinates: readonly number[];
}
const CIELAB: PerceptualSpace = {
  responses: [0.4124 / 0.9505, 0.3576 / 0.9505, 0.1805 / 0.9505, 0.2126, 0.7152, 0.0722, 0.0193 / 1.089, 0.1192 / 1.089, 0.9505 / 1.089],
  curve: (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116),
  slope: (t) => (t > 0.008856 ? 1 / (3 * Math.cbrt(t) ** 2) : 7.787),
  coordinates: [0, 116, 0, 500, -500, 0, 0, 200, -200],
};
/** OKLab with its lightness from 0 to 100, as CIELAB has it, and a factor that makes both spaces count. */
const OKLAB: PerceptualSpace = {
  responses: [0.4122214708, 0.5363325363, 0.0514459929, 0.2119034982, 0.6806995451, 0.1073969566, 0.0883024619, 0.2817188376, 0.6299787005],
  curve: (t) => Math.cbrt(Math.max(0, t)),
  slope: (t) => 1 / (3 * Math.cbrt(Math.max(1e-4, t)) ** 2),
  coordinates: [0.2104542553, 0.793617785, -0.0040720468, 1.9779984951, -2.428592205, 0.4505937099, 0.0259040371, 0.7827717662, -0.808675766]
    .map((value) => value * 100 * Math.SQRT2),
};
/** Weight of the squared OKLab distance between a pixel and its target without the blur. */
const GRAIN = 0.02;
/** Sweeps over the pixels of a unit for one colour set; a set that is worse than the best by this share gets only one. */
const SWEEPS = 3;
const WORSE = 0.5;

/** The blurred difference between a picture and its target, and what it weighs. */
class Blurred {
  /** Linear RGB of the blurred picture minus that of the blurred target. */
  readonly difference: Float64Array;
  /** weight * difference. */
  readonly pull = new Float64Array(WIDTH * HEIGHT * 3);
  /** Symmetric 3 x 3 matrix per pixel: 00 01 02 11 12 22. */
  readonly weight = new Float64Array(WIDTH * HEIGHT * 6);
  private readonly target: Float64Array;

  constructor(target: TargetPicture, private readonly linear: Float64Array, pixels: Uint8Array) {
    const scale = WIDTH / target.width;
    const wanted = new Float64Array(WIDTH * HEIGHT * 3);
    const shown = new Float64Array(WIDTH * HEIGHT * 3);
    for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
      const from = Math.floor(p / WIDTH) * target.width + Math.floor((p % WIDTH) / scale);
      for (let c = 0; c < 3; c += 1) {
        wanted[p * 3 + c] = target.linear[from * 3 + c]!;
        shown[p * 3 + c] = linear[pixels[from]! * 3 + c]!;
      }
    }
    this.target = blur(wanted);
    this.difference = blur(shown);
    for (let i = 0; i < this.difference.length; i += 1) this.difference[i]! -= this.target[i]!;
    this.weigh();
  }

  /** Takes the weights from the present colours. */
  weigh(): void {
    const { weight, difference, target } = this;
    weight.fill(0);
    const slopes = [0, 0, 0], rows = new Float64Array(9);
    for (const { responses: a, curve, slope, coordinates: b } of [CIELAB, OKLAB]) {
      for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
        const at = p * 3;
        for (let i = 0; i < 9; i += 3) {
          const x = a[i]! * target[at]! + a[i + 1]! * target[at + 1]! + a[i + 2]! * target[at + 2]!;
          const d = a[i]! * difference[at]! + a[i + 1]! * difference[at + 1]! + a[i + 2]! * difference[at + 2]!;
          slopes[i / 3] = Math.abs(d) < 1e-5 ? slope(x) : (curve(x + d) - curve(x)) / d;
        }
        for (let i = 0; i < 9; i += 3) {
          const x = b[i]! * slopes[0]!, y = b[i + 1]! * slopes[1]!, z = b[i + 2]! * slopes[2]!;
          for (let c = 0; c < 3; c += 1) rows[i + c] = x * a[c]! + y * a[3 + c]! + z * a[6 + c]!;
        }
        let n = p * 6;
        for (let i = 0; i < 3; i += 1) {
          for (let j = i; j < 3; j += 1) weight[n++]! += rows[i]! * rows[j]! + rows[3 + i]! * rows[3 + j]! + rows[6 + i]! * rows[6 + j]!;
        }
      }
    }
    for (let p = 0; p < WIDTH * HEIGHT; p += 1) this.draw(p);
  }

  /** pull = weight * difference for one pixel. */
  private draw(p: number): void {
    const { weight: w, difference: d, pull } = this;
    const at = p * 3, m = p * 6;
    const r = d[at]!, g = d[at + 1]!, b = d[at + 2]!;
    pull[at] = w[m]! * r + w[m + 1]! * g + w[m + 2]! * b;
    pull[at + 1] = w[m + 1]! * r + w[m + 3]! * g + w[m + 4]! * b;
    pull[at + 2] = w[m + 2]! * r + w[m + 4]! * g + w[m + 5]! * b;
  }

  /** The screen pixel (x, y) changes its colour. */
  change(x: number, y: number, from: number, to: number): void {
    const { linear, difference } = this;
    const r = linear[to * 3]! - linear[from * 3]!, g = linear[to * 3 + 1]! - linear[from * 3 + 1]!, b = linear[to * 3 + 2]! - linear[from * 3 + 2]!;
    for (let dy = -RADIUS; dy <= RADIUS; dy += 1) {
      const v = y + dy;
      if (v < 0 || v >= HEIGHT) continue;
      for (let dx = -RADIUS; dx <= RADIUS; dx += 1) {
        const u = x + dx;
        if (u < 0 || u >= WIDTH) continue;
        const share = BLUR[dy + RADIUS]! * BLUR[dx + RADIUS]!;
        const at = (v * WIDTH + u) * 3;
        difference[at]! += share * r;
        difference[at + 1]! += share * g;
        difference[at + 2]! += share * b;
        this.draw(v * WIDTH + u);
      }
    }
  }
}

/** Blur in both directions; the pixels at the edge are repeated. */
function blur(source: Float64Array): Float64Array {
  let from = source;
  for (const [step, length, stride, lines] of [[1, WIDTH, WIDTH, HEIGHT], [WIDTH, HEIGHT, 1, WIDTH]] as const) {
    const out = new Float64Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      for (let i = 0; i < length; i += 1) {
        const at = (line * stride + i * step) * 3;
        for (let k = -RADIUS; k <= RADIUS; k += 1) {
          const other = (line * stride + Math.max(0, Math.min(length - 1, i + k)) * step) * 3;
          const share = BLUR[k + RADIUS]!;
          out[at]! += share * from[other]!;
          out[at + 1]! += share * from[other + 1]!;
          out[at + 2]! += share * from[other + 2]!;
        }
      }
    }
    from = out;
  }
  return from;
}

/** The pixels of the 8x8 cells whose target is one colour. */
function evenPixels({ linear, width, height }: TargetPicture): Uint8Array {
  const even = new Uint8Array(width * height).fill(1);
  const cellWidth = width / 40;
  const first = (p: number): number => (Math.floor(p / width) & ~7) * width + Math.floor((p % width) / cellWidth) * cellWidth;
  for (let p = 0; p < even.length; p += 1) {
    for (let c = 0; c < 3; c += 1) if (linear[p * 3 + c] !== linear[first(p) * 3 + c]) even[first(p)] = 0;
  }
  return even.map((_, p) => even[first(p)]!);
}

/** Which pixels of a unit a pixel reaches, and with which share; units of the same shape have one. */
interface Coupling { readonly self: number; readonly near: readonly Uint16Array[]; readonly share: readonly Float64Array[] }

/**
 * Changes `pixels` (palette indices, size of `target`) in place. A pixel of a 160 wide picture is two screen pixels
 * wide, and the blur is taken on the screen. `passes` sweeps over all units: the first tries every choice of a unit, the
 * others the `kept` best of them. An even area that is shown in one colour is left as it is, so its unit must already have
 * that colour.
 */
export function refine(
  target: TargetPicture, palette: readonly Rgb[], pixels: Uint8Array, given: readonly RefineUnit[], passes: number, kept: number,
): void {
  const scale = WIDTH / target.width;
  const { linear, lab } = spaces(palette);
  // What a pixel costs for being unlike its target by itself: the grain that the blur does not show.
  const grain = new Float32Array(pixels.length * 16);
  for (let p = 0; p < pixels.length; p += 1) {
    for (let color = 0; color < 16; color += 1) {
      for (let c = 0; c < 3; c += 1) grain[p * 16 + color]! += GRAIN * scale * 1e4 * (lab[color * 3 + c]! - target.lab[p * 3 + c]!) ** 2;
    }
  }
  const state = new Blurred(target, linear, pixels);
  const couplings = new Map<string, Coupling>();
  const coupling = (xs: readonly number[], ys: readonly number[]): Coupling => {
    const key = `${xs.map((x) => x - xs[0]!).join()};${ys.map((y) => y - ys[0]!).join()}`;
    let found = couplings.get(key);
    if (found) return found;
    const shareOf = (dx: number, dy: number): number => {
      let sum = 0;
      for (let s = 0; s < scale; s += 1) for (let k = 0; k < scale; k += 1) sum += AUTO[dx + s - k + REACH] ?? 0;
      return sum * (AUTO[dy + REACH] ?? 0);
    };
    const near: Uint16Array[] = [], share: Float64Array[] = [];
    for (let j = 0; j < xs.length; j += 1) {
      const list: number[] = [], values: number[] = [];
      for (let i = 0; i < xs.length; i += 1) {
        const value = shareOf(xs[i]! - xs[j]!, ys[i]! - ys[j]!);
        if (value > 1e-4) { list.push(i); values.push(value); }
      }
      near.push(Uint16Array.from(list));
      share.push(Float64Array.from(values));
    }
    couplings.set(key, found = { self: shareOf(0, 0), near, share });
    return found;
  };
  const even = evenPixels(target);
  const units = given.filter(({ pixels: own }) => !own.every((p) => even[p] && pixels[p] === pixels[own[0]!]));
  const places = units.map((unit) => {
    const xs = unit.pixels.map((p) => (p % target.width) * scale), ys = unit.pixels.map((p) => Math.floor(p / target.width));
    return { xs, ys, coupled: coupling(xs, ys) };
  });

  const largest = Math.max(0, ...units.map((unit) => unit.pixels.length));
  const start = new Float64Array(largest * 3), field = new Float64Array(largest * 3);
  const metric = new Float64Array(largest * 6);
  const now = new Uint8Array(largest), best = new Uint8Array(largest);
  const shortlist: Array<Uint16Array | undefined> = [];
  for (let pass = 0; pass < passes; pass += 1) {
    if (pass > 0) state.weigh();
    let changed = 0;
    units.forEach((unit, index) => {
      const n = unit.pixels.length;
      const { xs, ys, coupled: { self, near, share } } = places[index]!;
      // The slope of the error for each pixel of the unit, and its weight: both seen through the blur.
      start.fill(0);
      metric.fill(0);
      for (let i = 0; i < n; i += 1) {
        let sum = 0;
        for (let s = 0; s < scale; s += 1) {
          for (let dy = -RADIUS; dy <= RADIUS; dy += 1) {
            const v = ys[i]! + dy;
            if (v < 0 || v >= HEIGHT) continue;
            for (let dx = -RADIUS; dx <= RADIUS; dx += 1) {
              const u = xs[i]! + s + dx;
              if (u < 0 || u >= WIDTH) continue;
              const part = BLUR[dy + RADIUS]! * BLUR[dx + RADIUS]!;
              const at = (v * WIDTH + u) * 3;
              start[i * 3]! += part * state.pull[at]!;
              start[i * 3 + 1]! += part * state.pull[at + 1]!;
              start[i * 3 + 2]! += part * state.pull[at + 2]!;
              const square = part * part;
              sum += square;
              for (let c = 0; c < 6; c += 1) metric[i * 6 + c]! += square * state.weight[at * 2 + c]!;
            }
          }
        }
        for (let c = 0; c < 6; c += 1) metric[i * 6 + c]! /= sum;
      }
      let least = Infinity;
      let taken = -1;
      const few = shortlist[index];
      const costs = few || unit.choices <= kept ? undefined : new Float64Array(unit.choices);
      for (let turn = 0; turn < (few?.length ?? unit.choices); turn += 1) {
        const choice = few ? few[turn]! : turn;
        field.fill(0, 0, n * 3);
        for (let i = 0; i < n; i += 1) now[i] = pixels[unit.pixels[i]!]!;
        let cost = 0;
        for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
          let moved = false;
          for (let i = 0; i < n; i += 1) {
            const set = unit.setOf(choice, i);
            const from = now[i]! * 3;
            const own = unit.pixels[i]! * 16;
            const m = i * 6, f = i * 3;
            const m0 = metric[m]!, m1 = metric[m + 1]!, m2 = metric[m + 2]!, m3 = metric[m + 3]!, m4 = metric[m + 4]!, m5 = metric[m + 5]!;
            const d0 = field[f]!, d1 = field[f + 1]!, d2 = field[f + 2]!;
            const f0 = 2 * (start[f]! + m0 * d0 + m1 * d1 + m2 * d2), f1 = 2 * (start[f + 1]! + m1 * d0 + m3 * d1 + m4 * d2), f2 = 2 * (start[f + 2]! + m2 * d0 + m4 * d1 + m5 * d2);
            let chosen = -1;
            let delta = Infinity;
            for (let k = 0; k < set.length; k += 1) {
              const color = set[k]! * 3;
              const r = linear[color]! - linear[from]!, g = linear[color + 1]! - linear[from + 1]!, b = linear[color + 2]! - linear[from + 2]!;
              const value = grain[own + set[k]!]! - grain[own + now[i]!]! + f0 * r + f1 * g + f2 * b
                + self * (r * (m0 * r + 2 * (m1 * g + m2 * b)) + g * (m3 * g + 2 * m4 * b) + m5 * b * b);
              if (value < delta) { delta = value; chosen = set[k]!; }
            }
            if (chosen * 3 === from) continue;
            moved = true;
            cost += delta;
            const r = linear[chosen * 3]! - linear[from]!, g = linear[chosen * 3 + 1]! - linear[from + 1]!, b = linear[chosen * 3 + 2]! - linear[from + 2]!;
            const others = near[i]!, shares = share[i]!;
            for (let k = 0; k < others.length; k += 1) {
              const j = others[k]! * 3, part = shares[k]!;
              field[j]! += part * r;
              field[j + 1]! += part * g;
              field[j + 2]! += part * b;
            }
            now[i] = chosen;
          }
          if (!moved || cost > least + WORSE * Math.abs(least)) break;
        }
        if (costs) costs[choice] = cost;
        if (cost < least - 1e-12) { least = cost; taken = choice; best.set(now); }
      }
      if (costs) shortlist[index] = Uint16Array.from(Array.from(costs, (_, i) => i).sort((a, b) => costs[a]! - costs[b]!).slice(0, kept));
      unit.take(taken);
      for (let i = 0; i < n; i += 1) {
        const p = unit.pixels[i]!;
        const from = pixels[p]!, to = best[i]!;
        if (from === to) continue;
        changed += 1;
        pixels[p] = to;
        for (let s = 0; s < scale; s += 1) state.change(xs[i]! + s, ys[i]!, from, to);
      }
    });
    if (changed === 0) break;
  }
}
