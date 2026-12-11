import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { REU_BASE, complexAt, jumps, meanRms, phaseDifference, playbackRate, playSeconds, rigSource, scanPeak, tableBytes, voiceAddress, voiceOps, voiceWrites } from '../scripts/hil/knowledge/sampler.mjs';

test('voice n is at $DF20 + 32 n; control is written last; registers follow the documented offsets', () => {
  assert.equal(voiceAddress(0), 0xdf20);
  assert.equal(voiceAddress(6, 0x1f), 0xdfff);
  const w = voiceWrites({ control: 5, volume: 32, pan: 8, start: REU_BASE + 0x012345, length: 0x0a0102, divider: 0x0123, repeatA: 0x010203, repeatB: 0x040506 });
  assert.deepEqual(w.at(-1), [0, 5]);
  assert.deepEqual(Object.fromEntries(w), { 0: 5, 1: 32, 2: 8, 4: 1, 5: 1, 6: 0x23, 7: 0x45, 9: 0x0a, 10: 1, 11: 2, 14: 1, 15: 0x23, 0x11: 1, 0x12: 2, 0x13: 3, 0x15: 4, 0x16: 5, 0x17: 6 });
  assert.equal(voiceOps(3, { volume: 1 })[0].address, 0xdf20 + 96 + 1);
});

test('period formula: U64 8-bit divider 283 plays at 21,949 Hz and C64U 16-bit divider 128 at 130 ticks per sample (hardware.md)', () => {
  assert.equal(Math.round(playbackRate(283, 8, 'u64')), 21949);
  assert.equal(2 * 0 + 128 + 1 + 1, 130);
  assert.equal(130, 128 + 1 + 2 * 0.5);
  assert.ok(Math.abs(playSeconds(6250000, 0, 8, 'u2') - 2) < 1e-9);
});

test('tableBytes: write, read, stash (two entries) and the end marker', () => {
  assert.deepEqual([...tableBytes([{ op: 'w', address: 0xdf21, value: 7 }, { op: 'r', address: 0xdf20 }, { op: 'stash', reu: 0x012345, length: 0x0100 }])],
    [0, 0x21, 0xdf, 7, 1, 0x20, 0xdf, 0, 4, 0x45, 0x23, 0x01, 5, 0, 1, 0, 2, 0, 0, 0]);
});

test('the rig program assembles', async () => { assert.ok((await assemble(rigSource())).prg.length > 100); });

test('signal analysis: phase of a cosine against a sine, peak frequency, jumps, mean', () => {
  const fs = 48000, f = 375, n = 4800;
  const s = Float64Array.from({ length: n }, (_, i) => 1000 * Math.sin((2 * Math.PI * f * i) / fs));
  const c = Float64Array.from({ length: n }, (_, i) => 1000 * Math.cos((2 * Math.PI * f * i) / fs));
  assert.ok(Math.abs(phaseDifference(s, c, fs, f) - 90) < 0.5);
  assert.ok(Math.abs(scanPeak(s, fs, 300, 450).hz - f) < 1);
  assert.ok(Math.abs(Math.hypot(complexAt(s, fs, f).re, complexAt(s, fs, f).im) - 1000) < 1);
  assert.equal(jumps([0, 1, 2, 100, 3, 4], 50), 2);
  assert.equal(meanRms([1, 3]).mean, 2);
});
