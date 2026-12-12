import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAgainstDocument, median, medianVerdict, num, rangeOf, rmsDb, spreadOf, tableRows, verdictOf, withinServed } from '../scripts/hil/knowledge/cases/sidwave-audio.mjs';

const text = `intro

| measure | limit |
|---|---|
| chroma median | at least 0.90 |
| frames with chroma above 0.7 | at least 90 % |
| control +1 semitone, chroma median | at most 0.20 |

| song | source | bass |
|---|---|---|
| funk | capture | +8.6 | <!-- A:X-1 -->
| ambient | render | n/a |

after`;

test('a table is found by its first header cell and ends at the first line that is not a row', () => {
  assert.deepEqual(tableRows(text, 'song'), [['funk', 'capture', '+8.6'], ['ambient', 'render', 'n/a']]);
  assert.deepEqual(tableRows(text, 'measure').length, 3);
  assert.deepEqual(tableRows(text, 'missing'), []);
});

test('numbers are read from cells; n/a is no number', () => {
  assert.equal(num('+8.6'), 8.6);
  assert.equal(num('-23.8'), -23.8);
  assert.equal(num('n/a'), null);
});

test('median is the middle value of an odd count and the upper one of an even count', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 3);
  assert.equal(medianVerdict(['WARN', 'FAIL', 'WARN']), 'WARN');
  assert.equal(medianVerdict(['PASS', 'FAIL', 'FAIL']), 'FAIL');
});

test('a range cell and the width beyond it that a later run may have', () => {
  assert.deepEqual(rangeOf('8.3 to 8.5'), { low: 8.3, high: 8.5, unit: 0.1 });
  assert.deepEqual(rangeOf('-23.8'), { low: -23.8, high: -23.8, unit: 0.1 });
  assert.deepEqual(rangeOf('462 to 493'), { low: 462, high: 493, unit: 1 });
  assert.equal(rangeOf('n/a'), null);
  const range = rangeOf('8.3 to 8.5');
  assert.equal(withinServed(8.2, range), true, 'one range (0.2) and one unit below 8.3 is 8.0');
  assert.equal(withinServed(8.0, range), true);
  assert.equal(withinServed(7.9, range), false);
  assert.equal(withinServed(8.8, range), true);
  assert.equal(withinServed(8.9, range), false);
  assert.equal(withinServed(-23.9, rangeOf('-23.8')), true, 'a deterministic figure differs by the rounding');
  assert.equal(withinServed(-24.0, rangeOf('-23.8')), false);
  assert.equal(withinServed(1, null), false);
});

test('RMS level and spread', () => {
  // A full-scale square wave has an RMS of 0 dBFS, half scale -6.02 dBFS; the first 40 % of the samples are not used.
  const square = Int16Array.from({ length: 1000 }, (_, i) => (i % 2 ? 32768 : -32768));
  assert.ok(Math.abs(rmsDb(square)) < 1e-9);
  const half = Int16Array.from({ length: 1000 }, (_, i) => (i < 400 ? 32767 : i % 2 ? 16384 : -16384));
  assert.ok(Math.abs(rmsDb(half) + 6.0206) < 1e-3);
  assert.equal(spreadOf([-15.8, -21.8, -17]), 6);
});

test('the verdict is the worst status without the ignored checks', () => {
  const statuses = { clipping: 'PASS', dynamics: 'WARN', pitchStability: 'FAIL', stereo: 'SKIP' };
  assert.equal(verdictOf(statuses), 'FAIL');
  assert.equal(verdictOf(statuses, ['pitchStability']), 'WARN');
  assert.equal(verdictOf({ stereo: 'SKIP' }), 'PASS');
});

