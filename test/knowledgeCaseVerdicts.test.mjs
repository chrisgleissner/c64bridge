import test from 'node:test';
import assert from 'node:assert/strict';
import { hardPanVerdict, rampsVerdict, filterVerdict, digiVerdict, extSplitVerdict, irqVerdict, mappingOff, mappingOn } from '../scripts/hil/knowledge/caseVerdicts.mjs';

const U1 = [1, 2], U2 = [3, 4];
test('hardPanVerdict: far channel exactly 0 passes, 40 dB down or a quiet near channel fails', () => {
  const good = { 1: { left: 3780, right: 0 }, 2: { left: 3780, right: 1 }, 3: { left: 0, right: 3780 }, 4: { left: 1, right: 3780 } };
  assert.equal(hardPanVerdict(good, U1, U2).ok, true);
  assert.deepEqual(hardPanVerdict({ ...good, 2: { left: 3780, right: 40 } }, U1, U2).bad, [2]);
  assert.deepEqual(hardPanVerdict({ ...good, 3: { left: 0, right: 900 } }, U1, U2).bad, [3]);
  assert.deepEqual(hardPanVerdict({ ...good, 4: { left: 3780, right: 3780 } }, U1, U2).bad, [4]);
});

const run = (a, d, r) => [{ duration: a }, { duration: d }, { duration: r }];
test('rampsVerdict: tolerance is 2 x spread + 2; a longer ramp or an unfinished ramp fails', () => {
  const un = [run(158, 41, 48), run(157, 43, 47), run(158, 42, 49)];
  assert.equal(rampsVerdict(un, [run(158, 42, 48)]).ok, true);
  const v = rampsVerdict(un, [run(158, 42, 48)]);
  assert.deepEqual(v.tol, [4, 6, 6]);
  assert.equal(rampsVerdict(un, [run(158, 49, 48)]).ok, false);
  assert.equal(rampsVerdict(un, [run(158, 42, 60)]).ok, false);
  assert.equal(rampsVerdict(un, [run(-1, 42, 48)]).ok, false);
  assert.equal(rampsVerdict([run(158, -1, 48)], [run(158, 42, 48)]).ok, false);
});

const sweep = (k, n = 4) => Array.from({ length: n }, (_, i) => Math.round(k * 100 * 2 ** i));
test('filterVerdict: parts equal the unsplit sweep; a part that is off by 10 %, or a flat filter, fails', () => {
  const ref = { u1: { first: sweep(1), again: sweep(1) }, u2: { first: sweep(1.5), again: sweep(1.5) } };
  const parts = { a: { sweep: sweep(1), ref: 'u1' }, b: { sweep: sweep(1.5), ref: 'u2' } };
  assert.equal(filterVerdict(ref, parts).ok, true);
  assert.equal(filterVerdict(ref, { ...parts, a: { sweep: sweep(1.1), ref: 'u1' } }).ok, false);
  const flat = { u1: { first: [100, 100, 100, 100], again: [100, 100, 100, 100] }, u2: ref.u2 };
  assert.equal(filterVerdict(flat, parts).ok, false);
  const noisy = { u1: { first: sweep(1), again: sweep(1.05) }, u2: ref.u2 };
  assert.equal(filterVerdict(noisy, parts).ok, false);
});

test('digiVerdict: a toggle with a fundamental near f0 passes; silence, wrong rate or no fundamental fail', () => {
  const ctl = { silentP2p: 0, f0: 960 };
  assert.equal(digiVerdict({ p2p: 11941, fundamental: 4379, hz: 916 }, ctl).ok, true);
  assert.equal(digiVerdict({ p2p: 50, fundamental: 4379, hz: 916 }, ctl).ok, false);
  assert.equal(digiVerdict({ p2p: 11941, fundamental: 500, hz: 916 }, ctl).ok, false);
  assert.equal(digiVerdict({ p2p: 11941, fundamental: 4379, hz: 700 }, ctl).ok, false);
  assert.equal(digiVerdict({ p2p: 2000, fundamental: 4379, hz: 916 }, { silentP2p: 150, f0: 960 }).ok, false);
});

test('extSplitVerdict: A7-A9 independent and A6 not', () => {
  const e = (a6) => ({ A5: { identity: true }, A6: { identity: a6 }, A7: { identity: true }, A8: { identity: true }, A9: { identity: true } });
  assert.equal(extSplitVerdict(e(false)), true);
  assert.equal(extSplitVerdict(e(true)), false);
  assert.equal(extSplitVerdict({ ...e(false), A8: { identity: false } }), false);
});

test('irqVerdict: counts in 16 bit across a wrap; a handful of entries is not a held line', () => {
  assert.equal(irqVerdict([1, 1], [10, 3000], 0.3).ok, true);
  assert.equal(irqVerdict([1, 1], [65000, 1500], 0.3).ok, true);
  assert.equal(irqVerdict([1, 1], [10, 40], 0.3).ok, false);
  assert.equal(irqVerdict([1, 2], [10, 3000], 0.3).ok, false);
  assert.equal(irqVerdict([1, 1], [0, 3000], 0.3).ok, false);
});

test('mapping miss counts: 250 of 255 or more is off, 0 is on', () => {
  assert.equal(mappingOff(255), true);
  assert.equal(mappingOff(250), true);
  assert.equal(mappingOff(249), false);
  assert.equal(mappingOn(0), true);
  assert.equal(mappingOn(1), false);
});
