/** Time: what a frame costs, frames that the main loop missed and interrupts that did not come. */
import { inSystem, type Replay, type WaitRecord } from "./replay.js";
import { at, count, frameAt, groups, median, percentile, RANK, routine, times, type Finding, type Judgement, type Symbols } from "./verdict.js";

/** An interval as long as this is another part of the program, not a late frame. */
const PAUSE = 20;
/** The start of a program builds the screen and the tables. */
export const START = 25;
/** So often a frame must be missed, at different moments, before it is a fault: one long frame between two levels is none. */
const REPEATED = 3;

/** The wait of a loop that runs once per frame, or once in a fixed number of frames. */
export interface Loop { readonly wait: WaitRecord; readonly frames: number; readonly late: ReadonlyArray<{ readonly frame: number; readonly took: number }> }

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
  /** A program that loads or saves waits for the drive; that is no frame that it missed. */
  const usesDrive = (from: number, to: number) => {
    for (let frame = frameAt(replay, from); frame <= frameAt(replay, to); frame += 1) if (replay.serial.has(frame)) return true;
    return false;
  };
  for (const wait of replay.waits.values()) {
    const from = wait.left.filter((cycle) => frameAt(replay, cycle) >= START);
    const intervals = from.slice(1).map((cycle, index) => (cycle - from[index]!) / frameCycles).filter((interval) => interval < PAUSE);
    if (intervals.length < 20) continue;
    const typical = median(intervals);
    const frames = Math.round(typical);
    if (frames < 1 || Math.abs(typical - frames) > 0.12) continue;
    const late = from.slice(1).flatMap((cycle, index) => {
      const took = (cycle - from[index]!) / frameCycles;
      return took > frames + 0.6 && took < PAUSE && !elsewhere(from[index]!, cycle) && !usesDrive(from[index]!, cycle) ? [{ frame: frameAt(replay, from[index]!), took }] : [];
    });
    loops.push({ wait, frames, late });
  }
  return loops;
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
  const loops = frameLoops(replay);
  const { worst } = replay;

  for (const { wait, frames, late } of loops) {
    if (groups(late.map(({ frame }) => frame)) < REPEATED) continue;
    const longest = late.reduce((left, right) => (right.took > left.took ? right : left));
    const tempo = playsIn.has(-1) ? " The music is played there, so its tempo varies." : "";
    faults.push({ rank: RANK.time, text: `The main loop (wait at ${at(wait.start, symbols)}) runs every ${frames === 1 ? "frame" : `${frames} frames`}, but was late ${times(late.length, "time")}, first in frame ${late[0]!.frame}; the longest pass took ${longest.took.toFixed(1)} frames (frame ${longest.frame})${expensive(replay, symbols)}.${tempo}` });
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
    const late = loops.reduce((sum, loop) => Math.max(sum, loop.late.length), 0);
    if (loops.length > 0) measured += faults.length > 0 ? "" : late === 0 ? ", no frame missed" : `, ${times(late, "frame")} missed`;
    if (worst && worst.cycles > frameCycles && faults.length === 0) measured += `; longest pass ${(worst.cycles / frameCycles).toFixed(1)} frames in frame ${frameAt(replay, worst.from)}${expensive(replay, symbols)}`;
    measures.push(measured);
  }
  if (parts.length > 0) measures.push(`interrupt cycles: ${parts.slice(0, 4).join(", ")}`);
  return { faults, notes: [], ...(measures.length > 0 ? { measured: measures.join("; ") } : {}) };
}

/** The routine that the longest pass spent most time in. */
function expensive({ worst }: Replay, symbols: Symbols): string {
  if (!worst) return "";
  const byRoutine = new Map<string, number>();
  for (const [address, cycles] of worst.places) {
    const name = routine(address, symbols);
    byRoutine.set(name, (byRoutine.get(name) ?? 0) + cycles);
  }
  const [name, cycles] = [...byRoutine].reduce((left, right) => (right[1] > left[1] ? right : left), ["", 0]);
  const inside = [...worst.places].filter(([address]) => routine(address, symbols) === name).reduce((left, right) => (right[1] > left[1] ? right : left), [0, 0]);
  return name === "" ? "" : `, ${count(cycles)} cycles of it in ${at(inside[0], symbols)}`;
}
