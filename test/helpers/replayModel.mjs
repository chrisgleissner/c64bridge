// Replays the history of a program that ran in the model of the C64, as the check of a whole run does with VICE.
import { Replay } from "../../src/testing/review/replay.js";
import { investigate } from "../../src/debugger/diagnosis.js";
import { reportRun } from "../../src/testing/review/report.js";
import { PAL } from "../../src/debugger/timeline.js";
import { runProgram } from "./c64Model.mjs";

/** Every history entry of one input goes through the replay; `each` sees the replay before the first one. */
export function replayInput(input, each) {
  const { ram, rom, io, line, cycle } = input.start;
  const { address, bytes } = input.image;
  const replay = new Replay({ ram, rom, io, line, cycle, timing: PAL, image: { start: address, end: address + bytes.length } });
  each?.(replay);
  for (const entry of input.view.history) {
    if (replay.end) break;
    replay.step(entry.pc, entry.a, entry.x, entry.y, entry.sp, entry.flags, Number(entry.cycle), ...entry.bytes);
  }
  return replay;
}

export function replayProgram(source, frames = 60, each) {
  const [input] = runProgram(source, { frames: [frames], instructions: 1e7 });
  return { replay: replayInput(input, each), input };
}

/** The report on a program after some frames, as run_and_check makes it, without pictures. */
export function judged(source, frames = 110) {
  const { replay, input } = replayProgram(source, frames);
  const { found } = investigate({ ...input, view: { ...input.view, history: input.view.history.slice(-12_000) }, complete: false });
  return { replay, input, report: reportRun({ replay, diagnoses: [{ frame: replay.completed, found }], pictures: [], symbols: input.symbols }) };
}
