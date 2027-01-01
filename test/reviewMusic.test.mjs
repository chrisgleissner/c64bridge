import test from "#test/runner";
import assert from "#test/assert";
import { musicOf, musicText } from "../src/testing/review/music.js";

const CLOCK = 985_248;
const FRAME = 19_656;
const register = (semitone) => Math.round((440 * 2 ** ((semitone - 57) / 12) * 0x1000000) / CLOCK);
/** The program starts after the boot. */
const TOP = 2_300_000;
const A_MINOR = [33, 35, 36, 38, 40, 41, 43, 45];

/** The SID log of a player that runs once per frame. `notes`: [voice, second, seconds, semitones or "noise"]; several semitones alternate by frame. */
function replay(notes, seconds) {
  const events = [];
  const write = (cycle, reg, value) => events.push([cycle, reg, value]);
  for (const [voice, at, length, what] of notes) {
    const start = Math.ceil((at * CLOCK) / FRAME) * FRAME;
    const frames = Math.round((length * CLOCK) / FRAME);
    const base = voice * 7;
    for (let frame = 0; frame < frames; frame += 1) {
      const frequency = what === "noise" ? 0x3000 : register(what[frame % what.length]);
      write(start + frame * FRAME, base, frequency & 0xff);
      write(start + frame * FRAME + 4, base + 1, frequency >> 8);
      if (frame === 0) write(start + 8, base + 4, what === "noise" ? 0x81 : 0x21);
    }
    write(start + frames * FRAME, base + 4, what === "noise" ? 0x80 : 0x20);
  }
  for (const event of events) event[0] += TOP;
  events.sort((left, right) => left[0] - right[0]);
  return {
    frameCycles: FRAME, top: TOP, last: TOP + seconds * CLOCK,
    sid: { count: events.length, full: false, cycle: events.map(([cycle]) => cycle), register: events.map(([, reg]) => reg), value: events.map(([, , value]) => value) },
  };
}

/** Bass on every second step, a drum on every fourth, an arpeggio on every eighth; the bass repeats only after `period` steps. */
function tune(step, steps, period = steps) {
  const notes = [];
  for (let at = 0; at < steps; at += 1) {
    const place = at % period;
    if (at % 2 === 0) notes.push([0, at * step, step * 1.5, [A_MINOR[Math.floor(Math.abs(Math.sin(place + 1)) * 8)]]]);
    if (at % 4 === 0) notes.push([1, at * step, step * 2, "noise"]);
    if (at % 8 === 0) notes.push([2, at * step, step * 6, [57, 60, 64]]);
  }
  return notes;
}

test("[A:SWV-311] music: tempo, key, the notes of each voice and no repeat", () => {
  const music = musicOf(replay(tune(0.12, 160), 20), CLOCK);
  // The smallest distance is two sixteenths, and an eighth at 125 BPM says the same.
  assert.ok(Math.abs(music.grid.step - 0.24) < 0.0005, String(music.grid.step));
  assert.ok(music.grid.share > 0.98, String(music.grid.share));
  assert.equal(music.repeat, undefined);
  const text = musicText(music);
  assert.match(text, /62\.5 BPM in sixteenths, 125\.0 in eighths/);
  assert.match(text, /100% of the pitches in C major \/ A minor;/);
  assert.match(text, /^Music: first note at 0\.0 s/);
  assert.match(text, /no repeat seen/);
  assert.match(text, /voice 1: 80 pitched A2 to A3; voice 2: 40 with noise; voice 3: 20 arpeggios\./);
});

test("music: a step that is no whole number of frames is found when the shortest distances are rounded down", () => {
  // 116 BPM: a sixteenth lasts 6.48 frames, so that its notes lie 6 or 7 frames apart.
  const step = 15 / 116;
  const notes = [];
  for (let at = 0; at < 180; at += 1) {
    if ([0, 2, 3, 4, 6, 7].includes(at % 8)) notes.push([0, at * step, step, [A_MINOR[(at * 5) % 8]]]);
    if (at % 4 === 2 || at % 16 === 13) notes.push([1, at * step, step, "noise"]);
  }
  const music = musicOf(replay(notes, 24), CLOCK);
  assert.ok(music.grid && Math.abs(music.grid.step - step) < 0.001, JSON.stringify(music.grid));
});

test("music: the step is found when most notes last two steps and few last one", () => {
  // 132 BPM: a sixteenth lasts 5.70 frames; seen as "no even grid" in a tune of eighths with a few sixteenths.
  const step = 15 / 132, notes = [];
  for (let at = 0; at < 340; at += 1) {
    if (at % 2 === 0 || at % 16 === 5) notes.push([0, at * step, step, [A_MINOR[(at * 5) % 8]]]);
  }
  const music = musicOf(replay(notes, 40), CLOCK);
  assert.ok(music.grid && Math.abs(music.grid.step - step) < 0.001, JSON.stringify(music.grid));
});

test("music: a tune that starts again is seen, with its length", () => {
  const music = musicOf(replay(tune(0.12, 240, 96), 29), CLOCK);
  assert.ok(Math.abs(music.repeat - 96 * 0.12) < 0.03, String(music.repeat));
});

test("music: notes beside the beat and outside the key are counted", () => {
  const notes = tune(0.12, 160).map(([voice, at, length, what], index) => [voice, index % 5 === 0 && index > 0 ? at + 0.05 : at, length, index === 6 ? [34] : what]);
  const music = musicOf(replay(notes, 20), CLOCK);
  assert.ok(!music.grid || music.grid.share < 0.95 || music.grid.step < 0.1, JSON.stringify(music.grid));
  assert.match(musicText(music), /others: A#/);
});

test("music: a long rest of a voice is named, and a few sound effects are no music", () => {
  const notes = tune(0.12, 160).filter(([voice, at]) => voice !== 0 || at < 5 || at > 11);
  assert.match(musicText(musicOf(replay(notes, 20), CLOCK)), /voice 1: \d+ pitched A2 to [GA]3, rests 5\.\d-11\.\d s/);
  assert.equal(musicOf(replay(tune(0.12, 12), 10), CLOCK), undefined);
});
