// SIDSOURCE audio checks on an Ultimate 64 (doc/sidsource-hil.md): the three fixture scores (chiptune, funk and ambient; composer 2, seed 65, C3, PAL, 8 bars; scripts/hil/knowledge/fixtures/sidsource/) play on UltiSID 1,
// the UDP audio stream is recorded, and each capture is compared with a sidplayfp rendering of the same score (model 8580, fixed
// power-on delay). Measured per preset: the sidsource similarity gate (SWV-291), the schedule-based note presence (SWV-292) and
// the quality gate of both signals (SWV-293, SWV-294). Before the captures, the level of one sawtooth voice is recorded after
// resets with both UltiSIDs mapped at $D400 (10 resets), with their oscillators started together by the TEST bit (6) and with
// UltiSID 2 muted (6): the level of the two UltiSIDs together varied by up to 6 dB, which moved the captures of earlier runs.
// The figures that doc/sidsource-hil.md serves are read by this case and compared with this run.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../session.mjs';
import { HOSTS } from '../device.mjs';
import { loadModules, recordAudioStream } from '../../../lib/ultimateAudioStream.mjs';

const DOC = path.join(REPO, 'doc/sidsource-hil.md');
const STYLES = ['chiptune', 'funk', 'ambient'];
// The scores the case plays: SIDSource 1.7 files made once with composer 2 (seed 65, root C3, PAL) and cut to 8 bars; how each
// was produced is in its header comment. The case does not generate music.
const FIXTURES = {
  chiptune: path.join(REPO, 'scripts/hil/knowledge/fixtures/sidsource/chiptune-seed65.sidsource.yaml'),
  funk: path.join(REPO, 'scripts/hil/knowledge/fixtures/sidsource/funk-seed65.sidsource.yaml'),
  ambient: path.join(REPO, 'scripts/hil/knowledge/fixtures/sidsource/ambient-seed65.sidsource.yaml'),
};
const PAL_RATE = 47982.89; // PAL stream sample rate (scripts/sidsource-hil.mjs)
const CAPTURES = 3;
// sidplayfp power-on delays (cycles) of the renderings. Renderings at these delays are reproducible; the default is a random
// delay, which made renderings of one score differ. Capture i is compared with the rendering at DELAYS[i].
const DELAYS = [0, 2000, 4000, 8000];
const MAX_START_MS = 2000; // a capture whose song started later than this (normally 0.33 s) is recorded again, see the capture loop
const MAX_ATTEMPTS = 3; // recordings of one capture
const LATENCY_MS = 4000; // search window for the alignment; most captures aligned at 0.23 to 0.28 s

/** Cells of the Markdown table whose header row starts with `first` (cells trimmed); [] when there is none. */
export function tableRows(text, first) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith('|') && l.split('|')[1].trim() === first);
  if (at < 0) return [];
  const rows = [];
  for (let i = at + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    rows.push(lines[i].replace(/<!--.*?-->/g, '').split('|').slice(1, -1).map((c) => c.trim()));
  }
  return rows;
}

/** First number in a table cell ("+8.7", "14 %", "n/a" gives null). */
export const num = (cell) => { const m = /-?\d+(?:\.\d+)?/.exec(cell ?? ''); return m ? Number(m[0]) : null; };

/**
 * The range a table cell gives: "8.3 to 8.5" gives [8.3, 8.5], "-23.8" gives [-23.8, -23.8]; null for other cells. `unit` is
 * the last digit of the shown numbers (0.1 for "8.3", 1 for "477").
 */
export function rangeOf(cell) {
  const m = /^([+-]?\d+(?:\.(\d+))?)(?:\s+to\s+([+-]?\d+(?:\.(\d+))?))?$/.exec((cell ?? '').trim());
  if (!m) return null;
  const low = Number(m[1]), high = m[3] !== undefined ? Number(m[3]) : low;
  const digits = Math.max(m[2]?.length ?? 0, m[4]?.length ?? 0);
  return { low, high, unit: 10 ** -digits };
}

/**
 * True when `value` lies within one range beyond a served range on each side, and not less than one unit of its last digit:
 * the served range is the lowest and highest figure of the calibration runs, and a later run may be as far outside it as the
 * calibration runs were wide (a deterministic figure has a width of 0, and then differs by at most the rounding).
 */
