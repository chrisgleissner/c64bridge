import fs from "node:fs";
import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  type OperationHandlerMap,
  type OperationMap,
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
} from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolExecutionError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { readHostFile, resolveHostPath } from "../../hostPaths.js";
import { parseSymbolFile, setViceSymbols, clearViceSymbols } from "../translation/symbolRegistry.js";
import { createDefaultRunDirectory } from "../../runArtifacts.js";
import {
  MAX_FRAMES_LIMIT,
  ScenarioValidationError,
  parseTimeline,
  runScenario,
  type FrameClockSpec,
  type ScenarioMode,
} from "../../testing/scenario.js";
import { resolveFrameClock } from "../../testing/frameClock.js";
import { ViceScenarioDriver } from "../../testing/scenarioRunnerVice.js";
import { LeaderboardBindError, resolveBindAddress, startLeaderboardServer, type LeaderboardServer } from "../../testing/leaderboardServer.js";

/** Largest scenario file accepted (a timeline of 10,000 steps fits easily). */
const MAX_TIMELINE_FILE_BYTES = 4 * 1024 * 1024;
/** Largest PRG: 64 KiB of RAM plus the load address. */
const MAX_PRG_BYTES = 0x10002;
const MAX_SYMBOL_FILE_BYTES = 4 * 1024 * 1024;

/** Publishes a short JSON schema in tools/list and keeps the full validation of `schema`. */
function listed<T>(schema: Schema<T>, jsonSchema: Schema<T>["jsonSchema"]): Schema<T> {
  return { jsonSchema, parse: (value, path) => schema.parse(value, path) };
}

type ProgramArg = { prgPath?: string; symbolsFile?: string; project?: string };

const programSchema = listed(
  objectSchema<ProgramArg>({
    properties: {
      prgPath: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
      symbolsFile: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
      project: optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })),
    },
    additionalProperties: false,
  }),
  { type: "object", properties: { prgPath: {}, symbolsFile: {} } },
);

type FrameClockArg = { label?: string; rasterLine?: number };

const frameClockSchema = listed(
  objectSchema<FrameClockArg>({
    properties: {
      label: optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })),
      rasterLine: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 311 })),
    },
    additionalProperties: false,
  }),
  { type: "object" },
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
  description: "Frame test",
  properties: {
    op: literalSchema("run_scenario"),
    program: programSchema,
    frameClock: frameClockSchema,
    snapshot: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    maxFrames: listed(numberSchema({ integer: true, minimum: 1, maximum: MAX_FRAMES_LIMIT }), { type: "integer" }),
    timeline: listed(optionalSchema(arraySchema(objectSchema({ properties: {}, additionalProperties: true }), { maxItems: 10_000 })), {}),
    timelinePath: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), {}),
    mode: listed(optionalSchema(stringSchema({ enum: ["auto", "exact", "tolerance"] })), { enum: ["auto", "exact", "tolerance"] }),
    server: serverSchema,
    verbose: listed(optionalSchema(booleanSchema()), {}),
  },
  required: ["op", "program", "frameClock", "maxFrames"],
  additionalProperties: false,
});

