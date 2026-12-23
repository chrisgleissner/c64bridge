/**
 * What became of the program, for the first line of the report: it goes on, stands still, or came to an end. Everything here
 * follows from what the CPU executed, whatever the program is meant to be. What is a fault in every program is named as one.
 */
import { handlerMayChange, isKernalInput, walkCode } from "../../debugger/code.js";
import { codePlace } from "../../debugger/flow.js";
import { inSystem, type HandlerRecord, type Replay, type WaitRecord } from "./replay.js";
import { at, count, frameAt, median, times, type Symbols } from "./measurement.js";

export interface Outcome {
  readonly text: string;
  /** What is wrong with it, whatever the program wants. */
  readonly fault?: string;
  /** What diagnose calls the reason for the fault. */
  readonly cause?: string;
  /** The program goes on in a loop that came round again and again. */
  readonly turns?: true;
}

/** Without a pass for so many frames a loop does not turn any more, as far as the run shows. */
const GONE = 50;
/** Passes without which a loop is no main loop of a program that was running. */
const RUNNING = 50;
/** So long a loop that only looks at the beam must turn before no line can end it, in frames. */
const FOREVER = 10;
/** A wait for one raster line needs less than this part of the line to see it. */
const SEEN = 0.5;
/** Frames after which a main program that has left its memory for a place without code does not come back. */
const AWAY = 20;
/** So many interrupts one behind the other, with less than this number of cycles between them, leave the main program no time. */
const AT_ONCE = 100;
const NO_TIME = 20;
const JSR = 0x20;
const SETS_FLAG = new Set([0x18, 0x38, 0xb8]);
const LOADS = new Set([0xa9, 0xa2, 0xa0]);
const RASTER = new Set([0xd011, 0xd012]);

/** The loop in which the main program waits that came round most often. */
export const mainLoop = (replay: Replay): WaitRecord | undefined => [...replay.waits.values()].filter(({ left }) => left.length > 0).sort((left, right) => right.left.length - left.left.length)[0];

/** `, every frame` or `, every 2 frames`, when the passes have a rhythm. */
function rhythm(replay: Replay, { left, again }: WaitRecord): string {
  const intervals = left.slice(1).map((cycle, index) => (cycle - left[index]!) / replay.frameCycles);
  if (intervals.length < 20 || again.length > left.length / 50) return "";
  const typical = median(intervals);
  const frames = Math.round(typical);
  const usual = (intervals.length * frames) / intervals.reduce((sum, interval) => sum + interval, 0);
  return frames >= 1 && Math.abs(typical - frames) < 0.12 ? `, ${usual > 0.98 ? "" : "mostly "}${frames === 1 ? "once per frame" : `every ${frames} frames`}` : "";
}

/** The program's own interrupt handlers that came in the last frames. */
const working = ({ handlers, last, frameCycles }: Replay): HandlerRecord[] => [...handlers.values()].filter(({ system, starts }) => !system && last - starts[starts.length - 1]! < GONE * frameCycles);

/**
 * An interrupt that comes again as soon as its handler has ended, so that the main program has executed nothing for many frames.
 * `since`: the last instruction of the main program.
 */
function starved(replay: Replay): { handler: HandlerRecord; since: number } | undefined {
  const { last, frameCycles } = replay;
  const handler = working(replay)[0];
  if (!handler) return undefined;
  const { starts, ends } = handler;
  const first = Math.max(1, starts.length - AT_ONCE);
  if (starts.length - first < AT_ONCE - 1 || last - starts[first]! > GONE * frameCycles) return undefined;
  for (let index = first; index < starts.length; index += 1) if (!(starts[index]! - ends[index - 1]! < NO_TIME)) return undefined;
  let since = replay.first;
  for (const cycle of replay.lastRun) if (cycle > since) since = cycle;
  return last - since > GONE * frameCycles ? { handler, since } : undefined;
}

/** What the loop at `wait` looks at. It can turn there on purpose, with all work in interrupts. */
function waitsFor(replay: Replay, wait: WaitRecord, symbols: Symbols): string {
  const reads = [...replay.readsOf(wait)];
  if (reads.every((address) => address >= 0xc5 && address <= 0xcb)) return "for a key";
  if (reads.some((address) => address === 0xdc00 || address === 0xdc01)) return "for the joystick or a key";
  return `and looks at ${reads.map((address) => at(address, symbols)).join(", ")}`;
}

