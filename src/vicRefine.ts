// Direct binary search: starting from a converted picture, every group of pixels that shares its colours tries each
// allowed colour set and keeps the one that lowers the error of the blurred picture, the error that perceptualError
// reports. Error diffusion alone cannot follow colour sets that change on every raster line.
import type { Rgb, TargetPicture } from "./vicConvert.js";
import { spaces, toOklab } from "./vicConvert.js";

export interface RefineUnit {
  /** Indices of the pixels of the picture that change together. */
  readonly pixels: readonly number[];
  /** The colour sets that these pixels may take; `apart` gives the set of one pixel where they differ. */
  readonly choices: number;
  readonly setOf: (choice: number, pixel: number) => readonly number[];
  /** Called with the choice that was taken. */
  readonly take: (choice: number) => void;
}

/** Autocorrelation of the blur [1 4 6 4 1] / 16 of perceptualError, offsets -4 to 4. */
const R = [1, 8, 28, 56, 70, 56, 28, 8, 1].map((value) => value / 256);

/**
 * Changes `pixels` (palette indices, size of `target`) in place. A pixel of a 160 wide picture is two screen pixels
 * wide, and the blur is taken on the screen. `passes` sweeps over all units.
 */
export function refine(
  target: TargetPicture, palette: readonly Rgb[], pixels: Uint8Array, units: readonly RefineUnit[], passes: number,
): void {
  const scale = 320 / target.width;
  const width = 320, height = 200;
  const linear = spaces(palette).linear;
  const wanted = new Float64Array(width * height * 3);
  const difference = new Float64Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * target.width + Math.floor(x / scale);
      for (let c = 0; c < 3; c += 1) {
        const at = (y * width + x) * 3 + c;
        wanted[at] = target.linear[p * 3 + c]!;
        difference[at] = linear[pixels[p]! * 3 + c]! - wanted[at]!;
      }
    }
  }
  const convolve = (from: Float64Array, dx: number, dy: number, kernel: readonly number[]): Float64Array => {
    const out = new Float64Array(from.length);
    const half = kernel.length >> 1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        for (let k = -half; k <= half; k += 1) {
          const u = Math.max(0, Math.min(width - 1, x + k * dx)), v = Math.max(0, Math.min(height - 1, y + k * dy));
          for (let c = 0; c < 3; c += 1) out[(y * width + x) * 3 + c]! += kernel[k + half]! * from[(v * width + u) * 3 + c]!;
        }
      }
    }
    return out;
  };
  const gradient = convolve(convolve(difference, 1, 0, R), 0, 1, R);

  // The weight of a pixel: how OKLab changes with linear RGB at the colour that its surroundings should show.
  const blur = [1, 4, 6, 4, 1].map((value) => value / 16);
  const soft = convolve(convolve(wanted, 1, 0, blur), 0, 1, blur);
  const weight = new Float64Array(width * height * 6);
  const lab = new Float64Array(12);
  const step = 0.02;
  for (let p = 0; p < width * height; p += 1) {
    const r = soft[p * 3]!, g = soft[p * 3 + 1]!, b = soft[p * 3 + 2]!;
    toOklab(r, g, b, lab, 0);
    toOklab(r + step, g, b, lab, 3);
    toOklab(r, g + step, b, lab, 6);
    toOklab(r, g, b + step, lab, 9);
    let n = p * 6;
    for (let i = 1; i <= 3; i += 1) {
      for (let j = i; j <= 3; j += 1) {
        let sum = 0;
        for (let c = 0; c < 3; c += 1) sum += (lab[i * 3 + c]! - lab[c]!) * (lab[j * 3 + c]! - lab[c]!);
        weight[n++] = sum / (step * step);
      }
    }
  }

  // What a change of pixel j adds to the gradient summed over the screen pixels of pixel i, and which pixels it reaches.
  // Units of the same shape share this.
  interface Coupling { readonly couple: Float64Array; readonly near: readonly Uint16Array[] }
  const couplings = new Map<string, Coupling>();
  const coupling = (xs: readonly number[], ys: readonly number[]): Coupling => {
    const key = `${xs.map((x) => x - xs[0]!).join()};${ys.map((y) => y - ys[0]!).join()}`;
    let found = couplings.get(key);
    if (found) return found;
    const n = xs.length;
    const couple = new Float64Array(n * n);
    const near = Array.from({ length: n }, () => [] as number[]);
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const dx = xs[i]! - xs[j]!, dy = ys[i]! - ys[j]!;
        if (dy < -4 || dy > 4 || dx < -5 || dx > 5) continue;
        let sum = 0;
        for (let s = 0; s < scale; s += 1) for (let k = 0; k < scale; k += 1) sum += R[dx + s - k + 4] ?? 0;
        couple[i * n + j] = R[dy + 4]! * sum;
        if (couple[i * n + j] !== 0) near[j]!.push(i);
      }
    }
    couplings.set(key, found = { couple, near: near.map((list) => Uint16Array.from(list)) });
    return found;
  };

  for (let pass = 0; pass < passes; pass += 1) {
    let changed = 0;
    for (const unit of units) {
      const n = unit.pixels.length;
      const xs = unit.pixels.map((p) => (p % target.width) * scale);
      const ys = unit.pixels.map((p) => Math.floor(p / target.width));
      const { couple, near } = coupling(xs, ys);
      // Gradient and weight of each pixel of the unit, summed over its screen pixels.
      const sums = new Float64Array(n * 3);
      const metric = new Float64Array(n * 6);
      for (let i = 0; i < n; i += 1) {
        for (let s = 0; s < scale; s += 1) {
          const at = ys[i]! * width + xs[i]! + s;
          for (let c = 0; c < 3; c += 1) sums[i * 3 + c]! += gradient[at * 3 + c]!;
          for (let c = 0; c < 6; c += 1) metric[i * 6 + c]! += weight[at * 6 + c]! / scale;
        }
      }
      const local = new Float64Array(n * 3);
      const now = new Uint8Array(n);
      const best = new Uint8Array(n);
      let least = Infinity;
      let taken = -1;
      for (let choice = 0; choice < unit.choices; choice += 1) {
        local.set(sums);
        for (let i = 0; i < n; i += 1) now[i] = pixels[unit.pixels[i]!]!;
        let cost = 0;
        for (let sweep = 0; sweep < 2; sweep += 1) {
          for (let i = 0; i < n; i += 1) {
            const set = unit.setOf(choice, i);
            const from = now[i]!;
            const m = i * 6;
            let chosen = -1;
            let delta = Infinity;
            for (let k = 0; k < set.length; k += 1) {
              const color = set[k]!;
              const r = linear[color * 3]! - linear[from * 3]!, g = linear[color * 3 + 1]! - linear[from * 3 + 1]!, b = linear[color * 3 + 2]! - linear[from * 3 + 2]!;
              const wr = metric[m]! * r + metric[m + 1]! * g + metric[m + 2]! * b;
              const wg = metric[m + 1]! * r + metric[m + 3]! * g + metric[m + 4]! * b;
              const wb = metric[m + 2]! * r + metric[m + 4]! * g + metric[m + 5]! * b;
              const value = 2 * (wr * local[i * 3]! + wg * local[i * 3 + 1]! + wb * local[i * 3 + 2]!) + couple[i * n + i]! * (wr * r + wg * g + wb * b);
              if (value < delta) { delta = value; chosen = color; }
            }
            if (chosen === from) continue;
            cost += delta;
            for (let c = 0; c < 3; c += 1) {
              const change = linear[chosen * 3 + c]! - linear[from * 3 + c]!;
              for (const j of near[i]!) local[j * 3 + c]! += couple[j * n + i]! * change;
            }
            now[i] = chosen;
          }
        }
        if (cost < least - 1e-12) { least = cost; taken = choice; best.set(now); }
      }
      unit.take(taken);
      for (let i = 0; i < n; i += 1) {
        const p = unit.pixels[i]!;
        const from = pixels[p]!, to = best[i]!;
        if (from === to) continue;
        changed += 1;
        pixels[p] = to;
        for (let s = 0; s < scale; s += 1) {
          const x = xs[i]! + s, y = ys[i]!;
          for (let dy = -4; dy <= 4; dy += 1) {
            const v = y + dy;
            if (v < 0 || v >= height) continue;
            for (let dx = -4; dx <= 4; dx += 1) {
              const u = x + dx;
              if (u < 0 || u >= width) continue;
              const amount = R[dx + 4]! * R[dy + 4]!;
              for (let c = 0; c < 3; c += 1) gradient[(v * width + u) * 3 + c]! += amount * (linear[to * 3 + c]! - linear[from * 3 + c]!);
            }
          }
        }
      }
    }
    if (changed === 0) break;
  }
}
