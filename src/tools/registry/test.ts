import fs from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";
import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  type OperationHandlerMap,
  type OperationMap,
  type ToolExecutionContext,
  type ToolRunResult,
} from "../types.js";
import {
  arraySchema,
  booleanSchema,
  literalSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
  listed,
} from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolExecutionError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { readHostFile, refuseInputAsOutput, resolveHostPath } from "../../hostPaths.js";
import { readPrgFile } from "../../vice/cartridge.js";
import { BUILD_DIR, loadManifest, manifestSegments, resolveProjectDir } from "../../project/build.js";
import { MANIFEST_FILE } from "../../project/manifest.js";
import { namesByAddress, parseSymbolFile, setProgramSegments, setViceSymbols, type ProgramSegment } from "../translation/symbolRegistry.js";
import { createDefaultRunDirectory } from "../../runArtifacts.js";
import {
  MAX_FRAMES_LIMIT,
  ScenarioValidationError,
  parseTimeline,
  runScenario,
  type FrameClockSpec,
  type ScenarioMode,
} from "../../testing/scenario.js";
import { resolveFrameClock, type ResolvedFrameClock } from "../../testing/frameClock.js";
import { parseMachineProfile, takeMachineArg, withMachineProfile } from "../../machineProfile.js";
import type { MachineObserver } from "../../testing/assertions.js";
import { MATRIX_BACKENDS, SID_MODELS, VIDEO_STANDARDS, MatrixValidationError, UnavailableConfiguration, expandAxes, profileOf, runMatrix, sampleFrame, type TraceSample } from "../../testing/matrix.js";
import { prgEntry, ViceScenarioDriver } from "../../testing/scenarioRunnerVice.js";
import { stereoToCenteredMono } from "../../audio/record_and_analyze_audio.js";
import { HardwareScenarioDriver } from "../../testing/scenarioRunnerHardware.js";
import { recordScenario } from "../../testing/recordReplay.js";
import { LeaderboardBindError, resolveBindAddress, startLeaderboardServer } from "../../testing/leaderboardServer.js";
import { runUnitCases, hex4, type UnitCase, type UnitExpect, type UnitInput } from "../../testing/unit.js";
import { assembleSource, doubts } from "../sourceAssembly.js";
import { assemblyFailure, readProgramSource, refuseFileName } from "../programRunners.js";
import {
  MAX_FUZZ_FRAMES,
  MAX_FUZZ_RUNS,
  MAX_FUZZ_TOTAL_FRAMES,
  MAX_SCRIPT_SEGMENTS,
  MAX_STATE_RANGES,
  MAX_STATE_RANGE_LENGTH,
  runFuzz,
  type FuzzPolicy,
  type StateRange,
} from "../../testing/fuzz.js";
import { resolveAddress, UnknownLabelError } from "../../testing/assertions.js";
import { stripHexByteSeparators } from "../hex.js";
import { JOY_DIRECTIONS } from "../../testing/scenario.js";

/** Largest scenario file accepted (a timeline of 10,000 steps fits easily). */
const MAX_TIMELINE_FILE_BYTES = 4 * 1024 * 1024;
/** Largest PRG: 64 KiB of RAM plus the load address. */
const MAX_PRG_BYTES = 0x10002;
const MAX_SYMBOL_FILE_BYTES = 4 * 1024 * 1024;

type ProgramArg = { prgPath?: string; symbolsFile?: string; project?: string; tapeAddress?: number };

const programSchema = listed(
  objectSchema<ProgramArg>({
    properties: {
      prgPath: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
      symbolsFile: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
      project: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
      tapeAddress: optionalSchema(numberSchema({ integer: true, minimum: 0x400, maximum: 0xcfff })),
    },
    additionalProperties: false,
  }),
  { type: "object", properties: { prgPath: {}, symbolsFile: {}, project: {}, tapeAddress: {} } },
);

export type FrameClockArg = { label?: string; rasterLine?: number };

export const frameClockSchema = listed(
  objectSchema<FrameClockArg>({
    properties: {
      label: optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })),
      rasterLine: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 311 })),
    },
    additionalProperties: false,
  }),
  { type: "object", properties: { label: {}, rasterLine: {} } },
);

type ScenarioClockArg = FrameClockArg & { counter?: string };

/** `counter` lets a run visit only the frames of its steps. record and fuzz visit every frame: they accept it, so that one clock fits all operations, and do not use it. */
const scenarioClockSchema = listed(
  objectSchema<ScenarioClockArg>({
    properties: {
      label: optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })),
      rasterLine: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 311 })),
      counter: optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })),
    },
    additionalProperties: false,
  }),
  { type: "object", properties: { label: {}, rasterLine: {}, counter: {} } },
);

type ServerArg = { kind: "leaderboard"; port: number; bind?: string };

const serverSchema = listed(
  optionalSchema(objectSchema<ServerArg>({
    description: "Host test server. port is required: the program under test has its port built in. bind: loopback (default) or an IPv4 address of this host.",
    properties: {
      kind: literalSchema("leaderboard"),
      port: numberSchema({ integer: true, minimum: 1, maximum: 65535 }),
      bind: optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })),
    },
    required: ["kind", "port"],
    additionalProperties: false,
  })),
  { type: "object" },
);

const runScenarioArgsSchema = objectSchema({
  description: "Frame-synced test",
  properties: {
    op: literalSchema("run_scenario"),
    program: programSchema,
    frameClock: scenarioClockSchema,
    snapshot: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    maxFrames: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FRAMES_LIMIT }), { type: "integer" }),
    timeline: listed(optionalSchema(arraySchema(objectSchema({ properties: {}, additionalProperties: true }), { maxItems: 10_000 })), {}),
    timelinePath: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    mode: listed(optionalSchema(stringSchema({ enum: ["auto", "exact", "tolerance"] })), {}),
    server: serverSchema,
    hardReset: listed(optionalSchema(booleanSchema()), {}),
    verbose: listed(optionalSchema(booleanSchema()), {}),
    machine: listed(optionalSchema(objectSchema({ properties: {}, additionalProperties: true })), {}),
  },
  required: ["op", "program", "frameClock", "maxFrames"],
  additionalProperties: false,
});

