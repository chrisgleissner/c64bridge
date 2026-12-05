import test from "node:test";
import assert from "node:assert/strict";
import { PHI2, decodeWindow, windowFailures } from "../scripts/hil/knowledge/cases/turbo-window.mjs";

test("decodeWindow reads the clock and the probe lengths", () => {
  const m = Buffer.alloc(12);
  m[0] = 1;
  m.writeUInt16LE(0xffff - (PHI2 % 65536), 1);
  m.writeUInt16LE(0xffff - Math.floor(PHI2 / 65536), 3);
  m.writeUInt16LE(7, 5);
  m.writeUInt16LE(0xffff - 55, 8);
  m.writeUInt16LE(0xffff - 56, 10);
  assert.deepEqual(decodeWindow(m), { fast: true, seconds: 1, attempts: 7, ticks: 55, laterTicks: 56 });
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
