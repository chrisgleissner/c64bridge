import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { analyzePcmForTest } from "../src/audio/record_and_analyze_audio.js";
import { createLogger } from "./meta/helpers.mjs";
import { line, midiName, synthesize } from "./helpers/sidSignals.mjs";

const RATE = 44100;
const MELODY = [60, 64, 67, 72, 67, 64, 62, 65, 69, 65, 62, 59, 60, 62, 64, 67];
const BASS = [36, 43, 41, 43];
const LENGTHS = [["quarter", 1], ["eighth", 0.5], ["sixteenth", 0.25]];

function score(tempo, length, voices) {
  return {
    sidwave: "1.7", title: "T", tempo, mode: "PAL",
    instruments: { i: { waveform: "pulse", adsr: [0, 0, 15, 0] } },
    voices: voices.map((groove, k) => ({ id: k + 1, instrument: "i", patterns: { a: { length, groove } } })),
    timeline: [{ bars: 4, layers: Object.fromEntries(voices.map((_, k) => [`v${k + 1}`, "a"])) }],
  };
}
const melodyScore = (tempo, length) => score(tempo, length, [MELODY.map(midiName).join(" ")]);

async function analyze(pcm, expected) {
  const result = await analyzePcmForTest(pcm, RATE, expected);
  const reply = await toolRegistry.invoke("c64_sound", { op: "analyze", request: "does it sound right?" }, {
    client: { recordAndAnalyzeAudio: async () => result }, platform: { id: "c64u", features: [], limitedFeatures: [] },
    rag: {}, logger: createLogger(), setPlatform() {},
  });
  return { ...result.analysis, message: reply.content[0].text };
}

/** Plays the melody at `tempo`; the recording starts `skip` seconds into the song. */
function play(tempo, length, { seconds = 3, skip = 0, ...options } = {}) {
  const step = (60 / tempo) * length;
  const count = Math.ceil((seconds + skip) / step);
  return synthesize(line(Array.from({ length: count }, (_, i) => MELODY[i % 16]), step, { wave: "pulse", ...options }), seconds + skip).subarray(Math.round(skip * RATE));
}

for (const [name, length] of LENGTHS) {
  test(`with the score, ${name} notes give the score's tempo at 80, 120 and 165 BPM`, async () => {
    for (const tempo of [80, 120, 165]) {
      const result = await analyze(play(tempo, length, { seconds: length === 1 ? 5 : 3, skip: tempo === 120 ? 1.3 : 0 }), melodyScore(tempo, length));
      assert.ok(Math.abs(result.global_metrics.detected_bpm - tempo) <= 0.02 * tempo, `${tempo}: ${result.global_metrics.detected_bpm}`);
      assert.match(result.message, new RegExp(`Tempo: ${tempo} BPM, as in the score`));
    }
  });
}

test("repeated notes of one pitch have a tempo", async () => {
  const pcm = synthesize(line(Array(16).fill(57), 0.25, { wave: "tri", sustain: 0.4 }), 4);
  const result = await analyze(pcm, score(120, 0.5, [Array(16).fill("A3").join(" ")]));
  assert.ok(Math.abs(result.global_metrics.detected_bpm - 120) <= 3, String(result.global_metrics.detected_bpm));
});

test("a tune with a melody and a bass has the score's tempo", async () => {
  const rests = (midi) => `${midiName(midi)} -`;
  const expected = score(120, 0.5, [MELODY.map(midiName).join(" "), BASS.map(rests).join(" ")]);
  const pcm = synthesize([
    ...line(MELODY, 0.25, { wave: "pulse", sustain: 0.6 }),
    ...line(Array.from({ length: 16 }, (_, i) => (i % 2 ? null : BASS[(i / 2) % 4])), 0.25, { wave: "saw", level: 0.25 }),
  ], 4);
  const result = await analyze(pcm, expected);
  assert.ok(Math.abs(result.global_metrics.detected_bpm - 120) <= 3, `${result.global_metrics.detected_bpm} ${result.message}`);
});

test("a PAL score played once per NTSC frame is reported as faster than the score", async () => {
  // An uneven rhythm, so that no other speed fits.
  const steps = [2, 1, 1, 2, 2, 3, 1, 4, 1, 1, 2, 4];
  const groove = steps.map((n, i) => [midiName(MELODY[i]), ...Array(n - 1).fill("-")].join(" ")).join(" ");
  const speed = 59.826 / 50.125;
  let at = 0;
  const notes = steps.map((n, i) => {
    const start = at;
    at += (n * 0.25) / speed;
    return { start, length: 0.18, midi: MELODY[i], wave: "pulse" };
  });
  const result = await analyze(synthesize(notes, 5), score(120, 0.5, [groove]));
  assert.ok(Math.abs(result.global_metrics.detected_bpm - 120 * speed) <= 3, String(result.global_metrics.detected_bpm));
  assert.match(result.message, /19% faster than the score \(120 BPM\)/);
});

test("without a score the tool reports the note rate and claims no tempo", async () => {
  for (const [name, length] of LENGTHS) {
    const result = await analyze(play(120, length, { seconds: 4 }));
    assert.equal(result.global_metrics.detected_bpm, null, name);
    assert.ok(Math.abs(result.tempo.notes_per_minute - 120 / length) <= 0.04 * (120 / length), `${name}: ${result.tempo.notes_per_minute}`);
    assert.doesNotMatch(result.message, /Detected tempo/);
    assert.match(result.message, /BPM if they are quarter notes, .* if eighths/);
  }
});

test("noise has no tempo", async () => {
  const result = await analyze(synthesize([{ wave: "noise", level: 0.2 }], 3), melodyScore(120, 0.5));
  assert.equal(result.global_metrics.detected_bpm, null);
});
