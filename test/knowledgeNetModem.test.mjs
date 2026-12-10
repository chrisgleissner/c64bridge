import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aciaIrqLogOk, answerProgram, dialProgram, timerCycles } from '../scripts/hil/knowledge/cases/net-modem.mjs';

test('timer bytes give elapsed cycles of the cascaded CIA 2 timers', () => {
  assert.equal(timerCycles([0xff, 0xff, 0xff, 0xff]), 0);
  assert.equal(timerCycles([0xfe, 0xff, 0xff, 0xff]), 1);
  assert.equal(timerCycles([0xff, 0xff, 0xfe, 0xff]), 65536);
  assert.equal(timerCycles([0, 0, 0, 0]), 65535 * 65536 + 65535);
});

test('the answering program counts interrupts only when asked to', () => {
  assert.doesNotMatch(answerProgram(), /\bcli\b/);
  assert.match(answerProgram({ irq: true }), /\bcli\b/);
});

test('the dial program contains the command and reads the echo only in drain mode', () => {
  const cmd = Buffer.from('ATDT10.0.0.1:99\r', 'latin1');
  const src = dialProgram('10.0.0.1', 99);
  assert.ok(src.includes(`.byte ${[...cmd].map((b) => `$${b.toString(16)}`).join(', ')}`));
  assert.match(src, /stx \$c125/);
  assert.doesNotMatch(dialProgram('10.0.0.1', 99, { drain: false }), /stx \$c125/);
  assert.match(dialProgram('10.0.0.1', 99, { drain: false }), /jsr tx\b/);
});

import { answerWindowOk, bulkOk, commandLength, decodePings, echoLength, pingRunOk, pooledMedianIn } from '../scripts/hil/knowledge/cases/net-modem.mjs';

test('an answer is accepted only at the first RING, within 20 percent of the expected time', () => {
  assert.equal(answerWindowOk([28, 33, 35.9], 30), true);
  assert.equal(answerWindowOk([36.1], 30), false);
  assert.equal(answerWindowOk([23.9], 30), false);
  assert.equal(answerWindowOk([3025], 30), false);
  assert.equal(answerWindowOk([], 30), false);
});

test('the ACIA interrupt log needs the CONNECT status first and the hang-up status last', () => {
  assert.equal(aciaIrqLogOk([0x90, 0xd0]), true);
  assert.equal(aciaIrqLogOk([0x98, 0x90, 0xd0]), true);
  assert.equal(aciaIrqLogOk([0x90]), false);
  assert.equal(aciaIrqLogOk([0xd0, 0x90]), false);
  assert.equal(aciaIrqLogOk([0x10, 0xd0]), false);
  assert.equal(aciaIrqLogOk([0x90, 0x90, 0x90, 0x90, 0xd0]), false);
});

test('both programs start with a lone CR, the answering program stops echoing at DSR loss and every handler reads $DE01', () => {
  const answer = answerProgram({ irq: true });
  assert.match(answer, /lda #\$0d\n jsr txd/);
  assert.match(answer, /irqh: lda \$de01/);
  assert.match(answer, /and #\$40/);
  assert.match(answer, /cpx #4\n beq main/);
  assert.match(dialProgram('10.0.0.1', 99), /lda #\$0d\n jsr txd/);
  assert.doesNotMatch(dialProgram('10.0.0.1', 99), /resend|inc \$c127/);
});

test('bulk echo needs every transfer intact and under the limit', () => {
  assert.equal(bulkOk([{ intact: true, seconds: 7.7 }, { intact: true, seconds: 3.4 }], 12), true);
  assert.equal(bulkOk([{ intact: true, seconds: 12 }], 12), false);
  assert.equal(bulkOk([{ intact: false, seconds: 3 }], 12), false);
  assert.equal(bulkOk([], 12), false);
});

test('ping-pong table decoding marks missing echoes and ping run needs 95 of 100 under 30 ms', () => {
  const table = [0xff, 0xff, 0xff, 0xff, 0xf0, 0xf0, 0xff, 0xff];
  assert.deepEqual(decodePings(table, 1000000).map((x) => x === null ? null : Math.round(x * 1000)), [null, 3855]);
  const fast = Array(100).fill(8);
  assert.equal(pingRunOk(fast, 0), true);
  assert.equal(pingRunOk([...Array(95).fill(8), ...Array(5).fill(31)], 0), true);
  assert.equal(pingRunOk([...Array(94).fill(8), ...Array(6).fill(31)], 0), false);
  assert.equal(pingRunOk(fast, 1), false);
  assert.equal(pingRunOk([...Array(99).fill(8), null], 0), false);
});

test('pooled median is taken over all round trips of all runs', () => {
  assert.equal(pooledMedianIn([[5, 6, 7], [20, 21, 22]], 6, 21), true);
  assert.equal(pooledMedianIn([[5, 6, 7], [20, 21, 22]], 0, 6), false);
});

test('echo and command lengths are counted from the received text', () => {
  const text = 'ATDT1.2.3.4:5\r\rCONNECT\r';
  assert.equal(commandLength(text), 14);
  assert.equal(echoLength(text), 14);
  assert.equal(echoLength('5\r\rCONNECT\r'), 2);
});
