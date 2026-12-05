import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { decodeTrial, trialProgram } from '../scripts/hil/knowledge/cases/sampler-open-bus.mjs';

test('sampler counters decode little-endian including 65536 hits', () => {
  assert.deepEqual(decodeTrial(Buffer.from([0, 0, 1, 2, 0, 0])), { hits: 65536, adjacent: 2 });
  assert.deepEqual(decodeTrial(Buffer.from([43, 0, 0, 0, 0, 0])), { hits: 43, adjacent: 0 });
  assert.deepEqual(decodeTrial(Buffer.from([1, 2, 0, 3, 4, 1])), { hits: 513, adjacent: 66563 });
  assert.throws(() => decodeTrial(Buffer.alloc(5)));
});

test('sampler programs assemble for both documented odd registers', async () => {
  for (const address of [0xdf21, 0xdf23]) assert.ok((await assemble(trialProgram(address))).prg.length > 2);
});

test('the SMP-010 rate interval is the 99.9 % Poisson interval and holds the reported counts', async () => {
  const { poissonInterval, RATE_INTERVAL } = await import('../scripts/hil/knowledge/cases/sampler-open-bus.mjs');
  assert.deepEqual(poissonInterval(2, 0.1), [0, 5]);
  assert.deepEqual(RATE_INTERVAL, [24, 67]);
  for (const n of [34, 43, 37, 58, 37, 36]) assert.ok(n >= RATE_INTERVAL[0] && n <= RATE_INTERVAL[1]);
});
