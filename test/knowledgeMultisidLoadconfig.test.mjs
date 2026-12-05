import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { cfgText, changedItems, loadConfigProgram, storeValues } from '../scripts/hil/knowledge/cases/multisid-loadconfig.mjs';

test('cfg text, store values and changed items', async () => {
  assert.equal(cfgText({ 'Audio Mixer': { 'Pan UltiSID 2': 'Right 5' }, 'X Y': { a: '1', b: ' 0 dB' } }), '[Audio Mixer]\nPan UltiSID 2=Right 5\n[X Y]\na=1\nb= 0 dB\n');
  assert.deepEqual(storeValues({ S: { a: 'x', b: { current: 'y', values: [] } } }, 'S'), { a: 'x', b: 'y' });
  assert.throws(() => storeValues({}, 'S'));
  assert.deepEqual(changedItems({ S: { a: '1', b: '2' } }, { S: { a: '1', b: '3' }, T: { c: '4' } }), ['S/b', 'T/c']);
  assert.deepEqual(changedItems({ S: { a: '1' } }, { S: { a: '1' } }), []);
  const src = loadConfigProgram(['/Temp/a.cfg', '/Temp/b.cfg', '/Temp/c.cfg', '/Temp/d.cfg', '/Temp/e.cfg']);
  assert.ok((await assemble(src)).prg.length > 2);
  for (const v of ['41', '42', '43', '44', '45']) assert.match(src, new RegExp(`lda #\\$${v}\\n sta \\$cf01`));
  assert.doesNotMatch(src, /lda #\$46\n sta \$cf01/);
});
