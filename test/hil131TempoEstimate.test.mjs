import test from "#test/runner";
import assert from "#test/assert";
import { analyzePcmForTest } from "../src/audio/record_and_analyze_audio.js";

const RATE = 44100;

/** Square wave that steps through `notes` (Hz), each held for `stepSeconds`, for `seconds`. */
function steppedSquare(notes, stepSeconds, seconds) {
  const out = new Float32Array(Math.round(RATE * seconds));
  let phase = 0;
  for (let i = 0; i < out.length; i += 1) {
    const hz = notes[Math.floor(i / RATE / stepSeconds) % notes.length];
    phase = (phase + hz / RATE) % 1;
    out[i] = phase < 0.5 ? 0.4 : -0.4;
  }
  return out;
}

test("HIL131-6 a chip arpeggio does not produce a tempo of thousands of BPM", async () => {
  // C major arpeggio, one note every 3 PAL frames (60 ms), as SIDSOURCE 1.1 chip_arp instruments play it.
  const result = await analyzePcmForTest(steppedSquare([261.63, 329.63, 392.0], 0.06, 3), RATE);
  const bpm = result.analysis.global_metrics.detected_bpm;
  assert.ok(bpm === null || (bpm >= 30 && bpm <= 300), `detected_bpm ${bpm}`);
});

test("HIL131-6 a melody with one note per beat at 120 BPM reports 120 notes per minute, and 120 BPM with its score", async () => {
  const melody = steppedSquare([261.63, 293.66, 329.63, 349.23, 392.0, 440.0], 0.5, 6);
  const alone = await analyzePcmForTest(melody, RATE);
  assert.equal(alone.analysis.global_metrics.detected_bpm, null, "the audio does not show which note length is one beat");
  assert.ok(Math.abs(alone.analysis.tempo.notes_per_minute - 120) <= 3, `notes_per_minute ${alone.analysis.tempo.notes_per_minute}`);
  const scored = await analyzePcmForTest(melody, RATE, {
    sidsource: "1.7", tempo: 120, mode: "PAL",
    voices: [{ id: 1, waveform: "pulse", patterns: { a: { length: 1, groove: "C4 D4 E4 F4 G4 A4" } } }],
    timeline: [{ bars: 2, layers: { v1: "a" } }],
  });
  const bpm = scored.analysis.global_metrics.detected_bpm;
  assert.ok(bpm !== null && Math.abs(bpm - 120) <= 3, `detected_bpm ${bpm}`);
});
