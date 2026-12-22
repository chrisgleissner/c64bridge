/**
 * Frame-budget attribution from the VICE 3.10 CPU history (c64_debug profile_frame).
 *
 * The machine is stopped at the frame clock once per frame. At each stop the caller passes the CPU
 * history (oldest first, each item with the program counter and the machine cycle at which the
 * instruction started) to `FrameProfiler.addStop`. The profiler keeps only the instructions that are
 * new since the previous stop and measures an instruction's duration as the difference between its
 * start cycle and the start cycle of the next instruction.
 *
 * Stop numbering: stop 0 is a baseline (its history is discarded). Frame k (k = 1..N) is the
 * interval from stop k-1 to stop k. The duration of the last instruction before a stop is known only
 * when the next stop delivers the instruction that was waiting at the stop, so frame k is closed by
 * stop k+1: a profile of N frames needs stops 0 to N+1.
 *
 * Attribution of a routine:
 * - with `exit`: elapsed cycles from the instruction at `entry` to the instruction at `exit` (the
 *   exit instruction is not counted), including callees and interrupts that run in between;
 * - without `exit`: the cycles of all instructions whose address lies from `entry` up to, not
 *   including, the next symbol (callees and interrupt handlers outside that range are not counted).
 * The 7 cycles of an interrupt sequence are part of the interrupted instruction's duration.
 */

/** The fields of a CPU history item that the attribution needs. */
export interface HistoryItem {
  readonly pc: number;
  /** Machine cycle at which the instruction started. */
  readonly cycle: bigint;
}

export interface RoutineSpec {
  /** Label or address ("$C000", "0xC000", decimal). */
  readonly entry: string;
  readonly exit?: string;
}

export interface RoutineRange {
  readonly name: string;
  readonly start: number;
  /** Address of the instruction that ends a call; with no exit, the exclusive end of the range. */
  readonly end: number;
  readonly spanned: boolean;
}

export interface CycleStats {
  readonly min: number;
  readonly mean: number;
  readonly max: number;
}

export interface RoutineReport {
  readonly name: string;
  /** The resolved address range: [start, end), where end is the exit or the next global label. */
  readonly range: { readonly start: string; readonly end: string };
  /** Cycles per frame over the frames in which the routine ran; null when it never ran. */
  readonly cycles: CycleStats | null;
  readonly calls: number;
}

export interface FrameProfileReport {
  readonly frames: number;
  readonly frameCycles: CycleStats | null;
  readonly routines: readonly RoutineReport[];
  /** Spread of the stop position within the frame period: the entry jitter of the frame interrupt. */
  readonly irqEntryJitterCycles: number;
  /** Frames in which the main loop label did not execute. Empty when no main loop was given. */
  readonly missedFrames: readonly number[];
  /** Frames for which the history did not reach back to the previous stop; excluded from the statistics. */
  readonly truncatedFrames: readonly number[];
}

export class FrameProfileError extends Error {}

function parseNumber(text: string): number | undefined {
  const hex = /^(?:\$|0x)([0-9a-f]{1,4})$/i.exec(text);
  if (hex) return parseInt(hex[1]!, 16);
  if (/^[0-9]{1,5}$/.test(text)) {
    const value = parseInt(text, 10);
    return value <= 0xffff ? value : undefined;
  }
  return undefined;
}

/** Address of a label or numeric address; throws FrameProfileError for an unknown label. */
function resolveAddress(text: string, symbols: ReadonlyMap<string, number>, what: string): number {
  const label = symbols.get(text);
  if (label !== undefined) return label;
  const value = parseNumber(text);
  if (value === undefined) throw new FrameProfileError(`${what} "${text}" is neither a loaded label nor an address.`);
  return value;
}

/**
 * Names that look like local labels or loop counters: a leading `.`, `@`, `_`, `-` or `+`, or one
 * or two letters followed by digits (w1, s2, l10). They do not end a routine that has no `exit`.
 * Data labels cannot be told from code labels; the resolved range is reported so that it can be checked.
 */
export function isLocalLabel(name: string): boolean {
  return /^[.@_+-]/.test(name) || /^[a-z]{1,2}\d{1,3}$/i.test(name);
}

export function resolveRoutines(
  specs: readonly RoutineSpec[],
  symbols: ReadonlyMap<string, number>,
  resolve: (text: string, what: string) => number = (text, what) => resolveAddress(text, symbols, what),
): RoutineRange[] {
  const addresses = [...new Set([...symbols].filter(([name]) => !isLocalLabel(name)).map(([, address]) => address))].sort((a, b) => a - b);
  return specs.map((spec, index) => {
    const start = resolve(spec.entry, `routines[${index}].entry`);
    if (spec.exit !== undefined) {
      const end = resolve(spec.exit, `routines[${index}].exit`);
      if (end === start) throw new FrameProfileError(`routines[${index}]: exit is the entry address.`);
      return { name: spec.entry, start, end, spanned: true };
    }
    const next = addresses.find((address) => address > start);
    if (next === undefined) {
      throw new FrameProfileError(`routines[${index}]: no label above "${spec.entry}" ends the routine; give an exit.`);
    }
    return { name: spec.entry, start, end: next, spanned: false };
  });
}

