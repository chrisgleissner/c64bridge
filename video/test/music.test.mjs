import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { columnsOf, conversionView } from "../web/lib/conversion.js";
import { changedLines, grooveNotes, scoreRows } from "../web/lib/score.js";
import { checkFormats } from "../lib/formats-check.mjs";
import { round2Checks } from "../lib/checks.mjs";

const score = (name) => fs.readFileSync(new URL(`../shots/data/${name}`, import.meta.url), "utf8");

test("the score panel wraps every line without dropping a token", () => {
  const text = score("bridge_tune.yaml");
  const rows = scoreRows(text, 80);
  assert.ok(rows.every((row) => row.text.length <= 80));
  const tokens = (value) => value.split(/\s+/).filter(Boolean);
  assert.deepEqual(rows.flatMap((row) => tokens(row.text)), tokens(text));
});

test("the two scores differ in the lead waveform only", () => {
  const changes = changedLines(score("bridge_tune.yaml"), score("bridge_tune_v2.yaml"));
  assert.deepEqual(changes.map(({ before, after }) => [before.trim(), after.trim()]), [['waveform: "tri"', 'waveform: "saw"']]);
});

test("grooveNotes holds with ~ and rests with -", () => {
  assert.deepEqual(grooveNotes("- E5@lead ~ | k A4@lead").notes.map(({ at, length, name }) => [at, length, name]), [[1, 2, "E5"], [4, 1, "A4"]]);
});

const recorded = [
  { id: "sidsource", read: "yes", write: true },
  { id: "sid", read: "approximate", write: true, approximate: true, approximateNote: "Experimental recovery" },
  { id: "abc", read: "approximate", write: false, approximate: true },
  { id: "sf2", read: "approximate", write: true, approximate: true, writeNeeds: "driverPath" },
];

test("the conversion view leaves out the hub and passes check 20", () => {
  const view = conversionView(recorded);
  const { reads, writes } = columnsOf(view);
  assert.deepEqual(reads.map((row) => row.id), ["sid", "abc", "sf2"]);
  assert.deepEqual(writes.map((row) => [row.id, row.lossy]), [["sid", false], ["sf2", true]]);
  assert.deepEqual(checkFormats(recorded, view), []);
  const entry = (viewFormats) => round2Checks({ timeline: { scenes: [] }, recordedFormats: recorded, viewFormats }).find(({ id }) => id === 20);
  assert.deepEqual(entry(view).run(), []);
  assert.ok(entry(view.slice(1)).run().length);
});
