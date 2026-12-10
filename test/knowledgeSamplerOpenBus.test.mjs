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

test('the SMP-010 rate interval is the Poisson interval at 1e-6 for 1 read in 2,200 and holds the measured counts', async () => {
  const { poissonInterval, RATE_INTERVAL } = await import('../scripts/hil/knowledge/cases/sampler-open-bus.mjs');
  assert.deepEqual(poissonInterval(2, 0.1), [0, 5]);
  assert.deepEqual(RATE_INTERVAL, [7, 60]);
  for (const n of [25, 35, 27, 31, 27, 31, 34, 43, 37, 58]) assert.ok(n >= RATE_INTERVAL[0] && n <= RATE_INTERVAL[1]);
  assert.ok(0 < RATE_INTERVAL[0], 'a run without any $10 is rejected');
  const { POOLED_INTERVAL, POOLED_RUNS, STATED_RATE } = await import('../scripts/hil/knowledge/cases/sampler-open-bus.mjs');
  assert.deepEqual(POOLED_INTERVAL, [117, 248]);
  assert.equal(POOLED_RUNS, 6);
  assert.ok(27 + 31 + 27 + 33 + 29 + 31 >= POOLED_INTERVAL[0] && 27 + 31 + 27 + 33 + 29 + 31 <= POOLED_INTERVAL[1], 'the pooled counts of the cited run');
  assert.ok(65536 * POOLED_RUNS / 1500 > POOLED_INTERVAL[1], 'the mean count at 1 read in 1,500 lies above the pooled interval');
  assert.ok(65536 * POOLED_RUNS * STATED_RATE > POOLED_INTERVAL[0]);
});

test('an open-bus REST read holds one byte of the jmp loop at offsets 1-3 and 5-7', async () => {
  const { openBusReadOk } = await import('../scripts/hil/knowledge/cases/sampler-open-bus.mjs');
  const hold = 0x0870;
  for (const ok of ['ff080808ff080808', '0070707000707070', '4c4c4c4c004c4c4c', '70707070ff707070', '0008080800080808', '0008080866080808', 'c070707000707070', '707070700d707070']) assert.equal(openBusReadOk(ok, hold), true, ok);
  for (const bad of ['8d8d8d8d008d8d8d', '4c4c704c004c4c4c', '4c4c4c4c4c4c4c', '000000000000000000', '0808080800080a08']) assert.equal(openBusReadOk(bad, hold), false, bad);
});
