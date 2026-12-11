// Ultimate Audio sampler registers and behaviour (data/ultimate/hardware.md "Ultimate Audio sampler", converters.md,
// streaming.md). A table-driven 6510 program (../sampler.mjs) performs the register accesses the host asks for, so
// every access is made by the C64 CPU. Sample data is stashed into the REU by that program.
//   all targets: window reads and write-only registers, voice bank and IRQ status, clear register, IRQ line, 24-bit
//     length, repeat-B equal to length, stop and repeat semantics, values kept over a C64 reset, REST modplay probe;
//   u64, c64u (UDP audio stream): signed 8-bit and little-endian 16-bit samples, start address in the REU, volume, pan,
//     repeat positions, interleaved stereo, the converter fixture, the held last sample, reset and volume.
// Mixer: only the sampler is audible. Everything is runtime-only and restored by the runner.
import { irqVerdict } from '../caseVerdicts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from '../../session.mjs';
import { HOSTS } from '../device.mjs';
import { captureAudio, channel, levelStats } from '../audio.mjs';
import {
  DATA, DONE, GO, READY, REU_BASE, RESULT, TABLE, jumps, meanRms, periodTicks, phaseDifference, playSeconds, playbackRate, rigSource, fixtureAnalysis, fixturePcm, tableBytes, voiceAddress, voiceOps,
} from '../sampler.mjs';

const CTRL = { enable: 1, repeat: 2, irq: 4, bits16: 0x10, interleave: 0x40 };
const MAP = 'Map Ultimate Audio $DF20-DFFF';
const CART = 'C64 and Cartridge Settings';

/** Program that handles the sampler IRQ: counts at $C0F0; clears the IRQ at +$1F of voice 0 when `clear`. */
export function irqSource(clear) {
  return `* = $0801
.word $080b, 10
.byte $9e
.text "2061"
.byte 0, 0, 0
start: sei
 lda #0
 sta $c0f0
 sta $c0f1
 sta $c0ff
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #0
 sta $d01a
 lda #$ff
 sta $d019
 lda #<handler
 sta $0314
 lda #>handler
 sta $0315
 lda #0
 sta $df20
 lda #$ff
 sta $df3f
 lda #0
 sta $df21
 lda #$01
 sta $df24
 lda #0
 sta $df25
 sta $df26
 sta $df27
 sta $df29
 sta $df2a
 lda #8
 sta $df2b
 lda #0
 sta $df2e
 lda #100
 sta $df2f
 lda #$a5
 sta $c0ff
 lda #$05
 sta $df20
 cli
hold: jmp hold
handler: inc $c0f0
 bne h1
 inc $c0f1
h1:${clear ? ' lda #$ff\n sta $df3f\n' : ''} jmp $ea81
`;
}

