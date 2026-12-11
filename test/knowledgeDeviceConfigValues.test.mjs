import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../scripts/hil/knowledge/cases/device-config-values.mjs';

const base = {
  turbo: ['Off', 'Manual', 'U64 Turbo Registers', 'TurboEnable Bit'],
  speed: [' 1', ' 2', ' 5', '48'],
  reu: ['Disabled', 'Enabled', 'GeoRAM Mode'],
  mode: ['PAL', 'NTSC', 'PAL-60', 'NTSC-50', 'PAL-60/L', 'NTSC-50/L'],
  pref: ['Auto', 'Internal', 'External', 'Manual'],
};
test('device config values: U64 claims hold and fail when a value is wrong', () => {
  const ok = evaluate('u64', base);
  assert.ok(Object.values(ok).every(([x]) => x));
  assert.equal(evaluate('c64u', base).turbo[0], false, 'U64 label is wrong on the C64U');
  assert.equal(evaluate('u64', { ...base, speed: [...base.speed, '64'] }).speed[0], false);
  assert.equal(evaluate('u64', { ...base, reu: ['Disabled', 'Enabled'] }).reu[0], false);
  assert.equal(evaluate('u64', { ...base, mode: base.mode.slice(1) }).mode[0], false);
  assert.equal(evaluate('u64', { ...base, pref: null }).pref[0], false);
});
test('device config values: C64U lists 64 MHz and the C64U register label', () => {
  const c = { ...base, turbo: ['Off', 'Manual', 'C64U Turbo Registers', 'TurboEnable Bit'], speed: ['1', '48', '64'] };
  const r = evaluate('c64u', c);
  assert.ok(r.turbo[0] && r.speed[0]);
  assert.equal(evaluate('c64u', { ...c, speed: ['1', '5', '64'] }).speed[0], false);
});