export const withinServed = (value, range) => range !== null && value >= range.low - (range.high - range.low) - range.unit - 1e-9 && value <= range.high + (range.high - range.low) + range.unit + 1e-9;

/** RMS in dBFS of the samples of `pcm` (interleaved 16 bit) from the fraction `from` of its length on. */
export function rmsDb(pcm, from = 0.4) {
  const start = Math.floor(pcm.length * from);
  let sum = 0;
  for (let i = start; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return 20 * Math.log10(Math.sqrt(sum / (pcm.length - start)) / 32768);
}

/** The worst status (PASS < WARN < FAIL; SKIP ignored) of a quality report, leaving out the checks named in `ignore`. */
export function verdictOf(statuses, ignore = []) {
  let worst = 0;
  for (const [k, v] of Object.entries(statuses)) if (!ignore.includes(k) && ORDER.includes(v)) worst = Math.max(worst, ORDER.indexOf(v));
  return ORDER[worst];
}

/** Largest minus smallest value. */
export const spreadOf = (values) => Math.max(...values) - Math.min(...values);

const f = (x, d = 2) => Number(x.toFixed(d));
const toInt16 = (l, r) => { const o = new Int16Array(l.length * 2); for (let i = 0; i < l.length; i++) { o[2 * i] = Math.round(l[i] * 32767); o[2 * i + 1] = Math.round(r[i] * 32767); } return o; };
const toStereo = (pcm, sampleRate) => {
  const n = pcm.length >> 1, left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) { left[i] = pcm[2 * i] / 32768; right[i] = pcm[2 * i + 1] / 32768; }
  return { left, right, sampleRate };
};

/** The metrics that doc/sidsource-hil.md lists for one signal. */
export function qualityRow(report) {
  const c = report.checks;
  return {
    verdict: report.verdict,
    bass: c.tonalBalance.metrics.bassMinusMidDb, centroid: c.tonalBalance.metrics.medianCentroidHz,
    full: c.fullness.metrics.fractionOfFramesWithThreeBandsWithin15Db,
    rms: c.dynamics.metrics.rmsDbfs, crest: c.dynamics.metrics.crestDb, lra: c.dynamics.metrics.loudnessRangeDb,
    repeat: c.repetition.metrics.repeatedFraction, pitchP95: c.pitchStability.metrics.p95WorstCents ?? null,
    glitches: c.glitches.metrics.count, sectionRange: c.dynamics.metrics.sectionRangeDb, clipping: c.clipping.status, dropouts: c.dropouts.metrics?.count,
    bars: c.fullness.metrics.fractionOfBarsWithBass, statuses: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.status])),
  };
}


/** Median of numbers (the upper median for an even count). */
export const median = (values) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];
const ORDER = ['PASS', 'WARN', 'FAIL'];
/** Median of verdicts, in the order PASS < WARN < FAIL. */
export const medianVerdict = (values) => ORDER[median(values.map((v) => ORDER.indexOf(v)))];

const COLUMNS = { bass: 3, centroid: 4, rms: 5, crest: 6, lra: 7 };

/** The first match of `re` in the lines of the document that carry the marker of `id` (null when there is none). */
const rowMatch = (doc, id, re) => doc.split('\n').filter((l) => l.includes(`<!-- A:${id} -->`)).map((l) => re.exec(l)).find(Boolean) ?? null;

/**
 * Checks what the document serves against this run. `songs[style]` holds `renders` (one per power-on delay, the first at delay 0),
 * `captures` and `repeatDifference`; `level` holds the sawtooth levels in dBFS (`both`, `muted`, `synced`).
 */
