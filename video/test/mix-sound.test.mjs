// SPEC.md section 8.2: the mix plan and the transition primitive of lib/mix.mjs, and check 24 with broken inputs.
import test from "node:test";
import assert from "node:assert/strict";
import { composeMix, frameEnvelope, planAudio, transitions, MAX_GAP_SECONDS, MIN_GAP_SECONDS, RATE } from "../lib/mix.mjs";
import { boundaries, checkPlan, checkSamples, checkTransitions, endError, startError, transitionTable } from "../lib/transitions.mjs";
import { gameGrid, gridLines, meterSeconds, takeEnd } from "../lib/tunes.mjs";

const grid = (name, beat, bar, origin = 0.02) => [{ name, from: 0, origin, beat, bar }];
const beds = {
  a: { file: "a", grid: grid("a", 0.5, 2), tempo: 120 },
  b: { file: "b", grid: grid("b", 0.44, 1.76), tempo: 136 },
  sting: { file: "sting", grid: grid("sting", 0.48, 1.92), startBar: 1, bars: 1 },
};
const shots = { game: { directory: "/game", info: { audioOffsetSeconds: 5, marks: { play: { first: 100, count: 400 } }, frames: 600 }, grid: grid("game", 0.4, 1.6, 5.01) } };
const scene = (id, start, frames, layout, audio, extra = {}) => ({ id, start, frames, layout, audio, beats: [], ...extra });
const compiled = { cut: "full", fps: 50, frames: 1500, scenes: [
  scene("T", 0, 300, "title", [{ bed: "sting" }, { bed: "a" }]),
  scene("S", 300, 300, "split", { bed: "a", restart: false }),
  scene("C", 600, 300, "chapter", [{ bed: "sting" }, { at: 0, bed: "b" }], { card: true }),
  scene("G", 900, 300, "bleed", { source: "game", shot: "game", mark: "play" }),
  scene("E", 1200, 300, "bleed", { bed: "a" }),
] };

/** A steady tone per tune, so that anything added to it can be told apart. */
const tone = (frequency) => {
  const samples = new Float32Array(RATE * 2 * 60);
  for (let n = 0; n < samples.length / 2; n += 1) samples[n * 2] = samples[n * 2 + 1] = 0.3 * Math.sin(2 * Math.PI * frequency * n / RATE);
  return samples;
};
const tones = { a: tone(330), b: tone(392), sting: tone(262), "/game/sound.wav": tone(294) };
const load = (file) => tones[file];
const plan = planAudio(compiled, { shots, beds });
const mix = composeMix(plan, { load });
const sampleOf = (seconds) => Math.round(seconds * RATE);

test("one tune at a time: beds carry on, a sting stands alone, locked sound keeps its place", () => {
  assert.deepEqual(plan.cues.map((cue) => [cue.scene, cue.tune]), [["T", "sting"], ["T", "a"], ["C", "sting"], ["C", "b"], ["G", "game"], ["E", "a"]]);
  plan.cues.slice(1).forEach((cue, i) => {
    const gap = cue.start - plan.cues[i].end;
    assert.ok(gap >= MIN_GAP_SECONDS - 1e-4 && gap <= MAX_GAP_SECONDS + 1e-4, `gap ${gap} in front of ${cue.tune}`);
  });
  for (const cue of plan.cues.filter((entry) => !entry.lock)) assert.ok(startError(cue) < 0.001, `${cue.tune} starts on a bar`);
  for (const cue of plan.cues.slice(0, -1)) assert.ok(endError(cue) < 0.001, `${cue.tune} ends on a beat`);
  // The sting is the second bar of its file and one bar long.
  assert.ok(Math.abs(plan.cues[0].offset - 1.94) < 1e-6);
  assert.ok(Math.abs(plan.cues[0].end - 1.92) < 1e-4);
  // Recorded sound starts with its picture: frame 100 of the recording at 18 s, and ends before its picture does.
  const game = plan.cues[4];
  assert.equal(game.start, 18);
  assert.ok(Math.abs(game.offset - (5 + 100 / 50.12454)) < 1e-4);
  assert.ok(game.end <= 24 + 1e-4);
});

