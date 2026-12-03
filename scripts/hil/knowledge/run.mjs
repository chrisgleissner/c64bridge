#!/usr/bin/env node
// Physical knowledge cases (doc/knowledge/conventions.md section 6). Run by hand only:
//   npm run hil:knowledge -- --target u64|c64u|vice [--case <name>]... [--repeat N] [--list] [--dry-run]
// Takes /tmp/1541ultimate-device-locks/<target>.lock with `flock -n` for the whole run and stops if it is held.
// Each case run appends one row to evidence/ledger.jsonl with a verdict per assertion ID (verdicts.mjs); raw output goes
// to ~/.c64bridge/knowledge/. A case that lists an ID without a check is refused.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../session.mjs";
import { makeContext, ultimateBackend, viceBackend } from "./device.mjs";
import { computeVerdicts, idsWithoutCheck } from "./verdicts.mjs";

const CASES_DIR = path.join(REPO, "scripts/hil/knowledge/cases");
const LOCK_DIR = "/tmp/1541ultimate-device-locks";
const OUT_ROOT = path.join(os.homedir(), ".c64bridge", "knowledge");
const TARGETS = ["u64", "c64u", "vice"];

function parseArgs(argv) {
  const a = { cases: [], targets: [], repeat: 1, list: false, dryRun: false, ledger: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--target") a.targets.push(argv[++i]);
    else if (k === "--case") a.cases.push(argv[++i]);
    else if (k === "--repeat") a.repeat = Number(argv[++i]);
    else if (k === "--list") a.list = true;
    else if (k === "--dry-run") a.dryRun = true;
    else if (k === "--no-ledger") a.ledger = false;
    else throw new Error(`unknown argument ${k}`);
  }
  for (const t of a.targets) if (!TARGETS.includes(t)) throw new Error(`--target must be one of ${TARGETS.join(", ")}`);
  if (!(a.repeat >= 1)) throw new Error("--repeat must be at least 1");
  return a;
}

export async function loadCases() {
  const out = new Map();
  for (const f of fs.readdirSync(CASES_DIR).filter((f) => f.endsWith(".mjs")).sort()) {
    const mod = (await import(pathToFileURL(path.join(CASES_DIR, f)).href)).default;
    const name = f.replace(/\.mjs$/, "");
    for (const k of ["assertions", "targets", "description", "run"]) if (!(k in mod)) throw new Error(`case ${name} lacks ${k}`);
    const unchecked = idsWithoutCheck(fs.readFileSync(path.join(CASES_DIR, f), "utf8"), mod.assertions);
    if (unchecked.length) throw new Error(`case ${name} lists ${unchecked.join(", ")} without a check (ctx.check with the ID, or ctx.notApplicable)`);
    out.set(name, { ...mod, name, assertions: mod.assertions.map((id) => id.replace(/^A:/, "")) });
  }
  return out;
}

const gitHead = () => { try { return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(); } catch { return "unknown"; } };
let lastTs = "";
function uniqueTs() {
  let ts = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  while (ts <= lastTs) ts = new Date(Date.parse(ts) + 1000).toISOString().replace(/\.\d+Z$/, "Z");
  return (lastTs = ts);
}

/** Re-run this process under `flock -n` on the target's lock file. Returns the exit code, or null when already locked. */
function underLock(target) {
  if (target === "vice" || process.env.HIL_KNOWLEDGE_LOCK === target) return null;
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  const lock = path.join(LOCK_DIR, `${target}.lock`);
  if (!fs.existsSync(lock)) fs.writeFileSync(lock, "");
  const argv = process.argv.slice(2).filter((x, i, all) => !(x === "--target" || all[i - 1] === "--target"));
  const r = spawnSync("flock", ["-n", "-E", "75", lock, process.execPath, process.argv[1], "--target", target, ...argv], {
    stdio: "inherit", env: { ...process.env, HIL_KNOWLEDGE_LOCK: target },
  });
  if (r.status === 75) { console.error(`${lock} is held by another session; ${target} not used.`); return 75; }
  return r.status ?? 1;
}

function diffSnapshots(a, b) {
  const d = [];
  for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) {
    for (const k of new Set([...Object.keys(a[c] ?? {}), ...Object.keys(b[c] ?? {})])) {
      if (JSON.stringify(a[c]?.[k]) !== JSON.stringify(b[c]?.[k])) d.push(`${c}/${k}: ${JSON.stringify(a[c]?.[k])} -> ${JSON.stringify(b[c]?.[k])}`);
    }
  }
  return d;
}

