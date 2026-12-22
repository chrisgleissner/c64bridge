/**
 * Frame-synced test scenarios: the backend-neutral model, its validation, the frame schedule and the
 * run loop. A backend supplies a ScenarioDriver (scenarioRunnerVice.ts for VICE). Nothing here
 * depends on MCP tool code or on a backend.
 *
 * Frame semantics: frame 0 is the first stop of the frame clock after the program starts. At the
 * stop for frame N the runner first applies the inputs of the steps at frame N, then evaluates the
 * assertions and takes the captures of frame N, then lets the machine run to frame N + 1. An
 * assertion at frame N therefore sees the state that frames 0 to N - 1 produced, and an input
 * applied at frame N is first seen by the code that runs after that stop.
 */
import type { AudioExpectation, CapturedAudio } from "../audio/audioAssertion.js";
import type { CrashReport } from "./crashDiagnosis.js";
import { evaluateAssert, resolveAddress, UnknownLabelError, type AssertOutcome, type MachineObserver } from "./assertions.js";

export type JoyDirection = "up" | "down" | "left" | "right" | "fire";
export const JOY_DIRECTIONS: readonly JoyDirection[] = ["up", "down", "left", "right", "fire"];

/** Bit of each direction in $DC00/$DC01; the lines are active low. */
const JOY_BITS: Readonly<Record<JoyDirection, number>> = { up: 0x01, down: 0x02, left: 0x04, right: 0x08, fire: 0x10 };

export interface StepInput {
  /** Directions held on control port 1 or 2 from this frame on; [] releases the port. */
  readonly joy1?: readonly JoyDirection[];
  readonly joy2?: readonly JoyDirection[];
  /** Text put into the KERNAL keyboard queue at this frame. */
  readonly key?: string;
}

export type MemoryType = "u8" | "u16" | "bcd";

export type Assert =
  | { readonly memory: { readonly at: string; readonly type: MemoryType; readonly bytes?: number; readonly equals?: number; readonly min?: number; readonly max?: number; readonly mask?: number }; readonly windowFrames?: number }
  | { readonly screenText: { readonly text: string; readonly present: boolean }; readonly windowFrames?: number }
  | { readonly sprite: { readonly index: number; readonly x?: number; readonly y?: number; readonly enabled?: boolean }; readonly windowFrames?: number }
  | { readonly frameHash: string; readonly windowFrames?: number }
  | { readonly audio: AudioExpectation; readonly windowFrames?: number };

export type AssertKind = "memory" | "screenText" | "sprite" | "frameHash" | "audio";

export interface Step {
  readonly frame: number;
  readonly input?: StepInput;
  readonly assert?: readonly Assert[];
  readonly capture?: { readonly name: string };
}

/** `counter`: label or address of a 16-bit frame counter of the program, with which VICE stops only at the frames that the run needs. */
export type FrameClockSpec = { readonly label: string; readonly counter?: string } | { readonly rasterLine: number };

/** auto picks the best mode the backend supports; VICE always runs exact. */
export type ScenarioMode = "auto" | "exact" | "tolerance";
export type ResolvedMode = "exact" | "tolerance";

export const MAX_FRAMES_LIMIT = 200_000;
export const MAX_STEPS = 10_000;
export const MAX_ASSERTS_PER_STEP = 64;
export const MAX_WINDOW_FRAMES = 600;
export const MAX_KEY_LENGTH = 80;
export const MAX_CAPTURES = 64;

export class ScenarioValidationError extends Error {
  constructor(message: string, readonly path: string) {
    super(message);
    this.name = "ScenarioValidationError";
  }
}

// ---------------------------------------------------------------------------------------- validation

