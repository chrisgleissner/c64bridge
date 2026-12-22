/** Where the time of a frame goes: routines by raster line, interrupts, waiting and cycles that the VIC took, from the CPU history. */
import { analyzeFlow, isBranch, place, symbolAt, type Executed, type Flow } from "./flow.js";
import { handlerName, interruptOf, isSystemCode, type Symbols } from "./findings.js";
import type { ViceClient, ViceCpuHistoryEntry } from "../vice/viceClient.js";

export interface VideoTiming {
  readonly name: string;
  readonly lines: number;
  readonly cyclesPerLine: number;
}

export const PAL: VideoTiming = { name: "PAL", lines: 312, cyclesPerLine: 63 };
export const NTSC: VideoTiming = { name: "NTSC", lines: 263, cyclesPerLine: 65 };
/** By the value of the VICE resource MachineVideoStandard (machine.h, c64/c64.h). */
const STANDARDS: ReadonlyMap<number, VideoTiming> = new Map([
  [1, PAL], [2, NTSC], [3, { name: "NTSC (6567R56A)", lines: 262, cyclesPerLine: 64 }], [4, { name: "PAL-N", lines: 312, cyclesPerLine: 65 }],
]);

export async function videoTiming(client: Pick<ViceClient, "resourceGet">): Promise<VideoTiming> {
  const standard = await client.resourceGet("MachineVideoStandard").catch(() => undefined);
  return STANDARDS.get(Number(standard?.value)) ?? PAL;
}

export const cyclesPerFrame = (timing: VideoTiming): number => timing.lines * timing.cyclesPerLine;

export interface TimelineReport {
  readonly frames: number;
  readonly perFrame: string;
  readonly interrupts?: readonly string[];
  readonly routines: readonly string[];
  /** The last complete frame, `lines what`. */
  readonly timeline: readonly string[];
  readonly note?: string;
}

/** Position of the CPU when the history was read: raster line, cycle in the line and the cycle counter. */
export interface TimeBase {
  readonly line: number;
  readonly cycle: number;
}

const MAX_SEGMENTS = 18;

