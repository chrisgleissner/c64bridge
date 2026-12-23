/** Memory: stores into code and behind the program, zero page that the ROM uses as well, a stack that grows. */
import type { Replay } from "./replay.js";
import { at, frameAt, type Measurement, type Observation, type Symbols } from "./measurement.js";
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

export function lookAtMemory(replay: Replay, symbols: Symbols): Measurement {
  const seen: Observation[] = [];
  const see = (weight: number, text: string) => seen.push({ weight, text });
  for (const { pc, address, value, cycle } of replay.strays.values()) {
    see(80, `A loop with the store at ${at(pc, symbols)}, which began in data, wrote $${hex2(value)} into the code at ${at(address, symbols)}, and that was executed afterwards (frame ${frameAt(replay, cycle)}).`);
  }
  for (const { address, stored, changed, loaded, cycle } of replay.shared.values()) {
    see(75, `$${hex2(address)} was changed by the ROM (at $${hex4(changed)}) between the program's store at ${at(stored, symbols)} and its read at ${at(loaded, symbols)}, first in frame ${frameAt(replay, cycle)}.`);
  }
  for (const { address, stored, loaded } of [...replay.keyed.values()].filter((byte) => !replay.shared.has(byte.address))) {
    see(30, `The keyboard scan of the KERNAL, which changes $${hex2(address)} while a key is down, runs between the store at ${at(stored, symbols)} and the read at ${at(loaded, symbols)}.`);
  }
  const falling = fall(replay);
  if (falling && !replay.end) {
    see(95, `The stack grows: its pointer fell from $${hex2(replay.frames[falling.from]!.sp)} in frame ${falling.from} to $${hex2(replay.frames[falling.to]!.sp)} in frame ${falling.to} and never came back, as after a push without a pull or a JSR that is left with JMP.`);
  }
  for (const { pc, base, highest } of [...replay.overruns.values()].slice(0, 1)) {
    see(10, `The indexed store at ${at(pc, symbols)} begins at ${at(base, symbols)} in the program and writes behind its end, up to $${hex4(highest)}.`);
  }
  return { seen, looked: ["stores into code", "stack"], values: [] };
}
