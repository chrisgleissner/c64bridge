// The replay of a CPU history: memory, chips, interrupts and time of the whole run, against a model of the C64 that
// executes the program itself and does not know the replay.
import test from "#test/runner";
import assert from "#test/assert";
import { CORRECT } from "./fixtures/debugCorpus.mjs";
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
