import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parse } from "yaml";
import { checkReadingTime, countWords, requiredSeconds, requiredShortSeconds, pictureStates } from "../lib/reading.mjs";
import { compileCut } from "../lib/timeline.mjs";

const scene = (extras) => ({ id: "A", start: 0, frames: 400, captions: [], beats: [], ...extras });
const check = (extras) => checkReadingTime({ full: { fps: 50, frames: 400, scenes: [scene(extras)] } });

test("reading time: 2 s plus half a second per word, at least 3 s; the Short keeps its faster rule", () => {
  assert.equal(countWords("A typo? - The agent gets it."), 6);
  assert.equal(requiredSeconds(1), 3);
  assert.equal(requiredSeconds(10), 7);
  assert.equal(requiredShortSeconds(10), 5.5);
});

test("reading time: a caption that is too short fails", () => {
  const text = "one two three four five six seven eight nine ten";
  assert.deepEqual(check({ captions: [{ from: 0, to: 356, text }] }), []);
  assert.match(check({ captions: [{ from: 0, to: 355, text }] }).join(), /6\.98 s, 7\.00 s required/);
});

test("reading time: a panel text ends when it is replaced or loses the focus", () => {
  const quote = { do: "quote", at: 30, title: "one two", show: ["three four five"] };
  assert.deepEqual(check({ beats: [quote] }), []);
  assert.match(check({ beats: [quote, { do: "command", at: 200, text: "x" }] }).join(), /quote/);
  assert.match(check({ beats: [quote, { do: "c64", at: 200 }] }).join(), /quote/);
  assert.deepEqual(check({ beats: [quote, { do: "c64", at: 200, focus: false }] }), []);
});

test("reading time: secondary text is exempt but primary text still fails", () => {
  const quick = { do: "command", at: 300, text: "one two three four five six seven eight nine ten" };
  assert.match(check({ beats: [quick] }).join(), /command/);
  assert.deepEqual(check({ beats: [{ ...quick, secondary: true }, { do: "prompt", at: 0, text: "short", secondary: true }] }), ["no text was checked"]);
  assert.deepEqual(check({ beats: [{ ...quick, "data-secondary": true }, { do: "prompt", at: 0, text: "short" }] }), []);
});

test("reading time: the repository timeline passes in both cuts", () => {
  const doc = parse(fs.readFileSync(new URL("../timeline.yaml", import.meta.url), "utf8"));
  const facts = { install: { claudeCode: { vice: "claude mcp add --scope user c64bridge --env C64_MODE=vice -- npx -y c64bridge@latest" } },
    tools: 17, resources: 68, prompts: 11, underTheHood: { bmRequests: 19 } };
  const timelines = Object.fromEntries(["full", "short"].map((cut) => [cut, compileCut(doc, cut, facts)]));
  assert.deepEqual(checkReadingTime(timelines), []);
  const seconds = (cut) => timelines[cut].frames / 50;
  assert.ok(seconds("full") >= 420 && seconds("full") <= 570, `full cut ${seconds("full")} s`);
  assert.ok(seconds("short") <= 60);
});

test("reading time: an overview of the tools rests at least 6 s, and 3 s when it is seen again", () => {
  const doc = parse(fs.readFileSync(new URL("../timeline.yaml", import.meta.url), "utf8"));
  const timeline = compileCut(doc, "full", { install: { claudeCode: { vice: "x" } }, tools: 17, underTheHood: { bmRequests: 19 } });
  const states = (id) => pictureStates(timeline.scenes.find((entry) => entry.id === id));
  const longest = (state) => Math.max(...state.rests.map(([from, to]) => to - from)) / 50;
  const overviews = [...states("S02"), ...states("S10")].filter((state) => state.least !== undefined);
  assert.deepEqual(overviews.map((state) => state.least), [6, 6, 3, 3, 3, 3, 6]);
  for (const state of overviews) assert.ok(longest(state) >= state.least, `${state.name}: ${longest(state)} s`);
  // Without its pace the tour rests too briefly between two zones.
  const unpaced = pictureStates({ ...timeline.scenes.find((entry) => entry.id === "S10"), pace: 1 });
  assert.ok(unpaced.some((state) => state.least === 3 && longest(state) < 3));
  assert.match(checkReadingTime({ full: { ...timeline, scenes: [{ ...timeline.scenes.find((entry) => entry.id === "S10"), pace: 1 }] } }).join("\n"), /tool map after Run rests for 2\.00 s, 3\.00 s required/);
});
