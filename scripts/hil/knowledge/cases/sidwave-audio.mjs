// SIDWAVE audio checks on an Ultimate 64 (doc/sidwave-hil.md): the three generated presets (seed 65, C3, PAL) play on UltiSID 1,
// the UDP audio stream is recorded, and each capture is compared with a sidplayfp rendering of the same score (model 8580, fixed
// power-on delay). Measured per preset: the sidwave similarity gate (SWV-164), the schedule-based note presence (SWV-166) and
// the quality gate of both signals (SWV-190, SWV-191). Before the captures, the level of one sawtooth voice is recorded after
// 10 resets with both UltiSIDs mapped at $D400 and after 6 resets with UltiSID 2 muted (the cause of the level variation that
// earlier captures showed). The figures that doc/sidwave-hil.md serves are read by this case and compared with this run.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO } from '../../session.mjs';
import { HOSTS } from '../device.mjs';
import { loadModules, recordAudioStream } from '../../../lib/ultimateAudioStream.mjs';

const DOC = path.join(REPO, 'doc/sidwave-hil.md');
const STYLES = ['chiptune', 'funk', 'ambient'];
const PAL_RATE = 47982.89; // PAL stream sample rate (scripts/sidwave-hil.mjs)
const CAPTURES = 3;
// sidplayfp power-on delays (cycles) of the renderings. Renderings at these delays are reproducible; the default is a random
// delay, which made renderings of one score differ. Capture i is compared with the rendering at DELAYS[i].
const DELAYS = [0, 2000, 4000, 8000];
const LATENCY_MS = 4000; // PRG start-up takes about 1.9 s (doc/sidwave-hil.md, alignment)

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
 * A table figure and its tolerance: "-12.7 ±1.5" gives { value: -12.7, tolerance: 1.5 }. A figure without "±" is a
 * rounded value of a reproducible measurement: its tolerance is half a unit of its last digit. null for other cells.
 */
export function figureOf(cell) {
  const m = /^([+-]?\d+(?:\.(\d+))?)(?:\s*±\s*(\d+(?:\.\d+)?))?$/.exec((cell ?? '').trim());
  if (!m) return null;
  return { value: Number(m[1]), tolerance: m[3] !== undefined ? Number(m[3]) : 0.5 * 10 ** -(m[2]?.length ?? 0) };
}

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

/** The metrics that doc/sidwave-hil.md lists for one signal. */
export function qualityRow(report) {
  const c = report.checks;
  return {
    verdict: report.verdict,
    bass: c.tonalBalance.metrics.bassMinusMidDb, centroid: c.tonalBalance.metrics.medianCentroidHz,
    full: c.fullness.metrics.fractionOfFramesWithThreeBandsWithin15Db,
    rms: c.dynamics.metrics.rmsDbfs, crest: c.dynamics.metrics.crestDb, lra: c.dynamics.metrics.loudnessRangeDb,
    repeat: c.repetition.metrics.repeatedFraction, pitchP95: c.pitchStability.metrics.p95WorstCents ?? null,
    glitches: c.glitches.metrics.count, sectionRange: c.dynamics.metrics.sectionRangeDb, clipping: c.clipping.status, dropouts: c.dropouts.metrics?.count ?? 0,
    bars: c.fullness.metrics.fractionOfBarsWithBass, statuses: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.status])),
  };
}


/** Median of numbers (the upper median for an even count). */
export const median = (values) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)];
const ORDER = ['PASS', 'WARN', 'FAIL'];
/** Median of verdicts, in the order PASS < WARN < FAIL. */
export const medianVerdict = (values) => ORDER[median(values.map((v) => ORDER.indexOf(v)))];

const COLUMNS = { bass: 3, centroid: 4, rms: 5, crest: 6, lra: 7, pitchP95: 8 };

/** The first match of `re` in the row of the document that carries the marker of `id` (null when there is none). */
const rowMatch = (doc, id, re) => re.exec(doc.split('\n').find((l) => l.includes(`<!-- A:${id} -->`)) ?? '');

