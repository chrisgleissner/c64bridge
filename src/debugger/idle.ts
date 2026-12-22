/** Recognizes that a program has nothing left to do, so that its idle time does not hide its work. */
import type { ViceCpuHistoryEntry } from "../vice/viceClient.js";
import { hasOwnHandler, isKernalInput } from "./code.js";
import { hotLoop, interruptOf, type Symbols } from "./findings.js";
import { analyzeFlow, place, type Executed } from "./flow.js";

export interface IdleLoop {
  readonly start: number;
  readonly end: number;
  /** Nothing that the loop reads can change any more; otherwise it waits for a key, a joystick or a raster line. */
  readonly stuck: boolean;
  readonly text: string;
}

const isChip = (address: number) => address >= 0xd000 && address < 0xe000;
/**
 * Raster position ($D011, $D012), and keyboard and joysticks ($DC00, $DC01) with their mirrors. A wait for them either ends
 * within a frame or lasts until somebody presses a key. Every other chip can answer later: a disk drive on $DD00 needs
 * seconds until its motor runs, and a timer or the clock counts as long as it was told to.
 */
const answersNow = (address: number) => (address < 0xd400 && [0x11, 0x12].includes(address & 0x3f)) || (address >= 0xdc00 && address < 0xdd00 && (address & 0x0f) < 2);
const isClock = (address: number) => address >= 0xa0 && address <= 0xa2;

const sameState = (one: Executed, other: Executed) => one.a === other.a && one.x === other.x && one.y === other.y && one.sp === other.sp && one.p === other.p;

/** The loop at the end of `history`, when the program changes nothing in it and its registers repeat. */
export function idleLoop(history: readonly ViceCpuHistoryEntry[], memory: Uint8Array, symbols: Symbols): IdleLoop | undefined {
  const flow = analyzeFlow(history, memory);
  const loop = hotLoop(flow, symbols);
  if (!loop) return undefined;
  const steps = flow.steps.filter((step) => !interruptOf(flow, step) && step.pc >= loop.start && step.pc <= loop.end).slice(-240);
  if (steps.some((step) => step.access !== undefined && step.access !== "load")) return undefined;
  const heads = steps.filter((step) => step.pc === loop.start);
  const last = heads[heads.length - 1];
  // A delay loop counts, so its registers differ from pass to pass.
  if (!last || heads.length < 3 || !heads.slice(-4, -1).every((head) => sameState(head, last))) return undefined;
  if (hasOwnHandler(memory, (last.p & 4) !== 0)) return undefined;
  const reads = [...new Set(steps.flatMap((step) => (step.access === "load" && step.ea !== undefined ? [step.ea] : [])))];
  if (reads.some((address) => isClock(address) || (isChip(address) && !answersNow(address)))) return undefined;
  const inputs = reads.filter((address) => isChip(address) || isKernalInput(address));
  const names = (addresses: readonly number[]) => addresses.slice(0, 3).map((address) => place(address, symbols)).join(", ");
  return {
    start: loop.start, end: loop.end, stuck: inputs.length === 0,
    text: `waits at ${place(loop.start, symbols)}${inputs.length ? ` for ${names(inputs)}` : reads.length ? ` for ${names(reads)}, which nothing changes` : ""}`,
  };
}

/** True when the main program executed nothing but the loop. */
export function stayedIn(history: readonly ViceCpuHistoryEntry[], memory: Uint8Array, loop: IdleLoop): boolean {
  const flow = analyzeFlow(history, memory);
  return flow.steps.every((step) => (step.pc >= loop.start && step.pc <= loop.end) || interruptOf(flow, step) !== undefined);
}
