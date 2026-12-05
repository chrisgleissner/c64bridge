// One place for everything the VICE experiments of test/knowledge need: finding x64sc and its ROM images, the gating
// policy, the lock that serialises emulator runs, the display, and the command line of a launch.
//
// Gating policy (environment variable KNOWLEDGE_VICE):
//   1      the experiments MUST run: a missing x64sc, ROM image, display or tool, or an x64sc of another major.minor version
//          than the one doc/knowledge/sources.md names (KNOWLEDGE_VICE_MIN overrides it), is a test failure, not a skip (CI
//          sets it). whenViceAtLeast
//          then throws instead of skipping one assertion.
//   0      the experiments are skipped
//   unset  run when x64sc, its ROM images (with the SHA-256 registered in doc/knowledge/sources.md) and, for tests that
//          need one, a display or xvfb-run are available; otherwise skip, and the skip reason names what is missing
// Other variables: VICE_BINARY (x64sc to use), KNOWLEDGE_VICE_ROM_DIR (directory with C64/ and DRIVES/ holding the ROM
// images; launches get an XDG_DATA_HOME that makes VICE find them), C64_KNOWLEDGE_VICE_LOCK_HELD=1 (the caller already holds the lock, for
// example `flock /tmp/c64bridge-knowledge-vice.lock node scripts/run-tests.mjs ...`), FORCE_XVFB=1 (always use xvfb-run).
// ROM images for a VICE without them (Debian, Ubuntu): node scripts/fetch-vice-roms.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { __resolveViceBinaryForTests } from "../../src/device.js";
import { inspectInstalled, registeredRoms, viceReportedDirectory } from "../../scripts/fetch-vice-roms.mjs";
import { knowledgeTest } from "./knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const VICE_LOCK_FILE = "/tmp/c64bridge-knowledge-vice.lock";

/** "require" (KNOWLEDGE_VICE=1), "skip" (KNOWLEDGE_VICE=0) or "auto". */
export function knowledgeVicePolicy() {
  const value = (process.env.KNOWLEDGE_VICE ?? "").trim();
  if (value === "1") return "require";
  if (value === "0") return "skip";
  return "auto";
}

const hasCommand = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { stdio: "ignore" }).status === 0;
export const haveTool = hasCommand;

/** Whether launches go through xvfb-run: always with FORCE_XVFB=1, else when there is no DISPLAY. */
export function useXvfb() {
  return process.env.FORCE_XVFB === "1" || !process.env.DISPLAY;
}

/**
 * The VICE version the registry names: the release in the `VICE` row of the "Source code" table of
 * doc/knowledge/sources.md ("VICE 3.10 release source" gives "3.10"). KNOWLEDGE_VICE_MIN overrides it.
 */
export function requiredViceVersion(sourcesText = fs.readFileSync(path.join(root, "doc/knowledge/sources.md"), "utf8")) {
  const override = (process.env.KNOWLEDGE_VICE_MIN ?? "").trim();
  if (override) return override;
  const row = sourcesText.split(/\r?\n/).find((l) => l.startsWith("| `VICE` |")) ?? "";
  const version = /\bVICE (\d+\.\d+(?:\.\d+)?) release\b/.exec(row)?.[1];
  if (!version) throw new Error("doc/knowledge/sources.md has no `VICE` row that names a release (\"VICE <x.y> release source\")");
  return version;
}

/**
 * Under KNOWLEDGE_VICE=1 ("require"), the failure message for an emulator whose major.minor version is not the one
 * requiredViceVersion() names, else "". Another version fails there in both directions (review cycle 5, m8): its
 * behaviour would otherwise count as evidence for the facts pinned to the VICE 3.10 source.
 */
export function viceVersionProblem(vice, policy = knowledgeVicePolicy(), required = requiredViceVersion()) {
  if (policy !== "require") return "";
  const have = versionTuple(vice?.version), want = versionTuple(required);
  if (have && want && have[0] === want[0] && have[1] === want[1]) return "";
  return `KNOWLEDGE_VICE=1 but ${vice?.binary ?? "x64sc"} is VICE ${vice?.version ?? "of unknown version"}; the registry names VICE ${required} (set KNOWLEDGE_VICE_MIN to override)`;
}

