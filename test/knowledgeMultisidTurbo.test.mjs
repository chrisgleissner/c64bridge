import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { rowsOf, turboProgram } from '../scripts/hil/knowledge/cases/multisid-turbo.mjs';

test('turbo program assembles; rowsOf splits 64 bytes into eight rows', async () => {
  assert.ok((await assemble(turboProgram())).prg.length > 2);
  const rows = rowsOf(Buffer.from(Array.from({ length: 64 }, (_, i) => i)));
  assert.equal(rows.length, 8);
  assert.deepEqual(rows[1], [8, 9, 10, 11, 12, 13, 14, 15]);
});
