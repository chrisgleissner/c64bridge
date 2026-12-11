#!/usr/bin/env node
// Physical knowledge cases (doc/knowledge/conventions.md section 6). Run by hand only:
//   npm run hil:knowledge -- --target u64|c64u|u2|vice [--host <address>] [--password <pw>] [--rig-host <address>]
//     [--case <name>]... [--repeat N] [--list] [--dry-run] [--no-ledger] [--allow-dirty]
// The host comes from --host, else from the C64 Bridge configuration (c64u.host; u2.host for --target u2), else the bench
// default in device.mjs; the device's /v1/info product must be the target's family before anything is written.
// --target u2 runs on an Ultimate II-family cartridge in the cartridge port of a C64 Ultimate (--rig-host, else c64u.host
// of the configuration, else the bench C64U), whose /v1/info must answer as a C64 Ultimate. Before the first case the
// runner sets the C64U's Cartridge Preference to External at runtime (never saved to flash) and resets the C64U; after
// the run it sets the original value back, resets again and requires an empty C64U snapshot diff (../u2rig.mjs).
// A case runs on a target when its `targets` list it and none of its `needs` is a feature the target lacks
// (MISSING_FEATURES); other cases are skipped with the reason.
// Takes /tmp/1541ultimate-device-locks/<target>.lock with `flock -n` for the whole run and stops if it is held; a u2 run
// takes u2.lock and c64u.lock, because both devices are one machine.
// Each case run appends one row to evidence/ledger.jsonl with a verdict per assertion ID (verdicts.mjs); raw output goes
// to ~/.c64bridge/knowledge/. A case that lists an ID without a check is refused.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPO } from "../session.mjs";
import { parseTsv } from "../../knowledge.mjs";
import { checkU2Rig, diffSnapshots, enterU2Rig, leaveU2Rig, preflightU2Rig, restoreSnapshot, rigAdapter } from "../u2rig.mjs";
import { HOSTS, makeContext, ultimateBackend, viceBackend } from "./device.mjs";
import { computeVerdicts, idsWithoutCheck, settleVerdicts } from "./verdicts.mjs";

const CASES_DIR = path.join(REPO, "scripts/hil/knowledge/cases");
const LOCK_DIR = "/tmp/1541ultimate-device-locks";
const OUT_ROOT = path.join(os.homedir(), ".c64bridge", "knowledge");
const TARGETS = ["u64", "c64u", "u2", "vice"];

function parseArgs(argv) {
  const a = { cases: [], targets: [], repeat: 1, list: false, dryRun: false, ledger: true, allowDirty: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--target") a.targets.push(argv[++i]);
    else if (k === "--host") a.host = argv[++i];
    else if (k === "--password") a.password = argv[++i];
    else if (k === "--rig-host") a.rigHost = argv[++i];
    else if (k === "--allow-dirty") a.allowDirty = true;
    else if (k === "--case") a.cases.push(argv[++i]);
    else if (k === "--repeat") a.repeat = Number(argv[++i]);
    else if (k === "--list") a.list = true;
    else if (k === "--dry-run") a.dryRun = true;
    else if (k === "--no-ledger") a.ledger = false;
    else throw new Error(`unknown argument ${k}`);
  }
  for (const t of a.targets) if (!TARGETS.includes(t)) throw new Error(`--target must be one of ${TARGETS.join(", ")}`);
  if (!(a.repeat >= 1)) throw new Error("--repeat must be at least 1");
  if (a.host && a.targets.filter((t) => t !== "vice").length > 1) throw new Error("--host names one device; give one Ultimate --target with it");
  return a;
}

