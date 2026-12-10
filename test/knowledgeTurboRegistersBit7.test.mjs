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

test("decodeEarly turns the CIA 2 readings of the early-write program into cycles per phi2", async () => {
  const { decodeEarly, EARLY_LOOPS } = await import("../scripts/hil/knowledge/cases/turbo-registers.mjs");
  const m = Buffer.alloc(0x80);
  m[0] = 0x8f;
  const LOOP = 4 * (256 * (255 * 5 + 4 + 5) - 1 + 8) - 1;
  // Loop i counts `ticks` phi2 cycles; CIA 2 timers count down from $FFFFFFFF.
  const put = (i, ticks) => { const v = 0xffffffff - ticks; m.writeUInt16BE(v >>> 16, 0x40 + i * 4); m.writeUInt16BE(v & 0xffff, 0x42 + i * 4); };
  for (let i = 0; i < EARLY_LOOPS; i++) put(i, i === 0 ? LOOP : Math.round(LOOP / 63));
  const e = decodeEarly(m);
  assert.equal(e.d031, 0x8f);
  assert.equal(e.ratios[0], 1);
  assert.ok(Math.abs(e.ratios[1] - 63) < 0.1);
});
