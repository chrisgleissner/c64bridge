import { BASIC_STUB } from '../device.mjs';
import { parseSlot, uciProgram } from '../uci-asm.mjs';

export function colorChanged(before, after, index, rgb) {
  if (before.length !== 48 || after.length !== 48 || rgb.length !== 3) return false;
  return after.every((v, i) => v === (i >= index * 3 && i < index * 3 + 3 ? rgb[i - index * 3] : before[i]));
}

const meanOf = (t) => t.ms.reduce((x, y) => x + y, 0) / t.ms.length;
/** The checks of the idle C64U palette round trips: completion within one PAL frame, and 1 MHz slower than 64 MHz. */
export function c64uPaletteTimingProblems(timings) {
  const problems = [];
  for (const [key, t] of Object.entries(timings)) {
    if (t.timeouts !== 0) problems.push(`${key}: ${t.timeouts} timeouts`);
    if (!t.statuses.every((s) => s === '00,OK')) problems.push(`${key}: status other than 00,OK`);
    if (!(Math.max(...t.ms) < 19.7)) problems.push(`${key}: an exchange took ${Math.max(...t.ms)} ms, not within one PAL frame (19.7 ms)`);
  }
  for (const kind of ['set', 'get']) {
    const fast = timings[`64-idle-${kind}`], slow = timings[`1-idle-${kind}`];
    if (!fast || !slow) problems.push(`${kind}: a speed is missing`);
    else if (!(meanOf(slow) > meanOf(fast))) problems.push(`${kind}: the 1 MHz mean ${meanOf(slow)} ms is not above the 64 MHz mean ${meanOf(fast)} ms`);
  }
  return problems;
}

