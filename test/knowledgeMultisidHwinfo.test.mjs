import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedHwinfo1, parseHwinfo1 } from '../scripts/hil/knowledge/cases/multisid-hwinfo.mjs';

test('GET_HWINFO device 1 decoding and the served rule', () => {
  const reply = Buffer.from([4, 0x00, 0xd4, 0, 0, 0x83, 0x20, 0xd4, 0, 0, 0x83, 0x40, 0xd4, 0, 0, 0x84, 0x60, 0xd4, 0, 0, 0x84]);
  const got = parseHwinfo1(reply);
  assert.equal(got.count, 4);
  assert.deepEqual(got.entries.map((e) => e.address), [0xd400, 0xd420, 0xd440, 0xd460]);
  const addressing = { 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
  assert.deepEqual(expectedHwinfo1(addressing, { 'SID Socket 1': 'Enabled', 'SID Socket 2': 'Enabled' }), got);
  const one = expectedHwinfo1({ ...addressing, 'UltiSID Range Split': 'Off' }, { 'SID Socket 1': 'Enabled', 'SID Socket 2': 'Disabled' });
  assert.equal(one.count, 3);
  assert.deepEqual(one.entries.map((e) => e.type), [0x82, 0x82, 0x84]);
});
