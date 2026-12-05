import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { socketProgram, tally } from '../scripts/hil/knowledge/cases/multisid-socket-rest.mjs';

test('socket tally counts Socket 1 at $FF and Socket 2 at any non-zero value', async () => {
  assert.deepEqual(tally([[255, 0], [255, 7], [0, 0]]), { trials: 3, socket1On: 2, socket2On: 1 });
  assert.ok((await assemble(socketProgram(200))).prg.length > 2);
  assert.ok((await assemble(socketProgram())).prg.length > 2);
});
