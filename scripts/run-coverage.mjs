#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const coverageDir = path.join(repoRoot, "coverage");
const runner = path.join(repoRoot, "scripts", "invoke-bun.mjs");
const configPath = path.join(repoRoot, ".c8rc.json");
const testRoot = path.join(repoRoot, "test");
const DEFAULT_COVERAGE_SHARD_SIZE = 12;
const DEFAULT_VICE_MOCK_TEST_FILES = [
  "test/device.test.mjs",
  "test/viceIntegration.test.mjs",
  "test/viceModule.test.mjs",
  "test/groupedToolsShims.test.mjs",
  "test/inputModule.test.mjs",
  "test/batchAndDisplayState.test.mjs",
  "test/toolsTypes.test.mjs",
  "test/platformRegistry.test.mjs",
  "test/meta/program.test.mjs",
  "test/mcpServerIntegration.test.mjs",
  "test/c64Client.test.mjs",
  "test/vice/viceSmokeTest.ts",
];
const DEFAULT_VICE_DEVICE_TEST_FILES = [
  "test/device.test.mjs",
  "test/vice/viceSmokeTest.ts",
];

const legs = [
  { name: "c64u-mock", args: ["--platform=c64u", "--target=mock"] },
  { name: "vice-mock", args: ["--platform=vice", "--target=mock"] },
  { name: "vice-device", args: ["--platform=vice", "--target=device"] },
];

const supplementalTests = [
  "test/toolsCoverage.test.mjs",
  "test/audioModule.test.mjs",
  "test/updateReadme.test.mjs",
  "test/toolsSchema.test.mjs",
  "test/symbolRegistry.test.mjs",
  "test/programRunnersModule.test.mjs",
  "test/batchAndDisplayState.test.mjs",
  "test/inputModule.test.mjs",
  "test/viceIntegration.test.mjs",
];

// Tests that use mock.module() must run in isolation to prevent the module
// mock from leaking into concurrently-executing test files. RAG refresh tests set
// their asset root before loading modules and need a fresh module cache.
const isolatedTests = [
  "test/audioRuntime.test.mjs",
  "test/ragRefresh.test.mjs",
];

const coverageConfig = JSON.parse(await fs.readFile(configPath, "utf8"));
const includeMatchers = (coverageConfig.include ?? []).map(globToRegExp);
const excludeMatchers = (coverageConfig.exclude ?? []).map(globToRegExp);

if (import.meta.main) {
  await main();
}

/**
 * Without arguments: all batches one after another, then the merged report and the threshold.
 * `--part 2/4`: every fourth batch from the second on, reports only, for a job of its own in CI.
 * `--merge`: the report and the threshold from the batches that the parts left in coverage/matrix.
 */
