/**
 * Automated playtesting (`c64_test` op `fuzz`): many short runs with generated input.
 *
 * The input of a run is a pure function of the run seed, so the same seed gives the same input
 * sequence on every machine. Input is applied at the frame boundary where the scenario runner
 * applies it (after the frame-clock stop of the frame, before the next frame runs), which makes a
 * saved input timeline replayable with `run_scenario`.
 *
 * A run ends early when
 * - the frame clock is not reached (the program crashed or hung): a crash, diagnosed by the driver;
 * - the hash of the declared state ranges has not changed for `softlockFrames` frames although the
 *   input changed in between: a softlock, reported at the frame where the hash last changed.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CrashReport } from "./crashDiagnosis.js";
import { constantsOf } from "../tools/translation/symbolRegistry.js";
import { nearestSymbol } from "./crashDiagnosis.js";
import { resolveAddress } from "./assertions.js";
import {
  FrameClockTimeoutError,
  ProgramCrashError,
  ScenarioValidationError,
  JOY_DIRECTIONS,
  joystickByte,
  planScenario,
  type JoyDirection,
  type ScenarioDriver,
  type Step,
  type StepInput,
} from "./scenario.js";

export const MAX_FUZZ_RUNS = 1000;
export const MAX_FUZZ_FRAMES = 100_000;
export const MAX_STATE_RANGES = 16;
export const MAX_STATE_RANGE_LENGTH = 4096;
export const MAX_SCRIPT_SEGMENTS = 1000;
/** Largest runs x framesPerRun of one call. */
export const MAX_FUZZ_TOTAL_FRAMES = 2_000_000;
export const DEFAULT_MAX_FAILURES = 20;
/** Inputs younger than this many frames are not counted when the run decides whether the state is stuck. */
export const SOFTLOCK_INPUT_SETTLE_FRAMES = 10;

/** One held input of a scripted policy; the segments repeat until the run's last frame. */
export interface ScriptSegment {
  readonly frames: number;
  readonly joy1?: readonly JoyDirection[];
  readonly joy2?: readonly JoyDirection[];
  readonly key?: string;
}

export type FuzzPolicy = "random" | { readonly script: readonly ScriptSegment[] };

export interface StateRange {
  readonly at: string;
  readonly length: number;
}

/** A driver that can also report which code ran and diagnose a crash (the VICE driver does). */
export interface FuzzDriver extends ScenarioDriver {
  /** Addresses of the most recently executed instructions, oldest first. */
  sampleCoverage?(count: number): Promise<number[]>;
  /** Verdict for a machine whose frame clock stopped; called after the timeout. */
  diagnoseCrash?(): Promise<CrashReport | undefined>;
}

export interface FuzzOptions {
  readonly createDriver: () => FuzzDriver;
  readonly seed: number;
  readonly runs: number;
  readonly framesPerRun: number;
  readonly policy: FuzzPolicy;
  readonly stateHash: readonly StateRange[];
  readonly softlockFrames: number;
  /** Failures that get a saved timeline and an entry in the result; later ones are only counted. */
  readonly maxFailures?: number;
  readonly outputDir: string;
  readonly symbols?: ReadonlyMap<string, number>;
  /** Inclusive range of the program's code; only labels inside it count for coverage. */
  readonly codeRange?: { readonly start: number; readonly end: number };
  /** Instructions of CPU history read at a coverage sample. */
  readonly coverageSamples?: number;
  /** A coverage sample is taken every this many frames. */
  readonly coverageEvery?: number;
  readonly signal?: AbortSignal;
  readonly onRun?: (run: number, runs: number) => void;
}

// ----------------------------------------------------------------------------------------- inputs

/** Deterministic generator with a 32-bit state (mulberry32); returns values in [0, 1). */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seed of one run, derived from the base seed and the run index only. */
export function runSeed(seed: number, run: number): number {
  return (Math.imul(run + 1, 0x9e3779b1) ^ seed) >>> 0;
}

