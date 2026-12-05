// ENV3 matrices on the C64 Ultimate. Socket checks require two working fitted SIDs.
// No accesses are made to undecoded addresses. All settings are runtime-only and restored by the runner.
import { BASIC_STUB } from '../device.mjs';

const WINDOWS = [0xd400, 0xd480, 0xd500, 0xd580, 0xd420, 0xd4a0, 0xd520, 0xd5a0, 0xd440, 0xd460];
const hex = n => n.toString(16).padStart(4, '0');

export function identityMatrix(rows) {
  return rows.length > 0 && rows.every((row, i) => row.length === rows.length && row.every((v, j) => v === (i === j ? 255 : 0)));
}

export function matrixProgram(addresses, active) {
  const put = (a, offset, value) => ` lda #$${value.toString(16).padStart(2, '0')}\n sta $${hex(a + offset)}\n`;
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
${addresses.map(a => put(a, 0x12, 0) + put(a, 0x13, 0) + put(a, 0x14, 0) + put(a, 0x18, 0)).join('')}
; More than two PAL/NTSC frames for release to reach zero and after gate-on for attack.
 jsr delay
${put(addresses[active], 0x0e, 0xff)}${put(addresses[active], 0x0f, 0x3f)}${put(addresses[active], 0x13, 0)}${put(addresses[active], 0x14, 0xf0)}${put(addresses[active], 0x18, 0x0f)}${put(addresses[active], 0x12, 0x21)}
 jsr delay
${addresses.map((a, i) => ` lda $${hex(a + 0x1c)}\n sta $${hex(0xc000 + i)}\n`).join('')}
 lda #$a5
 sta $c0ff
hold: jmp hold
delay: ldx #$ff
d1: ldy #$ff
d2: dey
 bne d2
 dex
 bne d1
 rts
`;
}

export default {
  assertions: ['A:MSID-013', 'A:MSID-018', 'A:MSID-041'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: 'Eight, nine and ten SID ENV3 identity matrices with CPU and REST reads',
  timeoutMs: 300000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const settings = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
    for (const [item, value] of Object.entries(settings)) await ctx.configSet('SID Addressing', item, value);
    for (const n of [8, 9, 10]) {
      if (n === 9) await ctx.configSet('SID Addressing', 'SID Socket 1 Address', '$D440');
      if (n === 10) await ctx.configSet('SID Addressing', 'SID Socket 2 Address', '$D460');
      const addresses = WINDOWS.slice(0, n), cpu = [], rest = [];
      for (let row = 0; row < n; row++) {
        await ctx.runPrg(matrixProgram(addresses, row));
        await ctx.waitByte(0xc0ff, b => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 12000 });
        cpu.push([...await ctx.readmem(0xc000, n)]);
        const values = [];
        for (const a of addresses) values.push((await ctx.readmem(a + 0x1c, 1))[0]);
        rest.push(values);
        await ctx.writemem(addresses[row] + 0x12, Buffer.from([0]));
        await ctx.writemem(addresses[row] + 0x18, Buffer.from([0]));
      }
      ctx.observe(`matrix${n}`, { addresses: addresses.map(hex), cpu, rest });
      if (n === 10) ctx.check('ten mapped windows: CPU ENV3 identity', identityMatrix(cpu), JSON.stringify(cpu), ['MSID-013', 'MSID-041']);
      if (n === 10) ctx.check('ten mapped windows: REST ENV3 identity', identityMatrix(rest), JSON.stringify(rest), 'MSID-041');
    }
    // Overlap the two UltiSID decoders, gate through the shared window, then separate
    // the decoders while the program is holding the envelope so both can be read.
    await ctx.configSet('SID Addressing', 'SID Socket 1 Address', 'Unmapped');
    await ctx.configSet('SID Addressing', 'SID Socket 2 Address', 'Unmapped');
    await ctx.configSet('SID Addressing', 'UltiSID Range Split', 'Off');
    await ctx.configSet('SID Addressing', 'UltiSID 2 Address', '$D400');
    await ctx.runPrg(matrixProgram([0xd400], 0));
    await ctx.waitByte(0xc0ff, b => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 12000 });
    await ctx.configSet('SID Addressing', 'UltiSID 2 Address', '$D420');
    const overlap = [(await ctx.readmem(0xd41c, 1))[0], (await ctx.readmem(0xd43c, 1))[0]];
    ctx.observe('overlapSeparatedEnv3', overlap);
    ctx.check('both decoders received the shared gate-on write', overlap.every(v => v === 255), JSON.stringify(overlap), 'MSID-018');
    for (const a of [0xd400, 0xd420]) {
      await ctx.writemem(a + 0x12, Buffer.from([0]));
      await ctx.writemem(a + 0x18, Buffer.from([0]));
    }
  },
};