/** "3.10" -> [3, 10]. */
const versionTuple = (text) => { const m = /(\d+)\.(\d+)/.exec(text ?? ""); return m ? [Number(m[1]), Number(m[2])] : null; };

let cache;
/**
 * { ok, reason, version, binary, romDir, ... } of the local x64sc. `display: true` also requires a display or xvfb-run.
 * `ok` is false with the first missing requirement as `reason`.
 */
export function viceAvailability({ display = false } = {}) {
  cache ??= probe();
  if (!cache.ok) return cache;
  if (display && useXvfb() && !hasCommand("xvfb-run")) return { ...cache, ok: false, reason: "no DISPLAY (or FORCE_XVFB=1) and xvfb-run is not installed" };
  return cache;
}

function probe() {
  let binary;
  try {
    binary = __resolveViceBinaryForTests({ envBinary: process.env.VICE_BINARY || undefined });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error), version: null, binary: null };
  }
  const run = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 20_000 });
  if (run.error || run.status !== 0) return { ok: false, reason: `${binary} is not installed or does not run`, version: null, binary };
  const versionText = `${run.stdout}${run.stderr}`.trim();
  const version = /VICE (\d+\.\d+(?:\.\d+)*)/.exec(versionText)?.[1] ?? null;
  const base = { ok: true, reason: "", version, binary, versionText, romDir: null, env: process.env };
  const override = process.env.KNOWLEDGE_VICE_ROM_DIR;
  const roms = registeredRoms();
  const dir = override || viceReportedDirectory(binary);
  if (!dir) return { ...base, ok: false, reason: `could not determine the system file directory of ${binary}; set KNOWLEDGE_VICE_ROM_DIR` };
  const problems = inspectInstalled(dir, roms).filter((r) => r.state !== "ok");
  if (problems.length) {
    const list = problems.map((r) => `${r.file} (${r.state === "missing" ? "missing" : "SHA-256 differs from doc/knowledge/sources.md"})`).join(", ");
    return { ...base, ok: false, romDir: dir, reason: `ROM images not usable in ${dir}: ${list}; install them with node scripts/fetch-vice-roms.mjs` };
  }
  // VICE (3.9 and 3.10) ignores -directory for its system files but searches $XDG_DATA_HOME/vice first. With
  // KNOWLEDGE_VICE_ROM_DIR the launches therefore get a private XDG_DATA_HOME whose vice/ directory links to the entries of that directory.
  // The user's VICE configuration (~/.config/vice/vicerc) would change the experiments, so launches get an empty private XDG_CONFIG_HOME.
  const env = { ...process.env, XDG_CONFIG_HOME: privateDirectory("knowledge-vice-config-") };
  env.XDG_STATE_HOME = privateDirectory("knowledge-vice-state-");
  fs.mkdirSync(path.join(env.XDG_STATE_HOME, "vice"));
  if (override) env.XDG_DATA_HOME = privateDataHome(override);
  return { ...base, romDir: dir, env };
}

