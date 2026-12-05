import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeContext } from '../scripts/hil/knowledge/device.mjs';

test('restore tries every changed item when one restore request fails', async () => {
  const values = { a: '1', b: '1', c: '1' };
  let failing = false;
  const be = {
    info: {},
    async configGet(_cat, item) { return values[item]; },
    async configPut(_cat, item, value) { if (failing && item === 'b') throw new Error('connect timeout'); values[item] = value; },
  };
  const run = makeContext('c64u', be, { workDir: '.', artifactDir: '.' });
  for (const item of ['a', 'b', 'c']) await run.ctx.configSet('S', item, '2');
  failing = true;
  await assert.rejects(run.restore(), /S\/b=1: connect timeout/);
  assert.deepEqual(values, { a: '1', b: '2', c: '1' });
});