const MAX_UNIT_CASES = 20_000;
const MAX_UNIT_SOURCE_CHARS = 1_000_000;
const MAX_CYCLE_LIMIT = 10_000_000;

const byteSchema = numberSchema({ integer: true, minimum: 0, maximum: 255 });
const flagsSchema = objectSchema({
  properties: Object.fromEntries(["c", "z", "n", "v", "d", "i"].map((key) => [key, optionalSchema(booleanSchema())])),
  additionalProperties: false,
});
/** A label, "$C000", "0xC000" or a decimal address; a number is an address. */
const entrySchema: Schema<string | number> = {
  jsonSchema: { type: ["string", "integer"] },
  parse(value, path = "$.entry") {
    if (typeof value === "number") return numberSchema({ integer: true, minimum: 0, maximum: 0xffff }).parse(value, path);
    return stringSchema({ minLength: 1, maxLength: 256 }).parse(value, path);
  },
};
/** An array of byte values, or hex digits such as "$01 0A" or "010A". */
const unitBytesSchema: Schema<readonly number[]> = {
  jsonSchema: { type: ["string", "array"] },
  parse(value, path = "$.bytes") {
    if (typeof value !== "string") return arraySchema(byteSchema, { minItems: 1, maxItems: 0x10000 }).parse(value, path);
    const digits = stripHexByteSeparators(value);
    if (!/^(?:[0-9a-f]{2})+$/i.test(digits)) validation('bytes must be an array of byte values or pairs of hex digits such as "$01 0A".', path);
    return Array.from(Buffer.from(digits, "hex"));
  },
};
type UnitMemoryArg = { at: string | number; bytes: readonly number[] };
const memoryEntrySchema = objectSchema<UnitMemoryArg>({
  properties: {
    at: entrySchema,
    bytes: unitBytesSchema,
  },
  required: ["at", "bytes"],
  additionalProperties: false,
});
const unitStateProperties = () => ({
  a: optionalSchema(byteSchema),
  x: optionalSchema(byteSchema),
  y: optionalSchema(byteSchema),
  flags: optionalSchema(flagsSchema),
  memory: optionalSchema(arraySchema(memoryEntrySchema, { maxItems: 64 })),
});
const unitCaseSchema = objectSchema({
  properties: {
    name: optionalSchema(stringSchema({ maxLength: 200 })),
    in: optionalSchema(objectSchema({ properties: unitStateProperties(), additionalProperties: false })),
    expect: optionalSchema(objectSchema({ properties: unitStateProperties(), additionalProperties: false })),
    maxCycles: optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: MAX_CYCLE_LIMIT })),
    maxStack: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 256 })),
  },
  additionalProperties: false,
});

const unitArgsSchema = objectSchema({
  description: "Headless subroutine test",
  properties: {
    op: literalSchema("unit"),
    source: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: MAX_UNIT_SOURCE_CHARS })), {}),
    path: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    prgPath: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    symbolsFile: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    entry: listed(entrySchema, {}),
    cases: listed(arraySchema(unitCaseSchema, { minItems: 1, maxItems: MAX_UNIT_CASES }), { type: "array" }),
    defaultMaxCycles: listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: MAX_CYCLE_LIMIT })), { type: "integer" }),
  },
  required: ["op", "entry", "cases"],
  additionalProperties: false,
});

const replayArgsSchema = objectSchema({
  description: "Replay a recorded timeline",
  properties: {
    op: literalSchema("replay"),
    program: programSchema,
    frameClock: scenarioClockSchema,
    timelinePath: listed(stringSchema({ minLength: 1, maxLength: 4096 }), {}),
    maxFrames: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FRAMES_LIMIT }), { type: "integer" }),
    verbose: listed(optionalSchema(booleanSchema()), {}),
  },
  required: ["op", "program", "frameClock", "timelinePath", "maxFrames"],
  additionalProperties: false,
});

const recordArgsSchema = objectSchema({
  description: "Record joystick input",
  properties: {
    op: literalSchema("record"),
    program: programSchema,
    frameClock: scenarioClockSchema,
    frames: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FRAMES_LIMIT }), { type: "integer" }),
    outputPath: listed(stringSchema({ minLength: 1, maxLength: 4096 }), {}),
    overwrite: listed(optionalSchema(booleanSchema()), {}),
    timeline: listed(optionalSchema(arraySchema(objectSchema({ properties: {}, additionalProperties: true }), { maxItems: 10_000 })), {}),
  },
  required: ["op", "program", "frameClock", "frames", "outputPath"],
  additionalProperties: false,
});

const joyListSchema = arraySchema(stringSchema({ enum: [...JOY_DIRECTIONS] }), { maxItems: 5 });

const scriptSegmentSchema = objectSchema({
  properties: {
    frames: numberSchema({ integer: true, minimum: 1, maximum: MAX_FUZZ_FRAMES }),
    joy1: optionalSchema(joyListSchema),
    joy2: optionalSchema(joyListSchema),
    key: optionalSchema(stringSchema({ minLength: 1, maxLength: 80 })),
  },
  required: ["frames"],
  additionalProperties: false,
});

