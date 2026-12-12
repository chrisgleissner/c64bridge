// Every file that a knowledge case run depends on must be tracked in git: the runner refuses to write a ledger row when a
// recorded file differs from HEAD, and a file ignored by git (such as a build output in dist/) always differs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dependencyFiles } from "../scripts/hil/knowledge/run.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const casesDir = path.join(REPO, "scripts/hil/knowledge/cases");
const tracked = new Set(execFileSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8", maxBuffer: 64 << 20 }).split("\n"));

for (const f of fs.readdirSync(casesDir).filter((f) => f.endsWith(".mjs")).sort()) {
  test(`case ${f}: every dependency file is tracked in git`, () => {
    const deps = dependencyFiles([path.join(casesDir, f), path.join(REPO, "scripts/hil/knowledge/run.mjs")]);
    const untracked = deps.map((d) => path.relative(REPO, d).split(path.sep).join("/")).filter((d) => !tracked.has(d));
    assert.deepEqual(untracked, []);
  });
}
