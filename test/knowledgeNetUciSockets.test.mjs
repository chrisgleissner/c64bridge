import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, inNetworkRange } from '../scripts/hil/knowledge/cases/net-uci-sockets.mjs';

test('median sorts samples numerically and averages the middle pair', () => {
  assert.equal(median([20, 1, 3, 2]), 2.5);
  assert.equal(median([10, 1, 2]), 2);
});

test('network timing comparison includes the jitter boundaries', () => {
  assert.equal(inNetworkRange(8.4, 12, 20), true);
  assert.equal(inNetworkRange(26, 12, 20), true);
  assert.equal(inNetworkRange(8.39, 12, 20), false);
  assert.equal(inNetworkRange(26.01, 12, 20), false);
});

test('each port-allocation socket has its returned handle patched into a close command', async () => {
  const { portAllocationCommands } = await import('../scripts/hil/knowledge/cases/net-uci-sockets.mjs');
  const { commands, post, closeCount } = portAllocationCommands('192.0.2.1', 1234, 5678);
  const opens = commands.filter((c) => c.bytes[1] === 7 || c.bytes[1] === 8);
  assert.equal(opens.length, 9);
  assert.equal(closeCount, 9);
  for (let index = 0; index < closeCount; index++) {
    assert.match(post, new RegExp(`close${index}: .byte \\$03, \\$09, \\$00`));
    assert.equal(opens.filter((open) => open.after.includes(`sta close${index}+2`)).length, 1);
    assert.equal(commands.filter((command) => command.after?.includes(`lda #<close${index}`)).length, 1);
  }
});

test('socket response counts exclude the two-byte length header', async () => {
  const { socketPayloadMatches } = await import('../scripts/hil/knowledge/cases/net-uci-sockets.mjs');
  assert.equal(socketPayloadMatches({ respCount: 5, respHex: '03005a5a5a' }, 3), true);
  assert.equal(socketPayloadMatches({ respCount: 3, respHex: '03005a' }, 3), false);
  assert.equal(socketPayloadMatches({ respCount: 5, respHex: '02005a5a5a' }, 3), false);
  assert.equal(socketPayloadMatches({ respCount: 5, respHex: '03005a005a' }, 3), false);
});

test('oversized DMA write contains the full 897-byte UCI command and 888-byte payload', async () => {
  const { oversizedDmaCommand } = await import('../scripts/hil/knowledge/cases/net-uci-sockets.mjs');
  const bytes = oversizedDmaCommand(0x8000);
  assert.equal(bytes.length, 897);
  assert.deepEqual(bytes.slice(0, 9), [3, 0x11, 0, 6, 0xff, 0x7a, 3, 0, 0x80]);
  assert.deepEqual(bytes.slice(9), new Array(888).fill(0x5a));
});

test('relative tolerance is symmetric around the centre', async () => {
  const { withinPercent, withinWidenedRange } = await import('../scripts/hil/knowledge/cases/net-uci-sockets.mjs');
  assert.equal(withinPercent(8.6, 10, 15), true);
  assert.equal(withinPercent(11.4, 10, 15), true);
  assert.equal(withinPercent(11.6, 10, 15), false);
  assert.equal(withinPercent(8.4, 10, 15), false);
  assert.equal(withinWidenedRange(2.6, 3, 11, 15), true);
  assert.equal(withinWidenedRange(2.5, 3, 11, 15), false);
  assert.equal(withinWidenedRange(12.6, 3, 11, 15), true);
  assert.equal(withinWidenedRange(12.7, 3, 11, 15), false);
});
