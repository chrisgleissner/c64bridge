/** Note starts and tempo of recorded audio. */
import { powerSpectrum } from "./spectrum.js";

/** Seconds between two spectra. */
const HOP_SEC = 0.01;
/** Closest note starts that are told apart. */
const MIN_GAP_SEC = 0.05;
/** A note start of the score and of the recording belong together within this time. */
const TOLERANCE_SEC = 0.02;
/** Playing speeds searched, relative to the score. */
const MIN_SPEED = 0.45;
const MAX_SPEED = 2.2;
/** First part of the recording that the search over all song positions uses. */
const SEARCH_SEC = 6;
const MIN_ONSETS = 5;
const MIN_MATCH = 0.7;
/** A speed other than the written one needs a better match, and one that much better than the written speed has. */
const MIN_OTHER_MATCH = 0.85;
const OTHER_ADVANTAGE = 0.15;

export type YieldToHost = () => Promise<void>;

/** Times (s) at which new sound energy appears: note starts, also of repeated notes and of notes under held ones. */
export async function detectOnsets(channels: readonly Float32Array[], sampleRate: number, pause: YieldToHost): Promise<number[]> {
  let size = 256;
  while (size * 1.5 < 0.046 * sampleRate) size *= 2;
  const hop = HOP_SEC * sampleRate;
  const length = channels[0]!.length;
  const count = Math.floor(length / hop) + 1;
  const bands = bandEdges(size, sampleRate);
  const rows: Float64Array[] = [];
  let peak = 0;
  for (let t = 0; t < count; t += 1) {
    if (t % 32 === 31) await pause();
    const row = new Float64Array(bands.length - 1);
    for (const channel of channels) {
      const power = powerSpectrum(channel, Math.round(t * hop - size / 2), size);
      for (let b = 0; b < row.length; b += 1) {
        let best = 0;
        for (let k = bands[b]!; k < bands[b + 1]!; k += 1) best = Math.max(best, power[k]!);
        row[b] = Math.max(row[b]!, Math.sqrt(best));
      }
    }
    for (const value of row) peak = Math.max(peak, value);
    rows.push(row);
  }
  if (peak <= 0) return [];
  for (const row of rows) for (let b = 0; b < row.length; b += 1) row[b] = Math.log10(1 + (300 * row[b]!) / peak);
  const newEnergy = (now: Float64Array, before: Float64Array) => {
    let sum = 0;
    for (let b = 0; b < now.length; b += 1) {
      // The neighbouring bands hide vibrato, which only moves energy to the next band.
      const old = Math.max(before[b]!, before[b - 1] ?? 0, before[b + 1] ?? 0);
      if (now[b]! > old) sum += now[b]! - old;
    }
    return sum / now.length;
  };
  const flux = new Float64Array(count);
  const silent = new Float64Array(bands.length - 1);
  for (let t = 0; t < count; t += 1) {
    flux[t] = newEnergy(rows[t]!, rows[t - 2] ?? silent);
  }
  const floor = Math.max(0.015, 0.06 * [...flux].sort((a, b) => a - b)[Math.floor(0.97 * (count - 1))]!);
  /** Power of the 30 ms from a sample position. */
  const level = (from: number) => {
    let sum = 0;
    for (const channel of channels) {
      for (let i = Math.max(0, Math.round(from)); i < Math.min(length, from + 0.03 * sampleRate); i += 1) sum += channel[i]! * channel[i]!;
    }
    return sum;
  };
  const onsets: number[] = [];
  for (let t = 0; t < count; t += 1) {
    const value = flux[t]!;
    const around: number[] = [];
    let highest = true;
    for (let d = -12; d <= 12; d += 1) {
      const other = flux[t + d];
      if (other === undefined) continue;
      around.push(other);
      if (Math.abs(d) <= 3 && (other > value || (other === value && d < 0))) highest = false;
    }
    if (!highest || value < floor + 2 * median(around)) continue;
    // The abrupt end of a note also spreads energy for a moment. A start leaves a level or a pitch that was not there before.
    const later = Math.min(count - 1, t + 3);
    if (level(t * hop + 0.01 * sampleRate) < 0.8 * level(t * hop - 0.04 * sampleRate) && newEnergy(rows[later]!, rows[t - 3] ?? silent) < floor) continue;
    const time = t * HOP_SEC;
    if (onsets.length === 0 || time - onsets[onsets.length - 1]! >= MIN_GAP_SEC) onsets.push(time);
  }
  return onsets;
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

/** Bin limits: single bins at the bottom, quarter tones above. */
function bandEdges(size: number, sampleRate: number): number[] {
  const last = Math.min(size / 2, Math.floor((8000 * size) / sampleRate));
  const edges = [2];
  while (edges[edges.length - 1]! < last) edges.push(Math.max(edges[edges.length - 1]! + 1, Math.round(edges[edges.length - 1]! * 2 ** (1 / 24))));
  return edges;
}

/** Notes per minute from the usual distance of note starts; null without a clear pulse. */
export function noteRate(onsets: readonly number[]): number | null {
  const gaps = onsets.slice(1).map((time, i) => time - onsets[i]!).filter((gap) => gap >= 0.08 && gap <= 2).sort((a, b) => a - b);
  if (gaps.length < 2) return null;
  const middle = gaps[Math.floor(gaps.length / 2)]!;
  const near = gaps.filter((gap) => Math.abs(gap - middle) <= 0.15 * middle);
  if (near.length < 0.5 * gaps.length) return null;
  return 60 / (near.reduce((sum, gap) => sum + gap, 0) / near.length);
}

/**
 * Playing speed of the recording relative to the score (1 = as written), or null when the note starts do not settle it.
 * The recording may start anywhere in the song. `expected` holds the note starts of one pass of `songSeconds`.
 */
export async function matchSpeed(
  onsets: readonly number[], expected: readonly number[], songSeconds: number, pause: YieldToHost,
): Promise<number | null> {
  if (onsets.length < MIN_ONSETS || expected.length === 0 || !(songSeconds > 0)) return null;
  const head = onsets.filter((time) => time <= onsets[0]! + SEARCH_SEC);
  if (head.length < MIN_ONSETS) return null;
  const span = (onsets[onsets.length - 1]! - onsets[0]!) * MAX_SPEED;
  const starts: number[] = [];
  for (let pass = 0; pass * songSeconds <= songSeconds + span + 1; pass += 1) {
    for (const time of expected) {
      const at = pass * songSeconds + time;
      if (starts.length === 0 || at - starts[starts.length - 1]! >= TOLERANCE_SEC) starts.push(at);
    }
  }
  const step = TOLERANCE_SEC / 4;
  const cells = Math.ceil((starts[starts.length - 1]! + 1) / step);
  /** Distance (in cells) from each point of the score to the nearest note start, up to 9. */
  const distance = new Uint8Array(cells).fill(255);
  const before = new Int32Array(cells + 1);
  for (const time of starts) {
    const cell = Math.round(time / step);
    before[cell + 1]! += 1;
    for (let d = -9; d <= 9; d += 1) {
      if (cell + d >= 0 && cell + d < cells) distance[cell + d] = Math.min(distance[cell + d]!, Math.abs(d));
    }
  }
  for (let i = 1; i <= cells; i += 1) before[i]! += before[i - 1]!;

  const speeds: number[] = [];
  for (let speed = MIN_SPEED; speed <= MAX_SPEED; speed *= 1.003) speeds.push(speed);
  const best = new Float64Array(speeds.length);
  const at = new Float64Array(speeds.length);
  const anchors = head.slice(0, 3);
  const positions = starts.filter((time) => time < songSeconds);
  let work = 0;
  for (const position of positions) {
    for (const anchor of anchors) {
      if (++work % 40 === 0) await pause();
      for (let s = 0; s < speeds.length; s += 1) {
        const speed = speeds[s]!;
        const origin = position - anchor * speed;
        const near = (TOLERANCE_SEC * speed) / step;
        let hits = 0;
        for (const time of head) {
          const away = distance[Math.round((origin + time * speed) / step)];
          if (away !== undefined && away <= near) hits += 1;
        }
        if (2 * hits <= best[s]! * head.length) continue;
        const low = Math.max(0, Math.round((origin + head[0]! * speed) / step) - 4);
        const high = Math.min(cells, Math.round((origin + head[head.length - 1]! * speed) / step) + 5);
        const match = (2 * hits) / (head.length + before[high]! - before[low]!);
        if (match > best[s]!) {
          best[s] = match;
          at[s] = origin;
        }
      }
    }
  }
  let top = 0;
  let written = -1;
  for (let s = 0; s < speeds.length; s += 1) {
    if (best[s]! > best[top]!) top = s;
    if (Math.abs(speeds[s]! - 1) <= 0.03 && (written < 0 || best[s]! > best[written]!)) written = s;
  }
  // The written speed wins unless another one fits clearly better.
  const chosen = best[written]! >= best[top]! - OTHER_ADVANTAGE ? written : top;
  if (best[chosen]! < (chosen === written ? MIN_MATCH : MIN_OTHER_MATCH)) return null;
  if (chosen !== written && best.some((match, s) => match >= best[top]! - 0.05 && Math.abs(speeds[s]! / speeds[top]! - 1) > 0.05)) return null;
  return refine(onsets, starts, speeds[chosen]!, at[chosen]!);
}

/** Least-squares speed over all matched note starts, widening from the searched part to the whole recording. */
function refine(onsets: readonly number[], starts: readonly number[], speed: number, origin: number): number {
  for (let until = SEARCH_SEC; ; until *= 1.6) {
    const pairs: Array<[number, number]> = [];
    let j = 0;
    for (const time of onsets) {
      if (time > onsets[0]! + until) break;
      const target = origin + time * speed;
      while (j + 1 < starts.length && Math.abs(starts[j + 1]! - target) <= Math.abs(starts[j]! - target)) j += 1;
      if (Math.abs(starts[j]! - target) <= 1.5 * TOLERANCE_SEC) pairs.push([time, starts[j]!]);
    }
    if (pairs.length >= 3) {
      const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / pairs.length;
      const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / pairs.length;
      const slope = pairs.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0) / pairs.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
      if (Number.isFinite(slope) && Math.abs(slope / speed - 1) < 0.02) {
        speed = slope;
        origin = meanY - slope * meanX;
      }
    }
    if (until >= onsets[onsets.length - 1]! - onsets[0]!) return speed;
  }
}
