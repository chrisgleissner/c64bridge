import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILE_BYTES, concurrentCode, fileBytes, haltRatio, haltWithinQuantisation, measureCode, parseTiming } from '../scripts/hil/knowledge/cases/uci-stream-reload.mjs';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { BASIC_STUB } from '../scripts/hil/knowledge/device.mjs';
import { uciProgram } from '../scripts/hil/knowledge/uci-asm.mjs';

test('the 16-byte windows the case compares are pairwise different', () => {
  assert.equal(FILE_BYTES, 196608);
  const offsets = [0, 16, 65520, 65536];
  const hex = offsets.map((o) => fileBytes(o, 16).toString('hex'));
  assert.equal(new Set(hex).size, offsets.length);
});
test('haltRatio is 1 for equal loops and rises when the busy loop loses cycles', () => {
  assert.equal(haltRatio({ busyIterations: 1000, busyCycles: 19000, calIterations: 1053, calCycles: 20007 }) > 0.99, true);
  assert.ok(Math.abs(haltRatio({ busyIterations: 1000, busyCycles: 19000, calIterations: 1000, calCycles: 19000 }) - 1) < 1e-9);
  assert.ok(haltRatio({ busyIterations: 500, busyCycles: 19000, calIterations: 1000, calCycles: 19000 }) > 1.9);
  assert.ok(Number.isNaN(haltRatio({ busyIterations: 0, busyCycles: 1, calIterations: 1, calCycles: 1 })));
});
test('parseTiming turns the timer bytes into elapsed cycles', () => {
  const t = parseTiming(Buffer.from([0xfe, 0xff, 0x00, 0x00, 0x1d, 0x04, 0x10, 0x00]));
  assert.equal(t.busyCycles, 1 * 65536 + 65535);
  assert.equal(t.calIterations, 0x041d);
  assert.equal(t.busyIterations, 16);
});
test('the timing and in-flight programs assemble with the UCI routine', async () => {
  const cmd = [0x02, 0x21, 0, 0, 0x10, 0, 0, 1, 0, 0];
  const a = await assemble(uciProgram([{ bytes: [0x02, 0x02, 0x01, 0x41, 0], after: measureCode(cmd) }, [0x02, 0x03]], { stub: BASIC_STUB }));
  assert.ok(a.prg.length > 300);
  const b = await assemble(uciProgram([{ bytes: [0x02, 0x02, 0x01, 0x41, 0], after: concurrentCode(cmd) }, [0x02, 0x03]], { stub: BASIC_STUB }));
  assert.ok(b.prg.length > 300);
});

test('haltRatio puts the busy loop in the numerator and the reference in the denominator', () => {
  // busy: 19000 cycles in 500 iterations (38 per pass); reference: 20000 cycles in 1000 iterations (20 per pass)
  assert.ok(Math.abs(haltRatio({ busyIterations: 500, busyCycles: 19000, calIterations: 1000, calCycles: 20000 }) - 1.9) < 1e-9);
});
test('haltWithinQuantisation accepts one iteration of counting error and rejects a halt', () => {
  const ok = { busyIterations: 280, busyCycles: 5334, calIterations: 1053, calCycles: 20001 };
  assert.ok(haltWithinQuantisation(ok));
  assert.ok(!haltWithinQuantisation({ ...ok, busyIterations: 250 }));
  assert.ok(!haltWithinQuantisation({ ...ok, calIterations: 400 }));
});
