/** A BRK that enters the program's own interrupt handler: meant, or a crash that the handler hides. */
import type { ViceCpuHistoryEntry } from "../../vice/viceClient.js";
import { RTI, STACK, tellsBrk } from "./replay.js";

const BRK = 0x00;
/** The next instruction is a BRK (see the condition in VICE's monitor/mon_parse.y). */
export const AT_BRK = "@cpu:(PC) == $00";
/** Frames after which a BRK whose fate is still open has a use in the program. */
export const OPEN_FRAMES = 4;

export function brkText(place: (address: number) => string, pc: number, handler?: number): string {
  return `the program crashed: BRK at ${place(pc)}${handler === undefined ? "" : `; the interrupt handler ${place(handler)} took it for an interrupt, because it does not test the B flag`}`;
}

/** A handler that has not come back after this time, in cycles, does not: it starts the program again, for example. */
const LONGEST = 40_000;

/**
 * What became of the BRK at `pc`, from the instructions since then: "meant" for one that its handler expects, "open" when
 * the history ends too soon, and else a crash, with the handler that took it for an interrupt.
 */
export function fateOfBrk(history: readonly ViceCpuHistoryEntry[], pc: number, memory: Uint8Array): "meant" | "open" | { readonly handler?: number } {
  const index = history.findIndex((step) => step.pc === pc && step.bytes[0] === BRK);
  // The CPU stands in front of it.
  if (index < 0) return "open";
  const [brk, first] = [history[index]!, history[index + 1]];
  if (!first) return "open";
  const handler = first.pc;
  // The vector leads to nothing that is a program.
  if (handler < 0x0200 || memory[handler] === BRK) return {};
  const over = Number(history[history.length - 1]!.cycle - brk.cycle) > LONGEST;
  const status = 0x100 | ((first.sp + 1) & 0xff);
  for (let at = index + 1; at + 1 < history.length; at += 1) {
    const { bytes: [op, p1, p2], x, y, sp, cycle } = history[at]!;
    if (Number(cycle - brk.cycle) > LONGEST || tellsBrk({ op: op!, p1: p1!, p2: p2!, x, y, after: history[at + 1]!.sp }, status)) return "meant";
    if (op !== RTI || 0x101 + sp !== status) continue;
    // Only a handler that serves interrupts as well was not made for a BRK.
    const serves = history.some((step, turn) => {
      const before = history[turn - 1];
      return before !== undefined && step.pc === handler && before.bytes[0] !== BRK && step.sp === ((before.sp + STACK[before.bytes[0]!]! - 3) & 0xff);
    });
    return serves ? { handler } : over ? "meant" : "open";
  }
  return over ? "meant" : "open";
}
