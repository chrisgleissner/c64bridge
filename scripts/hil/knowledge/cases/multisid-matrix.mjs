// ENV3 matrices on the C64 Ultimate. Socket checks require two working fitted SIDs.
// No accesses are made to undecoded addresses (multisid-mirroring.mjs makes some). All settings are runtime-only and restored by the runner.
import { BASIC_STUB } from '../device.mjs';

export const WINDOWS = [0xd400, 0xd480, 0xd500, 0xd580, 0xd420, 0xd4a0, 0xd520, 0xd5a0, 0xd440, 0xd460];
const hex = n => n.toString(16).padStart(4, '0');

export function identityMatrix(rows) {
  return rows.length > 0 && rows.every((row, i) => row.length === rows.length && row.every((v, j) => v === (i === j ? 255 : 0)));
}

// Assembler for one ENV3 matrix row: silence voice 3 and the volume of every window, wait, gate voice 3 through
// `gateAt` (a listed window or a mirror of one; an array gates each in turn), wait, store $1C of every listed window at `out` + i. Needs `delay`.
export function matrixRow(addresses, gateAt, out) {
  const put = (a, offset, value) => ` lda #$${value.toString(16).padStart(2, '0')}\n sta $${hex(a + offset)}\n`;
  return `${addresses.map(a => put(a, 0x12, 0) + put(a, 0x13, 0) + put(a, 0x14, 0) + put(a, 0x18, 0)).join('')}
; More than two PAL/NTSC frames for release to reach zero and after gate-on for attack.
 jsr delay
${[gateAt].flat().map(g => put(g, 0x0e, 0xff) + put(g, 0x0f, 0x3f) + put(g, 0x13, 0) + put(g, 0x14, 0xf0) + put(g, 0x18, 0x0f) + put(g, 0x12, 0x21)).join('')}
 jsr delay
${addresses.map((a, i) => ` lda $${hex(a + 0x1c)}\n sta $${hex(out + i)}\n`).join('')}`;
}

// About 0.33 s at 1 MHz.
export const DELAY = `delay: ldx #$ff
d1: ldy #$ff
d2: dey
 bne d2
 dex
 bne d1
 rts
`;

export function matrixProgram(addresses, active, gateAt = addresses[active]) {
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
${matrixRow(addresses, gateAt, 0xc000)}
 lda #$a5
 sta $c0ff
hold: jmp hold
${DELAY}`;
}

export default {
  assertions: ['A:MSID-001', 'A:MSID-008', 'A:MSID-010', 'A:MSID-011', 'A:MSID-012', 'A:MSID-013', 'A:MSID-018', 'A:MSID-041'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: 'Eight, nine and ten SID ENV3 identity matrices with CPU and REST reads',
  timeoutMs: 300000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const settings = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
    for (const [item, value] of Object.entries(settings)) await ctx.configSet('SID Addressing', item, value);
    // The socket rows need both sockets decoded with one chip each: no dual-SID split, sockets enabled.
    await ctx.configSet('SID Addressing', 'Ext DualSID Range Split', 'Off');
    for (const n of [1, 2]) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const detected = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetected', detected);
    const fitted = detected.every(d => d && d !== 'None');
    if (!fitted) ctx.notApplicable(['MSID-001', 'MSID-008', 'MSID-011', 'MSID-012', 'MSID-013', 'MSID-041'], `needs a SID in both sockets; detected ${detected.join(', ')}`);
    for (const n of fitted ? [8, 9, 10] : [8]) {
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
      // The owner table: n listed windows that are n independent SIDs (3 voices each) with these settings.
      const owner = { 8: 'MSID-010', 9: 'MSID-011', 10: 'MSID-012' }[n];
      ctx.check(`${n} SIDs: CPU ENV3 identity over the ${n} listed windows`, identityMatrix(cpu), JSON.stringify(cpu), n === 10 ? [owner, 'MSID-001', 'MSID-008', 'MSID-013', 'MSID-041'] : n === 8 ? [owner, 'MSID-001'] : owner);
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
