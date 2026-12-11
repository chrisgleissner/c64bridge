// Pass conditions of the multi-SID, sampler and LOAD_CONFIG cases as pure functions, so unit tests can feed them passing and
// failing measurements. Each bound states the mechanism it comes from.

const dB = (loud, quiet) => (quiet === 0 ? Infinity : 20 * Math.log10(loud / quiet));

/**
 * MSID-026: with hard pan the far channel is multiplied by 0, so it carries at most 1 LSB of rounding; the near channel must
 * exceed 1000 (rms), so the far channel is at least 60 dB down. `pan` maps a part to its {left, right} rms; parts of UltiSID 1
 * are hard left, parts of UltiSID 2 hard right.
 */
export function hardPanVerdict(pan, ul1, ul2, minDb = 60) {
  const bad = [];
  for (const [list, near, far] of [[ul1, 'left', 'right'], [ul2, 'right', 'left']]) {
    for (const a of list) {
      const p = pan[a];
      if (!p || !(p[near] > 1000) || dB(p[near], p[far]) < minDb) bad.push(a);
    }
  }
  return { ok: bad.length === 0, bad };
}

/**
 * MSID-049, ENV3: ramp durations (samples of 220 cycles) of the parts against the median of the unsplit runs. Each of the two
 * ramp edges is read with a resolution of one sample, so 2 samples; the unsplit runs differ from each other by their spread,
 * and a part differs from the median by at most that spread twice (two runs from the same distribution): tolerance 2 x spread + 2.
 * `unsplit`: per run, per set, {duration}; `parts`: per part, per set, {duration}.
 */
export function rampsVerdict(unsplit, parts) {
  const sets = unsplit[0].length;
  const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
  const spread = [], center = [], tol = [];
  for (let s = 0; s < sets; s++) {
    const d = unsplit.map((r) => r[s].duration);
    spread.push(Math.max(...d) - Math.min(...d));
    center.push(median(d));
    tol.push(2 * spread[s] + 2);
  }
  const complete = unsplit.every((r) => r.every((x) => x.duration > 0));
  const diffs = [];
  parts.forEach((p, i) => p.forEach((r, s) => diffs.push({ part: i, set: s, duration: r.duration, diff: Math.abs(r.duration - center[s]) })));
  const ok = complete && diffs.every((d) => d.duration > 0 && d.diff <= tol[d.set]);
  return { ok, complete, spread, center, tol, diffs };
}

/**
 * MSID-049, filter: sweep of the stream level over the cutoff. Two repeated sweeps of one unsplit UltiSID differ by `repeat`
 * (relative); the level of a static waveform has no other source of variation, so a part must equal the unsplit sweep within
 * max(2 %, 3 x repeat). The filter must act in the unsplit layout (the level at the highest cutoff is at least 3 times the lowest).
 * `ref`: {first, again} sweeps per UltiSID; `parts`: part -> {sweep, ref: 'u1' | 'u2'}.
 */
export function filterVerdict(ref, parts, minSpan = 3) {
  const rel = (a, b) => a.map((v, i) => Math.abs(v - b[i]) / Math.max(b[i], 1));
  const repeat = Math.max(...['u1', 'u2'].flatMap((k) => rel(ref[k].again, ref[k].first)));
  const tol = Math.max(0.02, 3 * repeat);
  const span = ['u1', 'u2'].map((k) => ref[k].first[ref[k].first.length - 1] / Math.max(ref[k].first[0], 1));
  const worst = {};
  for (const [a, p] of Object.entries(parts)) worst[a] = Math.max(...rel(p.sweep, ref[p.ref].first));
  const ok = span.every((s) => s >= minSpan) && repeat < 0.02 && Object.values(worst).every((w) => w <= tol);
  return { ok, repeat, tol, span, worst };
}

/**
 * MSID-028: a 0/15 volume toggle by the 6510. The silent stream (all registers 0) gives the noise floor `silentP2p`; the toggle
 * must exceed 20 times it (at least 100 LSB). A square wave of peak-to-peak P has a fundamental of amplitude 2P/pi; the output
 * stage and CPU stalls lower it, so a quarter of that is required. The fundamental is searched near the loop rate `f0`; badline
 * and sprite stalls slow the loop by less than 10 %.
 */
export function digiVerdict({ p2p, fundamental, hz }, { silentP2p, f0 }) {
  const floor = Math.max(100, 20 * silentP2p);
  const okLevel = p2p > floor;
  const okFund = fundamental > 0.25 * (2 / Math.PI) * p2p;
  const okHz = Math.abs(hz - f0) <= 0.1 * f0;
  return { ok: okLevel && okFund && okHz, floor, okLevel, okFund, okHz };
}

/** MSID-051: Ext DualSID Range Split on the 10-SID map: A7, A8 and A9 keep the windows independent, A6 does not. */
export function extSplitVerdict(ext) {
  return ['A7', 'A8', 'A9'].every((b) => ext[b]?.identity === true) && ext.A6?.identity === false;
}

/**
 * SMP-015: end-of-sample interrupt. With the clear in the handler the counter stays at 1. Without it the line stays asserted
 * and the handler re-enters after every RTI: one entry costs at most 300 cycles (KERNAL entry and exit about 70, DMA and badline
 * stalls included), so a 0.3 s interval gives at least 0.3 * 985248 / 300 entries. Counters are 16 bit.
 */
export function irqVerdict(cleared, notCleared, intervalSeconds) {
  const wrap = (a, b) => (b - a) & 0xffff;
  const min = Math.floor(intervalSeconds * 985248 / 300);
  const okCleared = cleared[0] === 1 && cleared[1] === 1;
  const delta = wrap(notCleared[0], notCleared[1]);
  return { ok: okCleared && notCleared[0] >= 1 && delta >= min, okCleared, delta, min };
}

/**
 * LOAD_CONFIG effect: reads of $DF21 that are not $10. Mapping off: open bus gives $10 about 1 read in 1,400 (SMP-010), so of 255
 * reads at most 5 are $10 (probability of 6 or more about 1e-17): at least 250 misses. Mapping on: none.
 */
export const MISS_OFF = 250;
export const mappingOff = (misses) => misses >= MISS_OFF;
export const mappingOn = (misses) => misses === 0;
