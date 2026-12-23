/** Time: what a frame costs, passes of the main loop that took longer, interrupts that did not come. */
import type { Replay, WaitRecord, WorkUnit } from "./replay.js";
import { at, count, frameAt, groups, median, percentile, routine, times, type Measurement, type Observation, type Symbols } from "./verdict.js";
import { mainLoop } from "./outcome.js";

/** An interval as long as this is another part of the program, not a late frame. */
const PAUSE = 20;
/** The start of a program builds the screen and the tables. */
export const START = 25;
/** So often something must happen, at different moments, before it is worth a line. */
const REPEATED = 3;
/** A wait for one raster line needs less than this part of the line to see it. */
const SEEN = 0.5;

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

export function frameLoops(replay: Replay): Loop[] {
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
      if (took <= frames + 0.6 || took >= PAUSE || elsewhere(from, cycle)) return;
      const pass = { frame: frameAt(replay, from), took, from };
      const handler = line === undefined ? undefined : hides(replay, line, from, came[index + 1]!, frames);
      if (handler === undefined) late.push(pass); else missed.push({ ...pass, line: line!, handler });
    });
    loops.push({ wait, frames, late, missed });
  }
  // The other waits of the loop come later as well after a line that it has missed.
  const lost = loops.flatMap(({ frames, missed }) => missed.map(({ from }) => from + frames * frameCycles));
  return loops.map((loop) => ({ ...loop, late: loop.late.filter(({ from, took }) => !lost.some((cycle) => cycle > from && cycle < from + took * frameCycles)) }));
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

const often = (frames: number) => (frames === 1 ? "every frame" : `every ${frames} frames`);

export function lookAtPace(replay: Replay, symbols: Symbols): Measurement {
  const { frameCycles, worst } = replay;
  const seen: Observation[] = [];
  const see = (weight: number, text: string) => seen.push({ weight, text });
  const share = (cycles: number) => `${Math.round((100 * cycles) / frameCycles)}%`;
  const loops = frameLoops(replay);
  /** The other waits of the same loop show the same. */
  const worstLoop = (kind: "late" | "missed") => loops.filter((loop) => groups(loop[kind].map(({ frame }) => frame)) >= REPEATED).sort((left, right) => right[kind].length - left[kind].length)[0];

  const hidden = worstLoop("missed");
  if (hidden) {
    const [{ frame, line, handler }] = hidden.missed as [(typeof hidden.missed)[number]];
    see(80, `${count(hidden.missed.length)} passes of the main loop came a frame later, first in frame ${frame}: the interrupt at ${at(handler, symbols)} ran while line ${line} went by, for which the wait at ${at(hidden.wait.start, symbols)} looks.`);
  }
  const slow = worstLoop("late");
  if (slow) {
    const longest = slow.late.reduce((left, right) => (right.took > left.took ? right : left));
    see(78, `The main loop (wait at ${at(slow.wait.start, symbols)}) comes round ${often(slow.frames)}, but ${count(slow.late.length)} passes took longer, first in frame ${slow.late[0]!.frame}, up to ${longest.took.toFixed(1)} frames (frame ${longest.frame})${expensive(slow.late.flatMap((pass) => unitOf(replay, pass) ?? []), symbols)}.`);
  }
  const again = [...replay.waits.values()].filter((wait) => wait.again.length > 0 && replay.readsOf(wait).has(0xd012)).map((wait) => ({ wait, frames: [...new Set(wait.again.map((cycle) => frameAt(replay, cycle)))].filter((frame) => frame >= START) })).sort((left, right) => right.frames.length - left.frames.length)[0];
  if (again && again.frames.length > 10) see(70, `In ${times(again.frames.length, "frame")} the main loop comes back to its wait at ${at(again.wait.start, symbols)} while the awaited line still goes by, so it runs more than once (first in frame ${again.frames[0]}).`);

  const parts: string[] = [];
  for (const handler of replay.handlers.values()) {
    if (handler.system || handler.ends.length === 0) continue;
    const starts = handler.starts.filter((start) => frameAt(replay, start) >= START);
    const beat = rhythm(starts);
    const mean = handler.cycles / handler.ends.length;
    parts.push(`${at(handler.pc, symbols)} ${count(mean)} (longest ${count(handler.longest)})`);
    // A handler that lets others in between may go on for long: the game runs in it, the music interrupts it.
    const others = [...replay.handlers.values()].some((other) => other !== handler && other.starts.some((start) => start > handler.longestAt && start < handler.longestAt + handler.longest));
    if (mean > frameCycles && starts.length >= REPEATED && !others) {
      see(85, `The interrupt handler ${at(handler.pc, symbols)} takes ${(mean / frameCycles).toFixed(1)} frames on average, up to ${count(handler.longest)} cycles; meanwhile the main program stands still.`);
      continue;
    }
    if (!beat) continue;
    const gaps: Array<{ frame: number; cycles: number; to: number }> = [];
    for (let index = beat.entries; index < starts.length; index += 1) {
      const [from, to] = [starts[index - beat.entries]!, starts[index]!];
      if (to - from >= beat.cycles * (1 + 0.5 / beat.entries) && to - from <= PAUSE * frameCycles) gaps.push({ frame: frameAt(replay, from), cycles: to - from, to: frameAt(replay, to) });
    }
    const events = groups(gaps.map(({ frame }) => frame), beat.entries + 1);
    if (events < REPEATED) continue;
    const longest = Math.max(...gaps.map(({ cycles }) => cycles));
    const files = gaps.every(({ frame, to }) => { for (let each = frame; each <= to; each += 1) if (replay.serial.has(each)) return true; return false; });
    see(files ? 40 : 76, `The interrupt handler ${at(handler.pc, symbols)} came later than its rhythm ${times(events, "time")}, first in frame ${gaps[0]!.frame}: up to ${(longest / frameCycles).toFixed(1)} frames instead of ${(beat.cycles / frameCycles).toFixed(1)}${files ? ", while the KERNAL worked on a file" : `; its longest run took ${count(handler.longest)} cycles`}.`);
  }

  const busy = replay.frames.slice(START).map((frame) => frame.busy);
  const values: string[] = [];
  if (busy.length > 0 && (mainLoop(replay) !== undefined || median(busy) < frameCycles * 0.98)) {
    const most = busy.indexOf(Math.max(...busy));
    values.push(`${count(median(busy))} cycles of work per frame (${share(median(busy))} of ${count(frameCycles)}), at most ${count(busy[most]!)} (frame ${most + START})`);
    if (worst && worst.cycles > frameCycles && !slow) values.push(`longest pass ${(worst.cycles / frameCycles).toFixed(1)} frames, in frame ${frameAt(replay, worst.from)}${expensive([worst], symbols)}`);
  }
  if (parts.length > 0) values.push(`interrupt cycles: ${parts.slice(0, 4).join(", ")}`);
  return { seen, looked: [...(loops.length > 0 ? ["main loop"] : []), ...(parts.length > 0 ? ["interrupts"] : [])], values };
}

