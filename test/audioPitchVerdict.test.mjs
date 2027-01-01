import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { analyzePcmForTest } from "../src/audio/record_and_analyze_audio.js";
import { createLogger } from "./meta/helpers.mjs";
import { isBeatingCluster } from "../src/audio/singlePitch.js";
import { line, midiHz, midiName, synthesize } from "./helpers/sidSignals.mjs";

const RATE = 44100;
const WAVES = ["tri", "saw", "pulse", "thin"];

/** One held step per entry; `voices` is a list of MIDI number lists. */
function score(voices, { tempo = 60, length = 4 } = {}) {
  return {
    sidsource: "1.7", title: "T", tempo, mode: "PAL",
    instruments: { i: { waveform: "pulse", adsr: [0, 0, 15, 0] } },
    voices: voices.map((notes, k) => ({ id: k + 1, instrument: "i", patterns: { a: { length, groove: notes.map(midiName).join(" ") } } })),
    timeline: [{ bars: Math.max(1, Math.ceil((voices[0].length * length) / 4)), layers: Object.fromEntries(voices.map((_, k) => [`v${k + 1}`, "a"])) }],
  };
}

async function analyze(pcm, expected) {
  const result = await analyzePcmForTest(pcm, RATE, expected);
  const reply = await toolRegistry.invoke("c64_sound", { op: "analyze", request: "does it sound right?" }, {
    client: { recordAndAnalyzeAudio: async () => result }, platform: { id: "c64u", features: [], limitedFeatures: [] },
    rag: {}, logger: createLogger(), setPlatform() {},
  });
  return { ...result.analysis, message: reply.content[0].text, notes: result.analysis.voices[0].detected_notes };
}

/** No fault is reported, and every pitch that is reported was played. */
function assertNoFalseFault(result, played, label) {
  assert.ok(!/significant pitch deviation|No audio was detected|some pitch variation|not in the score/.test(result.message), `${label}: ${result.message}`);
  const names = new Set(played.map(midiName));
  assert.deepEqual(result.notes.filter((note) => note.note && !names.has(note.note)), [], `${label} reported a note that nobody played`);
}

test("single notes are named with the right octave in every waveform, loud and quiet", async () => {
  for (const [k, midi] of [36, 40, 45, 52, 60, 69, 76, 84, 96].entries()) {
    for (const level of [0.03, 0.3]) {
      const wave = WAVES[(k + (level > 0.1 ? 1 : 0)) % 4];
      const result = await analyze(synthesize([{ midi, wave, level }], 0.4), score([[midi]]));
      const label = `${wave} ${midiName(midi)} at ${level}`;
      assertNoFalseFault(result, [midi], label);
      assert.equal(result.pitch.verdict, "match", label);
      assert.ok(result.notes.some((note) => note.note === midiName(midi)), label);
      assert.ok(result.global_metrics.average_pitch_deviation < 5, label);
    }
  }
});

test("a vibrato around the right pitch is in tune", async () => {
  for (const [wave, midi] of [["tri", 48], ["pulse", 60], ["saw", 84]]) {
    const result = await analyze(synthesize([{ midi, wave, level: 0.3, vibrato: { cents: 35, rate: 5.5 } }], 0.8), score([[midi]]));
    assert.equal(result.pitch.verdict, "match", `${wave} ${midiName(midi)}: ${result.message}`);
  }
});

for (const quieter of [0.3, 0.12]) {
  test(`two voices never give a false fault or a note that nobody played (all intervals, levels 0.3 and ${quieter})`, async () => {
    for (let interval = 1; interval <= 12; interval += 1) {
      const root = [36, 48, 57, 69][interval % 4];
      const waves = [WAVES[interval % 4], WAVES[(interval * 3 + 1) % 4]];
      const played = [root, root + interval];
      const pcm = synthesize([{ midi: root, wave: waves[0], level: 0.3 }, { midi: root + interval, wave: waves[1], level: quieter }], 0.5);
      assertNoFalseFault(await analyze(pcm, quieter === 0.3 ? score(played.map((midi) => [midi])) : undefined), played, `${played.map(midiName)} ${waves}`);
    }
  });
}

test("chords of three voices with different waveforms, envelopes and levels never give a false fault", async () => {
  let k = 0;
  for (const root of [45, 57, 60, 64]) {
    for (const shape of [[0, 4, 7], [0, 3, 7], [-12, 4, 7], [0, 5, 9]]) {
      k += 1;
      const played = shape.map((offset) => root + offset);
      const pcm = synthesize(played.map((midi, j) => ({ midi, wave: WAVES[(k + j) % 4], level: k % 2 ? 0.25 : 0.03, sustain: [1, 0.6, 0.3][(k + j) % 3] })), 0.5);
      assertNoFalseFault(await analyze(pcm, k % 3 ? score(played.map((midi) => [midi])) : undefined), played, String(played.map(midiName)));
    }
  }
});

test("a held chord is reported as undecided with the reason and a way to check it", async () => {
  for (const played of [[60, 64, 67], [57, 60, 64]]) {
    const pcm = synthesize(played.map((midi) => ({ midi, wave: "pulse" })), 1);
    for (const expected of [undefined, score(played.map((midi) => [midi]))]) {
      const result = await analyze(pcm, expected);
      assert.equal(result.pitch.verdict, "undecided");
      assert.equal(result.global_metrics.average_pitch_deviation, null);
      assert.match(result.message, /no verdict on the pitch: .*several voices/);
      assert.match(result.message, /stems/);
    }
  }
});

