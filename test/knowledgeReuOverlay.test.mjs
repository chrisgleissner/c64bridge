import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vicDifferences, byteDifferences } from '../scripts/hil/knowledge/cases/reu-overlay.mjs';

test('compares every byte and only excludes changing VIC bits', () => {
  assert.deepEqual(byteDifferences(Buffer.from([1, 2, 3]), Buffer.from([1, 9, 3])), [1]);
  assert.throws(() => byteDifferences(Buffer.alloc(2), Buffer.alloc(3)));
  const before = Buffer.alloc(47), after = Buffer.alloc(47);
  after[0x11] = 0x80; after[0x12] = 1; after[0x13] = 2; after[0x14] = 3; after[0x1e] = 4; after[0x1f] = 5;
  assert.deepEqual(vicDifferences(before, after), []);
  after[0x11] |= 1; after[0x20] = 1;
  assert.deepEqual(vicDifferences(before, after), [0x11, 0x20]);
});