function fail(path: string, message: string): never {
  throw new ScenarioValidationError(`${path}: ${message}`, path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${path}.${key}`, `unknown property; allowed: ${allowed.join(", ")}`);
  }
}

function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(path, `must be an integer from ${min} to ${max}`);
  }
  return value;
}

function optionalInteger(value: unknown, path: string, min: number, max: number): number | undefined {
  return value === undefined ? undefined : integer(value, path, min, max);
}

function nonEmptyString(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    fail(path, `must be a string of 1 to ${maxLength} characters`);
  }
  return value;
}

function parseJoy(value: unknown, path: string): JoyDirection[] {
  if (!Array.isArray(value)) fail(path, `must be an array of ${JOY_DIRECTIONS.join(", ")}`);
  const seen = new Set<JoyDirection>();
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || !JOY_DIRECTIONS.includes(entry as JoyDirection)) {
      fail(`${path}[${index}]`, `must be one of ${JOY_DIRECTIONS.join(", ")}`);
    }
    seen.add(entry as JoyDirection);
  });
  return JOY_DIRECTIONS.filter((direction) => seen.has(direction));
}

function parseInput(value: unknown, path: string): StepInput {
  if (!isRecord(value)) fail(path, "must be an object");
  onlyKeys(value, ["joy1", "joy2", "key"], path);
  const input: { joy1?: JoyDirection[]; joy2?: JoyDirection[]; key?: string } = {};
  if (value.joy1 !== undefined) input.joy1 = parseJoy(value.joy1, `${path}.joy1`);
  if (value.joy2 !== undefined) input.joy2 = parseJoy(value.joy2, `${path}.joy2`);
  if (value.key !== undefined) input.key = nonEmptyString(value.key, `${path}.key`, MAX_KEY_LENGTH).replace(/\\r\\n|\\[nr]/g, "\r"); // a doubly escaped RETURN: the C64 has no backslash
  if (Object.keys(input).length === 0) fail(path, "needs joy1, joy2 or key");
  return input;
}

const ADDRESS_TEXT = /^(?:\$[0-9a-f]{1,4}|0x[0-9a-f]{1,4}|\d{1,5}|[A-Za-z_.][\w.]*)$/i;

function parseAssert(value: unknown, path: string): Assert {
  if (!isRecord(value)) fail(path, "must be an object");
  const kinds = (["memory", "screenText", "sprite", "frameHash", "audio"] as const).filter((kind) => value[kind] !== undefined);
  if (kinds.length !== 1) fail(path, "needs exactly one of memory, screenText, sprite, frameHash, audio");
  const kind = kinds[0]!;
  onlyKeys(value, [kind, "windowFrames"], path);
  const windowFrames = optionalInteger(value.windowFrames, `${path}.windowFrames`, 0, MAX_WINDOW_FRAMES);
  const windowPart = windowFrames === undefined ? {} : { windowFrames };
  const body = value[kind];
  const where = `${path}.${kind}`;
  switch (kind) {
    case "memory": {
      if (!isRecord(body)) fail(where, "must be an object");
      onlyKeys(body, ["at", "type", "bytes", "equals", "min", "max", "mask"], where);
      const at = typeof body.at === "number" ? String(integer(body.at, `${where}.at`, 0, 0xffff)) : nonEmptyString(body.at, `${where}.at`, 64);
      if (!ADDRESS_TEXT.test(at)) fail(`${where}.at`, "must be $HHHH, 0xHHHH, a decimal address or a label");
      const type = body.type ?? "u8";
      if (type !== "u8" && type !== "u16" && type !== "bcd") fail(`${where}.type`, "must be u8, u16 or bcd");
      if (body.bytes !== undefined && type !== "bcd") fail(`${where}.bytes`, "is only allowed with type bcd");
      const bytes = optionalInteger(body.bytes, `${where}.bytes`, 1, 4);
      const limit = type === "u8" ? 0xff : type === "u16" ? 0xffff : 10 ** (2 * (bytes ?? 1)) - 1;
      const equals = optionalInteger(body.equals, `${where}.equals`, 0, limit);
      const min = optionalInteger(body.min, `${where}.min`, 0, limit);
      const max = optionalInteger(body.max, `${where}.max`, 0, limit);
      if (equals === undefined && min === undefined && max === undefined) fail(where, "needs equals, min or max");
      if (body.mask !== undefined && type === "bcd") fail(`${where}.mask`, "is only allowed with type u8 or u16");
      const mask = optionalInteger(body.mask, `${where}.mask`, 1, limit);
      if (mask !== undefined && equals !== undefined && (equals & ~mask) !== 0) fail(`${where}.equals`, "has a bit that mask clears");
      if (min !== undefined && max !== undefined && min > max) fail(`${where}.min`, "is above max");
      return {
        memory: {
          at, type,
          ...(bytes === undefined ? {} : { bytes }),
          ...(equals === undefined ? {} : { equals }),
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max }),
          ...(mask === undefined ? {} : { mask }),
        },
        ...windowPart,
      };
    }
    case "screenText": {
      if (!isRecord(body)) fail(where, "must be an object");
      onlyKeys(body, ["text", "present"], where);
      const text = nonEmptyString(body.text, `${where}.text`, 40);
      if (body.present !== undefined && typeof body.present !== "boolean") fail(`${where}.present`, "must be a boolean");
      return { screenText: { text, present: body.present !== false }, ...windowPart };
    }
    case "sprite": {
      if (!isRecord(body)) fail(where, "must be an object");
      onlyKeys(body, ["index", "x", "y", "enabled"], where);
      const index = integer(body.index, `${where}.index`, 0, 7);
      const x = optionalInteger(body.x, `${where}.x`, 0, 511);
      const y = optionalInteger(body.y, `${where}.y`, 0, 255);
      if (body.enabled !== undefined && typeof body.enabled !== "boolean") fail(`${where}.enabled`, "must be a boolean");
      if (x === undefined && y === undefined && body.enabled === undefined) fail(where, "needs x, y or enabled");
      return {
        sprite: {
          index,
          ...(x === undefined ? {} : { x }),
          ...(y === undefined ? {} : { y }),
          ...(body.enabled === undefined ? {} : { enabled: body.enabled as boolean }),
        },
        ...windowPart,
      };
    }
    case "audio": {
      if (!isRecord(body)) fail(where, "must be an object");
      onlyKeys(body, ["voice", "active", "clicksMax", "levelMin"], where);
      const voice = optionalInteger(body.voice, `${where}.voice`, 1, 3);
      const clicksMax = optionalInteger(body.clicksMax, `${where}.clicksMax`, 0, 1000);
      const levelMin = optionalInteger(body.levelMin, `${where}.levelMin`, 0, 100);
      if (body.active !== undefined && typeof body.active !== "boolean") fail(`${where}.active`, "must be a boolean");
      if (voice === undefined && body.active === undefined && clicksMax === undefined && levelMin === undefined) fail(where, "needs voice with active or levelMin, or active, clicksMax or levelMin");
      if (voice !== undefined && body.active === undefined && levelMin === undefined) fail(where, "voice needs active or levelMin");
      return {
        audio: {
          ...(voice === undefined ? {} : { voice }),
          ...(body.active === undefined ? {} : { active: body.active as boolean }),
          ...(clicksMax === undefined ? {} : { clicksMax }),
          ...(levelMin === undefined ? {} : { levelMin }),
        },
        ...windowPart,
      };
    }
    case "frameHash": {
      if (typeof body !== "string" || !/^[0-9a-f]{8,64}$/i.test(body)) fail(where, "must be 8 to 64 hex digits");
      return { frameHash: body.toLowerCase(), ...windowPart };
    }
  }
}

function parseStep(value: unknown, path: string, maxFrames: number): Step {
  if (!isRecord(value)) fail(path, "must be an object");
  onlyKeys(value, ["frame", "input", "assert", "capture"], path);
  const frame = integer(value.frame, `${path}.frame`, 0, maxFrames - 1);
  const step: { frame: number; input?: StepInput; assert?: Assert[]; capture?: { name: string } } = { frame };
  if (value.input !== undefined) step.input = parseInput(value.input, `${path}.input`);
  if (value.assert !== undefined) {
    if (!Array.isArray(value.assert) || value.assert.length === 0 || value.assert.length > MAX_ASSERTS_PER_STEP) {
      fail(`${path}.assert`, `must be an array of 1 to ${MAX_ASSERTS_PER_STEP} assertions`);
    }
    step.assert = value.assert.map((entry, index) => parseAssert(entry, `${path}.assert[${index}]`));
  }
  if (value.capture !== undefined) {
    if (!isRecord(value.capture)) fail(`${path}.capture`, "must be an object");
    onlyKeys(value.capture, ["name"], `${path}.capture`);
    const name = nonEmptyString(value.capture.name, `${path}.capture.name`, 64);
    if (!/^[\w.-]+$/.test(name)) fail(`${path}.capture.name`, "may contain only letters, digits, '_', '-' and '.'");
    step.capture = { name };
  }
  if (!step.input && !step.assert && !step.capture) fail(path, "needs input, assert or capture");
  return step;
}

/**
 * Validates a timeline (inline or read from a scenario file) against `maxFrames`. Errors name the
 * JSON path of the defect, for example `$.timeline[3].assert[0].memory.type`.
 */
export function parseTimeline(value: unknown, maxFrames: number, path = "$.timeline"): Step[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEPS) {
    fail(path, `must be an array of 1 to ${MAX_STEPS} steps`);
  }
  const steps = value.map((entry, index) => parseStep(entry, `${path}[${index}]`, maxFrames));
  const captureNames = new Set<string>();
  steps.forEach((step, index) => {
    if (!step.capture) return;
    if (captureNames.has(step.capture.name)) fail(`${path}[${index}].capture.name`, `"${step.capture.name}" is used twice`);
    captureNames.add(step.capture.name);
  });
  if (captureNames.size > MAX_CAPTURES) fail(path, `has more than ${MAX_CAPTURES} captures`);
  return steps;
}

/** Active-low byte for a control port, as $DC00/$DC01 read it: $FF is no input. */
export function joystickByte(directions: readonly JoyDirection[]): number {
  return directions.reduce((value, direction) => value & ~JOY_BITS[direction], 0xff) & 0xff;
}

// ---------------------------------------------------------------------------------------- schedule

export interface ScheduledAssert {
  /** Index of the step in the timeline and of the assertion in the step, for reports. */
  readonly step: number;
  readonly index: number;
  /** Frame the step names. */
  readonly frame: number;
  readonly assert: Assert;
  /** Frames from frame - window to frame + window (tolerance mode); 0 in exact mode. */
  readonly window: number;
}

export interface FrameActions {
  readonly joy1?: number;
  readonly joy2?: number;
  readonly keys: string[];
  readonly captures: string[];
}

export interface ScenarioPlan {
  readonly mode: ResolvedMode;
  readonly steps: readonly Step[];
  readonly actions: ReadonlyMap<number, FrameActions>;
  readonly asserts: readonly ScheduledAssert[];
  /** Last frame the run must reach: the last step frame, or the end of the last assertion window. */
  readonly lastFrame: number;
  /**
   * The frames at which the run loop acts, ascending: frames with input or captures and every frame
   * of an assertion window. A driver reaches each in turn; it may pass the frames between them
   * without stopping when it can count frames otherwise.
   */
  readonly frames: readonly number[];
}

/** Sorts the steps by frame (stable) and collects what happens at every frame. */
export function planScenario(steps: readonly Step[], mode: ResolvedMode, maxFrames: number): ScenarioPlan {
  const order = steps.map((step, index) => ({ step, index })).sort((a, b) => a.step.frame - b.step.frame || a.index - b.index);
  const actions = new Map<number, { joy1?: number; joy2?: number; keys: string[]; captures: string[] }>();
  const asserts: ScheduledAssert[] = [];
  let lastFrame = 0;
  for (const { step, index } of order) {
    lastFrame = Math.max(lastFrame, step.frame);
    if (step.input || step.capture) {
      const entry = actions.get(step.frame) ?? { keys: [], captures: [] };
      if (step.input?.joy1) entry.joy1 = joystickByte(step.input.joy1);
      if (step.input?.joy2) entry.joy2 = joystickByte(step.input.joy2);
      if (step.input?.key) entry.keys.push(step.input.key);
      if (step.capture) entry.captures.push(step.capture.name);
      actions.set(step.frame, entry);
    }
    step.assert?.forEach((assert, assertIndex) => {
      const window = mode === "tolerance" ? (assert.windowFrames ?? 0) : 0;
      asserts.push({ step: index, index: assertIndex, frame: step.frame, assert, window });
      lastFrame = Math.max(lastFrame, Math.min(maxFrames - 1, step.frame + window));
    });
  }
  const frames = new Set<number>(actions.keys());
  for (const { frame, window } of asserts) {
    for (let candidate = Math.max(0, frame - window); candidate <= Math.min(lastFrame, frame + window); candidate += 1) frames.add(candidate);
  }
  return { mode, steps, actions, asserts, lastFrame, frames: [...frames].sort((a, b) => a - b) };
}

// ---------------------------------------------------------------------------------------- driver contract

/**
 * What a backend provides to run a scenario. The run loop calls start once, then for each frame
 * waitForFrame, applyJoystick/typeKeys, the observer reads and capture, and finally finish (also
 * after an error or a cancellation).
 */
export interface ScenarioDriver {
  readonly backend: string;
  /** Modes this driver can run; the first is used for "auto". */
  readonly modes: readonly ResolvedMode[];
  readonly observer: MachineObserver;
  /** Reads of the observer may be started together: the assertions of a frame then cost one round trip instead of one each. */
  readonly readsTogether?: boolean;
  /** Loads and starts the program with the frame clock armed, so that the next stop is frame 0. */
  start(plan: ScenarioPlan): Promise<void>;
  /**
   * Lets the machine run until it is stopped at the frame clock of `frame`. Calls come with
   * ascending frames; frames between two calls pass without the run loop acting on them. Throws
   * FrameClockTimeoutError naming the first frame the clock did not reach.
   */
  waitForFrame(frame: number): Promise<void>;
  applyJoystick(port: 1 | 2, activeLow: number): Promise<void>;
  typeKeys(text: string): Promise<void>;
  /** Saves the current picture and returns the file path. */
  capture(name: string, frame: number): Promise<string>;
  /** Removes everything the run installed and lets the machine run. Called exactly once. */
  finish(): Promise<void>;
}

export class FrameClockTimeoutError extends Error {
  constructor(readonly frame: number, readonly waitedMs: number, readonly hint?: string) {
    super(`The frame clock did not reach frame ${frame} within ${waitedMs} ms${hint ? ` (${hint})` : ""}.`);
    this.name = "FrameClockTimeoutError";
  }

  /** The same timeout, for a run that knows which frame was the first one missed. */
  atFrame(frame: number): FrameClockTimeoutError {
    return new FrameClockTimeoutError(frame, this.waitedMs, this.hint);
  }
}

/** The program executed a JAM or BRK opcode before `frame`. */
export class ProgramCrashError extends FrameClockTimeoutError {
  constructor(frame: number, readonly report: CrashReport) {
    super(frame, 0);
    this.message = `The program crashed before frame ${frame}. ${report.notes.join(" ")}`;
    this.name = "ProgramCrashError";
  }
}

// ---------------------------------------------------------------------------------------- run loop

export interface ScenarioFailure {
  readonly frame: number;
  readonly kind: AssertKind | "frameClock" | "crash";
  readonly step?: number;
  /** The address that a memory assertion read. */
  readonly at?: string;
  readonly expected: unknown;
  readonly observed: unknown;
}

export interface StepReport {
  readonly step: number;
  readonly frame: number;
  readonly passed: boolean;
  readonly asserts?: ReadonlyArray<{ kind: AssertKind; passed: boolean; frame: number; expected: unknown; observed: unknown }>;
  readonly capture?: string;
}

export interface ScenarioResult {
  readonly passed: boolean;
  readonly mode: ResolvedMode;
  readonly backend: string;
  readonly framesRun: number;
  readonly failed: readonly ScenarioFailure[];
  readonly captures: readonly string[];
  /** Every step with its outcome; filled by the tool only when verbose output is requested. */
  readonly steps: readonly StepReport[];
}

export interface RunScenarioOptions {
  readonly mode?: ScenarioMode;
  readonly maxFrames: number;
  readonly signal?: AbortSignal;
  readonly symbols?: ReadonlyMap<string, number>;
  readonly onFrame?: (frame: number, lastFrame: number) => void;
  /** Also stops at every multiple of this many frames up to the last frame, so that `onVisit` sees a dense trace. */
  readonly visitEvery?: number;
  /** Called after each visited frame has stopped at the frame clock, before inputs and asserts of that frame. */
  readonly onVisit?: (frame: number, observer: MachineObserver) => Promise<void>;
}

export function resolveMode(requested: ScenarioMode | undefined, supported: readonly ResolvedMode[], backend: string): ResolvedMode {
  if (requested === undefined || requested === "auto") return supported[0]!;
  if (!supported.includes(requested)) {
    throw new ScenarioValidationError(`$.mode: ${backend} runs scenarios in ${supported.join(" or ")} mode, not ${requested}.`, "$.mode");
  }
  return requested;
}

interface PendingAssert {
  readonly scheduled: ScheduledAssert;
  /** Outcome at the nominal frame, reported when no frame of the window passes. */
  nominal?: AssertOutcome;
  done: boolean;
}

/** Runs the plan on the driver. Assertion failures are results; driver errors propagate after finish. */
export async function runScenario(steps: readonly Step[], driver: ScenarioDriver, options: RunScenarioOptions): Promise<ScenarioResult> {
  const mode = resolveMode(options.mode, driver.modes, driver.backend);
  let plan = planScenario(steps, mode, options.maxFrames);
  if (options.visitEvery !== undefined) {
    const every = Math.max(1, Math.floor(options.visitEvery));
    const visited = new Set(plan.frames);
    for (let frame = 0; frame <= plan.lastFrame; frame += every) visited.add(frame);
    plan = { ...plan, frames: [...visited].sort((a, b) => a - b) };
  }
  const symbols = options.symbols ?? new Map<string, number>();
  const failed: ScenarioFailure[] = [];
  const captures: string[] = [];
  const captureByStep = new Map<number, string>();
  const outcomes = new Map<number, Array<{ index: number; kind: AssertKind; passed: boolean; frame: number; expected: unknown; observed: unknown }>>();
  const pending: PendingAssert[] = plan.asserts.map((scheduled) => ({ scheduled, done: false }));
  let framesRun = 0;

  const settle = (entry: PendingAssert, outcome: AssertOutcome, frame: number) => {
    entry.done = true;
    const { scheduled } = entry;
    const list = outcomes.get(scheduled.step) ?? [];
    list.push({ index: scheduled.index, kind: outcome.kind, passed: outcome.passed, frame, expected: outcome.expected, observed: outcome.observed });
    outcomes.set(scheduled.step, list);
    if (!outcome.passed) {
      failed.push({ frame: scheduled.frame, kind: outcome.kind, step: scheduled.step, ...(outcome.at === undefined ? {} : { at: outcome.at }), expected: outcome.expected, observed: outcome.observed });
    }
  };

  checkAddresses(steps, symbols);
  let runError: unknown;
  try {
    await driver.start(plan);
    for (const frame of plan.frames) {
      options.signal?.throwIfAborted();
      try {
        await driver.waitForFrame(frame);
      } catch (error) {
        if (!(error instanceof FrameClockTimeoutError)) throw error;
        framesRun = error.frame;
        if (error instanceof ProgramCrashError) {
          const { verdict, pc, notes } = error.report;
          failed.push({ frame: error.frame, kind: "crash", expected: `the program runs at frame ${error.frame}`, observed: { verdict, pc: pc.address, ...(pc.symbol ? { symbol: pc.symbol } : {}), note: notes.join(" ") } });
        } else failed.push({ frame: error.frame, kind: "frameClock", expected: `a frame-clock stop for frame ${error.frame}`, observed: error.message });
        break;
      }
      framesRun = frame + 1;
      options.onFrame?.(frame, plan.lastFrame);
      await options.onVisit?.(frame, driver.observer);
      const actions = plan.actions.get(frame);
      if (actions?.joy1 !== undefined) await driver.applyJoystick(1, actions.joy1);
      if (actions?.joy2 !== undefined) await driver.applyJoystick(2, actions.joy2);
      for (const text of actions?.keys ?? []) await driver.typeKeys(text);

      const cache = new FrameReadCache(driver.observer);
      const due = pending.filter(({ done, scheduled }) => !done && Math.abs(frame - scheduled.frame) <= scheduled.window);
      const evaluate = ({ scheduled }: PendingAssert) => evaluateAssert(scheduled.assert, cache, symbols);
      const together = driver.readsTogether ? await Promise.all(due.map(evaluate)) : undefined;
      for (const [index, entry] of due.entries()) {
        const { scheduled } = entry;
        const outcome = together?.[index] ?? await evaluate(entry);
        if (frame === scheduled.frame) entry.nominal = outcome;
        if (outcome.passed) settle(entry, outcome, frame);
        else if (frame === scheduled.frame + scheduled.window) settle(entry, entry.nominal ?? outcome, scheduled.frame);
      }
      for (const name of actions?.captures ?? []) {
        const file = await driver.capture(name, frame);
        captures.push(file);
        const stepIndex = plan.steps.findIndex((step) => step.capture?.name === name);
        if (stepIndex >= 0) captureByStep.set(stepIndex, file);
      }
    }
    // A window cut short by maxFrames ends at the last frame run.
    for (const entry of pending.filter((candidate) => !candidate.done)) {
      settle(entry, entry.nominal ?? { kind: kindOf(entry.scheduled.assert), passed: false, expected: describeExpected(entry.scheduled.assert), observed: "not reached" }, entry.scheduled.frame);
    }
  } catch (error) {
    runError = error;
  }
  // finish always runs; its own error is reported only when the run itself succeeded.
  try {
    await driver.finish();
  } catch (error) {
    if (runError === undefined) runError = error;
  }
  if (runError !== undefined) throw runError;

  failed.sort((a, b) => a.frame - b.frame || (a.step ?? -1) - (b.step ?? -1));
  const reports: StepReport[] = steps.map((step, index) => {
    const list = (outcomes.get(index) ?? []).sort((a, b) => a.index - b.index);
    const capture = captureByStep.get(index);
    return {
      step: index,
      frame: step.frame,
      passed: list.every((entry) => entry.passed) && (step.assert === undefined || list.length === step.assert.length),
      ...(list.length > 0 ? { asserts: list.map(({ index: _index, ...rest }) => rest) } : {}),
      ...(capture ? { capture } : {}),
    };
  });
  return { passed: failed.length === 0, mode, backend: driver.backend, framesRun, failed, captures, steps: reports };
}

/** Every memory assertion must name an address or a known label before the machine is touched. */
export function checkAddresses(steps: readonly Step[], symbols: ReadonlyMap<string, number>, path = "$.timeline"): void {
  steps.forEach((step, index) => step.assert?.forEach((assert, assertIndex) => {
    if (!("memory" in assert)) return;
    const where = `${path}[${index}].assert[${assertIndex}].memory.at`;
    try {
      resolveAddress(assert.memory.at, symbols, where);
    } catch (error) {
      if (error instanceof UnknownLabelError) fail(where, error.message);
      throw error;
    }
  }));
}

export function kindOf(assert: Assert): AssertKind {
  if ("memory" in assert) return "memory";
  if ("screenText" in assert) return "screenText";
  if ("sprite" in assert) return "sprite";
  if ("audio" in assert) return "audio";
  return "frameHash";
}

export function describeExpected(assert: Assert): unknown {
  if ("memory" in assert) {
    const { at: _at, type: _type, bytes: _bytes, ...limits } = assert.memory;
    return limits;
  }
  if ("screenText" in assert) return assert.screenText;
  if ("sprite" in assert) {
    const { index: _index, ...fields } = assert.sprite;
    return fields;
  }
  if ("audio" in assert) return assert.audio;
  return assert.frameHash;
}

/**
 * Reads of one frame stop, shared by its assertions: the machine is stopped, so the same address,
 * screen or picture reads the same value for every assertion of the frame.
 */
class FrameReadCache implements MachineObserver {
  private readonly memory = new Map<string, Promise<Uint8Array>>();
  private readonly io = new Map<string, Promise<Uint8Array>>();
  private screen?: Promise<string>;
  private hash?: Promise<string>;

  captureAudio?: () => Promise<CapturedAudio>;
  private audio?: Promise<CapturedAudio>;

  constructor(private readonly inner: MachineObserver) {
    if (inner.captureAudio) this.captureAudio = () => (this.audio ??= inner.captureAudio!());
  }

  readMemory(address: number, length: number): Promise<Uint8Array> {
    const key = `${address}:${length}`;
    let read = this.memory.get(key);
    if (!read) { read = this.inner.readMemory(address, length); this.memory.set(key, read); }
    return read;
  }

  readIo(address: number, length: number): Promise<Uint8Array> {
    const key = `${address}:${length}`;
    let read = this.io.get(key);
    if (!read) { read = this.inner.readIo(address, length); this.io.set(key, read); }
    return read;
  }

  readScreenText(): Promise<string> {
    this.screen ??= this.inner.readScreenText();
    return this.screen;
  }

  frameHash(): Promise<string> {
    this.hash ??= this.inner.frameHash();
    return this.hash;
  }
}