function checkAgainstDocument(ctx, doc, songs, level) {
  const table = tableRows(doc, 'song');
  const all = [];
  for (const style of STYLES) for (const c of songs[style].captures) all.push({ style, ...c });

  // SWV-164: the capture passes the similarity gate of the sidwave package against its rendering (the gate's thresholds are
  // the package's), and the aligned comparison scores above the two controls (the same rendering shifted by a semitone or by
  // half a bar). The controls are the same material displaced, so the aligned score falls to a control only when the
  // alignment is wrong. 0 of the pairs in the trial runs and in this run failed an ordering; the upper 95 % bound of the
  // failure probability per pair is 3 / (number of pairs in all runs) (rule of three).
  const pairs = all.map((c) => ({ style: c.style, pass: c.similarity.pass, chroma: c.similarity.real.chromaMedian, onset: c.similarity.real.onset,
    semitone: c.similarity.controls.transposedSemitone.chromaMedian, halfChroma: c.similarity.controls.shiftedHalfBar.chromaMedian, halfOnset: c.similarity.controls.shiftedHalfBar.onset }));
  ctx.observe('similarity pairs', pairs.map((p) => ({ ...p, chroma: f(p.chroma, 3), onset: f(p.onset, 3), semitone: f(p.semitone, 3), halfChroma: f(p.halfChroma, 3), halfOnset: f(p.halfOnset, 3) })));
  ctx.check('every capture passes the similarity gate of the sidwave package against its rendering', pairs.length === STYLES.length * CAPTURES && pairs.every((p) => p.pass), JSON.stringify(pairs.filter((p) => !p.pass)), 'SWV-164');
  ctx.check('chroma and onset of the aligned comparison are above those of the controls', pairs.every((p) => p.chroma > p.semitone && p.chroma > p.halfChroma && p.onset > p.halfOnset), 'an ordering failed', 'SWV-164');

  // SWV-166: a rendering at a fixed power-on delay is reproducible and its presence rate is read from the document; renderings
  // at other delays rate differently. Capture rates are recorded only.
  const served = rowMatch(doc, 'SWV-166', /delay 0: chiptune (\d\.\d+), funk (\d\.\d+), ambient (\d\.\d+)/);
  const atZero = STYLES.map((st) => songs[st].renders[0].presence);
  ctx.observe('presence', { renders: Object.fromEntries(STYLES.map((st) => [st, songs[st].renders.map((r) => r.presence)])), captures: all.map((c) => `${c.style} ${c.presence}`) });
  // The rate moves in steps of 1 / (number of pitched notes) (at most 1/36 here), so a rate that differs from the document by
  // more than 0.005 is another count of notes present.
  ctx.check('presence rate of the rendering at delay 0 equals the document', served !== null && atZero.every((r, i) => Math.abs(r - Number(served[i + 1])) <= 0.005), `document ${served?.slice(1)}, measured ${atZero}`, 'SWV-166');
  // Two renderings at delay 0 differ by at most 2.8e-4 of full scale (about -71 dBFS, the dither of the resampler) with identical
  // metrics; the limit 1e-3 is 3.6 times that.
  ctx.check('a rendering at one delay is reproducible and renderings at other delays differ', STYLES.every((st) => songs[st].repeatDifference <= 1e-3) && STYLES.some((st) => songs[st].renders.some((r) => r.presence !== songs[st].renders[0].presence)),
    `repeat ${STYLES.map((st) => songs[st].repeatDifference)}`, 'SWV-166');

  // SWV-190: level of one voice and the table figures.
  const bothSpread = spreadOf(level.both), mutedSpread = spreadOf(level.muted);
  // With UltiSID 2 muted one saw voice is a fixed waveform: the measured spread of 6 resets was 0.02 dB; the limit 0.1 dB
  // is 5 times that. With both UltiSIDs mapped at $D400 the output is the sum of two oscillators of equal frequency whose
  // relative phase is random after a reset: the level is 20 log10 |2 cos (phase / 2)| above that of one UltiSID. For 10 resets
  // with a uniform phase, the probability that all lie within 2 dB of each other is 1.6e-4 (simulated, 200,000 trials of 10).
  ctx.check('level of one voice is the same after every reset with UltiSID 2 muted, and varies with both mapped at $D400', mutedSpread <= 0.1 && bothSpread >= 2 && Math.max(...level.both) <= Math.min(...level.muted) + 6.1,
    `muted ${level.muted}; both ${level.both}`, 'SWV-190');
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
      // The pitch stability of a capture varies from capture to capture (PASS or WARN in the trial runs): recorded, not served.
      if (key === 'pitchP95' && name.endsWith('capture')) continue;
      const values = list.map((q) => q[key]).filter((v) => typeof v === 'number');
      const figure = figureOf(row[col]);
      if (!values.length) { if (figure) mismatches.push(`${name}: ${key} served ${row[col]}, not measured`); continue; }
      m[key] = median(values);
      if (!figure || Math.abs(figure.value - m[key]) > figure.tolerance + 1e-9) mismatches.push(`${name}: ${key} served ${row[col]}, measured ${m[key]}`);
    }
    medians[name] = m;
  }
  ctx.observe('quality medians', medians);
  ctx.check('quality table of the document equals the medians of this run (renderings exactly, captures within the stated tolerance)', mismatches.length === 0, mismatches.join('; '), 'SWV-190');

  // SWV-191: the statuses of the quality gate of the sidwave package (its thresholds, not ours).
  const signals = Object.entries(rows).flatMap(([name, list]) => list.map((q) => ({ name, q })));
  const sectionLimit = Number(rowMatch(doc, 'SWV-191', /no two sections differ by (\d+) dB/)?.[1]);
  ctx.observe('quality statuses', signals.map(({ name, q }) => `${name}: ${Object.entries(q.statuses).filter(([k, v]) => v !== 'PASS').map(([k, v]) => `${k}:${v}`).join(',') || 'all PASS'}`));
  const sound = (q) => ['preRoll', 'clipping', 'dropouts', 'tonalBalance', 'fullness', 'repetition', 'stereo'].every((k) => ['PASS', 'SKIP'].includes(q.statuses[k])) && q.statuses.glitches !== 'FAIL' && q.bars === 1;
  ctx.check('every capture and rendering passes the quality gate except dynamics (no clipping or dropouts, glitches not FAIL, a bass in every bar)', signals.every(({ q }) => sound(q)), JSON.stringify(signals.filter(({ q }) => !sound(q)).map(({ name, q }) => [name, q.statuses])), 'SWV-191');
  ctx.check('dynamics is WARN in every signal because no two sections differ by the documented range', sectionLimit > 0 && signals.every(({ q }) => q.statuses.dynamics === 'WARN' && q.sectionRange < sectionLimit), `limit ${sectionLimit}`, 'SWV-191');
}

