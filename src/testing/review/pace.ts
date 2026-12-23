/** Time: what a frame costs, frames that the main loop missed and interrupts that did not come. */
import { inSystem, type Replay, type WaitRecord, type WorkUnit } from "./replay.js";
import { at, count, frameAt, groups, median, percentile, RANK, routine, times, type Finding, type Judgement, type Symbols } from "./verdict.js";

/** An interval as long as this is another part of the program, not a late frame. */
const PAUSE = 20;
/** The start of a program builds the screen and the tables. */
export const START = 25;
/** So often a frame must be missed, at different moments, before it is a fault: one long frame between two levels is none. */
const REPEATED = 3;

/** So many characters that change in one pass are another screen. */
const NEW_SCREEN = 400;
/** A wait for one raster line needs less than this part of the line to see it. */
const SEEN = 0.5;
/** So long a loop that only looks at the beam must turn before it is said to wait for ever, in frames. */
const FOREVER = 10;
export const STANDS_STILL = "The program stands still";
const RASTER = new Set([0xd011, 0xd012]);

/** A pass of the main loop that took longer than the others: `from` is where the one before left the wait. */
export interface LatePass { readonly frame: number; readonly took: number; readonly from: number }

/** The wait of a loop that runs once per frame, or once in a fixed number of frames. */
export interface Loop {
  readonly wait: WaitRecord;
  readonly frames: number;
  readonly late: readonly LatePass[];
  /** Passes that were ready in time, but an interrupt ran while the awaited line went by. */
  readonly missed: ReadonlyArray<LatePass & { readonly line: number; readonly handler: number }>;
}

export function frameLoops(replay: Replay, musicInMain = false): Loop[] {
  const { frameCycles } = replay;
  const loops: Loop[] = [];
  // A loop often waits twice, for the line and until it is over. A long pass goes past the second wait and is not late:
  // then the program left another wait in the middle of the interval.
  const all = [...replay.waits.values()].flatMap(({ left }) => left).sort((left, right) => left - right);
  const elsewhere = (from: number, to: number) => {
    let low = 0;
    let high = all.length;
    while (low < high) { const middle = (low + high) >> 1; if (all[middle]! < from + frameCycles / 2) low = middle + 1; else high = middle; }
    return all[low] !== undefined && all[low]! < to - frameCycles / 2;
  };
  /** A program that loads or saves waits for the drive; that is no frame that it missed. */
  const usesDrive = (from: number, to: number) => {
    let polled = 0;
    for (let frame = frameAt(replay, from); frame <= frameAt(replay, to); frame += 1) {
      if (replay.serial.has(frame)) return true;
      polled += replay.polled.get(frame) ?? 0;
    }
    return polled > (to - from) * 0.3;
  };
  const off = new Set(replay.screen.off);
  /**
   * The program works on a key or builds another screen, and nothing was moving or playing that could stand still meanwhile.
   * With the display switched off nothing of it is seen.
   */
  const between = (from: number, to: number) => {
    let drawn = 0;
    for (let frame = frameAt(replay, from); frame <= frameAt(replay, to); frame += 1) {
      if (off.has(frame)) return true;
      drawn += replay.screen.drawn.get(frame) ?? 0;
    }
    if (musicInMain || (drawn < NEW_SCREEN && !replay.keysTaken.some((cycle) => cycle >= from && cycle < to))) return false;
    const last = replay.frameOf(from);
    for (let frame = Math.max(1, last - 10); frame <= last; frame += 1) {
      const [before, now] = [replay.frames[frame - 1], replay.frames[frame]];
      if (before && now && (before.d016 !== now.d016 || before.x.some((x, sprite) => x !== now.x[sprite]) || before.y.some((y, sprite) => y !== now.y[sprite]))) return false;
    }
    return true;
  };
  for (const wait of replay.waits.values()) {
    const first = wait.left.findIndex((cycle) => frameAt(replay, cycle) >= START);
    const left = first < 0 ? [] : wait.left.slice(first);
    const came = first < 0 ? [] : wait.came.slice(first);
    const intervals = left.slice(1).map((cycle, index) => (cycle - left[index]!) / frameCycles).filter((interval) => interval < PAUSE);
    if (intervals.length < 20) continue;
    const typical = median(intervals);
    const frames = Math.round(typical);
    if (frames < 1 || Math.abs(typical - frames) > 0.12) continue;
    const late: LatePass[] = [];
    const missed: Array<LatePass & { line: number; handler: number }> = [];
    const line = replay.readsOf(wait).has(0xd012) ? median(left.map((cycle) => replay.lineOf(cycle))) : undefined;
    left.slice(1).forEach((cycle, index) => {
      const from = left[index]!;
      const took = (cycle - from) / frameCycles;
      if (took <= frames + 0.6 || took >= PAUSE || elsewhere(from, cycle) || usesDrive(from, cycle) || between(from, cycle)) return;
      const pass = { frame: frameAt(replay, from), took, from };
      const handler = line === undefined ? undefined : hides(replay, line, from, came[index + 1]!, frames);
      if (handler === undefined) late.push(pass); else missed.push({ ...pass, line: line!, handler });
    });
    loops.push({ wait, frames, late, missed });
  }
  // The other waits of the loop come later as well after a line that it has missed.
  const lost = loops.flatMap(({ frames, missed }) => missed.map(({ from }) => from + frames * frameCycles));
  return loops.map((loop) => ({ ...loop, late: loop.late.filter(({ from, took }) => !lost.some((at) => at > from && at < from + took * frameCycles)) }));
}

