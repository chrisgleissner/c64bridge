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

test("[A:TOOL-996f] the README, the page and the results give the number of series that were faster", () => {
  const series = new Map();
  for (const run of runs) {
    const key = [run.kind, run.series, run.model].join();
    series.set(key, [...(series.get(key) ?? []), run]);
  }
  const less = (key) => [...series.values()].filter((list) => sum(list, `${key}With`) < sum(list, `${key}Without`)).length;
  const faster = less("seconds"), all = series.size;
  assert.ok(read("doc/benchmark/development-results.md").includes(`faster in ${faster} of the ${all} series and had a lower token cost in ${less("cost")}.`));
  for (const file of ["README.md", "site/index.html"]) {
    assert.ok(read(file).includes(`In ${faster} of ${all} test series`), file);
    assert.match(read(file), /doc\/benchmark\/development-results\.md/, file);
  }
});