export default {
  assertions: ['A:SWV-164', 'A:SWV-166', 'A:SWV-190', 'A:SWV-191'],
  targets: ['u64'],
  description: 'SIDWAVE presets on the UltiSID: capture against sidplayfp renderings at fixed delays (similarity gate, controls), note presence, quality gate, level of one voice with one and two UltiSIDs',
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const m = await loadModules(['c64Client', 'sidwave', 'sidwaveCompiler', 'audio/sidwaveFidelity', 'audio/generateSidwave', 'audio/sidwaveSimilarity', 'audio/sidwaveReference', 'audio/sidwaveQuality'], { preferDist: false });
    const doc = fs.readFileSync(DOC, 'utf8');
    // The state the capture depends on is part of the observation.
    const snapshot = {};
    for (const cat of ['Audio Mixer', 'SID Sockets Configuration', 'UltiSID Configuration', 'SID Addressing']) {
      const r = await ctx.rest('GET', `/v1/configs/${encodeURIComponent(cat)}`);
      snapshot[cat] = r.json?.[cat] ?? `HTTP ${r.status}`;
    }
    ctx.observe('configuration', snapshot);
    const swVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', 'sidwave', 'package.json'), 'utf8')).version;
    const spVersion = (spawnSync('sidplayfp', ['--version'], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean).slice(0, 2).join('; ');
    ctx.observe('versions', { sidwave: swVersion, sidplayfp: spVersion, node: process.version });
    const client = new m.C64Client(`http://${host}`);

    // Level of one sawtooth voice (440 Hz, full volume, filter off), set up by DMA after a reset, with no program running.
    const sawLevels = async (count) => {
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
            await ctx.writemem(0xd404, Uint8Array.of(0x21));
          },
        });
        levels.push(f(rmsDb(pcm), 2));
      }
      return levels;
    };
    const level = { both: await sawLevels(10) };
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
    for (const style of STYLES) {
      const generated = m.generateSidwave({ root: 'C3', preset: 'classic', style, seed: m.DEFAULT_MUSIC_SEED, system: 'PAL' });
      const parsed = m.parseSidwave(generated.score);
      const compiled = m.compileSidwaveToPrg(parsed, { loop: false });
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
        await ctx.reset();
        await ctx.sleep(3000);
        const { pcm, lostPackets } = await recordAudioStream({
          base: `http://${host}`, headers: {}, seconds, sampleRate: PAL_RATE,
          startSong: async () => { const r = await client.playSidwave(parsed, compiled); if (!r.success) throw new Error('the Ultimate could not start the SIDWAVE PRG'); },
        });
        const capture = toStereo(pcm, PAL_RATE);
        const similarity = m.compareToReference(renders[i].reference, capture, { latencySearchMs: LATENCY_MS, halfBarSeconds: (schedule.bars[1] - schedule.bars[0]) / 2 });
        captures.push({
          lostPackets, offsetMs: f(similarity.offsetMs, 0), capturedSeconds: f(pcm.length / 2 / PAL_RATE, 1), against: `delay ${renders[i].delay}`,
          similarity: { real: similarity.real, controls: similarity.controls, pass: similarity.verdict.pass },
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
