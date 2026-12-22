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
 * Attribution of a routine, always elapsed cycles, including callees and interrupts that run in between:
 * - with `exit`: from the instruction at `entry` to the instruction at `exit`, which is not counted;
 * - without `exit`: from `entry` to the end of the RTS or RTI that raises the stack pointer above its value at
 *   `entry`. This also holds for a routine that ends with a JMP to another one. Code that never returns, such as a
 *   main loop or a program part that jumps back to it, is counted per pass (see RoutineMeter).
 * The 7 cycles of an interrupt sequence are part of the interrupted instruction's duration.
 */

/** The fields of a CPU history item that the attribution needs. */
export interface HistoryItem {
  readonly pc: number;
  /** Machine cycle at which the instruction started. */
  readonly cycle: bigint;
  /** Stack pointer before the instruction, and its opcode and operand bytes; without them no return is found. */
  readonly sp?: number;
  readonly bytes?: ArrayLike<number>;
}

export interface RoutineSpec {
  /** Label or address ("$C000", "0xC000", decimal). */
  readonly entry: string;
  readonly exit?: string;
}

export interface RoutineRange {
  readonly name: string;
  readonly start: number;
  /** Address of the instruction that ends a call; without it the call ends where the routine returns. */
  readonly exit?: number;
}

export interface CycleStats {
  readonly min: number;
  readonly mean: number;
  readonly max: number;
}

