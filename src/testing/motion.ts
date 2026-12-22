// Pure motion analysis of a captured frame sequence (roadmap T12 part 2, analyze_motion). It reads palette-indexed
// frames one at a time, so a 2000 frame sequence never has to be held in memory. No file or device access here.
import { VIC_PALETTE } from "../vicBitmap.js";
import { ToolValidationError } from "../tools/errors.js";
import { RowActivity, rowRanges, type AreaReport } from "./motionAreas.js";
import { RowShifts, type LayerReport } from "./motionLayers.js";

export interface IndexedFrame {
  readonly width: number;
  readonly height: number;
  /** One palette index (0..15) per pixel, row-major. */
  readonly pixels: Uint8Array;
}

export interface SpriteRegion {
  readonly name?: string;
  /** Pixel rectangle of the frame in which the sprite appears. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Palette index of the sprite; the sprite is visible when the rectangle holds at least one pixel of it. */
  readonly color: number;
}

export interface MotionOptions {
  readonly sprites?: readonly SpriteRegion[];
  /** Estimate the scroll vector per frame, judder and tearing rows. */
  readonly scroll?: boolean;
  /** Largest scroll step per frame searched, in pixels (default 8). */
  readonly maxShift?: number;
  /** Analyse only this part of the frame: x, y, width, height. Rows and columns are still reported for the whole frame. */
  readonly region?: Box;
  /** Frames the video stream lost after each captured frame (from sequence.json). */
  readonly streamGaps?: ReadonlyArray<{ readonly afterIndex: number; readonly missing: number }>;
}

export interface JudderFrame {
  readonly frame: number;
  readonly step: [number, number];
  readonly expected: [number, number];
  /** stall: the picture did not move; skip: it moved a multiple of the usual step; irregular: any other step. */
  readonly kind: "stall" | "skip" | "irregular";
  /** First and last row of the layer, when the rows move at different speeds. */
  readonly rows?: [number, number];
}

export interface MotionReport {
  readonly frames: number;
  readonly width: number;
  readonly height: number;
  /** Frames identical to the previous captured frame. */
  readonly duplicateFrames: number[];
  readonly changedPixels: { readonly min: number; readonly max: number; readonly mean: number; readonly perFrame: number[] };
  readonly scroll?: {
    /** Most common non-zero step per frame; null when the picture never moved coherently. */
    readonly vector: [number, number] | null;
    /** Step per frame; null where the picture changed without a coherent shift (scene change). */
    readonly perFrame: Array<[number, number] | null>;
    readonly judderFrames: JudderFrame[];
    readonly unmatchedFrames: number[];
  };
  /** Rows that move with a step of their own, as in a parallax split; `every`: frames between two steps, when it is not 1. */
  readonly bands?: Array<{ readonly rows: [number, number]; readonly vector: [number, number]; readonly every?: number }>;
  /** Rows that never change, and how the others change. */
  readonly areas: AreaReport;
  readonly tearing?: Array<{ readonly frame: number; readonly rows: Array<[number, number]> }>;
  readonly sprites?: Array<{
    readonly name: string; readonly visibleFrames: number; readonly percent: number;
    readonly hiddenFrames: number[]; readonly toggles: number; readonly visible: boolean[];
  }>;
}

const SCROLL_ACCEPT = 0.02;
const SCROLL_REJECT = 0.5;
const TORN_ROW_MISMATCH = 0.125;
const ROW_MATCH = 0.02;
/** A step that a row takes in this share of the frames, and in at least BAND_MIN_FRAMES, is its own speed. */
const BAND_SHARE = 0.8;
const BAND_MIN_FRAMES = 3;
/** Rows of a band that do not show its step, for example empty ones, do not split it. */
const BAND_GAP = 8;