export function describeTimeline(history: readonly ViceCpuHistoryEntry[], memory: Uint8Array, now: TimeBase, timing: VideoTiming, symbols: Symbols): TimelineReport {
  const flow = analyzeFlow(history, memory);
  const { steps } = flow;
  const last = steps[steps.length - 1]!;
  const frameCycles = cyclesPerFrame(timing);
  // Cycle count at the top of the frame in which the CPU stopped; the last instruction took 2 to 7 cycles.
  const top = last.cycle + 4 - (now.line * timing.cyclesPerLine + now.cycle);
  const frameOf = (cycle: number) => Math.floor((cycle - top) / frameCycles);
  const lineOf = (cycle: number) => Math.floor((((cycle - top) % frameCycles) + frameCycles) % frameCycles / timing.cyclesPerLine);
  const firstFull = frameOf(steps[0]!.cycle) + 1;
  const frames = -firstFull;
  if (frames < 1) return { frames: 0, perFrame: "", routines: [], timeline: [], note: "The CPU history holds no complete frame: a checkpoint stopped the CPU before, or the computer is very busy. Repeat the call." };
  const inFrames = (step: Executed) => { const frame = frameOf(step.cycle); return frame >= firstFull && frame < 0; };

  const waiting = waitLoops(flow);
  const own = flow.frames.map(() => 0);
  const mainTime = new Map<string, { cycles: number; waits: boolean }>();
  let waited = 0;
  let stolen = 0;
  let interruptTime = 0;
  for (const step of steps) {
    if (!inFrames(step) || step.cycles === undefined) continue;
    stolen += step.stolen ?? 0;
    own[step.frame]! += step.cycles;
    if (waiting.has(step.pc)) waited += step.cycles;
    if (interruptOf(flow, step)) interruptTime += step.cycles;
  }

  // Inclusive time of calls: a callee counts for its caller, an interrupt does not count for the code it interrupted.
  const total = [...own];
  for (let index = flow.frames.length - 1; index > 0; index -= 1) {
    const frame = flow.frames[index]!;
    if (frame.kind === "jsr") total[frame.parent]! += total[index]!;
  }
  const calls = new Map<number, { count: number; cycles: number; longest: number; waits: boolean }>();
  const handlers = new Map<string, { count: number; cycles: number; longest: number; lines: Set<number> }>();
  flow.frames.forEach((frame, index) => {
    if (index === 0 || total[index] === 0 || frame.entry < 0) return;
    const entry = steps[frame.entry];
    if (!entry || !inFrames(entry)) return;
    if (frame.kind === "jsr") {
      if (isSystemCode(frame.from, flow.port)) return;
      const known = calls.get(frame.target) ?? { count: 0, cycles: 0, longest: 0, waits: waiting.has(frame.target) };
      // A routine that calls itself has its inner calls in its own time already.
      calls.set(frame.target, { ...known, count: known.count + 1, cycles: known.cycles + (callsItself(flow, frame) ? 0 : total[index]!), longest: Math.max(known.longest, total[index]!) });
      return;
    }
    const name = handlerName(flow, frame, symbols);
    const known = handlers.get(name) ?? { count: 0, cycles: 0, longest: 0, lines: new Set<number>() };
    known.lines.add(lineOf(entry.cycle));
    handlers.set(name, { ...known, count: known.count + 1, cycles: known.cycles + total[index]!, longest: Math.max(known.longest, total[index]!) });
  });
  for (const step of steps) {
    if (!inFrames(step) || step.cycles === undefined || step.frame !== 0) continue;
    const name = routineName(step.pc, symbols, flow.port);
    const known = mainTime.get(name) ?? { cycles: 0, waits: false };
    mainTime.set(name, { cycles: known.cycles + step.cycles, waits: known.waits || waiting.has(step.pc) });
  }

  const each = (cycles: number) => `${Math.round(cycles / frames)} cycles`;
  const share = (cycles: number) => `${Math.round(cycles / frames / frameCycles * 100)}%`;
  const often = (count: number) => (count % frames === 0 ? `${count / frames}x` : `${(count / frames).toFixed(1)}x`);
  const lineSpan = (lines: ReadonlySet<number>) => { const sorted = [...lines].sort((a, b) => a - b); return sorted.length > 4 ? `${sorted[0]}-${sorted[sorted.length - 1]}` : sorted.join(", "); };
  return {
    frames,
    perFrame: `${timing.name} ${frameCycles} cycles: ${share(waited)} waiting (${each(waited)} free), ${share(interruptTime)} in interrupts, ${share(stolen)} (${each(stolen)}) taken by the VIC (bad lines, sprites)`,
    ...(handlers.size ? { interrupts: [...handlers].sort((x, y) => y[1].cycles - x[1].cycles).slice(0, 8).map(([name, value]) =>
      `${name}: ${often(value.count)} per frame at line ${lineSpan(value.lines)}, ${each(value.cycles)}, longest ${value.longest}`) } : {}),
    routines: [
      ...[...calls].map(([target, value]) => ({ cycles: value.cycles, text: `JSR ${place(target, symbols)}: ${often(value.count)} per frame, ${each(value.cycles)} (${share(value.cycles)}), longest ${value.longest}${value.waits ? ", waits" : ""}` })),
      ...[...mainTime].map(([name, value]) => ({ cycles: value.cycles, text: `main code at ${name}: ${each(value.cycles)} (${share(value.cycles)})${value.waits ? ", waits" : ""}` })),
    ].filter((entry) => entry.cycles > 0).sort((x, y) => y.cycles - x.cycles).slice(0, 12).map((entry) => entry.text),
    timeline: segments(flow, steps.filter((step) => frameOf(step.cycle) === -1), waiting, lineOf, symbols),
  };
}

/** The routine of `frame` is also one of its callers. */
function callsItself(flow: Flow, frame: Flow["frames"][number]): boolean {
  for (let index = frame.parent; index > 0 && flow.frames[index]!.kind === "jsr"; index = flow.frames[index]!.parent) if (flow.frames[index]!.target === frame.target) return true;
  return false;
}

