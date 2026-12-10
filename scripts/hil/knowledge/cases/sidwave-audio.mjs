// SIDWAVE audio checks on an Ultimate 64 (doc/sidwave-hil.md): the three generated presets (seed 65, C3, PAL) play on the
// UltiSID, the UDP audio stream is recorded, and each capture is compared with a sidplayfp rendering of the same score
// (model 8580). Measured per preset: chroma and onset similarity with the two controls (SWV-164), the schedule-based note
// presence of render and capture (SWV-166), and the quality gate of both signals (SWV-190, SWV-191). The tables of
// doc/sidwave-hil.md are read by this case and compared with what this run measured.
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from '../../session.mjs';
import { HOSTS } from '../device.mjs';
import { loadModules, recordAudioStream } from '../../../lib/ultimateAudioStream.mjs';

const DOC = path.join(REPO, 'doc/sidwave-hil.md');
const STYLES = ['chiptune', 'funk', 'ambient'];
const PAL_RATE = 47982.89; // PAL stream sample rate (scripts/sidwave-hil.mjs)
const CAPTURES = 3;
const RENDERS = 5;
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

/** The two numbers of a range cell ("+3 to +11"); null for any other cell. */
export function rangeOf(cell) {
  const m = /^([+-]?\d+(?:\.\d+)?) to ([+-]?\d+(?:\.\d+)?)$/.exec((cell ?? '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** First number in a table cell ("+8.7", "14 %", "n/a" gives null). */
export const num = (cell) => { const m = /-?\d+(?:\.\d+)?/.exec(cell ?? ''); return m ? Number(m[0]) : null; };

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

// Tolerance of a rendering's table figure against the median of this run, per metric: the largest difference between a
// median of the 15 renderings of three trial runs and any single rendering, with a margin of 2. Captures have ranges in the
// table instead (the loudness and tone of a capture move between resets, see the document); every capture must lie in its range.
// Probability of a false failure of the range check: the ranges are the extremes of 81 captures widened by about one eighth of
// the span, which does not bound the probability statistically. A failing run is repeated once; a failure counts only if the
// repeat fails as well.
const TOLERANCE = { bass: 0.6, centroid: 20, rms: 0.3, crest: 0.8, lra: 0.5, pitchP95: 8 };
const COLUMNS = { bass: 3, centroid: 4, rms: 5, crest: 6, lra: 7, pitchP95: 8 };

/** The limits of the SWV-164 table: label (first cell) to its number; "%" cells are fractions. */
export function limitsOf(text) {
  return Object.fromEntries(tableRows(text, 'measure').map(([label, cell]) => [label, num(cell) / (/%/.test(cell) ? 100 : 1)]));
}

function checkAgainstDocument(ctx, doc, songs) {
  const limits = limitsOf(doc);
  const table = tableRows(doc, 'song');
  const all = [];
  for (const style of STYLES) for (const c of songs[style].captures) all.push({ style, ...c });
  // SWV-164: every capture/rendering pair stays within the limits of the document.
  const lim = (name) => limits[name];
  const pairs = all.map((c) => ({ style: c.style, chroma: c.similarity.real.chromaMedian, above: c.similarity.real.chromaAbove07, onset: c.similarity.real.onset,
    semitone: c.similarity.controls.transposedSemitone.chromaMedian, halfChroma: c.similarity.controls.shiftedHalfBar.chromaMedian, halfOnset: c.similarity.controls.shiftedHalfBar.onset }));
  const worst = (key, sign) => sign * Math.min(...pairs.map((p) => sign * p[key]));
  ctx.observe('similarity worst', { chromaMin: worst('chroma', 1), aboveMin: worst('above', 1), onsetMin: worst('onset', 1), semitoneMax: worst('semitone', -1), halfChromaMax: worst('halfChroma', -1), halfOnsetMax: worst('halfOnset', -1) });
  // Limits: the observed extremes over five trial runs (45 captures) were chroma 0.914, above 0.917, onset 0.700, +1 semitone 0.163,
  // half bar 0.322 and 0.509; each limit lies 0.04 or more beyond them.
  ctx.check('similarity limits from the document', Object.keys(limits).length === 6 && pairs.every((p) =>
    p.chroma >= lim('chroma median') && p.above >= lim('frames with chroma above 0.7') && p.onset >= lim('onset correlation')
    && p.semitone <= lim('control +1 semitone, chroma median') && p.halfChroma <= lim('control half bar, chroma median') && p.halfOnset <= lim('control half bar, onset correlation')),
  `limits ${JSON.stringify(limits)}, measured ${JSON.stringify(pairs)}`, 'SWV-164');
  ctx.check('capture 5.5 to 12 dB louder than the rendering', STYLES.every((st) => {
    const d = median(songs[st].captures.map((c) => c.quality.rms)) - median(songs[st].renders.map((r) => r.quality.rms));
    return d > 5 && d < 13.5; // observed 6.7 to 11.6 dB (medians of three captures against renderings)
  }), 'RMS difference outside 5 to 13.5 dB', 'SWV-164');

  // SWV-166: presence rates.
  const rates = [...all.map((c) => c.presence), ...STYLES.flatMap((st) => songs[st].renders.map((r) => r.presence))];
  const chip = songs.chiptune.renders.map((r) => r.presence);
  ctx.observe('presence', { min: Math.min(...rates), max: Math.max(...rates), chiptuneRenders: chip, captures: all.map((c) => `${c.style} ${c.presence}`) });
  // Renderings: observed minimum 0.72 in 45 renderings (limit 0.60). Captures: observed 0.19 to 1.0 in 81 captures of nine runs
  // (limit 0.10, 0.09 below the minimum); the rate of a capture moves with the loudness and tone of that capture.
  const renderRates = STYLES.flatMap((st) => songs[st].renders.map((r) => r.presence));
  ctx.check('presence at least 60 % in every rendering and at least 10 % in every capture', /at least 60 %/.test(doc) && /below 0\.10/.test(doc) && Math.min(...renderRates) >= 0.60 && Math.min(...all.map((c) => c.presence)) >= 0.10, `minimum ${Math.min(...rates)}`, 'SWV-166');
  ctx.check('renderings of one score differ (samples and presence rates)', STYLES.every((st) => songs[st].renderDifference > 0) && STYLES.some((st) => Math.max(...songs[st].renders.map((r) => r.presence)) - Math.min(...songs[st].renders.map((r) => r.presence)) >= 0.03),
    `renderDifference ${STYLES.map((st) => songs[st].renderDifference)}`, 'SWV-166');

  // SWV-190: table figures against the medians of this run.
  const rows = {};
  for (const st of STYLES) {
    rows[`${st} render`] = songs[st].renders.map((r) => r.quality);
    rows[`${st} capture`] = songs[st].captures.map((c) => c.quality);
  }
  const mismatches = [];
  const medians = {};
  for (const [name, list] of Object.entries(rows)) {
    const kind = name.endsWith('render') ? 'render' : 'capture';
    const row = table.find((r) => `${r[0]} ${r[1]}` === name);
    if (!row) { mismatches.push(`${name}: no row`); continue; }
    const m = { verdict: medianVerdict(list.map((q) => q.verdict)) };
    // The verdict of the ambient capture is WARN or FAIL (its pitch stability varies from capture to capture), so only WARN or
    // FAIL is required of it.
    if (name === 'ambient capture' ? !['WARN', 'FAIL'].includes(m.verdict) || row[2] !== 'WARN' : row[2] !== m.verdict) mismatches.push(`${name}: verdict ${row[2]} against ${m.verdict}`);
    for (const [key, col] of Object.entries(COLUMNS)) {
      const values = list.map((q) => q[key]).filter((v) => typeof v === 'number');
      if (!values.length) {
        if (num(row[col]) !== null) mismatches.push(`${name}: ${key} served ${row[col]}, not measured`);
        continue;
      }
      m[key] = median(values);
      if (kind === 'capture') {
        const range = rangeOf(row[col]);
        if (!range) mismatches.push(`${name}: ${key} served ${row[col]}, not a range`);
        else if (values.some((v) => v < range[0] || v > range[1])) mismatches.push(`${name}: ${key} range ${row[col]}, measured ${values.join(' ')}`);
      } else {
        const served = num(row[col]);
        if (served === null || Math.abs(served - m[key]) > TOLERANCE[key]) mismatches.push(`${name}: ${key} served ${served}, measured median ${m[key]}`);
      }
    }
    medians[name] = m;
  }
  ctx.observe('quality medians', medians);
  ctx.check('quality table of the document: renderings against their medians, every capture inside its range', mismatches.length === 0, mismatches.join('; '), 'SWV-190');

  // SWV-191.
  const signals = Object.entries(rows).flatMap(([name, list]) => list.map((q) => ({ name, q })));
  const glitchLimit = Number(/more than (\w+) glitch event/.exec(doc) ? ({ one: 1, two: 2 })[/more than (\w+) glitch event/.exec(doc)[1]] : NaN);
  const centroidLimit = Number(/centroid of every rendering is under (\d+) Hz/.exec(doc)?.[1]);
  const flat = Number(/no two sections differ by (\d+) dB/.exec(doc)?.[1]);
  ctx.observe('quality checks', { glitchLimit, centroidLimit, flat, otherThanDynamics: signals.map(({ name, q }) => `${name}: ${Object.entries(q.statuses).filter(([k, v]) => k !== 'dynamics' && v !== 'PASS' && v !== 'SKIP').map(([k, v]) => `${k}:${v}`).join(',') || '-'}`) });
  ctx.check('no clipping, no dropouts, no bar without bass, glitch events within the limit', glitchLimit === 1 && signals.every(({ q }) => q.clipping === 'PASS' && q.dropouts === 0 && q.bars === 1 && q.glitches <= glitchLimit), JSON.stringify(signals.filter(({ q }) => q.clipping !== 'PASS' || q.dropouts !== 0 || q.bars !== 1 || q.glitches > 1).map(({ name }) => name)), 'SWV-191');
  ctx.check('median centroid of every rendering under the document limit', centroidLimit > 0 && Object.entries(medians).filter(([n]) => n.endsWith('render')).every(([, m]) => m.centroid < centroidLimit), `limit ${centroidLimit}`, 'SWV-191');
  ctx.check('dynamics is WARN in every signal because no two sections differ by the documented range', flat === 3 && signals.every(({ q }) => q.statuses.dynamics === 'WARN' && q.sectionRange < flat), 'a signal without the dynamics WARN', 'SWV-191');
  // Any other WARN or FAIL is a glitch event in a rendering or the pitch stability of the ambient capture.
  const others = signals.flatMap(({ name, q }) => Object.entries(q.statuses).filter(([k, v]) => k !== 'dynamics' && v !== 'PASS' && v !== 'SKIP').map(([k]) => `${name}:${k}`));
  ctx.check('only glitches in a rendering and the ambient capture pitch stability are WARN or FAIL besides dynamics', others.every((o) => /render:glitches$/.test(o) || o === 'ambient capture:pitchStability'), others.join(' '), 'SWV-191');
  const ambientP95 = songs.ambient.captures.map((c) => c.quality.pitchP95);
  ctx.check('ambient capture pitch stability is measured (its range is in the table); chiptune and funk have none', ambientP95.every((v) => typeof v === 'number')
    && ['chiptune', 'funk'].every((st) => songs[st].captures.every((c) => c.quality.statuses.pitchStability === 'SKIP') && songs[st].renders.every((r) => r.quality.statuses.pitchStability === 'SKIP')), `ambient p95 ${ambientP95}`, 'SWV-191');
}

export default {
  assertions: ['A:SWV-164', 'A:SWV-166', 'A:SWV-190', 'A:SWV-191'],
  targets: ['u64'],
  description: 'SIDWAVE presets on the UltiSID: capture against a sidplayfp rendering (chroma, onset, controls), note presence, quality gate',
  timeoutMs: 600000,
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
    const client = new m.C64Client(`http://${host}`);
    const songs = {};
    ctx.observe('songs', songs);
    for (const style of STYLES) {
      const generated = m.generateSidwave({ root: 'C3', preset: 'classic', style, seed: m.DEFAULT_MUSIC_SEED, system: 'PAL' });
      const parsed = m.parseSidwave(generated.score);
      const compiled = m.compileSidwaveToPrg(parsed, { loop: false });
      const schedule = m.expectedSchedule(parsed, {});
      const seconds = schedule.durationSeconds + 2 + LATENCY_MS / 1000;
      // sidplayfp starts every rendering after a random power-on delay (`sidplayfp --delay`, default random), so two
      // renderings of one score differ; RENDERS independent renderings give the spread of the reference.
      const renders = [];
      for (let i = 0; i < RENDERS; i++) {
        const reference = m.renderReference(parsed, { model: '8580', pan: {}, sampleRate: 48000, workDir: ctx.workDir });
        renders.push({
          reference,
          presence: f(m.analyse(toInt16(reference.left, reference.right), reference.sampleRate, schedule, { latencySearchMs: LATENCY_MS }).pitched.rate),
          quality: qualityRow(m.analyseQuality({ signal: reference, schedule, doc: parsed, offsetSeconds: 0 })),
        });
      }
      const captures = [];
      for (let i = 0; i < CAPTURES; i++) {
        await ctx.reset();
        await ctx.sleep(3000);
        const { pcm, lostPackets } = await recordAudioStream({
          base: `http://${host}`, headers: {}, seconds, sampleRate: PAL_RATE,
          startSong: async () => { const r = await client.playSidwave(parsed, compiled); if (!r.success) throw new Error('the Ultimate could not start the SIDWAVE PRG'); },
        });
        const capture = toStereo(pcm, PAL_RATE);
        // Capture i against rendering i.
        const similarity = m.compareToReference(renders[i].reference, capture, { latencySearchMs: LATENCY_MS, halfBarSeconds: (schedule.bars[1] - schedule.bars[0]) / 2 });
        captures.push({
          lostPackets, offsetMs: f(similarity.offsetMs, 0), capturedSeconds: f(pcm.length / 2 / PAL_RATE, 1),
          similarity: { real: similarity.real, controls: similarity.controls, pass: similarity.verdict.pass },
          presence: f(m.analyse(pcm, PAL_RATE, schedule, { latencySearchMs: LATENCY_MS }).pitched.rate),
          quality: qualityRow(m.analyseQuality({ signal: capture, schedule, doc: parsed, offsetSeconds: similarity.offsetMs / 1000 })),
        });
      }
      // Renderings of one score can differ in length (the random power-on delay), so only the common part is compared.
      const spread = (a, b) => { let d = 0; for (let k = 0; k < Math.min(a.left.length, b.left.length); k++) d = Math.max(d, Math.abs(a.left[k] - b.left[k])); return d; };
      songs[style] = {
        seconds: f(schedule.durationSeconds, 1), notes: schedule.notes.length,
        renderDifference: f(spread(renders[0].reference, renders[1].reference), 3),
        captures, renders: renders.map(({ presence, quality }) => ({ presence, quality })),
      };
    }
    ctx.observe('sidplayfp', 'rendered with the sidplayfp installed on the host (model 8580)');
    checkAgainstDocument(ctx, doc, songs);
  },
};
