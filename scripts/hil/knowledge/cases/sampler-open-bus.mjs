// CPU sampling uses a fixed loop and records 24-bit counts, including 65536.
import { BASIC_STUB } from '../device.mjs';

export function decodeTrial(raw) {
  if (raw.length !== 6) throw new Error('expected six counter bytes');
  return { hits: raw[0] + 256 * raw[1] + 65536 * raw[2], adjacent: raw[3] + 256 * raw[4] + 65536 * raw[5] };
}

/**
 * Smallest [lo, hi] with P(X < lo) <= alpha/2 and P(X > hi) <= alpha/2 for X ~ Poisson(mean): the counts a run can
 * give at the stated rate without being rejected at level alpha.
 */
export function poissonInterval(mean, alpha) {
  let p = Math.exp(-mean), cdf = 0, lo = null;
  for (let k = 0; ; k++) {
    if (k > 0) p *= mean / k;
    cdf += p;
    if (lo === null && cdf > alpha / 2) lo = k;
    if (1 - cdf <= alpha / 2) return [lo, k];
  }
}

// SMP-010: "about 1 read in 2,200"; 65,536 reads per run, six runs (two registers, three runs each).
// Per run, counts outside the Poisson interval of that rate at level 1e-6 reject it. The six runs together (393,216
// reads) are also tested against the Poisson interval at level 1e-6 of the pooled mean 178.7, which is [117, 248] and
// is the interval the served text states as rates (1 in 3,361 to 1 in 1,585). A true rate of 1 in 2,200 fails the
// seven tests with a probability below 7e-6. The earlier reporter's 1 in 1,500 (mean 262) passes the pooled test with
// a probability of only about 0.2 and fails the per-run tests (43.7 expected, upper bound 60) rarely, so the pooled
// test is the one that separates the two rates.
export const STATED_RATE = 1 / 2200;
export const RATE_INTERVAL = poissonInterval(65536 * STATED_RATE, 1e-6);
export const POOLED_RUNS = 6;
export const POOLED_INTERVAL = poissonInterval(POOLED_RUNS * 65536 * STATED_RATE, 1e-6);

/**
 * The REST reads of $DF20-$DF27 with the mapping off while the 6510 loops in `jmp hold` (bytes 4c lo hi): offsets 1-3 and
 * 5-7 hold one byte of that instruction, the same in the whole read; offsets 0 and 4 are not constrained here (the case checks that they vary).
 */
export function openBusReadOk(hex, hold) {
  const b = Buffer.from(hex, 'hex');
  if (b.length !== 8) return false;
  const jmp = [0x4c, hold & 255, hold >> 8];
  const v = b[1];
  return jmp.includes(v) && [2, 3, 5, 6, 7].every(i => b[i] === v);
}

export function trialProgram(address) {
  return `${BASIC_STUB}
start: sei
; Let the boot cartridge finish restoring its mapping before sampling (see sampler-period).
 ldx #50
frame1: lda $d012
 bne frame1
 lda $d011
 bmi frame1
frame2: lda $d012
 beq frame2
 dex
 bne frame1
 lda #0
 sta $c0ff
 ldx #5
clear: sta $c000,x
 dex
 bpl clear
 sta $fb
 ldx #0
 ldy #0
sample: lda $${address.toString(16)}
 cmp #$10
 bne miss
 inc $c000
 bne hitcounted
 inc $c001
 bne hitcounted
 inc $c002
hitcounted: lda $fb
 beq firsthit
 inc $c003
 bne firsthit
 inc $c004
 bne firsthit
 inc $c005
firsthit: lda #1
 sta $fb
 jmp next
miss: lda #0
 sta $fb
next: inx
 bne sample
 iny
 bne sample
 lda #$a5
 sta $c0ff
hold: jmp hold
`;
}

export default {
  assertions: ['A:SMP-009', 'A:SMP-010', 'A:SMP-013'],
  targets: ['c64u'],
  description: 'Open-bus sampler detection: CPU counts and REST open-bus bytes with mapping off and on',
  timeoutMs: 180000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const cat = 'C64 and Cartridge Settings', item = 'Map Ultimate Audio $DF20-DFFF';
    const trials = {};
    for (const mode of ['Disabled', 'Enabled']) {
      await ctx.configSet(cat, item, mode);
      trials[mode] = {};
      for (const address of [0xdf21, 0xdf23]) {
        const results = [];
        for (let i = 0; i < 3; i++) {
          await ctx.runPrg(trialProgram(address));
          await ctx.waitByte(0xc0ff, b => b === 0xa5, { firstDelayMs: 3000, timeoutMs: 15000 });
          results.push(decodeTrial(await ctx.readmem(0xc000, 6)));
        }
        trials[mode][address.toString(16)] = results;
      }
      if (mode === 'Disabled') {
        const reads = [];
        for (let i = 0; i < 32; i++) reads.push((await ctx.readmem(0xdf20, 8)).toString('hex'));
        ctx.observe('restOpenBus', reads);
        const hold = (await ctx.assemble(trialProgram(0xdf23))).symbols.get('hold');
        const bytes = new Set(reads.flatMap(x => [Buffer.from(x, 'hex')[1]]));
        // 32 reads. Offset 1 shows more than one of the three bytes; if each read took one of them with equal probability, all 32 equal has a probability of 1e-15.
        // Offsets 0 and 4 vary: of 128 such bytes in four earlier runs, 37.5 percent were not $00 (and so differed from the common $00);
        // if that rate held, 64 bytes all equal $00 would have a probability of 0.625^64 = 9e-14.
        const edge = new Set(reads.flatMap(x => [Buffer.from(x, 'hex')[0], Buffer.from(x, 'hex')[4]]));
        ctx.check('REST open-bus reads hold one byte of the running jmp loop at offsets 1-3 and 5-7 (the byte changes between reads), and offsets 0 and 4 vary', reads.every(x => openBusReadOk(x, hold)) && bytes.size > 1 && edge.size > 1, JSON.stringify({ hold, reads }), 'SMP-013');
      }
    }
    ctx.observe('trials', trials);
    const off = Object.values(trials.Disabled).flat(), on = Object.values(trials.Enabled).flat();
    ctx.check('mapping off: both $10 and other values occur', off.every(r => r.hits > 0 && r.hits < 65536), JSON.stringify(off), 'SMP-009');
    const [lo, hi] = RATE_INTERVAL;
    ctx.expect('mapping off', `per run ${lo}..${hi} hits (Poisson, level 1e-6, 1 in 2,200), never two in a row`);
    ctx.check('mapping off: about 1 read in 2,200 is $10, never twice in a row', off.every(r => r.hits >= lo && r.hits <= hi && r.adjacent === 0), JSON.stringify(off), 'SMP-010');
    const pooled = off.reduce((n, r) => n + r.hits, 0);
    ctx.check('mapping off: the pooled count of all runs lies in the Poisson interval of 1 read in 2,200', off.length === POOLED_RUNS && pooled >= POOLED_INTERVAL[0] && pooled <= POOLED_INTERVAL[1], JSON.stringify({ pooled, interval: POOLED_INTERVAL }), 'SMP-010');
    ctx.check('mapping on: all 65536 reads are $10', on.every(r => r.hits === 65536 && r.adjacent === 65535), JSON.stringify(on), 'SMP-010');
  },
};
