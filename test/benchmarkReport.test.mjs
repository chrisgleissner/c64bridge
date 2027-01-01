import test from "#test/runner";
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { geometricMean, importRuns, main, median, modelName, notBetter, ratioText, summarise } from "../scripts/benchmark-report.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL = "claude-sonnet-5-6";

const row = (task, arm, run, tokens, seconds, extra = {}) => ({
  task, arm, run, model: MODEL, effort: "high", tokens: { total: tokens }, seconds, turns: 3, tool_call_count: 2, cost_usd: 0.5,
  solved: true, checker: { defects: [] }, started: "2026-12-31T10:00:00Z", run_dir: `results/series/${task}-${arm}-${run}`,
  server: { version: "9.9.9", commit: "0123456789abcdef", path: "/home/someone/checkout" }, final_text: "private words", ...extra,
});

// greeting: C64 Bridge needs more (ratio 0.5). raster: less (ratio 4 in tokens), one run unsolved without it. song: no bridge arm.
const ROWS = [
  row("greeting", "bridge", 1, 200, 20),
  row("greeting", "direct", 1, 100, 10),
  row("raster", "bridge", 1, 100, 10),
  row("raster", "bridge", 2, 300, 30),
  row("raster", "bridge", 3, 100, 10),
  row("raster", "direct", 1, 400, 20, { solved: false }),
  row("raster", "direct", 2, 400, 20),
  row("raster", "direct", 3, 999, 90),
  row("song", "direct", 1, 500, 50, { solved: null }),
  row("raster", "bridge", 4, 1, 1, { invalid: "usage limit" }),
];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-"));
  const file = path.join(root, "series.jsonl");
  fs.writeFileSync(file, `${ROWS.map((r) => JSON.stringify(r)).join("\n")}\n{"task": "half written`);
  return { root, file };
}

/** The three pages that the script writes, with empty blocks. */
function pages(root) {
  fs.mkdirSync(path.join(root, "doc/benchmark"), { recursive: true });
  fs.mkdirSync(path.join(root, "doc/img"), { recursive: true });
  fs.mkdirSync(path.join(root, "site"), { recursive: true });
  const block = (name) => `<!-- AUTO-GENERATED:${name}-START -->\n<!-- AUTO-GENERATED:${name}-END -->\n`;
  fs.writeFileSync(path.join(root, "README.md"), block("BENCHMARK-HEADLINE") + block("BENCHMARK"));
  fs.writeFileSync(path.join(root, "site/index.html"), block("BENCHMARK"));
  fs.writeFileSync(path.join(root, "doc/benchmark/README.md"), block("BENCHMARK-SUMMARY") + block("BENCHMARK-TABLES"));
}

test("the import keeps valid runs and only the published fields", () => {
  const { file } = fixture();
  const runs = importRuns([file]);
  assert.equal(runs.length, 9);
  const text = JSON.stringify(runs);
  assert.ok(!text.includes("/home/") && !text.includes("private words") && !text.includes("results/"), text);
  assert.equal(runs.find((r) => r.task === "song").solved, false);
});

test("the import refuses a run of another series and runs of several versions", () => {
  const { root } = fixture();
  const write = (name, rows) => {
    const file = path.join(root, `${name}.jsonl`);
    fs.writeFileSync(file, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    return file;
  };
  const other = write("other", [row("raster", "direct", 1, 400, 20)]);
  assert.throws(() => importRuns([other]), /belongs to another series/);
  const mixed = [row("raster", "bridge", 1, 1, 1), row("raster", "bridge", 2, 1, 1, { server: { version: "9.9.9", commit: "fedcba9876543210" } })];
  assert.throws(() => importRuns([write("series", mixed)]), /several versions/);
});

test("a Codex run has a model name of its own and no cost", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-"));
  const file = path.join(root, "series.jsonl");
  fs.writeFileSync(file, JSON.stringify(row("greeting", "bridge", 1, 200, 20, { model: "gpt-6-luna", cost_usd: null })));
  const [run] = importRuns([file]);
  assert.equal(run.costUsd, null);
  assert.equal(modelName(run.model), "GPT-6 Luna");
});

test("figures: medians per task and arm, geometric mean over the tasks that have both arms", () => {
  const { file } = fixture();
  const [model] = summarise(importRuns([file])).models;
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 10]), 2.5);
  assert.deepEqual(model.cells.map((c) => c.task), ["greeting", "raster"]);
  const [greeting, raster] = model.cells;
  assert.equal(greeting.tokens, 0.5);
  assert.equal(raster.tokens, 4);
  assert.equal(raster.seconds, 2);
  assert.equal(raster.direct.solved, 2);
  assert.ok(Math.abs(model.total.tokens - Math.SQRT2) < 1e-9, String(model.total.tokens));
  assert.ok(Math.abs(model.total.seconds - 1) < 1e-9, String(model.total.seconds));
  assert.ok(Math.abs(model.total.direct.tokens / model.total.bridge.tokens - model.total.tokens) < 1e-9);
  assert.equal(model.total.direct.runs, 4);
  assert.ok(Math.abs(geometricMean([2, 8]) - 4) < 1e-9);
});

test("a ratio below 1 is written as more, and its task is listed", () => {
  const { file } = fixture();
  const [model] = summarise(importRuns([file])).models;
  assert.equal(ratioText(1.74), "1.7x fewer");
  assert.equal(ratioText(0.5), "2.0x more");
  assert.equal(ratioText(1.02), "the same");
  assert.deepEqual(notBetter(model), [{ task: "greeting", text: "2.0x more tokens, 2.0x more time" }]);
});

test("--check fails on stale files and passes after the regeneration", () => {
  const { root, file } = fixture();
  pages(root);
  assert.equal(main(["--import", file], root).length, 5);
  assert.deepEqual(main(["--check"], root), []);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.ok(readme.includes("| Sonnet 5.6 | 2 of 9 |"), readme);
  assert.ok(readme.includes("greeting (2.0x more tokens, 2.0x more time)"), readme);
  fs.writeFileSync(path.join(root, "README.md"), readme.replace("2 of 9", "9 of 9"));
  assert.deepEqual(main(["--check"], root), ["README.md"]);
});

test("without a comparison the README and the project page say nothing about the benchmark", () => {
  const { root } = fixture();
  pages(root);
  try {
    fs.writeFileSync(path.join(root, "doc/benchmark/results.json"), '{ "runs": [] }');
    main([], root);
    for (const name of ["README.md", "site/index.html"]) assert.ok(!/bench|benefit/i.test(fs.readFileSync(path.join(root, name), "utf8").replace(/<!--.*?-->/g, "")), name);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[A:TOOL-999] the published benchmark figures match doc/benchmark/results.json", () => {
  const run = spawnSync(process.execPath, [path.join(REPO, "scripts/benchmark-report.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
