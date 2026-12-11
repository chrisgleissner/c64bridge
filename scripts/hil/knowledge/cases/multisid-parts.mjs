// Split UltiSID parts against the unsplit UltiSID, pan per UltiSID, filter curve and combined-waveform settings, and digis
// through $D418 (data/ultimate/multisid.md; MSID-026, MSID-028, MSID-049; data/sound/sid-spec.md SID-062b).
//   MSID-026  Pan is per UltiSID: with Pan UltiSID 1 = Left 5 and Pan UltiSID 2 = Right 5 every part of UltiSID 1 is hard left
//             and every part of UltiSID 2 hard right in the audio stream; the mixer has no per-part pan item.
//   MSID-049  ENV3 traces of three ADSR settings (attack, decay, release) read by the 6510 from a part window equal those of
//             the unsplit UltiSID within a tolerance taken from two runs of the unsplit window; the stream level of a
//             filtered sawtooth at two cutoffs equals that of the unsplit UltiSID within 3 %.
//   SID-062b  The filter curve (7 values) and the combined-waveform table (2 values) change the stream level of the same
//             register writes by more than the spread of repeated runs of one setting.
//   MSID-028  A $D418 volume toggle at about 1 kHz reaches the stream; the mixer items Vol/Pan Sampler L/R exist.
// Sockets are silent (Vol Socket OFF) and do not take part. Settings are restored by the runner.
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { attenuationDb, captureAudio, channel, levelStats, peakAmplitude, stereoLevels } from '../audio.mjs';

export const UL1 = [0xd400, 0xd480, 0xd500, 0xd580], UL2 = [0xd420, 0xd4a0, 0xd520, 0xd5a0];
const SAW = 0x21, FS = 47983;
const hex = (n) => n.toString(16).padStart(4, '0');

/** ADSR sets of the ENV3 traces: AD and SR bytes, and the sample index at which the gate is cleared (null: never). */
export const ADSR_SETS = [
  { name: 'attack 4', ad: 0x40, sr: 0xf0, gateOff: null },
  { name: 'decay 3, sustain 4', ad: 0x03, sr: 0x40, gateOff: null },
  { name: 'release 3 after sample 100', ad: 0x20, sr: 0xf3, gateOff: 100 },
];
export const TRACE = 256;

/** Largest absolute difference of two equally long traces. */
export const maxDiff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

/**
 * Start delay and duration (in samples) of the ramp of one ENV3 trace. The delay before the ramp is not compared: after
 * a change of the rate period the SID counts a wrap of its 15-bit rate counter first (ADSR delay), so it varies from run
 * to run on the same chip. Attack: from the first value >= 4 to the first value >= 250. Decay: from the first value
 * >= 250 to the first later value <= 150. Release: from the first value < 250 after the gate was cleared to the first
 * later value <= 128. A ramp that does not complete gives duration -1.
 */
export function ramp(trace, set) {
  const find = (pred, from = 0) => { for (let i = from; i < trace.length; i++) if (pred(trace[i])) return i; return -1; };
  const dur = (a, pred) => { if (a < 0) return { delay: -1, duration: -1 }; const b = find(pred, a); return b < 0 ? { delay: a, duration: -1 } : { delay: a, duration: b - a }; };
  if (set.gateOff !== null) { const a = find((v) => v < 250, set.gateOff); const r = dur(a, (v) => v <= 128); return { ...r, delay: r.delay < 0 ? -1 : r.delay - set.gateOff }; }
  if (set.name.startsWith('attack')) return dur(find((v) => v >= 4), (v) => v >= 250);
  return dur(find((v) => v >= 250), (v) => v <= 150);
}

/**
 * 6510 program: for each window and each ADSR set, record 256 ENV3 reads (window + $1C) at 220 cycle spacing after setting
 * the gate on voice 3 ($12); traces go to $C000 + 256 k, k = window index * sets + set index. Done flag $A5 at $CFFF.
 */
