// Auto Address Mirroring (data/ultimate/multisid.md, Address rules): with mirroring Enabled, ENV3 rows gated through
// window + $200 (10-SID map) or window + $40 / + $200 (8-SID map) must give the identity over the listed windows;
// with mirroring Disabled, gate-on writes to those addresses must reach no listed window, while a write to a listed
// window still does. The Disabled rows write to undecoded addresses, which had no effect on a C64U 1.2.1 (MSID-031).
// At 1 MHz (Turbo Control Off). All settings are runtime-only and restored by the runner.
import { WINDOWS, identityMatrix, matrixProgram } from './multisid-matrix.mjs';

const W8 = WINDOWS.slice(0, 8), W10 = WINDOWS;
const hex = (n) => n.toString(16);

/** True when `row` is `$FF` at `active` (or nowhere, for null) and `$00` everywhere else. */
export function rowIs(row, active) {
  return row.length > 0 && row.every((v, j) => v === (j === active ? 255 : 0));
}

export default {
  assertions: ['A:MSID-020'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: 'Auto Address Mirroring: ENV3 through + $40 / + $200 mirrors with mirroring Enabled; no listed window reached with Disabled',
  timeoutMs: 300000,
  async run(ctx) {
    const row = async (listed, active, gateAt) => {
      await ctx.runPrg(matrixProgram(listed, active, gateAt));
      await ctx.waitByte(0xc0ff, b => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 12000 });
      return [...await ctx.readmem(0xc000, listed.length)];
    };
    const mirrored = async (listed, offset) => { const rows = []; for (let i = 0; i < listed.length; i++) rows.push(await row(listed, i, listed[i] + offset)); return rows; };
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const base = { 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    for (const [item, value] of Object.entries(base)) await ctx.configSet('SID Addressing', item, value);
    for (const n of [1, 2]) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const detected = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetected', detected);
    if (!detected.every(d => d && d !== 'None')) { ctx.notApplicable('MSID-020', `the 10-SID map needs a SID in both sockets; detected ${detected.join(', ')}`); return; }
    const obs = {};

    await ctx.configSet('SID Addressing', 'Auto Address Mirroring', 'Enabled');
    obs.on10plus200 = await mirrored(W10, 0x200);
    await ctx.configSet('SID Addressing', 'Auto Address Mirroring', 'Disabled');
    obs.off10plus200 = await row(W10, null, W10.map(a => a + 0x200));
    obs.off10control = await row(W10, 0);

    await ctx.configSet('SID Addressing', 'SID Socket 1 Address', 'Unmapped');
    await ctx.configSet('SID Addressing', 'SID Socket 2 Address', 'Unmapped');
    await ctx.configSet('SID Addressing', 'Auto Address Mirroring', 'Enabled');
    obs.on8plus40 = await mirrored(W8, 0x40);
    obs.on8plus200 = await mirrored(W8, 0x200);
    await ctx.configSet('SID Addressing', 'Auto Address Mirroring', 'Disabled');
    obs.off8 = await row(W8, null, [...W8.map(a => a + 0x40), ...W8.map(a => a + 0x200)]);
    obs.off8control = await row(W8, 0);
    // Each program silences every listed window first; close the last gate (sockets were silenced by the 10-SID rows).
    for (const a of W8) await ctx.writemem(a + 0x12, Buffer.from([0]));
    await ctx.writemem(0xd418, Buffer.from([0]));

    ctx.observe('rows', { listed10: W10.map(hex), listed8: W8.map(hex), ...obs });
    ctx.expect('rows', 'Enabled: identity through the mirrors; Disabled: mirror writes reach no listed window, a listed write reaches its own');
    ctx.check('10-SID map, mirroring Enabled: gate-on at window + $200 reaches exactly that window', identityMatrix(obs.on10plus200), JSON.stringify(obs.on10plus200), 'MSID-020');
    ctx.check('8-SID map, mirroring Enabled: gate-on at window + $40 reaches exactly that window', identityMatrix(obs.on8plus40), JSON.stringify(obs.on8plus40), 'MSID-020');
    ctx.check('8-SID map, mirroring Enabled: gate-on at window + $200 reaches exactly that window', identityMatrix(obs.on8plus200), JSON.stringify(obs.on8plus200), 'MSID-020');
    ctx.check('10-SID map, mirroring Disabled: gate-on at every window + $200 reaches no listed window', rowIs(obs.off10plus200, null), JSON.stringify(obs.off10plus200), 'MSID-020');
    ctx.check('8-SID map, mirroring Disabled: gate-on at every window + $40 and + $200 reaches no listed window', rowIs(obs.off8, null), JSON.stringify(obs.off8), 'MSID-020');
    // Controls: the same reads see a gate-on written to a listed window, so the zero rows are not a dead readout.
    ctx.check('control: 10-SID map, Disabled, gate-on at $D400 reads $FF there only', rowIs(obs.off10control, 0), JSON.stringify(obs.off10control));
    ctx.check('control: 8-SID map, Disabled, gate-on at $D400 reads $FF there only', rowIs(obs.off8control, 0), JSON.stringify(obs.off8control));
  },
};
