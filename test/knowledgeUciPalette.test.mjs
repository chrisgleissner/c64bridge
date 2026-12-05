import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorChanged } from '../scripts/hil/knowledge/cases/uci-palette.mjs';
test('palette comparison requires one changed RGB entry and preserves other colours', () => {
  const before = Buffer.alloc(48), after = Buffer.from(before);
  after.set([1, 2, 3], 6);
  assert.equal(colorChanged(before, after, 2, [1, 2, 3]), true);
  after[0] = 7;
  assert.equal(colorChanged(before, after, 2, [1, 2, 3]), false);
  assert.equal(colorChanged(before, Buffer.alloc(3), 2, [1, 2, 3]), false);
});
