import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerProgram, dialProgram, timerCycles } from '../scripts/hil/knowledge/cases/net-modem.mjs';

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
