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
    const list = runs.filter((run) => run.kind === kind && run.series === series && run.model === model);
    const expected = figures(list);
    assert.deepEqual([count, cost, ...times], [`${list.length}`, `${Math.round(100 * (1 - expected.ratio))}% less`, ...expected.times], `${work}, ${model}`);
  }
  assert.match(section, /\(doc\/benchmark\/development-results\.md\)/);
});

test("[A:TOOL-996f] the project page shows the same figures as the README", () => {
  const rows = rowsOf(/## Measured benefit\n[^]*?\n## /.exec(read("README.md"))[0]).filter(([, , count]) => /^\d+$/.test(count));
  const page = /<section id="benefit"[^]*?<\/section>/.exec(read("site/index.html"))[0];
  const shown = page.split('<li class="bench-card">').slice(1).flatMap((card) => {
    const work = /<h3>(.*?)<\/h3>/.exec(card)[1], count = /(\d+) pairs of runs/.exec(card)[1];
    return [...card.matchAll(/<p class="bench-label">(.*?) <b>(\d+)% lower token cost<\/b><\/p>\s*<dl>([^]*?)<\/dl>/g)].map(([, model, cost, bars]) =>
      [work, model, count, `${cost}% less`, ...[...bars.matchAll(/bench-value">(.*?)</g)].map((match) => match[1])].join());
  });
  assert.deepEqual(shown, rows.map((row) => row.join()));
  assert.match(page, /doc\/benchmark\/development-results\.md/);
});

test("[A:TOOL-996f] the README, the page and the results give the number of series that were faster and cheaper", () => {
  const series = new Map();
  for (const run of runs) {
    const key = [run.kind, run.series, run.model].join();
    series.set(key, [...(series.get(key) ?? []), run]);
  }
  const less = (key) => [...series.values()].filter((list) => sum(list, `${key}With`) < sum(list, `${key}Without`)).length;
  const text = `faster in ${less("seconds")} of the ${series.size}`, cost = `lower token cost in ${less("cost")}.`;
  for (const file of ["README.md", "site/index.html", "doc/benchmark/development-results.md"]) {
    assert.ok(read(file).includes(text) && read(file).includes(cost), `${file}: ${text}, ${cost}`);
  }
});