const fuzzArgsSchema = objectSchema({
  description: "Automated playtest",
  properties: {
    op: literalSchema("fuzz"),
    program: programSchema,
    frameClock: scenarioClockSchema,
    snapshot: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    seed: listed(numberSchema({ integer: true, minimum: 0, maximum: 0xffffffff }), { type: "integer" }),
    runs: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FUZZ_RUNS }), { type: "integer" }),
    framesPerRun: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FUZZ_FRAMES }), { type: "integer" }),
    policy: listed(
      optionalSchema({
        jsonSchema: { anyOf: [{ const: "random" }, { type: "object", properties: { script: { type: "array", maxItems: MAX_SCRIPT_SEGMENTS } }, required: ["script"] }] },
        parse: (value: unknown, path?: string): FuzzPolicy => {
          if (value === "random") return "random";
          const parsed = objectSchema({
            properties: { script: arraySchema(scriptSegmentSchema, { minItems: 1, maxItems: MAX_SCRIPT_SEGMENTS }) },
            required: ["script"],
            additionalProperties: false,
          }).parse(value, path) as { script: Extract<FuzzPolicy, { script: unknown }>["script"] };
          return { script: parsed.script };
        },
      } as Schema<FuzzPolicy>),
      {},
    ),
    stateHash: listed(
      arraySchema(
        objectSchema({
          properties: {
            at: stringSchema({ minLength: 1, maxLength: 64 }),
            length: numberSchema({ integer: true, minimum: 1, maximum: MAX_STATE_RANGE_LENGTH }),
          },
          required: ["at", "length"],
          additionalProperties: false,
        }),
        { minItems: 1, maxItems: MAX_STATE_RANGES },
      ),
      {},
    ),
    softlockFrames: listed(numberSchema({ integer: true, minimum: 2, maximum: MAX_FUZZ_FRAMES }), { type: "integer" }),
    outputDir: listed(stringSchema({ minLength: 1, maxLength: 4096 }), {}),
    maxFailures: listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: 200 })), { type: "integer" }),
    frameTimeoutMs: listed(optionalSchema(numberSchema({ integer: true, minimum: 100, maximum: 60_000 })), { type: "integer" }),
  },
  required: ["op", "program", "frameClock", "seed", "runs", "framesPerRun", "stateHash", "softlockFrames", "outputDir"],
  additionalProperties: false,
});

interface TestOperationMap extends OperationMap {
  readonly run_scenario: Record<string, unknown>;
  readonly replay: Record<string, unknown>;
  readonly record: Record<string, unknown>;
  readonly matrix: Record<string, unknown>;
  readonly unit: Record<string, unknown>;
  readonly fuzz: Record<string, unknown>;
}

function resolveEntry(entry: string | number, symbols: ReadonlyMap<string, number>, path = "$.entry"): number {
  if (typeof entry === "number") return entry;
  try {
    return resolveAddress(entry, symbols, path);
  } catch (error) {
    if (!(error instanceof UnknownLabelError)) throw error;
    const known = [...symbols.keys()].slice(0, 20).join(", ");
    return validation(`${path.endsWith(".at") ? "at" : "entry"} ${entry} is not a label of the program${known ? ` (labels: ${known})` : "; pass symbolsFile or an address"}.`, path);
  }
}

type UnitCaseArg = Omit<UnitCase, "in" | "expect"> & {
  in?: Omit<UnitInput, "memory"> & { memory?: readonly UnitMemoryArg[] };
  expect?: Omit<UnitExpect, "memory"> & { memory?: readonly UnitMemoryArg[] };
};

/** The cases with the labels of `memory[].at` resolved. */
function resolveCases(cases: readonly UnitCaseArg[], symbols: ReadonlyMap<string, number>): UnitCase[] {
  return cases.map((testCase, index) => {
    const state = <T extends { memory?: readonly UnitMemoryArg[] }>(side: "in" | "expect", value: T | undefined) => value && {
      ...value,
      ...(value.memory ? { memory: value.memory.map(({ at, bytes }, entry) => ({ at: resolveEntry(at, symbols, `$.cases[${index}].${side}.memory[${entry}].at`), bytes })) } : {}),
    };
    const { in: input, expect, ...rest } = testCase;
    return { ...rest, ...(input ? { in: state("in", input) } : {}), ...(expect ? { expect: state("expect", expect) } : {}) } as UnitCase;
  });
}

function validation(message: string, path: string): never {
  throw new ToolValidationError(message, { path });
}

async function loadTimeline(parsed: { timeline?: unknown; timelinePath?: string }, maxFrames: number) {
  if ((parsed.timeline === undefined) === (parsed.timelinePath === undefined)) {
    validation("Pass exactly one of timeline and timelinePath.", "$.timeline");
  }
  if (parsed.timeline !== undefined) return parseTimeline(parsed.timeline, maxFrames);
  const text = (await readHostFile(parsed.timelinePath!, { maxBytes: MAX_TIMELINE_FILE_BYTES })).toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    validation(`timelinePath is not JSON: ${error instanceof Error ? error.message : String(error)}`, "$.timelinePath");
  }
  return parseTimeline(value, maxFrames, "timelinePath:$");
}

interface ScenarioRequest {
  program: ProgramArg; frameClock: ScenarioClockArg; snapshot?: string; maxFrames: number;
  timeline?: unknown[]; timelinePath?: string; mode?: ScenarioMode; verbose?: boolean; server?: ServerArg; hardReset?: boolean;
}