export async function main(argv = process.argv.slice(2)) {
  const merge = argv.includes("--merge");
  const part = argv.includes("--part") ? parsePart(argv[argv.indexOf("--part") + 1]) : { index: 1, of: 1 };
  const matrixDir = path.join(coverageDir, "matrix");
  if (!merge) await fs.rm(matrixDir, { recursive: true, force: true });
  await fs.mkdir(matrixDir, { recursive: true });

  const plan = planBatches(await listRepoTestFiles(testRoot), process.env);
  const failures = [];
  if (!merge) {
    for (const { leg, label, files } of batchesOfPart(plan, part)) {
      const legDir = path.join(matrixDir, leg.name);
      await fs.mkdir(legDir, { recursive: true });
      // The other batches still run, so that one run names every failing test.
      try {
        await runCoverageLeg(leg, legDir, label, files);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
    return;
  }
  if (part.of > 1) return;

  const reportPaths = plan.map(({ leg, label }) => path.join(matrixDir, leg.name, `${label}.lcov.info`));
  const missing = await missingFiles(reportPaths);
  if (missing.length > 0) {
    console.error(`No coverage report of ${missing.map((file) => path.relative(matrixDir, file)).join(", ")}: every batch has to run before the merge.`);
    process.exitCode = 1;
    return;
  }

  const finalReport = await dropNonCodeLines(
    mergeReports(await Promise.all(reportPaths.map(readReport))),
    (relativePath) => fs.readFile(path.join(repoRoot, relativePath), "utf8"),
  );
  const finalPath = path.join(coverageDir, "lcov.info");
  await fs.writeFile(finalPath, serializeReport(finalReport), "utf8");

  const summary = summariseReport(finalReport);
  console.log(JSON.stringify({ lines: summary }, null, 2));

  // The merged report only carries line data, so only the line threshold can be enforced here.
  const minimum = resolveLineThreshold(coverageConfig, process.env);
  try {
    enforceLineThreshold(summary, minimum);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

/** Minimum line coverage in percent: C64BRIDGE_COVERAGE_MIN_LINES overrides `lines` from .c8rc.json. */
export function resolveLineThreshold(config, env = process.env) {
  const fromEnv = Number(env.C64BRIDGE_COVERAGE_MIN_LINES ?? "");
  if (env.C64BRIDGE_COVERAGE_MIN_LINES !== undefined && env.C64BRIDGE_COVERAGE_MIN_LINES !== "" && Number.isFinite(fromEnv)) {
    return fromEnv;
  }
  const fromConfig = Number(config?.lines);
  return Number.isFinite(fromConfig) ? fromConfig : 0;
}

export function enforceLineThreshold(summary, minimum) {
  const pct = Number(summary.pct);
  if (!(pct >= minimum)) {
    throw new Error(`Line coverage ${summary.pct}% is below the required ${minimum}%`);
  }
}

/** Every batch of every leg, in a fixed order that all parts of a run share. */
export function planBatches(allTestFiles, env = process.env) {
  const isolated = new Set(isolatedTests);
  const defaultTestFiles = allTestFiles.filter((file) => !isolated.has(file));
  return legs.flatMap((leg) => {
    const files = leg.name === "vice-mock" ? DEFAULT_VICE_MOCK_TEST_FILES
      : leg.name === "vice-device" ? DEFAULT_VICE_DEVICE_TEST_FILES
      : defaultTestFiles;
    const supplemental = leg.name.startsWith("vice") ? [] : [...supplementalTests, ...isolatedTests];
    return buildCoverageBatches(files, supplemental, env).map((batch) => ({ leg, ...batch }));
  });
}

export function parsePart(raw) {
  const [, index, of] = /^(\d+)\/(\d+)$/.exec(raw ?? "") ?? [];
  if (!(Number(index) >= 1 && Number(index) <= Number(of))) throw new Error(`--part takes a number of a count, such as 2/4, not "${raw}".`);
  return { index: Number(index), of: Number(of) };
}

/** Neighbouring batches go to different parts, because slow test files have similar names. */
export function batchesOfPart(plan, { index, of }) {
  return plan.filter((_, i) => i % of === index - 1);
}

async function missingFiles(files) {
  const found = await Promise.all(files.map((file) => fs.access(file).then(() => true, () => false)));
  return files.filter((_, i) => !found[i]);
}

export function buildCoverageBatches(testFiles, extraTests, env = process.env) {
  const shardSize = resolveCoverageShardSize(env.C64BRIDGE_COVERAGE_SHARD_SIZE);
  const batches = chunkFiles(testFiles, shardSize).map((files, index, all) => ({
    label: all.length === 1 ? "all" : `all-${String(index + 1).padStart(2, "0")}`,
    files,
  }));

  for (const testFile of extraTests) {
    batches.push({
      label: path.basename(testFile, path.extname(testFile)),
      files: [testFile],
    });
  }

  return batches;
}

export function resolveCoverageShardSize(raw) {
  const parsed = Number(raw ?? "");
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_COVERAGE_SHARD_SIZE;
}

export function chunkFiles(files, chunkSize) {
  if (files.length === 0) {
    return [[]];
  }

  const chunks = [];
  for (let index = 0; index < files.length; index += chunkSize) {
    chunks.push(files.slice(index, index + chunkSize));
  }
  return chunks;
}

async function listRepoTestFiles(root) {
  const files = [];

  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (entry.isFile() && /\.test\.(mjs|ts)$/i.test(entry.name)) {
        files.push(path.relative(repoRoot, fullPath));
      }
    }
  }

  await walk(root);
  files.sort((a, b) => a.localeCompare(b));
  return files;
}

async function runCoverageLeg(leg, legDir, label, files) {
  const knownTempFiles = new Set(await listCoverageTempFiles(coverageDir));
  return new Promise((resolve, reject) => {
    const outputPath = path.join(legDir, `${label}.lcov.info`);
    const args = [runner, "scripts/run-tests.ts", "--coverage", ...leg.args, ...files];
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env: process.env,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", async (code) => {
      if (code !== 0) {
        reject(new Error(`Coverage run failed for ${leg.name}/${label} with exit code ${code ?? 1}`));
        return;
      }
      try {
        await copyCoverageOutput(coverageDir, outputPath, knownTempFiles);
        resolve(outputPath);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function copyCoverageOutput(sourceDir, outputPath, knownTempFiles = new Set()) {
  const stablePath = path.join(sourceDir, "lcov.info");
  try {
    await fs.copyFile(stablePath, outputPath);
    return outputPath;
  } catch (error) {
    if (!isNodeErrorCode(error, "ENOENT")) {
      throw error;
    }
  }

  const tempFiles = await listCoverageTempFiles(sourceDir);
  const newTempFiles = tempFiles.filter((filePath) => !knownTempFiles.has(filePath));
  if (newTempFiles.length === 0) {
    throw new Error(`Coverage run completed but no LCOV report was produced in ${sourceDir}`);
  }

  const newest = await newestFile(newTempFiles);
  await fs.copyFile(newest, outputPath);
  return outputPath;
}

async function listCoverageTempFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) {
      return [];
    }
    throw error;
  }
  return entries
    .filter((entry) => /^\.lcov\.info\.[^.]+\.tmp$/.test(entry))
    .map((entry) => path.join(dir, entry));
}

async function newestFile(filePaths) {
  const stats = await Promise.all(filePaths.map(async (filePath) => ({
    filePath,
    mtimeMs: (await fs.stat(filePath)).mtimeMs,
  })));
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs || a.filePath.localeCompare(b.filePath));
  return stats[0].filePath;
}

function isNodeErrorCode(error, code) {
  return Boolean(error && typeof error === "object" && error.code === code);
}

async function readReport(filePath) {
  const text = await fs.readFile(filePath, "utf8");
  return parseReport(text);
}

function parseReport(text) {
  const report = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("SF:")) {
      const filePath = line.slice(3).trim();
      const relative = toRelativeSourcePath(filePath);
      current = relative ? getOrCreate(report, relative) : null;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("DA:")) {
      const [lineNoRaw, hitsRaw] = line.slice(3).split(",", 2);
      const lineNo = Number(lineNoRaw);
      const hits = Number(hitsRaw);
      current.lines.set(lineNo, Math.max(current.lines.get(lineNo) ?? 0, Number.isFinite(hits) ? hits : 0));
    }
  }
  return report;
}