export default {
  assertions: ['A:UCI-185', 'A:UPIC-110', 'A:UPIC-112', 'A:UPIC-113', 'A:UPIC-152', 'A:UCI-262'],
  targets: ['u64', 'c64u'],
  description: 'UCI palette: set one RGB colour, reset and read back',
  timeoutMs: 180000,
  async run(ctx) {
    await ctx.configSet('C64 and Cartridge Settings', 'Command Interface', 'Enabled');
    const c64u = ctx.target === 'c64u';
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', c64u ? 'C64U Turbo Registers' : 'U64 Turbo Registers');
    const go = async (cmds) => {
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (v) => v === 0xa5, { firstDelayMs: 1500 });
      const memory = await ctx.readmem(0xc000, cmds.length * 128);
      return cmds.map((_, i) => parseSlot(memory.subarray(i * 128, (i + 1) * 128)));
    };
    const get = (slot) => Buffer.from(slot.respHex, 'hex');
    const originalSlot = (await go([[4, 0x51]]))[0];
    const original = get(originalSlot);
    if (original.length !== 48 || originalSlot.timeout) throw new Error('cannot capture original palette');
    let baseline, changed, reset;
    try {
      const slots = await go([[4, 0x54], [4, 0x51], [4, 0x53, 2, 1, 2, 3], [4, 0x51], [4, 0x54], [4, 0x51]]);
      baseline = get(slots[1]); changed = get(slots[3]); reset = get(slots[5]);
      ctx.observe('palette', { baseline: baseline.toString('hex'), changed: changed.toString('hex'), reset: reset.toString('hex'), statuses: slots.map((s) => s.status) });
      ctx.check('set palette colour and reset it', slots.every((s) => !s.timeout && s.status === '00,OK') && colorChanged(baseline, changed, 2, [1, 2, 3]) && reset.equals(baseline), JSON.stringify(slots), 'UCI-185');
      const timings = {};
      // C64U: SET and GET at 1 and 64 MHz, idle only (UPIC-152, UCI-262). U64: SET at 1 and 48 MHz, idle and under REST load.
      const top = c64u ? 64 : 48;
      const timingIds = c64u ? ['UPIC-152', 'UCI-262'] : ['UPIC-110', 'UPIC-112', 'UPIC-113'];
      const runs = c64u ? [1, top].flatMap((speed) => [['set', 0x52], ['get', 0x51]].map(([kind, op]) => ({ speed, load: false, kind, op }))) : [1, top].flatMap((speed) => [false, true].map((load) => ({ speed, load, kind: 'set', op: 0x52 })));
      for (const { speed, load, kind, op } of runs) {
        const commands = Array.from({ length: c64u ? 24 : 20 }, () => [4, op, ...(kind === 'set' ? baseline : [])]);
        // Five seconds of raster frames outlast the forced 1 MHz window after run_prg.
        const pre = ` lda #5\n sta $cffe\ntframe1: lda $d012\n bne tframe1\n lda $d011\n bmi tframe1\ntframe2: lda $d012\n beq tframe2\n ldx #50\ntframe3: lda $d012\n bne tframe3\n lda $d011\n bmi tframe3\ntframe4: lda $d012\n beq tframe4\n dex\n bne tframe3\n dec $cffe\n bne tframe1\n lda #$${speed === 1 ? '00' : '0f'}\n sta $d031\n lda #0\n sta $dd0e\n lda #$ff\n sta $dd04\n sta $dd05\n lda #$11\n sta $dd0e\n ldy #2\n ldx #0\ntprobe: dex\n bne tprobe\n dey\n bne tprobe\n lda #0\n sta $dd0e\n lda $dd04\n sta $cfe0\n lda $dd05\n sta $cfe1`;
        await ctx.runPrg(uciProgram(commands, { stub: BASIC_STUB, pre, timed: true }));
        let requests = 0;
        const started = Date.now();
        if (load) {
          while (Date.now() - started < 6500) {
            const due = started + requests * 15;
            if (due > Date.now()) await ctx.sleep(due - Date.now());
            const r = await ctx.rest('GET', '/v1/info', { timeoutMs: 5000 });
            if (r.status !== 200) throw new Error(`load request HTTP ${r.status}`);
            requests++;
          }
        }
        const loadMs = Date.now() - started;
        await ctx.waitByte(0xcfff, (v) => v === 0xa5, { firstDelayMs: load ? 0 : 6500, timeoutMs: 30000 });
        const mem = await ctx.readmem(0xc000, commands.length * 128);
        const probe = await ctx.readmem(0xcfe0, 2);
        const ticks = 65535 - probe.readUInt16LE();
        // The 2574-cycle probe is below 100 PHI2 ticks at 48 MHz and above 2000 at 1 MHz.
        ctx.check(`${speed} MHz speed probe`, speed === 1 ? ticks > 2000 : ticks < 100, `${ticks} PHI2 ticks`, timingIds);
        const samples = commands.map((_, i) => parseSlot(mem.subarray(i * 128, (i + 1) * 128)));
        ctx.check(`${speed} MHz ${load ? 'loaded' : 'idle'} exchanges completed`, samples.every((s) => !s.timeout && s.status === '00,OK'), JSON.stringify(samples.map((s) => ({ status: s.status, timeout: s.timeout }))), timingIds);
        const ms = samples.map((s) => s.cycles / 985.248);
        timings[`${speed}-${load ? 'load' : 'idle'}${c64u ? `-${kind}` : ''}`] = { ms, ticks, requests, loadMs, speed, statuses: samples.map((s) => s.status), timeouts: samples.filter((s) => s.timeout).length };
      }
      ctx.observe('timings', timings);
      const values = (key) => timings[key].ms;
      const extrema = (key) => [Math.min(...values(key)), Math.max(...values(key))];
      const stat = (key) => ({ min: Math.min(...values(key)), max: Math.max(...values(key)), mean: values(key).reduce((x, y) => x + y, 0) / values(key).length });
      if (c64u) {
        // The C64U round trips are recorded, not bounded by a window around earlier means: the idle means at 1 MHz were
        // 2.54 and 5.3 ms on 2026-12-10 and 2.7 and 5.5 ms on 2026-12-12 on the same firmware, a shift that is not explained.
        // The checks follow from the mechanism: every exchange completes with status 00,OK within the frame that issued it
        // (19.7 ms, UPIC-115, UPIC-116), and the CPU-bound push and poll loop is slower at 1 MHz than at 64 MHz.
        const problems = c64uPaletteTimingProblems(timings);
        const means = Object.fromEntries(Object.entries({ set64: '64-idle-set', get64: '64-idle-get', set1: '1-idle-set', get1: '1-idle-get' }).map(([k, key]) => [k, timings[key].ms.reduce((x, y) => x + y, 0) / timings[key].ms.length]));
        const ok = problems.length === 0;
        ctx.check('idle palette round trips at 64 and 1 MHz', ok, JSON.stringify({ means, problems }), ['UPIC-152', 'UCI-262']);
        ctx.notApplicable(['UPIC-110', 'UPIC-112', 'UPIC-113'], 'measured on the U64');
      } else {
        const idle1 = stat('1-idle'), idle48 = stat('48-idle');
        // Served: idle SET_PALETTE round trip (50 bytes pushed by a polling routine): mean about 0.5 ms at 48 MHz and 2.7 ms at
        // 1 MHz, none above 5 ms, at least 0.4 ms at 48 MHz. Reasons: 5 ms is the upper end of the range given before (a quarter
        // of a 19.7 ms frame, so one command per frame fits); 0.4 ms is the input of UPIC-081, which needs only a value above one
        // raster line (0.064 ms). The mean windows are +-0.3 ms (1 MHz) and +-0.15 ms (48 MHz) around the means of three runs,
        // which differed by less than 0.03 ms: the time is dominated by the CPU pushing the bytes, not by the firmware.
        const idleOk = idle1.mean >= 2.4 && idle1.mean <= 3.0 && idle1.max < 5 && idle48.mean >= 0.35 && idle48.mean <= 0.65 && idle48.max < 5 && idle48.min >= 0.4
          && Object.values(timings).every((t) => t.timeouts === 0 && t.statuses.every((s) => s === '00,OK'));
        ctx.check('idle palette timing', idleOk, JSON.stringify({ idle1, idle48 }), 'UPIC-110');
        // Served: under REST load every exchange stays below 12 ms at both speeds. The maxima (3.9 to 7.6 ms in the recorded runs)
        // are a tail of the firmware's REST handling and do not depend on the CPU speed, so one bound serves both: 12 ms is the lower
        // edge of the 12-58 ms range of UPIC-113.
        const loaded = ['1-load', '48-load'].map((key) => timings[key]);
        ctx.check('loaded palette timing at 65–70 requests per second', loaded.every((t) => t.requests / (t.loadMs / 1000) >= 65 && t.requests / (t.loadMs / 1000) <= 70) && Math.max(...loaded[0].ms, ...loaded[1].ms) < 12, JSON.stringify(loaded), 'UPIC-112');
        ctx.check('12–58 ms not observed in sampled conditions', Object.values(timings).every((t) => t.ms.every((n) => n < 12 || n > 58)), JSON.stringify(timings), 'UPIC-113');
      ctx.notApplicable(['UPIC-152', 'UCI-262'], 'measured on the C64 Ultimate');
      }
    } finally {
      const slots = await go([[4, 0x52, ...original], [4, 0x51]]);
      const restored = get(slots[1]);
      ctx.check('original palette restored', slots.every((s) => !s.timeout && s.status === '00,OK') && restored.equals(original), restored.toString('hex'));
    }
  },
};