export default {
  assertions: ['A:SMP-001', 'A:SMP-002', 'A:SMP-003', 'A:SMP-004', 'A:SMP-005', 'A:SMP-006', 'A:SMP-007', 'A:SMP-015', 'A:SMP-016', 'A:SMP-017', 'A:SMP-018', 'A:SMP-019', 'A:SMP-021', 'A:SMP-022', 'A:SMP-023', 'A:SMP-024', 'A:SMP-035', 'A:SMP-037', 'A:SMP-042', 'A:SMP-056', 'A:SMP-057', 'A:SMP-059'],
  targets: ['c64u', 'u64', 'u2'],
  description: 'Ultimate Audio sampler: window reads, voice bank, IRQ status and line, 24-bit length, repeat and stop semantics, reset behaviour, and (U64, C64U) sample format, start address, volume, pan, stereo and the converter fixture in the audio stream',
  timeoutMs: 1500000,
  async run(ctx) {
    const target = ctx.target, audio = target !== 'u2', host = HOSTS[target];
    if (target === 'u2' && /II\+$/.test(ctx.info?.product ?? '')) { ctx.check('product is a U2 or U2+L', false, ctx.info.product); return; }
    if (target !== 'u2') await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    await ctx.configSet(CART, MAP, 'Enabled');
    await ctx.configSet(CART, 'RAM Expansion Unit', 'Enabled');
    await ctx.configSet(CART, 'REU Size', '16 MB');
    if (audio) {
      for (const i of ['Vol UltiSid 1', 'Vol UltiSid 2', 'Vol Socket 1', 'Vol Socket 2', 'Vol Drive 1', 'Vol Drive 2', 'Vol Tape Read', 'Vol Tape Write']) await ctx.configSet('Audio Mixer', i, 'OFF');
      for (const i of ['Vol Sampler L', 'Vol Sampler R']) await ctx.configSet('Audio Mixer', i, ' 0 dB');
      await ctx.configSet('Audio Mixer', 'Pan Sampler L', 'Left 5');
      await ctx.configSet('Audio Mixer', 'Pan Sampler R', 'Right 5');
    }
    const obs = {};
    ctx.observe('results', obs);
    const poll = 120;

    // ---- rig ----
    const startRig = async () => { await ctx.writemem(READY, Buffer.from([0])); await ctx.runPrg(rigSource()); await ctx.waitByte(READY, (b) => b === 0x5a, { firstDelayMs: 2500, timeoutMs: 15000 }); };
    const exec = async (ops) => {
      const t = tableBytes(ops);
      await ctx.writemem(TABLE, t);
      await ctx.writemem(DONE, Buffer.from([0]));
      await ctx.writemem(GO, Buffer.from([1]));
      await ctx.waitByte(DONE, (b) => b === 1, { firstDelayMs: 10, timeoutMs: 20000, intervalMs: 20 });
      const reads = ops.filter((o) => o.op === 'r').length;
      return reads ? [...await ctx.readmem(RESULT, reads)] : [];
    };
    const status = async () => (await exec([{ op: 'r', address: 0xdf20 }]))[0];
    const loadReu = async (blocks) => {
      for (const b of blocks) {
        await ctx.writemem(DATA, Buffer.from(b.data));
        await exec([{ op: 'stash', reu: b.reu, length: b.data.length }]);
      }
    };
    const stopAll = async () => exec([...Array.from({ length: 7 }, (_, n) => ({ op: 'w', address: voiceAddress(n), value: 0 })), { op: 'w', address: voiceAddress(0, 0x1f), value: 0xff }]);
    const waitIrq = async (bit, timeoutMs) => {
      const t0 = Date.now();
      for (;;) {
        const s = await status();
        if (s & bit) return { seconds: (Date.now() - t0) / 1000, status: s };
        if (Date.now() - t0 > timeoutMs) return { seconds: null, status: s };
      }
    };

    await startRig();

    // ---- window reads, write-only registers (SMP-002, 006, 007, 017) ----
    const addresses = Array.from({ length: 0xe0 }, (_, i) => 0xdf20 + i);
    const read1 = await exec(addresses.map((address) => ({ op: 'r', address })));
    const zeros = addresses.filter((a) => (a & 1) === 0).length;
    const wantReads = addresses.map((a) => ((a & 1) ? 0x10 : 0));
    obs.windowReads = read1.map((v) => v.toString(16)).join(' ');
    const mapItem = (await ctx.rest('GET', `/v1/configs/${encodeURIComponent(CART)}/${encodeURIComponent(MAP)}`)).json?.[CART]?.[MAP];
    obs.mapItem = mapItem;
    ctx.check('the item Map Ultimate Audio $DF20-DFFF has the default Disabled', mapItem?.default === 'Disabled', JSON.stringify(mapItem), 'SMP-002');
    ctx.check('mapping Enabled: in $DF20-$DFFF every even address reads $00 (no voice interrupt pending) and every odd address reads $10', JSON.stringify(read1) === JSON.stringify(wantReads) && zeros === 112, JSON.stringify(read1), ['SMP-002', 'SMP-006']);
    const wr = [];
    for (let n = 0; n < 7; n++) for (const o of [0x01, 0x02, 0x04, 0x05, 0x06, 0x07, 0x09, 0x0a, 0x0b, 0x0e, 0x0f, 0x11, 0x12, 0x13, 0x15, 0x16, 0x17]) wr.push({ op: 'w', address: voiceAddress(n, o), value: o === 0x01 ? 0 : 0x55 });
    await exec(wr);
    const read2 = await exec(addresses.map((address) => ({ op: 'r', address })));
    ctx.check('after writing $55 (volume 0) to every voice register but control and +$1F, every read returns what it returned before: the voice registers are write-only', JSON.stringify(read2) === JSON.stringify(read1), JSON.stringify(read2), 'SMP-007');
    ctx.check('no read of the window returns more than the interrupt status bits and $10: no register returns a play position', read2.every((v, i) => ((addresses[i] & 1) ? v === 0x10 : v === 0)), JSON.stringify(read2), 'SMP-017');
    await stopAll();

    // ---- voice bank and IRQ status (SMP-004, 005, 006) ----
    await loadReu([{ reu: 0, data: new Array(256).fill(0) }]);
    const bank = [];
    for (let n = 0; n < 7; n++) {
      await exec([...voiceOps(n, { volume: 0, pan: 8, start: REU_BASE, length: 15, divider: 20, repeatA: 0, repeatB: 0x00ffff, control: CTRL.enable | CTRL.irq })]);
      await ctx.sleep(150);
      const s = await status();
      await exec([{ op: 'w', address: voiceAddress(n, 0x1f), value: 1 }]);
      const after = await status();
      bank.push({ voice: n, status: s, afterClear: after });
      await exec([{ op: 'w', address: voiceAddress(n), value: 0 }]);
    }
    obs.bank = bank;
    ctx.check('voice n at $DF20 + 32 n (n = 0 to 6): its end-of-sample interrupt sets bit n of the even-offset status read and nothing else; writing 1 to its +$1F clears it', bank.every((b) => b.status === 1 << b.voice && b.afterClear === 0), JSON.stringify(bank), ['SMP-004', 'SMP-005', 'SMP-006']);
    ctx.check('voice 7 would lie at $DF20 + 224 = $E000, outside the I/O window', voiceAddress(7) === 0xe000, String(voiceAddress(7)), 'SMP-004');
    for (const n of [0, 2, 5]) await exec(voiceOps(n, { volume: 0, start: REU_BASE, length: 15, divider: 20, control: CTRL.enable | CTRL.irq }));
    await ctx.sleep(200);
    const three = await status();
    await exec([{ op: 'w', address: voiceAddress(0, 0x1f), value: 0xff }]);
    const cleared = await status();
    obs.clearAll = { three, cleared };
    ctx.check('three voices finished: status $25; one write of $FF to +$1F clears every voice interrupt', three === 0x25 && cleared === 0, JSON.stringify({ three, cleared }), 'SMP-005');
    await stopAll();

    // ---- timing: 24-bit length, repeat-B, stop, repeat (SMP-042, 019, 035, 005) ----
    const D = 8;
    const L = 0x0a0102;
    const T = playSeconds(L, D, 8, target);
    // A poll is one rig round trip (three writes, a wait on the done byte, a read), so an interrupt is seen up to one round
    // trip plus one poll interval late, and the run starts one round trip before the first poll. The round trip is timed here.
    const trips = [];
    for (let i = 0; i < 8; i++) { const t0 = Date.now(); await status(); trips.push(Date.now() - t0); }
    obs.roundTripMs = trips;
    const tol = (t) => 2 * (Math.max(...trips) + poll) / 1000;
    const run = async (regs, timeoutMs) => {
      await exec(voiceOps(0, { volume: 0, start: REU_BASE, divider: D, repeatA: 0, ...regs }));
      return waitIrq(1, timeoutMs);
    };
    const full = await run({ length: L, repeatB: 0x00ffff, control: CTRL.enable | CTRL.irq }, 4000 + T * 3000);
    await stopAll();
    obs.length24 = { length: L, expectedSeconds: T, measured: full };
    ctx.check(`length ${L} (needs bits 23-16; 16 bits would give ${L & 0xffff}): the end interrupt comes after the time the period formula gives for ${L} samples`, full.seconds !== null && Math.abs(full.seconds - T) <= tol(T), JSON.stringify({ T, ...full }), ['SMP-042', 'SMP-005']);
    const MAXL = 0xffffff, TM = playSeconds(MAXL, 0, 8, target);
    const maxRun = await run({ divider: 0, length: MAXL, repeatB: 0xfffffe + 0, control: CTRL.enable | CTRL.irq }, TM * 1000 + 6000).catch((e) => ({ error: String(e) }));
    await stopAll();
    obs.length16M = { length: MAXL, expectedSeconds: TM, measured: maxRun };
    ctx.check('length $FFFFFF (16 MB from the REU base): the end interrupt comes after the time the period formula gives', maxRun.seconds != null && Math.abs(maxRun.seconds - TM) <= tol(TM), JSON.stringify({ TM, ...maxRun }), 'SMP-042');
    const shortL = 4000, shortT = playSeconds(shortL, 50, 8, target);
    const ctl = await run({ divider: 50, length: shortL, repeatB: 0x00ffff, control: CTRL.enable | CTRL.irq }, 3000);
    await stopAll();
    // If the voice ended at its length, the interrupt would come after about the control time; ten times that is the window.
    const window19 = Math.ceil(10 * Math.max(ctl.seconds ?? 0, shortT) * 1000);
    const same = await run({ divider: 50, length: shortL, repeatB: shortL, control: CTRL.enable | CTRL.irq }, window19);
    await stopAll();
    obs.repeatB = { shortT, control: ctl, equalLength: same, window19 };
    // The measured time includes the start of the run through the rig (about 0.6 s), so the short voice (0.03 s) is checked
    // against a bound of 2 s, not against its own length; the voice with repeat B = length is checked against 3 s.
    ctx.check('control run (repeat B = $FFFF, repeat off, 4000 samples = 0.03 s): the end interrupt comes after the length plus one round trip', ctl.seconds !== null && ctl.seconds <= shortT + tol(shortT), JSON.stringify(ctl), 'SMP-019');
    ctx.check('the same voice with repeat B equal to the length (repeat off): no end interrupt within ten times the control time, and the status stays 0', same.seconds === null && same.status === 0, JSON.stringify(same), 'SMP-019');
    // stop semantics: write control with the interrupt bit and the given enable/repeat bits while the voice is running
    const stopRun = async (ctlWhile) => {
      await exec(voiceOps(0, { volume: 0, start: REU_BASE, divider: D, length: L, repeatA: 0, repeatB: 0x00ffff, control: CTRL.enable | CTRL.irq }));
      await ctx.sleep(0.25 * T * 1000);
      await exec([{ op: 'w', address: voiceAddress(0), value: ctlWhile }]);
      return waitIrq(1, T * 1000 + 3000);
    };
    const stopped = await stopRun(CTRL.irq);
    await stopAll();
    const playsOn = await stopRun(CTRL.irq | CTRL.repeat);
    await stopAll();
    obs.stop = { T, enableAndRepeatClear: stopped, repeatSetEnableClear: playsOn };
    ctx.check(`writing control with enable and repeat clear (interrupt bit kept) a quarter into a ${T.toFixed(2)} s sample stops the voice: no end interrupt`, stopped.seconds === null, JSON.stringify(stopped), 'SMP-035');
    ctx.check('with repeat set, clearing only the enable bit lets the voice play on to its length: the end interrupt comes after the remaining time', playsOn.seconds !== null && Math.abs(playsOn.seconds - 0.75 * T) <= tol(T), JSON.stringify({ T, ...playsOn }), 'SMP-035');

    // ---- values kept over a C64 reset (SMP-021, 023) ----
    await exec(voiceOps(0, { volume: 0, start: REU_BASE, divider: D, length: L, repeatA: 0, repeatB: 0x00ffff }));
    await exec(voiceOps(2, { volume: 0, start: REU_BASE, divider: 8, length: 0x060000, repeatA: 0, repeatB: 0xfffffe, control: CTRL.enable | CTRL.irq }));
    await ctx.reset();
    await ctx.sleep(4000);
    await startRig();
    const st0 = await status();
    const kept = await (async () => {
      await exec([{ op: 'w', address: voiceAddress(0), value: CTRL.enable | CTRL.irq }]);
      return waitIrq(1, T * 1000 + 3000);
    })();
    await stopAll();
    obs.reset = { statusAfterReset: st0, keptRun: kept, T };
    ctx.check('a voice playing 393,216 samples with interrupt enabled before a C64 reset would have finished within 4 s; after the reset and a 4 s wait no interrupt status is set: the reset stopped it', st0 === 0, JSON.stringify({ st0 }), 'SMP-021');
    ctx.check('after the reset only control is written: rate, start and length written before it are still in effect (the end interrupt comes after the time for the old length)', kept.seconds !== null && Math.abs(kept.seconds - T) <= tol(T), JSON.stringify({ T, ...kept }), 'SMP-023');

    // ---- IRQ line (SMP-015) ----
    const irqRuns = {}, IRQ_GAP = 0.3;
    const count = async () => { const m = await ctx.readmem(0xc0f0, 2); return m[0] + 256 * m[1]; };
    for (const clear of [true, false]) {
      await ctx.runPrg(irqSource(clear));
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 15000 });
      await ctx.sleep(600);
      const c1 = await count();
      const t1 = Date.now();
      await ctx.sleep(IRQ_GAP * 1000);
      const c2 = await count();
      irqRuns[clear ? 'cleared' : 'notCleared'] = [c1, c2];
      irqRuns[clear ? 'clearedGap' : 'notClearedGap'] = (Date.now() - t1) / 1000;
    }
    obs.irq = irqRuns;
    const iv = irqVerdict(irqRuns.cleared, irqRuns.notCleared, IRQ_GAP);
    ctx.check('end-of-sample interrupt (control bit 2) with the CIA and VIC interrupts off: the C64 IRQ handler runs once when it clears the voice interrupt at +$1F', iv.okCleared, JSON.stringify(irqRuns.cleared), 'SMP-015');
    ctx.check('without the clear the IRQ line stays asserted: the 16-bit entry counter rises by at least 0.3 s x 985,248 / 300 cycles per entry', iv.ok, JSON.stringify({ irqRuns, ...iv }), 'SMP-015');

    // ---- REST modplay safe probe (SMP-037) ----
    const mod = await ctx.rest('PUT', '/v1/runners:modplay?file=%2FTemp%2F_kc-none.mod');
    obs.modplay = { status: mod.status, text: mod.text.slice(0, 120) };
    ctx.check('PUT runners:modplay with a file that does not exist answers 404 (501 would mean no sampler)', mod.status === 404, JSON.stringify(obs.modplay), 'SMP-037');
    ctx.check('the sampler is present (voices run, status reads work)', bank.length === 7 && bank.every((b) => b.status === 1 << b.voice), JSON.stringify(bank), 'SMP-003');

    if (!audio) {
      ctx.notApplicable(['SMP-001', 'SMP-016', 'SMP-018', 'SMP-022', 'SMP-024', 'SMP-056', 'SMP-057', 'SMP-059'], 'no UDP audio stream on the U2 family; the sample data is not observable here');
      return;
    }

    // ---- audio (U64, C64U) ----
    await startRig();
    const cap = async (ms = 600) => {
      const r = await captureAudio(ctx, host, ms);
      const l = meanRms(channel(r.pcm, 0)), rr = meanRms(channel(r.pcm, 1));
      return { l: l.mean, r: rr.mean, lRms: l.rms, rRms: rr.rms, pcm: r.pcm };
    };
    const brief = (c) => ({ l: +c.l.toFixed(1), r: +c.r.toFixed(1), lRms: +c.lRms.toFixed(1), rRms: +c.rRms.toFixed(1) });
    const base1 = await cap(), base2 = await cap();
    const eps = Math.max(4 * Math.max(Math.abs(base1.l - base2.l), Math.abs(base1.r - base2.r)), 2);
    const quiet = (c, side) => Math.abs(c[side] - base1[side]) <= eps;
    obs.baseline = { a: brief(base1), b: brief(base2), eps };
    const loop = (regs) => voiceOps(0, { volume: 32, pan: 8, start: REU_BASE, divider: 40, repeatA: 0, ...regs, control: CTRL.enable | CTRL.repeat | (regs.bits16 ? CTRL.bits16 : 0) | (regs.interleave ? CTRL.interleave : 0) });
    const play = async (regs) => { await exec(loop(regs)); await ctx.sleep(200); const c = await cap(); await exec([{ op: 'w', address: voiceAddress(0), value: 0 }, { op: 'w', address: voiceAddress(0, 1), value: 0 }]); return c; };
    const k = (a, n) => new Array(n).fill(a);
    await loadReu([
      { reu: 0x000000, data: k(0x40, 256) }, { reu: 0x000100, data: k(0xc0, 256) }, { reu: 0x000200, data: k(0x00, 256) },
      { reu: 0x000300, data: [...k(0x00, 256).map((_, i) => (i % 2 ? 0x40 : 0x00))] },
      { reu: 0x000400, data: [...k(0, 256).map((_, i) => (i % 2 ? 0x00 : 0x40))] },
      { reu: 0x012345, data: k(0x40, 256) }, { reu: 0x0234ab, data: k(0xc0, 256) },
      { reu: 0x000600, data: [...k(0x40, 256), ...k(0xc0, 256)] },
    ]);
    const m = {};
    m.plus = await play({ length: 256, repeatB: 255, start: REU_BASE });
    m.minus = await play({ length: 256, repeatB: 255, start: REU_BASE + 0x100 });
    m.zero = await play({ length: 256, repeatB: 255, start: REU_BASE + 0x200 });
    const level = (c) => c.l - base1.l;
    obs.signed = Object.fromEntries(Object.entries(m).map(([key, c]) => [key, brief(c)]));
    ctx.check('8-bit samples are signed with centre 0: constant $40 gives a positive level, $C0 a negative level of the same size, $00 no level', level(m.plus) > 0 && level(m.minus) < 0 && Math.abs(level(m.plus) + level(m.minus)) <= 0.1 * level(m.plus) && Math.abs(level(m.zero)) <= 0.1 * level(m.plus), JSON.stringify(obs.signed), ['SMP-016', 'SMP-001']);
    // 16 bit little endian: bytes 00 40 is $4000, bytes 40 00 is $0040
    const le = await play({ length: 256, repeatB: 254, start: REU_BASE + 0x300, bits16: true, divider: 40 });
    const be = await play({ length: 256, repeatB: 254, start: REU_BASE + 0x400, bits16: true, divider: 40 });
    obs.bits16 = { le: brief(le), swapped: brief(be) };
    ctx.check('16-bit samples are little endian: bytes $00,$40 give the level of the 8-bit sample $40, bytes $40,$00 (value $0040) give less than 1/100 of it', Math.abs(level(le) - level(m.plus)) <= 0.1 * level(m.plus) && Math.abs(be.l - base1.l) <= 0.01 * level(m.plus) + eps, JSON.stringify(obs.bits16), 'SMP-016');
    // start address bytes
    const p = await play({ length: 256, repeatB: 255, start: REU_BASE + 0x012345 });
    const q = await play({ length: 256, repeatB: 255, start: REU_BASE + 0x0234ab });
    obs.start = { p: brief(p), q: brief(q) };
    ctx.check('start address $1012345 plays the data at REU offset $012345 (positive), $10234AB the data at $0234AB (negative): all four address bytes and REU offset X = $1000000 + X', level(p) > 0.9 * level(m.plus) && level(q) < 0.9 * level(m.minus), JSON.stringify(obs.start), ['SMP-024', 'SMP-005', 'SMP-001']);
    // SMP-019 in the stream: repeat B = length with repeat off: 4000 zero samples, then $40; the voice reaches the $40 data
    // only if it plays past its length. The window lies 0.8 s to 1.3 s after the length time and the data last 2.6 s beyond it.
    const L19 = 4000, T19 = playSeconds(L19, 1000, 8, target);
    const O19 = 0x100000; // away from the sample blocks of the other checks
    await loadReu([{ reu: O19, data: k(0, L19) }, { reu: O19 + L19, data: k(0x40, 16384) }]);
    await exec(voiceOps(0, { volume: 32, pan: 8, start: REU_BASE + O19, divider: 1000, length: L19, repeatA: 0, repeatB: L19, control: CTRL.enable }));
    await ctx.sleep(T19 * 1000 + 800);
    const past = await cap(500);
    await stopAll();
    obs.playsPast = { T19, past: brief(past), constant: brief(m.plus) };
    ctx.check('repeat B = length, repeat off: after the length time the voice goes on into the $40 data that follow the 4000 zero samples; the level is that of the constant $40 sample (0.9 or more)', level(past) > 0.9 * level(m.plus), JSON.stringify(obs.playsPast), 'SMP-019');
    // volume, pan
    const vol = {};
    for (const v of [16, 32, 48, 0xe0]) vol[v] = await play({ length: 256, repeatB: 255, start: REU_BASE, volume: v });
    obs.volume = Object.fromEntries(Object.entries(vol).map(([v, c]) => [v, brief(c)]));
    ctx.check('volume (bits 5-0) scales the level linearly: 32 gives twice the level of 16, 48 three times; $E0 (bits 7-6 set) equals 32', Math.abs(level(vol[32]) / level(vol[16]) - 2) < 0.1 && Math.abs(level(vol[48]) / level(vol[16]) - 3) < 0.15 && Math.abs(level(vol[0xe0]) - level(vol[32])) <= 0.05 * level(vol[32]), JSON.stringify(obs.volume), 'SMP-005');
    const pan = {};
    for (const pv of [0, 8, 15]) pan[pv] = await play({ length: 256, repeatB: 255, start: REU_BASE, pan: pv });
    obs.pan = Object.fromEntries(Object.entries(pan).map(([v, c]) => [v, brief(c)]));
    ctx.check('pan 0 is left only, 15 right only (the sampler L and R mixer channels panned hard left and right); 8 is on both', level(pan[0]) > 0 && quiet(pan[0], 'r') && pan[15].r - base1.r > 0 && quiet(pan[15], 'l') && pan[8].l - base1.l > 0 && pan[8].r - base1.r > 0, JSON.stringify(obs.pan), 'SMP-005');
    // repeat positions: second half only
    const rep = await play({ length: 512, repeatA: 256, repeatB: 511, start: REU_BASE + 0x600 });
    const rep0 = await play({ length: 512, repeatA: 0, repeatB: 255, start: REU_BASE + 0x600 });
    obs.repeat = { second: brief(rep), first: brief(rep0) };
    ctx.check('repeat A/B: with A = 256 and B = 511 the voice loops the negative second half, with A = 0 and B = 255 the positive first half', level(rep) < 0 && level(rep0) > 0, JSON.stringify(obs.repeat), 'SMP-005');
    // held last sample (SMP-035)
    await exec(loop({ length: 256, repeatB: 255, start: REU_BASE }));
    await ctx.sleep(200);
    await exec([{ op: 'w', address: voiceAddress(0), value: 0 }]);
    await ctx.sleep(100);
    const held = await cap();
    await exec([{ op: 'w', address: voiceAddress(0, 1), value: 0 }]);
    await ctx.sleep(100);
    const silenced = await cap();
    obs.held = { held: brief(held), volume0: brief(silenced) };
    ctx.check('after control 0 the stopped voice keeps its last sample as a constant level (level of $40, no AC); writing volume 0 as well silences it', Math.abs(level(held) - level(m.plus)) <= 0.1 * level(m.plus) && held.lRms <= base1.lRms + eps && Math.abs(silenced.l - base1.l) <= eps, JSON.stringify(obs.held), 'SMP-035');
    // interleaved stereo (SMP-018): left bytes +$40, right bytes -$20
    await loadReu([{ reu: 0x000800, data: Array.from({ length: 256 }, (_, i) => (i % 2 ? 0xe0 : 0x40)) }]);
    const stereoRegs = (n, start, pan) => voiceOps(n, { volume: 32, pan, start, divider: 40, length: 256, repeatA: 0, repeatB: 254 });
    await exec([...stereoRegs(0, REU_BASE + 0x800, 0), ...stereoRegs(1, REU_BASE + 0x801, 15),
      { op: 'w', address: voiceAddress(0), value: CTRL.enable | CTRL.repeat | CTRL.interleave }, { op: 'w', address: voiceAddress(1), value: CTRL.enable | CTRL.repeat | CTRL.interleave }]);
    await ctx.sleep(200);
    const st = await cap();
    await stopAll();
    obs.stereo = brief(st);
    const lv = st.l - base1.l, rv = st.r - base1.r;
    ctx.check('interleave: voice A (pan 0) at the base plays the even bytes ($40, positive), voice B (pan 15) one byte later the odd bytes ($E0 = -32, negative), the levels in the ratio 2 : -1', lv > 0 && rv < 0 && Math.abs(lv / -rv - 2) < 0.2, JSON.stringify(obs.stereo), 'SMP-018');
    // restore mixer pans for the fixture: the fixture writes its own volume and pan
    // converter fixture (SMP-056, SMP-057)
    const fixture = fs.readFileSync(path.join(REPO, 'test/fixtures/gd2/ultimate/sampler.asm'), 'utf8');
    // The fixture writes repeat A = 0 and repeat B = length. Without those writes (both registers 0) the position never
    // equals repeat B, so each voice plays its bytes once and stops with the repeat bit set.
    await exec([0, 1].flatMap((n) => voiceOps(n, { control: 0, repeatA: 0, repeatB: 0 })));
    const noRepeat = fixture.replace(/ +lda #0 +; repeat A[\s\S]*?sta \$df57\n/, '');
    await ctx.runPrg(noRepeat);
    await ctx.sleep(3000);
    const once = await captureAudio(ctx, host, 800);
    const onceL = channel(once.pcm, 0);
    obs.fixtureWithoutRepeatWrites = { spread: levelStats(onceL).p2p, removed: fixture.length - noRepeat.length };
    ctx.check('the fixture without its repeat A and B writes (both 0): each voice plays once and stops, the stream is constant', fixture.length > noRepeat.length && levelStats(onceL).p2p === 0, JSON.stringify(obs.fixtureWithoutRepeatWrites), 'SMP-059');
    await ctx.runPrg(fixture);
    await ctx.sleep(3000);
    const fx = await captureAudio(ctx, host, 800);
    const left = channel(fx.pcm, 0), right = channel(fx.pcm, 1);
    const fs0 = fx.frameRate || 47983;
    const syms = (await ctx.assemble(fixture)).symbols;
    const rate = playbackRate(syms.get('snd_divider_hi') * 256 + syms.get('snd_divider_lo'), 8, target);
    obs.fixtureInput = { frameRate: fx.frameRate, packets: fx.packets, lost: fx.lost };
    ctx.artifact('fixture-stream.json', { frameRate: fx.frameRate, left: Array.from(left.slice(0, 4000)), right: Array.from(right.slice(0, 4000)) });
    ctx.expect('fixture', 'the 64 frames hold sin(i/4) left and cos(i/4) right (2.55 periods, period 8 pi samples): both channels peak at rate / (8 pi), equal amplitude, right leads left by 90 degrees');
    obs.fixtureRate = rate;
    ctx.artifact('fixture-note.txt', `rate ${rate}`);
    // The 64 frames hold sin(i/4) and cos(i/4), 2.55 periods: the loop repeats every 64 samples, so the stream has lines at
    // multiples of rate / 64, the strongest being lines 2 and 3. Expected amplitudes and phase come from the buffer's DFT.
    const fa = fixtureAnalysis(left, right, fs0, rate / 64, fixturePcm(fixture));
    obs.fixtureLines = fa;
    ctx.check('converted sample (the converter fixture sampler.asm): the strongest lines of the left channel are 2 and 3 times rate / 64, each within 0.5 % of that frequency, and line 3 relative to line 2 is the buffer DFT value within 10 %', fa.spectrum, JSON.stringify(fa), 'SMP-056');
    ctx.check('two-voice stereo from the fixture: at lines 2 and 3 the right channel has the amplitude of the buffer DFT relative to the left (within 10 %) and the phase of right minus left of the buffer DFT (within 11.25 degrees)', fa.stereo, JSON.stringify(fa), 'SMP-057');
    await ctx.reset();

    // ---- volume zeroed by a C64 reset (SMP-022) ----
    await ctx.sleep(4000);
    await startRig();
    await loadReu([{ reu: 0, data: k(0x40, 256) }]);
    await exec(voiceOps(0, { volume: 40, pan: 0, start: REU_BASE, divider: 40, length: 256, repeatA: 0, repeatB: 255, control: CTRL.enable | CTRL.repeat }));
    await ctx.sleep(200);
    const before = await cap(400);
    await ctx.reset();
    await ctx.sleep(4000);
    await startRig();
    const afterReset = await cap(400);
    await exec([{ op: 'w', address: voiceAddress(0), value: CTRL.enable | CTRL.repeat }]);
    await ctx.sleep(200);
    const noVolume = await cap(400);
    await exec([{ op: 'w', address: voiceAddress(0, 1), value: 32 }]);
    await ctx.sleep(200);
    const withVolume = await cap(400);
    await stopAll();
    obs.resetVolume = { before: brief(before), afterReset: brief(afterReset), controlOnly: brief(noVolume), volumeWritten: brief(withVolume) };
    ctx.check('a C64 reset stops a looping voice and writes volume 0 (firmware master since 2026-09-22): after the reset the level is gone, writing control alone stays silent, writing volume 32 then plays on the left channel only (start address and pan 0 were kept)', level(before) > 0 && Math.abs(afterReset.l - base1.l) <= eps + 0.02 * level(before) && Math.abs(noVolume.l - base1.l) <= eps + 0.02 * level(before) && withVolume.l - base1.l > 0.5 * level(before) * 32 / 40 && quiet(withVolume, 'r'), JSON.stringify(obs.resetVolume), ['SMP-022', 'SMP-021', 'SMP-023']);
  },
};