const MAX_HOLD_FRAMES = 8;

/** Held directions drawn with at most one direction per axis: none, or one of the two, for each of the two axes; fire with probability 1/2. */
function drawDirections(rng: () => number): JoyDirection[] {
  const held: JoyDirection[] = [];
  const vertical = Math.floor(rng() * 3);
  if (vertical === 1) held.push("up"); else if (vertical === 2) held.push("down");
  const horizontal = Math.floor(rng() * 3);
  if (horizontal === 1) held.push("left"); else if (horizontal === 2) held.push("right");
  if (rng() < 0.5) held.push("fire");
  return held;
}

/**
 * Input events of one run as timeline steps: a step only where the held directions on a port change
 * (or a key is typed), always one at frame 0. Random policy: on port 2 each axis holds none or one
 * of its two directions (so never left with right, or up with down), and fire is held with
 * probability 1/2, for 1 to 8 frames; then everything is drawn again.
 */
export function generateInputs(policy: FuzzPolicy, seed: number, frames: number): Step[] {
  const steps: Step[] = [];
  const held: Record<"joy1" | "joy2", string | undefined> = { joy1: undefined, joy2: undefined };
  const emit = (frame: number, input: { joy1?: readonly JoyDirection[]; joy2?: readonly JoyDirection[]; key?: string }) => {
    const out: { joy1?: readonly JoyDirection[]; joy2?: readonly JoyDirection[]; key?: string } = {};
    for (const port of ["joy1", "joy2"] as const) {
      const value = input[port];
      if (value === undefined) continue;
      const canonical = JOY_DIRECTIONS.filter((direction) => value.includes(direction));
      const key = canonical.join(",");
      if (frame === 0 || held[port] !== key) out[port] = canonical;
      held[port] = key;
    }
    if (input.key) out.key = input.key;
    if (Object.keys(out).length > 0) steps.push({ frame, input: out as StepInput });
  };
  if (policy === "random") {
    const rng = createRng(seed);
    for (let frame = 0; frame < frames;) {
      emit(frame, { joy2: drawDirections(rng) });
      frame += 1 + Math.floor(rng() * MAX_HOLD_FRAMES);
    }
  } else {
    const { script } = policy;
    for (let frame = 0; frame < frames;) {
      for (const segment of script) {
        if (frame >= frames) break;
        emit(frame, {
          joy1: segment.joy1 ?? [],
          joy2: segment.joy2 ?? [],
          ...(segment.key ? { key: segment.key } : {}),
        });
        frame += segment.frames;
      }
    }
  }
  if (steps.length === 0 || steps[0]!.frame !== 0) steps.unshift({ frame: 0, input: { joy2: [] } });
  return steps;
}

export function hashInputs(steps: readonly Step[]): string {
  return createHash("sha256").update(JSON.stringify(steps)).digest("hex").slice(0, 16);
}

// ----------------------------------------------------------------------------------------- results

export interface FuzzFailureBase {
  readonly run: number;
  readonly runSeed: number;
  /** Hash of the run's input steps, to compare runs of the same seed. */
  readonly inputHash: string;
  /** Saved timeline and the `maxFrames` that replays it with run_scenario. */
  /** Saved timeline, the `maxFrames` that replays it, and `hardReset` (pass it to run_scenario: fuzz starts every run from a hard reset). */
  readonly replay: { readonly timelinePath: string; readonly maxFrames: number; readonly hardReset: true };
}

export interface FuzzCrash extends FuzzFailureBase {
  /** First frame whose frame-clock stop did not happen, or before which the program executed a JAM or BRK. */
  readonly frame: number;
  readonly verdict?: string;
  readonly pc?: string;
  readonly symbol?: string;
  readonly notes?: readonly string[];
}

export interface FuzzSoftlock extends FuzzFailureBase {
  /** Frame at which the state hash took the value it kept. */
  readonly stuckFrom: number;
  /** Frame at which the run noticed `softlockFrames` frames without a change. */
  readonly detectedAt: number;
}

