import test from "#test/runner";
import assert from "#test/assert";
import { evaluate, tenths } from "../scripts/hil/knowledge/cases/uci-halt.mjs";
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
