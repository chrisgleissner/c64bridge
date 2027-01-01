import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  batchesOfPart,
  buildCoverageBatches,
  chunkFiles,
  copyCoverageOutput,
  dropNonCodeLines,
  enforceLineThreshold,
  parsePart,
  planBatches,
  resolveLineThreshold,
  summariseReport,
  resolveCoverageShardSize,
} from "../../scripts/run-coverage.mjs";

test("run-coverage shards the broad suite and preserves targeted supplements", () => {
  const testFiles = [
    "test/a.test.mjs",
    "test/b.test.mjs",
    "test/c.test.mjs",
    "test/d.test.mjs",
    "test/e.test.mjs",
  ];
  const extraTests = ["test/supplemental.test.mjs"];

  const batches = buildCoverageBatches(testFiles, extraTests, {
    C64BRIDGE_COVERAGE_SHARD_SIZE: "2",
  });

  assert.deepEqual(batches, [
    { label: "all-01", files: ["test/a.test.mjs", "test/b.test.mjs"] },
    { label: "all-02", files: ["test/c.test.mjs", "test/d.test.mjs"] },
    { label: "all-03", files: ["test/e.test.mjs"] },
    { label: "supplemental.test", files: ["test/supplemental.test.mjs"] },
  ]);
});

test("run-coverage keeps a single all batch when shard size covers the suite", () => {
  const batches = buildCoverageBatches(
    ["test/a.test.mjs", "test/b.test.mjs"],
    ["test/supplemental.test.mjs"],
    { C64BRIDGE_COVERAGE_SHARD_SIZE: "5" },
  );

  assert.deepEqual(batches, [
    { label: "all", files: ["test/a.test.mjs", "test/b.test.mjs"] },
    { label: "supplemental.test", files: ["test/supplemental.test.mjs"] },
  ]);
});

test("run-coverage resolves shard size defaults and chunks files safely", () => {
  assert.equal(resolveCoverageShardSize(undefined), 12);
  assert.equal(resolveCoverageShardSize("0"), 12);
  assert.equal(resolveCoverageShardSize("7"), 7);

  assert.deepEqual(chunkFiles([], 3), [[]]);
  assert.deepEqual(chunkFiles(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
});

test("run-coverage copies stable lcov output when present", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-coverage-"));
  const out = path.join(dir, "out.lcov.info");

  await fs.writeFile(path.join(dir, "lcov.info"), "TN:\nSF:src/a.ts\nDA:1,1\nend_of_record\n", "utf8");
  await copyCoverageOutput(dir, out);

  assert.match(await fs.readFile(out, "utf8"), /SF:src\/a\.ts/);
});

test("run-coverage falls back to a new Bun temporary lcov output", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-coverage-"));
  const oldTmp = path.join(dir, ".lcov.info.old.tmp");
  const newTmp = path.join(dir, ".lcov.info.new.tmp");
  const out = path.join(dir, "out.lcov.info");

  await fs.writeFile(oldTmp, "old", "utf8");
  const known = new Set([oldTmp]);
  await fs.writeFile(newTmp, "new", "utf8");
  await copyCoverageOutput(dir, out, known);

  assert.equal(await fs.readFile(out, "utf8"), "new");
});

test("run-coverage reports missing shard coverage clearly", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-coverage-"));
  await assert.rejects(
    () => copyCoverageOutput(dir, path.join(dir, "out.lcov.info")),
    /no LCOV report was produced/,
  );
});

test("dropNonCodeLines removes blank and comment-only lines that Bun reports as executable", async () => {
  const source = [
    "function f() {",        // 1
    "  // explain the next line", // 2
    "  const x = 1;",        // 3
    "",                      // 4
    "  /* block */",         // 5
    "   * continued",        // 6
    "  return x; // trailing comment keeps the line", // 7
    "}",                     // 8
  ].join("\n");
  const report = new Map([["src/a.ts", { lines: new Map([[1, 1], [2, 0], [3, 1], [4, 0], [5, 0], [6, 0], [7, 0], [8, 1]]) }]]);
  const filtered = await dropNonCodeLines(report, async () => source);
  assert.deepEqual([...filtered.get("src/a.ts").lines.entries()], [[1, 1], [3, 1], [7, 0], [8, 1]]);

  // A file that cannot be read is kept as reported.
  const unreadable = await dropNonCodeLines(report, async () => { throw new Error("missing"); });
  assert.equal(unreadable.get("src/a.ts").lines.size, 8);
});

test("run-coverage fails a synthetic low report and passes one at the threshold", () => {
  const low = summariseReport(new Map([["src/a.ts", { lines: new Map([[1, 1], [2, 0], [3, 0], [4, 0]]) }]]));
  assert.equal(low.pct, "25.00");
  assert.throws(() => enforceLineThreshold(low, 90), /Line coverage 25\.00% is below the required 90%/);

  const ok = summariseReport(new Map([["src/a.ts", { lines: new Map([[1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1], [9, 1], [10, 0]]) }]]));
  enforceLineThreshold(ok, 90);

  // An empty report is 0 percent and must not pass.
  assert.throws(() => enforceLineThreshold(summariseReport(new Map()), 90), /below the required/);
});

test("run-coverage reads the line threshold from .c8rc.json and allows an environment override", () => {
  assert.equal(resolveLineThreshold({ lines: 90 }, {}), 90);
  assert.equal(resolveLineThreshold({ lines: 90 }, { C64BRIDGE_COVERAGE_MIN_LINES: "85" }), 85);
  assert.equal(resolveLineThreshold({ lines: 90 }, { C64BRIDGE_COVERAGE_MIN_LINES: "abc" }), 90);
  assert.equal(resolveLineThreshold({}, {}), 0);
});

test("the parts of a coverage run have every batch exactly once, and all test files of the suite", () => {
  const files = Array.from({ length: 100 }, (_, i) => `test/t${String(i).padStart(3, "0")}.test.mjs`);
  const plan = planBatches([...files, "test/ragRefresh.test.mjs"], {});
  const names = (batches) => batches.map(({ leg, label }) => `${leg.name}/${label}`);
  for (const of of [1, 3, 4]) {
    const parts = Array.from({ length: of }, (_, i) => names(batchesOfPart(plan, { index: i + 1, of })));
    assert.deepEqual(parts.flat().sort(), names(plan).sort());
  }
  assert.equal(new Set(names(plan)).size, plan.length);
  const suite = plan.filter(({ leg }) => leg.name === "c64u-mock").flatMap((batch) => batch.files);
  for (const file of [...files, "test/ragRefresh.test.mjs"]) assert.ok(suite.includes(file), file);
  // A test that needs a module cache of its own is alone in its batch.
  assert.ok(plan.some((batch) => batch.files.length === 1 && batch.files[0] === "test/ragRefresh.test.mjs"));
});

test("a part is a number of a count", () => {
  assert.deepEqual(parsePart("2/4"), { index: 2, of: 4 });
  for (const wrong of ["0/4", "5/4", "2", "", undefined]) assert.throws(() => parsePart(wrong), /--part takes/);
});