export interface FuzzCoverage {
  /** Always true: the addresses come from samples of the CPU history, not from every executed instruction. */
  readonly sampled: true;
  readonly sampledInstructions: number;
  readonly distinctAddresses: number;
  readonly symbolsTotal?: number;
  readonly symbolsCovered?: number;
  readonly covered?: ReadonlyArray<{ readonly symbol: string; readonly addresses: number }>;
  readonly uncovered?: readonly string[];
  readonly note?: string;
}

export interface Survival {
  readonly min: number;
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
  readonly p90: number;
  readonly max: number;
  readonly mean: number;
}

export interface FuzzResult {
  readonly seed: number;
  readonly runs: number;
  readonly framesPerRun: number;
  readonly policy: "random" | "script";
  /** Runs finished before the call ended; less than `runs` when cancelled. */
  readonly runsCompleted: number;
  readonly cancelled: boolean;
  readonly crashed: number;
  readonly softlocked: number;
  readonly survived: number;
  /** Failures beyond `maxFailures`: counted, but with no entry and no saved timeline. */
  readonly failuresNotSaved: number;
  readonly crashes: FuzzCrash[];
  readonly softlocks: FuzzSoftlock[];
  readonly coverage: FuzzCoverage;
  readonly survival: Survival;
  /** Hash over the input hashes of all runs: equal for equal seed, policy and frame count. */
  readonly inputDigest: string;
  readonly outputDir: string;
}

export function quantiles(values: readonly number[]): Survival {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]!;
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    min: sorted[0]!, p25: at(0.25), median: at(0.5), p75: at(0.75), p90: at(0.9), max: sorted[sorted.length - 1]!,
    mean: Math.round((sum / sorted.length) * 10) / 10,
  };
}

const COVERAGE_LIST_LIMIT = 50;

function summariseCoverage(
  addresses: ReadonlySet<number>,
  sampled: number,
  symbols: ReadonlyMap<string, number> | undefined,
  codeRange: FuzzOptions["codeRange"],
  available: boolean,
): FuzzCoverage {
  if (!available) {
    return { sampled: true, sampledInstructions: 0, distinctAddresses: 0, note: "CPU history is not available on this VICE version (needs 3.10); no coverage was recorded." };
  }
  const base = { sampled: true as const, sampledInstructions: sampled, distinctAddresses: addresses.size };
  const caveat = "Sampled from the CPU history at some frames: a label that is data can count as code, and initialisation before frame 0 may be missed.";
  if (!symbols || symbols.size === 0) return { ...base, note: `No label file was given, so coverage is not grouped by symbol. ${caveat}` };
  const inRange = (address: number) => codeRange === undefined || (address >= codeRange.start && address <= codeRange.end);
  const names = new Map<number, string>();
  const constants = constantsOf(symbols);
  for (const [name, address] of symbols) if (!constants.has(name) && inRange(address) && !names.has(address)) names.set(address, name);
  const byName = new Map<string, number>();
  for (const address of addresses) {
    const symbol = nearestSymbol(address, names);
    if (symbol === undefined || !inRange(address)) continue;
    const name = symbol.replace(/\+\d+$/, "");
    byName.set(name, (byName.get(name) ?? 0) + 1);
  }
  const all = [...names.values()].sort();
  const covered = [...byName].map(([symbol, count]) => ({ symbol, addresses: count })).sort((a, b) => b.addresses - a.addresses || a.symbol.localeCompare(b.symbol));
  const uncovered = all.filter((name) => !byName.has(name));
  return {
    ...base,
    symbolsTotal: all.length,
    symbolsCovered: covered.length,
    covered: covered.slice(0, COVERAGE_LIST_LIMIT),
    uncovered: uncovered.slice(0, COVERAGE_LIST_LIMIT),
    note: caveat,
  };
}

// ----------------------------------------------------------------------------------------- one run

