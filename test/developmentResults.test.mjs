// The published figures of the development series follow from the recorded runs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const runs = JSON.parse(read("doc/benchmark/development-runs.json"));
const rowsOf = (text) => text.split("\n").filter((line) => line.startsWith("| ")).map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
const sum = (list, key) => list.reduce((total, run) => total + run[key], 0);
const figures = (list) => ({
  ratio: sum(list, "costWith") / sum(list, "costWithout"), dearer: list.filter((run) => run.costWith > run.costWithout).length,
  times: [sum(list, "secondsWith"), sum(list, "secondsWithout")].map((seconds) => `${Math.round(seconds / list.length)} s`),
});

test("[A:TOOL-996f] every series and every checked task is in the document with the figures of its runs", () => {
  const rows = rowsOf(read("doc/benchmark/development-results.md"));
  const seen = new Set();
  for (const run of runs) {
    const checked = run.kind === "checked task", key = [run.series, run.model, ...(checked ? [run.request] : [])].join();
    if (seen.has(key)) continue;
    seen.add(key);
    const all = checked ? [run] : runs.filter(({ series, model }) => series === run.series && model === run.model);
    const { ratio, dearer, times } = figures(all);
    const answer = (solved) => (solved ? "yes" : "no");
    const expected = checked
      ? [run.series, run.model, run.request, ratio.toFixed(2), answer(run.solvedWith), answer(run.solvedWithout), ...times]
      : [run.series, run.model, `${all.length}`, ratio.toFixed(2), `${dearer}`, ...times];
    assert.ok(rows.some((row) => row.join() === expected.join()), expected.join(" | "));
  }
});

test("[A:TOOL-996f] the README shows the last series of its models and links to all results", () => {
  const section = /## Measured benefit\n[^]*?\n## /.exec(read("README.md"))[0];
  const last = { Songs: ["song", "s7"], "Programming and debugging": ["checked task", "base-1.11"] };
  const graphics = { "Haiku 5.5": "n5", "GPT-6 Luna": "n6" };
  const rows = rowsOf(section).filter(([, , count]) => /^\d+$/.test(count));
  assert.equal(rows.length, 6);
  for (const [work, model, count, cost, ...times] of rows) {
    const [kind, series] = last[work] ?? ["sprites and tiles", graphics[model]];
    const list = runs.filter((run) => run.kind === kind && run.series === series && run.model === model && run.request !== "greeting");
    const expected = figures(list);
    assert.deepEqual([count, cost, ...times], [`${list.length}`, `${Math.round(100 * (1 - expected.ratio))}% less`, ...expected.times], `${work}, ${model}`);
  }
  assert.match(section, /\(doc\/benchmark\/development-results\.md\)/);
});
