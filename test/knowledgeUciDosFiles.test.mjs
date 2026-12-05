import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareBytes } from '../scripts/hil/knowledge/cases/uci-dos-files.mjs';

test('DOS byte comparison counts offsets and detects truncation', () => {
  assert.deepEqual(compareBytes(Buffer.from([1, 4, 3]), [1, 2, 3]), { length: 3, wrong: [1] });
  assert.deepEqual(compareBytes(Buffer.from([1]), [1, 2]), { length: 1, wrong: [1] });
  assert.equal(compareBytes(null, [1]), null);
});