function privateDirectory(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.once("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function privateDataHome(romDir) {
  const home = privateDirectory("knowledge-vice-data-");
  fs.mkdirSync(path.join(home, "vice"));
  for (const entry of fs.readdirSync(romDir)) fs.symlinkSync(path.join(path.resolve(romDir), entry), path.join(home, "vice", entry));
  return home;
}

/**
 * Arguments for every experiment: the default drive of x64sc 3.9 and 3.10 is a 1541-II, whose ROM (dos1541ii-251968-03.bin) is
 * not registered in doc/knowledge/sources.md and not installed by scripts/fetch-vice-roms.mjs. VICE switches a drive without its ROM
 * off, and then autostart cannot load a program. The registered 1541 ROM is used instead.
 */
export const VICE_DRIVE_ARGS = Object.freeze(["-drive8type", "1541"]);

/** True when the emulator's version is at least `minimum` ("3.10"). */
export function viceAtLeast(vice, minimum) {
  const have = versionTuple(vice?.version);
  const need = versionTuple(minimum);
  if (!have || !need) return false;
  return have[0] > need[0] || (have[0] === need[0] && have[1] >= need[1]);
}

const diagnostic = (t, message) => { if (typeof t?.diagnostic === "function") t.diagnostic(message); else console.error(message); };

/**
 * Starts a VICE test. Returns the availability record, or null after skipping `t` when the experiments cannot or must
 * not run. Under KNOWLEDGE_VICE=1 a missing requirement throws, so the test fails. `tools` are external commands
 * (for example "64tass") that the test needs besides x64sc. The VICE version is written to the test output.
 */
export function gateVice(t, { display = false, tools = [] } = {}) {
  const policy = knowledgeVicePolicy();
  if (policy === "skip") { t.skip("KNOWLEDGE_VICE=0"); return null; }
  const vice = viceAvailability({ display });
  const missingTool = tools.find((tool) => !hasCommand(tool));
  const reason = !vice.ok ? vice.reason : missingTool ? `${missingTool} is not installed` : "";
  if (reason) {
    if (policy === "require") throw new Error(`KNOWLEDGE_VICE=1 but the VICE experiments cannot run: ${reason}`);
    t.skip(reason);
    return null;
  }
  const tooOld = viceVersionProblem(vice, policy);
  if (tooOld) throw new Error(tooOld);
  diagnostic(t, `VICE ${vice.version ?? "unknown version"} (${vice.binary})`);
  return vice;
}

/**
 * Registers a knowledge test (see knowledgeTest) that runs the emulator. `fn(t, vice)` is not called when the
 * experiment is skipped. options: { display, tools } as for gateVice.
 */
export function viceKnowledgeTest(ids, title, options, fn) {
  return knowledgeTest(ids, title, async (t) => {
    const vice = gateVice(t, options);
    if (!vice) return;
    return fn(t, vice);
  });
}

/**
 * Runs `fn` when the emulator is at least `minimum`; on an older one only this assertion is skipped, with the reason in
 * the test output. Under KNOWLEDGE_VICE=1 an older emulator throws instead, so CI never skips such an assertion silently.
 * Returns fn's result, or undefined when skipped.
 */
export async function whenViceAtLeast(t, vice, minimum, reason, fn) {
  if (viceAtLeast(vice, minimum)) return fn();
  if (knowledgeVicePolicy() === "require") throw new Error(`KNOWLEDGE_VICE=1 but VICE ${vice?.version ?? "unknown"} is older than ${minimum}: ${reason}`);
  diagnostic(t, `skipped assertion on VICE ${vice.version} (needs ${minimum}): ${reason}`);
  return undefined;
}

/**
 * The command line of a launch: [flock] [xvfb-run -a] x64sc args. `timeoutSec` kills the launch's process group after that time. `lock: false` when the caller holds the lock
 * (withViceLock, C64_KNOWLEDGE_VICE_LOCK_HELD=1). Returns { command, args, env }; pass env to spawn.
 */
export function viceCommand(vice, args, { lock = true, display = true, timeoutSec = 0 } = {}) {
  const parts = [];
  if (lock && process.env.C64_KNOWLEDGE_VICE_LOCK_HELD !== "1") parts.push("flock", VICE_LOCK_FILE);
  // GNU timeout signals its whole process group, so a hung emulator and its xvfb-run cannot outlive the call (spawnSync only kills its direct child).
  if (timeoutSec > 0) parts.push("timeout", "-k", "5", String(timeoutSec));
  if (display && useXvfb()) parts.push("xvfb-run", "-a");
  parts.push(vice.binary, ...args);
  return { command: parts[0], args: parts.slice(1), env: vice.env };
}

/** Runs a command to completion under the VICE lock (spawnSync). */
export function runLockedSync(command, args, options = {}) {
  if (process.env.C64_KNOWLEDGE_VICE_LOCK_HELD === "1") return spawnSync(command, args, options);
  return spawnSync("flock", [VICE_LOCK_FILE, command, ...args], options);
}

let held = 0;
let queue = Promise.resolve();

/** Takes the lock (flock on /tmp/c64bridge-knowledge-vice.lock) and returns a function that releases it. */
export async function acquireViceLock({ timeoutMs = 20 * 60_000 } = {}) {
  if (process.env.C64_KNOWLEDGE_VICE_LOCK_HELD === "1") return () => {};
  const previous = queue;
  let release;
  queue = new Promise((resolve) => { release = resolve; });
  await previous; // one holder at a time inside this process
  const child = spawn("flock", ["-x", VICE_LOCK_FILE, "sh", "-c", "echo locked; cat"], { stdio: ["pipe", "pipe", "ignore"] });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`could not take ${VICE_LOCK_FILE} within ${timeoutMs} ms`)), timeoutMs);
      child.stdout.once("data", () => { clearTimeout(timer); resolve(); });
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", () => { clearTimeout(timer); reject(new Error("flock exited before the lock was taken")); });
    });
  } catch (error) {
    child.kill("SIGKILL");
    release();
    throw error;
  }
  held += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held -= 1;
    child.stdin.end(); // `cat` ends, flock exits and drops the lock
    child.once("close", release);
    setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  };
}