function hex(address: number): string {
  return `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
}

function stats(values: readonly number[]): CycleStats | null {
  if (values.length === 0) return null;
  let min = values[0]!;
  let max = values[0]!;
  let sum = 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
  }
  return { min, mean: Math.round((sum / values.length) * 100) / 100, max };
}

interface FrameState {
  readonly number: number;
  truncated: boolean;
  mainHits: number;
  readonly cycles: number[];
  readonly calls: number[];
}

export class FrameProfiler {
  private readonly routines: readonly RoutineRange[];
  private readonly mainLoop: number | undefined;
  private stop = -1;
  /** Instructions delivered by the latest stop. */
  lastFrameInstructions = 0;
  private last: HistoryItem | undefined;
  private open: FrameState | undefined;
  private readonly closed: FrameState[] = [];
  private readonly stopCycles: bigint[] = [];
  private readonly active: Array<bigint | undefined>;

  constructor(routines: readonly RoutineRange[], mainLoop?: number) {
    this.routines = routines;
    this.mainLoop = mainLoop;
    this.active = routines.map(() => undefined);
  }

  /** Stops added so far; a profile of N frames is complete after N + 2 stops. */
  get stops(): number {
    return this.stop + 1;
  }

  /** True when the history reaches back to the instruction before the previous stop (always true for the baseline). */
  reaches(history: readonly HistoryItem[]): boolean {
    return this.last === undefined || this.stop < 0 || (history.length > 0 && history[0]!.cycle <= this.last.cycle);
  }

  /**
   * Adds the history read at the next stop. Returns false when the history does not reach back to
   * the previous stop (the history depth is too small); the affected frames are then marked and
   * left out of the statistics.
   */
  addStop(history: readonly HistoryItem[]): boolean {
    this.stop += 1;
    const previous = this.last;
    if (this.stop === 0) {
      this.last = history[history.length - 1];
      return true;
    }
    const complete = previous === undefined || (history.length > 0 && history[0]!.cycle <= previous.cycle);
    const fresh = previous === undefined ? history : history.filter((item) => item.cycle > previous.cycle);
    if (fresh.length === 0) {
      throw new FrameProfileError("The CPU executed no instruction since the previous stop.");
    }
    const frame = this.open;
    if (previous !== undefined && frame) {
      if (complete) this.consume(previous, fresh[0]!.cycle - previous.cycle, frame);
      else frame.truncated = true;
    }
    // Cycles across a gap in the history are unknown: a call that began before the gap cannot be completed.
    if (!complete) this.active.fill(undefined);
    if (frame) this.closed.push(frame);
    // The instruction waiting at this stop starts the interval that ends at the next stop.
    this.lastFrameInstructions = fresh.length;
    this.stopCycles.push(fresh[0]!.cycle);
    const next: FrameState = {
      number: this.stop,
      truncated: !complete,
      mainHits: 0,
      cycles: this.routines.map(() => 0),
      calls: this.routines.map(() => 0),
    };
    this.open = next;
    for (let i = 0; i < fresh.length - 1; i += 1) {
      this.consume(fresh[i]!, fresh[i + 1]!.cycle - fresh[i]!.cycle, next);
    }
    this.last = fresh[fresh.length - 1];
    return complete;
  }

  private consume(item: HistoryItem, duration: bigint, frame: FrameState): void {
    const length = Number(duration);
    if (item.pc === this.mainLoop) frame.mainHits += 1;
    this.routines.forEach((routine, index) => {
      if (routine.spanned) {
        const began = this.active[index];
        if (began === undefined) {
          if (item.pc === routine.start) this.active[index] = item.cycle;
        } else if (item.pc === routine.end) {
          frame.cycles[index]! += Number(item.cycle - began);
          frame.calls[index]! += 1;
          this.active[index] = undefined;
        }
      } else if (item.pc >= routine.start && item.pc < routine.end) {
        frame.cycles[index]! += length;
        if (item.pc === routine.start) frame.calls[index]! += 1;
      }
    });
  }

  /** The report over the frames closed so far (frames 1 to stops - 2). */
  report(): FrameProfileReport {
    const frames = this.closed.filter((frame) => frame.number >= 1);
    const usable = frames.filter((frame) => !frame.truncated);
    const routines = this.routines.map((routine, index): RoutineReport => ({
      name: routine.name,
      range: { start: hex(routine.start), end: hex(routine.end) },
      cycles: stats(usable.filter((frame) => frame.calls[index]! > 0).map((frame) => frame.cycles[index]!)),
      calls: usable.reduce((sum, frame) => sum + frame.calls[index]!, 0),
    }));
    const periods: number[] = [];
    for (let i = 1; i < this.stopCycles.length; i += 1) periods.push(Number(this.stopCycles[i]! - this.stopCycles[i - 1]!));
    return {
      frames: frames.length,
      frameCycles: stats(periods.slice(0, frames.length).filter((_, i) => !frames[i]!.truncated)),
      routines,
      irqEntryJitterCycles: entryJitter(this.stopCycles),
      missedFrames: this.mainLoop === undefined ? [] : frames.filter((frame) => !frame.truncated && frame.mainHits === 0).map((frame) => frame.number),
      truncatedFrames: frames.filter((frame) => frame.truncated).map((frame) => frame.number),
    };
  }
}

/** Max minus min of the stop cycle relative to a constant frame period (the median period). */
export function entryJitter(stopCycles: readonly bigint[]): number {
  if (stopCycles.length < 3) return 0;
  const periods = stopCycles.slice(1).map((cycle, i) => Number(cycle - stopCycles[i]!)).sort((a, b) => a - b);
  const period = periods[Math.floor(periods.length / 2)]!;
  let min = 0;
  let max = 0;
  stopCycles.forEach((cycle, i) => {
    const offset = Number(cycle - stopCycles[0]!) - i * period;
    if (offset < min) min = offset;
    if (offset > max) max = offset;
  });
  return max - min;
}
