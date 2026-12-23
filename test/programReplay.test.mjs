// The replay of a CPU history: memory, chips, interrupts and time of the whole run, against a model of the C64 that
// executes the program itself and does not know the replay.
import test from "#test/runner";
import assert from "#test/assert";
import { CORRECT } from "./fixtures/debugCorpus.mjs";
import { PAL } from "../src/debugger/timeline.js";
import { lookAtMemory } from "../src/testing/review/memory.js";
import { Replay } from "../src/testing/review/replay.js";
import { judged } from "./helpers/replayModel.mjs";

const differing = (left, right, from, to) => {
  const found = [];
  for (let address = from; address < to; address += 1) if (left[address] !== right[address]) found.push(`$${address.toString(16)}: ${left[address]} not ${right[address]}`);
  return found.slice(0, 5);
};

for (const [name, source] of Object.entries(CORRECT)) {
  test(`the replay of ${name} ends with the memory of the machine, and finds no fault in it`, () => {
    const { replay, input, report } = judged(source, 60);
    assert.deepEqual(report.faults, []);
    const last = input.view.history[input.view.history.length - 1];
    assert.equal(replay.last, Number(last.cycle));
    // The last instruction has been executed by the model and waits in the replay for its successor.
    const { registers } = input.view;
    replay.step(registers.pc, registers.a, registers.x, registers.y, registers.sp, registers.p, Number(last.cycle) + 4, 0xea, 0, 0);
    assert.deepEqual(differing(replay.ram, input.ram, 2, 0x100), [], "zero page");
    assert.deepEqual(differing(replay.ram, input.ram, 0x200, 0x10000), [], "memory");
    const stack = 0x100 + registers.sp + 1;
    assert.deepEqual(differing(replay.ram, input.ram, stack, 0x1f0).filter((text) => !text.startsWith("$1f")), [], "stack in use");
    // The model gives $D011 and $D012 as the beam has them.
    for (const register of [0x15, 0x16, 0x18, 0x1a, 0x20, 0x21, 0x400, 0x404, 0x418, 0xd00]) {
      if (register !== 0x1a) assert.equal(replay.io[register] & 0x0f, input.io[register] & 0x0f, `$${(0xd000 + register).toString(16)}`);
    }
    assert.equal(replay.end, undefined);
    assert.ok(replay.completed >= 59 && replay.completed <= 60, `${replay.completed} frames`);
  });
}

test("a pointer in $F5 that the keyboard scan can change is named, also while no key is down", () => {
  const replay = new Replay({ ram: new Uint8Array(0x10000).fill(7, 1, 2), rom: new Uint8Array(0x10000), io: new Uint8Array(0x1000), line: 0, cycle: 0, timing: PAL });
  const trace = (scan) => [[0xc000, 0x85, 0xf5], [0xc002, 0x85, 0xf6], ...(scan ? [[0xea87, 0xa9, 0x00]] : []), [0xc004, 0xb1, 0xf5], [0xc006, 0xea, 0]];
  let cycle = 0;
  const play = (steps) => { for (const [pc, ...bytes] of steps) replay.step(pc, 4, 0, 0, 0xf0, 0x20, cycle += 4, ...bytes, 0); };
  play(trace(false));
  assert.equal(replay.keyed.size, 0);
  play(trace(true));
  assert.deepEqual(replay.keyed.get(0xf5), { address: 0xf5, stored: 0xc000, loaded: 0xc004 });
  assert.match(lookAtMemory(replay, new Map([[0xc000, "main"]])).seen.map(({ text }) => text).join("\n"), /^The keyboard scan of the KERNAL, which changes \$F6 while a key is down, runs between the store at main\+2 \(\$C002\) and the read at main\+4 \(\$C004\)\./m);
});