/** How often the main loop and the interrupts of a run came round, to compare the two video standards. */
export interface Activity {
  readonly frames: number;
  readonly frameCycles: number;
  /** `work`: cycles of the usual frame. */
  readonly loop?: { readonly place: string; readonly passes: number; readonly work: number };
  readonly handler?: { readonly place: string; readonly passes: number };
}

export function activityOf(replay: Replay, symbols: Symbols): Activity {
  const loop = mainLoop(replay);
  const handler = [...replay.handlers.values()].filter(({ system }) => !system).sort((left, right) => right.starts.length - left.starts.length)[0];
  return {
    frames: replay.completed, frameCycles: replay.frameCycles,
    ...(loop ? { loop: { place: at(loop.start, symbols), passes: loop.left.length, work: workOf(loop) } } : {}),
    ...(handler ? { handler: { place: at(handler.pc, symbols), passes: handler.starts.length } } : {}),
  };
}

/** Cycles from the end of a wait to the next one, in the usual pass. */
const workOf = ({ left, came }: WaitRecord) => Math.round(median(left.slice(0, -1).map((cycle, index) => came[index + 1]! - cycle)));

/** The work that made a pass long; undefined when it was something else. */
const unitOf = (replay: Replay, { from, took }: LatePass): WorkUnit | undefined =>
  replay.long.filter((unit) => unit.from >= from && unit.from < from + took * replay.frameCycles).sort((left, right) => right.cycles - left.cycles)[0];

/** What long passes spent most time in: a routine, or the interrupts that came meanwhile. */
function expensive(units: readonly WorkUnit[], symbols: Symbols): string {
  if (units.length === 0) return "";
  const byRoutine = new Map<string, Map<number, number>>();
  let own = 0;
  for (const { places } of units) for (const [address, cycles] of places) {
    const name = routine(address, symbols);
    const known = byRoutine.get(name) ?? new Map<number, number>();
    byRoutine.set(name, known.set(address, (known.get(address) ?? 0) + cycles));
    own += cycles;
  }
  const sum = (places: ReadonlyMap<number, number>) => [...places.values()].reduce((left, right) => left + right, 0);
  const all = units.reduce((total, { cycles }) => total + cycles, 0);
  const [most] = [...byRoutine.values()].sort((left, right) => sum(right) - sum(left));
  const spent = most ? sum(most) : 0;
  const part = (cycles: number) => `, ${Math.round((100 * cycles) / all)}% of it`;
  if (all - own > spent) return `${part(all - own)} in interrupts`;
  return most ? `${part(spent)} in ${at([...most].sort((left, right) => right[1] - left[1])[0]![0], symbols)}` : "";
}
