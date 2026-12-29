// What c64_sound op analyze can decide from recorded audio, against synthetic signals whose notes and times are known.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { line, midiName, synthesize } from "../helpers/sidSignals.mjs";
import { analyzePcmForTest } from "../../src/audio/record_and_analyze_audio.js";

const score = (voices, tempo, length) => ({
  sidsource: "1.7", title: "T", tempo, mode: "PAL",
  voices: voices.map((notes, k) => ({ id: k + 1, waveform: "pulse", patterns: { a: { length, groove: notes.map(midiName).join(" ") } } })),
  timeline: [{ bars: 2, layers: Object.fromEntries(voices.map((_, k) => [`v${k + 1}`, "a"])) }],
});
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72];

knowledgeTest(["SWV-297"], "analyze judges the pitch of one voice, and leaves a chord undecided whose notes are each right", async () => {
  const single = await analyzePcmForTest(synthesize(line(SCALE, 0.25), 2), 44100, score([SCALE], 120, 0.5));
  assert.equal(single.analysis.pitch.verdict, "match");
  const wrong = await analyzePcmForTest(synthesize(line(SCALE.map((midi) => midi + 6), 0.25), 2), 44100, score([[60]], 120, 4));
  assert.equal(wrong.analysis.pitch.verdict, "other_notes");
  const chord = [57, 60, 64];
  const pcm = chord.map((midi) => ({ midi, wave: "pulse" }));
  const mix = await analyzePcmForTest(synthesize(pcm, 0.6), 44100, score(chord.map((midi) => [midi]), 60, 4));
  assert.equal(mix.analysis.pitch.verdict, "undecided");
  // the documented way: one file per voice
  for (const [k, note] of pcm.entries()) {
    const stem = await analyzePcmForTest(synthesize([note], 0.6), 44100, score([[chord[k]]], 60, 4));
    assert.equal(stem.analysis.pitch.verdict, "match", midiName(chord[k]));
  }
});

knowledgeTest(["SWV-298"], "analyze gives a tempo with the score and only a note rate without it", async () => {
  const pcm = synthesize(line([...SCALE, ...SCALE], 0.25), 4);
  const scored = await analyzePcmForTest(pcm, 44100, score([SCALE], 120, 0.5));
  assert.ok(Math.abs(scored.analysis.global_metrics.detected_bpm - 120) <= 3);
  const alone = await analyzePcmForTest(pcm, 44100);
  assert.equal(alone.analysis.global_metrics.detected_bpm, null);
  assert.ok(Math.abs(alone.analysis.tempo.notes_per_minute - 240) <= 8);
});