test("the transition primitive ends on a beat, leaves a short gap and starts on a bar", () => {
  const out = { grid: beds.a.grid, offset: 0.02, tune: "a" };
  const [best] = transitions(out, 0, { at: 6.2, grid: beds.b.grid, offset: 0.02 });
  assert.ok(Math.abs((best.end - 0) % 0.5) < 1e-9 && Math.abs(best.end - 6) < 1e-9);
  assert.ok(Math.abs(best.start - best.end - 0.08) < 1e-9);
  const locked = transitions(out, 0, { at: 6, grid: shots.game.grid, lock: { at: 6, offset: 7 } });
  assert.ok(locked.length > 0);
  for (const { end, start } of locked) {
    assert.equal(start, 6);
    assert.ok(end <= 6 && 6 - end <= 0.4);
  }
  // Recorded sound does not play on after its picture.
  const leaving = transitions({ grid: shots.game.grid, lock: { at: 0, offset: 5.01 }, tune: "game" }, 0, { at: 6.1, grid: beds.b.grid, offset: 0.02 });
  assert.ok(leaving.length > 0 && leaving.every(({ end }) => end <= 6.1));
});

test("composeMix refuses overlapping tunes and a source that ends too early", () => {
  const overlap = structuredClone(plan);
  overlap.cues[1].start = overlap.cues[0].end - 0.5;
  assert.throws(() => composeMix(overlap, { load }), /two tunes at once/);
  assert.throws(() => composeMix(plan, { load: () => new Float32Array(RATE) }), /does not cover/);
  assert.equal(mix.length, 30 * RATE * 2);
  assert.equal(mix[0], 0);
  assert.equal(mix.at(-1), 0);
});

test("planAudio rejects incomplete audio entries", () => {
  const one = (audio) => ({ ...compiled, frames: 100, scenes: [scene("X", 0, 100, "split", audio)] });
  assert.throws(() => planAudio(one(undefined), { shots, beds }), /no audio/);
  assert.throws(() => planAudio(one([{ at: 5, bed: "a" }]), { shots, beds }), /must start at frame 0/);
  assert.throws(() => planAudio(one({ bed: "none" }), { shots, beds }), /no bed none/);
  assert.throws(() => planAudio(one({ source: "silence", shot: "game" }), { shots, beds }), /unknown audio source/);
});

test("check 24 passes the planned mix and lists every boundary", () => {
  assert.deepEqual(checkTransitions(plan, mix, load), []);
  const rows = boundaries(plan);
  assert.equal(rows.filter((row) => !row.continues).length, plan.cues.length);
  assert.deepEqual(rows.filter((row) => row.continues).map((row) => row.scene), ["S"]);
  assert.equal(transitionTable(plan, mix).length, rows.length + 2);
});

test("check 24 fails a plan with overlap, off-beat changes, long gaps, lost sync or an undeclared card", () => {
  const broken = (change) => {
    const copy = structuredClone(plan);
    change(copy.cues);
    return checkPlan(copy).join("\n");
  };
  assert.match(broken((cues) => { cues[1].start -= 0.5; }), /two tunes are audible at once/);
  assert.match(broken((cues) => { cues[1].end -= 0.1; }), /does not end on a beat/);
  assert.match(broken((cues) => { cues[3].offset += 0.3; }), /does not start on a bar/);
  assert.match(broken((cues) => { cues[3].start += 0.5; }), /without music/);
  assert.doesNotMatch(broken((cues) => { cues[4].offset += 0.07; }), /out of step/);
  assert.match(broken((cues) => { cues[4].offset += 0.09; }), /0\.090 s out of step/);
  assert.match(broken((cues) => { cues[4].start += 0.09; cues[4].offset += 0.09; }), /out of step/);
  assert.match(broken((cues) => { cues[4].end = cues[4].until + 0.09; }), /out of step/);
  assert.match(broken((cues) => { cues.splice(2, 1); }), /C: the chapter card has no declared transition/);
  assert.match(broken((cues) => { cues.splice(0, 2); }), /T: the title screen has no declared transition/);
});