interface RunOutcome {
  readonly kind: "crash" | "softlock" | "survived";
  /** Frame the failure is reported at (frames survived for a run that ended well). */
  readonly frame: number;
  readonly detectedAt?: number;
  readonly report?: CrashReport;
}

function describeRanges(ranges: readonly StateRange[], symbols: ReadonlyMap<string, number>): Array<{ address: number; length: number }> {
  return ranges.map((range) => ({ address: resolveAddress(range.at, symbols), length: range.length }));
}

async function readStateHash(driver: ScenarioDriver, ranges: ReadonlyArray<{ address: number; length: number }>): Promise<string> {
  const hash = createHash("sha256");
  for (const { address, length } of ranges) hash.update(await driver.observer.readMemory(address, length));
  return hash.digest("hex");
}

export async function runFuzz(options: FuzzOptions): Promise<FuzzResult> {
  if (options.runs * options.framesPerRun > MAX_FUZZ_TOTAL_FRAMES) {
    throw new ScenarioValidationError(`$.runs: runs x framesPerRun is ${options.runs * options.framesPerRun}; the limit is ${MAX_FUZZ_TOTAL_FRAMES}.`, "$.runs");
  }
  if (options.policy !== "random" && options.runs > 1) {
    throw new ScenarioValidationError("$.runs: a script policy gives every run the same input; use runs 1 or the random policy.", "$.runs");
  }
  const maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
  const symbols = options.symbols ?? new Map<string, number>();
  const ranges = describeRanges(options.stateHash, symbols);
  const coverageEvery = options.coverageEvery ?? 8;
  const coverageSamples = options.coverageSamples ?? 16384;
  await fs.mkdir(options.outputDir, { recursive: true });

  const crashes: FuzzCrash[] = [];
  const softlocks: FuzzSoftlock[] = [];
  const survival: number[] = [];
  const inputHashes: string[] = [];
  const seen = new Set<number>();
  let sampled = 0;
  let coverageAvailable = false;
  let cancelled = false;
  let failuresNotSaved = 0;
  let crashedTotal = 0;
  let softlockedTotal = 0;
  let runsCompleted = 0;

  for (let run = 0; run < options.runs; run += 1) {
    if (options.signal?.aborted) { cancelled = true; break; }
    options.onRun?.(run, options.runs);
    const seed = runSeed(options.seed, run);
    const steps = generateInputs(options.policy, seed, options.framesPerRun);
    const inputHash = hashInputs(steps);
    inputHashes.push(inputHash);
    const byFrame = new Map<number, Step>(steps.map((step) => [step.frame, step]));
    const driver = options.createDriver();
    let outcome: RunOutcome = { kind: "survived", frame: options.framesPerRun };
    let runError: unknown;
    try {
      await driver.start(planScenario(steps, "exact", options.framesPerRun));
      let lastHash: string | undefined;
      let changedAt = 0;
      let currentKey = "";
      let windowKeys: string[] = [];
      let windowEvents: Array<{ frame: number; key: string }> = [];
      for (let frame = 0; frame < options.framesPerRun; frame += 1) {
        options.signal?.throwIfAborted();
        try {
          await driver.waitForFrame(frame);
        } catch (error) {
          if (!(error instanceof FrameClockTimeoutError)) throw error;
          let report: CrashReport | undefined;
          try { report = error instanceof ProgramCrashError ? error.report : await driver.diagnoseCrash?.(); } catch { report = undefined; }
          outcome = { kind: "crash", frame: error.frame, ...(report ? { report } : {}) };
          break;
        }
        const hash = await readStateHash(driver, ranges);
        if (hash !== lastHash) {
          lastHash = hash;
          changedAt = frame;
          windowKeys = [currentKey];
          windowEvents = [];
        } else if (frame - changedAt + 1 >= options.softlockFrames) {
          // Only inputs that had time to act count, and the input must have varied.
          const settled = windowEvents.filter((event) => event.frame <= frame - SOFTLOCK_INPUT_SETTLE_FRAMES);
          if (settled.length > 0 && new Set([...windowKeys, ...settled.map((event) => event.key)]).size >= 2) {
            outcome = { kind: "softlock", frame: changedAt, detectedAt: frame };
            break;
          }
        }
        const step = byFrame.get(frame);
        if (step?.input) {
          if (step.input.joy1) await driver.applyJoystick(1, joystickByte(step.input.joy1));
          if (step.input.joy2) await driver.applyJoystick(2, joystickByte(step.input.joy2));
          if (step.input.key) await driver.typeKeys(step.input.key);
          currentKey = JSON.stringify(step.input);
          if (frame === 0) windowKeys = [currentKey]; else windowEvents.push({ frame, key: currentKey });
        }
        if (driver.sampleCoverage && frame % coverageEvery === 0) {
          try {
            const addresses = await driver.sampleCoverage(coverageSamples);
            coverageAvailable = true;
            sampled += addresses.length;
            for (const address of addresses) seen.add(address);
          } catch {
            // VICE 3.9 has no CPU history; the run goes on without coverage.
          }
        }
      }
    } catch (error) {
      runError = error;
    }
    try {
      await driver.finish();
    } catch (error) {
      if (runError === undefined) runError = error;
    }
    if (runError !== undefined) {
      // A cancelled run is dropped; the report covers the runs that finished.
      if (options.signal?.aborted) { cancelled = true; break; }
      throw runError;
    }

    runsCompleted += 1;
    survival.push(outcome.frame);
    if (outcome.kind === "survived") continue;
    if (outcome.kind === "crash") crashedTotal += 1; else softlockedTotal += 1;
    if (crashes.length + softlocks.length >= maxFailures) { failuresNotSaved += 1; continue; }
    const lastFrame = outcome.detectedAt ?? outcome.frame;
    // Steps up to the failure frame, and a step at that frame so that the replay runs to it. A crash
    // replay ends with a failed frame clock there; the capture that marks it is never taken.
    const saved: Step[] = steps.filter((step) => step.frame <= lastFrame);
    if (!saved.some((step) => step.frame === lastFrame)) {
      saved.push(outcome.kind === "crash"
        ? { frame: lastFrame, capture: { name: "crash" } }
        : { frame: lastFrame, assert: [{ memory: { at: "$0002", type: "u8", min: 0, max: 255 } }] });
    }
    const file = path.join(options.outputDir, `run-${String(run).padStart(4, "0")}-${outcome.kind}-f${outcome.frame}.json`);
    await fs.writeFile(file, JSON.stringify(saved));
    const base = { run, runSeed: seed, inputHash, replay: { timelinePath: file, maxFrames: lastFrame + 1, hardReset: true as const } };
    if (outcome.kind === "crash") {
      const { report } = outcome;
      crashes.push({
        ...base,
        frame: outcome.frame,
        ...(report ? { verdict: report.verdict, pc: report.pc.address, ...(report.pc.symbol ? { symbol: report.pc.symbol } : {}), notes: report.notes } : {}),
      });
    } else {
      softlocks.push({ ...base, stuckFrom: outcome.frame, detectedAt: outcome.detectedAt! });
    }
  }

  return {
    seed: options.seed,
    runs: options.runs,
    framesPerRun: options.framesPerRun,
    policy: options.policy === "random" ? "random" : "script",
    runsCompleted,
    cancelled,
    crashed: crashedTotal,
    softlocked: softlockedTotal,
    survived: runsCompleted - crashedTotal - softlockedTotal,
    failuresNotSaved,
    crashes,
    softlocks,
    coverage: summariseCoverage(seen, sampled, options.symbols, options.codeRange, coverageAvailable),
    survival: survival.length > 0 ? quantiles(survival) : { min: 0, p25: 0, median: 0, p75: 0, p90: 0, max: 0, mean: 0 },
    inputDigest: createHash("sha256").update(inputHashes.join(",")).digest("hex").slice(0, 16),
    outputDir: options.outputDir,
  };
}
