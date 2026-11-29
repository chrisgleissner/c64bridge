import test from 'node:test';
import assert from 'node:assert/strict';
import { countUp, easeInOut, easeOut, progress, seededRandom } from '../web/lib/ease.js';

test('progress is normalized and clamped', () => {
  assert.equal(progress(15, 10, 20), 0.25);
  assert.equal(progress(9, 10, 20), 0);
  assert.equal(progress(31, 10, 20), 1);
});

test('easeOut uses a clamped cubic curve', () => {
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(0.5), 0.875);
  assert.equal(easeOut(1), 1);
  assert.equal(easeOut(-1), 0);
  assert.equal(easeOut(2), 1);
});

test('easeInOut uses a clamped cubic in-out curve', () => {
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(0.25), 0.0625);
  assert.equal(easeInOut(0.5), 0.5);
  assert.equal(easeInOut(0.75), 0.9375);
  assert.equal(easeInOut(1), 1);
  assert.equal(easeInOut(-1), 0);
  assert.equal(easeInOut(2), 1);
});

test('seededRandom is deterministic per key and returns values in [0, 1)', () => {
  const first = seededRandom('scene-1');
  const repeat = seededRandom('scene-1');
  const other = seededRandom('scene-2');
  const sequence = Array.from({ length: 5 }, () => first());

  assert.deepEqual(sequence, Array.from({ length: 5 }, () => repeat()));
  assert.ok(sequence.every((value) => value >= 0 && value < 1));
  assert.notEqual(sequence[0], other());
});

test('countUp rounds the eased count and reaches the target at the end', () => {
  assert.equal(countUp(0, 0, 10, 100), 0);
  assert.equal(countUp(5, 0, 10, 100), 88);
  assert.equal(countUp(10, 0, 10, 100), 100);
  assert.equal(countUp(20, 0, 10, 100), 100);
});
