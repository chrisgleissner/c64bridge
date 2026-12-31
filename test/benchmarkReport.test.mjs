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
  row("raster", "direct", 1, 400, 20, { solved: false, run_dir: "results/earlier/raster-direct-1" }),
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

test("the import keeps valid runs and only the published fields", () => {
  const { file } = fixture();
  const runs = importRuns([file]);
  assert.equal(runs.length, 9);
  const text = JSON.stringify(runs);
  assert.ok(!text.includes("/home/") && !text.includes("private words") && !text.includes("results/"), text);
  assert.equal(runs.find((r) => r.task === "raster" && r.arm === "direct" && r.run === 1).reused, true);
  assert.equal(runs.find((r) => r.task === "song").solved, false);
});

test("a Codex run has a model name of its own and no cost", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-"));
  const file = path.join(root, "luna.jsonl");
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

/** The files with empty blocks that the report fills. */
function pages(root) {
  fs.mkdirSync(path.join(root, "doc/benchmark"), { recursive: true });
  fs.mkdirSync(path.join(root, "doc/img"), { recursive: true });
  fs.mkdirSync(path.join(root, "site"), { recursive: true });
  const block = (name) => `<!-- AUTO-GENERATED:${name}-START -->\n<!-- AUTO-GENERATED:${name}-END -->\n`;
  fs.writeFileSync(path.join(root, "README.md"), block("BENCHMARK-HEADLINE") + block("BENCHMARK"));
  fs.writeFileSync(path.join(root, "site/index.html"), block("BENCHMARK"));
  fs.writeFileSync(path.join(root, "doc/benchmark/README.md"), block("BENCHMARK-SUMMARY") + block("BENCHMARK-TABLES"));
}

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

test("a note stands before the figures on every page and keeps the headline out of the README", () => {
  const { root, file } = fixture();
  pages(root);
  try {
    main(["--import", file, "--note", "Interim <results>."], root);
    const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
    for (const name of ["README.md", "doc/benchmark/README.md"]) assert.match(read(name), /> \*\*Interim <results>\.\*\*/, name);
    assert.match(read("site/index.html"), /<b>Interim &lt;results&gt;\.<\/b>/);
    assert.ok(!read("README.md").includes("In our [benchmark]"));
    assert.deepEqual(main(["--check"], root), []);
    main(["--import", file], root);
    assert.ok(read("README.md").includes("In our [benchmark]") && !read("README.md").includes("Interim"));
    assert.throws(() => main(["--import", file, "--note"], root), /--note needs a text/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("[A:TOOL-999] the published benchmark figures match doc/benchmark/results.json", () => {
  const run = spawnSync(process.execPath, [path.join(REPO, "scripts/benchmark-report.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
