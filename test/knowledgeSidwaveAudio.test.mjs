import { test } from 'node:test';
import assert from 'node:assert/strict';
import { figureOf, median, medianVerdict, num, rmsDb, spreadOf, tableRows, verdictOf } from '../scripts/hil/knowledge/cases/sidwave-audio.mjs';

const text = `intro

| measure | limit |
|---|---|
| chroma median | at least 0.90 |
| frames with chroma above 0.7 | at least 90 % |
| control +1 semitone, chroma median | at most 0.20 |

| song | source | bass |
|---|---|---|
| funk | capture | +8.6 | <!-- A:X-1 -->
| ambient | render | n/a |

after`;

test('a table is found by its first header cell and ends at the first line that is not a row', () => {
  assert.deepEqual(tableRows(text, 'song'), [['funk', 'capture', '+8.6'], ['ambient', 'render', 'n/a']]);
  assert.deepEqual(tableRows(text, 'measure').length, 3);
  assert.deepEqual(tableRows(text, 'missing'), []);
});

test('numbers are read from cells, percentages as fractions in limits', () => {
  assert.equal(num('+8.6'), 8.6);
  assert.equal(num('-23.8'), -23.8);
  assert.equal(num('n/a'), null);
});

test('median is the middle value of an odd count and the upper one of an even count', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 3);
  assert.equal(medianVerdict(['WARN', 'FAIL', 'WARN']), 'WARN');
  assert.equal(medianVerdict(['PASS', 'FAIL', 'FAIL']), 'FAIL');
});

test('a figure has its stated tolerance or half a unit of its last digit', () => {
  assert.deepEqual(figureOf('-12.7 ±1.5'), { value: -12.7, tolerance: 1.5 });
  assert.deepEqual(figureOf('+8.5'), { value: 8.5, tolerance: 0.05 });
  assert.deepEqual(figureOf('483'), { value: 483, tolerance: 0.5 });
  assert.equal(figureOf('n/a'), null);
  assert.equal(figureOf('3 to 11'), null);
});

test('RMS level and spread', () => {
  // A full-scale square wave has an RMS of 0 dBFS, half scale -6.02 dBFS; the first 40 % of the samples are not used.
  const square = Int16Array.from({ length: 1000 }, (_, i) => (i % 2 ? 32768 : -32768));
  assert.ok(Math.abs(rmsDb(square)) < 1e-9);
  const half = Int16Array.from({ length: 1000 }, (_, i) => (i < 400 ? 32767 : i % 2 ? 16384 : -16384));
  assert.ok(Math.abs(rmsDb(half) + 6.0206) < 1e-3);
  assert.equal(spreadOf([-15.8, -21.8, -17]), 6);
});

test('the verdict is the worst status without the ignored checks', () => {
  const statuses = { clipping: 'PASS', dynamics: 'WARN', pitchStability: 'FAIL', stereo: 'SKIP' };
  assert.equal(verdictOf(statuses), 'FAIL');
  assert.equal(verdictOf(statuses, ['pitchStability']), 'WARN');
  assert.equal(verdictOf({ stereo: 'SKIP' }), 'PASS');
});
