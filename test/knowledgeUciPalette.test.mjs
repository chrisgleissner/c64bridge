import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorChanged, c64uPaletteTimingProblems } from '../scripts/hil/knowledge/cases/uci-palette.mjs';
test('palette comparison requires one changed RGB entry and preserves other colours', () => {
  const before = Buffer.alloc(48), after = Buffer.from(before);
  after.set([1, 2, 3], 6);
  assert.equal(colorChanged(before, after, 2, [1, 2, 3]), true);
  after[0] = 7;
  assert.equal(colorChanged(before, after, 2, [1, 2, 3]), false);
  assert.equal(colorChanged(before, Buffer.alloc(3), 2, [1, 2, 3]), false);
});

test('C64U palette timing: slow exchange, bad status, timeouts and a 1 MHz mean below 64 MHz are reported; the earlier and the later means pass', () => {
  const t = (ms, extra = {}) => ({ ms, timeouts: 0, statuses: ms.map(() => '00,OK'), ...extra });
  const make = (set1, get1) => ({ '64-idle-set': t([0.37, 0.38]), '64-idle-get': t([0.29, 0.3]), '1-idle-set': t([set1, set1]), '1-idle-get': t([get1, get1]) });
  assert.deepEqual(c64uPaletteTimingProblems(make(2.54, 5.3)), []);
  assert.deepEqual(c64uPaletteTimingProblems(make(2.75, 5.5)), []);
  assert.equal(c64uPaletteTimingProblems(make(0.2, 5.5)).length, 1);
  assert.equal(c64uPaletteTimingProblems({ ...make(2.5, 5.3), '1-idle-get': t([5.3, 19.8]) }).length, 1);
  assert.equal(c64uPaletteTimingProblems({ ...make(2.5, 5.3), '1-idle-set': t([2.5, 2.5], { timeouts: 1 }) }).length, 1);
  assert.equal(c64uPaletteTimingProblems({ ...make(2.5, 5.3), '64-idle-get': t([0.3], { statuses: ['00,OK', '01'] }) }).length, 1);
});
