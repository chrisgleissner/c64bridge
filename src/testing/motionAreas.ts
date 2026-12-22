// Which rows of a captured frame sequence stay the same, and how the others change (analyze_motion). A line that
// flickers returns to pictures it showed before; a scroller slides by the same step with every change.
import type { IndexedFrame } from "./motion.js";

/** Different pictures of a row that are counted. */
const MAX_PICTURES = 16;
/** Rows with at most this many different pictures flicker or cycle. */
const FEW_PICTURES = 4;
/** Other rows inside a scroller, for example between two text lines, do not split it. */
const SCROLL_GAP = 8;
const MAX_STEP = 8;
/** A row scrolls when it slides by one step in this share of its changes, and in at least three. */
const SCROLL_SHARE = 0.8;
const SCROLL_MIN_CHANGES = 3;

export interface ChangeArea {
  /** First and last row, and first and last column that changed. */
  readonly rows: [number, number];
  readonly columns: [number, number];
  /** Frames between two changes, "once" (one change, or one odd frame), or "irregular". */
  readonly every: number | "once" | "irregular";
  /** Number of frames that differ from the frame before. */
  readonly changes: number;
  /** For "once": the frame that changed. */
  readonly frame?: number;
  /** Pixels that the rows slide to the right with each change (negative: to the left), when it is the same step nearly every time. */
  readonly moves?: number;
  /** Number of different pictures of a row that does not slide, when it is at most MAX_PICTURES. */
  readonly pictures?: number;
}

export interface AreaReport {
  readonly still: Array<[number, number]>;
  readonly changing: ChangeArea[];
}

export function rowRanges(rows: readonly number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const y of rows) {
    const last = ranges[ranges.length - 1];
    if (last && y === last[1] + 1) last[1] = y;
    else ranges.push([y, y]);
  }
  return ranges;
}

interface RowHistory {
  /** Index of each frame whose row differs from the frame before. */
  readonly changed: number[];
  /** Different pictures of the row, until there are more than MAX_PICTURES. */
  readonly pictures: Set<string>;
  /** How often the row slid by each step. */
  readonly steps: Map<number, number>;
  left: number;
  right: number;
}

/** Collects the changes of every row, frame by frame. */
export class RowActivity {
  private readonly rows = new Map<number, RowHistory>();
  private readonly times: number[] = [];
  private height = 0;

  /** `time` is the frame number, which skips the frames that the capture lost. */
  push(prev: IndexedFrame | undefined, frame: IndexedFrame, time: number): void {
    const index = this.times.push(time) - 1;
    this.height = frame.height;
    if (!prev) return;
    const { width } = frame;
    for (let y = 0; y < frame.height; y += 1) {
      const from = y * width;
      let left = 0;
      while (left < width && prev.pixels[from + left] === frame.pixels[from + left]) left += 1;
      if (left === width) continue;
      let right = width - 1;
      while (prev.pixels[from + right] === frame.pixels[from + right]) right -= 1;
      let row = this.rows.get(y);
      if (!row) this.rows.set(y, row = { changed: [], pictures: new Set([rowKey(prev, y)]), steps: new Map(), left, right });
      row.changed.push(index);
      row.left = Math.min(row.left, left);
      row.right = Math.max(row.right, right);
      if (row.pictures.size <= MAX_PICTURES) row.pictures.add(rowKey(frame, y));
      const step = slide(prev.pixels.subarray(from, from + width), frame.pixels.subarray(from, from + width), left, right);
      if (step !== 0) row.steps.set(step, (row.steps.get(step) ?? 0) + 1);
    }
  }

  isStill(y: number): boolean {
    return !this.rows.has(y);
  }

