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
