import { BASIC_STUB } from '../device.mjs';

export function byteDifferences(a, b) {
  if (a.length !== b.length) throw new Error('length mismatch');
  return Array.from(a.keys()).filter(i => a[i] !== b[i]);
}
export function vicDifferences(a, b) {
  if (a.length !== 0x2f || b.length !== 0x2f) throw new Error('expected 47 VIC registers');
  return Array.from(a.keys()).filter(i => ![0x12, 0x13, 0x14, 0x1e, 0x1f].includes(i) && ((a[i] ^ b[i]) & (i === 0x11 ? 0x7f : 0xff)) !== 0);
}
const hx = (n, width = 2) => n.toString(16).padStart(width, '0');
const prefill = 0x5a;
const dma = (cmd, addr, reu, length) => ` lda #$${hx(addr & 255)}
 sta $df02
 lda #$${hx(addr >> 8)}
 sta $df03
 lda #$${hx(reu & 255)}
 sta $df04
 lda #$${hx(reu >> 8 & 255)}
 sta $df05
 lda #$${hx(reu >> 16)}
 sta $df06
 lda #$${hx(length & 255)}
 sta $df07
 lda #$${hx(length >> 8)}
 sta $df08
 lda #0
 sta $df0a
 lda #$${hx(cmd)}
 sta $df01`;
const overlay = `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 ldx #0
seed: txa
 eor #$a5
 sta $c000,x
 inx
 bne seed
${dma(0x90, 0xc000, 0, 256)}
 ldx #0
vicbefore: lda $d000,x
 sta $c400,x
 inx
 cpx #$2f
 bne vicbefore
 lda #$34
 sta $01
 lda #0
 ldx #0
clear: sta $d000,x
 inx
 bne clear
 lda #$37
 sta $01
${dma(0x81, 0xd000, 0, 256)}
 lda #$34
 sta $01
 sta $ff00
 ldx #0
copy: lda $d000,x
 sta $c100,x
 inx
 bne copy
 lda #0
 sta $d0ff
 lda #$37
 sta $01
 lda #$${hx(prefill)}
 ldx #0
prefill: sta $c500,x
 inx
 bne prefill
${dma(0x90, 0xc500, 0x200, 256)}
${dma(0x80, 0xd000, 0x200, 256)}
 lda #$34
 sta $01
 sta $ff00
 ldx #0
copy2: lda $d000,x
 sta $c200,x
 inx
 bne copy2
 lda #$37
 sta $01
${dma(0x91, 0xc300, 0x200, 256)}
 ldx #0
vicafter: lda $d000,x
 sta $c430,x
 inx
 cpx #$2f
 bne vicafter
 lda #$a5
 sta $cfff
hang: jmp hang
`;
const turbo = `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 sta $c010
 sta $c011
 lda #$a5
 sta $c020
${dma(0x90, 0xc020, 0, 1)}
 lda #0
 sta $d07b
 lda $d031
 sta $c012
 lda #$e8
 sta $c013
 lda #4
 sta $c014
loop: lda #$5a
 sta $c000
 lda #0
 sta $df02
 sta $df03
 lda #$c0
 sta $df03
 lda #0
 sta $df04
 sta $df05
 sta $df06
 sta $df08
 sta $df0a
 lda #1
 sta $df07
 lda #$91
 sta $df01
 lda $c000
 sta $c001
 cmp $c000
 beq same
 inc $c010
 bne same
 inc $c011
same: dec $c013
 bne loop
 dec $c014
 beq done
 lda #0
 sta $c013
 jmp loop
done: lda #$a5
 sta $cfff
hang: jmp hang
`;
export default {
  assertions: ['A:REU-082', 'A:REU-083', 'A:REU-084', 'A:REU-089'],
  targets: ['u64'],
  description: 'REU transfers under I/O and immediate CPU access at U64 turbo speed',
  async run(ctx) {
    await ctx.configSet('C64 and Cartridge Settings', 'RAM Expansion Unit', 'Enabled');
    const go = async program => { await ctx.runPrg(program); await ctx.waitByte(0xcfff, b => b === 0xa5, { firstDelayMs: 1000, timeoutMs: 15000 }); };
    await go(overlay);
    const v = await ctx.readmem(0xc000, 0x45f);
    const pattern = Buffer.from(Array.from({ length: 256 }, (_, i) => i ^ 0xa5));
    const stashExpected = Buffer.from(pattern);
    stashExpected[255] = 0;
    if (stashExpected.includes(prefill)) throw new Error('REU stash prefill occurs in expected data');
    const fetchDiff = byteDifferences(pattern, v.subarray(0x100, 0x200));
    const stashDiff = byteDifferences(v.subarray(0x200, 0x300), v.subarray(0x300, 0x400));
    const vicDiff = vicDifferences(v.subarray(0x400, 0x42f), v.subarray(0x430, 0x45f));
    ctx.observe('overlay', { fetchDiff, stashDiff, lastCpu: v[0x2ff], lastStash: v[0x3ff], vicDiff });
    ctx.check('256-byte fetch to underlying RAM', fetchDiff.length === 0, JSON.stringify(fetchDiff), 'REU-082');
    ctx.check('stashed underlying RAM matches CPU copy, last byte zero', stashDiff.length === 0 && !v.subarray(0x200, 0x300).includes(prefill) && v[0x2ff] === 0 && v[0x3ff] === 0, JSON.stringify({ stashDiff, last: v[0x3ff] }), 'REU-083');
    ctx.check('VIC registers retained their values', vicDiff.length === 0, JSON.stringify(vicDiff), 'REU-084');
    const category = 'U64 Specific Settings';
    const settings = (await ctx.rest('GET', `/v1/configs/${encodeURIComponent(category)}`)).json?.[category];
    if (!settings || !('Turbo Control' in settings) || !('CPU Speed' in settings)) throw new Error('U64 turbo settings unavailable');
    await ctx.configSet(category, 'Turbo Control', 'U64 Turbo Registers');
    await ctx.configSet(category, 'CPU Speed', '48');
    const counts = [];
    for (let i = 0; i < 3; i++) {
      await go(turbo);
      const result = await ctx.readmem(0xc010, 5);
      const fetched = (await ctx.readmem(0xc000, 1))[0];
      counts.push({ mismatches: result[0] | result[1] << 8, speedRegister: result[2], fetched });
    }
    ctx.observe('turboRuns', counts);
    ctx.check('three 1000-iteration turbo runs have no mismatches and deliver $a5', counts.every(c => c.mismatches === 0 && (c.speedRegister & 15) === 15 && c.fetched === 0xa5), JSON.stringify(counts), 'REU-089');
  },
};
