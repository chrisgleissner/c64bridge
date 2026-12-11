import test from "node:test";
import assert from "node:assert/strict";
import { LOOP_CYCLES, decodeTod, program, readbackFailures, timerCode, timerFailures, todFailures } from "../scripts/hil/knowledge/cases/cia-timers-tod.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";

test("the program assembles", async () => {
  const { prg } = await assemble(program());
  assert.ok(prg.length > 500 && prg.length < 3000, String(prg.length));
});

test("timerCode uses the registers of timer A or B of the CIA", () => {
  assert.match(timerCode(0xdc00, "A", 0, 0), /sta \$dc05/);
  assert.match(timerCode(0xdd00, "B", 0, 0), /sta \$dd07/);
  assert.match(timerCode(0xdd00, "B", 0, 0), /sta \$dd0f/);
});

test("timerFailures: a high-byte write that loads the counter while running, or no reload, fails", () => {
  const ok = [0xff, 0x22, 0x11, 0x01, 0x7f, 0xdc, 0x7f, 0xf0];
  assert.deepEqual(timerFailures("t", ok), []);
  assert.equal(timerFailures("t", [...ok.slice(0, 3), 0x7f, ...ok.slice(4)]).length, 1, "running write loaded the counter");
  assert.equal(timerFailures("t", [...ok.slice(0, 4), 0x01, ...ok.slice(5)]).length, 1, "no reload");
  assert.equal(timerFailures("t", [0x11, ...ok.slice(1)]).length, 1, "low write loaded");
  assert.equal(timerFailures("t", [...ok.slice(0, 6), 0x7f, 0xdc]).length, 1, "no force load");
});

// Counter of period 4097 read by the loop: 256 loops, 35 cycles apart; the reads are at cycles 3, 12 and 21 of a loop.
function simulate({ tear = true }) {
  const h1 = [], lo = [], h2 = [];
  const at = (t) => (((4096 - (t % 4097)) % 4097) + 4097) % 4097;
  for (let i = 0; i < 256; i++) {
    const t0 = 1000 + i * LOOP_CYCLES;
    h1.push(at(t0 + (tear ? 3 : 12)) >> 8);
    lo.push(at(t0 + 12) & 255);
    h2.push(tear ? at(t0 + 21) >> 8 : at(t0 + 12) >> 8);
  }
  return { h1, lo, h2 };
}

test("readbackFailures accepts a running counter read high, low, high and refuses a constant or inconsistent one", () => {
  assert.deepEqual(readbackFailures(simulate({})), []);
  assert.ok(readbackFailures(simulate({ tear: false })).some((x) => /no loop saw a borrow/.test(x)), "a counter that does not run between the reads");
  const bad = simulate({});
  bad.lo = bad.lo.map((v, i) => (i % 5 === 0 ? (v + 7) & 255 : v));
  assert.ok(readbackFailures(bad).some((x) => /do not/.test(x)));
});

test("decodeTod and todFailures", () => {
  const m = Buffer.from([0x91, 0x11, 0x00, 0x05, 0x00, 0x05, 0x00, 0x10, 0x00, 0x05, 0x01, 0x00, 0x01, 0x00, 0x01, 0x05]);
  const t = decodeTod(m);
  assert.deepEqual(t.halted, [5, 5]);
  assert.deepEqual(todFailures(t), []);
  assert.ok(todFailures({ ...t, halted: [5, 9] }).some((x) => /moved/.test(x)));
  assert.ok(todFailures({ ...t, restarted: 2 }).some((x) => /after the tenths/.test(x)));
  assert.ok(todFailures({ ...t, fresh: 6 }).some((x) => /latch/.test(x)));
  assert.ok(todFailures({ ...t, alarmAfter: t.alarmBefore }).some((x) => /alarm mode/.test(x)));
  assert.ok(todFailures({ ...t, pm: 0x11 }).some((x) => /TODHR read/.test(x)));
});
