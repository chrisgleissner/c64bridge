// The layers of a parallax scroller (analyze_motion): groups of rows that slide at different steady speeds. One vector for
// the whole picture cannot describe them, so each layer is compared with its own speed. Each row is compared exactly
// with the frame before under every horizontal shift, which is cheap, because a wrong shift fails within a few pixels.
import type { IndexedFrame } from "./motion.js";
import { rowRanges } from "./motionAreas.js";

/** Rows whose changes span fewer columns match many shifts by chance and say nothing about their speed. */
const MIN_COLUMNS = 16;
/** A row keeps a step in this share of its changes, and in at least MIN_CHANGES. */
const STEADY_SHARE = 0.8;
const MIN_CHANGES = 3;

/** A speed: `step` pixels to the right (negative: to the left) every `every` frames. */
export interface LayerSpeed { readonly step: number; readonly every: number }

export interface LayerReport {
  /** The layer with the most rows, faster than one step in two frames where there is one. */
  readonly main: LayerSpeed;
  /** Runs of rows with the same speed, in row order. */
  readonly runs: ReadonlyArray<LayerSpeed & { readonly rows: [number, number] }>;
  /** Step of the main layer per frame, null where no step fits. */
  readonly perFrame: Array<number | null>;
  /** A frame in which a layer took another step than its speed says; `rows` are its first and last row. */
  readonly uneven: Array<{ readonly frame: number; readonly step: number; readonly expected: number; readonly usual: number; readonly rows: [number, number] }>;
  /** Frames in which no layer shows its rows of the frame before. */
  readonly unmatched: number[];
  /** Rows that took another step than their layer. */
  readonly torn: Array<{ readonly frame: number; readonly rows: Array<[number, number]> }>;
}

/** The columns that changed so far, and per frame the shifts that explain the row, as bits. */
interface RowHistory { left: number; right: number; shifts: Int32Array }
interface Layer extends LayerSpeed { readonly rows: number[] }

export class RowShifts {
  private readonly rows = new Map<number, RowHistory>();
  /** Time of each frame; it skips the frames that the capture lost. */
  private readonly times: number[] = [];
  private readonly all: number;

  constructor(private readonly maxShift: number) {
    this.all = 2 ** (2 * maxShift + 1) - 1;
  }

  private bit(shift: number): number {
    return 1 << (shift + this.maxShift);
  }

  push(prev: IndexedFrame | undefined, frame: IndexedFrame, time: number): void {
    const index = this.times.push(time) - 1;
    if (!prev) return;
    const { width } = frame;
    for (let y = 0; y < frame.height; y += 1) {
      const cur = frame.pixels.subarray(y * width, (y + 1) * width);
      const old = prev.pixels.subarray(y * width, (y + 1) * width);
      let left = 0;
      let right = width - 1;
      while (left < width && cur[left] === old[left]) left += 1;
      let row = this.rows.get(y);
      if (left < width) {
        while (cur[right] === old[right]) right -= 1;
        if (!row) this.rows.set(y, row = { left, right, shifts: new Int32Array(0) });
        row.left = Math.min(row.left, left);
        row.right = Math.max(row.right, right);
      }
      if (!row) continue;
      if (index >= row.shifts.length) {
        const longer = new Int32Array(Math.max(64, 2 * index)).fill(this.all);
        longer.set(row.shifts);
        row.shifts = longer;
      }
      let bits = this.matching(old, cur, row.left, row.right, left === width);
      if (bits === 0) {
        // A flash of the border or another picture widened the columns beyond those that slide: start again with those of this frame.
        [row.left, row.right] = [left, right];
        bits = this.matching(old, cur, left, right, false);
      }
      row.shifts[index] = bits;
    }
  }

  /** Every shift that turns the columns `left` to `right` of `old` into those of `cur`, as bits; all of them for too few columns. */
  private matching(old: Uint8Array, cur: Uint8Array, left: number, right: number, same: boolean): number {
    if (right - left + 1 < MIN_COLUMNS + this.maxShift) return this.all;
    let bits = same ? this.bit(0) : 0;
    for (let shift = -this.maxShift; shift <= this.maxShift; shift += 1) {
      if (shift === 0) continue;
      let x = left + Math.max(shift, 0);
      const end = right + Math.min(shift, 0);
      while (x <= end && cur[x] === old[x - shift]) x += 1;
      if (x > end) bits |= this.bit(shift);
    }
    return bits;
  }

  /** The layers, when the rows move at two or more steady speeds. */
  report(): LayerReport | undefined {
    const layers = this.layers();
    if (layers.length < 2) return undefined;
    const main = layers.reduce((best, layer) => (Number(layer.every === 1) - Number(best.every === 1) || layer.rows.length - best.rows.length || Math.abs(best.step) - Math.abs(layer.step)) > 0 ? layer : best);
    const uneven: LayerReport["uneven"] = [];
    const lost = new Map<number, number>();
    const torn = new Map<number, number[]>();
    let perFrame: Array<number | null> = [];
    for (const layer of layers) {
      const steps = this.follow(layer, uneven, torn);
      steps.forEach((step, frame) => { if (step === null) lost.set(frame, (lost.get(frame) ?? 0) + 1); });
      if (layer === main) perFrame = steps;
    }
    const speeds = layers.flatMap(({ step, every, rows }) => rows.map((y) => ({ y, step, every }))).sort((a, b) => a.y - b.y);
    const runs: Array<LayerSpeed & { rows: [number, number] }> = [];
    for (const { y, step, every } of speeds) {
      const last = runs[runs.length - 1];
      if (last && last.step === step && last.every === every) last.rows[1] = y;
      else runs.push({ step, every, rows: [y, y] });
    }
    return {
      main: { step: main.step, every: main.every }, runs, perFrame,
      uneven: uneven.sort((a, b) => a.frame - b.frame || a.rows[0] - b.rows[0]),
      unmatched: [...lost].filter(([, count]) => count === layers.length).map(([frame]) => frame).sort((a, b) => a - b),
      torn: [...torn].sort((a, b) => a[0] - b[0]).map(([frame, rows]) => ({ frame, rows: rowRanges(rows.sort((a, b) => a - b)) })),
    };
  }