interface TestOperationMap extends OperationMap {
  readonly run_scenario: Record<string, unknown>;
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

const handlers: OperationHandlerMap<TestOperationMap> = {
  run_scenario: async (args, ctx) => {
    try {
      const parsed = runScenarioArgsSchema.parse(args) as {
        program: ProgramArg; frameClock: FrameClockArg; snapshot?: string; maxFrames: number;
        timeline?: unknown[]; timelinePath?: string; mode?: ScenarioMode; verbose?: boolean; server?: ServerArg;
      };
      const { program } = parsed;
      if (program.project !== undefined) {
        validation("program.project needs c64_project, which is not available yet; pass prgPath (and symbolsFile).", "$.program.project");
      }
      if (program.prgPath === undefined) validation("program needs prgPath.", "$.program.prgPath");
      const clockKeys = [parsed.frameClock.label, parsed.frameClock.rasterLine].filter((value) => value !== undefined);
      if (clockKeys.length !== 1) validation("frameClock needs exactly one of label and rasterLine.", "$.frameClock");
      const clockSpec: FrameClockSpec = parsed.frameClock.label !== undefined
        ? { label: parsed.frameClock.label }
        : { rasterLine: parsed.frameClock.rasterLine! };

      const steps = await loadTimeline(parsed, parsed.maxFrames);
      const symbols = program.symbolsFile !== undefined
        ? parseSymbolFile((await readHostFile(program.symbolsFile, { maxBytes: MAX_SYMBOL_FILE_BYTES })).toString("utf8"))
        : new Map<string, number>();
      const clock = resolveFrameClock(clockSpec, symbols);
      const snapshotPath = parsed.snapshot === undefined ? undefined : resolveHostPath(parsed.snapshot, { purpose: "read" });
      if (snapshotPath !== undefined && !fs.existsSync(snapshotPath)) validation(`snapshot ${parsed.snapshot} does not exist.`, "$.snapshot");
      const prg = snapshotPath === undefined ? await readHostFile(program.prgPath, { maxBytes: MAX_PRG_BYTES }) : undefined;

      if (parsed.server?.bind !== undefined) {
        // Refuse a bad bind address before the machine is touched; the server itself starts inside the run.
        try {
          resolveBindAddress(parsed.server.bind);
        } catch (error) {
          if (error instanceof LeaderboardBindError) validation(error.message, "$.server.bind");
          throw error;
        }
      }
      let serverReport: Record<string, unknown> | undefined;
      let captureDirectory: Promise<string> | undefined;
      let reported = -1;
      const result = await ctx.client.viceExclusiveMonitor(async (client, tools) => {
        // The run starts a program: labels of an earlier program no longer apply.
        if (symbols.size > 0) setViceSymbols(symbols); else clearViceSymbols();
        let server: LeaderboardServer | undefined;
        if (parsed.server) {
          try {
            server = await startLeaderboardServer({ port: parsed.server.port, ...(parsed.server.bind !== undefined ? { bind: parsed.server.bind } : {}) });
          } catch (error) {
            throw new ToolExecutionError(`The test server could not listen on port ${parsed.server.port}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        try {
        const driver = new ViceScenarioDriver(client, {
          source: prg ? { kind: "prg", bytes: prg } : { kind: "snapshot", path: snapshotPath! },
          clock,
          bootToBasic: tools.bootToBasic,
          captureDirectory: () => (captureDirectory ??= createDefaultRunDirectory("scenario")),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        const outcome = await runScenario(steps, driver, {
          maxFrames: parsed.maxFrames,
          symbols,
          ...(parsed.mode ? { mode: parsed.mode } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          onFrame: (frame, lastFrame) => {
            if (!ctx.reportProgress || (frame - reported < 500 && frame !== lastFrame)) return;
            reported = frame;
            ctx.reportProgress(frame + 1, lastFrame + 1, `frame ${frame}`);
          },
        });
        if (server) serverReport = { kind: "leaderboard", host: server.host, port: server.port, ...server.log() };
        return outcome;
        } finally {
          await server?.close();
        }
      });
      return jsonResult(
        {
          passed: result.passed,
          mode: result.mode,
          framesRun: result.framesRun,
          failed: result.failed,
          captures: result.captures,
          ...(serverReport ? { server: serverReport } : {}),
          ...(parsed.verbose ? { steps: result.steps } : {}),
        },
        { success: true, passed: result.passed },
      );
    } catch (error) {
      if (error instanceof ScenarioValidationError) return toolErrorResult(new ToolValidationError(error.message, { path: error.path }));
      if (error instanceof ToolError) return toolErrorResult(error);
      if (error instanceof Error && error.name === "AbortError") return toolErrorResult(new ToolExecutionError("run_scenario was cancelled."));
      return unknownErrorResult(error);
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
  supportedPlatforms: ["vice"],
  tools: [
    {
      name: "c64_test",
      description: "Grouped entry point for test scenarios.",
      summary: "Run frame-synced test scenarios on VICE.",
      inputSchema: discriminatedUnionSchema({
        description: "Scenario format: skill game-development.",
        variants: [runScenarioArgsSchema.jsonSchema],
      }),
      operationEffects: { run_scenario: "write" },
      unsupportedPlatformMessage: (_op, platform) => `run_scenario runs on the vice backend only; the ${platform} path is not implemented yet.`,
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
