import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressLabels, collisions, decoders, hits, reached, windows } from '../scripts/hil/knowledge/sidAddressing.mjs';

const TEN = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460', 'Ext DualSID Range Split': 'Off' };
const hexes = (list) => list.map((a) => a.toString(16));

test('address labels: Unmapped, $D400-$D7E0 and $DE00-$DFE0 in steps of $20, 49 in all', () => {
  const l = addressLabels();
  assert.equal(l.length, 49);
  assert.deepEqual([l[0], l[1], l[32], l[33], l[48]], ['Unmapped', '$D400', '$D7E0', '$DE00', '$DFE0']);
});

test('windows of the served split examples (multisid.md, UltiSID Range Split)', () => {
  const w = (split) => hexes(windows({ ...TEN, 'UltiSID Range Split': split, 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' }).map((x) => x.address).sort());
  assert.deepEqual(w('1/2 (A6)'), ['d400', 'd420', 'd440', 'd460']);
  assert.deepEqual(w('1/2 (A7)'), ['d400', 'd420', 'd480', 'd4a0']);
  assert.deepEqual(w('1/2 (A8)'), ['d400', 'd420', 'd500', 'd520']);
  assert.deepEqual(w('1/4 (A7,A8)'), ['d400', 'd420', 'd480', 'd4a0', 'd500', 'd520', 'd580', 'd5a0']);
  assert.equal(windows(TEN).length, 10);
});

test('mirroring: the 10-SID map repeats at + $200; with the sockets Unmapped it repeats at + $40 and + $200 (MSID-020)', () => {
  const on = { ...TEN, 'Auto Address Mirroring': 'Enabled' };
  const listed = windows(TEN).map((x) => x.address);
  for (const [i, w] of listed.entries()) {
    const r = reached(on, listed, w + 0x200);
    assert.deepEqual(r.map((x, j) => (x ? j : -1)).filter((j) => j >= 0), [i], `window ${w.toString(16)} + 0x200`);
  }
  const eight = { ...on, 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
  const l8 = windows(eight).map((x) => x.address);
  for (const [i, w] of l8.entries()) for (const off of [0x40, 0x200]) {
    assert.deepEqual(reached(eight, l8, w + off).map((x, j) => (x ? j : -1)).filter((j) => j >= 0), [i]);
  }
  // Disabled: a mirror address reaches nothing.
  assert.deepEqual(hits(decoders(TEN), 0xd400 + 0x200), []);
});

test('mirroring: a bit on which every decoder in $D400-$D7FF agrees is "don\'t care"; a decoder in $DE00-$DFFF does not count', () => {
  const m1 = { ...TEN, 'Auto Address Mirroring': 'Enabled', 'UltiSID Range Split': 'Off', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
  assert.deepEqual(reached(m1, [0xd400, 0xd420], 0xd7c0), [true, false]);
  assert.deepEqual(reached(m1, [0xd400, 0xd420], 0xd7e0), [false, true]);
  const m2 = { ...m1, 'UltiSID 2 Address': '$D440' };
  assert.deepEqual(reached(m2, [0xd400, 0xd440], 0xd420), [true, false]);
  assert.deepEqual(reached(m2, [0xd400, 0xd440], 0xd460), [false, true]);
  const m4 = { ...m1, 'SID Socket 1 Address': '$DE00' };
  assert.deepEqual(reached(m4, [0xd400, 0xd420, 0xde00], 0xd600), [true, false, false]);
  assert.deepEqual(reached(m4, [0xd400, 0xd420, 0xde00], 0xde00), [false, false, true]);
});

test('Ext DualSID Range Split in the 10-SID map: A5 and A6 make an intended window collide, A7 to A9 do not (address arithmetic)', () => {
  const owners = windows(TEN);
  const collide = (ext, s = TEN) => collisions({ ...s, 'Ext DualSID Range Split': ext }, owners).length > 0;
  assert.deepEqual(['A5', 'A6', 'A7', 'A8', 'A9'].map((e) => collide(e)), [true, true, false, false, false]);
  // One socket chip (Socket 2 Unmapped): A5 collides with no other decoder, A6 with UltiSID 1.
  const one = { ...TEN, 'SID Socket 2 Address': 'Unmapped' };
  const o1 = windows(one);
  assert.deepEqual(['A5', 'A6', 'A7', 'A8', 'A9'].map((e) => collide(e, one) && collisions({ ...one, 'Ext DualSID Range Split': e }, o1).length > 0), [false, true, false, false, false]);
  assert.deepEqual(hexes(windows({ ...TEN, 'Ext DualSID Range Split': 'A9' }).filter((x) => x.name.startsWith('Socket')).map((x) => x.address).sort()), ['d440', 'd460', 'd640', 'd660']);
});