/** The interrupt handler that ran while `line` went by for which the main program was waiting already, `frames` after `from`. */
function hides(replay: Replay, line: number, from: number, came: number, frames: number): number | undefined {
  const { frameCycles, timing: { cyclesPerLine } } = replay;
  const begins = from - replay.lineOf(from) * cyclesPerLine - replay.cycleOf(from) + line * cyclesPerLine + frames * frameCycles;
  if (came > begins + cyclesPerLine * SEEN) return undefined;
  for (const { pc, starts, ends } of replay.handlers.values()) {
    for (let index = 0; index < starts.length; index += 1) {
      if (starts[index]! > begins + cyclesPerLine) break;
      const over = Math.min(ends[index] ?? 0, begins + cyclesPerLine) - Math.max(starts[index]!, begins, came);
      if (over > cyclesPerLine * SEEN) return pc;
    }
  }
  return undefined;
}

/** The main program turns in a loop that only looks at the raster beam, which has passed all lines many times. */
function waitsForNoLine(replay: Replay, symbols: Symbols): Finding | undefined {
  const { waitsAt: wait, frameCycles, last, timing: { name, lines } } = replay;
  if (!wait || last - wait.since < FOREVER * frameCycles) return undefined;
  const reads = [...replay.readsOf(wait)];
  if (reads.length === 0 || !reads.every((address) => RASTER.has(address))) return undefined;
  const text = `${STANDS_STILL}: since frame ${frameAt(replay, wait.since)} its main program waits at ${at(wait.start, symbols)} for the raster beam`;
  const hidden = alwaysHidden(replay);
  return { rank: RANK.crash, text: hidden
    ? `${text}, but the interrupt handler ${at(hidden.handler, symbols)} runs in every frame while line ${hidden.line} goes by.`
    : `${text}, and no line lets it go on. ${name} has lines 0 to ${lines - 1}.` };
}

/** A line that an interrupt covered in each of the last frames. */
function alwaysHidden(replay: Replay): { line: number; handler: number } | undefined {
  const { timing: { cyclesPerLine, lines }, last, completed } = replay;
  const covered = new Uint8Array(lines);
  let handler = -1;
  const frames = FOREVER - 2;
  for (const { pc, starts, ends } of replay.handlers.values()) {
    for (let index = starts.length - 1; index >= 0; index -= 1) {
      const start = starts[index]!;
      if (last - start > (FOREVER - 1) * replay.frameCycles) break;
      const frame = replay.frameOf(start);
      if (frame < completed - frames || frame >= completed) continue;
      handler = pc;
      const from = Math.ceil(replay.lineOf(start) + replay.cycleOf(start) / cyclesPerLine - SEEN);
      const to = from + Math.floor(((ends[index] ?? start) - start) / cyclesPerLine + SEEN);
      for (let line = Math.max(0, from); line < Math.min(lines, to); line += 1) covered[line]! += 1;
    }
  }
  const line = covered.findIndex((count) => count >= frames);
  return line < 0 ? undefined : { line, handler };
}

/**
 * The period of a handler that is entered several times per frame: the smallest number of entries after which the same
 * interval comes again, and that interval. Undefined for one without a rhythm, such as an NMI of the RESTORE key.
 */
function rhythm(starts: readonly number[]): { entries: number; cycles: number } | undefined {
  for (let entries = 1; entries <= 8 && starts.length > entries * 4 + 16; entries += 1) {
    const intervals = starts.slice(entries).map((start, index) => start - starts[index]!);
    const typical = median(intervals);
    if (percentile(intervals, 0.8) - percentile(intervals, 0.1) < typical * 0.05) return { entries, cycles: typical };
  }
  return undefined;
}