/** The main program turns in a loop that only looks at the raster beam, which has passed all lines many times. */
function waitsForNoLine(replay: Replay, symbols: Symbols): { since: number; text: string } | undefined {
  const { waitsAt: wait, frameCycles, last, timing: { name, lines } } = replay;
  if (!wait || last - wait.since < FOREVER * frameCycles) return undefined;
  const reads = [...replay.readsOf(wait)];
  if (reads.length === 0 || !reads.every((address) => RASTER.has(address))) return undefined;
  const hidden = alwaysHidden(replay);
  return { since: wait.since, text: `the wait at ${at(wait.start, symbols)} for the raster beam never ends: ${hidden
    ? `the interrupt handler ${at(hidden.handler, symbols)} runs in every frame while line ${hidden.line} goes by`
    : `no line fulfils it. ${name} has lines 0 to ${lines - 1}`}.` };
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
  const line = covered.findIndex((frames_) => frames_ >= frames);
  return line < 0 ? undefined : { line, handler };
}

/**
 * The loop in which the main program does the same again and again. `endless`: it has a way out, a branch that leads or goes on
 * elsewhere, and nothing can make it take that. A loop without one is meant to go on.
 */
function repeats(replay: Replay): { since: number; from: number; to: number; endless: boolean } | undefined {
  const { standstill, last, frameCycles } = replay;
  if (!standstill?.holds(last, frameCycles) || standstill.rom) return undefined;
  const { places, reads } = standstill;
  let since = replay.first;
  replay.lastRun.forEach((cycle, pc) => { if (cycle > since && !places.has(pc)) since = cycle; });
  const memory = replay.view();
  // `clc / bcc loop` and `bne *` are jumps that a program uses to rest.
  const jumps = (pc: number) => (places.has(pc - 1) && SETS_FLAG.has(memory[pc - 1]!)) || (places.has(pc - 2) && LOADS.has(memory[pc - 2]!)) || (places.size === 1 && reads.size === 0);
  const exit = [...places].some((pc) => (memory[pc]! & 0x1f) === 0x10 && !jumps(pc) && ![pc + 2, pc + 2 + (memory[pc + 1]! << 24 >> 24)].every((next) => places.has(next & 0xffff)));
  const code = { handlers: walkCode(memory, replay.handlers.keys(), replay.port) };
  // With the interrupts disabled, as in a handler that hangs, only one that came nevertheless can change something.
  const interrupted = !replay.masked || [...replay.handlers.values()].some(({ starts }) => starts[starts.length - 1]! > Math.max(since, replay.stays?.cycle ?? 0));
  // Nobody can tell where a store through a pointer goes; the KERNAL has none that matters.
  const own = [...replay.handlers.values()].flatMap(({ system, pc }) => (system ? [] : [pc]));
  const anywhere = !replay.masked && [...walkCode(memory, own, replay.port).values()].some(({ access, mode }) => access !== undefined && access !== "load" && mode.startsWith("indirect"));
  const open = anywhere || [...reads].some((address) => (interrupted && replay.byInterrupt[address] !== 0) || (!replay.masked && isKernalInput(address)) || handlerMayChange(replay, code, memory, address, replay.masked));
  return { since, from: Math.min(...places), to: Math.max(...places), endless: exit && !open };
}