  report(): AreaReport {
    const still: number[] = [];
    const groups: Array<{ first: number; last: number; few: boolean; moves?: number; every: ChangeArea["every"]; rows: RowHistory[] }> = [];
    let scroller: (typeof groups)[number] | undefined;
    for (let y = 0; y < this.height; y += 1) {
      const row = this.rows.get(y);
      if (!row) { still.push(y); continue; }
      const moves = usualStep(row);
      const few = moves === undefined && row.pictures.size <= FEW_PICTURES;
      const { every } = this.rhythm(row.changed, row.pictures.size);
      const last = groups[groups.length - 1];
      const joined = moves !== undefined
        ? (scroller?.moves === moves && y - scroller.last <= SCROLL_GAP + 1 ? scroller : undefined)
        : last && last.moves === undefined && last.few === few && y === last.last + 1 && (!few || every === last.every) ? last : undefined;
      const group = joined ?? { first: y, last: y, few, ...(moves !== undefined ? { moves } : {}), every, rows: [] };
      if (!joined) groups.push(group);
      group.last = y;
      group.rows.push(row);
      if (moves !== undefined) scroller = group;
    }
    // Still rows inside a scroller belong to it, so they are not listed twice.
    const outside = still.filter((y) => !groups.some((group) => y > group.first && y < group.last));
    return {
      still: rowRanges(outside),
      changing: groups.map(({ first, last, moves, rows }) => {
        const changed = [...new Set(rows.flatMap((row) => row.changed))].sort((a, b) => a - b);
        const pictures = Math.max(...rows.map((row) => row.pictures.size));
        return {
          rows: [first, last], columns: [Math.min(...rows.map((row) => row.left)), Math.max(...rows.map((row) => row.right))],
          ...this.rhythm(changed, pictures), ...(moves !== undefined ? { moves } : pictures <= MAX_PICTURES ? { pictures } : {}),
        };
      }),
    };
  }

  private rhythm(changed: readonly number[], pictures: number): Pick<ChangeArea, "every" | "changes" | "frame"> {
    const changes = changed.length;
    const times = changed.map((index) => this.times[index]!);
    const frame = changed[0]!;
    // Two changes in a row are one odd frame between two equal ones.
    if (changes === 1 || (changes === 2 && pictures === 2 && changed[1] === frame + 1 && this.times.length > 3)) return { every: "once", changes, frame };
    const step = times[1]! - times[0]!;
    const regular = times.every((time, i) => i === 0 || time - times[i - 1]! === step)
      && times[0]! - this.times[0]! <= step && this.times[this.times.length - 1]! - times[changes - 1]! < step;
    return { every: regular ? step : "irregular", changes };
  }
}

function usualStep({ steps, changed }: RowHistory): number | undefined {
  for (const [step, count] of steps) if (count >= SCROLL_MIN_CHANGES && count >= SCROLL_SHARE * changed.length) return step;
  return undefined;
}

/**
 * The step, at most MAX_STEP pixels, by which a row slid; 0 when it did not slide. Only the columns `left` to `right`,
 * which changed, and those that they slide to are compared, because a still border farther away does not slide. The
 * pixels that enter or leave at the two edges may differ.
 */
function slide(prev: Uint8Array, cur: Uint8Array, left: number, right: number): number {
  const width = cur.length;
  const differing = (step: number, limit: number): number => {
    let count = 0;
    for (let x = Math.max(left - Math.abs(step), step, 0); x <= Math.min(right + Math.abs(step), width - 1 + step, width - 1) && count <= limit; x += 1) if (cur[x] !== prev[x - step]) count += 1;
    return count;
  };
  const still = differing(0, width);
  let best = 0;
  let fewest = Infinity;
  for (let size = 1; size <= MAX_STEP; size += 1) {
    for (const step of [-size, size]) {
      const count = differing(step, Math.min(fewest, still));
      if (count < fewest && count < still && count <= 2 * size + still / 4) { fewest = count; best = step; }
    }
  }
  return best;
}

function rowKey(frame: IndexedFrame, y: number): string {
  return Buffer.from(frame.pixels.buffer, frame.pixels.byteOffset + y * frame.width, frame.width).toString("latin1");
}