/** Starts the test server around `run` and reports its request log; the server is closed on every exit. */
async function withScenarioServer<T>(spec: ServerArg | undefined, run: () => Promise<T>): Promise<{ value: T; server?: Record<string, unknown> }> {
  if (!spec) return { value: await run() };
  let server;
  try {
    server = await startLeaderboardServer({ port: spec.port, ...(spec.bind !== undefined ? { bind: spec.bind } : {}) });
  } catch (error) {
    throw new ToolExecutionError(`The test server could not listen on port ${spec.port}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const value = await run();
    return { value, server: { kind: "leaderboard", host: server.host, port: server.port, ...server.log() } };
  } finally {
    await server.close();
  }
}

/** Refuses a bind address that is not loopback or an address of this host, before the machine is touched. */
function checkServerBind(spec: ServerArg | undefined): void {
  if (spec?.bind === undefined) return;
  try {
    resolveBindAddress(spec.bind);
  } catch (error) {
    if (error instanceof LeaderboardBindError) validation(error.message, "$.server.bind");
    throw error;
  }
}

function clockSpecOf(frameClock: ScenarioClockArg): FrameClockSpec {
  const clockKeys = [frameClock.label, frameClock.rasterLine].filter((value) => value !== undefined);
  if (clockKeys.length !== 1) validation("frameClock needs exactly one of label and rasterLine.", "$.frameClock");
  if (frameClock.counter !== undefined && frameClock.label === undefined) validation("frameClock.counter needs a label clock.", "$.frameClock.counter");
  return frameClock.label !== undefined ? { label: frameClock.label, ...(frameClock.counter !== undefined ? { counter: frameClock.counter } : {}) } : { rasterLine: frameClock.rasterLine! };
}

/** The clock without its counter, for an operation that stops at every frame. */
function everyFrame(clock: ResolvedFrameClock): ResolvedFrameClock {
  if (clock.kind !== "address") return clock;
  const { counter: _unused, ...rest } = clock;
  return rest;
}

/**
 * Reads the PRG and the label file of a program argument. With `project`, they are the outputs of the
 * last c64_project build of that directory, and `reservedEnd` is the highest end of its declared segments. `inputs` are
 * the paths of these files.
 */
async function loadProgram(program: ProgramArg, needPrg: boolean): Promise<{ symbols: Map<string, number>; prg?: Buffer; reservedEnd?: number; segments?: ProgramSegment[]; inputs: string[] }> {
  let prgPath = program.prgPath;
  let symbolsFile = program.symbolsFile;
  let reservedEnd: number | undefined;
  let segments: ProgramSegment[] | undefined;
  let manifestFile: string | undefined;
  if (program.project !== undefined) {
    if (prgPath !== undefined || symbolsFile !== undefined) validation("Pass either program.project or prgPath and symbolsFile.", "$.program.project");
    const dir = resolveProjectDir(program.project);
    const manifest = await loadManifest(dir);
    manifestFile = path.join(dir, MANIFEST_FILE);
    prgPath = path.join(dir, BUILD_DIR, `${manifest.name}.prg`);
    symbolsFile = path.join(dir, BUILD_DIR, `${manifest.name}.labels`);
    if (!fs.existsSync(prgPath)) validation(`${program.project} has no build output; run c64_project build first.`, "$.program.project");
    segments = manifestSegments(manifest);
    if (manifest.segments.length > 0) reservedEnd = Math.max(...manifest.segments.map((segment) => segment.end));
  }
  if (prgPath === undefined && needPrg) validation("program needs prgPath.", "$.program.prgPath");
  const symbols = symbolsFile !== undefined
    ? parseSymbolFile((await readHostFile(symbolsFile, { maxBytes: MAX_SYMBOL_FILE_BYTES })).toString("utf8"))
    : new Map<string, number>();
  const prg = needPrg ? await readPrgFile(prgPath!, "$.program.prgPath", MAX_PRG_BYTES) : undefined;
  return { symbols, inputs: [prgPath, symbolsFile, manifestFile].filter((file) => file !== undefined), ...(prg ? { prg } : {}), ...(reservedEnd !== undefined ? { reservedEnd } : {}), ...(segments ? { segments } : {}) };
}

/** Reads the files of a program and resolves its frame clock without touching the machine. */
async function checkProgram(parsed: ScenarioRequest, ctx: ToolExecutionContext): Promise<void> {
  const clock = clockSpecOf(parsed.frameClock);
  const { symbols } = await loadProgram(parsed.program, true);
  if (isVice(ctx)) resolveFrameClock(clock, symbols);
}

/** The run starts a program: its labels and segments replace those of an earlier program. */
function registerProgram(symbols: Map<string, number>, segments: readonly ProgramSegment[] = []): void {
  setViceSymbols(symbols);
  setProgramSegments(segments);
}

/** Writes a temporary file beside the target and renames it into place; without `overwrite` an existing file is never replaced. */
async function writeFileAtomically(target: string, text: string, overwrite: boolean): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  await fsp.writeFile(temporary, text, { flag: "wx" });
  try {
    if (overwrite) {
      await fsp.rename(temporary, target);
    } else {
      // link fails when the target exists, so a file created since the check is not replaced.
      try {
        await fsp.link(temporary, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") validation(`outputPath ${target} exists; pass overwrite: true to replace it.`, "$.outputPath");
        throw error;
      }
      await fsp.unlink(temporary);
    }
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw error;
  }
}

function progressReporter(ctx: ToolExecutionContext) {
  let reported = -1;
  return (frame: number, lastFrame: number) => {
    if (!ctx.reportProgress || (frame - reported < 500 && frame !== lastFrame)) return;
    reported = frame;
    ctx.reportProgress(frame + 1, lastFrame + 1, `frame ${frame}`);
  };
}

const isVice = (ctx: ToolExecutionContext) => (ctx.platform?.id ?? "vice") === "vice";

/** Runs a validated timeline on the active backend: VICE (exact) or an Ultimate over REST (exact with the test hook, otherwise tolerance). */
interface TraceOptions { every: number; onVisit: (frame: number, observer: MachineObserver) => Promise<void> }

async function execute(
  parsed: ScenarioRequest,
  ctx: ToolExecutionContext,
  steps: ReturnType<typeof parseTimeline>,
  options: { skipFrameHashOnHardware?: boolean; trace?: TraceOptions } = {},
): Promise<{ result: Awaited<ReturnType<typeof runScenario>>; notes: string[]; server?: Record<string, unknown> }> {
  const { program } = parsed;
  const clockSpec = clockSpecOf(parsed.frameClock);
  const { symbols, prg, reservedEnd, segments } = await loadProgram(program, true);
  const onFrame = progressReporter(ctx);
  const common = {
    maxFrames: parsed.maxFrames,
    symbols,
    ...(parsed.mode ? { mode: parsed.mode } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    onFrame,
    ...(options.trace ? { visitEvery: options.trace.every, onVisit: options.trace.onVisit } : {}),
  };
  if (!isVice(ctx)) {
    if (parsed.snapshot !== undefined) validation("snapshot is only available on the vice backend.", "$.snapshot");
    const notes: string[] = [];
    if (parsed.server && parsed.server.bind === undefined) {
      notes.push("The test server listens on loopback (127.0.0.1), which a real Ultimate cannot reach. Set server.bind to an IPv4 address of this host on the device's network.");
    }
    let hardwareSteps = steps;
    if (options.skipFrameHashOnHardware) {
      // A recorded timeline ends with a picture hash, which only VICE can check.
      let skipped = 0;
      hardwareSteps = [];
      for (const step of steps) {
        const kept = step.assert?.filter((entry) => !("frameHash" in entry));
        skipped += (step.assert?.length ?? 0) - (kept?.length ?? 0);
        const { assert: _assert, ...rest } = step;
        const next = kept && kept.length > 0 ? { ...rest, assert: kept } : rest;
        if (next.input || next.capture || kept?.length) hardwareSteps.push(next);
      }
      if (skipped > 0) notes.push(`${skipped} frameHash assertion${skipped === 1 ? "" : "s"} skipped: the picture hash can only be checked on vice.`);
    }
    const driver = new HardwareScenarioDriver(ctx.client as never, {
      program: prg!,
      symbols,
      ...(program.tapeAddress !== undefined ? { tapeAddress: program.tapeAddress } : {}),
      ...(reservedEnd !== undefined ? { reservedEnd } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      // The same audio stream that c64_sound capture_samples reads; never the SID registers over DMA.
      captureAudio: async () => {
        const capture = await ctx.client.captureSamples({ count: 12_000, ...(ctx.signal ? { signal: ctx.signal } : {}) });
        return { samples: stereoToCenteredMono(capture.samples), sampleRate: capture.sampleRateHz, ...(capture.loss?.filledPairs ? { filledMs: Math.max(1, Math.round((capture.loss.filledPairs * 1000) / capture.sampleRateHz)) } : {}) };
      },
    });
    registerProgram(symbols, segments);
    const { value: result, server } = await withScenarioServer(parsed.server, () => runScenario(hardwareSteps, driver, common));
    return { result, notes: [...notes, ...driver.notes], ...(server ? { server } : {}) };
  }
  const clock = resolveFrameClock(clockSpec, symbols);
  const snapshotPath = parsed.snapshot === undefined ? undefined : resolveHostPath(parsed.snapshot, { purpose: "read" });
  if (snapshotPath !== undefined && !fs.existsSync(snapshotPath)) validation(`snapshot ${parsed.snapshot} does not exist.`, "$.snapshot");
  let captureDirectory: Promise<string> | undefined;
  let serverReport: Record<string, unknown> | undefined;
  const result = await ctx.client.viceExclusiveMonitor(async (client, tools) => {
    registerProgram(symbols, segments);
    const driver = new ViceScenarioDriver(client, {
      source: snapshotPath === undefined ? { kind: "prg", bytes: prg! } : { kind: "snapshot", path: snapshotPath },
      clock,
      bootToBasic: tools.bootToBasic,
      loadSnapshot: tools.loadSnapshot,
      captureDirectory: () => (captureDirectory ??= createDefaultRunDirectory("scenario")),
      addressSymbols: namesByAddress(symbols),
      ...(parsed.hardReset ? { hardReset: true } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const outcome = await withScenarioServer(parsed.server, () => runScenario(steps, driver, common));
    serverReport = outcome.server;
    return outcome.value;
  });
  return { result, notes: [], ...(serverReport ? { server: serverReport } : {}) };
}

function scenarioResult({ result, notes, server }: { result: Awaited<ReturnType<typeof runScenario>>; notes: string[]; server?: Record<string, unknown> }, verbose: boolean | undefined) {
  return jsonResult(
    {
      passed: result.passed,
      mode: result.mode,
      framesRun: result.framesRun,
      failed: result.failed,
      captures: result.captures,
      ...(notes.length > 0 ? { notes } : {}),
      ...(server ? { server } : {}),
      ...(verbose ? { steps: result.steps } : {}),
    },
    { success: true, passed: result.passed },
  );
}

function failure(error: unknown, op: string) {
  if (error instanceof MatrixValidationError) return toolErrorResult(new ToolValidationError(error.message, { path: error.path }));
  if (error instanceof ScenarioValidationError) return toolErrorResult(new ToolValidationError(error.message, { path: error.path }));
  if (error instanceof ToolError) return toolErrorResult(error);
  if (error instanceof Error && error.name === "AbortError") return toolErrorResult(new ToolExecutionError(`${op} was cancelled.`));
  return unknownErrorResult(error);
}

/** Frames a fuzz run waits for the frame clock before it calls the program crashed. */
const FUZZ_FRAME_TIMEOUT_MS = 2000;

const fuzzOperation = async (args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
    try {
      const parsed = fuzzArgsSchema.parse(args) as {
        program: ProgramArg; frameClock: FrameClockArg; snapshot?: string; seed: number; runs: number; framesPerRun: number;
        policy?: FuzzPolicy; stateHash: readonly StateRange[]; softlockFrames: number; outputDir: string;
        maxFailures?: number; frameTimeoutMs?: number;
      };
      const { program } = parsed;
      if (parsed.softlockFrames > parsed.framesPerRun) validation("softlockFrames cannot exceed framesPerRun.", "$.softlockFrames");
      if (parsed.runs * parsed.framesPerRun > MAX_FUZZ_TOTAL_FRAMES) validation(`runs x framesPerRun is ${parsed.runs * parsed.framesPerRun}; the limit is ${MAX_FUZZ_TOTAL_FRAMES}.`, "$.runs");
      if (parsed.policy !== undefined && parsed.policy !== "random" && parsed.runs > 1) validation("a script policy gives every run the same input; use runs 1 or the random policy.", "$.runs");
      const clockSpec = clockSpecOf(parsed.frameClock);
      const { symbols, prg, segments, inputs } = await loadProgram(program, parsed.snapshot === undefined);
      const clock = everyFrame(resolveFrameClock(clockSpec, symbols));
      parsed.stateHash.forEach((range, index) => {
        try { resolveAddress(range.at, symbols); } catch (error) {
          validation(error instanceof Error ? error.message : String(error), `$.stateHash[${index}].at`);
        }
      });
      const outputDir = resolveHostPath(parsed.outputDir, { purpose: "write" });
      const snapshotPath = parsed.snapshot === undefined ? undefined : resolveHostPath(parsed.snapshot, { purpose: "read" });
      if (snapshotPath !== undefined && !fs.existsSync(snapshotPath)) validation(`snapshot ${parsed.snapshot} does not exist.`, "$.snapshot");
      const reports = fs.existsSync(outputDir) ? fs.readdirSync(outputDir).filter((name) => /^run-\d+-(?:crash|softlock)-f\d+\.json$/.test(name)) : [];
      refuseInputAsOutput(reports.map((name) => path.join(outputDir, name)), [...inputs, snapshotPath], "$.outputDir");
      const addressSymbols = namesByAddress(symbols);
      const codeRange = prg && prg.length >= 3
        ? { start: prgEntry(prg).load, end: prgEntry(prg).load + prg.length - 3 }
        : undefined;

      const result = await ctx.client.viceExclusiveMonitor(async (client, tools) => {
        registerProgram(symbols, segments);
        return runFuzz({
          createDriver: () => new ViceScenarioDriver(client, {
            source: prg ? { kind: "prg", bytes: prg } : { kind: "snapshot", path: snapshotPath! },
            clock,
            bootToBasic: tools.bootToBasic,
            loadSnapshot: tools.loadSnapshot,
            captureDirectory: async () => outputDir,
            frameTimeoutMs: parsed.frameTimeoutMs ?? FUZZ_FRAME_TIMEOUT_MS,
            hardReset: true,
            addressSymbols,
            ...(codeRange ? { codeRange } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }),
          seed: parsed.seed,
          runs: parsed.runs,
          framesPerRun: parsed.framesPerRun,
          policy: parsed.policy ?? "random",
          stateHash: parsed.stateHash,
          softlockFrames: parsed.softlockFrames,
          ...(parsed.maxFailures !== undefined ? { maxFailures: parsed.maxFailures } : {}),
          outputDir,
          symbols,
          ...(codeRange ? { codeRange } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onRun: (run, runs) => ctx.reportProgress?.(run + 1, runs, `run ${run + 1} of ${runs}`),
        });
      });
      return jsonResult({ ...result }, { success: true, crashed: result.crashed, softlocked: result.softlocked, cancelled: result.cancelled });
    } catch (error) {
      if (error instanceof ScenarioValidationError) return toolErrorResult(new ToolValidationError(error.message, { path: error.path }));
      if (error instanceof ToolError) return toolErrorResult(error);
      if (error instanceof Error && error.name === "AbortError") return toolErrorResult(new ToolExecutionError("fuzz was cancelled."));
      return unknownErrorResult(error);
    }
};

/** Total frames over all configurations of one matrix call. */
const MAX_MATRIX_TOTAL_FRAMES = 400_000;
/** Trace samples kept per run; a longer run is traced at a larger frame step. */
const MAX_TRACE_SAMPLES = 2000;

/** Errors that end the whole call: bad input, and a configuration that could not be restored. */
function isFatal(error: unknown): boolean {
  if (error instanceof ScenarioValidationError || error instanceof MatrixValidationError || error instanceof ToolValidationError) return true;
  return error instanceof ToolError && (error.details as { restored?: boolean } | undefined)?.restored === false;
}

const axisHelp = (values: readonly string[]) => ({ type: "array", items: { enum: [...values] } });
const axesHelp = { type: "object", properties: { videoStandard: axisHelp(VIDEO_STANDARDS), sidModel: axisHelp(SID_MODELS), backend: axisHelp(MATRIX_BACKENDS) } };

const matrixArgsSchema = objectSchema({
  description: "Scenario across machine configurations",
  properties: {
    op: literalSchema("matrix"),
    scenarioPath: listed(stringSchema({ minLength: 1, maxLength: 4096 }), { type: "string" }),
    program: programSchema,
    frameClock: scenarioClockSchema,
    maxFrames: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FRAMES_LIMIT }), { type: "integer" }),
    axes: listed(objectSchema({ properties: {}, additionalProperties: true }), { type: "object", properties: { videoStandard: {}, sidModel: {}, backend: {} } }, axesHelp),
    diffEvery: listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: 1000 })), { type: "integer" }),
    mode: listed(optionalSchema(stringSchema({ enum: ["auto", "exact", "tolerance"] })), {}),
  },
  required: ["op", "scenarioPath", "program", "frameClock", "maxFrames", "axes"],
  additionalProperties: false,
});

/** Runs one configuration. Hardware has no scenario driver yet, so it is reported without a device call. */
const matrixOperation = async (args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = matrixArgsSchema.parse(args) as unknown as ScenarioRequest & { scenarioPath: string; axes: unknown; diffEvery?: number };
    const configs = expandAxes(parsed.axes);
    const { axes: _axes, scenarioPath, diffEvery, ...base } = parsed;
    const scenario: ScenarioRequest = { ...base, timelinePath: scenarioPath };
    if (configs.length * scenario.maxFrames > MAX_MATRIX_TOTAL_FRAMES) {
      validation(`${configs.length} configurations x maxFrames ${scenario.maxFrames} exceed the total of ${MAX_MATRIX_TOTAL_FRAMES} frames; lower maxFrames or use fewer configurations.`, "$.maxFrames");
    }
    // One validation error for the call: a bad file, timeline, label or clock is not a per-configuration result.
    const steps = await loadTimeline(scenario, scenario.maxFrames);
    await checkProgram(scenario, ctx);
    const every = Math.max(diffEvery ?? 1, Math.ceil(scenario.maxFrames / MAX_TRACE_SAMPLES));
    // The trace serves the comparison of backends only, and costs a stop, a picture and 2 KB of memory in each frame.
    const compared = new Set(configs.map((config) => config.backend)).size > 1;
    const report = await runMatrix(configs, async (config) => {
      if (config.backend !== "vice") {
        throw new UnavailableConfiguration(`pending (U64): c64_test has no ${config.backend} scenario driver yet; the configuration was not run and no device was contacted.`);
      }
      const trace: TraceSample[] = [];
      let result: Awaited<ReturnType<typeof runScenario>> | undefined;
      const run = async () => {
        result = (await execute(scenario, ctx, steps, compared ? { trace: { every, onVisit: async (frame, observer) => { trace.push(await sampleFrame(frame, observer)); } } } : {})).result;
        return jsonResult({ passed: result.passed }, { success: true });
      };
      const profile = profileOf(config);
      const outcome = profile ? await withMachineProfile(parseMachineProfile(profile), ctx, run) : await run();
      if (outcome.isError || !result) throw new ToolExecutionError("The configuration did not run.");
      return { passed: result.passed, framesRun: result.framesRun, failed: result.failed, trace };
    }, isFatal);
    return jsonResult({ ...report, diffEvery: every }, { success: true, passed: report.passed });
  } catch (error) {
    return failure(error, "matrix");
  }
};

const handlers: OperationHandlerMap<TestOperationMap> = {
  unit: async (args, ctx) => {
    try {
      const parsed = unitArgsSchema.parse(args) as {
        source?: string; path?: string; prgPath?: string; symbolsFile?: string; entry: string | number; cases: readonly UnitCaseArg[]; defaultMaxCycles?: number;
      };
      if ([parsed.source, parsed.path, parsed.prgPath].filter((value) => value !== undefined).length !== 1) validation("Pass exactly one of source (text), path (source file on the host) and prgPath.", "$.source");
      let prg: Uint8Array;
      let symbols: ReadonlyMap<string, number>;
      let made: { assembler?: string; warnings?: string[] } = {};
      if (parsed.prgPath === undefined) {
        if (parsed.source !== undefined) refuseFileName(parsed.source, "$.source");
        const { text, fileName } = parsed.path === undefined ? { text: parsed.source!, fileName: undefined } : await readProgramSource({ path: parsed.path });
        const assembled = await assembleSource(text, { ...(fileName ? { fileName } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });
        if (!assembled.ok || !assembled.prg) {
          throw assemblyFailure(assembled, { path: fileName ? "$.path" : "$.source" });
        }
        prg = assembled.prg;
        symbols = assembled.symbols ?? new Map();
        const warnings = doubts(assembled).map(({ line, message }) => `line ${line}: ${message}`);
        made = { ...(assembled.note ? { assembler: assembled.note } : {}), ...(warnings.length > 0 ? { warnings } : {}) };
        if (parsed.symbolsFile !== undefined) validation("symbolsFile applies to prgPath only.", "$.symbolsFile");
      } else {
        prg = await readPrgFile(parsed.prgPath, "$.prgPath", MAX_PRG_BYTES);
        symbols = parsed.symbolsFile !== undefined
          ? parseSymbolFile((await readHostFile(parsed.symbolsFile, { maxBytes: MAX_SYMBOL_FILE_BYTES })).toString("utf8"))
          : new Map<string, number>();
      }
      const entry = resolveEntry(parsed.entry, symbols);
      const cases = resolveCases(parsed.cases, symbols);
      let result;
      try {
        result = runUnitCases({
          prg, entry, cases, defaultMaxCycles: parsed.defaultMaxCycles ?? 100_000,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        validation(error instanceof Error ? error.message : String(error), "$.cases");
      }
      return jsonResult(
        { ...result, entry: hex4(entry), ...made },
        { success: true, passed: result.passed },
      );
    } catch (error) {
      if (error instanceof ToolError) return toolErrorResult(error);
      if (error instanceof Error && error.name === "AbortError") return toolErrorResult(new ToolExecutionError("unit was cancelled."));
      return unknownErrorResult(error);
    }
  },
  fuzz: (args, ctx) => fuzzOperation(args, ctx),
  // The machine profile wraps the runner call: snapshot, apply, run, restore (also on error).
  run_scenario: async (args, ctx) => {
    const { rest, profile } = takeMachineArg(args);
    if (profile && rest.snapshot !== undefined) {
      throw new ToolValidationError("machine cannot be combined with snapshot: the VICE snapshot restores its own resources, so the profile would not be in effect. Use a PRG, or apply the profile in the snapshot.", { path: "$.machine" });
    }
    let run: () => Promise<ToolRunResult>;
    try {
      const parsed = runScenarioArgsSchema.parse(rest) as ScenarioRequest;
      checkServerBind(parsed.server);
      const steps = await loadTimeline(parsed, parsed.maxFrames);
      await checkProgram(parsed, ctx); // before a profile resets the machine
      run = async () => scenarioResult(await execute(parsed, ctx, steps), parsed.verbose);
    } catch (error) {
      return failure(error, "run_scenario");
    }
    const reported = () => run().catch((error) => failure(error, "run_scenario"));
    return profile ? withMachineProfile(profile, ctx, reported) : reported();
  },
  matrix: matrixOperation,
  replay: async (args, ctx) => {
    try {
      const parsed = replayArgsSchema.parse(args) as ScenarioRequest;
      clockSpecOf(parsed.frameClock);
      const steps = await loadTimeline(parsed, parsed.maxFrames);
      return scenarioResult(await execute({ ...parsed, mode: "auto" }, ctx, steps, { skipFrameHashOnHardware: true }), parsed.verbose);
    } catch (error) {
      return failure(error, "replay");
    }
  },
  record: async (args, ctx) => {
    try {
      const parsed = recordArgsSchema.parse(args) as {
        program: ProgramArg; frameClock: FrameClockArg; frames: number; outputPath: string; overwrite?: boolean; timeline?: unknown[];
      };
      const clockSpec = clockSpecOf(parsed.frameClock);
      const outputPath = resolveHostPath(parsed.outputPath, { purpose: "write" });
      if (parsed.overwrite !== true && fs.existsSync(outputPath)) {
        validation(`outputPath ${parsed.outputPath} exists; pass overwrite: true to replace it.`, "$.outputPath");
      }
      const stimulus = parsed.timeline === undefined ? undefined : parseTimeline(parsed.timeline, parsed.frames);
      const { symbols, prg, segments, inputs } = await loadProgram(parsed.program, true);
      refuseInputAsOutput([outputPath], inputs, "$.outputPath");
      const clock = everyFrame(resolveFrameClock(clockSpec, symbols));
      let captureDirectory: Promise<string> | undefined;
      const recorded = await ctx.client.viceExclusiveMonitor(async (client, tools) => {
        registerProgram(symbols, segments);
        const driver = new ViceScenarioDriver(client, {
          source: { kind: "prg", bytes: prg! },
          clock,
          bootToBasic: tools.bootToBasic,
          captureDirectory: () => (captureDirectory ??= createDefaultRunDirectory("scenario")),
          addressSymbols: namesByAddress(symbols),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return recordScenario(driver, {
          frames: parsed.frames,
          symbols,
          ...(stimulus ? { stimulus } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onFrame: progressReporter(ctx),
        });
      });
      await writeFileAtomically(outputPath, `${JSON.stringify(recorded.timeline, null, 1)}\n`, parsed.overwrite === true);
      return jsonResult(
        { outputPath, frames: recorded.framesRun, steps: recorded.timeline.length, finalFrame: recorded.finalFrame, finalHash: recorded.finalHash },
        { success: true },
      );
    } catch (error) {
      return failure(error, "record");
    }
  },
};

export const testModuleGroup = defineToolModule({
  domain: "test",
  summary: "Frame-synced test scenarios: inputs, assertions and captures keyed by frame number.",
  resources: ["c64://gamedev/test-hook", "c64://gamedev/index"],
  prompts: ["game-development"],
  defaultTags: ["test", "gamedev"],
  workflowHints: [
    "Name a frame clock label the program executes once per frame (its frame interrupt).",
    "Report the failing frames with expected and observed values.",
  ],
  supportedPlatforms: ["c64u", "u2", "vice"],
  tools: [
    {
      name: "c64_test",
      description: "Test scenarios; mode: auto|exact|tolerance.",
      summary: "Run, record, replay and fuzz frame-synced tests.",
      inputSchema: discriminatedUnionSchema({
        description: "Scenarios: skill game-development.",
        variants: [runScenarioArgsSchema.jsonSchema, unitArgsSchema.jsonSchema, replayArgsSchema.jsonSchema, recordArgsSchema.jsonSchema, matrixArgsSchema.jsonSchema, fuzzArgsSchema.jsonSchema],
      }),
      operationEffects: { run_scenario: "write", unit: "read", replay: "write", record: "write", matrix: "write", fuzz: "write" },
      operationPlatforms: { run_scenario: ["vice", "c64u"], replay: ["vice", "c64u"], record: ["vice"], matrix: ["vice"], fuzz: ["vice"] },
      unsupportedPlatformMessage: (op, platform) => op === "record" || op === "matrix"
        ? `${op} runs on the vice backend only; the ${platform} path is not implemented.`
        : op === "fuzz"
        ? `fuzz runs on the vice backend only; the ${platform} path is not implemented yet (hardware fuzzing needs the debug-stream trace, a later milestone).`
        : `${op ?? "this operation"} runs on the vice and c64u backends; the ${platform} path is not implemented.`,
      tags: ["test", "gamedev", "grouped"],
      examples: [
        {
          name: "Sprite moves while fire is held",
          description: "Hold fire on port 2 from frame 10 and check sprite 0 at frame 50.",
          arguments: {
            op: "run_scenario",
            program: { prgPath: "./build/game.prg", symbolsFile: "./build/game.lbl" },
            frameClock: { label: "frame_tick" },
            maxFrames: 100,
            timeline: [{ frame: 10, input: { joy2: ["fire"] } }, { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] }],
          },
        },
      ],
      execute: createOperationDispatcher<TestOperationMap>("c64_test", handlers),
    },
  ],
});
