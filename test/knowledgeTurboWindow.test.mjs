import test from "node:test";
import assert from "node:assert/strict";
import { PHI2, decodeWindow, holdFailures, windowFailures } from "../scripts/hil/knowledge/cases/turbo-window.mjs";

test("decodeWindow reads the clock and the probe lengths", () => {
  const m = Buffer.alloc(15);
  m[12] = 0; m[13] = 1; m[14] = 44; // 300 jiffies = 5 s after the reset
  m[0] = 1;
  m.writeUInt16LE(0xffff - (PHI2 % 65536), 1);
  m.writeUInt16LE(0xffff - Math.floor(PHI2 / 65536), 3);
  m.writeUInt16LE(7, 5);
  m.writeUInt16LE(0xffff - 55, 8);
  m.writeUInt16LE(0xffff - 56, 10);
  assert.deepEqual(decodeWindow(m), { fast: true, seconds: 1, attempts: 7, ticks: 55, laterTicks: 56, startAfterReset: 5, sinceReset: 6 });
});

test("windowFailures: a slow late write, a slow start after the reset and a shorter wait by repeating or a lost single write fail", () => {
  const run = (attempts, seconds, ticks = 55) => ({ fast: true, attempts, seconds, ticks, laterTicks: ticks });
  const ok = { repeat: run(700, 2.55), single: run(700, 2.55), late: run(1, 5.5), afterReset: run(1, 0.001) };
  assert.deepEqual(windowFailures(ok), []);
  assert.equal(windowFailures({ ...ok, late: run(1, 5.5, 2600) }).length, 1);
  assert.equal(windowFailures({ ...ok, afterReset: run(50, 0.2) }).length, 1);
  assert.equal(windowFailures({ ...ok, repeat: run(300, 1.1) }).length, 1);
  assert.equal(windowFailures({ ...ok, single: { ...run(2000, 8, 2600), fast: false } }).length, 1);
});

test("holdFailures: a hold must be seen; run_prg ends 2.4 to 2.65 s after the start; after a reset it is longer and at most 5 s", () => {
  const run = (attempts, seconds, sinceReset = seconds, fast = true) => ({ fast, attempts, seconds, sinceReset });
  const ok = { repeat: run(700, 2.6), single: run(700, 2.6), afterResetNow: run(1314, 3.5, 4.2) };
  assert.deepEqual(holdFailures(ok), []);
  assert.equal(holdFailures({ ...ok, single: run(1, 2.6) }).length, 1, "no hold seen");
  assert.equal(holdFailures({ ...ok, single: run(700, 2.6, 2.6, false) }).length, 1, "never fast");
  assert.equal(holdFailures({ ...ok, single: run(700, 0.3) }).length, 1, "too short");
  assert.ok(holdFailures({ ...ok, single: run(700, 4.9) }).some((x) => /^single/.test(x)), "too long");
  assert.equal(holdFailures({ ...ok, afterResetNow: run(1314, 3.5, 5.4) }).length, 1, "reset hold over 5 s");
  assert.equal(holdFailures({ ...ok, afterResetNow: run(1314, 0.5, 2.5) }).length, 1, "reset hold not longer than the run_prg hold");
  // a run_prg start does not reset the jiffy clock: only the time since the program start counts there
  assert.deepEqual(holdFailures({ single: { fast: true, attempts: 700, seconds: 2.6, sinceReset: 113 } }), []);
  assert.equal(holdFailures({ ...ok, afterResetNow: { fast: true, attempts: 700, seconds: 2.6, sinceReset: 113 } }).length, 1);
});
