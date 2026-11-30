// Roadmap R3 and R5: one scenario across machine configurations, and the first frame at which the
// same scenario differs between backends. Pure logic; the tool supplies the runs.
import { createHash } from "node:crypto";
import type { MachineObserver } from "./assertions.js";
import type { ScenarioFailure } from "./scenario.js";

export const VIDEO_STANDARDS = ["PAL", "NTSC"] as const;
export const SID_MODELS = ["6581", "8580"] as const;
export const MATRIX_BACKENDS = ["vice", "c64u"] as const;
export const MAX_MATRIX_CONFIGURATIONS = 16;

export interface MatrixAxes {
  videoStandard?: readonly (typeof VIDEO_STANDARDS)[number][];
  sidModel?: readonly (typeof SID_MODELS)[number][];
  backend?: readonly (typeof MATRIX_BACKENDS)[number][];
}

export interface MatrixConfiguration {
  readonly label: string;
  readonly videoStandard?: string;
  readonly sidModel?: string;
  readonly backend: string;
}

export class MatrixValidationError extends Error {
  constructor(message: string, readonly path: string) {
    super(`${path}: ${message}`);
    this.name = "MatrixValidationError";
  }
}

const AXIS_VALUES: Record<keyof MatrixAxes, readonly string[]> = {
  videoStandard: VIDEO_STANDARDS, sidModel: SID_MODELS, backend: MATRIX_BACKENDS,
};

/** Validates the axes and returns the cartesian product, backend innermost, in the given value order. */
export function expandAxes(axes: unknown): MatrixConfiguration[] {
  if (axes === null || typeof axes !== "object" || Array.isArray(axes)) throw new MatrixValidationError("axes must be an object.", "$.axes");
  const input = axes as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!(key in AXIS_VALUES)) throw new MatrixValidationError(`unknown axis "${key}"; known: ${Object.keys(AXIS_VALUES).join(", ")}.`, `$.axes.${key}`);
  }
  const lists: Record<string, string[]> = {};
  for (const key of Object.keys(AXIS_VALUES) as (keyof MatrixAxes)[]) {
    const value = input[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length === 0) throw new MatrixValidationError("must be a non-empty list.", `$.axes.${key}`);
    const seen = new Set<string>();
    value.forEach((entry, index) => {
      if (typeof entry !== "string" || !AXIS_VALUES[key].includes(entry)) throw new MatrixValidationError(`must be one of ${AXIS_VALUES[key].join(", ")}.`, `$.axes.${key}[${index}]`);
      if (seen.has(entry)) throw new MatrixValidationError(`${entry} appears twice.`, `$.axes.${key}[${index}]`);
      seen.add(entry);
    });
    lists[key] = [...seen];
  }
  if (Object.keys(lists).length === 0) throw new MatrixValidationError("give at least one axis.", "$.axes");
  const configs: MatrixConfiguration[] = [];
  for (const video of lists.videoStandard ?? [undefined]) {
    for (const sid of lists.sidModel ?? [undefined]) {
      for (const backend of lists.backend ?? ["vice"]) {
        const label = [video, sid, backend].filter((part) => part !== undefined).join("/");
        configs.push({ label, ...(video ? { videoStandard: video } : {}), ...(sid ? { sidModel: sid } : {}), backend });
      }
    }
  }
  if (configs.length > MAX_MATRIX_CONFIGURATIONS) throw new MatrixValidationError(`${configs.length} configurations exceed the limit of ${MAX_MATRIX_CONFIGURATIONS}.`, "$.axes");
  return configs;
}

/** The machine profile of the VICE-visible axes, or undefined when none is set. */
export function profileOf(config: MatrixConfiguration): Record<string, unknown> | undefined {
  const profile: Record<string, unknown> = {};
  if (config.videoStandard) profile.videoStandard = config.videoStandard;
  if (config.sidModel) profile.sids = [{ address: 0xd400, model: config.sidModel }];
  return Object.keys(profile).length > 0 ? profile : undefined;
}

// ---------------------------------------------------------------------------------------- trace

export interface TraceSample { readonly frame: number; readonly frameHash: string; readonly stateHash: string }

const short = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** Picture hash plus a hash of RAM $0000-$07FF (zero page, stack, screen) and the VIC-II registers. */
export async function sampleFrame(frame: number, observer: MachineObserver): Promise<TraceSample> {
  const ram = await observer.readMemory(0x0000, 0x0800);
  const vic = await observer.readIo(0xd000, 0x2f);
  return { frame, frameHash: await observer.frameHash(), stateHash: short(Buffer.concat([ram, vic])) };
}

export interface Divergence {
  readonly frame: number;
  readonly kind: "state" | "frame" | "state and frame" | "frames missing";
  readonly reference: Partial<TraceSample>;
  readonly other: Partial<TraceSample>;
}