/** Runs `fn` while holding the VICE lock. Honours C64_KNOWLEDGE_VICE_LOCK_HELD=1. */
export async function withViceLock(fn, options) {
  const release = await acquireViceLock(options);
  try {
    return await fn();
  } finally {
    release();
  }
}

export const viceLockHeldByThisProcess = () => held > 0;

/** VICE data directories (parents of C64/ and DRIVES/) that may hold the ROM images, best first. */
export function romSearchDirectories() {
  const c64Directories = [process.env.KNOWLEDGE_ROM_DIR, process.env.VICE_ROM_DIR].filter(Boolean);
  return [process.env.KNOWLEDGE_VICE_ROM_DIR, ...c64Directories.map((dir) => path.dirname(dir)), "/usr/local/share/vice", "/usr/share/vice", "/usr/lib/vice"].filter(Boolean);
}

/** Full path of a ROM image ("C64/kernal-901227-03.bin") that is installed with the registered SHA-256, else null. For tests that read the ROM bytes without starting VICE. */
export function findRomImage(relative) {
  const rom = registeredRoms().find((r) => r.file === relative);
  for (const dir of romSearchDirectories()) {
    const file = path.join(dir, relative);
    if (!fs.existsSync(file)) continue;
    if (!rom || inspectInstalled(dir, [rom])[0].state === "ok") return file;
  }
  return null;
}

/**
 * For a test that reads a ROM image: returns its path, or null after skipping `t`. Under KNOWLEDGE_VICE=1 a missing image
 * fails the test. (KNOWLEDGE_VICE=0 does not skip: no emulator runs.)
 */
export function gateRom(t, relative = "C64/kernal-901227-03.bin") {
  const file = findRomImage(relative);
  if (file) return file;
  const reason = `ROM image ${relative} with the registered SHA-256 is not installed (node scripts/fetch-vice-roms.mjs)`;
  if (knowledgeVicePolicy() === "require") throw new Error(`KNOWLEDGE_VICE=1 but ${reason}`);
  t.skip(reason);
  return null;
}

/**
 * For a test of the CI VICE step that needs a host tool, file or source besides the emulator: skips `t` with the reason,
 * except under KNOWLEDGE_VICE=1, where it throws, so CI fails instead of counting a skipped test as protection (review
 * cycle 3, M1). Use `return skipOrFail(t, reason)` in place of a bare `t.skip(reason)`. Returns null.
 */
export function skipOrFail(t, reason) {
  if (knowledgeVicePolicy() === "require") throw new Error(`KNOWLEDGE_VICE=1 but ${reason}`);
  t.skip(reason);
  return null;
}

export const repoRoot = root;