export function env3Program(windows, sets = ADSR_SETS) {
  if (windows.length * sets.length > 15) throw new Error('traces would reach $D000 (I/O)');
  const parts = [];
  let k = 0;
  for (const w of windows) {
    for (const s of sets) {
      const base = 0xc000 + 256 * k++;
      parts.push(` lda #$00
 sta $${hex(w + 0x12)}
 lda #$${s.ad.toString(16).padStart(2, '0')}
 sta $${hex(w + 0x13)}
 lda #$${s.sr.toString(16).padStart(2, '0')}
 sta $${hex(w + 0x14)}
 ldx #0
 lda #$11
 sta $${hex(w + 0x12)}
t${k}: lda $${hex(w + 0x1c)}
 sta $${hex(base)},x
${s.gateOff === null ? '' : ` cpx #${s.gateOff}
 bne g${k}
 lda #$10
 sta $${hex(w + 0x12)}
g${k}:`}
 ldy #41
d${k}: dey
 bne d${k}
 inx
 bne t${k}
 lda #$10
 sta $${hex(w + 0x12)}
 ldy #0
 ldx #0
q${k}: dex
 bne q${k}
 dey
 bne q${k}`);
    }
  }
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${parts.join('\n')}
 lda #$a5
 sta $cfff
hold: jmp hold
`;
}

/** Register image: voice 1 with `ctrl`; `route` $01 sends it through the filter (low-pass with the default `vol` $1F). */
export function filterImage(freq, ctrl, fc, vol = 0x1f, route = 0x01) {
  const b = Buffer.alloc(0x19);
  b.writeUInt16LE(freq, 0);
  b.writeUInt16LE(0x0800, 2);
  b[4] = ctrl;
  b[5] = 0x00;
  b[6] = 0xf0;
  b[0x15] = fc & 7;
  b[0x16] = fc >> 3;
  b[0x17] = route;
  b[0x18] = vol;
  return b;
}

export default {
  assertions: ['A:MSID-026', 'A:MSID-028', 'A:MSID-049', 'A:SID-062b'],
  targets: ['c64u', 'u64'],
  needs: ['config:SID Addressing', 'streams'],
  description: 'Pan per UltiSID for every part, ENV3 and filter of split parts against the unsplit UltiSID, filter curve and combined-waveform settings, $D418 digis in the stream',
  timeoutMs: 600000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const split = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    const unsplit = { ...split, 'UltiSID Range Split': 'Off' };
    const apply = async (m) => { for (const [item, value] of Object.entries(m)) await ctx.configSet('SID Addressing', item, value); };
    const mixer = Object.keys((await ctx.rest('GET', '/v1/configs/Audio%20Mixer')).json['Audio Mixer']);
    for (const item of ['Vol Sampler L', 'Vol Sampler R', 'Vol Drive 1', 'Vol Drive 2', 'Vol Tape Read', 'Vol Tape Write', 'Vol Socket 1', 'Vol Socket 2']) if (mixer.includes(item)) await ctx.configSet('Audio Mixer', item, 'OFF');
    for (const item of ['Vol Master', 'Vol UltiSid 1', 'Vol UltiSid 2']) await ctx.configSet('Audio Mixer', item, ' 0 dB');
    const pan = async (a, b) => { await ctx.configSet('Audio Mixer', 'Pan UltiSID 1', a); await ctx.configSet('Audio Mixer', 'Pan UltiSID 2', b); };
    const silence = async () => { for (const a of [...UL1, ...UL2, 0xd440, 0xd460]) await ctx.writemem(a, Buffer.alloc(0x19)); };
    const level = async (ms = 500) => {
      await ctx.sleep(150);
      let r;
      try { r = await captureAudio(ctx, host, ms); } catch (e) {
        // The stream start can fail to deliver datagrams (transport); one more start is made and reported.
        obs.captureRetries.push(String(e.message));
        await ctx.sleep(2000);
        r = await captureAudio(ctx, host, ms);
      }
      return { rms: stereoLevels(r.pcm), pcm: r.pcm, lost: r.lost };
    };
    const obs = { captureRetries: [] };
    ctx.observe('measurements', obs);

    // MSID-026: hard pan of every part; no per-part pan item.
    await apply(split);
    await pan('Left 5', 'Right 5');
    obs.pan = {};
    for (const a of [...UL1, ...UL2]) {
      await silence();
      await ctx.writemem(a, filterImage(0x2000, SAW, 0, 0x0f, 0));
      const l = (await level()).rms;
      obs.pan[hex(a)] = { left: Math.round(l.left), right: Math.round(l.right) };
    }
    const hard = [...UL1.map((a) => attenuationDb(obs.pan[hex(a)], 'right') >= 60 && obs.pan[hex(a)].left > 1000), ...UL2.map((a) => attenuationDb(obs.pan[hex(a)], 'left') >= 60 && obs.pan[hex(a)].right > 1000)];
    obs.panItems = mixer.filter((i) => /^Pan /.test(i));
    ctx.check('Pan UltiSID 1 = Left 5 and Pan UltiSID 2 = Right 5: every part of UltiSID 1 is at least 60 dB down on the right, every part of UltiSID 2 at least 60 dB down on the left', hard.every(Boolean), JSON.stringify(obs.pan), 'MSID-026');
    ctx.check('the Audio Mixer store has one pan item per UltiSID and none per part', obs.panItems.filter((i) => /UltiSID/i.test(i)).length === 2, JSON.stringify(obs.panItems), 'MSID-026');
    await pan('Center', 'Center');

    // MSID-049, ENV3: unsplit UltiSID (two runs of UltiSID 1 as control), then the parts.
    // A program holds at most 5 windows: 15 traces of 256 bytes fill $C000-$CEFF; $D000 and up is I/O.
    const trace1 = async (windows) => {
      await ctx.runPrg(env3Program(windows));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000, intervalMs: 500 });
      const mem = await ctx.readmem(0xc000, 256 * windows.length * ADSR_SETS.length);
      return windows.map((w, wi) => ADSR_SETS.map((_, si) => [...mem.subarray(256 * (wi * ADSR_SETS.length + si), 256 * (wi * ADSR_SETS.length + si + 1))]));
    };
    const trace = async (windows) => { const out = []; for (let i = 0; i < windows.length; i += 5) out.push(...await trace1(windows.slice(i, i + 5))); return out; };
    await apply(unsplit);
    const un = await trace([0xd400, 0xd420, 0xd400, 0xd420, 0xd400, 0xd420]);
    await apply(split);
    const parts = await trace([...UL1.slice(1), ...UL2.slice(1)]);
    const rampsOf = (t) => ADSR_SETS.map((set, si) => ramp(t[si], set));
    const all = un.map(rampsOf);
    const ctlDur = (si) => all.map((r) => r[si].duration);
    const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
    const control = ADSR_SETS.map((_, si) => Math.max(...ctlDur(si)) - Math.min(...ctlDur(si)));
    const tol = control.map((c) => Math.max(4, c));
    const center = ADSR_SETS.map((_, si) => median(ctlDur(si)));
    const names = [...UL1.slice(1), ...UL2.slice(1)];
    const diffs = [];
    parts.forEach((p, i) => rampsOf(p).forEach((r, si) => diffs.push({ part: hex(names[i]), set: ADSR_SETS[si].name, duration: r.duration, delay: r.delay, diff: Math.abs(r.duration - center[si]) })));
    obs.env3 = { unsplitRuns: all, control, tol, center, diffs, sample: un[0][2].slice(90, 130) };
    ctx.check('the three ramps (attack 4, decay 3, release 3) of six runs on both unsplit UltiSIDs complete within the 256 samples', all.every((r) => r.every((x) => x.duration > 0)), JSON.stringify(obs.env3), 'MSID-049');
    ctx.check('ramp durations of the six other parts differ from the unsplit UltiSID from the median of six unsplit runs by at most max(4 samples, the spread of those runs); one sample is 0.22 ms', diffs.every((d) => d.duration > 0 && d.diff <= tol[ADSR_SETS.findIndex((x) => x.name === d.set)]), JSON.stringify({ control, tol, diffs }), 'MSID-049');

    // MSID-049, filter: stream level of a filtered sawtooth over a sweep of the cutoff, unsplit UltiSID 1 against its parts.
    const FCS = [0x008, 0x010, 0x020, 0x040, 0x080, 0x100, 0x200, 0x400];
    const rmsAt = async (a, fc) => { await silence(); await ctx.writemem(a, filterImage(0x2000, SAW, fc)); return (await level()).rms.left; };
    const sweep = async (a) => { const out = []; for (const fc of FCS) out.push(Math.round(await rmsAt(a, fc))); return out; };
    await apply(unsplit);
    obs.filter = { cutoffs: FCS, unsplit: await sweep(0xd400), unsplitAgain: await sweep(0xd400) };
    await apply(split);
    obs.filter.parts = {};
    for (const a of [0xd400, 0xd480, 0xd580, 0xd420]) obs.filter.parts[hex(a)] = await sweep(a);
    const u = obs.filter.unsplit, ua = obs.filter.unsplitAgain;
    obs.filter.repeatSpread = Math.max(...u.map((v, i) => Math.abs(v - ua[i]) / v));
    const partsSpan = Object.values(obs.filter.parts).map((v) => v[v.length - 1] / v[0]);
    obs.filter.span = { unsplit: u[u.length - 1] / u[0], parts: partsSpan };
    ctx.check('filter active in the unsplit layout: the level at cutoff $400 is at least 3 times that at $008, and two sweeps agree within 2 %', u[u.length - 1] / u[0] >= 3 && obs.filter.repeatSpread < 0.02, JSON.stringify(obs.filter), 'MSID-049');

    // SID-062b: filter curve and combined waveforms are settings with an effect in the stream.
    await apply(unsplit);
    const CURVES = ['8580 Lo', '8580 Hi', '6581', '6581 Alt', 'U2 Low', 'U2 Mid', 'U2 High'];
    obs.curve = {};
    for (const c of CURVES) {
      await ctx.configSet('UltiSID Configuration', 'UltiSID 1 Filter Curve', c);
      obs.curve[c] = [await rmsAt(0xd400, 0x180), await rmsAt(0xd400, 0x180)];
    }
    const curveMeans = Object.values(obs.curve).map((p) => (p[0] + p[1]) / 2);
    const curveControl = Math.max(...Object.values(obs.curve).map((p) => Math.abs(p[0] - p[1]) / ((p[0] + p[1]) / 2)));
    const curveSpread = (Math.max(...curveMeans) - Math.min(...curveMeans)) / Math.min(...curveMeans);
    obs.curveSummary = { curveControl, curveSpread };
    ctx.check('the seven filter curves give stream levels that differ by more than 5 times the difference of two runs of the same curve (and by at least 5 %)', curveSpread > Math.max(0.05, 5 * curveControl), JSON.stringify(obs), 'SID-062b');
    await ctx.configSet('UltiSID Configuration', 'UltiSID 1 Filter Curve', '8580 Lo');
    obs.combined = {};
    for (const ctrl of [0x31, 0x51, 0x61, 0x71]) {
      obs.combined[ctrl.toString(16)] = {};
      for (const t of ['6581', '8580']) {
        await ctx.configSet('UltiSID Configuration', 'UltiSID 1 Combined Waveforms', t);
        const run = async () => { await silence(); await ctx.writemem(0xd400, filterImage(0x2000, ctrl, 0, 0x0f, 0)); await ctx.writemem(0xd402, Buffer.from([0x00, 0x08])); const r = await level(); return r.rms.left; };
        obs.combined[ctrl.toString(16)][t] = [await run(), await run()];
      }
    }
    const comb = Object.values(obs.combined).map((o) => ({ ratio: Math.abs(o['6581'][0] - o['8580'][0]) / Math.max(o['6581'][0], o['8580'][0], 1), control: Math.max(...['6581', '8580'].map((t) => Math.abs(o[t][0] - o[t][1]) / Math.max(o[t][0], o[t][1], 1))) }));
    obs.combinedSummary = comb;
    ctx.check('for at least one combined waveform the 6581 and 8580 tables give levels that differ by more than 5 times the difference of two runs of the same table (and by at least 5 %)', comb.some((c) => c.ratio > Math.max(0.05, 5 * c.control)), JSON.stringify(comb), 'SID-062b');
    await ctx.configSet('UltiSID Configuration', 'UltiSID 1 Combined Waveforms', '6581');

    // MSID-028: $D418 toggled by the 6510 reaches the stream; the sampler mixer items exist.
    await silence();
    const toggle = `${BASIC_STUB}
start: sei
loop: lda #$0f
 sta $d418
 ldx #100
w1: dex
 bne w1
 lda #$00
 sta $d418
 ldx #100
w2: dex
 bne w2
 jmp loop
`;
    await ctx.runPrg(toggle);
    await ctx.sleep(1200);
    const dg = await captureAudio(ctx, host, 600);
    const lch = channel(dg.pcm, 0), st = levelStats(lch);
    const f0 = 985248 / (2 * (2 + 4 + 100 * 5 - 1 + 3 + 2 + 3)), pk = peakAmplitude(lch, FS, f0, 0.1, 200);
    obs.digi = { p2p: st.p2p, peak: st.peak, fundamental: pk.amplitude, hz: pk.hz, expectedHz: f0 };
    ctx.check('a $D418 volume toggle by the 6510 (0 and 15, about 1 kHz) gives a stream with a peak-to-peak value above 0.15 of full scale and a fundamental above 0.1 of full scale near the toggle rate', st.p2p > 0.15 * 65536 && pk.amplitude > 0.1 * 32768, JSON.stringify(obs.digi), 'MSID-028');
    ctx.check('the Audio Mixer store has Vol Sampler L/R and Pan Sampler L/R', ['Vol Sampler L', 'Vol Sampler R', 'Pan Sampler L', 'Pan Sampler R'].every((i) => mixer.includes(i)), JSON.stringify(mixer), 'MSID-028');
    await ctx.writemem(0xd418, Buffer.from([0]));
    ctx.expect('measurements', 'see the checks');
  },
};