export function outcomeOf(replay: Replay, symbols: Symbols, { played = Number.NEGATIVE_INFINITY, error }: { readonly played?: number; readonly error?: string } = {}): Outcome {
  const { end, returned, left, frameCycles, last, completed, timing: { name } } = replay;
  const frames = `${times(completed, "frame")} (${name})`;
  const place = (address: number) => codePlace(address, symbols);
  const basicLine = replay.ram[0x39]! | (replay.ram[0x3a]! << 8);
  const loop = mainLoop(replay);
  const passes = loop && loop.left.length > 1 && `${count(loop.left.length)} passes of its main loop at ${at(loop.start, symbols)}`;
  // A loop that nobody told to end, and that was running until `cycle`.
  const broken = (cycle: number, how: string) => (loop && loop.left.length >= RUNNING && cycle - loop.left[loop.left.length - 1]! < 3 * frameCycles && frameAt(replay, cycle) - played > GONE
    ? { fault: `The main loop at ${at(loop.start, symbols)} ended after ${count(loop.left.length)} passes without an input: ${how}.` } : {});
  if (end) {
    const frame = `in frame ${frameAt(replay, end.cycle)} (${name})`;
    if (end.kind !== "reset") return { text: `The program ${end.kind === "jam" ? "jammed" : "crashed with BRK"} ${frame}` };
    const how = `${inSystem(end.pc, replay.port) ? `SYS in line ${basicLine}` : place(end.pc)} went to $FCE2`;
    return { text: `The program reset the machine ${frame}: ${how}`, ...broken(end.cycle, how) };
  }
  if (returned) {
    const frame = frameAt(replay, returned.cycle);
    const goesOn = working(replay)[0];
    const text = `The program ${error ? `ended with ${error}` : "returned to BASIC"} in frame ${frame} (${name})${error || returned.from === 0 ? "" : `, from ${place(returned.from)}`}${goesOn ? `; its interrupt ${at(goesOn.pc, symbols)} goes on` : ""}`;
    return { text, ...(error ? {} : broken(returned.cycle, `${place(returned.from)} returned to BASIC`)) };
  }
  if (left?.unknown && last - left.cycle > AWAY * frameCycles) {
    return { text: `${frames}: the program left its memory in frame ${frameAt(replay, left.cycle)} and never came back`, fault: `${place(left.pc)} went to ${place(left.to)}, where nothing was loaded or written.` };
  }
  const without = starved(replay);
  if (without) {
    const irq = at(without.handler.pc, symbols);
    return {
      text: `${frames}: the main program stands still since frame ${frameAt(replay, without.since)}${passes ? `, after ${passes}` : ""}, because its interrupt ${irq} takes all the time`,
      fault: `${irq} starts again as soon as it has ended, ${times(without.handler.starts.length, "time")}.`,
      cause: "irq_not_acknowledged",
    };
  }
  const beam = waitsForNoLine(replay, symbols);
  if (beam) return { text: `${frames}: the program hangs since frame ${frameAt(replay, beam.since)}${passes ? `, after ${passes}` : ""}`, fault: `${beam.text[0]!.toUpperCase()}${beam.text.slice(1)}` };
  const loops = repeats(replay);
  const goesOn = working(replay);
  const interrupts = goesOn.length > 0 ? `; its interrupt ${at(goesOn[0]!.pc, symbols)} came ${times(goesOn[0]!.starts.length, "time")}, to the end` : "";
  if (loops?.endless) {
    const { stays } = replay;
    const range = `${place(loops.from)}${loops.to > loops.from ? ` to ${place(loops.to)}` : ""}`;
    return {
      text: `${frames}: the program hangs since frame ${frameAt(replay, loops.since)}${stays ? ` in its interrupt handler ${at(stays.pc, symbols)}` : ""}${passes ? `, after ${passes}` : ""}${stays ? "" : interrupts}`,
      fault: `The loop from ${range} never ends: nothing that it tests changes any more.`,
    };
  }
  const recent = [...replay.waits.values()].filter((wait) => wait.left.length > 0 && last - wait.left[wait.left.length - 1]! < GONE * frameCycles).sort((one, other) => other.left.length - one.left.length)[0];
  if (recent) {
    const lastPass = recent.left[recent.left.length - 1]!;
    // A pass that is longer than every one before may never end.
    const longest = recent.left.reduce((most, cycle, index) => Math.max(most, index > 0 ? cycle - recent.left[index - 1]! : 0), 2 * frameCycles);
    return { text: `${frames}: the main loop at ${at(recent.start, symbols)} ran ${times(recent.left.length + recent.again.length, "time")}${rhythm(replay, recent)}, ${last - lastPass > longest + frameCycles ? `the last time in frame ${frameAt(replay, lastPass)}` : "to the end"}`, turns: true };
  }
  const before = passes ? `, after ${passes}` : "";
  const access = [...replay.serial].some((frame) => frame >= completed - GONE);
  const { waitsAt: wait } = replay;
  if (wait && last - wait.since > GONE * frameCycles && (replay.ram[wait.start] === JSR || replay.readsOf(wait).size > 0)) return { text: `${frames}: the program waits at ${at(wait.start, symbols)} ${waitsFor(replay, wait, symbols)} since frame ${frameAt(replay, wait.since)}${before}${interrupts}` };
  if (loops) return { text: `${frames}: the main program ${loops.from === loops.to ? `rests at ${place(loops.from)}` : `only repeats the same loop, ${place(loops.from)} to ${place(loops.to)},`} since frame ${frameAt(replay, loops.since)}${before}${interrupts}` };
  const own: number[] = [];
  replay.lastRun.forEach((cycle, pc) => { if (last - cycle < GONE * frameCycles) own.push(pc); });
  if (access) return { text: `${frames}: at the end the KERNAL works on a file for the program${before}` };
  if (own.length === 0) return { text: `${frames}: ${replay.port & 1 && replay.ram[0x3a] !== 0xff ? `BASIC is in line ${basicLine} at the end` : replay.asksForKey ? "the program waits for a key in the KERNAL" : "at the end only the ROM runs"}${interrupts}` };
  return { text: `${frames}: the main program never waited${loop ? ` since frame ${frameAt(replay, loop.left[loop.left.length - 1]!)}, the last time that its loop at ${at(loop.start, symbols)} ran` : ""}, and ran between ${place(own[0]!)} and ${place(own[own.length - 1]!)} at the end${interrupts}` };
}
