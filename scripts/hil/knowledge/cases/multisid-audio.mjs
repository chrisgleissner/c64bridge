// SID levels, pan, mixer and click behaviour measured in the UDP audio stream of a C64 Ultimate with two SID chips in the
// sockets (data/ultimate/multisid.md, Mixer, pan and the audio stream; Differences in sound). The host writes SID
// registers by REST, captures the stream (../audio.mjs) and compares levels. All settings are runtime-only and restored by
// the runner; the SID registers are silenced at the end and the runner resets the C64.
import { HOSTS } from '../device.mjs';
import { attenuationDb, captureAudio, channel, levelStats, peakAmplitude, stereoLevels } from '../audio.mjs';

export const UL1 = [0xd400, 0xd480, 0xd500, 0xd580], UL2 = [0xd420, 0xd4a0, 0xd520, 0xd5a0], S1 = 0xd440, S2 = 0xd460;
export const ALL = [...UL1, ...UL2, S1, S2];
export const SAW = 0x21, TRI = 0x11, PULSE = 0x41;
const FS = 47983; // stream sample rate for frequency analysis; peakAmplitude searches +-6 %
const F1 = 0x2000, F2 = 0x3000; // SID frequency registers: 481 Hz and 722 Hz at 985248 Hz
const hz = (f) => f * 985248 / 16777216;

/** 25-byte register image $00-$18 of one SID: `voices` = [{ freq, ctrl }] (up to 3), attack 0, sustain 15, `vol` in $D418. */
export function regImage(voices, vol) {
  const b = Buffer.alloc(0x19);
  voices.slice(0, 3).forEach((v, i) => { b.writeUInt16LE(v.freq, 7 * i); b.writeUInt16LE(0x0800, 7 * i + 2); b[7 * i + 4] = v.ctrl; b[7 * i + 5] = 0x00; b[7 * i + 6] = 0xf0; });
  b[0x18] = vol;
  return b;
}

/** Largest absolute sample of a channel: the height of the click of a silent chip. */
export function clickPeak(x) {
  let m = 0;
  for (const v of x) if (Math.abs(v) > m) m = Math.abs(v);
  return m;
}

/** `sets` lists of `count` SID frequency registers from a fixed linear congruential generator (the same sets in every run). */
export function frequencySets(sets, count, lo = 0x1800, span = 0x2800) {
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Array.from({ length: sets }, () => Array.from({ length: count }, () => lo + Math.floor(next() * span)));
}

