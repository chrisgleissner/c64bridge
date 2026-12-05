import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { identityMatrix, matrixProgram } from '../scripts/hil/knowledge/cases/multisid-matrix.mjs';

test('ENV3 identity requires every row and every byte', () => {
  assert.equal(identityMatrix([[255, 0], [0, 255]]), true);
  assert.equal(identityMatrix([[255, 255], [0, 255]]), false);
  assert.equal(identityMatrix([[255, 0], [0]]), false);
  assert.equal(identityMatrix([]), false);
});

test('matrix programs assemble for each row and layout', async () => {
  for (const addresses of [[0xd400, 0xd480, 0xd500, 0xd580, 0xd420, 0xd4a0, 0xd520, 0xd5a0], [0xd400, 0xd480, 0xd500, 0xd580, 0xd420, 0xd4a0, 0xd520, 0xd5a0, 0xd440, 0xd460]]) {
    for (let i = 0; i < addresses.length; i++) assert.ok((await assemble(matrixProgram(addresses, i))).prg.length > 2);
  }
});
