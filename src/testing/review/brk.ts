/** A BRK that enters the program's own interrupt handler: meant, or a crash that the handler hides. */
import type { ViceCpuHistoryEntry } from "../../vice/viceClient.js";
import { RTI, STACK, tellsBrk, TXS } from "./replay.js";

const BRK = 0x00;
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
    const after = op === TXS ? x : (sp + STACK[op!]!) & 0xff;
    if (Number(cycle - brk.cycle) > LONGEST || tellsBrk({ op: op!, p1: p1!, p2: p2!, x, y, sp, after }, status)) return "meant";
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