  /** The step of `layer` in every frame. Frames with another step than its speed go to `uneven`, rows with another one to `torn`. */
  private follow({ step, every, rows }: Layer, uneven: LayerReport["uneven"], torn: Map<number, number[]>): Array<number | null> {
    const steps: Array<number | null> = [0];
    // A layer that moves in every frame is due from the start, a slower one from its first step on.
    let moved = every === 1 ? this.times[0]! : undefined;
    for (let frame = 1; frame < this.times.length; frame += 1) {
      const time = this.times[frame]!;
      const expected = moved === undefined ? 0 : step * Math.floor((time - moved) / every);
      const taken = Math.abs(expected) > this.maxShift ? expected : this.stepOf(rows, frame, expected);
      steps.push(taken);
      if (taken === null || (taken === expected && taken !== 0)) moved = time;
      else if (taken !== 0) {
        if (moved !== undefined) uneven.push({ frame, step: taken, expected, usual: step, rows: [rows[0]!, rows[rows.length - 1]!] });
        moved = time;
      } else if (expected !== 0) {
        uneven.push({ frame, step: 0, expected, usual: step, rows: [rows[0]!, rows[rows.length - 1]!] });
        moved = time + 1 - every; // still due in the next frame
      }
      if (taken === null || Math.abs(taken) > this.maxShift) continue;
      for (const y of rows) {
        const shifts = this.rows.get(y)!.shifts[frame]!;
        // A row that no shift explains has new content, for example a sprite in front of it.
        if (shifts === 0 || shifts & this.bit(taken)) continue;
        if (!torn.has(frame)) torn.set(frame, []);
        torn.get(frame)!.push(y);
      }
    }
    return steps;
  }

  /** The step that explains the most rows, `expected` or no step when they explain as many; null when half of the rows match no step. */
  private stepOf(rows: readonly number[], frame: number, expected: number): number | null {
    const shifts = rows.map((y) => this.rows.get(y)!.shifts[frame]!);
    const known = shifts.filter((bits) => bits !== 0);
    if (2 * known.length < rows.length) return null;
    const explained = (step: number) => known.reduce((count, bits) => count + (bits & this.bit(step) ? 1 : 0), 0);
    let best = expected;
    let most = explained(expected);
    for (let size = 0; size <= this.maxShift && most < known.length; size += 1) {
      for (const step of size === 0 ? [0] : [-size, size]) {
        const count = explained(step);
        if (count > most) { most = count; best = step; }
      }
    }
    return best;
  }

  /** The rows with a steady speed, by speed. */
  private layers(): Layer[] {
    const steady = new Map<number, { steps: number[]; every: number }>();
    const votes = new Map<number, number>();
    for (const [y, { shifts }] of this.rows) {
      const counts = new Map<number, number>();
      const gaps = new Map<number, number>();
      let changes = 0;
      let last: number | undefined;
      for (let frame = 1; frame < this.times.length; frame += 1) {
        const bits = shifts[frame] ?? this.all;
        if (bits === 0 || bits & this.bit(0)) continue; // new content, no change, or too few columns
        const time = this.times[frame]!;
        if (last !== undefined) gaps.set(time - last, (gaps.get(time - last) ?? 0) + 1);
        last = time;
        if (time - this.times[frame - 1]! > 1) continue; // more than one step may lie behind a lost frame
        changes += 1;
        for (let step = -this.maxShift; step <= this.maxShift; step += 1) if (bits & this.bit(step)) counts.set(step, (counts.get(step) ?? 0) + 1);
      }
      const steps = [...counts].filter(([, count]) => count >= MIN_CHANGES && count >= STEADY_SHARE * changes).map(([step]) => step);
      if (steps.length === 0) continue;
      const every = [...gaps].reduce((best, gap) => (gap[1] > best[1] ? gap : best))[0];
      steady.set(y, { steps, every });
      for (const step of steps) votes.set(step, (votes.get(step) ?? 0) + 1);
    }
    // A repeating pattern matches several steps; the one that the most rows share is its speed, the smaller one when equal.
    const layers = new Map<string, Layer>();
    for (const y of [...steady.keys()].sort((a, b) => a - b)) {
      const { steps, every } = steady.get(y)!;
      const step = steps.reduce((best, other) => (votes.get(other)! - votes.get(best)! || Math.abs(best) - Math.abs(other)) > 0 ? other : best);
      const key = `${step}/${every}`;
      const layer = layers.get(key) ?? { step, every, rows: [] };
      layers.set(key, layer);
      layer.rows.push(y);
    }
    return [...layers.values()];
  }
}
