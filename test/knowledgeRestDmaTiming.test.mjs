import test from "#test/runner";
import assert from "#test/assert";
import { decodeStall, hexData, median, stallProgram } from "../scripts/hil/knowledge/cases/rest-dma-timing.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("decodeStall reads count, maximum gap, total time and the done flag", { skip: skipOnBun }, () => {
  const m = Buffer.alloc(0x100);
  m.set([25, 0, 0x34, 0x12, 0x40, 0x42, 0x0f, 0, 30, 0, 27, 0], 0);
  m[0xff] = 0xa5;
  assert.deepEqual(decodeStall(m), { gaps8: 30, gaps16: 27, stalls: 25, maxGapUs: 0x1234, totalUs: 0x0f4240, done: true });
});

test("median and hexData", { skip: skipOnBun }, () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(hexData([0, 255, 16]), "00ff10");
});

test("the stall program assembles and stays within the BASIC start address", { skip: skipOnBun }, async () => {
  const { prg } = await assemble(stallProgram());
  assert.ok(prg.length > 100 && prg.length < 600);
  assert.equal(prg[0], 0x01);
  assert.equal(prg[1], 0x08);
});