/**
 * Bun's LCOV output lists blank and comment-only lines inside executed
 * functions as executable lines that were never hit. Drop them, using each
 * file's source, so coverage counts only code.
 */
export async function dropNonCodeLines(report, readSource) {
  const result = new Map();
  for (const [filePath, record] of report.entries()) {
    let sourceLines;
    try {
      sourceLines = (await readSource(filePath)).split(/\r?\n/);
    } catch {
      result.set(filePath, record);
      continue;
    }
    const lines = new Map();
    for (const [lineNo, hits] of record.lines.entries()) {
      const text = (sourceLines[lineNo - 1] ?? "").trim();
      const isComment = text.startsWith("//") || text.startsWith("/*") || text.startsWith("*");
      if (text === "" || isComment) continue;
      lines.set(lineNo, hits);
    }
    result.set(filePath, { ...record, lines });
  }
  return result;
}

function mergeReports(reports) {
  const merged = new Map();
  for (const report of reports) {
    for (const [filePath, record] of report.entries()) {
      const target = getOrCreate(merged, filePath);
      for (const [lineNo, hits] of record.lines.entries()) {
        target.lines.set(lineNo, Math.max(target.lines.get(lineNo) ?? 0, hits));
      }
    }
  }
  return merged;
}

function serializeReport(report) {
  const lines = [];
  for (const [filePath, record] of [...report.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    let lf = 0;
    let lh = 0;
    lines.push("TN:");
    lines.push(`SF:${filePath}`);
    for (const [lineNo, hits] of [...record.lines.entries()].sort((a, b) => a[0] - b[0])) {
      lines.push(`DA:${lineNo},${hits}`);
      lf += 1;
      if (hits > 0) lh += 1;
    }
    lines.push(`LF:${lf}`);
    lines.push(`LH:${lh}`);
    lines.push("end_of_record");
  }
  return `${lines.join("\n")}\n`;
}

export function summariseReport(report) {
  let covered = 0;
  let total = 0;
  for (const record of report.values()) {
    for (const hits of record.lines.values()) {
      total += 1;
      if (hits > 0) covered += 1;
    }
  }
  return {
    covered,
    total,
    pct: total === 0 ? "0.00" : ((covered * 100) / total).toFixed(2),
  };
}

function getOrCreate(report, filePath) {
  let record = report.get(filePath);
  if (!record) {
    record = { lines: new Map() };
    report.set(filePath, record);
  }
  return record;
}

function toRelativeSourcePath(filePath) {
  const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath);
  const relative = path.relative(repoRoot, absolute).split(path.sep).join("/");
  if (relative.startsWith("..")) {
    return null;
  }
  if (!includeMatchers.some((matcher) => matcher.test(relative))) {
    return null;
  }
  if (excludeMatchers.some((matcher) => matcher.test(relative))) {
    return null;
  }
  return relative;
}

function globToRegExp(glob) {
  const normalized = glob.split(path.sep).join("/");
  let regex = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    const next = normalized[index + 1];
    if (char === "*" && next === "*") {
      regex += ".*";
      index += 1;
      continue;
    }
    if (char === "*") {
      regex += "[^/]*";
      continue;
    }
    if (char === "?") {
      regex += ".";
      continue;
    }
    if ("\\.^$+{}()|[]".includes(char)) {
      regex += `\\${char}`;
      continue;
    }
    regex += char;
  }
  regex += "$";
  return new RegExp(regex);
}