// checkAgainstDocument with a document and measurements that agree, and with each contradiction.
const STATUSES = { preRoll: 'PASS', clipping: 'PASS', glitches: 'PASS', dropouts: 'PASS', tonalBalance: 'PASS', fullness: 'PASS', dynamics: 'WARN', repetition: 'PASS', stereo: 'PASS', pitchStability: 'SKIP' };
const quality = (extra = {}) => ({ verdict: 'WARN', bass: 8.5, centroid: 480, rms: -20, crest: 11, lra: 2, pitchP95: null, glitches: 0, sectionRange: 0.1, clipping: 'PASS', dropouts: 0, bars: 1, statuses: { ...STATUSES }, ...extra });
// The funk signals have 16 to 17 glitch events (glitches FAIL) and sections that differ by more than the limit (dynamics PASS).
const funkQuality = (glitches = 16) => quality({ verdict: 'FAIL', glitches, sectionRange: 4.5, rms: -26, statuses: { ...STATUSES, glitches: 'FAIL', dynamics: 'PASS' } });
// The ambient score has an unmodulated note of 0.3 s or more, so its pitch stability is judged.
const ambientQuality = () => quality({ statuses: { ...STATUSES, pitchStability: 'PASS' } });
const gate = (margin) => ({ chroma: true, onset: true, margin, balance: true, pass: margin });
const capture = (extra = {}, margin = true) => ({ offsetMs: 245, startMs: 2000, presence: 0.8, similarity: { pass: margin, verdict: gate(margin), controlMargin: 0.2, real: { chromaMedian: 0.97, onset: 0.8 }, controls: { transposedSemitone: { chromaMedian: 0.08 }, shiftedHalfBar: { chromaMedian: 0.1, onset: margin ? 0.3 : 0.7 } } }, quality: quality(), ...extra });
const fixtureSongs = () => ({
  // chiptune: the onset margin of the gate is met by 2 of 3 captures, funk by 3, ambient by none.
  chiptune: { repeatDifference: 0.0003, renders: [0, 2000, 4000, 8000].map((delay) => ({ delay, presence: 1, quality: quality() })), captures: [capture(), capture(), capture({}, false)] },
  funk: { repeatDifference: 0.0003, renders: [0, 2000, 4000, 8000].map((delay) => ({ delay, presence: 1, quality: funkQuality(16 + (delay === 2000 ? 1 : 0)) })), captures: [capture({ quality: funkQuality(17) }), capture({ quality: funkQuality(16) }), capture({ quality: funkQuality(17) })] },
  ambient: { repeatDifference: 0.0003, renders: [0, 2000, 4000, 8000].map((delay) => ({ delay, presence: 0.71, quality: ambientQuality() })), captures: [capture({ quality: ambientQuality() }, false), capture({ quality: ambientQuality() }, false), capture({ quality: ambientQuality() }, false)] },
});
const fixtureLevel = () => ({ both: [-21.8, -15.9, -18, -21.8, -17], synced: [-15.82, -15.82, -15.82], muted: [-21.8, -21.79, -21.8] });
const fixtureDoc = `
| song | source | verdict | bass vs mid (dB) | centroid (Hz) | RMS (dBFS) | crest (dB) | loudness range (dB) |
|---|---|---|---|---|---|---|---|
| chiptune | render | WARN | +8.5 | 480 | -20 | 11 | 2|
| chiptune | capture | WARN | 8.4 to 8.6 | 470 to 490 | -20.2 to -19.8 | 10.8 to 11.2 | 1.9 to 2.1|
| funk | render | FAIL | +8.5 | 480 | -26 | 11 | 2|
| funk | capture | FAIL | 8.4 to 8.6 | 470 to 490 | -26.2 to -25.8 | 10.8 to 11.2 | 1.9 to 2.1|
| ambient | render | WARN | 8.5 | 480 | -20 | 11 | 2|
| ambient | capture | WARN | 8.4 to 8.6 | 470 to 490 | -20.2 to -19.8 | 10.8 to 11.2 | 1.9 to 2.1|
| dynamics | integrated RMS | RMS outside -30..-8 dBFS, or section range below 3 dB | - | <!-- A:SWV-186 -->
Similarity: chroma median 0.95 to 0.99, onset correlation 0.72 to 0.89, +1 semitone chroma 0.04 to 0.12, half-bar chroma 0.02 to 0.28, half-bar onset 0.24 to 0.49. <!-- A:SWV-291 -->
Per run the onset margin of the gate was met by funk 3 of 3, ambient 0 of 3 and chiptune 0 to 2 of 3 captures. <!-- A:SWV-291 -->
Rates at every delay: chiptune 1.00, funk 1.00, ambient 0.71. <!-- A:SWV-292 -->
Chiptune and ambient have no glitch event; funk 16 to 17 glitch events in every capture and rendering. <!-- A:SWV-294 -->
`;
function failures(songs = fixtureSongs(), doc = fixtureDoc, level = fixtureLevel()) {
  const bad = [];
  checkAgainstDocument({ observe() {}, check(label, ok, detail, id) { if (!ok) bad.push(`${id}: ${label}`); } }, doc, songs, level);
  return bad;
}

test('checkAgainstDocument: a capture aligned to a repeated bar agrees when it meets the similarity criteria', () => {
  const songs = fixtureSongs(); songs.ambient.captures[2].offsetMs = 2749;
  assert.deepEqual(failures(songs), []);
});

test('checkAgainstDocument: the fixture agrees with its document', () => {
  assert.deepEqual(failures(), []);
});

