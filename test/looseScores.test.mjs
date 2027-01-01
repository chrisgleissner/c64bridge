// What models write beside the SIDSource format, seen in benchmark runs, and the one thing that it can mean.
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidSource } from "sidsource";
import { barHint, readLoosely } from "../src/tools/sidsourceReading.js";

const score = ({ key = "", kit = "{ k: lib:kick, s: lib:snare }", lead = "waveform: pulse, adsr: [0, 7, 9, 4]", pattern, drums = "k A2 s A2 k E2 s E2" }) => `sidsource: 1.8
title: t
tempo: 120
${key}kit: ${kit}
instruments:
  lead: { ${lead} }
  flute: { waveform: tri, adsr: [0, 5, 9, 4] }
  strum: { waveform: pulse, adsr: [0, 5, 9, 4], wavetable: [{ note: chord, frames: 2 }] }
voices:
  - { id: 1, instrument: lead, patterns: { a: ${pattern} } }
  - { id: 2, instrument: strum, patterns: { b: { length: 0.5, groove: "${drums}" } } }
sections:
  s: { bars: 1, layers: { v1: a, v2: b } }
timeline: [s]
`;
const same = (loose, strict) => {
  const read = readLoosely(score(loose));
  assert.deepEqual(parseSidSource(read.text), parseSidSource(score(strict)));
  return read.notes;
};
const plain = { pattern: '{ length: 1, groove: "A4 C5 E5 -" }' };

test("[A:TOOL-996d] an instrument of a pattern counts for each of its notes, not for drums, rests and ties", () => {
  assert.throws(() => parseSidSource(score({ pattern: '{ length: 1, instrument: flute, groove: "A4 k ~ -" }' })), /instrument/);
  same({ pattern: '{ length: 1, instrument: flute, groove: "A4 k E5@strum -" }' }, { pattern: '{ length: 1, groove: "A4@flute k E5@strum -" }' });
  same({ pattern: '{ length: 1, instrument: flute, groove: "A4 ~ C5! -" }' }, { pattern: '{ length: 1, groove: "A4@flute ~ C5!@flute -" }' });
});

test("[A:TOOL-996d] chord names are chords with every instrument, E7 among them; without another chord E7 is the note", () => {
  same({ pattern: '{ length: 1, groove: "Am C Dm E7" }' }, { pattern: '{ length: 1, groove: "Am@arp C@arp Dm@arp E7@arp" }' });
  same({ pattern: '{ length: 1, groove: "Am@lead - F@arp -" }' }, { pattern: '{ length: 1, groove: "Am@arp - F@arp -" }' });
  same({ pattern: '{ length: 1, groove: "Am@strum - - -" }' }, { pattern: '{ length: 1, groove: "A3:m@strum - - -" }' });
  same({ pattern: '{ length: 1, groove: "E7 C4 E7 -" }' }, { pattern: '{ length: 1, groove: "E7 C4 E7 -" }' });
  assert.match(same({ pattern: '{ length: 1, groove: "Am@flute - - -" }' }, { pattern: '{ length: 1, groove: "A3:m@flute - - -" }' }).join(), /flute plays only the root/);
});

test("[A:TOOL-996d] pulse is the pulse width, as a share, in percent or in 4096ths", () => {
  const strict = { ...plain, lead: "waveform: pulse, adsr: [0, 7, 9, 4], pulse_width: 0.25" };
  for (const width of ["0.25", "25", "1024"]) same({ ...plain, lead: `waveform: pulse, adsr: [0, 7, 9, 4], pulse: ${width}` }, strict);
});

test("[A:TOOL-996d] a drum may be described in the kit, and may have the letter of a note", () => {
  const drum = "{ waveform: noise, adsr: [0, 8, 0, 2] }";
  const read = readLoosely(score({ ...plain, kit: `{ k: ${drum}, c: lib:snare }`, drums: "k A2 c A2 k E2 c! E2" }));
  const parsed = parseSidSource(read.text);
  assert.match(JSON.stringify(parsed.voices[1].patterns), /drum_k/);
  assert.match(read.text, /k A2 x A2 k E2 x! E2/);
  assert.match(read.text, /x: lib:snare/);
});

test("a score in the format is not touched, and a wrong bar is explained in words of the groove", () => {
  const text = score({ ...plain });
  assert.equal(readLoosely(text).text, text);
  const long = score({ ...plain, drums: "k A1 h A1 s E2 h A1 k E2 | k A1 h A1 s E2 h A1", kit: "{ k: lib:kick, s: lib:snare, h: lib:hat }" });
  let message;
  try { parseSidSource(long); } catch (error) { message = error.message; }
  assert.match(barHint(long, message), /this bar has 10 words and needs 8/);
});

test("[A:TOOL-996d] a chord that is named twice, as in Bm3:m, is that chord", () => {
  same({ pattern: '{ length: 1, groove: "Bm3:m - F#m3:m -" }' }, { pattern: '{ length: 1, groove: "B3:m - F#3:m -" }' });
});
