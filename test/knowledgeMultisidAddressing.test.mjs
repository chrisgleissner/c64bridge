import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { decodedSlots, listMismatch, rowsProgram } from '../scripts/hil/knowledge/cases/multisid-addressing.mjs';

const BASE = { 'Auto Address Mirroring': 'Enabled', 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' };

test('decodedSlots: every slot of $D400-$D7FF with mirroring; only the windows without; the $DE00 window when listed', () => {
  assert.equal(decodedSlots(BASE, [0xd400, 0xd420]).length, 32);
  assert.deepEqual(decodedSlots({ ...BASE, 'Auto Address Mirroring': 'Disabled' }, [0xd400, 0xd420]), [0xd400, 0xd420]);
  const de = { ...BASE, 'UltiSID 2 Address': '$DE00' };
  assert.equal(decodedSlots(de, [0xd400, 0xd420, 0xde00]).at(-1), 0xde00);
  assert.equal(decodedSlots(de, [0xd400, 0xd420]).length, 32);
});

test('listMismatch reports a value list that differs and is empty for an equal list', () => {
  const info = { A: { values: ['x', 'y'] } };
  assert.equal(listMismatch(info, 'A', ['x', 'y']), '');
  assert.match(listMismatch(info, 'A', ['x']), /^A: /);
  assert.match(listMismatch(info, 'B', ['x']), /^B: /);
});

test('rowsProgram assembles and gates each address of a row in turn, storing ENV3 at out + 16 i', async () => {
  const src = rowsProgram([0xd400, 0xd420], [0xd400, 0xd7e0]);
  assert.match(src, /sta \$d7f2/);
  assert.match(src, /lda \$d41c\n sta \$c100/);
  assert.match(src, /lda \$d43c\n sta \$c101/);
  assert.match(src, /lda \$d41c\n sta \$c110/);
  assert.ok((await assemble(src)).prg.length > 100);
});
