// REST writemem to the Socket 1 window against 6510 writes (data/ultimate/multisid.md, Detection, MSID-044), in the
// 10-SID map. A 6510 program presets voice 3 of both sockets (attack 0, sustain 15, gate off, volume 15), so a gate-on
// that reaches Socket 2 shows as ENV3 $FF there. Each trial writes gate-on to Socket 1 ($D452, as the last byte of a
// 5-byte write $D44E-$D452), reads ENV3 of both sockets, writes gate-off and waits for the release.
import { BASIC_STUB } from '../device.mjs';

const TRIALS = 200;

/** Counts of a list of [socket1 ENV3, socket2 ENV3] pairs read after gate-on to Socket 1. */
export function tally(pairs) {
  return { trials: pairs.length, socket1On: pairs.filter(([a]) => a === 255).length, socket2On: pairs.filter(([, b]) => b !== 0).length };
}

const preset = [0xd440, 0xd460].map(a => [[0x12, 0x20], [0x13, 0x00], [0x14, 0xf0], [0x0e, 0xff], [0x0f, 0x3f], [0x18, 0x0f]]
  .map(([o, v]) => ` lda #$${v.toString(16)}\n sta $${(a + o).toString(16)}`).join('\n')).join('\n');

const frames = (n, tag) => ` ldx #${n}
${tag}1: lda $d012
 bne ${tag}1
 lda $d011
 bmi ${tag}1
${tag}2: lda $d012
 beq ${tag}2
 dex
 bne ${tag}1`;

/** Presets both sockets; with `cpuTrials`, runs that many 6510 trials and stores the ENV3 pairs at $C000 + 2 i. */
export function socketProgram(cpuTrials = 0) {
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${preset}
${frames(5, 'f0')}
${cpuTrials ? ` lda #0
 sta $fb
 lda #$c0
 sta $fc
 lda #${cpuTrials}
 sta $fd
trial: lda #$21
 sta $d452
${frames(3, 'f1')}
 ldy #0
 lda $d45c
 sta ($fb),y
 iny
 lda $d47c
 sta ($fb),y
 lda #$20
 sta $d452
${frames(3, 'f2')}
 clc
 lda $fb
 adc #2
 sta $fb
 bcc nc
 inc $fc
nc: dec $fd
 bne trial` : ''}
 lda #$a5
 sta $cfff
hold: jmp hold
`;
}

export default {
  assertions: ['A:MSID-044'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: `Socket 1 gate-on by REST writemem against 6510 writes, ${TRIALS} trials each: how often Socket 2 ENV3 also rises`,
  timeoutMs: 180000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const map = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    for (const [item, value] of Object.entries(map)) await ctx.configSet('SID Addressing', item, value);
    for (const n of [1, 2]) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const detected = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetected', detected);
    if (!detected.every(d => d && d !== 'None')) { ctx.notApplicable('MSID-044', `needs a SID in both sockets; detected ${detected.join(', ')}`); return; }

    await ctx.runPrg(socketProgram(TRIALS));
    await ctx.waitByte(0xcfff, b => b === 0xa5, { firstDelayMs: Math.ceil(TRIALS * 6 / 50) * 1000 + 2000, timeoutMs: 45000 });
    const raw = await ctx.readmem(0xc000, 2 * TRIALS);
    const cpu = tally(Array.from({ length: TRIALS }, (_, i) => [raw[2 * i], raw[2 * i + 1]]));

    // The program holds in a loop with both sockets preset and gate off; the host now writes and reads by REST only.
    const env3 = async () => [...await ctx.readmem(0xd45c, 1), ...await ctx.readmem(0xd47c, 1)];
    const pairs = [], notIdle = [];
    for (let i = 0; i < TRIALS; i++) {
      const idle = await env3();
      if (idle.some(v => v !== 0)) { notIdle.push({ trial: i, idle }); await ctx.writemem(0xd472, Buffer.from([0x20])); await ctx.writemem(0xd452, Buffer.from([0x20])); await ctx.sleep(30); }
      await ctx.writemem(0xd44e, Buffer.from([0xff, 0x3f, 0x00, 0x00, 0x21]));
      await ctx.sleep(60);
      pairs.push(await env3());
      await ctx.writemem(0xd452, Buffer.from([0x20]));
      await ctx.sleep(30);
    }
    const rest = tally(pairs);
    for (const a of [0xd452, 0xd472]) await ctx.writemem(a, Buffer.from([0x00]));
    for (const a of [0xd458, 0xd478]) await ctx.writemem(a, Buffer.from([0x00]));
    ctx.observe('cpu', cpu);
    ctx.observe('rest', { ...rest, notIdleBeforeTrial: notIdle.slice(0, 20), notIdleCount: notIdle.length });
    ctx.expect('leak', 'REST gate-on to Socket 1 sometimes also raises Socket 2 ENV3; 6510 gate-on never does');
    ctx.check('precondition: every gate-on raised Socket 1 ENV3 to $FF, by 6510 and by REST', cpu.socket1On === TRIALS && rest.socket1On === TRIALS, JSON.stringify({ cpu, rest }));
    ctx.check(`6510 writes to Socket 1 never raised Socket 2 ENV3 (${TRIALS} trials)`, cpu.socket2On === 0, JSON.stringify(cpu), 'MSID-044');
    ctx.check(`REST writemem to Socket 1 raised Socket 2 ENV3 at least once in ${TRIALS} trials`, rest.socket2On > 0, JSON.stringify(rest), 'MSID-044');
  },
};
