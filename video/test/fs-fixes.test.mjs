import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { CARD, cardBeamRect, chapterBeam } from "../web/components/chapter.js";
import { formatStrength } from "../web/components/music.js";
import { focusAt } from "../web/lib/slots.js";
import { planAudio } from "../lib/mix.mjs";
import { layouts } from "../web/layouts/index.js";

const timeline = parse(fs.readFileSync(new URL("../timeline.yaml", import.meta.url), "utf8"));
const scene = (id) => timeline.scenes.find((entry) => entry.id === id);

test("the Short end card uses the measured phone-size geometry and type", () => {
  assert.equal(layouts["stack-end"].slots.panel.w, 960);
  const lines = scene("S11").beats.find((beat) => beat.at?.short !== undefined && beat.do === "end-panel").lines;
  assert.equal(lines.find((entry) => entry.text === "chrisgleissner.github.io/c64bridge").size, 48);
  assert.ok(lines.filter((entry) => entry.text && entry.text !== "chrisgleissner.github.io/c64bridge").every((entry) => entry.size >= 34));
  assert.equal(lines.find((entry) => entry.targets).size, 30);
});

test("one tune at a time: no timeline entry puts a bed under another sound", () => {
  const entries = timeline.scenes.flatMap((entry) => [entry.audio].flat());
  for (const field of ["underBed", "whileStopped", "overlay", "levelTo", "fadeFrom"]) {
    assert.ok(entries.every((entry) => entry[field] === undefined), field);
  }
});

test("the first S04 picture is its READY screen and Short panel beats use 0.6 dim", () => {
  const ask = scene("S04");
  assert.deepEqual(ask.shots, ["hello"]);
  assert.deepEqual(ask.beats.find((beat) => beat.at?.full === 0 && beat.do === "c64").clip,
    { shot: "hello", mark: "before", loop: true });
  for (const [id, frames] of [["S04", [80, 350]], ["S06", [80, 300]]]) {
    const beats = scene(id).beats.filter((beat) => beat.at?.short !== undefined)
      .map((beat) => ({ ...beat, at: beat.at.short }));
    for (const frame of frames) assert.equal(focusAt(beats, frame).dim, 0.6, `${id} frame ${frame}`);
  }
});

test("C1 renderer draws a full-opacity, full-width beam on frame zero", () => {
  const prior = globalThis.document;
  globalThis.document = { createElement: () => ({ style: { setProperty(name, value) { this[name] = value; } }, setAttribute() {} }) };
  try {
    const beat = scene("C1").beats[0];
    const beam = chapterBeam({ frame: 0, envelope: () => 0 }, beat, 0, "#ffffff");
    assert.equal(beam.style.width, "1920px");
    assert.equal(beam.style.opacity, undefined); // CSS default is 1.
    assert.match(beam.innerHTML, /width="1920"/);
    assert.match(beam.innerHTML, /<g opacity="1\.000"/);
    assert.equal(cardBeamRect(beat.beamFrom, 0).y + CARD.beam.h / 2, 744);
    assert.equal(cardBeamRect(beat.beamFrom, 20).y, CARD.beam.y);
  } finally {
    globalThis.document = prior;
  }
});

test("prompt focus keeps the game running and dims its pane to 0.6", () => {
  for (const id of ["S04", "S08"]) {
    const beats = scene(id).beats.filter((beat) => beat.at?.full !== undefined)
      .map((beat) => ({ ...beat, at: beat.at.full }));
    const focus = focusAt(beats, 80);
    assert.equal(focus.on, "panel");
    assert.equal(focus.dim, 0.6);
    assert.equal(focus.keepRunning, true);
  }
});

test("format map highlights the opening four, approximate imports, then SID recovery", () => {
  const beat = { dashed: 532, experimental: 748 };
  assert.equal(formatStrength({ id: "midi" }, 300, beat), 1);
  assert.equal(formatStrength({ id: "abc", approximate: true }, 300, beat), 0.35);
  assert.equal(formatStrength({ id: "abc", approximate: true }, 600, beat), 1);
  assert.equal(formatStrength({ id: "midi" }, 600, beat), 0.5);
  assert.equal(formatStrength({ id: "sid" }, 800, beat), 1);
  assert.equal(formatStrength({ id: "vice-dump" }, 800, beat), 1);
  assert.equal(formatStrength({ id: "wav" }, 800, beat), 0.5);
});

test("the conversion scene hears its recordings one after another, with a bed before the round trip", () => {
  const target = scene("S09c");
  const compiled = { cut: "full", fps: 50, frames: target.full.frames,
    scenes: [{ ...target, start: 0, frames: target.full.frames, beats: target.beats.map((beat) => ({ ...beat, at: beat.at.full })) }] };
  const grid = [["v1", 1], ["v2", 40], ["roundtrip", 80]].map(([name, from]) => ({ name, from, origin: from, beat: 0.5, bar: 2 }));
  const shots = { sidsource: { directory: "/tmp/sidsource", grid, info: { audioOffsetSeconds: 0,
    soundSeconds: { v1: 1, v2: 40, roundtrip: 80 }, frames: 3, marks: { roundtrip: { first: 0, count: 1 } } } } };
  const beds = { tour: { file: "/tmp/tour.wav", tempo: 120, grid: [{ name: "tour", from: 0, origin: 0, beat: 0.5, bar: 2 }] } };
  const { cues } = planAudio(compiled, { shots, beds });
  assert.deepEqual(cues.map((cue) => cue.kind), ["recording", "recording", "bed", "game"]);
  assert.ok(cues.slice(1).every((cue, i) => cue.start >= cues[i].end));
  // Each recording starts with its picture.
  for (const cue of cues.filter((entry) => entry.lock)) assert.ok(Math.abs(cue.start - cue.lock.at) < 1e-4, cue.tune);
});