/** Smallest and largest of a list of numbers. */
export function range(values) {
  return { min: Math.min(...values), max: Math.max(...values) };
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;

export default {
  assertions: ['A:MSID-029', 'A:MSID-032', 'A:MSID-033', 'A:MSID-034', 'A:MSID-046', 'A:MSID-047', 'A:MSID-048'],
  targets: ['c64u'],
  needs: ['config:SID Addressing', 'streams'],
  description: 'Per-part level, hard pan, stream format and mixer output, voice-count level, volume clicks and unison, measured in the audio stream',
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const map = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    for (const [item, value] of Object.entries(map)) await ctx.configSet('SID Addressing', item, value);
    for (const n of [1, 2]) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const detected = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetected', detected);
    const fitted = detected.every((d) => d && d !== 'None');
    if (!fitted) ctx.notApplicable(['MSID-033', 'MSID-046', 'MSID-047', 'MSID-048'], `needs a SID in both sockets; detected ${detected.join(', ')}`);
    // Only the SIDs under test reach the stream; every source is set explicitly.
    for (const item of ['Vol Sampler L', 'Vol Sampler R', 'Vol Drive 1', 'Vol Drive 2', 'Vol Tape Read', 'Vol Tape Write', 'Vol Socket 1', 'Vol Socket 2']) await ctx.configSet('Audio Mixer', item, 'OFF');
    for (const item of ['Vol Master', 'Vol UltiSid 1', 'Vol UltiSid 2']) await ctx.configSet('Audio Mixer', item, ' 0 dB');
    for (const item of ['Pan UltiSID 1', 'Pan UltiSID 2', 'Pan Socket 1', 'Pan Socket 2']) await ctx.configSet('Audio Mixer', item, 'Center');
    const obs = {};
    ctx.observe('measurements', obs);
    const pan = async (a, b) => { await ctx.configSet('Audio Mixer', 'Pan UltiSID 1', a); await ctx.configSet('Audio Mixer', 'Pan UltiSID 2', b); };
    const silence = async () => { for (const a of ALL) await ctx.writemem(a, Buffer.alloc(0x19)); };
    const cap = async (ms, f0) => {
      await ctx.sleep(150);
      const r = await captureAudio(ctx, host, ms);
      const out = { lost: r.lost, packets: r.packets, datagramBytes: r.datagramBytes, frameRate: r.frameRate, rms: stereoLevels(r.pcm) };
      for (const [name, ch] of [['L', 0], ['R', 1]]) {
        const x = channel(r.pcm, ch), st = levelStats(x);
        out[name] = { mean: Math.round(st.mean), peak: st.peak, p2p: st.p2p };
        if (f0) out[name].amp = peakAmplitude(x, FS, f0).amplitude;
      }
      return out;
    };
    const play = async (a, voices, vol) => ctx.writemem(a, regImage(voices, vol));
    const SOUND = 1000; // RMS of one sawtooth voice at volume 15 is about 2700 (centre) to 3800 (hard pan); 1000 proves a tone is present.

    // Stream format and rate (MSID-033).
    await silence();
    const idle = await cap(30000);
    obs.stream = { packets: idle.packets, datagramBytes: idle.datagramBytes, frameRate: idle.frameRate, lost: idle.lost };
    ctx.check('stream: 192 stereo S16 frames per datagram plus the 2-byte sequence number', idle.datagramBytes === 2 + 192 * 4, JSON.stringify(obs.stream), 'MSID-033');
    // The rate is the sequence-number span (lost datagrams count) divided by the arrival time of the first to the last datagram over 30 s; an arrival jitter of 5 ms at each end is 0.03 %, so 0.1 % tolerance leaves 3 times that.
    ctx.check('stream: frame rate 47982.89 Hz (PAL) within 0.1 %', close(idle.frameRate, 47982.89, 47.98), `${idle.frameRate.toFixed(2)} Hz`, 'MSID-033');

    // Level per part (MSID-029): UltiSID 1 centred, sockets off.
    obs.parts = {};
    const level = async (vol) => { await silence(); await play(UL1[0], [{ freq: F1, ctrl: SAW }], vol); return (await cap(1000, hz(F1))).L.amp; };
    const a15 = await level(15), a8 = await level(8), a4 = await level(4);
    obs.parts.alone = { a15, a8, a4 };
    const near = (v, ref, stated, tol) => close(v / ref, stated, tol);
    // Stated 0.53 and 0.27 (8/15 = 0.533, 4/15 = 0.267); two decimals give 0.005, the amplitude estimate repeats within 0.3 %.
    ctx.check('part volume 8 gives 0.53 and volume 4 gives 0.27 of volume 15', near(a8, a15, 0.53, 0.01) && near(a4, a15, 0.27, 0.01), JSON.stringify(obs.parts.alone), 'MSID-029');
    await silence();
    await play(UL1[2], [{ freq: F2, ctrl: SAW }], 15);
    const bAlone = (await cap(1000, hz(F2))).L.amp;
    await play(UL1[0], [{ freq: F1, ctrl: SAW }], 15);
    const bWith15 = (await cap(1000, hz(F2))).L.amp;
    await play(UL1[0], [{ freq: F1, ctrl: SAW }], 4);
    const bWith4 = (await cap(1000, hz(F2))).L.amp;
    obs.parts.other = { bAlone, bWith15, bWith4 };
    ctx.check('another part of the same UltiSID is unchanged by the first part\'s volume (within 1 %)', close(bWith15 / bAlone, 1, 0.01) && close(bWith4 / bAlone, 1, 0.01), JSON.stringify(obs.parts.other), 'MSID-029');
    // Amplitude panning: a left part (UltiSID 1, Left 5) against a right part (UltiSID 2, Right 5): the channel ratio follows the volume ratio.
    await pan('Left 5', 'Right 5');
    obs.parts.pan = {};
    for (const v of [15, 8, 4]) {
      await silence();
      await play(UL1[0], [{ freq: F1, ctrl: SAW }], v);
      await play(UL2[0], [{ freq: F1, ctrl: SAW }], 15);
      const c = await cap(1000, hz(F1));
      obs.parts.pan[v] = { left: c.L.amp, right: c.R.amp };
    }
    const ratio = (v) => obs.parts.pan[v].left / obs.parts.pan[v].right;
    ctx.check('left part at volume 8 / 4 against the right part at 15: channel ratio 0.53 / 0.27 of the equal-volume ratio', near(ratio(8), ratio(15), 0.53, 0.01) && near(ratio(4), ratio(15), 0.27, 0.01) && close(ratio(15), 1, 0.02), JSON.stringify(obs.parts.pan), 'MSID-029');

    // Hard pan of every part (MSID-032); still Left 5 / Right 5.
    obs.separation = {};
    for (const a of [...UL1, ...UL2]) {
      await silence();
      await play(a, [{ freq: F1, ctrl: SAW }], 15);
      const c = await cap(500, hz(F1));
      obs.separation[a.toString(16)] = { left: c.rms.left, right: c.rms.right };
    }
    const sep = (parts, far, near_) => parts.map((a) => obs.separation[a.toString(16)]).map((s) => ({ down: attenuationDb(s, far), near: s[near_] }));
    const ul1 = sep(UL1, 'right', 'left'), ul2 = sep(UL2, 'left', 'right');
    // Stated: more than 95 dB (the far channel carried exactly 0 in every part of the first measurement).
    ctx.check('UltiSID 1 parts: right channel more than 95 dB below the left; UltiSID 2 parts: left channel more than 95 dB below the right', [...ul1, ...ul2].every((s) => s.down >= 95 && s.near > SOUND), JSON.stringify(obs.separation), 'MSID-032');

    // Mixer output (MSID-033): UltiSID gain and socket volume change what the stream carries.
    await pan('Center', 'Center');
    await silence();
    await play(UL1[0], [{ freq: F1, ctrl: SAW }], 15);
    const full = await cap(1000, hz(F1));
    await ctx.configSet('Audio Mixer', 'Vol UltiSid 1', '-6 dB');
    const half = await cap(1000, hz(F1));
    await ctx.configSet('Audio Mixer', 'Vol UltiSid 1', ' 0 dB');
    obs.mixer = { fullAmp: full.L.amp, minus6Amp: half.L.amp };
    // -6 dB is 0.501; the amplitude estimate repeats within 0.3 %.
    ctx.check('Vol UltiSid 1 -6 dB halves the tone in the stream (0.50 within 0.02)', close(half.L.amp / full.L.amp, 0.501, 0.02), JSON.stringify(obs.mixer), 'MSID-033');
    if (fitted) {
      obs.sources = {};
      await silence();
      await play(UL2[0], [{ freq: F1, ctrl: SAW }], 15);
      obs.sources.ultisid2 = (await cap(500, hz(F1))).rms.left;
      for (const [n, a] of [[1, S1], [2, S2]]) {
        await silence();
        await play(a, [{ freq: F1, ctrl: SAW }], 15);
        const off = await cap(500, hz(F1));
        await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, ' 0 dB');
        const on = await cap(500, hz(F1));
        await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, 'OFF');
        obs.sources[`socket${n}`] = { off: off.rms.left, on: on.rms.left };
      }
      ctx.check('the stream carries UltiSID 2 and both sockets, and a socket whose mixer volume is OFF is silent in it', obs.sources.ultisid2 > SOUND && [1, 2].every((n) => obs.sources[`socket${n}`].on > SOUND && obs.sources[`socket${n}`].off === 0), JSON.stringify(obs.sources), 'MSID-033');
    }

    // Level against voice count (MSID-034): both UltiSIDs on the left side, sawtooth, volume 15.
    await pan('Left 5', 'Left 5');
    await silence();
    await play(UL1[0], [{ freq: F1, ctrl: SAW }], 15);
    const one = await cap(1000);
    const onePeak = one.L.peak / 32768, oneRms = one.rms.left;
    const parts = [...UL1, ...UL2];
    const sets = frequencySets(5, 24);
    obs.voices = { onePeak, oneRms, sets: [] };
    for (const freqs of sets) {
      const row = {};
      for (const n of [10, 12, 24]) {
        await silence();
        for (let i = 0; i < parts.length; i++) {
          const voices = [0, 1, 2].map((j) => 3 * i + j).filter((v) => v < n).map((v) => ({ freq: freqs[v], ctrl: SAW }));
          if (voices.length) await play(parts[i], voices, 15);
        }
        const c = await cap(500);
        row[n] = { peak: c.L.peak / 32768, rms: c.rms.left };
      }
      obs.voices.sets.push(row);
    }
    const peaks = (n) => obs.voices.sets.map((r) => r[n].peak);
    // Stated 0.23 (measured 0.234; two decimals), so 0.01. 10 voices peaked at 0.970-0.994 and 12 voices at 0.970-1.000 in
    // 5 sets of three runs (0.95 leaves 2 % below the lowest); 24 voices reached full scale in every set.
    ctx.check('one voice peaks at 0.23 of full scale', close(onePeak, 0.23, 0.01), JSON.stringify(obs.voices), 'MSID-034');
    // The peak of 12 voices is no higher than that of 10 voices (the output saturates near full scale): in 15 sets of three runs
    // the two differed by at most 0.03, so 0.05 leaves the rest of the margin; 12 voices at 1.5 times the level of 10 would be rejected.
    ctx.check('10 and 12 voices peak at 0.95 to 1.00 of full scale in 5 frequency sets, and each pair differs by less than 0.05 (saturation)', range([...peaks(10), ...peaks(12)]).min >= 0.95 && range([...peaks(10), ...peaks(12)]).max <= 1 && peaks(10).every((p, i) => Math.abs(p - peaks(12)[i]) < 0.05), JSON.stringify([peaks(10), peaks(12)]), 'MSID-034');
    ctx.check('24 voices clip (peak at full scale) in every set', range(peaks(24)).min >= 32767 / 32768, JSON.stringify(peaks(24)), 'MSID-034');
    // Voices with unrelated phases add in power: rms of n voices = sqrt(n) times one voice, with the random cross terms of the phases:
    // 15 sets of 10 voices gave 0.94 to 1.04 of sqrt(10) (standard deviation 0.03), so 15 % is five standard deviations (below 1e-5 for 5 sets).
    const rmsRatio = obs.voices.sets.map((r) => r[10].rms / oneRms);
    ctx.check('rms of 10 voices is sqrt(10) times that of one voice (within 15 %); other voice counts are not measured', rmsRatio.every((r) => close(r / Math.sqrt(10), 1, 0.15)), JSON.stringify(rmsRatio), 'MSID-034');

    if (!fitted) { await silence(); return; }

    // Volume clicks (MSID-047, MSID-046): $D418 steps on a silent chip, the click is the largest sample around the step.
    await pan('Center', 'Center');
    obs.click = {};
    for (const [name, a, n] of [['ultisid1', UL1[0]], ['socket1', S1, 1], ['socket2', S2, 2]]) {
      if (n) await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, ' 0 dB');
      obs.click[name] = {};
      for (const [from, to] of [[0, 1], [7, 8], [0, 15]]) {
        await silence();
        await play(a, [], from);
        await ctx.sleep(300);
        const r = await captureAudio(ctx, host, 800, { afterMs: 300, during: () => ctx.writemem(a + 0x18, Buffer.from([to])) });
        obs.click[name][`${from}-${to}`] = clickPeak(channel(r.pcm, 0));
      }
      if (n) await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, 'OFF');
    }
    const c = obs.click;
    const step = (name) => c[name]['0-1'];
    // Steps: UltiSID 631-674 in five runs (stated 670, 10 %). ARMSID: Socket 1 967-1306 and Socket 2 45-109 in six runs, which
    // differ between runs by a factor up to 2.3, so the served text states the bounds of this check: 700 to 1700 and 20 to 160.
    ctx.check('one $D418 step clicks 670 (UltiSID, within 10 %), 700 to 1700 (Socket 1 ARMSID) and 20 to 160 (Socket 2 ARMSID) of 32767', close(step('ultisid1') / 670, 1, 0.1) && step('socket1') >= 700 && step('socket1') <= 1700 && step('socket2') >= 20 && step('socket2') <= 160, JSON.stringify(c), 'MSID-047');
    ctx.check('the click of a step is the same at volume 7 to 8 as at 0 to 1, and 0 to 15 is 15 times it (within 10 %)', ['ultisid1', 'socket1', 'socket2'].every((name) => close(c[name]['7-8'] / step(name), 1, 0.1) && close(c[name]['0-15'] / step(name), 15, 1.5)), JSON.stringify(c), 'MSID-047');
    ctx.check('0 to 15 clicks 0.30 of full scale on the UltiSID (within 0.03) and 0.4 to 0.7 on the Socket 1 ARMSID', close(c.ultisid1['0-15'] / 32767, 0.30, 0.03) && c.socket1['0-15'] / 32767 >= 0.4 && c.socket1['0-15'] / 32767 <= 0.7, JSON.stringify(c), 'MSID-047');

    // Two chips of the same kind differ (MSID-046): triangle level and click.
    obs.triangle = {};
    for (const [n, a] of [[1, S1], [2, S2]]) {
      await silence();
      await play(a, [{ freq: F1, ctrl: TRI }], 15);
      await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, ' 0 dB');
      obs.triangle[n] = (await cap(1000)).L.p2p;
      await ctx.configSet('Audio Mixer', `Vol Socket ${n}`, 'OFF');
    }
    const triRatio = Math.max(obs.triangle[1], obs.triangle[2]) / Math.min(obs.triangle[1], obs.triangle[2]);
    const clickRatio = step('socket1') / step('socket2');
    obs.chipDifference = { triRatio, clickRatio };
    ctx.check('both sockets hold an ARMSID', detected.every((d) => d === 'ARMSID'), JSON.stringify(detected), 'MSID-046');
    ctx.check('the two ARMSID clicks differ by at least 5 times (9 in three runs) and their triangle levels by less than 5 %', clickRatio >= 5 && triRatio < 1.05, JSON.stringify(obs.chipDifference), 'MSID-046');

    // Unison (MSID-048): the start phase of two same-frequency oscillators is set by the moments of the two gate-on writes.
    const STARTS = 8;
    obs.unison = {};
    const all = [];
    await ctx.configSet('Audio Mixer', 'Vol Socket 1', ' 0 dB');
    for (const [wname, ctrl] of [['triangle', TRI], ['sawtooth', SAW], ['pulse', PULSE]]) {
      for (const [lname, A, B] of [['UltiSID 1 + UltiSID 2', UL1[0], UL2[0]], ['two parts of UltiSID 1', UL1[0], UL1[2]], ['UltiSID 1 + Socket 1 ARMSID', UL1[0], S1]]) {
        const rms = async () => (await cap(500)).rms.left;
        await silence(); await play(A, [{ freq: F1, ctrl }], 15); const ra = await rms();
        await silence(); await play(B, [{ freq: F1, ctrl }], 15); const rb = await rms();
        const ratios = [];
        for (let k = 0; k < STARTS; k++) {
          await silence();
          await play(A, [{ freq: F1, ctrl }], 15);
          await play(B, [{ freq: F1, ctrl }], 15);
          ratios.push((await rms()) / (ra + rb));
        }
        obs.unison[`${wname}: ${lname}`] = { ra, rb, ratios: ratios.map((r) => +r.toFixed(3)) };
        all.push(...ratios);
      }
    }
    const { min, max } = range(all);
    obs.unisonRange = { min, max, starts: all.length };
    // Starts range over 0.1 to 1.0 (first run: 0.12 to 0.999 in 72); 7 of 24 triangle starts were below 0.5, so no start below 0.5 in
    // 72 has a probability below 1e-7. The ratio cannot exceed 1 (both noise-free); 0.03 for the noisy ARMSID.
    ctx.check('same-frequency parts add to at most the sum of their levels, and to less than half of it in some starts', max <= 1.03 && min < 0.5, JSON.stringify(obs.unisonRange), 'MSID-048');
    // Detuned by 15 Hz the parts are uncorrelated and add in power: 1/sqrt(2) = 0.707 of the sum for equal levels.
    await ctx.configSet('Audio Mixer', 'Vol Socket 1', 'OFF');
    await silence(); await play(UL1[0], [{ freq: F1, ctrl: SAW }], 15);
    const ra = (await cap(1000)).rms.left;
    await play(UL2[0], [{ freq: F1 + 0x100, ctrl: SAW }], 15);
    const detuned = (await cap(1000)).rms.left / (2 * ra);
    obs.detuned = detuned;
    ctx.check('two UltiSID parts detuned by 15 Hz add to 0.71 of the sum of their levels (within 0.04)', close(detuned, 0.71, 0.04), String(detuned), 'MSID-048');
    await silence();
  },
};
