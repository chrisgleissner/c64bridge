import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemblyToPrgDetailed } from '6502-toolkit/assembler';
import { Cpu6502 } from '6502-toolkit/cpu6502';
import { imageOf } from '../scripts/hil/knowledge/sidsourcePlayer.mjs';
import { checkAgainstDocument, COUNTERS, FIRE_LOG, PAL_HZ, coinProgram, frameAdvanceWithin, locateSnapshots, rateInterval, readRow, rowOf, voice3Agrees } from '../scripts/hil/knowledge/cases/sidwave-playback.mjs';

// A stand-in for the SIDSOURCE game build: init and play return at once, sfx stores its effect number in $7e00 and returns carry clear.
const symbols = `sidsource_init = $8000
sidsource_play = $8003
sidsource_sfx = $8009
sidsource_fx_pickup = $01
sidsource_play_calls_per_frame = $02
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
  assert.equal(t.mem[0x7e00], 1, 'the pickup effect number reaches sidsource_sfx');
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
  assert.equal(rowOf('- text <!-- A:SWV-1 A:SWV-2 -->\n| table row <!-- A:SWV-2 -->', 'SWV-2'), '| table row <!-- A:SWV-2 -->');
  assert.equal(rowOf('x <!-- A:SWV-13 -->', 'SWV-130'), '');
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
  assert.equal(frameAdvanceWithin(0, 10, { sent: 0, received: 100 }, { sent: 101, received: 6000 }, 50.12), false, 'a gap of 6 s is ambiguous modulo 256');
});

// checkAgainstDocument with a document and runs that agree, and with each contradiction.
const sounds = () => ({ expected: 'sounds', nonzero: 3, maxGapMs: 30 });
const silent = () => ({ expected: 'silent', nonzero: 0, maxGapMs: 30 });
const base = (hz, extra = {}) => ({
  calls: [10, 20, 30, 40, 50, 60, 70, 80], staticEqual: Array(8).fill(true), hz, rate: { low: hz - 0.3, high: hz + 0.3, seconds: 8 },
  irq: { installed: 2162, expected: 2162 }, voice3: sounds(), ...extra,
});
const screen = (song, songs) => ['  *** THE ULTIMATE C-64 SID PLAYER ***', 'TITLE : SIGNAL', 'AUTHOR: SIDSOURCE', `SONG  : ${song} / ${songs}`, '00:10          05:00'];
const fixtureRuns = () => ({
  midi: base(50.12), mod: base(50.12), score: base(100.25), twoVoices: base(50.12, { voice3: silent() }),
  harbour: base(50.12, { compiled: { seconds: 36.9, voices: 3 }, losses: ['notes.drums 1'] }),
  sid: base(100.25, { screen: screen(1, 1), screenLater: screen(1, 1).map((l) => l.replace('00:10', '00:12')), header: { name: 'Signal', author: 'SIDSOURCE' } }),
  fiveSongs: base(50.12, { screen: screen(3, 5), header: { songs: 5 }, nextSongCalls: Array(8).fill(null) }),
  coin: {
    build: { player: [0x8000, 0x9845], variables: [0x9846, 0x99d1], worstCycles: 4491, upperBound: 6829 }, vector: [0x69, 0x08], irq: 0x0869,
    phases: [0, 1, 2].map((fired) => ({ snapshots: Array.from({ length: 8 }, () => ({ calls: 100, fired, log: [788, 1432].slice(0, fired), rejected: 0, matched: true })) })),
  },
  pulseGuard: base(50.12, {
    rate: undefined, statesEqualToFirst: 120, titleScreen: ['SIDSOURCE'], titleScreens: [['SIDSOURCE'], ['PRESS FIRE TO START']], titleGapMs: 130, playScreen: ['SCORE 000000 WAVE 01'], state: 0, stateAfterFire: 1, stateAtEnd: 1,
    frames: [10, 17, 24, 30, 37, 44], frameTimes: [0, 1, 2, 3, 4, 5].map((i) => ({ sent: i * 140, received: i * 140 + 20 })), flight: sounds(),
  }),
});
const playbackDoc = `
Eight snapshots: the interval contained the frame rate (PAL 50.12 per second, 100.25 for the score) in 7 scenarios. <!-- A:SWV-130 -->
| Prompt 1, harbour | 36.9 s loop, 3 voices, 1 loss | Passed | <!-- A:SWV-135 -->
| Prompt 3 | Player \`$8000\`-\`$9845\`, variables \`$9846\`-\`$99D1\`; worst play call of 4491 cycles, upper bound 6829 | Passed | <!-- A:SWV-290 -->
| Pulse Guard | Title screen text \`PRESS FIRE TO START\`; status lines \`SCORE\` and \`WAVE\` | Passed | <!-- A:SWV-137 -->
`;
function playbackFailures(runs = fixtureRuns(), doc = playbackDoc) {
  const bad = [];
  checkAgainstDocument({ observe() {}, check(label, ok, detail, id) { if (!ok) bad.push(`${id}: ${label}`); } }, doc, runs);
  return bad;
}

