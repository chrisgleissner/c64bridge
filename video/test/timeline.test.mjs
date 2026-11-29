import test from "node:test";
import assert from "node:assert/strict";
import { compileCut } from "../lib/timeline.mjs";

const facts = { version: "1.2", vice: "3.8", nested: { value: "ready" } };
const base = (scenes) => ({
  fps: 50,
  cuts: { full: { width: 1920, height: 1080 }, short: { width: 1080, height: 1920 } },
  scenes,
});
const scene = (id, full, extras = {}) => ({
  id,
  title: id,
  full: { frames: 200, layout: "split", ...full },
  shots: [id.toLowerCase()],
  beats: [],
  captions: [],
  audio: { bed: "music" },
  ...extras,
});

test("compiles the chosen cut, ordering, offsets, beats, captions, and facts", () => {
  const doc = base([
    scene("third", { frames: 30 }, { full: { frames: 30, layout: "split", order: 3 }, static: true }),
    scene("first", { frames: 60, layout: "wide", order: 1 }, {
      short: { frames: 100, layout: "stack", order: 1 },
      beats: [
        { at: { full: 0, short: 2 }, do: "say", text: "{facts.nested.value} {facts.version}" },
        { at: { short: 4 }, do: "skip" },
      ],
      captions: [{ full: [0, 60], short: [0, 60], text: "Hello {facts.version}" }],
    }),
    scene("second", { frames: 20, layout: "stack" }, { short: { frames: 10, layout: "stack" } }),
  ]);
  const compiled = compileCut(doc, "full", facts, 110);

  assert.deepEqual(compiled, {
    fps: 50,
    cut: "full",
    width: 1920,
    height: 1080,
    frames: 110,
    scenes: [
      { id: "first", title: "first", start: 0, frames: 60, layout: "wide", shots: ["first"],
        beats: [{ at: 0, do: "say", text: "ready 1.2" }],
        captions: [{ from: 0, to: 60, text: "Hello 1.2" }], audio: { bed: "music" }, static: undefined },
      { id: "third", title: "third", start: 60, frames: 30, layout: "split", shots: ["third"],
        beats: [], captions: [], audio: { bed: "music" }, static: true },
      { id: "second", title: "second", start: 90, frames: 20, layout: "stack", shots: ["second"],
        beats: [], captions: [], audio: { bed: "music" }, static: undefined },
    ],
  });

  const short = compileCut(doc, "short", facts, 110);
  assert.deepEqual(short.scenes.map(({ id, start, frames, layout, beats }) => ({ id, start, frames, layout, beats })), [
    { id: "first", start: 0, frames: 100, layout: "stack", beats: [{ at: 2, do: "say", text: "ready 1.2" }, { at: 4, do: "skip" }] },
    { id: "second", start: 100, frames: 10, layout: "stack", beats: [] },
  ]);
  assert.equal(short.width, 1080);
  assert.equal(short.height, 1920);
});

test("accepts adjacent half-open caption ranges", () => {
  const doc = base([scene("S04", { frames: 120 }, {
    captions: [{ full: [0, 60], text: "First" }, { full: [60, 120], text: "Second" }],
  })]);
  assert.equal(compileCut(doc, "full", facts, 120).scenes[0].captions.length, 2);
});

test("preserves chapter, card and restart metadata", () => {
  const doc = base([scene("C1", { frames: 260, layout: "chapter" }, { chapter: 1, card: true, restart: true })]);
  const [card] = compileCut(doc, "full", facts, 260).scenes;
  assert.deepEqual([card.chapter, card.card, card.restart], [1, true, true]);
  const broken = base([scene("C1", { frames: 260, layout: "chapter" }, { chapter: 1, card: true })]);
  assert.notEqual(compileCut(broken, "full", facts, 260).scenes[0].restart, true);
});

test("throws for an unknown fact path in beats or captions", () => {
  assert.throws(() => compileCut(base([scene("S1", { frames: 1 }, { beats: [{ at: { full: 0 }, text: "{facts.missing}" }] })]), "full", facts, 1), /facts\.missing/);
  assert.throws(() => compileCut(base([scene("S1", { frames: 100 }, { captions: [{ full: [0, 60], text: "{facts.missing}" }] })]), "full", facts, 100), /facts\.missing/);
});

