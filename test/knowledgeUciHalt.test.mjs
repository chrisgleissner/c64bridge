import test from "#test/runner";
import assert from "#test/assert";
import { LOSS, MIN_COMMANDS, SAVED_SIZE, evaluate, tenths } from "../scripts/hil/knowledge/cases/uci-halt.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { program } from "../scripts/hil/knowledge/cases/uci-halt.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("tenths converts BCD seconds and tenths", { skip: skipOnBun }, () => {
  assert.equal(tenths(0x05, 0x03), 53);
  assert.equal(tenths(0x12, 0x00), 120);
});

test("evaluate reports a halt only when the cycles per tenth fall by more than 5 %", { skip: skipOnBun }, () => {
  const ref = { irqs: 5000, tenths: 50 };
  assert.equal(evaluate(ref, { irqs: 5000, tenths: 50 }).halted, false);
  assert.equal(evaluate(ref, { irqs: 4800, tenths: 50 }).halted, false);
  assert.equal(evaluate(ref, { irqs: 2000, tenths: 51 }).halted, true);
  assert.equal(evaluate(ref, { irqs: 2000, tenths: 40 }).spanOk, false);
});

test("the halt program assembles", { skip: skipOnBun }, async () => {
  assert.ok((await assemble(program())).prg.length < 0x1000);
});

test("the control must show a loss of more than half, else a missing halt proves nothing", { skip: skipOnBun }, () => {
  const ref = { irqs: 5000, tenths: 50 };
  assert.equal(evaluate(ref, { irqs: 4950, tenths: 50 }, { irqs: 10, tenths: 180 }).controlOk, true);
  assert.equal(evaluate(ref, { irqs: 4950, tenths: 50 }, { irqs: 9000, tenths: 180 }).controlOk, false);
  assert.equal(evaluate(ref, { irqs: 4950, tenths: 50 }, { irqs: 10, tenths: 20 }).controlOk, false);
});

test("a loss of 10 % is a halt, 4 % is not (the limit is 5 %)", { skip: skipOnBun }, () => {
  const ref = { irqs: 5000, tenths: 50 };
  assert.equal(LOSS, 0.05);
  assert.equal(evaluate(ref, { irqs: 4500, tenths: 50 }).halted, true);
  assert.equal(evaluate(ref, { irqs: 4800, tenths: 50 }).halted, false);
});

test("the saves must have succeeded: commands, failures and the file size each fail the verdict", { skip: skipOnBun }, () => {
  const ref = { irqs: 5000, tenths: 50 }, run = { irqs: 4950, tenths: 50 };
  const good = { commands: MIN_COMMANDS, failures: 0, fileSize: SAVED_SIZE };
  assert.equal(evaluate(ref, run, undefined, good).savesOk, true);
  assert.equal(evaluate(ref, run, undefined, { ...good, commands: MIN_COMMANDS - 1 }).savesOk, false);
  assert.equal(evaluate(ref, run, undefined, { ...good, failures: 1 }).savesOk, false);
  assert.equal(evaluate(ref, run, undefined, { ...good, fileSize: SAVED_SIZE - 1 }).savesOk, false);
  assert.equal(evaluate(ref, run, undefined, { ...good, fileSize: -1 }).savesOk, false);
});