export function judgePace(replay: Replay, symbols: Symbols, playsIn: ReadonlySet<number>): Judgement {
  const { frameCycles } = replay;
  const faults: Finding[] = [];
  const parts: string[] = [];
  const share = (cycles: number) => `${Math.round((100 * cycles) / frameCycles)}%`;
  const steady = replay.frames.slice(START);
  const loops = frameLoops(replay, playsIn.has(-1));
  const { worst } = replay;
  const stands = waitsForNoLine(replay, symbols);
  if (stands) faults.push(stands);

  for (const { wait, missed } of loops) {
    if (groups(missed.map(({ frame }) => frame)) < REPEATED) continue;
    const [{ frame, line, handler }] = missed as [(typeof missed)[number]];
    const remedy = inSystem(handler, 7) ? "turn off the interrupt of CIA 1 (LDA #$7F, STA $DC0D), or wait for a range of lines" : "wait for a range of lines";
    faults.push({ rank: RANK.time, text: `The main loop misses raster line ${line} ${times(missed.length, "time")}, first in frame ${frame}, and comes a frame later: the interrupt at ${at(handler, symbols)} runs while the wait at ${at(wait.start, symbols)} should see the line. Its own work is not the cause: ${remedy}.${playsIn.has(-1) ? " The music is played there, so its tempo varies." : ""}` });
    break;
  }
  for (const { wait, frames, late } of loops) {
    if (groups(late.map(({ frame }) => frame)) < REPEATED) continue;
    const longest = late.reduce((left, right) => (right.took > left.took ? right : left));
    const tempo = playsIn.has(-1) ? " The music is played there, so its tempo varies." : "";
    faults.push({ rank: RANK.time, text: `The main loop (wait at ${at(wait.start, symbols)}) runs every ${frames === 1 ? "frame" : `${frames} frames`}, but was late ${times(late.length, "time")}, first in frame ${late[0]!.frame}; the longest pass took ${longest.took.toFixed(1)} frames (frame ${longest.frame})${expensive(unitOf(replay, longest), symbols)}.${tempo}` });
    break;
  }

  for (const handler of replay.handlers.values()) {
    if (inSystem(handler.pc, 7)) continue;
    const starts = handler.starts.filter((start) => frameAt(replay, start) >= START);
    const beat = rhythm(starts);
    parts.push(`${at(handler.pc, symbols)} ${count(handler.cycles / handler.starts.length)} (longest ${count(handler.longest)})`);
    const mean = handler.cycles / handler.starts.length;
    // A handler that lets others in between may go on for long: the game runs in it, the music interrupts it.
    const others = [...replay.handlers.values()].some((other) => other !== handler && other.starts.some((start) => start > handler.longestAt && start < handler.longestAt + handler.longest));
    if (mean > frameCycles && starts.length >= REPEATED && !others) {
      faults.push({ rank: RANK.time, text: `Interrupt handler ${at(handler.pc, symbols)} takes ${(mean / frameCycles).toFixed(1)} frames on average (longest: ${count(handler.longest)} cycles), so it misses interrupts and the main program hardly runs. Do less in it, or spread the work over several frames.` });
      continue;
    }
    if (!beat) continue;
    const late: number[] = [];
    let longest = 0;
    for (let index = beat.entries; index < starts.length; index += 1) {
      const interval = starts[index]! - starts[index - beat.entries]!;
      if (interval < beat.cycles * (1 + 0.5 / beat.entries) || interval > PAUSE * frameCycles) continue;
      late.push(frameAt(replay, starts[index - beat.entries]!));
      longest = Math.max(longest, interval);
    }
    if (groups(late, beat.entries + 1) < REPEATED) continue;
    const tempo = playsIn.has(handler.pc) ? " The music is played there, so its tempo varies." : "";
    faults.push({ rank: RANK.time, text: `Interrupt handler ${at(handler.pc, symbols)} missed interrupts ${times(groups(late, beat.entries + 1), "time")}, first in frame ${late[0]}: up to ${(longest / frameCycles).toFixed(1)} frames instead of ${(beat.cycles / frameCycles).toFixed(1)} went by. Something keeps interrupts disabled, or the handler takes too long (longest: ${count(handler.longest)} cycles).${tempo}` });
  }

  const busy = steady.map((frame) => frame.busy);
  const measures: string[] = [];
  if (busy.length > 0) {
    const waits = [...replay.waits.values()].some((wait) => wait.left.length > 0) || median(busy) < frameCycles * 0.98;
    const most = busy.indexOf(Math.max(...busy));
    let measured = waits
      ? `${count(median(busy))} cycles of work per frame (${share(median(busy))} of ${count(frameCycles)}), at most ${count(busy[most]!)} (frame ${most + START})`
      : "the main program never waits";
    const late = loops.reduce((sum, loop) => Math.max(sum, loop.late.length + loop.missed.length), 0);
    if (loops.length > 0) measured += faults.length > 0 ? "" : late === 0 ? ", no frame missed" : `, ${times(late, "frame")} missed`;
    if (worst && worst.cycles > frameCycles && faults.length === 0) measured += `; longest pass ${(worst.cycles / frameCycles).toFixed(1)} frames in frame ${frameAt(replay, worst.from)}${expensive(worst, symbols)}`;
    measures.push(measured);
  }
  if (parts.length > 0) measures.push(`interrupt cycles: ${parts.slice(0, 4).join(", ")}`);
  return { faults, notes: [], ...(measures.length > 0 ? { measured: measures.join("; ") } : {}) };
}