test("throws when captions overlap, including a nested overlap", () => {
  const doc = base([scene("S-overlap", { frames: 200 }, {
    captions: [[0, 150], [20, 100], [50, 110]].map(([from, to]) => ({ full: [from, to], text: "ok" })),
  })]);
  assert.throws(() => compileCut(doc, "full", facts, 200), /S-overlap.*captions overlap/);
});

test("throws when a caption ends after its scene", () => {
  const doc = base([scene("S-end", { frames: 100 }, { captions: [{ full: [0, 101], text: "ok" }] })]);
  assert.throws(() => compileCut(doc, "full", facts, 100), /S-end.*caption ends after scene/);
});

test("throws when a caption is shorter than 60 frames", () => {
  const doc = base([scene("S-short", { frames: 100 }, { captions: [{ full: [0, 59], text: "ok" }] })]);
  assert.throws(() => compileCut(doc, "full", facts, 100), /S-short.*duration below 60/);
});

test("throws when caption reading speed exceeds 17 characters per second", () => {
  const doc = base([scene("S-fast", { frames: 60 }, { captions: [{ full: [0, 60], text: "012345678901234567890" }] })]);
  assert.throws(() => compileCut(doc, "full", facts, 60), /S-fast.*17 characters per second/);
});

test("throws when greedy wrapping needs more than two lines", () => {
  const words = "12345678901234567890 12345678901234567890 12345678901234567890";
  const doc = base([scene("S-wrap", { frames: 400 }, {
    short: { frames: 400, layout: "stack" },
    captions: [{ full: [0, 300], short: [0, 300], text: words }],
  })]);
  assert.throws(() => compileCut(doc, "short", facts, 400), /S-wrap.*more than two lines/);
});

test("throws when total frames differ from expectedFrames", () => {
  const doc = base([scene("S-total", { frames: 100 })]);
  assert.throws(() => compileCut(doc, "full", facts, 101), /timeline.*total frames.*100 !== 101/);
});

test("pace stretches a scene and every time in it, but no animation, and not the Short", () => {
  const doc = base([scene("S1", { frames: 100 }, {
    pace: 1.5,
    short: { frames: 100, layout: "stack" },
    beats: [
      { at: { full: 10, short: 10 }, do: "c64", clip: { shot: "s", mark: "m", skip: 10 }, pull: { at: 20, frames: 50 } },
      { at: { full: 20 }, do: "wire-beam", from: 836, to: 1480 },
      { at: { full: 20 }, do: "conversion", from: 40, dashed: 50, experimental: 60, out: 80 },
      { at: { full: 0 }, do: "rail", pulses: [{ at: 40 }] },
      { at: { full: 0 }, do: "x", every: 12, land: 30, stops: [{ at: 40 }], lines: [{ at: 8 }], fade: 20 },
    ],
    captions: [{ full: [10, 100], short: [10, 100], text: "ok" }],
    audio: [{ at: { full: 0, short: 0 }, bed: "a" }, { at: 40, bed: "b" }],
  })]);
  const full = compileCut(doc, "full", facts);
  const [paced] = full.scenes;
  assert.deepEqual([full.frames, paced.frames, paced.pace], [150, 150, 1.5]);
  assert.deepEqual(paced.captions[0], { from: 15, to: 150, text: "ok" });
  assert.deepEqual(paced.beats[0], { at: 15, do: "c64", clip: { shot: "s", mark: "m", skip: 15 }, pull: { at: 30, frames: 50 } });
  assert.deepEqual([paced.beats[1].from, paced.beats[1].to], [836, 1480]);
  assert.deepEqual([paced.beats[2].from, paced.beats[2].dashed, paced.beats[2].out], [60, 75, 120]);
  assert.deepEqual(paced.beats[3].pulses, [{ at: 60 }]);
  assert.deepEqual(paced.beats[4], { at: 0, do: "x", every: 18, land: 45, stops: [{ at: 60 }], lines: [{ at: 12 }], fade: 20 });
  assert.deepEqual(paced.audio.map((entry) => entry.at), [{ full: 0, short: 0 }, 60]);
  const [short] = compileCut(doc, "short", facts).scenes;
  assert.deepEqual([short.frames, short.pace, short.captions[0].to, short.audio[1].at], [100, undefined, 100, 40]);
  assert.throws(() => compileCut(base([scene("S2", {}, { pace: 0.5 })]), "full", facts), /pace/);
});
