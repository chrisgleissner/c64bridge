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
const capture = (extra = {}) => ({ offsetMs: 245, startMs: 2000, presence: 0.8, similarity: { pass: true, real: { chromaMedian: 0.97, onset: 0.8 }, controls: { transposedSemitone: { chromaMedian: 0.08 }, shiftedHalfBar: { chromaMedian: 0.1, onset: 0.3 } } }, quality: quality(), ...extra });
const fixtureSongs = () => Object.fromEntries(['chiptune', 'funk', 'ambient'].map((st, i) => [st, {
  barMs: 2500, repeatDifference: 0.0003,
  renders: [0, 2000, 4000, 8000].map((delay, k) => ({ delay, presence: [0.78, 0.74, 0.97][i] + (k === 1 && i === 0 ? 0.08 : 0), quality: quality({ glitches: st === 'ambient' && (delay === 2000 || delay === 8000) ? 1 : 0 }) })),
  captures: [capture(), capture(), capture()],
}]));
const fixtureLevel = () => ({ both: [-21.8, -15.9, -18, -21.8, -17], synced: [-15.82, -15.82, -15.82], muted: [-21.8, -21.79, -21.8] });
const fixtureDoc = `
| song | source | verdict | bass vs mid (dB) | centroid (Hz) | RMS (dBFS) | crest (dB) | loudness range (dB) |
|---|---|---|---|---|---|---|---|
| chiptune | render | WARN | +8.5 | 480 | -20 | 11 | 2|
| chiptune | capture | WARN | 8.4 to 8.6 | 470 to 490 | -20.2 to -19.8 | 10.8 to 11.2 | 1.9 to 2.1|
| funk | render | WARN | 8.5 | 480 | -20 | 11 | 2|
| funk | capture | WARN | 8.4 to 8.6 | 470 to 490 | -20.2 to -19.8 | 10.8 to 11.2 | 1.9 to 2.1|
| ambient | render | WARN | 8.5 | 480 | -20 | 11 | 2|
| ambient | capture | WARN | 8.4 to 8.6 | 470 to 490 | -20.2 to -19.8 | 10.8 to 11.2 | 1.9 to 2.1|
Similarity: chroma median 0.95 to 0.99, onset correlation 0.72 to 0.89, +1 semitone chroma 0.04 to 0.12, half-bar chroma 0.02 to 0.28, half-bar onset 0.24 to 0.49. <!-- A:SWV-164 -->
Rates at delay 0: chiptune 0.78, funk 0.74, ambient 0.97. <!-- A:SWV-166 -->
Generated arrangements are flat: no two sections differ by 3 dB; ambient renderings at delays 2000 and 8000 had one glitch event. <!-- A:SWV-191 -->
`;
function failures(songs = fixtureSongs(), doc = fixtureDoc, level = fixtureLevel()) {
  const bad = [];
  checkAgainstDocument({ observe() {}, check(label, ok, detail, id) { if (!ok) bad.push(`${id}: ${label}`); } }, doc, songs, level);
  return bad;
}

test('checkAgainstDocument: a capture aligned one or two bars late agrees', () => {
  const songs = fixtureSongs(); songs.ambient.captures[2].offsetMs = 245 + 2500 + 20; songs.funk.captures[0].offsetMs = 245 + 5000 - 30;
  assert.deepEqual(failures(songs), []);
});

test('checkAgainstDocument: the fixture agrees with its document', () => {
  assert.deepEqual(failures(), []);
});

test('checkAgainstDocument: each contradiction fails the check of its claim', () => {
  const has = (bad, text) => assert.ok(bad.some((b) => b.includes(text)), `expected a failure about "${text}" in ${JSON.stringify(bad)}`);
  let songs = fixtureSongs(); songs.funk.captures[1].quality.centroid = 900;
  has(failures(songs), 'quality table');
  songs = fixtureSongs(); songs.chiptune.captures[0].similarity.pass = false;
  has(failures(songs), 'similarity gate');
  songs = fixtureSongs(); songs.chiptune.captures[0].similarity.real.chromaMedian = 0.5;
  has(failures(songs), 'similarity figures');
  songs = fixtureSongs(); songs.ambient.renders[0].presence = 0.9;
  has(failures(songs), 'presence rate');
  songs = fixtureSongs(); songs.funk.repeatDifference = 0.01;
  has(failures(songs), 'reproducible');
  songs = fixtureSongs(); songs.funk.captures[0].quality.glitches = 1;
  has(failures(songs), 'no glitch events');
  songs = fixtureSongs(); songs.funk.renders[1].quality.glitches = 1;
  has(failures(songs), 'document name');
  songs = fixtureSongs(); songs.ambient.captures[2].quality.dropouts = undefined;
  has(failures(songs), 'quality gate');
  songs = fixtureSongs(); songs.ambient.captures[2].offsetMs = 1500;
  has(failures(songs), 'whole number of bars');
  songs = fixtureSongs(); songs.ambient.captures[2].offsetMs = 245 + 2 * 2500 + 150;
  has(failures(songs), 'whole number of bars');
  songs = fixtureSongs(); songs.chiptune.captures[0].quality.statuses.dynamics = 'PASS';
  has(failures(songs), 'dynamics');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-17, -16, -15.8] }), 'started together');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), muted: [-21.8, -21.6, -21.8] }), 'repeats to 0.05 dB');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), both: [-21.8, -14, -18] }), 'repeats to 0.05 dB');
  has(failures(fixtureSongs(), fixtureDoc.replace('delay 0: chiptune 0.78', 'delay 0: chiptune 0.70')), 'presence rate');
  songs = fixtureSongs(); songs.funk.renders[0].quality.glitches = 1;
  has(failures(songs), 'no glitch events');
  has(failures(fixtureSongs(), fixtureDoc.replace('| funk | capture | WARN', '| funk | capture | PASS')), 'quality table');
  songs = fixtureSongs(); songs.funk.renders[0].quality.statuses.clipping = 'FAIL';
  has(failures(songs), 'quality table');
  songs = fixtureSongs(); songs.ambient.captures[1].quality.statuses.glitches = 'FAIL';
  has(failures(songs), 'quality gate');
  songs = fixtureSongs(); songs.funk.captures[0].quality.sectionRange = 3.5;
  has(failures(songs), 'dynamics');
  has(failures(fixtureSongs(), fixtureDoc.replace('differ by 3 dB', 'differ by 0 dB')), 'dynamics');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-17, -17, -17] }), 'started together');
  has(failures(fixtureSongs(), fixtureDoc, { ...fixtureLevel(), synced: [-15.82, -15.7, -15.82] }), 'started together');
  songs = fixtureSongs(); songs.chiptune.renders[1].presence = 0.78;
  has(failures(songs), 'other delays differ');
});