async function runTarget(target, cases, args) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(OUT_ROOT, target, stamp);
  const workDir = path.join(OUT_ROOT, "work");
  fs.mkdirSync(workDir, { recursive: true });
  const be = target === "vice" ? await viceBackend({ workDir }) : await ultimateBackend(target);
  const revision = gitHead();
  const product = be.info.product, firmware = be.info.firmware_version, core = be.info.core_version, fpga = be.info.fpga_version;
  // The firmware version string alone does not identify a build: a development build can report a release
  // version (the bench U64 reports 3.15a from a later master commit). Record the commit the device reports.
  const gitCommitHash = be.info.git_commit_hash ?? "";
  console.log(`# ${target}: ${product} firmware ${firmware} (git ${gitCommitHash || "not reported"}) core ${core} fpga ${fpga}; raw output ${outDir}`);
  const before = await be.snapshot();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "config-before.json"), JSON.stringify(before, null, 2));
  let failed = 0;
  try {
    for (const c of cases) {
      for (let rep = 1; rep <= args.repeat; rep++) {
        const artifactDir = path.join(outDir, `${c.name}${args.repeat > 1 ? `-${rep}` : ""}`);
        const run = makeContext(target, be, { workDir, artifactDir });
        const started = Date.now();
        let result = "pass", error;
        try {
          await Promise.race([
            c.run(run.ctx),
            new Promise((_, rej) => setTimeout(() => rej(new Error(`case timeout ${c.timeoutMs ?? 300000} ms`)), c.timeoutMs ?? 300000).unref()),
          ]);
          if (run.failures.length) result = "fail";
        } catch (e) { result = "error"; error = String(e?.stack ?? e); }
        const { verdicts, unknown } = computeVerdicts(c.assertions, { checks: run.checks, notApplicable: run.notApplicable });
        if (unknown.length) { result = "error"; error = `${error ?? ""}\nchecks name IDs that the case does not list: ${unknown.join(", ")}`.trim(); }
        let restored = [];
        try { restored = await run.restore(); if (target !== "vice" && !c.noReset) await be.reset(); }
        catch (e) { result = "error"; error = `${error ?? ""}\nrestore failed: ${e}`; }
        const row = {
          ts: uniqueTs(), stage: "knowledge", claim: c.description, assertions: c.assertions, verdicts, case: `hil:knowledge/${c.name}`,
          target, product, firmware, git_commit_hash: gitCommitHash, core, fpga, revision,
          command: `npm run hil:knowledge -- --target ${target} --case ${c.name}`,
          result, observed: run.observed, expected: run.expected, ...(run.notApplicable.length ? { notApplicable: run.notApplicable } : {}),
          ...(run.failures.length ? { failures: run.failures } : {}), ...(error ? { error: error.slice(0, 2000) } : {}),
          ...(restored.length ? { restored } : {}), ms: Date.now() - started, artifact: artifactDir.replace(os.homedir(), "~"),
        };
        fs.mkdirSync(artifactDir, { recursive: true });
        fs.writeFileSync(path.join(artifactDir, "ledger-row.json"), JSON.stringify(row, null, 2));
        if (args.ledger) fs.appendFileSync(path.join(REPO, "evidence/ledger.jsonl"), `${JSON.stringify(row)}\n`);
        if (result !== "pass") failed++;
        const notPass = Object.entries(verdicts).filter(([, v]) => v !== "pass").map(([id, v]) => `${id}=${v}`);
        console.log(`${result.padEnd(5)} ${c.name} (${row.ms} ms)${notPass.length ? ` [${notPass.join(" ")}]` : ""}${run.failures.length ? `\n  ${run.failures.join("\n  ")}` : ""}${error ? `\n  ${error.split("\n")[0]}` : ""}`);
      }
    }
  } finally {
    if (target !== "vice") {
      const after = await be.snapshot();
      fs.writeFileSync(path.join(outDir, "config-after.json"), JSON.stringify(after, null, 2));
      const d = diffSnapshots(before, after);
      if (d.length) { failed++; console.error(`CONFIGURATION DIFFERS AFTER THE RUN:\n  ${d.join("\n  ")}`); }
      else console.log("configuration restored (snapshot diff empty)");
    }
    await be.close();
  }
  return failed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const all = await loadCases();
  for (const n of args.cases) if (!all.has(n)) throw new Error(`no case ${n}; --list shows the cases`);
  const selected = [...all.values()].filter((c) => !args.cases.length || args.cases.includes(c.name));
  if (args.list || !args.targets.length) {
    for (const c of selected) console.log(`${c.name.padEnd(24)} [${c.targets.join(",")}] ${c.assertions.join(" ") || "(no ID)"}\n  ${c.description}`);
    if (!args.list) console.log("\nGive --target to run.");
    return 0;
  }
  let status = 0;
  for (const target of args.targets) {
    const cases = selected.filter((c) => c.targets.includes(target));
    if (args.dryRun) { console.log(`${target}: ${cases.map((c) => c.name).join(", ") || "(none)"}`); continue; }
    if (!cases.length) { console.log(`${target}: no selected case targets it`); continue; }
    const locked = underLock(target);
    if (locked !== null) { status ||= locked; continue; }
    status ||= (await runTarget(target, cases, args)) ? 1 : 0;
  }
  return status;
}

main().then((s) => process.exit(s), (e) => { console.error(e?.stack ?? e); process.exit(2); });