/** First frame at which two traces differ in state or picture, or undefined. A frame one trace lacks counts as a difference. */
export function firstDivergence(reference: readonly TraceSample[], other: readonly TraceSample[]): Divergence | undefined {
  const byFrame = new Map(other.map((sample) => [sample.frame, sample]));
  for (const ref of reference) {
    const sample = byFrame.get(ref.frame);
    if (!sample) return { frame: ref.frame, kind: "frames missing", reference: ref, other: {} };
    const state = ref.stateHash !== sample.stateHash;
    const frame = ref.frameHash !== sample.frameHash;
    if (state || frame) return { frame: ref.frame, kind: state && frame ? "state and frame" : state ? "state" : "frame", reference: ref, other: sample };
  }
  const refFrames = new Set(reference.map((sample) => sample.frame));
  const extra = other.find((sample) => !refFrames.has(sample.frame));
  return extra ? { frame: extra.frame, kind: "frames missing", reference: {}, other: extra } : undefined;
}

// ---------------------------------------------------------------------------------------- matrix run

export interface MatrixRun {
  readonly passed: boolean;
  readonly framesRun: number;
  readonly failed: readonly ScenarioFailure[];
  readonly trace: readonly TraceSample[];
}

export interface ConfigurationReport {
  readonly configuration: string;
  readonly status: "passed" | "failed" | "unavailable" | "error";
  readonly framesRun?: number;
  readonly failed?: readonly ScenarioFailure[];
  readonly reason?: string;
}

export interface OnlyOn { readonly axis: string; readonly value: string }

export interface DivergenceReport extends Divergence { readonly configuration: string; readonly backends: readonly [string, string] }

export interface MatrixReport {
  /** True when every configuration that ran passed, at least one ran, and no backends diverged. Unavailable configurations are not counted. */
  readonly passed: boolean;
  /** True when a configuration was unavailable: `passed` then speaks for the configurations that ran only. */
  readonly partial: boolean;
  readonly configurations: readonly ConfigurationReport[];
  /** Set when every failing configuration shares one value of an axis and no passing configuration has it. */
  readonly failsOnlyOn?: readonly OnlyOn[];
  readonly divergences?: readonly DivergenceReport[];
}

export class UnavailableConfiguration extends Error {}

const AXES = ["videoStandard", "sidModel", "backend"] as const;

/** Axis values that explain the failures: a value all failing configurations have and no passing one has. */
export function failsOnlyOn(configs: readonly MatrixConfiguration[], failing: ReadonlySet<string>, passing: ReadonlySet<string>): OnlyOn[] {
  const result: OnlyOn[] = [];
  for (const axis of AXES) {
    const failValues = new Set(configs.filter((config) => failing.has(config.label)).map((config) => config[axis]));
    const passValues = new Set(configs.filter((config) => passing.has(config.label)).map((config) => config[axis]));
    if (failValues.size !== 1 || passValues.size === 0) continue;
    const [value] = [...failValues];
    if (value !== undefined && !passValues.has(value)) result.push({ axis, value });
  }
  return result;
}

/**
 * Runs every configuration in order (the VICE monitor takes one run at a time). A run that throws
 * UnavailableConfiguration is reported as unavailable, any other error as an error; neither counts
 * as a pass. With several backends, the traces of one machine configuration are compared with the
 * first backend's.
 */
export async function runMatrix(configs: readonly MatrixConfiguration[], runOne: (config: MatrixConfiguration) => Promise<MatrixRun>, isFatal: (error: unknown) => boolean = () => false): Promise<MatrixReport> {
  const reports: ConfigurationReport[] = [];
  const traces = new Map<string, readonly TraceSample[]>();
  for (const config of configs) {
    try {
      const run = await runOne(config);
      traces.set(config.label, run.trace);
      reports.push({ configuration: config.label, status: run.passed ? "passed" : "failed", framesRun: run.framesRun, ...(run.passed ? {} : { failed: run.failed }) });
    } catch (error) {
      if ((error instanceof Error && error.name === "AbortError") || isFatal(error)) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      reports.push({ configuration: config.label, status: error instanceof UnavailableConfiguration ? "unavailable" : "error", reason });
    }
  }
  const failing = new Set(reports.filter((report) => report.status === "failed").map((report) => report.configuration));
  const passing = new Set(reports.filter((report) => report.status === "passed").map((report) => report.configuration));
  const only = failing.size > 0 ? failsOnlyOn(configs, failing, passing) : [];

  const divergences: DivergenceReport[] = [];
  const groups = new Map<string, MatrixConfiguration[]>();
  for (const config of configs) {
    if (!traces.has(config.label)) continue;
    const key = `${config.videoStandard ?? ""}/${config.sidModel ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), config]);
  }
  for (const members of groups.values()) {
    const [first, ...rest] = members;
    if (!first) continue;
    for (const other of rest) {
      const found = firstDivergence(traces.get(first.label)!, traces.get(other.label)!);
      if (found) divergences.push({ ...found, configuration: [first.videoStandard, first.sidModel].filter(Boolean).join("/") || "default", backends: [first.backend, other.backend] });
    }
  }
  const compared = new Set(configs.map((config) => config.backend)).size > 1;
  return {
    passed: reports.every((report) => report.status === "passed" || report.status === "unavailable") && divergences.length === 0 && passing.size > 0,
    partial: reports.some((report) => report.status === "unavailable"),
    configurations: reports,
    ...(only.length > 0 ? { failsOnlyOn: only } : {}),
    ...(compared ? { divergences } : {}),
  };
}