test("check 24 fails samples with a second tune, sound in a gap, a click or a level jump", () => {
  const broken = (change) => {
    const copy = mix.slice();
    change(copy);
    return checkSamples(plan, copy, load).join("\n");
  };
  const cue = plan.cues[3];
  assert.match(broken((samples) => {
    for (let n = sampleOf(cue.start + 1); n < sampleOf(cue.start + 2); n += 1) samples[n * 2] += 0.5 * tones.a[n * 2];
  }), /two tunes at once/);
  assert.match(broken((samples) => { samples[sampleOf(plan.cues[2].end + 0.04) * 2] = 0.2; }), /sound in the gap/);
  assert.match(broken((samples) => { samples.fill(0, sampleOf(cue.start + 1) * 2, sampleOf(cue.start + 1.6) * 2); }), /silent for 0\.60 s/);
  assert.match(broken((samples) => { samples[sampleOf(cue.start) * 2] = 0.5; }), /click at a boundary/);
  assert.match(broken((samples) => { samples[(sampleOf(cue.end) - 1) * 2] = -0.5; }), /click at a boundary/);
  assert.match(broken((samples) => {
    for (let n = sampleOf(cue.start) * 2; n < sampleOf(cue.end) * 2; n += 1) samples[n] *= 0.3;
  }), /short-term level jumps/);
});

test("grids: metres, the sections of the game and no line shared between two songs", () => {
  assert.deepEqual(meterSeconds(120), { beat: 0.5, bar: 2 });
  assert.deepEqual(meterSeconds(120, "12/8"), { beat: 0.75, bar: 3 });
  assert.deepEqual(meterSeconds(120, "7/8"), { beat: 0.25, bar: 1.75 });
  const sections = gameGrid({ audioOffsetSeconds: 5, transitions: [{ state: "title", frame: 0 }, { state: "play", frame: 345 }, { state: "bossDies", frame: 400 }] });
  assert.deepEqual(sections.map((entry) => entry.name), ["title", "flight"]);
  // A bar line starts each song; a cue of the song before it does not end there.
  assert.ok(gridLines(sections, sections[1].from, sections[1].from + 0.5, "bar").some((line) => Math.abs(line - sections[1].from) < 1e-9));
  const ways = transitions({ grid: sections, offset: sections[0].origin, tune: "game" }, 0, { at: sections[1].from - sections[0].origin, grid: beds.b.grid, offset: 0.02 });
  assert.ok(ways.length > 0 && ways.every(({ end }) => Math.abs(end + sections[0].origin - sections[1].from) > 0.001));
});

test("frame envelope is one normalized RMS value per video frame", () => {
  const samples = new Float32Array(RATE * 2 / 50 * 3);
  samples.fill(0.25, RATE * 2 / 50, RATE * 2 / 50 * 2);
  samples.fill(0.5, RATE * 2 / 50 * 2);
  assert.deepEqual(frameEnvelope(samples, 3, 50), [0, 0.5, 1]);
  assert.deepEqual(frameEnvelope(new Float32Array(samples.length), 3, 50), [0, 0, 0]);
});

test("no cue goes on past the end of a recorded take", () => {
  const rate = 1000;
  const samples = new Int16Array(rate * 10);
  samples.fill(3000, rate, rate * 4);
  samples.fill(3000, Math.round(rate * 4.1), rate * 6);
  // A click after the player stopped is not part of the take.
  samples.fill(3000, Math.round(rate * 6.2), Math.round(rate * 6.24));
  assert.ok(Math.abs(takeEnd({ samples, rate, channels: 1 }, 1) - 6) < 0.03);
  const take = [{ name: "take", from: 0, origin: 0, beat: 0.5, bar: 2, until: 5.6 }];
  const ways = transitions({ grid: take, offset: 0, tune: "take" }, 0, { at: 6, grid: beds.b.grid, offset: 0.02 });
  assert.ok(ways.length > 0 && ways.every(({ end }) => end <= 5.6));
});
