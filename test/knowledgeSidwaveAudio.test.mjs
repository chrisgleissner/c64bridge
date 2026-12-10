import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitsOf, median, medianVerdict, num, rangeOf, tableRows } from '../scripts/hil/knowledge/cases/sidwave-audio.mjs';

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
  assert.deepEqual(limitsOf(text), { 'chroma median': 0.9, 'frames with chroma above 0.7': 0.9, 'control +1 semitone, chroma median': 0.2 });
});

test('median is the middle value of an odd count and the upper one of an even count', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 3);
  assert.equal(medianVerdict(['WARN', 'FAIL', 'WARN']), 'WARN');
  assert.equal(medianVerdict(['PASS', 'FAIL', 'FAIL']), 'FAIL');
});

test('a range cell gives its two numbers and nothing else does', () => {
  assert.deepEqual(rangeOf('+3 to +11.5'), [3, 11.5]);
  assert.deepEqual(rangeOf('-18 to -12'), [-18, -12]);
  assert.equal(rangeOf('+8.5'), null);
  assert.equal(rangeOf('n/a'), null);
});
