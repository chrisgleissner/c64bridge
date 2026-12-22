/**
 * Decides whether a pitch that a period detector found belongs to one sounding note.
 *
 * A period detector always answers with the shortest common period. For C4+E4+G4 that is the period of C2, a note that
 * nobody plays; for two notes a semitone or a tone apart it is the pitch between them. Both cases show in the signal:
 * the common period has no energy at its own frequency, and close notes beat.
 */
import { powerSpectrum, toneMagnitude } from "./spectrum.js";

/** Longest window (s) that still separates the notes of a fast melody. */
const MAX_WINDOW_SEC = 0.1;
/** Periods needed to tell neighbouring harmonics apart. */
const PERIODS = 6;
/** The fundamental may be at most 20 dB below the strongest harmonic. */
const MIN_FUNDAMENTAL_POWER = 0.01;
/** Largest distance of the fundamental's spectral peak from the measured pitch; a peak further away is another note. */
const MAX_FUNDAMENTAL_CENTS = 40;
/** Share of the power that may lie outside the harmonics. */
const MAX_OUTSIDE_POWER = 0.15;

/** True when the samples around `center` hold a harmonic series on `hz` with a real fundamental. */
export function isHarmonicSeries(signal: Float32Array, center: number, sampleRate: number, hz: number): boolean {
  let size = 256;
  while (size < (PERIODS * sampleRate) / hz && size * 2 <= MAX_WINDOW_SEC * sampleRate) size *= 2;
  while (size > signal.length && size > 64) size /= 2;
  const from = Math.max(0, Math.min(signal.length - size, Math.round(center - size / 2)));
  const power = powerSpectrum(signal, from, size);
  const spacing = (hz * size) / sampleRate;
  // Too few periods for a spectrum: a very short sound, which the period detector alone has to judge.
  if (spacing < 3) return true;
  let total = 0;
  for (let k = 1; k < power.length; k += 1) total += power[k]!;
  if (total <= 0) return false;
  let peak = Math.max(1, Math.round(spacing - 1));
  for (let k = peak; k <= Math.min(power.length - 2, spacing + 1); k += 1) if (power[k]! > power[peak]!) peak = k;
  if (Math.abs(1200 * Math.log2(interpolatedPeak(power, peak) / spacing)) > MAX_FUNDAMENTAL_CENTS) return false;
  let inside = 0;
  let strongest = 0;
  let fundamental = 0;
  let next = 1;
  for (let h = 1; h * spacing < power.length; h += 1) {
    const width = Math.min(0.45 * spacing, 2 + 0.01 * h * spacing);
    let sum = 0;
    for (let k = Math.max(next, Math.ceil(h * spacing - width)); k <= Math.min(power.length - 1, h * spacing + width); k += 1) {
      sum += power[k]!;
      next = k + 1;
    }
    inside += sum;
    if (h === 1) fundamental = sum;
    strongest = Math.max(strongest, sum);
  }
  return fundamental >= MIN_FUNDAMENTAL_POWER * strongest && 1 - inside / total <= MAX_OUTSIDE_POWER;
}

/** Position of a spectral peak between the bins, from a parabola through the logarithms around it. */
function interpolatedPeak(power: Float64Array, k: number): number {
  const [left, middle, right] = [power[k - 1]!, power[k]!, power[k + 1]!].map((value) => Math.log(value + 1e-30)) as [number, number, number];
  const curve = left - 2 * middle + right;
  return curve < 0 ? k + Math.max(-1, Math.min(1, (0.5 * (left - right)) / curve)) : k;
}

/** Seconds that two notes a semitone apart around `hz` need for one beat. A shorter sound cannot show whether it is one note or two. */
export function semitoneBeatSeconds(hz: number): number {
  return 1 / (hz * (2 ** (1 / 24) - 2 ** (-1 / 24)));
}

/** True when the samples `from` to `to`, which measured as one pitch `hz`, are two or more close notes that beat. */
export function isBeatingCluster(signal: Float32Array, from: number, to: number, sampleRate: number, hz: number): boolean {
  const end = Math.min(to, from + Math.round(sampleRate * Math.max(0.5, 3 * semitoneBeatSeconds(hz))));
  const period = sampleRate / hz;
  const block = Math.max(1, Math.round(period * Math.max(1, Math.round((0.002 * sampleRate) / period))));
  const levels: number[] = [];
  for (let at = from; at + block <= end; at += block) {
    let energy = 0;
    for (let i = at; i < at + block; i += 1) energy += signal[i]! * signal[i]!;
    levels.push(energy / block);
  }
  if (countDips(levels) < 2) return false;
  // A repeated note also dips, but while its oscillator runs on, the spectrum stays on the measured pitch; two notes leave a
  // gap there. A repeated note that restarts the oscillator can pass as a cluster, which costs the verdict but gives no fault.
  let centre = 0;
  let side = 0;
  for (let cents = -150; cents <= 150; cents += 10) {
    const magnitude = toneMagnitude(signal, from, end, (hz * 2 ** (cents / 1200)) / sampleRate);
    if (Math.abs(cents) <= 15) centre = Math.max(centre, magnitude);
    else if (Math.abs(cents) >= 30) side = Math.max(side, magnitude);
  }
  return side > 1.3 * centre;
}

/** Times the level falls below half of its surroundings and recovers. */
function countDips(levels: number[]): number {
  let dips = 0;
  let high = levels[0] ?? 0;
  let low = high;
  let falling = false;
  for (const level of levels) {
    if (falling) {
      low = Math.min(low, level);
      if (level > 2 * low && level > 0.25 * high) {
        dips += 1;
        falling = false;
        high = level;
      }
    } else {
      high = Math.max(high, level);
      if (level < 0.5 * high) {
        falling = true;
        low = level;
      }
    }
  }
  return dips;
}
