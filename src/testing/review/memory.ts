/** Memory: stores into code and behind the program, zero page that the ROM uses as well, a stack that grows. */
import { inSystem, type Replay } from "./replay.js";
import { at, frameAt, RANK, type Finding, type Judgement, type Symbols } from "./verdict.js";
import { hex2, hex4 } from "../../debugger/flow.js";

/** Longest stretch of frames in which the highest stack pointer only falls. */
function fall(replay: Replay): { from: number; to: number; bytes: number } | undefined {
  const tops = replay.frames.map(({ sp }) => sp);
  let best: { from: number; to: number; bytes: number } | undefined;
  let from = 2;
  let values = 1;
  for (let index = 3; index < tops.length; index += 1) {
    if (tops[index]! > tops[index - 1]!) { from = index; values = 1; continue; }
    if (tops[index]! < tops[index - 1]!) values += 1;
    const bytes = tops[from]! - tops[index]!;
    if (values >= 5 && bytes >= 8 && bytes >= (best?.bytes ?? 0)) best = { from, to: index, bytes };
  }
  // A routine that is in the middle of its work goes back to the old level later.
  return best && (best.to >= tops.length - 2 || tops[best.to + 1]! - tops[best.to]! > 0x80) ? best : undefined;
}

export function judgeMemory(replay: Replay, symbols: Symbols): Judgement {
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const own = (pc: number) => !inSystem(pc, 7);
  const strays = [...replay.strays.values()].filter((store) => own(store.pc));
  for (const { pc, address, value, cycle } of strays.slice(0, 2)) {
    faults.push({ rank: RANK.memory, text: `The store at ${at(pc, symbols)} runs over its data into code: it wrote $${hex2(value)} to ${at(address, symbols)}, which was executed afterwards (frame ${frameAt(replay, cycle)}).` });
  }
  for (const { address, stored, changed, loaded, cycle } of [...replay.shared.values()].slice(0, 2)) {
    faults.push({ rank: RANK.memory, text: `The KERNAL or BASIC changed $${hex2(address)} (at $${hex4(changed)}) between the program's store at ${at(stored, symbols)} and its read at ${at(loaded, symbols)}, first in frame ${frameAt(replay, cycle)}. Use an address that the ROM leaves alone, for example $02 or $FB-$FE.` });
  }
  for (const { address, stored, loaded } of [...replay.keyed.values()].filter((byte) => !replay.shared.has(byte.address)).slice(0, 1)) {
    notes.push({ rank: RANK.memory, text: `The keyboard scan of the KERNAL runs between the store at ${at(stored, symbols)} and the read at ${at(loaded, symbols)} of $${hex2(address)}: it changes $F5 and $F6 whenever a key is down. Use another address, for example $FB-$FE.` });
  }
  const falling = fall(replay);
  if (falling && !replay.end) {
    faults.push({ rank: RANK.memory, text: `The stack grows: its pointer fell from $${hex2(replay.frames[falling.from]!.sp)} in frame ${falling.from} to $${hex2(replay.frames[falling.to]!.sp)} in frame ${falling.to} and never came back. A push without a pull, or a JSR that is left with JMP, runs again and again.` });
  }
  for (const { pc, base, highest } of [...replay.overruns.values()].slice(0, 1)) {
    notes.push({ rank: RANK.memory, text: `The indexed store at ${at(pc, symbols)} begins at ${at(base, symbols)} in the program and writes behind its end, up to $${hex4(highest)}.` });
  }
  const more = Math.max(0, strays.length - 2) + Math.max(0, replay.shared.size - 2);
  return { faults, notes, more, measured: "no store into code, stack level" };
}