function countChanged(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) n += 1;
  return n;
}

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The rectangle around every pixel that differs, or null when none does. */
function changedBox(a: IndexedFrame, b: IndexedFrame): Box | null {
  let left = b.width, right = -1, top = b.height, bottom = -1;
  for (let y = 0; y < b.height; y += 1) {
    for (let x = 0; x < b.width; x += 1) {
      if (a.pixels[y * b.width + x] === b.pixels[y * b.width + x]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** The box with `margin` pixels more on each side, as far as the frame reaches. */
function grown(box: Box, margin: number, frame: IndexedFrame): Box {
  const x = Math.max(0, box.x - margin), y = Math.max(0, box.y - margin);
  return { x, y, width: Math.min(frame.width, box.x + box.width + margin) - x, height: Math.min(frame.height, box.y + box.height + margin) - y };
}

function crop(frame: IndexedFrame, box: Box): IndexedFrame {
  const pixels = new Uint8Array(box.width * box.height);
  for (let y = 0; y < box.height; y += 1) {
    const from = (box.y + y) * frame.width + box.x;
    pixels.set(frame.pixels.subarray(from, from + box.width), y * box.width);
  }
  return { width: box.width, height: box.height, pixels };
}

/** Mismatch rate of `cur` against `prev` moved by (dx, dy), on every `stride` pixel of the overlap; 1 when no overlap. */
function shiftMismatch(prev: IndexedFrame, cur: IndexedFrame, dx: number, dy: number, stride: number, limit: number): number {
  const { width: w, height: h } = cur;
  const x0 = Math.max(0, dx), x1 = Math.min(w, w + dx);
  const y0 = Math.max(0, dy), y1 = Math.min(h, h + dy);
  if (x1 <= x0 || y1 <= y0) return 1;
  let bad = 0, total = 0;
  const cols = Math.ceil((x1 - x0) / stride), rows = Math.ceil((y1 - y0) / stride);
  const cap = Math.floor(limit * cols * rows);
  for (let y = y0; y < y1; y += stride) {
    const c = y * w, p = (y - dy) * w - dx;
    for (let x = x0; x < x1; x += stride) {
      if (cur.pixels[c + x] !== prev.pixels[p + x]) { bad += 1; if (bad > cap) return 1; }
      total += 1;
    }
  }
  return bad / total;
}

function hintBeatsNeighbours(prev: IndexedFrame, cur: IndexedFrame, hint: readonly [number, number], hintMismatch: number): boolean {
  const [hx, hy] = hint;
  const others: Array<[number, number]> = [[0, 0], [hx + 1, hy], [hx - 1, hy], [hx, hy + 1], [hx, hy - 1], [2 * hx, 2 * hy]];
  for (const [dx, dy] of others) {
    if (dx === hx && dy === hy) continue;
    // A rate above the limit comes back as 1, which is also worse than the hint.
    if (shiftMismatch(prev, cur, dx, dy, 1, hintMismatch) <= hintMismatch) return false;
  }
  return true;
}

/**
 * Shift (dx, dy) such that cur(x, y) = prev(x - dx, y - dy) holds best. The previous step is tried first; when it
 * matches, no search is made. Ties resolve to the smaller shift.
 */
export function estimateShift(prev: IndexedFrame, cur: IndexedFrame, hint: readonly [number, number] | null, maxShift = 8): { vector: [number, number]; mismatch: number } {
  if (hint) {
    const m = shiftMismatch(prev, cur, hint[0], hint[1], 1, SCROLL_ACCEPT);
    // The previous step is kept only when it scores strictly better than no shift, one pixel more or less along
    // either axis, and twice the step. A small moving area on a flat frame matches several of these equally well.
    if (m <= SCROLL_ACCEPT && hintBeatsNeighbours(prev, cur, hint, m)) return { vector: [hint[0], hint[1]], mismatch: m };
  }
  const candidates: Array<[number, number]> = [];
  for (let dy = -maxShift; dy <= maxShift; dy += 1) for (let dx = -maxShift; dx <= maxShift; dx += 1) candidates.push([dx, dy]);
  candidates.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]) || a[1] - b[1] || a[0] - b[0]);
  let best: [number, number] = [0, 0];
  let bestRate = 1;
  for (const [dx, dy] of candidates) {
    const m = shiftMismatch(prev, cur, dx, dy, 2, bestRate);
    if (m < bestRate) { bestRate = m; best = [dx, dy]; if (m === 0) break; }
  }
  // Re-measure the winner at full resolution so that the reported rate is not a sampling artefact.
  return { vector: best, mismatch: shiftMismatch(prev, cur, best[0], best[1], 1, 1) };
}

/** Rows of `cur` that do not follow the frame's shift but match `prev` under another horizontal shift. */
export function tornRows(prev: IndexedFrame, cur: IndexedFrame, vector: readonly [number, number], maxShift = 8): Array<[number, number]> {
  return rowRanges([...rowShifts(prev, cur, vector, maxShift).keys()]);
}

/** As tornRows: for each such row all horizontal shifts that match, the smallest first. A repeating pattern matches several. */
function rowShifts(prev: IndexedFrame, cur: IndexedFrame, vector: readonly [number, number], maxShift: number): Map<number, number[]> {
  const { width: w, height: h } = cur;
  const [dx, dy] = vector;
  const rowRate = (y: number, sx: number): number => {
    const py = y - dy;
    if (py < 0 || py >= h) return -1;
    const x0 = Math.max(0, sx), x1 = Math.min(w, w + sx);
    if (x1 <= x0) return -1;
    let bad = 0;
    for (let x = x0; x < x1; x += 1) if (cur.pixels[y * w + x] !== prev.pixels[py * w + x - sx]) bad += 1;
    return bad / (x1 - x0);
  };
  const others = Array.from({ length: 2 * maxShift + 1 }, (_, i) => i - maxShift).filter((s) => s !== dx).sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
  const rows = new Map<number, number[]>();
  for (let y = 0; y < h; y += 1) {
    if (rowRate(y, dx) < TORN_ROW_MISMATCH) continue;
    const matching = others.filter((s) => { const rate = rowRate(y, s); return rate >= 0 && rate <= ROW_MATCH; });
    if (matching.length > 0) rows.set(y, matching);
  }
  return rows;
}

function judderKind(step: readonly [number, number], usual: readonly [number, number]): JudderFrame["kind"] {
  if (step[0] === 0 && step[1] === 0) return "stall";
  const multiple = usual[0] * step[1] === usual[1] * step[0] && (usual[0] !== 0 ? step[0] / usual[0] : step[1] / usual[1]) > 1;
  return multiple ? "skip" : "irregular";
}

/** Incremental analysis: `push` each frame in order, then `finish`. */
export class MotionAnalyzer {
  private prev: IndexedFrame | undefined;
  private index = 0;
  private width = 0;
  private height = 0;
  private hint: [number, number] | null = null;
  private readonly duplicates: number[] = [];
  private readonly changed: number[] = [];
  private readonly shifts: Array<[number, number] | null> = [];
  private readonly unmatched: number[] = [];
  private readonly activity = new RowActivity();
  private readonly rowShifts: RowShifts | undefined;
  /** Frame number of the last frame, counting those that the stream lost. */
  private time = 0;
  /** Rows that did not follow the shift of their frame, with the shifts they match. */
  private readonly strays: Array<{ frame: number; rows: Map<number, number[]> }> = [];
  /** Changed frames with a measured shift. */
  private measured = 0;
  private readonly spriteVisible: boolean[][];
  private readonly gapAfter = new Map<number, number>();

  constructor(private readonly options: MotionOptions = {}) {
    this.spriteVisible = (options.sprites ?? []).map(() => []);
    if (options.scroll) this.rowShifts = new RowShifts(options.maxShift ?? 8);
    for (const gap of options.streamGaps ?? []) this.gapAfter.set(gap.afterIndex, gap.missing);
  }

  push(whole: IndexedFrame): void {
    const { region } = this.options;
    if (this.index === 0) {
      this.width = whole.width;
      this.height = whole.height;
      if (region && (region.x + region.width > whole.width || region.y + region.height > whole.height)) {
        throw new ToolValidationError(`region reaches outside the ${whole.width}x${whole.height} frame.`, { path: "$.region" });
      }
    } else if (whole.width !== this.width || whole.height !== this.height) throw new ToolValidationError(`Frame ${this.index} is ${whole.width}x${whole.height}, expected ${this.width}x${this.height}.`, { path: "$.sequenceDir" });
    this.countSprites(whole);
    const frame = region ? crop(whole, region) : whole;
    const prev = this.prev;
    if (this.index > 0) this.time += 1 + (this.gapAfter.get(this.index - 1) ?? 0);
    this.activity.push(prev, frame, this.time);
    this.rowShifts?.push(prev, frame, this.time);
    if (prev) {
      const changed = countChanged(prev.pixels, frame.pixels);
      this.changed.push(changed);
      if (changed === 0) {
        this.duplicates.push(this.index);
        this.shifts.push([0, 0]);
      } else if (this.options.scroll) {
        // The shift is searched where something changed: over the whole frame, the still border and the rest of the
        // screen would outweigh a scroller of one text row. The margin keeps every changed pixel in the comparison.
        const maxShift = this.options.maxShift ?? 8;
        const area = grown(changedBox(prev, frame)!, maxShift, frame);
        const { vector } = estimateShift(crop(prev, area), crop(frame, area), this.hint, maxShift);
        const mismatch = shiftMismatch(prev, frame, vector[0], vector[1], 1, 1);
        if (mismatch > SCROLL_REJECT) {
          this.shifts.push(null);
          this.unmatched.push(this.index);
        } else {
          this.shifts.push(vector);
          if (vector[0] !== 0 || vector[1] !== 0) this.hint = vector;
          this.measured += 1;
          if (mismatch > 0) {
            const rows = rowShifts(prev, frame, vector, maxShift);
            if (rows.size > 0) this.strays.push({ frame: this.index, rows });
          }
        }
      }
    } else {
      this.changed.push(0);
      this.shifts.push([0, 0]);
    }
    this.prev = frame;
    this.index += 1;
  }

  private countSprites(frame: IndexedFrame): void {
    (this.options.sprites ?? []).forEach((s, i) => {
      let seen = false;
      for (let y = Math.max(0, s.y); y < Math.min(frame.height, s.y + s.height) && !seen; y += 1) {
        for (let x = Math.max(0, s.x); x < Math.min(frame.width, s.x + s.width); x += 1) {
          if (frame.pixels[y * frame.width + x] === s.color) { seen = true; break; }
        }
      }
      this.spriteVisible[i]!.push(seen);
    });
  }

  finish(): MotionReport {
    const n = this.index;
    const changed = this.changed;
    const tail = changed.slice(1);
    const report: MotionReport = {
      frames: n, width: this.width, height: this.height, duplicateFrames: this.duplicates,
      changedPixels: {
        min: tail.length ? Math.min(...tail) : 0, max: tail.length ? Math.max(...tail) : 0,
        mean: tail.length ? Math.round(tail.reduce((a, b) => a + b, 0) / tail.length) : 0, perFrame: changed,
      },
      areas: this.areaReport(),
      ...(this.options.scroll ? this.shiftReport() : {}),
      ...(this.options.sprites ? {
        sprites: this.options.sprites.map((s, i) => {
          const visible = this.spriteVisible[i]!;
          const hidden = visible.flatMap((v, f) => (v ? [] : [f]));
          let toggles = 0;
          for (let f = 1; f < visible.length; f += 1) if (visible[f] !== visible[f - 1]) toggles += 1;
          return {
            name: s.name ?? `sprite${i}`, visibleFrames: visible.length - hidden.length,
            percent: visible.length ? Math.round((1000 * (visible.length - hidden.length)) / visible.length) / 10 : 0,
            hiddenFrames: hidden, toggles, visible,
          };
        }),
      } : {}),
    };
    return report;
  }

  private areaReport(): AreaReport {
    const { still, changing } = this.activity.report();
    const x = this.options.region?.x ?? 0;
    return {
      still: still.map((rows) => this.onFrame(rows)),
      changing: changing.map((area) => ({ ...area, rows: this.onFrame(area.rows), columns: [area.columns[0] + x, area.columns[1] + x] })),
    };
  }

  /** Rows of the analysed region as rows of the frame. */
  private onFrame([first, last]: [number, number]): [number, number] {
    const y = this.options.region?.y ?? 0;
    return [first + y, last + y];
  }

  private shiftReport(): Pick<MotionReport, "scroll" | "bands" | "tearing"> {
    const layers = this.rowShifts?.report();
    if (layers) return this.layerReport(layers);
    const scroll = this.scrollReport();
    const speeds = this.bandSpeeds();
    const tearing = this.strays.flatMap(({ frame, rows }) => {
      // A row that never changes is still, not torn, and a row that takes the step of its band is in place.
      const torn = [...rows].filter(([y, shifts]) => !this.activity.isStill(y) && !(speeds.has(y) && shifts.includes(speeds.get(y)!))).map(([y]) => y);
      return torn.length > 0 ? [{ frame, rows: rowRanges(torn).map((range) => this.onFrame(range)) }] : [];
    });
    const bands: Array<{ rows: [number, number]; vector: [number, number] }> = [];
    for (const [y, step] of speeds) {
      const last = bands[bands.length - 1];
      if (last && last.rows[1] === y - 1 && last.vector[0] === step) last.rows[1] = y;
      else bands.push({ rows: [y, y], vector: [step, scroll!.vector?.[1] ?? 0] });
    }
    return { scroll, bands: bands.map((band) => ({ ...band, rows: this.onFrame(band.rows) })), tearing };
  }

  /** Layers with different speeds: judder and tearing are measured against the speed of each layer. */
  private layerReport({ main, runs, perFrame, uneven, unmatched, torn }: LayerReport): Pick<MotionReport, "scroll" | "bands" | "tearing"> {
    return {
      scroll: {
        vector: [main.step, 0],
        perFrame: perFrame.map((step) => (step === null ? null : [step, 0])),
        judderFrames: uneven.map(({ frame, step, expected, usual, rows }) => ({
          frame, step: [step, 0], expected: [expected, 0], kind: judderKind([step, 0], [usual, 0]), rows: this.onFrame(rows),
        })),
        unmatchedFrames: unmatched,
      },
      bands: runs.filter(({ step, every }) => step !== main.step || every !== main.every)
        .map(({ step, every, rows }) => ({ rows: this.onFrame(rows), vector: [step, 0], ...(every !== 1 ? { every } : {}) })),
      tearing: torn.map(({ frame, rows }) => ({ frame, rows: rows.map((range) => this.onFrame(range)) })),
    };
  }

  /** The horizontal step of every row that keeps a step of its own, in row order. */
  private bandSpeeds(): Map<number, number> {
    const counts = new Map<number, Map<number, number>>();
    for (const { rows } of this.strays) {
      for (const [y, shifts] of rows) {
        if (this.activity.isStill(y)) continue;
        const row = counts.get(y) ?? new Map<number, number>();
        counts.set(y, row);
        for (const shift of shifts) row.set(shift, (row.get(shift) ?? 0) + 1);
      }
    }
    // A repeating pattern matches several steps; the one that most rows share is their speed, the smaller one when equal.
    const usual = new Map<number, number[]>();
    const votes = new Map<number, number>();
    for (const [y, row] of counts) {
      const steps = [...row].filter(([, count]) => count >= BAND_MIN_FRAMES && count >= BAND_SHARE * this.measured).map(([step]) => step);
      if (steps.length > 0) usual.set(y, steps);
      for (const step of steps) votes.set(step, (votes.get(step) ?? 0) + 1);
    }
    const speeds = new Map<number, number>();
    let last: number | undefined;
    for (const y of [...usual.keys()].sort((a, b) => a - b)) {
      const step = usual.get(y)!.reduce((best, other) => (votes.get(other)! - votes.get(best)! || Math.abs(best) - Math.abs(other)) > 0 ? other : best);
      if (last !== undefined && y - last <= BAND_GAP + 1 && speeds.get(last) === step) for (let gap = last + 1; gap < y; gap += 1) speeds.set(gap, step);
      speeds.set(y, step);
      last = y;
    }
    return speeds;
  }

  private scrollReport(): NonNullable<MotionReport["scroll"]> {
    const counts = new Map<string, number>();
    this.shifts.forEach((v, i) => {
      if (i === 0 || !v || (v[0] === 0 && v[1] === 0) || this.gapAfter.has(i - 1)) return;
      const key = `${v[0]},${v[1]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    let ref: [number, number] | null = null;
    let top = 0;
    for (const [key, count] of counts) {
      if (count > top) { top = count; ref = key.split(",").map(Number) as [number, number]; }
    }
    const judder: JudderFrame[] = [];
    if (ref) {
      for (let i = 1; i < this.shifts.length; i += 1) {
        const v = this.shifts[i];
        if (!v) continue;
        const k = 1 + (this.gapAfter.get(i - 1) ?? 0);
        const expected: [number, number] = [ref[0] * k, ref[1] * k];
        if (v[0] === expected[0] && v[1] === expected[1]) continue;
        judder.push({ frame: i, step: v, expected, kind: judderKind(v, ref) });
      }
    }
    return { vector: ref, perFrame: this.shifts, judderFrames: judder, unmatchedFrames: this.unmatched };
  }
}

/** Palette index of an RGBA pixel: exact match, else the nearest palette colour. */
export function rgbaToPaletteFrame(width: number, height: number, rgba: Uint8Array): IndexedFrame {
  const exact = new Map<number, number>();
  VIC_PALETTE.forEach(([r, g, b], i) => exact.set((r << 16) | (g << 8) | b, i));
  const cache = new Map<number, number>();
  const pixels = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const key = (rgba[i * 4]! << 16) | (rgba[i * 4 + 1]! << 8) | rgba[i * 4 + 2]!;
    let index = exact.get(key) ?? cache.get(key);
    if (index === undefined) {
      let best = Infinity;
      index = 0;
      VIC_PALETTE.forEach(([r, g, b], p) => {
        const d = (r - (key >> 16)) ** 2 + (g - ((key >> 8) & 255)) ** 2 + (b - (key & 255)) ** 2;
        if (d < best) { best = d; index = p; }
      });
      cache.set(key, index);
    }
    pixels[i] = index;
  }
  return { width, height, pixels };
}