/** Name of the routine around an address: local labels such as `loop1` stay with the code above them. */
function routineName(pc: number, symbols: Symbols, port: number): string {
  return isSystemCode(pc, port) ? "ROM" : symbolAt(pc, symbols)?.replace(/\+\d+$/, "") ?? place(pc, symbols);
}

/** Addresses of short loops that only read and compare: the program waits there. */
function waitLoops(flow: Flow): Set<number> {
  const found = new Set<number>();
  const main = flow.steps;
  const passes = new Map<number, number>();
  for (let index = 0; index < main.length - 1; index += 1) {
    const step = main[index]!;
    if (!isBranch(step.op) && step.op !== 0x4c) continue;
    const target = main[index + 1]!.pc;
    if (target !== step.operand || target > step.pc || step.pc - target > 12) continue;
    const start = index - 5 < 0 ? 0 : index - 5;
    const body = main.slice(start, index + 1).filter((entry) => entry.pc >= target && entry.pc <= step.pc);
    if (body.some((entry) => (entry.access && entry.access !== "load") || changesState(entry))) continue;
    // A loop without a load is a delay, which is time spent and not time left; a jump to itself waits for an interrupt.
    if (target !== step.pc && !body.some((entry) => entry.access === "load")) continue;
    passes.set(step.pc, (passes.get(step.pc) ?? 0) + 1);
    if (passes.get(step.pc)! >= 8) for (const entry of body) found.add(entry.pc);
  }
  return found;
}

const changesState = (step: Executed) => ["INX", "INY", "DEX", "DEY", "JSR", "RTS", "PHA", "PLA", "TXA", "TYA", "ADC", "SBC"].includes(step.mnemonic) || step.mode === "absoluteX" || step.mode === "absoluteY" || step.mode === "indirectY";

function segments(flow: Flow, steps: readonly Executed[], waiting: ReadonlySet<number>, lineOf: (cycle: number) => number, symbols: Symbols): string[] {
  interface Segment { name: string; from: number; to: number; cycles: number }
  const list: Segment[] = [];
  for (const step of steps) {
    const interrupt = interruptOf(flow, step);
    let index = step.frame;
    if (!interrupt) while (index > 0 && (flow.frames[index]!.parent > 0 || flow.frames[index]!.entry < 0)) index = flow.frames[index]!.parent;
    const name = interrupt ? handlerName(flow, interrupt, symbols)
      : waiting.has(step.pc) ? `wait in ${routineName(step.pc, symbols, flow.port)}`
        : index > 0 ? place(flow.frames[index]!.target, symbols).replace(/ \(.*/, "") : routineName(step.pc, symbols, flow.port);
    const previous = list[list.length - 1];
    if (previous?.name === name) { previous.to = step.cycle; previous.cycles += step.cycles ?? 0; } else list.push({ name, from: step.cycle, to: step.cycle, cycles: step.cycles ?? 0 });
  }
  const base = (segment: Segment) => segment.name.replace(/ \.\.\.$/, "");
  // The shortest pieces join their predecessor until the list is short enough to read.
  while (list.length > MAX_SEGMENTS) {
    let shortest = 1;
    for (let index = 2; index < list.length; index += 1) if (list[index]!.cycles < list[shortest]!.cycles) shortest = index;
    const [removed] = list.splice(shortest, 1);
    const previous = list[shortest - 1]!;
    previous.to = removed!.to;
    previous.cycles += removed!.cycles;
    if (!previous.name.endsWith(" ...")) previous.name += " ...";
    const next = list[shortest];
    if (next && base(next) === base(previous)) { previous.to = next.to; previous.cycles += next.cycles; list.splice(shortest, 1); }
  }
  return list.map((segment) => {
    const [from, to] = [lineOf(segment.from), lineOf(segment.to)];
    return `${from === to ? from : `${from}-${to}`} ${segment.name}`;
  });
}