export interface RoutineReport {
  readonly name: string;
  /** The measured addresses [start, end): end is the exit, or the address behind the last instruction; absent when no end was found. */
  readonly range: { readonly start: string; readonly end?: string };
  /** Cycles per frame over the frames in which the routine ran; null when it never ran. */
  readonly cycles: CycleStats | null;
  readonly calls: number;
  /** Why the figures are missing or do not end where the caller asked. */
  readonly note?: string;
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

export function resolveRoutines(
  specs: readonly RoutineSpec[],
  symbols: ReadonlyMap<string, number>,
  resolve: (text: string, what: string) => number = (text, what) => resolveAddress(text, symbols, what),
): RoutineRange[] {
  return specs.map((spec, index) => {
    const start = resolve(spec.entry, `routines[${index}].entry`);
    if (spec.exit === undefined) return { name: spec.entry, start };
    const exit = resolve(spec.exit, `routines[${index}].exit`);
    if (exit === start) throw new FrameProfileError(`routines[${index}]: exit is the entry address.`);
    return { name: spec.entry, start, exit };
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

const RTS = 0x60;
const RTI = 0x40;
const JMP = 0x4c;
const JMP_INDIRECT = 0x6c;

/** Length of the jumps and branches that end a pass; undefined for any other instruction. */
function jumpLength(opcode: number): number | undefined {
  if (opcode === JMP || opcode === JMP_INDIRECT) return 3;
  return (opcode & 0x1f) === 0x10 ? 2 : undefined;
}

/** Cycles and calls of one routine in one frame, by the way in which the calls ended. */
interface RoutineTally {
  readonly exit: { cycles: number; calls: number };
  readonly returned: { cycles: number; calls: number };
  readonly passes: { cycles: number; calls: number };
}

/**
 * Follows the calls of one routine through the history. It counts the calls up to `exit`, the calls up to the return
 * and the passes of code that does not return, side by side: which of them applies is known only at the end.
 *
 * A pass ends where the code comes back to the entry, or where it jumps, at the stack depth of the entry, to an
 * address before the routine or to one of `outside` (the main loop and the frame clock).
 */
class RoutineMeter {
  /** The entry was executed at least once. */
  entered = false;
  /** Calls that returned, or left with a jump, before they reached `exit`. */
  missedExit = 0;
  /** Address behind the last instruction of a call that returned, and of a pass. */
  returnEnd: number | undefined;
  passEnd: number | undefined;
  private exitFrom: bigint | undefined;
  private call: { readonly from: bigint; readonly sp: number | undefined; pass: bigint; left: boolean } | undefined;

  constructor(readonly routine: RoutineRange, private readonly outside: readonly number[]) {}

  /** Forgets the call in progress: the history has a gap. */
  reset(): void {
    this.exitFrom = undefined;
    this.call = undefined;
  }

  step(item: HistoryItem, next: HistoryItem, tally: RoutineTally): void {
    if (this.exitFrom !== undefined && item.pc === this.routine.exit) {
      add(tally.exit, item.cycle - this.exitFrom);
      this.exitFrom = undefined;
    }
    if (item.pc === this.routine.start) this.enter(item);
    const call = this.call;
    if (!call || call.sp === undefined || item.sp === undefined || !item.bytes) return;
    const opcode = item.bytes[0]!;
    // The value the instruction leaves in the stack pointer; the next item cannot tell it when an interrupt comes in between.
    const pulled = opcode === RTS ? 2 : opcode === RTI ? 3 : 0;
    if (pulled > 0 && above(item.sp + pulled, call.sp)) {
      add(tally.returned, next.cycle - call.from);
      this.returnEnd = Math.max(this.returnEnd ?? 0, item.pc + 1);
      this.call = undefined;
    } else if (!call.left && item.sp === call.sp && this.leaves(opcode, item.bytes, next)) {
      add(tally.passes, next.cycle - call.pass);
      this.passEnd = item.pc + 3;
      call.left = true;
    } else if (!call.left && next.pc === this.routine.start && next.sp === call.sp) {
      add(tally.passes, next.cycle - call.pass);
      const length = jumpLength(opcode);
      if (length !== undefined) this.passEnd = item.pc + length;
      call.pass = next.cycle;
    }
  }

  private enter(item: HistoryItem): void {
    this.entered = true;
    const call = this.call;
    // Coming back to the entry inside a call is a loop at the same stack depth and a recursion below it.
    if (!call || call.left || (call.sp !== undefined && item.sp !== undefined && above(item.sp, call.sp))) {
      if (this.exitFrom !== undefined) {
        this.missedExit += 1;
        this.exitFrom = undefined;
      }
      this.call = { from: item.cycle, sp: item.sp, pass: item.cycle, left: false };
    }
    if (this.routine.exit !== undefined) this.exitFrom ??= item.cycle;
  }

  private leaves(opcode: number, bytes: ArrayLike<number>, next: HistoryItem): boolean {
    if (opcode !== JMP && opcode !== JMP_INDIRECT) return false;
    const target = opcode === JMP ? bytes[1]! | (bytes[2]! << 8) : next.pc;
    return target < this.routine.start || (target !== this.routine.start && this.outside.includes(target));
  }
}

function add(sum: { cycles: number; calls: number }, cycles: bigint): void {
  sum.cycles += Number(cycles);
  sum.calls += 1;
}

/** Whether stack pointer `sp` is above `reference`; the 8-bit pointer wraps around. */
function above(sp: number, reference: number): boolean {
  const distance = (sp - reference) & 0xff;
  return distance > 0 && distance < 0x80;
}

interface FrameState {
  readonly number: number;
  truncated: boolean;
  mainHits: number;
  readonly routines: readonly RoutineTally[];
}

export class FrameProfiler {
  private readonly meters: readonly RoutineMeter[];
  private readonly mainLoop: number | undefined;
  private stop = -1;
  /** Instructions delivered by the latest stop. */
  lastFrameInstructions = 0;
  private last: HistoryItem | undefined;
  private open: FrameState | undefined;
  private readonly closed: FrameState[] = [];
  private readonly stopCycles: bigint[] = [];

  /** `clock` is the address of the frame clock, when it has one. */
  constructor(routines: readonly RoutineRange[], mainLoop?: number, clock?: number) {
    const outside = [mainLoop, clock].filter((address): address is number => address !== undefined);
    this.meters = routines.map((routine) => new RoutineMeter(routine, outside));
    this.mainLoop = mainLoop;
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
      if (complete) this.consume(previous, fresh[0]!, frame);
      else frame.truncated = true;
    }
    // Cycles across a gap in the history are unknown: a call that began before the gap cannot be completed.
    if (!complete) for (const meter of this.meters) meter.reset();
    if (frame) this.closed.push(frame);
    // The instruction waiting at this stop starts the interval that ends at the next stop.
    this.lastFrameInstructions = fresh.length;
    this.stopCycles.push(fresh[0]!.cycle);
    const next: FrameState = {
      number: this.stop,
      truncated: !complete,
      mainHits: 0,
      routines: this.meters.map(() => ({ exit: { cycles: 0, calls: 0 }, returned: { cycles: 0, calls: 0 }, passes: { cycles: 0, calls: 0 } })),
    };
    this.open = next;
    for (let i = 0; i < fresh.length - 1; i += 1) {
      this.consume(fresh[i]!, fresh[i + 1]!, next);
    }
    this.last = fresh[fresh.length - 1];
    return complete;
  }

  private consume(item: HistoryItem, next: HistoryItem, frame: FrameState): void {
    if (item.pc === this.mainLoop) frame.mainHits += 1;
    this.meters.forEach((meter, index) => meter.step(item, next, frame.routines[index]!));
  }

  /** The report over the frames closed so far (frames 1 to stops - 2). */
  report(): FrameProfileReport {
    const frames = this.closed.filter((frame) => frame.number >= 1);
    const usable = frames.filter((frame) => !frame.truncated);
    const routines = this.meters.map((meter, index) => routineReport(meter, usable.map((frame) => frame.routines[index]!)));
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

function routineReport(meter: RoutineMeter, frames: readonly RoutineTally[]): RoutineReport {
  const { name, start, exit } = meter.routine;
  const figures = (kind: keyof RoutineTally, end: number | undefined, note?: string): RoutineReport => {
    const ran = frames.map((frame) => frame[kind]).filter((sum) => sum.calls > 0);
    return {
      name,
      range: { start: hex(start), ...(end !== undefined ? { end: hex(end) } : {}) },
      cycles: stats(ran.map((sum) => sum.cycles)),
      calls: ran.reduce((total, sum) => total + sum.calls, 0),
      ...(note ? { note } : {}),
    };
  };
  if (!meter.entered) return figures("exit", exit, `The entry ${hex(start)} was not executed in these frames.`);
  const byExit = figures("exit", exit);
  if (exit !== undefined && byExit.calls > 0) {
    return meter.missedExit === 0 ? byExit : { ...byExit, note: `${meter.missedExit} more call(s) ended before the exit ${hex(exit)} and are not counted.` };
  }
  const missed = exit === undefined ? "" : `The exit ${hex(exit)} was not reached after the entry: name the last instruction of the routine, or omit exit. `;
  const byReturn = figures("returned", meter.returnEnd);
  if (byReturn.calls > 0) return missed ? { ...byReturn, note: `${missed}These cycles run up to the return.` } : byReturn;
  const byPass = figures("passes", meter.passEnd);
  if (byPass.calls > 0) return { ...byPass, note: `${missed}The code does not return: these cycles are per pass, up to the jump back.` };
  return { ...byExit, note: `${missed}The routine did not return (RTS, RTI) or jump back in these frames${exit === undefined ? "; give the address of its last instruction as exit" : ""}.` };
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