/** A section (c64u or u2) of the C64 Bridge configuration (C64BRIDGE_CONFIG, ./.c64bridge.json, ~/.c64bridge.json), or {}. */
function bridgeConfig(section = "c64u") {
  for (const f of [process.env.C64BRIDGE_CONFIG, path.join(process.cwd(), ".c64bridge.json"), path.join(os.homedir(), ".c64bridge.json")].filter(Boolean)) {
    try { const j = JSON.parse(fs.readFileSync(f, "utf8")); if (j[section]) return j[section]; } catch { /* next */ }
  }
  return {};
}

/**
 * Device features a case can name in `needs`, and the targets that lack them, with the reason. The U2 family's REST API
 * is a firmware subset of the C64U/U64 one (README.md, doc/u2/u2-openapi.yaml): no machine:input, machine:debugreg,
 * machine:poweroff or data streams. Its configuration has none of the U64-family categories named here (GET /v1/configs
 * of the U2+L 3.15a lists 13 categories without them).
 */
const U2_API = "not in the U2 REST API, doc/u2/u2-openapi.yaml";
const U2_CONFIG = "configuration category absent on the U2 family";
export const MISSING_FEATURES = Object.freeze({
  u2: Object.freeze({
    "machine:input": U2_API, "machine:debugreg": U2_API, "machine:poweroff": U2_API, streams: U2_API,
    "config:U64 Specific Settings": U2_CONFIG, "config:SID Addressing": U2_CONFIG,
  }),
});
export const FEATURES = Object.freeze([...new Set(Object.values(MISSING_FEATURES).flatMap((m) => Object.keys(m)))]);

/** Registry targets per assertion ID (doc/knowledge/assertions/*.tsv), without firmware labels. */
export function registryTargets(dir = path.join(REPO, "doc/knowledge/assertions")) {
  const out = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".tsv"))) {
    for (const row of parseTsv(fs.readFileSync(path.join(dir, f), "utf8")).rows) out.set(row.id, String(row.targets ?? "").split(",").map((t) => t.trim().replace(/@.*$/, "")).filter(Boolean));
  }
  return out;
}

/**
 * Whether case `c` runs on `target`: { applies, reason }. A case applies when its `targets` list the target and none of its
 * `needs` is a feature the target lacks. The reason of a skipped case names the missing features, or says that the case
 * does not list the target and, with `registry` (registryTargets), which of its IDs the registry states for the target.
 */
export function applicability(c, target, registry) {
  const lacks = MISSING_FEATURES[target] ?? {};
  const missing = (c.needs ?? []).filter((f) => lacks[f]);
  if (missing.length) return { applies: false, reason: `needs ${missing.map((f) => `${f} (${lacks[f]})`).join(", ")}` };
  if (c.targets.includes(target)) return { applies: true, reason: "" };
  let reason = `the case does not list ${target} in its targets`;
  if (registry) {
    const ids = c.assertions.filter((id) => { const t = registry.get(id) ?? []; return t.includes(target) || t.includes("any"); });
    reason += ids.length ? `; registry targets of ${ids.join(" ")} include ${target}, but the case is not written for it` : `; no ID of the case names ${target} in the registry`;
  }
  return { applies: false, reason };
}

/** Splits cases into those that run on `target` and those skipped with a reason. */
export function casesFor(cases, target, registry) {
  const run = [], skipped = [];
  for (const c of cases) {
    const a = applicability(c, target, registry);
    if (a.applies) run.push(c); else skipped.push({ name: c.name, reason: a.reason });
  }
  return { run, skipped };
}

