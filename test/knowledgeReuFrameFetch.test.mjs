import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { FRAMES, FRAME_CYCLES, decodeResult, expectedPage, program, summarizeDeltas } from '../scripts/hil/knowledge/cases/reu-frame-fetch.mjs';

test('every page of the run differs from every other page', () => {
  const seen = new Set();
  for (let i = 0; i < FRAMES; i++) seen.add(expectedPage(i).toString('hex'));
  assert.equal(seen.size, FRAMES);
});

test('pages 0, 1, 256 and 257 follow the program generator', () => {
  assert.deepEqual([...expectedPage(0).subarray(0, 4)], [0, 3, 6, 9]);
  assert.equal(expectedPage(1)[0], 29);
  assert.equal(expectedPage(256)[0], 77, 'base wraps to 0, offset 77 from page 256 on');
  assert.equal(expectedPage(257)[1], ((3 ^ 29) + 77) & 255);
});

test('result bytes decode little-endian', () => {
  assert.deepEqual(decodeResult(Buffer.from([0xf4, 0x01, 2, 0, 3, 0, 4, 0, 1, 0xc8, 0x4c])), { frames: 500, wrongBytes: 2, dmaNotDone: 3, badFrames: 4, done: 1, lastDelta: FRAME_CYCLES });
  assert.throws(() => decodeResult(Buffer.alloc(9)));
});

test('the frame program assembles', async () => {
  assert.ok((await assemble(program())).prg.length > 100);
  assert.ok((await assemble(program(300))).prg.length > 100);
});

test('frame lengths are counted and ordered by length', () => {
  assert.deepEqual(summarizeDeltas([19656, 19650, 19656, 39312]), { 19650: 1, 19656: 2, 39312: 1 });
  assert.deepEqual(Object.keys(summarizeDeltas([30000, 5, 400])), ['5', '400', '30000']);
});
