import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { rowIs } from '../scripts/hil/knowledge/cases/multisid-mirroring.mjs';
import { WINDOWS, matrixProgram } from '../scripts/hil/knowledge/cases/multisid-matrix.mjs';

test('rowIs requires $FF only at the active index', () => {
  assert.equal(rowIs([0, 255, 0], 1), true);
  assert.equal(rowIs([0, 0, 0], null), true);
  assert.equal(rowIs([0, 255, 0], null), false);
  assert.equal(rowIs([255, 255, 0], 1), false);
  assert.equal(rowIs([], null), false);
});

test('mirror and multi-gate matrix programs assemble and gate the given addresses', async () => {
  const src = matrixProgram(WINDOWS, 0, WINDOWS.map((a) => a + 0x200));
  assert.match(src, /sta \$d612/);
  assert.match(src, /sta \$d672/);
  assert.ok((await assemble(src)).prg.length > 2);
  assert.match(matrixProgram(WINDOWS, 3), /lda #\$21\n sta \$d592/);
});