/** How often the main loop and the interrupts of a run came round, to compare the two video standards. */
export interface Activity {
  readonly frames: number;
  readonly loop?: { readonly place: string; readonly passes: number };
  readonly handler?: { readonly place: string; readonly passes: number };
  /** Where the main program has been waiting for the last second or longer, and since which frame. */
  readonly waits?: { readonly place: string; readonly since: number };
}

export function activityOf(replay: Replay, symbols: Symbols): Activity {
  const most = <T>(all: Iterable<T>, passes: (entry: T) => number) => [...all].sort((left, right) => passes(right) - passes(left))[0];
  const loop = most(replay.waits.values(), ({ left }) => left.length);
  const handler = most([...replay.handlers.values()].filter(({ pc }) => !inSystem(pc, 7)), ({ starts }) => starts.length);
  const wait = replay.waitsAt;
  return {
    frames: replay.completed,
    ...(loop ? { loop: { place: at(loop.start, symbols), passes: loop.left.length } } : {}),
    ...(handler ? { handler: { place: at(handler.pc, symbols), passes: handler.starts.length } } : {}),
    ...(wait && replay.last - wait.since > 50 * replay.frameCycles ? { waits: { place: at(wait.start, symbols), since: frameAt(replay, wait.since) } } : {}),
  };
}

/**
 * Whether the program came to nothing that can be judged: in the whole run it waited for nothing, no interrupt handler of
 * its own ran, it took no key and used no drive, the display stayed off, and the border and the sound did not change.
 */
export function cameToNothing(replay: Replay): boolean {
  const { waits, handlers, keysTaken, serial, polled, screen, completed, vic, sid } = replay;
  if (completed < START || keysTaken.length + serial.size + polled.size > 0) return false;
  if ([...waits.values()].some(({ left }) => left.length > 0) || [...handlers.keys()].some((pc) => !inSystem(pc, 7))) return false;
  if (screen.off.filter((frame) => frame >= START).length < (completed - START) * 0.9) return false;
  const later = (log: typeof vic, change: (index: number) => boolean) => log.cycle.subarray(0, log.count).some((cycle, index) => frameAt(replay, cycle) >= START && change(index));
  return !later(vic, (index) => vic.register[index] === 0x20) && !later(sid, (index) => sid.value[index] !== sid.old[index]);
}

/** The work that made a pass long; undefined when it was something else. */
const unitOf = (replay: Replay, { from, took }: LatePass): WorkUnit | undefined =>
  replay.long.filter((unit) => unit.from >= from && unit.from < from + took * replay.frameCycles).sort((left, right) => right.cycles - left.cycles)[0];

/** What a long pass spent most time in: a routine, or the interrupts that came meanwhile. */
function expensive(unit: WorkUnit | undefined, symbols: Symbols): string {
  if (!unit) return "";
  const byRoutine = new Map<string, number>();
  let own = 0;
  for (const [address, cycles] of unit.places) {
    const name = routine(address, symbols);
    own += cycles;
    byRoutine.set(name, (byRoutine.get(name) ?? 0) + cycles);
  }
  const [name, cycles] = [...byRoutine].reduce((left, right) => (right[1] > left[1] ? right : left), ["", 0]);
  if (unit.cycles - own > cycles) return `, ${count(unit.cycles - own)} cycles of it in interrupts`;
  const inside = [...unit.places].filter(([address]) => routine(address, symbols) === name).reduce((left, right) => (right[1] > left[1] ? right : left), [0, 0]);
  return name === "" ? "" : `, ${count(cycles)} cycles of it in ${at(inside[0], symbols)}`;
}