test('checkAgainstDocument (playback): the fixture agrees with its document', () => {
  assert.deepEqual(playbackFailures(), []);
});

test('checkAgainstDocument (playback): each contradiction fails the check of its claim', () => {
  const has = (bad, text) => assert.ok(bad.some((b) => b.includes(text)), `expected a failure about "${text}" in ${JSON.stringify(bad)}`);
  let runs = fixtureRuns(); runs.sid.rate = { low: 100.5, high: 101, seconds: 8 };
  has(playbackFailures(runs), 'contains the frame rate');
  runs = fixtureRuns(); runs.midi.rate = { low: 45, high: 55, seconds: 8 };
  has(playbackFailures(runs), 'contains the frame rate');
  has(playbackFailures(fixtureRuns(), playbackDoc.replace('in 7 scenarios', 'in 8 scenarios')), 'number of scenarios');
  has(playbackFailures(fixtureRuns(), playbackDoc.replace('50.12', '50.00')), 'PAL frame rate');
  runs = fixtureRuns(); runs.mod.calls[3] = null;
  has(playbackFailures(runs), 'RAM equals the emulation');
  runs = fixtureRuns(); runs.score.irq.installed = 1;
  has(playbackFailures(runs), '$0314');
  runs = fixtureRuns(); runs.midi.voice3.nonzero = 0;
  has(playbackFailures(runs), 'voice 3 envelope');
  runs = fixtureRuns(); runs.twoVoices.voice3.nonzero = 2;
  has(playbackFailures(runs), 'voice 3 envelope');
  runs = fixtureRuns(); runs.twoVoices.voice3.nonzero = 1;
  has(playbackFailures(runs), 'every scenario');
  runs = fixtureRuns(); runs.pulseGuard.titleScreens = [['SIDSOURCE'], ['SIDSOURCE']];
  has(playbackFailures(runs), 'title screen text');
  runs = fixtureRuns(); runs.pulseGuard.titleGapMs = 700;
  has(playbackFailures(runs), 'title screen text');
  runs = fixtureRuns(); runs.fiveSongs.nextSongCalls[2] = 120;
  has(playbackFailures(runs), 'does not match song 4');
  has(playbackFailures(fixtureRuns(), playbackDoc.replace('36.9 s', '37.9 s')), 'loop length');
  has(playbackFailures(fixtureRuns(), playbackDoc.replace('4491', '4500')), 'cycle figures');
  runs = fixtureRuns(); runs.coin.phases[1].snapshots[3].matched = false;
  has(playbackFailures(runs), 'every snapshot, without a press');
  runs = fixtureRuns(); runs.pulseGuard.frames[3] = 90;
  has(playbackFailures(runs), 'frame counter');
  runs = fixtureRuns(); runs.pulseGuard.stateAfterFire = 0;
  has(playbackFailures(runs), 'fire changes');
  runs = fixtureRuns(); runs.midi.staticEqual[2] = false;
  has(playbackFailures(runs), 'RAM equals the emulation');
  runs = fixtureRuns(); runs.sid.screenLater = runs.sid.screen;
  has(playbackFailures(runs), 'play time that advances');
  runs = fixtureRuns(); runs.coin.vector = [0, 0];
  has(playbackFailures(runs), 'installed its interrupt');
  runs = fixtureRuns(); runs.pulseGuard.frames.pop(); runs.pulseGuard.frameTimes.pop();
  has(playbackFailures(runs), 'frame counter');
  runs = fixtureRuns(); runs.coin.phases[1].snapshots.pop();
  has(playbackFailures(runs), 'every snapshot, without a press');
  runs = fixtureRuns(); runs.coin.phases[2].snapshots[1].rejected = 1;
  has(playbackFailures(runs), 'one effect call per press');
  runs = fixtureRuns(); runs.coin.phases[1].snapshots[2].fired = 0;
  has(playbackFailures(runs), 'one effect call per press');
  runs = fixtureRuns(); runs.coin.phases[2].snapshots[1].log = [788, 1500];
  has(playbackFailures(runs), 'one effect call per press');
  runs = fixtureRuns(); runs.fiveSongs.header.songs = 4;
  has(playbackFailures(runs), 'song 3 of 5');
});

test('voice3Agrees: a nonzero reading proves sound whatever the request time; a silent score needs zero readings at any request time', () => {
  assert.equal(voice3Agrees({ expected: 'sounds', nonzero: 1, maxGapMs: 2511 }), true);
  assert.equal(voice3Agrees({ expected: 'sounds', nonzero: 0, maxGapMs: 10 }), false);
  assert.equal(voice3Agrees({ expected: 'silent', nonzero: 0, maxGapMs: 17 }), true);
  assert.equal(voice3Agrees({ expected: 'silent', nonzero: 0, maxGapMs: 2511 }), true);
  assert.equal(voice3Agrees({ expected: 'silent', nonzero: 1, maxGapMs: 10 }), false);
});
