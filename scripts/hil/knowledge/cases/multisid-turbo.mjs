// ENV3 test at 1 MHz against the top turbo speed (data/ultimate/multisid.md, Detection, MSID-042): the 8-SID layout of
// the measurement (mirroring Disabled, split 1/4 (A7,A8), sockets Unmapped, Turbo Control C64U Turbo Registers).
// One program runs the eight ENV3 rows with $D031 = $00, then again with $D031 = $0F. The waits count frames, so they
// last as long at either speed. A loop counter over 10 raster lines shows the speed of each phase.
import { BASIC_STUB } from '../device.mjs';
import { WINDOWS, identityMatrix, matrixRow } from './multisid-matrix.mjs';

const W8 = WINDOWS.slice(0, 8);

const frames = (n, tag) => ` ldx #${n}
${tag}1: lda $d012
 bne ${tag}1
 lda $d011
 bmi ${tag}1
${tag}2: lda $d012
 beq ${tag}2
 dex
 bne ${tag}1`;

// Loop passes between raster lines $40 and $4A, 16 bit at `out`.
const speedProbe = (out, tag) => ` lda #$40
${tag}w: cmp $d012
 bne ${tag}w
 lda #0
 sta $${out.toString(16)}
 sta $${(out + 1).toString(16)}
${tag}l: inc $${out.toString(16)}
 bne ${tag}c
 inc $${(out + 1).toString(16)}
${tag}c: lda $d012
 cmp #$4a
 bne ${tag}l`;

export function turboProgram() {
  const rows = (out, speed) => W8.map((a, i) => ` lda #$${speed}\n sta $d031\n${matrixRow(W8, a, out + 8 * i)}`).join('\n');
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 sta $d031
${speedProbe(0xc100, 'sa')}
${rows(0xc000, '00')}
; The firmware ignores $D031 for a while after a program start (data/ultimate/bench/turbo-window.asm).
${frames(150, 'fw')}
 lda #$0f
 sta $d031
${speedProbe(0xc102, 'sb')}
${rows(0xc040, '0f')}
 lda #0
 sta $d031
 lda #$a5
 sta $c0ff
hold: jmp hold
; Three frames: more than two PAL/NTSC frames at any CPU speed.
delay: ${frames(3, 'dl').trimStart()}
 rts
`;
}

/** Eight rows of eight bytes from the 64 result bytes of one phase. */
export const rowsOf = (bytes) => Array.from({ length: 8 }, (_, i) => [...bytes.subarray(8 * i, 8 * i + 8)]);

export default {
  assertions: ['A:MSID-042'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: 'ENV3 matrix of the 8-SID layout at 1 MHz and at $D031 = $0F (C64U Turbo Registers) in one program',
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'C64U Turbo Registers');
    const settings = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
    for (const [item, value] of Object.entries(settings)) await ctx.configSet('SID Addressing', item, value);
    await ctx.runPrg(turboProgram());
    // No reads while the program runs: a DMA read pauses the CPU (first poll after the program's ~5 s).
    await ctx.waitByte(0xc0ff, b => b === 0xa5, { firstDelayMs: 8000, timeoutMs: 20000 });
    const mem = await ctx.readmem(0xc000, 0x104);
    const slow = rowsOf(mem.subarray(0, 64)), fast = rowsOf(mem.subarray(64, 128));
    const passes = { at1MHz: mem[0x100] | (mem[0x101] << 8), atD031_0F: mem[0x102] | (mem[0x103] << 8) };
    for (const a of W8) await ctx.writemem(a + 0x12, Buffer.from([0]));
    ctx.observe('matrix', { windows: W8.map(a => a.toString(16)), slow, fast, loopPassesIn10Lines: passes });
    ctx.expect('matrix', '1 MHz: identity; $D031=$0F: not the identity (served: one chip answers at every address)');
    // Precondition: the second phase ran at a turbo speed (served: 1,867 passes against 31).
    ctx.check('turbo engaged: more than ten times the 1 MHz loop passes', passes.atD031_0F > 10 * passes.at1MHz && passes.at1MHz > 0, JSON.stringify(passes));
    ctx.check('1 MHz: ENV3 identity over the eight windows', identityMatrix(slow), JSON.stringify(slow), 'MSID-042');
    ctx.check('turbo: the ENV3 test gives wrong results (not the identity)', !identityMatrix(fast), JSON.stringify(fast), 'MSID-042');
    // Which chip answers differed between units (reporter: $D4A0; bench C64U 2026-12-05: $D5A0), so only the shape is checked.
    const full = fast.filter(row => row.every(v => v === 255)).length;
    ctx.observe('turboAnsweringWindow', W8.filter((_, i) => fast[i].every(v => v === 255)).map(a => a.toString(16)));
    ctx.check('turbo: one chip answers at every address (one row all $FF, the others all $00)', full === 1 && fast.every(row => row.every(v => v === row[0] && (v === 0 || v === 255))), JSON.stringify(fast), 'MSID-042');
  },
};
