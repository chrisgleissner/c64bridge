import test from "node:test";
import assert from "node:assert/strict";
import { BIT7_LOOPS, bit7Failures } from "../scripts/hil/knowledge/cases/turbo-registers.mjs";

const run = (afterD07b, ratio = (l) => (l.d031 || l.display === "blank" ? 1 : l.display === "screen on" ? 0.945 : 0.905)) =>
  ({ afterD07b, read03: 3, read83: 0x83, ratios: BIT7_LOOPS.map((l) => ({ ...l, ratio: ratio(l) })) });

test("bit7Failures: a wrong $D07B load and stalls that bit 7 does not remove fail", () => {
  const ok = { Enabled: run(0x03), Disabled: run(0x83) };
  assert.deepEqual(bit7Failures(ok), []);
  assert.equal(bit7Failures({ ...ok, Disabled: run(0x03) }).length, 1);
  assert.equal(bit7Failures({ ...ok, Enabled: run(0x03, (l) => (l.display === "blank" ? 1 : l.display === "screen on" ? 0.945 : 0.905)) }).length, 2);
});
