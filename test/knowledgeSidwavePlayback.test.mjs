import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemblyToPrgDetailed } from '6502-toolkit/assembler';
import { Cpu6502 } from '6502-toolkit/cpu6502';
import { imageOf } from '../scripts/hil/knowledge/sidwavePlayer.mjs';
import { COUNTERS, FIRE_LOG, PAL_HZ, coinProgram, frameAdvanceWithin, locateSnapshots, rateInterval, readRow, rowOf } from '../scripts/hil/knowledge/cases/sidwave-playback.mjs';

// A stand-in for the SIDWAVE game build: init and play return at once, sfx stores its effect number in $7e00 and returns carry clear.
const symbols = `sidwave_init = $8000
sidwave_play = $8003
sidwave_sfx = $8009
sidwave_fx_pickup = $01
sidwave_play_calls_per_frame = $02
`;

function machine() {
  const { prg, symbols: table } = assemblyToPrgDetailed(coinProgram(symbols), { fileName: 'coin.asm' });
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0x0801);
  mem.set([0x60], 0x8000); // init: RTS
  mem.set([0x60], 0x8003); // play: RTS
  mem.set([0x8d, 0x00, 0x7e, 0x18, 0x60], 0x8009); // sfx: STA $7E00, CLC, RTS
  mem[0xea81] = 0x60;
  let fire = false;
  const cpu = new Cpu6502(mem, { read: (a) => (a === 0xdc00 ? (fire ? 0xef : 0xff) : undefined) });
  const sym = new Map(table);
  // Run the start code up to its idle loop.
  cpu.pc = sym.get('start');
  for (let i = 0; i < 400 && cpu.pc !== sym.get('hold'); i++) cpu.step();
  assert.equal(cpu.pc, sym.get('hold'), 'the start code reaches its idle loop');
  return { mem, irq: () => cpu.call(sym.get('irq')), press: (down) => { fire = down; }, sym };
}

test('the program counts both play calls of an interrupt and logs the count at each new fire press', () => {
  const t = machine();
  t.irq(); t.irq();
  assert.equal(t.mem[COUNTERS] | (t.mem[COUNTERS + 1] << 8), 4);
  t.press(true);
  t.irq(); // press seen: the effect starts after play call 6
  t.irq(); // still held: no second effect
  assert.equal(t.mem[COUNTERS + 2], 1);
  assert.equal(t.mem[FIRE_LOG] | (t.mem[FIRE_LOG + 1] << 8), 6);
  assert.equal(t.mem[0x7e00], 1, 'the pickup effect number reaches sidwave_sfx');
  t.press(false);
  t.irq();
  t.press(true);
  t.irq();
  assert.equal(t.mem[COUNTERS + 2], 2);
  assert.equal(t.mem[FIRE_LOG + 2] | (t.mem[FIRE_LOG + 3] << 8), 12);
});

test('the call rate lies between the counts divided by the longest and the shortest gap between the snapshots', () => {
  // Snapshot 1 inside [0, 20] ms, snapshot 2 inside [8000, 8030] ms: the gap is 7.98 s to 8.03 s.
  const r = rateInterval({ sent: 0, received: 20 }, { sent: 8000, received: 8030 }, 400);
  assert.ok(Math.abs(r.low - 400 / 8.03) < 1e-9 && Math.abs(r.high - 400 / 7.98) < 1e-9);
  assert.ok(r.low < PAL_HZ && PAL_HZ < r.high);
  assert.throws(() => rateInterval({ sent: 0, received: 100 }, { sent: 50, received: 120 }, 5));
});

test('a document row is found by its marker and read with patterns', () => {
  const doc = 'a\n| Prompt 1 | 36.9 s loop, 3 voices, 1 loss | Passed | <!-- A:SWV-135 -->\nb';
  assert.equal(rowOf(doc, 'SWV-135').startsWith('| Prompt 1'), true);
  assert.equal(rowOf(doc, 'SWV-999'), '');
  assert.deepEqual(readRow(rowOf(doc, 'SWV-135'), { loop: /([\d.]+) s loop/, voices: /(\d+) voices/, none: /zzz/ }), { loop: ['36.9'], voices: ['3'], none: null });
});

test('snapshots are located in order, inside a play call when no whole count matches', () => {
  // init: $1000 = A; play: $1000 += 1 and $1001 = 2 * $1000 (two stores, so a read can stop between them).
  const code = new Uint8Array(0x20);
  code.set([0x8d, 0x00, 0x10, 0x60], 0);
  code.set([0xee, 0x00, 0x10, 0xad, 0x00, 0x10, 0x0a, 0x8d, 0x01, 0x10, 0x60], 0x10);
  const spec = { image: imageOf(code, 0x0900), init: 0x0900, initA: 0, play: 0x0910, from: 0x1000, to: 0x1002 };
  const found = locateSnapshots(spec, [Uint8Array.of(3, 6), Uint8Array.of(5, 8), Uint8Array.of(9, 18)], 20);
  assert.deepEqual(found, [
    { calls: 3, inside: false, staticEqual: true },
    { calls: 4, inside: true, staticEqual: true }, // $1000 already 5, $1001 still 2 * 4
    { calls: 9, inside: false, staticEqual: true },
  ]);
  assert.equal(locateSnapshots(spec, [Uint8Array.of(9, 18), Uint8Array.of(3, 6)], 20)[1], null, 'the music does not go back');
});

test('the rate interval widens by the slack of the located counts', () => {
  const a = { sent: 0, received: 100 }, b = { sent: 8100, received: 8200 };
  const plain = rateInterval(a, b, 400), slack = rateInterval(a, b, 400, 2);
  assert.ok(Math.abs(slack.low - 398 / 8.2) < 1e-9 && Math.abs(slack.high - 402 / 8) < 1e-9);
  assert.ok(slack.low < plain.low && slack.high > plain.high);
});

test('a frame counter advances by the frames of the time between two reads, modulo 256', () => {
  const t0 = { sent: 0, received: 20 }, t1 = { sent: 140, received: 160 };
  // 120 to 160 ms at 50.12 frames per second: 6.0 to 8.0 frames, widened by one frame.
  assert.equal(frameAdvanceWithin(10, 17, t0, t1, 50.12), true);
  assert.equal(frameAdvanceWithin(10, 24, t0, t1, 50.12), false, 'too many frames (a stall would give this)');
  assert.equal(frameAdvanceWithin(10, 12, t0, t1, 50.12), false, 'too few frames');
  assert.equal(frameAdvanceWithin(253, 4, t0, t1, 50.12), true, 'wraps modulo 256');
});
