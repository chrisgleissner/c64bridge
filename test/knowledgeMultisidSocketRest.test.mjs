import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { leakProfile, socketProgram } from '../scripts/hil/knowledge/cases/multisid-socket-rest.mjs';

test('leak profile finds the first non-zero reading, the transitions and whether all later readings are $FF', () => {
  assert.deepEqual(leakProfile([0, 0, 0xff, 0xff]), { trials: 4, first: 2, transitions: 1, afterCount: 2, afterAllSet: true, leaks: 2 });
  assert.deepEqual(leakProfile([0, 0, 0]), { trials: 3, first: -1, transitions: 0, afterCount: 0, afterAllSet: true, leaks: 0 });
  const mixed = leakProfile([0, 0xff, 0, 0xff, 0x12]);
  assert.equal(mixed.first, 1);
  assert.equal(mixed.transitions, 3);
  assert.equal(mixed.afterAllSet, false);
  assert.equal(leakProfile([0xff, 0xff]).first, 0);
});

test('socket programs assemble for both gate registers, any wait and without trials', async () => {
  assert.ok((await assemble(socketProgram(600, 0xd452, 1, 5))).prg.length > 2);
  assert.ok((await assemble(socketProgram(600, 0xd472, 3, 250))).prg.length > 2);
  assert.ok((await assemble(socketProgram(0))).prg.length > 2);
  assert.ok((await assemble(socketProgram(300, null))).prg.length > 2);
});

test('a socket program with a gate writes the gate-on to that register and the gate-off after the second wait', async () => {
  const src = socketProgram(10, 0xd472, 2, 5);
  assert.match(src, / lda #\$21\n sta \$d472/);
  assert.match(src, / lda #\$20\n sta \$d472/);
  // The preset writes $20 to both control registers; only a gate adds the $21 write.
  assert.doesNotMatch(socketProgram(10, null), / lda #\$21\n sta \$d4[57]2/);
});
