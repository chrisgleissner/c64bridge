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

test("holdFailures: a hold must be seen (more than one attempt) and end within 5 s of the reset", () => {
  const run = (attempts, t, fast = true) => ({ fast, attempts, sinceReset: t, seconds: t });
  assert.deepEqual(holdFailures({ afterResetNow: run(700, 4.2), single: run(2, 0.5) }), []);
  assert.equal(holdFailures({ a: run(1, 4.2) }).length, 1, "no hold seen");
  assert.equal(holdFailures({ a: run(700, 5.4) }).length, 1, "ends too late");
  assert.equal(holdFailures({ a: run(700, 4.2, false) }).length, 1, "never fast");
  // a run_prg start does not reset the jiffy clock: only the time since the program start counts there
  assert.deepEqual(holdFailures({ single: { fast: true, attempts: 700, seconds: 2.6, sinceReset: 113 } }), []);
  assert.equal(holdFailures({ afterResetNow: { fast: true, attempts: 700, seconds: 2.6, sinceReset: 113 } }).length, 1);
});
