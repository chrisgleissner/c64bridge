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

// SMP-010: "about 1 read in 1,500"; 65,536 reads per run. Per run, counts outside the 99.9 % Poisson interval of that
// rate reject it (the reporter's six counts, 34 to 58, lie inside: 24 to 67).
export const STATED_RATE = 1 / 1500;
export const RATE_INTERVAL = poissonInterval(65536 * STATED_RATE, 0.001);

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
        for (let i = 0; i < 16; i++) reads.push((await ctx.readmem(0xdf20, 8)).toString('hex'));
        ctx.observe('restOpenBus', reads);
        // The examples are observations, not exhaustive possible bus values: a different pattern is inconclusive.
        ctx.check('REST returns at least one previously observed open-bus pattern', reads.some(x => ['8d8d8d8d008d8d8d', '0000000000000000', '8585858500858585'].includes(x)), JSON.stringify(reads), 'SMP-013');
      }
    }
    ctx.observe('trials', trials);
    const off = Object.values(trials.Disabled).flat(), on = Object.values(trials.Enabled).flat();
    ctx.check('mapping off: both $10 and other values occur', off.every(r => r.hits > 0 && r.hits < 65536), JSON.stringify(off), 'SMP-009');
    const [lo, hi] = RATE_INTERVAL;
    ctx.expect('mapping off', `per run ${lo}..${hi} hits (Poisson 99.9 % at 1 in 1,500), never two in a row`);
    ctx.check('mapping off: about 1 read in 1,500 is $10, never twice in a row', off.every(r => r.hits >= lo && r.hits <= hi && r.adjacent === 0), JSON.stringify(off), 'SMP-010');
    ctx.check('mapping on: all 65536 reads are $10', on.every(r => r.hits === 65536 && r.adjacent === 65535), JSON.stringify(on), 'SMP-010');
  },
};
