import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { ADSR_SETS, env3Program, filterImage, maxDiff, ramp } from '../scripts/hil/knowledge/cases/multisid-parts.mjs';

test('env3Program reads ENV3 of the window and stores one 256 byte trace per window and ADSR set', async () => {
  const src = env3Program([0xd480, 0xd500]);
  const { prg } = await assemble(src);
  assert.ok(prg.length > 100);
  assert.match(src, /lda \$d49c/);
  assert.match(src, /lda \$d51c/);
  // six traces: $C000 to $C5FF
  for (let k = 0; k < 2 * ADSR_SETS.length; k++) assert.match(src, new RegExp(`sta \\$${(0xc000 + 256 * k).toString(16)},x`));
  // the release set clears the gate once at sample 100
  assert.equal((src.match(/cpx #100/g) ?? []).length, 2);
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

test('ramp measures the duration of the ramp and ignores the delay before it', () => {
  const [attack, decay, release] = ADSR_SETS;
  const rise = (delay, step) => Array.from({ length: 256 }, (_, i) => Math.min(255, Math.max(0, (i - delay) * step)));
  const a10 = ramp(rise(10, 2), attack), a60 = ramp(rise(60, 2), attack);
  assert.equal(a10.duration, a60.duration);
  assert.equal(a60.delay - a10.delay, 50);
  assert.ok(a10.duration > 100);
  assert.equal(ramp(rise(10, 1.5), attack).duration > a10.duration, true);
  assert.equal(ramp(rise(10, 0), attack).duration, -1);
  const fall = (delay) => Array.from({ length: 256 }, (_, i) => (i < 100 ? 255 : Math.max(0, 255 - Math.max(0, i - 100 - delay) * 3)));
  assert.equal(ramp(fall(0), release).duration, 41);
  assert.equal(ramp(fall(20), release).duration, 41);
  assert.equal(ramp(fall(20), release).delay - ramp(fall(0), release).delay, 20);
  const dec = (delay) => Array.from({ length: 256 }, (_, i) => (i < delay ? 0 : i < delay + 5 ? 255 : Math.max(0, 255 - (i - delay - 5) * 2)));
  assert.equal(ramp(dec(3), decay).duration, ramp(dec(30), decay).duration);
});

test('env3Program refuses more traces than fit below $D000', () => {
  assert.throws(() => env3Program([0xd400, 0xd420, 0xd440, 0xd460, 0xd480, 0xd4a0]), /I\/O/);
  assert.doesNotThrow(() => env3Program([0xd400, 0xd420, 0xd440, 0xd460, 0xd480]));
});
