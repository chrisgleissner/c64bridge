import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attenuationDb, sequenceSteps, stereoLevels } from '../scripts/hil/knowledge/audio.mjs';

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

test('amplitude at a frequency recovers a sine and ignores DC and another frequency', async () => {
  const { amplitudeAt, peakAmplitude, channel, levelStats } = await import('../scripts/hil/knowledge/audio.mjs');
  const fs = 48000, n = 48000;
  const x = Float64Array.from({ length: n }, (_, i) => 5000 + 3000 * Math.sin(2 * Math.PI * 480 * i / fs) + 1000 * Math.sin(2 * Math.PI * 700 * i / fs));
  assert.ok(Math.abs(amplitudeAt(x, fs, 480) - 3000) < 5);
  assert.ok(Math.abs(amplitudeAt(x, fs, 700) - 1000) < 5);
  const p = peakAmplitude(x, fs, 500, 0.06);
  assert.ok(Math.abs(p.amplitude - 3000) < 40 && Math.abs(p.hz - 480) < 4, JSON.stringify(p));
  const s = levelStats(Float64Array.from([1, -3, 5]));
  assert.deepEqual(s, { mean: 1, min: -3, max: 5, peak: 5, p2p: 8 });
  assert.deepEqual([...channel(new Int16Array([1, 2, 3, 4]), 1)], [2, 4]);
});

test('sequence steps count lost datagrams and the 16-bit wrap', () => {
  assert.equal(sequenceSteps([5, 6, 7, 8]), 3);
  assert.equal(sequenceSteps([5, 6, 9, 10]), 5, 'two datagrams lost');
  assert.equal(sequenceSteps([65534, 65535, 0, 1]), 3);
  assert.equal(sequenceSteps([7]), 0);
});