test("without a verdict the result has at most 12 notes and says how many were found", async () => {
  const chords = Array.from({ length: 20 }, (_, k) => [60, 64, 67].map((midi) => ({ midi: midi + [0, 5, 2, 7][k % 4], start: k * 0.3, length: 0.2, wave: "pulse" }))).flat();
  const long = await analyze(synthesize(chords, 6));
  assert.equal(long.pitch.verdict, "undecided");
  assert.equal(long.notes.length, 12);
  assert.ok(long.voices[0].notes_total > 12, `${long.voices[0].notes_total}`);
  assert.ok(long.message.includes(`12 of ${long.voices[0].notes_total} uncertain notes listed`), long.message);
});

test("noise is sound without a pitch, and only silence is reported as no audio", async () => {
  const noise = await analyze(synthesize([{ wave: "noise", level: 0.1 }], 0.6));
  assert.equal(noise.pitch.verdict, "undecided");
  const chance = noise.voices[0].detected_notes;
  assert.ok(chance.length <= 12 && chance.every((note) => note.uncertain === true), "without a verdict: few notes, all uncertain");
  assert.ok(!/No audio was detected/.test(noise.message));
  for (const level of [0, 0.002]) {
    const silence = await analyze(synthesize([{ midi: 60, level }], 0.6));
    assert.equal(silence.pitch.verdict, "silent");
    assert.match(silence.message, /No audio was detected/);
  }
});

test("a single voice that plays other notes than the score is still a fault", async () => {
  const written = [48, 52, 55, 60, 64, 67];
  for (const [k, shift] of [1, -1, 6].entries()) {
    const pcm = synthesize(line(written.map((midi) => midi + shift), 0.25, { wave: WAVES[k] }), 1.5);
    const result = await analyze(pcm, score([written], { tempo: 120, length: 0.5 }));
    assert.equal(result.pitch.verdict, "other_notes", `${shift}: ${result.message}`);
    assert.ok(result.pitch.not_in_score.length > 0);
    assert.match(result.message, /significant pitch deviation/);
  }
});

test("a voice that is out of tune by a third of a semitone is reported", async () => {
  const pcm = synthesize(line([48.35, 52.35, 55.35, 60.35], 0.4, { wave: "saw" }), 1.6);
  const result = await analyze(pcm, score([[48, 52, 55, 60]], { tempo: 150, length: 1 }));
  assert.equal(result.pitch.verdict, "off_tune", result.message);
});

test("a single voice with a third of its notes outside the score is reported as partly wrong", async () => {
  const pcm = synthesize(line([48, 54, 55, 60, 66, 67], 0.25, { wave: "saw" }), 1.5);
  const result = await analyze(pcm, score([[48, 52, 55, 60, 64, 67]], { tempo: 120, length: 0.5 }));
  assert.equal(result.pitch.verdict, "partly", result.message);
  assert.deepEqual(result.pitch.not_in_score, ["F#3", "F#4"]);
  assert.match(result.message, /Some measured pitches are not in the score \(F#3, F#4\)/);
});

test("two close notes beat, one note and a repeated note do not", () => {
  const seconds = 1.2;
  for (const midi of [48, 60, 69]) {
    const between = midiHz(midi + 0.5);
    const cluster = synthesize([{ midi, wave: "tri" }, { midi: midi + 1, wave: "tri" }], seconds);
    assert.equal(isBeatingCluster(cluster, 0, cluster.length, RATE, between), true, `${midi}: two notes`);
    const single = synthesize([{ midi, wave: "tri" }], seconds);
    assert.equal(isBeatingCluster(single, 0, single.length, RATE, midiHz(midi)), false, `${midi}: one note`);
    // The oscillator of the SID runs on between two notes, so only the level changes.
    const repeated = single.map((value, i) => ((i / RATE) % 0.12 < 0.084 ? value : value * 0.05));
    assert.equal(isBeatingCluster(repeated, 0, repeated.length, RATE, midiHz(midi)), false, `${midi}: a repeated note`);
  }
});

test("a note repeated with a restarted oscillator never gives a false fault", async () => {
  for (const midi of [48, 60, 69]) {
    for (const step of [0.12, 0.25]) {
      const pcm = synthesize(line(Array(10).fill(midi), step, { wave: "tri", gate: 0.7 }), 10 * step);
      const result = await analyze(pcm, score([Array(10).fill(midi)], { tempo: 60 / step, length: 1 }));
      assert.ok(["match", "undecided"].includes(result.pitch.verdict), `${midi} every ${step} s: ${result.message}`);
      const names = result.notes.map((note) => note.note).filter(Boolean);
      assert.ok(names.every((name) => name === midiName(midi)), `${midi} every ${step} s: ${names}`);
    }
  }
});

test("analyze, record_analyze and pipeline refuse a reference score that cannot be read", async () => {
  const touched = [];
  const client = new Proxy({}, { get: (_, name) => (name === "then" ? undefined : async () => { touched.push(name); return {}; }) });
  const ctx = { client, platform: { id: "c64u", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} };
  for (const args of [
    { op: "analyze", request: "does it sound right?" },
    { op: "record_analyze", durationSeconds: 1 },
    { op: "pipeline", sidsource: JSON.stringify(score([[60]])) },
  ]) {
    const reply = await toolRegistry.invoke("c64_sound", { ...args, expectedSidSource: "}{" }, ctx);
    assert.equal(reply.isError, true, `${args.op}: ${reply.content[0].text}`);
    assert.match(reply.content[0].text, /expectedSidSource cannot be read/, args.op);
  }
  assert.deepEqual(touched, [], "nothing was recorded or played");
});