const runGit = (args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/**
 * Git blob ids of the code a case run depends on and whether any differs from HEAD (review cycle 2, finding 3). `git`
 * runs git with the given arguments and returns its output; tests pass a fake.
 */
export function codeProvenance(files, git = runGit) {
  const code = {};
  let dirty = false;
  for (const f of files) {
    const rel = path.relative(REPO, f).split(path.sep).join("/");
    code[rel] = git(["hash-object", "--", rel]);
    let head = "";
    try { head = git(["rev-parse", `HEAD:${rel}`]); } catch { head = ""; }
    if (head !== code[rel]) dirty = true;
  }
  return { code, dirty };
}

/**
 * The repository files a case run depends on: the entry files and, transitively, every relative static import (`import
 * ... from "./x"`, `export ... from`, `import("./x")` with a literal) and every repository file written as one literal
 * `path.join(REPO, "<path>")` (a module loaded with tsImport, or a data file that a case file reads). A TypeScript import written with ".js" resolves to the ".ts"
 * source. Package imports are not followed (package-lock.json pins them). Review cycle 3, M6: the blob ids
 * must cover the request tables and programs a case imports and the assembler it uses, not only the case file.
 * Only code files (CODE_FILE) are recorded, except a data file named by a literal in a case file itself (the VICE oracle
 * of vic-cia-hw): the data files that imported modules read (scripts/knowledge.mjs reads evidence/ledger.jsonl,
 * doc/knowledge/inventory.tsv and the CI workflow) change with every run that appends a ledger row and would make the
 * next run dirty.
 */
const CODE_FILE = /\.(?:mjs|js|cjs|ts)$/;
export function dependencyFiles(entries, read = (f) => fs.readFileSync(f, "utf8")) {
  const seen = new Set();
  const todo = entries.map((f) => path.resolve(f));
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    let text;
    try { text = read(f); } catch { continue; }
    // Relative imports, and repository paths that a module loads at run time with path.join(REPO, "<path>") (review cycle
    // 4, finding 8: device.mjs loads the VICE monitor client src/vice/*.ts and the assembler through tsImport).
    const deps = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((m) => path.resolve(path.dirname(f), m[1]))
      // A data file that a case file reads at run time, such as the VICE oracle of vic-cia-hw, is part of the code that
      // measured (review cycle 5, m3); a data file that another module reads is not (CODE_FILE).
      .concat([...text.matchAll(/\bpath\.join\(\s*REPO\s*,\s*["']([\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]+)["']\s*\)/g)].map((m) => path.join(REPO, m[1]))
        .filter((dep) => CODE_FILE.test(dep) || path.dirname(f) === CASES_DIR));
    for (let dep of deps) {
      // A ".js" import of a TypeScript module names the ".ts" source, also when a build left an ignored ".js" beside it.
      if (/\.js$/.test(dep) && fs.existsSync(dep.replace(/\.js$/, ".ts"))) dep = dep.replace(/\.js$/, ".ts");
      if (dep.startsWith(REPO + path.sep) && fs.existsSync(dep)) todo.push(dep);
    }
  }
  return [...seen].filter((f) => fs.existsSync(f)).sort();
}

/** Marks the buffered rows of a run whose configuration differed afterwards; they are appended only after this. */
export function markConfigDiff(rows, diff) {
  if (!diff.length) return rows;
  return rows.map((r) => {
    const result = r.result === "pass" ? "error" : r.result;
    return { ...r, result, ...(r.verdicts ? { verdicts: settleVerdicts(r.verdicts, result) } : {}), configDiffers: diff };
  });
}

export async function loadCases(casesDir = CASES_DIR) {
  const out = new Map();
  for (const f of fs.readdirSync(casesDir).filter((f) => f.endsWith(".mjs")).sort()) {
    const mod = (await import(pathToFileURL(path.join(casesDir, f)).href)).default;
    const name = f.replace(/\.mjs$/, "");
    for (const k of ["assertions", "targets", "description", "run"]) if (!(k in mod)) throw new Error(`case ${name} lacks ${k}`);
    const unknownNeeds = (mod.needs ?? []).filter((f) => !FEATURES.includes(f));
    if (unknownNeeds.length) throw new Error(`case ${name} needs unknown features ${unknownNeeds.join(", ")} (known: ${FEATURES.join(", ")})`);
    for (const t of mod.targets) {
      const lacking = (mod.needs ?? []).filter((f) => MISSING_FEATURES[t]?.[f]);
      if (lacking.length) throw new Error(`case ${name} lists ${t} but needs ${lacking.join(", ")}, which ${t} lacks`);
    }
    const unchecked = idsWithoutCheck(fs.readFileSync(path.join(casesDir, f), "utf8"), mod.assertions);
    if (unchecked.length) throw new Error(`case ${name} lists ${unchecked.join(", ")} without a check (ctx.check with the ID, or ctx.notApplicable)`);
    out.set(name, { ...mod, name, assertions: mod.assertions.map((id) => id.replace(/^A:/, "")) });
  }
  return out;
}

const gitHead = () => { try { return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(); } catch { return "unknown"; } };
let lastTs = "";
/** Millisecond timestamps, strictly increasing within the process; knowledge:check refuses duplicates across processes. */
function uniqueTs() {
  let ts = new Date().toISOString();
  while (ts <= lastTs) ts = new Date(Date.parse(ts) + 1).toISOString();
  return (lastTs = ts);
}

/**
 * Emulator command-line options that the selected cases ask for (`viceArgs`). The emulator starts once per run, so cases
 * that give options must give the same list; an error names the cases that differ.
 */
export function viceArgsFor(cases) {
  const asked = cases.filter((c) => c.viceArgs?.length);
  const first = asked[0];
  for (const c of asked) if (JSON.stringify(c.viceArgs) !== JSON.stringify(first.viceArgs)) throw new Error(`cases ${first.name} and ${c.name} ask for different emulator options (${first.viceArgs.join(" ")} / ${c.viceArgs.join(" ")}); run them separately`);
  return first ? [...first.viceArgs] : [];
}

/** Lock files of a run on `target`: the target's own, and for u2 also the C64U's, whose cartridge port holds the U2. */
export function lockFiles(target, lockDir = LOCK_DIR) {
  if (target === "vice") return [];
  return (target === "u2" ? ["u2", "c64u"] : [target]).map((t) => path.join(lockDir, `${t}.lock`));
}

/** `child` (argv array) nested under `flock -n -E 75` on every lock file: exit code 75 when any lock is held. */
export function lockCommand(locks, child) {
  return locks.reduceRight((inner, lock) => ["flock", "-n", "-E", "75", lock, ...inner], child);
}

/**
 * Re-run this process under `flock -n` on the target's lock files. Returns the exit code, or null when already locked.
 * opts (tests): lockDir, and child (the command to run under the locks instead of this runner).
 */
export function underLock(target, { lockDir = LOCK_DIR, child, stdio = "inherit" } = {}) {
  if (target === "vice" || process.env.HIL_KNOWLEDGE_LOCK === target) return null;
  fs.mkdirSync(lockDir, { recursive: true });
  const locks = lockFiles(target, lockDir);
  for (const lock of locks) if (!fs.existsSync(lock)) fs.writeFileSync(lock, "");
  const argv = process.argv.slice(2).filter((x, i, all) => !(x === "--target" || all[i - 1] === "--target"));
  const [cmd, ...rest] = lockCommand(locks, child ?? [process.execPath, process.argv[1], "--target", target, ...argv]);
  const r = spawnSync(cmd, rest, { stdio, env: { ...process.env, HIL_KNOWLEDGE_LOCK: target } });
  if (r.status === 75) { console.error(`${locks.join(" or ")} is held by another session; ${target} not used.`); return 75; }
  return r.status ?? 1;
}

/**
 * Runs the cases on one target and returns the number of failed runs. deps (tests): { backend, rigBackend, outRoot,
 * ledgerPath } replace the device backend, the backend of the C64U that holds the U2 (target u2), the output root
 * ~/.c64bridge/knowledge and evidence/ledger.jsonl.
 */
export async function runTarget(target, cases, args, deps = {}) {
  const outRoot = deps.outRoot ?? OUT_ROOT;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(outRoot, target, stamp);
  const workDir = path.join(outRoot, "work");
  fs.mkdirSync(workDir, { recursive: true });
  const cfg = bridgeConfig(target === "u2" ? "u2" : "c64u");
  const host = args.host ?? cfg.host ?? HOSTS[target];
  if (target !== "vice") console.log(`# ${target}: host ${host}${args.host ? "" : cfg.host ? " (C64 Bridge configuration)" : " (bench default; give --host)"}`);
  const be = deps.backend ?? (target === "vice" ? await viceBackend({ workDir, extraArgs: viceArgsFor(cases) }) : await ultimateBackend(target, { host, password: args.password ?? cfg.networkPassword }));
  // The U2 sits in the cartridge port of a C64U: both devices answer /v1/info with their product before anything is written.
  let rigBe;
  if (target === "u2") {
    const hostCfg = bridgeConfig("c64u");
    const rigHost = args.rigHost ?? hostCfg.host ?? HOSTS.c64u;
    console.log(`# u2 rig: C64U host ${rigHost}${args.rigHost ? "" : hostCfg.host ? " (C64 Bridge configuration)" : " (bench default; give --rig-host)"}`);
    rigBe = deps.rigBackend ?? await ultimateBackend("c64u", { host: rigHost, password: hostCfg.networkPassword });
  }
  const rig = rigBe ? { info: rigBe.info, adapter: rigAdapter(rigBe), state: undefined } : undefined;
  const revision = gitHead();
  const product = be.info.product, firmware = be.info.firmware_version, core = be.info.core_version, fpga = be.info.fpga_version;
  // The firmware version string alone does not identify a build: a development build can report a release
  // version (the bench U64 reports 3.15a from a later master commit). Record the commit the device reports.
  const gitCommitHash = be.info.git_commit_hash ?? "";
  console.log(`# ${target}: ${product} firmware ${firmware} (git ${gitCommitHash || "not reported"}) core ${core ?? "not reported"} fpga ${fpga}; raw output ${outDir}`);
  const before = await be.snapshot();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "config-before.json"), JSON.stringify(before, null, 2));
  // Identity of the C64U that holds the U2, recorded in every u2 row: its C64 core runs the case programs.
  const rigRecord = rig && { product: rig.info.product, firmware: rig.info.firmware_version, git_commit_hash: rig.info.git_commit_hash ?? "", core: rig.info.core_version, fpga: rig.info.fpga_version };
  let failed = 0;
  const rows = [];
  // The runner itself, the case and everything they import, and the assembler that device.mjs loads from src/.
  const common = [fileURLToPath(import.meta.url), path.join(REPO, "src/tools/translation/assembler.ts")];
  // A case reaches the device not only through the guarded ctx helpers but also through its own REST, FTP and socket
  // requests, which abort() cannot stop. After a timeout the run therefore ends: no further case or repetition runs, and
  // the process exits once the rows are written, which ends the case (review cycle 5, M5).
  let timedOut = "";
  try {
    if (rig) {
      rig.state = await enterU2Rig(rig.adapter);
      if (rig.state.setError) throw new Error(`u2 rig: setting the C64U Cartridge Preference to External failed: ${rig.state.setError}`);
      await preflightU2Rig(rig.state, () => checkU2Rig(be, { workDir, artifactDir: outDir }));
      rigRecord.cartridgePreference = `${rig.state.original} -> External${rig.state.changed ? " (RAM only, C64U reset)" : " (already External)"}`;
      console.log(`# u2 rig: ${rig.info.product} firmware ${rig.info.firmware_version} (git ${rig.info.git_commit_hash}) core ${rig.info.core_version}; Cartridge Preference ${rigRecord.cartridgePreference}`);
    }
    cases: for (const c of cases) {
      const prov = codeProvenance(dependencyFiles([path.join(CASES_DIR, `${c.name}.mjs`), ...common]));
      if (prov.dirty && args.ledger && !args.allowDirty) throw new Error(`the code of case ${c.name} differs from HEAD (${Object.keys(prov.code).join(", ")}); commit it, or pass --allow-dirty to record its blob ids with dirty: true`);
      for (let rep = 1; rep <= args.repeat; rep++) {
        const artifactDir = path.join(outDir, `${c.name}${args.repeat > 1 ? `-${rep}` : ""}`);
        const run = makeContext(target, be, { workDir, artifactDir, recordFixtures: args.ledger });
        const started = Date.now();
        let result = "pass", error, timer;
        try {
          await Promise.race([
            c.run(run.ctx),
            new Promise((_, rej) => { timer = setTimeout(() => { timedOut = c.name; run.abort(`case timeout ${c.timeoutMs ?? 300000} ms`); rej(new Error(`case timeout ${c.timeoutMs ?? 300000} ms`)); }, c.timeoutMs ?? 300000); timer.unref(); }),
          ]);
          if (run.failures.length) result = "fail";
        } catch (e) { result = "error"; error = String(e?.stack ?? e); }
        finally { clearTimeout(timer); run.abort("case ended"); }
        const computed = computeVerdicts(c.assertions, { checks: run.checks, notApplicable: run.notApplicable });
        const { unknown } = computed;
        if (unknown.length) { result = "error"; error = `${error ?? ""}\nchecks name IDs that the case does not list: ${unknown.join(", ")}`.trim(); }
        if (computed.conflicting.length) { result = "error"; error = `${error ?? ""}\nIDs both checked and recorded as not applicable on this target: ${computed.conflicting.join(", ")}`.trim(); }
        let restored = [];
        try { restored = await run.restore(); if (target !== "vice" && !c.noReset) await be.reset(); }
        catch (e) { result = "error"; error = `${error ?? ""}\nrestore failed: ${e}`; }
        const verdicts = settleVerdicts(computed.verdicts, result);
        const row = {
          ts: uniqueTs(), stage: "knowledge", claim: c.description, assertions: c.assertions, verdicts, case: `hil:knowledge/${c.name}`,
          target, product, firmware, git_commit_hash: gitCommitHash, core, fpga, ...(rigRecord ? { rig: rigRecord } : {}), revision, code: prov.code, dirty: prov.dirty,
          command: `npm run hil:knowledge -- --target ${target} --case ${c.name}`,
          result, observed: run.observed, expected: run.expected, ...(run.notApplicable.length ? { notApplicable: run.notApplicable } : {}),
          ...(run.failures.length ? { failures: run.failures } : {}), ...(error ? { error: error.slice(0, 2000) } : {}),
          ...(restored.length ? { restored } : {}), ms: Date.now() - started, artifact: artifactDir.replace(os.homedir(), "~"),
        };
        fs.mkdirSync(artifactDir, { recursive: true });
        fs.writeFileSync(path.join(artifactDir, "ledger-row.json"), JSON.stringify(row, null, 2));
        rows.push(row);
        if (result !== "pass") failed++;
        const notPass = Object.entries(verdicts).filter(([, v]) => v !== "pass").map(([id, v]) => `${id}=${v}`);
        console.log(`${result.padEnd(5)} ${c.name} (${row.ms} ms)${notPass.length ? ` [${notPass.join(" ")}]` : ""}${run.failures.length ? `\n  ${run.failures.join("\n  ")}` : ""}${error ? `\n  ${error.split("\n")[0]}` : ""}`);
        if (timedOut) {
          const rest = cases.slice(cases.indexOf(c) + 1).map((x) => x.name);
          console.error(`case ${c.name} timed out; it may still be reaching the device, so the run ends here${rest.length || rep < args.repeat ? ` (not run: ${[...(rep < args.repeat ? [`${c.name} repetitions ${rep + 1}-${args.repeat}`] : []), ...rest].join(", ")})` : ""}`);
          failed++;
          break cases;
        }
      }
    }
  } finally {
    // Rows are appended only after the snapshot comparison: when the configuration differs, every row of the run carries
    // configDiffers, which knowledge:check refuses to cite (review cycle 2, finding 9).
    let d = [];
    try {
      if (target !== "vice") {
        const after = await be.snapshot();
        fs.writeFileSync(path.join(outDir, "config-after.json"), JSON.stringify(after, null, 2));
        d = diffSnapshots(before, after);
        if (d.length) {
          failed++;
          console.error(`CONFIGURATION DIFFERS AFTER THE RUN:\n  ${d.join("\n  ")}`);
          // Leave the shared device as it was found: the rows keep configDiffers (uncitable), but the next run must not
          // take the changed state as its baseline.
          const back = await restoreSnapshot(be, before, after);
          const left = diffSnapshots(before, await be.snapshot());
          console.error(`runner wrote back ${back.restored.length} item(s)${back.failed.length ? `; not restored: ${back.failed.join("; ")}` : ""}; ${left.length ? `still differing: ${left.join("; ")}` : "configuration now equals the snapshot"}`);
        }
        else console.log("configuration restored (snapshot diff empty)");
      }
    } catch (e) { d = [`snapshot after the run failed: ${e}`]; failed++; console.error(d[0]); }
    // The C64U that holds the U2 gets its Cartridge Preference back, and its configuration must equal the snapshot taken
    // before the change; otherwise the rows carry the difference in configDiffers like a difference of the U2.
    if (rig?.state) {
      const left = await leaveU2Rig(rig.adapter, rig.state);
      if (left.clean) console.log(`C64U Cartridge Preference ${rig.state.changed ? `set back to ${rig.state.original}` : `left at ${rig.state.original}`}; C64U configuration restored (snapshot diff empty)`);
      else {
        const rd = [...left.problems, ...left.diff].map((x) => `C64U ${x}`);
        failed++;
        d = [...d, ...rd];
        console.error(`C64U CONFIGURATION DIFFERS AFTER THE RUN:\n  ${rd.join("\n  ")}`);
      }
    }
    if (args.ledger) for (const row of markConfigDiff(rows, d)) fs.appendFileSync(deps.ledgerPath ?? path.join(REPO, "evidence/ledger.jsonl"), `${JSON.stringify(row)}\n`);
    await be.close();
    await rigBe?.close();
  }
  return failed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const all = await loadCases();
  for (const n of args.cases) if (!all.has(n)) throw new Error(`no case ${n}; --list shows the cases`);
  const selected = [...all.values()].filter((c) => !args.cases.length || args.cases.includes(c.name));
  if (args.list || !args.targets.length) {
    for (const c of selected) console.log(`${c.name.padEnd(24)} [${c.targets.join(",")}]${c.needs?.length ? ` needs ${c.needs.join(", ")}` : ""} ${c.assertions.join(" ") || "(no ID)"}\n  ${c.description}`);
    if (!args.list) console.log("\nGive --target to run.");
    return 0;
  }
  let status = 0;
  const registry = registryTargets();
  for (const target of args.targets) {
    const { run: cases, skipped } = casesFor(selected, target, registry);
    // A skipped case writes no ledger row: it ran no check on the target. (Printed once: by the process that runs the cases.)
    const printSkipped = () => { for (const sk of skipped) console.log(`skip  ${sk.name} on ${target}: ${sk.reason}`); };
    if (args.dryRun) { printSkipped(); console.log(`${target}: ${cases.map((c) => c.name).join(", ") || "(none)"}`); continue; }
    if (!cases.length) { printSkipped(); console.log(`${target}: no selected case targets it`); continue; }
    const locked = underLock(target);
    if (locked !== null) { status ||= locked; continue; }
    printSkipped();
    status ||= (await runTarget(target, cases, args)) ? 1 : 0;
  }
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((s) => process.exit(s), (e) => { console.error(e?.stack ?? e); process.exit(2); });
}