test('checkAgainstDocument: each contradiction fails the check of its claim', () => {
  const has = (bad, text) => assert.ok(bad.some((b) => b.includes(text)), `expected a failure about "${text}" in ${JSON.stringify(bad)}`);
  let songs = fixtureSongs(); songs.funk.captures[1].quality.centroid = 900;
  has(failures(songs), 'quality table');
  songs = fixtureSongs(); songs.chiptune.captures[0].similarity.verdict.chroma = false;
  has(failures(songs), 'chroma, onset and balance');
  songs = fixtureSongs(); songs.chiptune.captures[0].similarity.verdict.onset = false;
  has(failures(songs), 'chroma, onset and balance');
  songs = fixtureSongs(); songs.funk.captures[0].similarity.verdict.balance = false;
  has(failures(songs), 'chroma, onset and balance');
  songs = fixtureSongs(); songs.funk.captures[0].similarity.controls.transposedSemitone.chromaMedian = 0.9;
  has(failures(songs), 'chroma, onset and balance');
  songs = fixtureSongs(); songs.chiptune.captures[0].similarity.real.chromaMedian = 0.5;
  has(failures(songs), 'similarity figures');
  // The onset margin of the gate: a count that differs from the document.
  songs = fixtureSongs(); songs.funk.captures[0] = capture({ quality: funkQuality(17) }, false);
  has(failures(songs), 'onset margin');
  songs = fixtureSongs(); songs.ambient.captures[0] = capture();
  has(failures(songs), 'onset margin');
  songs = fixtureSongs(); songs.chiptune.captures = [capture(), capture(), capture()];
  has(failures(songs), 'onset margin');
  songs = fixtureSongs(); songs.ambient.renders[0].presence = 0.9;
  has(failures(songs), 'presence rate');
  songs = fixtureSongs(); songs.chiptune.renders[1].presence = 0.78;
  has(failures(songs), 'presence rate');
  has(failures(fixtureSongs(), fixtureDoc.replace('chiptune 1.00', 'chiptune 0.78')), 'presence rate');
  songs = fixtureSongs(); songs.funk.repeatDifference = 0.01;
  has(failures(songs), 'reproducible');
  songs = fixtureSongs(); songs.chiptune.captures[0].quality.glitches = 1;
  has(failures(songs), 'glitch event');
  songs = fixtureSongs(); songs.ambient.renders[2].quality.glitches = 1;
  has(failures(songs), 'glitch event');
  songs = fixtureSongs(); songs.funk.renders[0].quality.glitches = 30;
  has(failures(songs), 'glitch event');
  songs = fixtureSongs(); songs.funk.captures[0].quality.statuses.glitches = 'WARN';
  has(failures(songs), 'glitch event');
  has(failures(fixtureSongs(), fixtureDoc.replace('16 to 17 glitch', '2 to 3 glitch')), 'glitch event');
  songs = fixtureSongs(); songs.ambient.captures[2].quality.dropouts = undefined;
  has(failures(songs), 'quality gate');
  songs = fixtureSongs(); songs.ambient.captures[1].quality.statuses.clipping = 'FAIL';
  has(failures(songs), 'quality gate');
  songs = fixtureSongs(); songs.ambient.captures[0].quality.statuses.pitchStability = 'SKIP';
  has(failures(songs), 'pitch stability');
  songs = fixtureSongs(); songs.chiptune.captures[0].quality.statuses.pitchStability = 'PASS';
  has(failures(songs), 'pitch stability');
  songs = fixtureSongs(); songs.chiptune.captures[0].quality.statuses.dynamics = 'PASS';
  has(failures(songs), 'dynamics');
  songs = fixtureSongs(); songs.funk.captures[0].quality.statuses.dynamics = 'WARN';
  has(failures(songs), 'follows the rule');
  songs = fixtureSongs(); songs.funk.renders[0].quality.rms = -31;
  has(failures(songs), 'follows the rule');
  songs = fixtureSongs(); songs.chiptune.captures[0].quality.sectionRange = 3.5;
  has(failures(songs), 'dynamics');
  has(failures(fixtureSongs(), fixtureDoc.replace('section range below 3 dB', 'section range below 0 dB')), 'dynamics');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-17, -16, -15.8] }), 'started together');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), muted: [-21.8, -21.6, -21.8] }), 'repeats to 0.05 dB');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), both: [-21.8, -14, -18] }), 'repeats to 0.05 dB');
  has(failures(fixtureSongs(), fixtureDoc.replace('| funk | capture | FAIL', '| funk | capture | WARN')), 'quality table');
  songs = fixtureSongs(); songs.chiptune.renders[0].quality.statuses.clipping = 'FAIL';
  has(failures(songs), 'quality table');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-17, -17, -17] }), 'started together');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-15.82, -15.7, -15.82] }), 'started together');
});
