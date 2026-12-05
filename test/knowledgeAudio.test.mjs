import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attenuationDb, stereoLevels } from '../scripts/hil/knowledge/audio.mjs';

test('stereo levels are per-channel RMS with the mean removed', () => {
  // Left: +-1000 square around an offset of 500; right: constant 300 (DC only).
  const pcm = new Int16Array([1500, 300, -500, 300, 1500, 300, -500, 300]);
  assert.deepEqual(stereoLevels(pcm), { left: 1000, right: 0 });
  assert.throws(() => stereoLevels(new Int16Array(1)));
});

test('attenuation is the far channel below the near one in dB', () => {
  assert.equal(attenuationDb({ left: 10, right: 10000 }, 'left'), 60);
  assert.equal(attenuationDb({ left: 10000, right: 1 }, 'right'), 80);
  assert.equal(attenuationDb({ left: 0, right: 5 }, 'left'), Infinity);
});
