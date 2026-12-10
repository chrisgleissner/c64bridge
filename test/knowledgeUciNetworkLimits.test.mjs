import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patch, pause } from '../scripts/hil/knowledge/cases/uci-network-limits.mjs';

test('pause waits for the given number of frames and has labels of its own', () => {
  const code = pause('px', 6);
  assert.match(code, /ldx #6\b/);
  assert.doesNotMatch(code, /#50/);
  assert.doesNotMatch(code, /fw1|fw2/);
  assert.match(code, /pxa: lda \$d012/);
  assert.notEqual(pause('py', 6), code);
});

test('patch copies the handle returned by command n into byte 2 of the target command', () => {
  assert.equal(patch(0, 3), ' lda $c010\n sta cmd3+2');
  assert.equal(patch(2, 5), ' lda $c110\n sta cmd5+2');
});