export function checkAgainstDocument(ctx, doc, songs, level) {
  const table = tableRows(doc, 'song');
  const all = [];
  for (const style of STYLES) for (const c of songs[style].captures) all.push({ style, ...c });

  // SWV-291: the capture meets the chroma, onset and balance criteria of the similarity gate of the sidsource package against its
  // rendering (its thresholds, not ours), and its chroma median exceeds both chroma controls by the margin of the gate. The margin
  // of the onset correlation over the half-bar control is the fourth criterion of the gate. It depends on the rhythm of the score:
  // a score that repeats its rhythm every bar correlates with itself half a bar later, so the margin was not met for every
  // capture of these scores. The case therefore records the outcome of that criterion and compares the count per style with the
  // document, and the five similarity figures lie within one range beyond the ranges of the document (the calibration runs).
  const pairs = all.map((c) => ({ style: c.style, pass: c.similarity.pass, gate: c.similarity.verdict, controlMargin: c.similarity.controlMargin, chroma: c.similarity.real.chromaMedian, onset: c.similarity.real.onset,
    semitone: c.similarity.controls.transposedSemitone.chromaMedian, halfChroma: c.similarity.controls.shiftedHalfBar.chromaMedian, halfOnset: c.similarity.controls.shiftedHalfBar.onset }));
  const onsetMargin = (p) => p.onset >= p.halfOnset + p.controlMargin;
  ctx.observe('similarity pairs', pairs.map((p) => ({ ...p, chroma: f(p.chroma, 3), onset: f(p.onset, 3), semitone: f(p.semitone, 3), halfChroma: f(p.halfChroma, 3), halfOnset: f(p.halfOnset, 3), onsetMargin: onsetMargin(p) })));
  const gateFailures = pairs.filter((p) => !(p.gate.chroma && p.gate.onset && p.gate.balance && p.chroma >= Math.max(p.semitone, p.halfChroma) + p.controlMargin));
  ctx.check('every capture meets the chroma, onset and balance criteria of the similarity gate of the sidsource package and its chroma median exceeds both chroma controls by the gate margin', pairs.length === STYLES.length * CAPTURES && gateFailures.length === 0, JSON.stringify(gateFailures), 'SWV-291');
  const sim = (re) => { const m = rowMatch(doc, 'SWV-291', re); return m ? rangeOf(`${m[1]} to ${m[2]}`) : null; };
  const ranges = {
    chroma: sim(/chroma median (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/), onset: sim(/onset correlation (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/), semitone: sim(/\+1 semitone chroma (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/),
    halfChroma: sim(/half-bar chroma (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/), halfOnset: sim(/half-bar onset (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)/),
  };
  ctx.check('the similarity figures lie within one range beyond the ranges of the document', Object.values(ranges).every(Boolean) && pairs.every((p) => Object.entries(ranges).every(([k, r]) => withinServed(p[k], r))),
    `document ${JSON.stringify(ranges)}`, 'SWV-291');
  // The count of captures per style (of 3 in a run) whose onset margin was met: funk and ambient a fixed number, chiptune a range.
  const margins = rowMatch(doc, 'SWV-291', /funk (\d) of 3, ambient (\d) of 3 and chiptune (\d) to (\d) of 3/);
  const met = Object.fromEntries(STYLES.map((st) => [st, pairs.filter((p) => p.style === st && onsetMargin(p)).length]));
  ctx.observe('captures with the onset margin met', met);
  ctx.check('the number of captures per style that meet the onset margin of the gate is the one of the document', margins !== null && met.funk === Number(margins[1]) && met.ambient === Number(margins[2]) && met.chiptune >= Number(margins[3]) && met.chiptune <= Number(margins[4]),
    `document ${margins?.slice(1)}, measured ${JSON.stringify(met)}`, 'SWV-291');

  // SWV-292: a rendering at a fixed power-on delay is reproducible, and the presence rate of the renderings at every delay is read from
  // the document. The rates of these scores do not depend on the delay. Capture rates are recorded only.
  const served = rowMatch(doc, 'SWV-292', /chiptune (\d\.\d+), funk (\d\.\d+), ambient (\d\.\d+)/);
  ctx.observe('presence', { renders: Object.fromEntries(STYLES.map((st) => [st, songs[st].renders.map((r) => r.presence)])), captures: all.map((c) => `${c.style} ${c.presence}`) });
  // The rate moves in steps of 1 / (number of pitched notes), so a rate that differs from the document by more than 0.005 is another
  // count of notes present.
  ctx.check('presence rate of the renderings at every delay equals the document', served !== null && STYLES.every((st, i) => songs[st].renders.every((r) => Math.abs(r.presence - Number(served[i + 1])) <= 0.005)),
    `document ${served?.slice(1)}, measured ${JSON.stringify(Object.fromEntries(STYLES.map((st) => [st, songs[st].renders.map((r) => r.presence)])))}`, 'SWV-292');
  // Two renderings at delay 0 differed by at most 3.88e-4 of full scale (about -68 dBFS) with identical metrics; the cause of the
  // difference is not measured. The limit 1e-3 is 2.6 times that.
  ctx.check('a rendering at one delay is reproducible', STYLES.every((st) => songs[st].repeatDifference <= 1e-3), `repeat ${STYLES.map((st) => songs[st].repeatDifference)}`, 'SWV-292');

  // SWV-293: level of one voice, and the table figures.
  // One saw voice is a fixed waveform. The level is the RMS of the last 60 % of 3 s (1.8 s = 792 periods at 440 Hz); the partial last
  // period changes the RMS by at most 1 / 792 (0.011 dB), so UltiSID 2 muted must repeat to 0.05 dB. With both UltiSIDs mapped at
  // $D400 the two outputs add: between the level of one UltiSID and 6.02 dB above it (two equal signals in phase), plus the same
  // 0.05 dB.
  const mutedLevel = median(level.muted);
  const lo = mutedLevel - 0.05, hi = mutedLevel + 6.0206 + 0.05;
  ctx.observe('saw level above UltiSID 1 alone (dB)', { both: level.both.map((v) => f(v - mutedLevel)), synced: level.synced.map((v) => f(v - mutedLevel)) });
  ctx.check('level of one voice repeats to 0.05 dB with UltiSID 2 muted, and lies within 0 to 6.02 dB above that with both mapped', spreadOf(level.muted) <= 0.05 && [...level.both, ...level.synced].every((v) => v >= lo && v <= hi),
    `muted ${level.muted}; both ${level.both}; synced ${level.synced}`, 'SWV-293');
  // With the oscillators started together the level is the sum of the two outputs in phase, the largest sum of two equal signals: it
  // repeats to 0.05 dB (as UltiSID 2 muted) and no level with both mapped lies above it by more than 0.05 dB. The gap of the
  // measured sum to the ideal 6.02 dB above one UltiSID is not checked because no measurement of UltiSID 2 alone gives it a bound.
  ctx.check('with the oscillators started together the level repeats and is the largest of the levels with both mapped', spreadOf(level.synced) <= 0.05 && level.both.every((v) => v <= Math.min(...level.synced) + 0.05), `synced ${level.synced}, both ${level.both}`, 'SWV-293');
  const mismatches = [];
  const medians = {};
  const rows = {};
  for (const st of STYLES) {
    rows[`${st} render`] = [songs[st].renders[0].quality];
    rows[`${st} capture`] = songs[st].captures.map((c) => c.quality);
  }
  for (const [name, list] of Object.entries(rows)) {
    const row = table.find((r) => `${r[0]} ${r[1]}` === name);
    if (!row) { mismatches.push(`${name}: no row`); continue; }
    const m = { verdict: medianVerdict(list.map((q) => verdictOf(q.statuses, ['pitchStability']))) };
    if (row[2] !== m.verdict) mismatches.push(`${name}: verdict ${row[2]} against ${m.verdict}`);
    for (const [key, col] of Object.entries(COLUMNS)) {
      const values = list.map((q) => q[key]).filter((v) => typeof v === 'number');
      const range = rangeOf(row[col]);
      if (!values.length) { if (range) mismatches.push(`${name}: ${key} served ${row[col]}, not measured`); continue; }
      m[key] = median(values);
      // The served range is that of every single capture (and of the rendering at delay 0) in the calibration runs.
      if (!values.every((v) => withinServed(v, range))) mismatches.push(`${name}: ${key} served ${row[col]}, measured ${values.join(' ')}`);
    }
    medians[name] = m;
  }
  ctx.observe('quality medians', medians);
  ctx.check('quality table of the document: every capture and rendering of this run lies within one range beyond the served range', mismatches.length === 0, mismatches.join('; '), 'SWV-293');

  // SWV-294: the statuses of the quality gate of the sidsource package (its thresholds, not ours). Clipping, dropouts, tonal balance,
  // fullness, repetition, stereo and the bass in every bar must pass in every signal. Glitch events and the dynamics status depend on
  // the score, so the case compares them with the figures of the document: chiptune and ambient have no glitch event; funk has a
  // number of them in every signal (the same in the rendering, so the score and the gate cause them, not the device).
  const signals = Object.entries(rows).flatMap(([name, list]) => list.map((q) => ({ name, style: name.split(' ')[0], q })));
  ctx.observe('quality statuses', signals.map(({ name, q }) => `${name}: ${Object.entries(q.statuses).filter(([k, v]) => v !== 'PASS').map(([k, v]) => `${k}:${v}`).join(',') || 'all PASS'}`));
  const sound = (q) => ['preRoll', 'clipping', 'dropouts', 'tonalBalance', 'fullness', 'repetition', 'stereo'].every((k) => ['PASS', 'SKIP'].includes(q.statuses[k])) && q.bars === 1 && q.dropouts === 0;
  ctx.check('every capture and rendering passes the quality gate except glitches and dynamics (no clipping or dropouts, a bass in every bar)', signals.every(({ q }) => sound(q)), JSON.stringify(signals.filter(({ q }) => !sound(q)).map(({ name, q }) => [name, q.statuses])), 'SWV-294');
  const glitchRange = rowMatch(doc, 'SWV-294', /funk (?:had )?(\d+) to (\d+) glitch events/i);
  const glitchesOf = (st) => [...songs[st].captures, ...songs[st].renders].map((x) => x.quality.glitches);
  const everyGlitchCount = Object.fromEntries(STYLES.map((st) => [st, glitchesOf(st)]));
  ctx.observe('glitch events per signal (captures, then renderings at the four delays)', everyGlitchCount);
  const funkRange = glitchRange ? rangeOf(`${glitchRange[1]} to ${glitchRange[2]}`) : null;
  ctx.check('no glitch event in chiptune and ambient; funk events within one range beyond the document in every capture and rendering, glitches FAIL', glitchRange !== null
    && ['chiptune', 'ambient'].every((st) => glitchesOf(st).every((n) => n === 0)) && glitchesOf('funk').every((n) => withinServed(n, funkRange))
    && signals.every(({ style, q }) => q.statuses.glitches === (style === 'funk' ? 'FAIL' : 'PASS')), `document ${glitchRange?.slice(1)}, measured ${JSON.stringify(everyGlitchCount)}`, 'SWV-294');
  // Pitch stability needs an unmodulated note of 0.3 s or more: SKIP where the score has none (chiptune, funk), a status where it has (ambient).
  ctx.check('pitch stability is SKIP in every chiptune and funk signal and PASS or WARN in every ambient signal', signals.every(({ style, q }) => (style === 'ambient' ? ['PASS', 'WARN'].includes(q.statuses.pitchStability) : q.statuses.pitchStability === 'SKIP')),
    JSON.stringify(signals.map(({ name, q }) => `${name} ${q.statuses.pitchStability}`)), 'SWV-294');
  // The dynamics check is WARN when the RMS is outside a range or the sections differ by less than a limit (the row of SWV-186).
  const dyn = rowMatch(doc, 'SWV-186', /RMS outside (-?\d+)\.\.(-?\d+) dBFS, or section range below (\d+) dB/);
  const [rmsLow, rmsHigh, sectionLimit] = (dyn ?? []).slice(1).map(Number);
  const dynamicsWarns = (q) => q.rms < rmsLow || q.rms > rmsHigh || q.sectionRange < sectionLimit;
  ctx.check('the dynamics status of every signal follows the rule of the document (WARN outside the RMS range or with sections closer than the limit, else PASS)', dyn !== null
    && signals.every(({ q }) => q.statuses.dynamics === (dynamicsWarns(q) ? 'WARN' : 'PASS')), `rule ${dyn?.slice(1)}; ${JSON.stringify(signals.filter(({ q }) => q.statuses.dynamics !== (dynamicsWarns(q) ? 'WARN' : 'PASS')).map(({ name, q }) => [name, q.rms, q.sectionRange, q.statuses.dynamics]))}`, 'SWV-294');
  ctx.check('dynamics is WARN in every chiptune and ambient signal because no two sections differ by the documented range', dyn !== null && signals.filter(({ style }) => style !== 'funk').every(({ q }) => q.statuses.dynamics === 'WARN' && q.sectionRange < sectionLimit), `limit ${sectionLimit}`, 'SWV-294');
  // The offset at which a capture aligns with its rendering is recorded only. A song repeats its bars, so the alignment can pick the
  // same music one bar or beat later (a capture did so in two earlier runs); the similarity gate above decides whether the alignment
  // is musically right, and a capture aligned to a repeated bar passes it.
  ctx.observe('alignment offsets (ms)', all.map((c) => `${c.style} ${c.offsetMs} start ${c.startMs}`));
}

export default {
  assertions: ['A:SWV-291', 'A:SWV-292', 'A:SWV-293', 'A:SWV-294'],
  targets: ['u64'],
  description: 'SIDSOURCE presets on the UltiSID: capture against sidplayfp renderings at fixed delays (similarity gate, controls), note presence, quality gate, level of one voice with one and two UltiSIDs',
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const m = await loadModules(['c64Client', 'sidsource', 'sidsourceCompiler', 'audio/sidsourceFidelity', 'audio/sidsourceSimilarity', 'audio/sidsourceReference', 'audio/sidsourceQuality'], { preferDist: false });
    const doc = fs.readFileSync(DOC, 'utf8');
    // The state the capture depends on is part of the observation.
    const snapshot = {};
    for (const cat of ['Audio Mixer', 'SID Sockets Configuration', 'UltiSID Configuration', 'SID Addressing']) {
      const r = await ctx.rest('GET', `/v1/configs/${encodeURIComponent(cat)}`);
      snapshot[cat] = r.json?.[cat] ?? `HTTP ${r.status}`;
    }
    ctx.observe('configuration', snapshot);
    const swVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', 'sidsource', 'package.json'), 'utf8')).version;
    const spVersion = (spawnSync('sidplayfp', ['--version'], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean).slice(0, 2).join('; ');
    ctx.observe('versions', { sidsource: swVersion, sidplayfp: spVersion, node: process.version });
    const client = new m.C64Client(`http://${host}`);

    // Level of one sawtooth voice (440 Hz, full volume, filter off), set up by DMA after a reset, with no program running. With
    // `synced` the TEST bit holds the oscillator at 0 until the final write releases it; both UltiSIDs receive that write together.
    const sawLevels = async (count, synced = false) => {
      const levels = [];
      for (let i = 0; i < count; i++) {
        await ctx.reset();
        await ctx.sleep(3000);
        const { pcm } = await recordAudioStream({
          base: `http://${host}`, headers: {}, seconds: 3, sampleRate: PAL_RATE,
          startSong: async () => {
            await ctx.writemem(0xd400, Uint8Array.of(0x45, 0x1d, 0x00, 0x08));
            await ctx.writemem(0xd405, Uint8Array.of(0x00, 0xf0));
            await ctx.writemem(0xd417, Uint8Array.of(0x00));
            await ctx.writemem(0xd418, Uint8Array.of(0x0f));
            if (synced) await ctx.writemem(0xd404, Uint8Array.of(0x29));
            await ctx.writemem(0xd404, Uint8Array.of(0x21));
          },
        });
        levels.push(f(rmsDb(pcm), 2));
      }
      return levels;
    };
    const level = { both: await sawLevels(10), synced: await sawLevels(6, true) };
    // The captures use UltiSID 1 alone; the runner restores the mixer after the case.
    await ctx.configSet('Audio Mixer', 'Vol UltiSid 2', 'OFF');
    level.muted = await sawLevels(6);
    ctx.observe('saw level (dBFS)', level);

    const wrapperFor = (delay) => {
      const file = path.join(ctx.workDir, `sidplayfp-delay-${delay}.sh`);
      fs.writeFileSync(file, `#!/bin/sh\nexec sidplayfp --delay=${delay} "$@"\n`, { mode: 0o755 });
      return file;
    };
    const songs = {};
    ctx.observe('songs', songs);
    const discarded = [];
    ctx.observe('captures discarded because the start request was delayed', discarded);
    for (const style of STYLES) {
      const parsed = m.parseSidSource(fs.readFileSync(FIXTURES[style], 'utf8'));
      const compiled = m.compileSidSourceToPrg(parsed, { loop: false });
      const schedule = m.expectedSchedule(parsed, {});
      const seconds = schedule.durationSeconds + 2 + LATENCY_MS / 1000;
      const render = (delay) => m.renderReference(parsed, { model: '8580', pan: {}, sampleRate: 48000, sidplayfp: wrapperFor(delay), workDir: ctx.workDir });
      const renders = DELAYS.map((delay) => {
        const reference = render(delay);
        return {
          delay, reference,
          presence: f(m.analyse(toInt16(reference.left, reference.right), reference.sampleRate, schedule, { latencySearchMs: LATENCY_MS }).pitched.rate),
          quality: qualityRow(m.analyseQuality({ signal: reference, schedule, doc: parsed, offsetSeconds: 0 })),
        };
      });
      const again = render(DELAYS[0]);
      let repeatDifference = again.left.length === renders[0].reference.left.length ? 0 : Infinity;
      for (let k = 0; k < Math.min(again.left.length, renders[0].reference.left.length); k++) repeatDifference = Math.max(repeatDifference, Math.abs(again.left[k] - renders[0].reference.left[k]), Math.abs(again.right[k] - renders[0].reference.right[k]));
      repeatDifference = f(repeatDifference, 6);
      const captures = [];
      for (let i = 0; i < CAPTURES; i++) {
        // The requests that start the song connect to the device over TCP. A connect that hits a port still in TIME_WAIT on the
        // device is abandoned after 2.5 s and repeated (src/loggingHttpClient.ts), so a start can take 2.5 s per abandoned attempt;
        // two of them put the song 5 s into the capture, outside the search window of the alignment (LATENCY_MS). Such a capture
        // says nothing about the audio, so it is recorded again and the discarded start is observed.
        let recorded;
        for (let attempt = 1; ; attempt++) {
          await ctx.reset();
          await ctx.sleep(3000);
          const began = Date.now();
          let startMs = null;
          const { pcm, lostPackets } = await recordAudioStream({
            base: `http://${host}`, headers: {}, seconds, sampleRate: PAL_RATE,
            startSong: async () => { const r = await client.playSidSource(parsed, compiled); if (!r.success) throw new Error('the Ultimate could not start the SIDSOURCE PRG'); startMs = Date.now() - began; },
          });
          recorded = { pcm, lostPackets, startMs };
          if (startMs <= MAX_START_MS || attempt >= MAX_ATTEMPTS) break;
          discarded.push({ style, capture: i, attempt, startMs });
        }
        const { pcm, lostPackets, startMs } = recorded;
        const capture = toStereo(pcm, PAL_RATE);
        const similarity = m.compareToReference(renders[i].reference, capture, { latencySearchMs: LATENCY_MS, halfBarSeconds: (schedule.bars[1] - schedule.bars[0]) / 2 });
        captures.push({
          lostPackets, startMs, offsetMs: f(similarity.offsetMs, 0), capturedSeconds: f(pcm.length / 2 / PAL_RATE, 1), against: `delay ${renders[i].delay}`,
          similarity: { real: similarity.real, controls: similarity.controls, pass: similarity.verdict.pass, verdict: similarity.verdict, controlMargin: similarity.thresholds.controlMargin },
          presence: f(m.analyse(pcm, PAL_RATE, schedule, { latencySearchMs: LATENCY_MS }).pitched.rate),
          quality: qualityRow(m.analyseQuality({ signal: capture, schedule, doc: parsed, offsetSeconds: similarity.offsetMs / 1000 })),
        });
      }
      songs[style] = {
        seconds: f(schedule.durationSeconds, 1), notes: schedule.notes.length, repeatDifference,
        captures, renders: renders.map(({ delay, presence, quality }) => ({ delay, presence, quality })),
      };
    }
    checkAgainstDocument(ctx, doc, songs, level);
  },
};
