import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clickPeak, frequencySets, range, regImage } from '../scripts/hil/knowledge/cases/multisid-audio.mjs';

test('a register image holds frequency, control, envelope per voice and the volume', () => {
  const b = regImage([{ freq: 0x2000, ctrl: 0x21 }, { freq: 0x3001, ctrl: 0x11 }], 8);
  assert.equal(b.length, 0x19);
  assert.deepEqual([...b.subarray(0, 7)], [0x00, 0x20, 0x00, 0x08, 0x21, 0x00, 0xf0]);
  assert.deepEqual([...b.subarray(7, 14)], [0x01, 0x30, 0x00, 0x08, 0x11, 0x00, 0xf0]);
  assert.deepEqual([...b.subarray(14, 21)], [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(b[0x18], 8);
  assert.equal(regImage([{ freq: 1, ctrl: 1 }, { freq: 1, ctrl: 1 }, { freq: 1, ctrl: 1 }, { freq: 9, ctrl: 9 }], 0)[21], 0, 'a fourth voice is ignored');
});

test('the click is the largest absolute sample', () => {
  assert.equal(clickPeak(Float64Array.from([3, -9, 5])), 9);
  assert.equal(clickPeak(Float64Array.from([])), 0);
});

test('frequency sets are reproducible, in range and differ from each other', () => {
  const a = frequencySets(3, 24), b = frequencySets(3, 24);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a[0], a[1]);
  for (const f of a.flat()) assert.ok(f >= 0x1800 && f < 0x4000);
});

test('range returns minimum and maximum', () => {
  assert.deepEqual(range([0.5, 0.2, 0.9]), { min: 0.2, max: 0.9 });
});
