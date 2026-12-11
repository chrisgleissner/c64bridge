import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { ADSR_SETS, env3Program, filterImage, maxDiff } from '../scripts/hil/knowledge/cases/multisid-parts.mjs';

test('env3Program reads ENV3 of the window and stores one 256 byte trace per window and ADSR set', async () => {
  const src = env3Program([0xd480, 0xd500]);
  const { prg } = await assemble(src);
  assert.ok(prg.length > 100);
  assert.match(src, /lda \$d49c/);
  assert.match(src, /lda \$d51c/);
  // six traces: $C000 to $C5FF
  for (let k = 0; k < 2 * ADSR_SETS.length; k++) assert.match(src, new RegExp(`sta \\$${(0xc000 + 256 * k).toString(16)},x`));
  // the release set clears the gate once at sample 64
  assert.equal((src.match(/cpx #64/g) ?? []).length, 2);
});

test('maxDiff is the largest absolute difference', () => {
  assert.equal(maxDiff([1, 5, 9], [1, 2, 10]), 3);
  assert.equal(maxDiff([], []), 0);
});

test('filterImage sets the cutoff, the routing and the volume register', () => {
  const b = filterImage(0x2000, 0x21, 0x305);
  assert.deepEqual([b[0x15], b[0x16], b[0x17], b[0x18], b[4], b.readUInt16LE(0)], [5, 0x60, 1, 0x1f, 0x21, 0x2000]);
  assert.equal(filterImage(0x2000, 0x21, 0, 0x0f, 0)[0x17], 0);
});
