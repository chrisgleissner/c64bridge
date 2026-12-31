import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  type OperationHandlerMap,
  type OperationMap,
} from "./types.js";
import {
  addressSchema,
  arraySchema,
  booleanSchema,
  literalSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
  listed,
} from "./schema.js";
import { jsonResult, textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";
import { linkResult, streamLinkProperties, streamOptionsOf } from "./streamArgs.js";
import { clearViceSymbols, getProgramImage, getProgramSegments, getSymbolAddress, getViceSymbolNames, getViceSymbols } from "./translation/symbolRegistry.js";
import { acquireOwnedPause, resumeWarning } from "./pauseGuard.js";
import { CRASH_RECORD_SIZE, decodeCrashRecord, diagnoseCrash, diagnoseRecordedCrash, formatWord, nearestSymbol, type CpuSample } from "../testing/crashDiagnosis.js";
import { disassemble } from "./translation/disassembler.js";
import type { ViceClient, ViceCpuHistoryEntry } from "../vice/viceClient.js";
import { missingFrameNumbers, profileBorder, standardFromHeight, type BorderColumn, type VideoStandard } from "../testing/borderProfile.js";
import { FrameProfileError, resolveRoutines } from "../testing/frameProfile.js";
import { profileFrames } from "../testing/frameProfileVice.js";
import { resolveFrameClock } from "../testing/frameClock.js";
import { ScenarioValidationError, type FrameClockSpec } from "../testing/scenario.js";
import { frameClockSchema, type FrameClockArg } from "./registry/test.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChipState, type ChipState } from "../debugger/chips.js";
import { Recording } from "../debugger/recording.js";
import { cyclesPerFrame, describeTimeline, videoTiming } from "../debugger/timeline.js";
import { HISTORY_RESOURCE, startFreshHistory } from "../vice/cpuHistory.js";
import { setTimeout as delay } from "node:timers/promises";
import { ADDRESS_FORMS, parseAddressArg } from "./memory.js";
import { place } from "../debugger/flow.js";
import { translateCondition } from "../debugger/condition.js";
import { analyzeFlow } from "../debugger/flow.js";
import { diagnose, type Diagnosis } from "../debugger/diagnosis.js";
import { describeCheckpointHit, foldedHistory, readMachine } from "../debugger/inspect.js";
import { cachedRegisterMetadata } from "../device.js";
import { type CpuState, cpuStateOf, labelsOf, registerMetadata, registerMetadataCache, reportCpu } from "./debugStop.js";
import { conditionSchema, executeTrace, executeTryRun, sharedAddressSchema, traceArgsSchema, tryRunArgsSchema } from "./debugTrace.js";
import { resolveAddressSymbol } from "../knowledge.js";

interface DebugOperationMap extends OperationMap {
  readonly list_checkpoints: Record<string, never>;
  readonly get_checkpoint: { readonly id: number };
  readonly create_checkpoint: {
    readonly address: string;
    readonly endAddress?: string;
    readonly stopOnHit?: boolean;
    readonly enabled?: boolean;
    readonly temporary?: boolean;
    readonly label?: string;
    readonly operations?: {
      readonly execute?: boolean;
      readonly load?: boolean;
      readonly store?: boolean;
    };
    readonly memspace?: number;
    readonly condition?: string;
    readonly waitMs?: number;
  };
  readonly delete_checkpoint: { readonly id: number };
  readonly toggle_checkpoint: { readonly id: number; readonly enabled: boolean };
  readonly set_condition: { readonly id: number; readonly expression: string };
  readonly list_registers: { readonly memspace?: number };
  readonly get_registers: {
    readonly memspace?: number;
    readonly registers?: readonly RegisterSelector[];
  };
  readonly set_registers: {
    readonly memspace?: number;
    readonly writes: readonly RegisterWriteSpec[];
  };
  readonly step: { readonly count?: number; readonly mode?: "into" | "over" };
  readonly step_return: Record<string, never>;
  readonly get_monitor_state: { readonly memspace?: number };
  readonly wait_for_state: { readonly expectedPC?: string; readonly timeoutMs?: number; readonly pollMs?: number };
  readonly nuclear_reset: Record<string, never>;
  readonly continue_execution: Record<string, never>;
  readonly profile_border: Record<string, unknown>;
  readonly profile_frame: Record<string, unknown>;
  readonly diagnose: Record<string, unknown>;
  readonly trace: Record<string, unknown>;
  readonly try_run: Record<string, unknown>;
}

interface RegisterSelector {
  readonly name?: string;
  readonly id?: number;
}

interface RegisterWriteSpec extends RegisterSelector {
  readonly value: number;
}

interface RegisterSelectorRecord extends Record<string, unknown> {
  readonly name?: string;
  readonly id?: number;
}

interface RegisterWriteRecord extends RegisterSelectorRecord {
  readonly value: number;
}

interface CheckpointOperationsRecord extends Record<string, unknown> {
  readonly execute?: boolean;
  readonly load?: boolean;
  readonly store?: boolean;
}

/** Most instructions that a step lists; longer runs show the last ones. */
const STEP_LINES = 40;

const checkpointIdSchema = listed(numberSchema({ integer: true, minimum: 1 }), { type: "integer", description: "Checkpoint id." });

const memspaceSchema = listed(optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 4 })), {
  type: "integer", description: "0 = C64 (default), 1-4 = drive 8-11.",
});

const registerSelectorSchema = objectSchema<RegisterSelectorRecord>({
  description: "Selects a register by id or name.",
  properties: {
    name: optionalSchema(stringSchema({ description: "Register name (case-insensitive)." })),
    id: optionalSchema(numberSchema({ description: "Register id.", integer: true, minimum: 0 })),
  },
  additionalProperties: false,
});

// A number, or a string in the address syntax ($C000, 0xC000, 49152, a label, label+n), so the PC
// can be set to a label. The range is checked against the register's width before the write.
const registerValueSchema: Schema<number> = {
  jsonSchema: {
    type: ["integer", "string"],
    description: "Value: integer, or string such as \"$C000\" or a label[+n].",
  },
  parse(value: unknown, path?: string): number {
    const at = path ?? "$.value";
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
    if (typeof value === "string") return parseAddressArg(value, at);
    throw new ToolValidationError("Register value must be a non-negative integer or an address string such as \"$C000\"", { path: at });
  },
};

const registerWriteSchema = objectSchema<RegisterWriteRecord>({
  description: "Register write descriptor.",
  properties: {
    name: optionalSchema(stringSchema({ description: "Register name (case-insensitive)." })),
    id: optionalSchema(numberSchema({ description: "Register id.", integer: true, minimum: 0 })),
    value: registerValueSchema,
  },
  required: ["value"],
  additionalProperties: false,
});

const listCheckpointsArgsSchema = objectSchema({
  description: "List all active VICE checkpoints (breakpoints).",
  properties: {
    op: literalSchema("list_checkpoints"),
  },
  required: ["op"],
  additionalProperties: false,
});

const getCheckpointArgsSchema = objectSchema({
  description: "Fetch a single checkpoint by id.",
  properties: {
    op: literalSchema("get_checkpoint"),
    id: checkpointIdSchema,
  },
  required: ["op", "id"],
  additionalProperties: false,
});

const createCheckpointArgsSchema = objectSchema({
  description: "Create a new checkpoint (breakpoint) in VICE.",
  properties: {
    op: literalSchema("create_checkpoint"),
    address: sharedAddressSchema,
    endAddress: optionalSchema(addressSchema({ description: "Inclusive end, in the same forms as address." })),
    stopOnHit: optionalSchema(booleanSchema({ description: "Pause when hit.", default: true })),
    enabled: listed(optionalSchema(booleanSchema()), { type: "boolean" }),
    temporary: optionalSchema(booleanSchema({ description: "One-shot. Requires a running CPU.", default: false })),
    label: optionalSchema(stringSchema({ description: "Name shown at a hit.", maxLength: 64 })),
    condition: conditionSchema,
    waitMs: optionalSchema(numberSchema({ description: "Run on to the hit, up to this long, and report it.", integer: true, minimum: 1, maximum: 60000 })),
    operations: optionalSchema(objectSchema<CheckpointOperationsRecord>({
      description: "Checkpoint operation filters.",
      properties: {
        execute: optionalSchema(booleanSchema({ description: "Default true, or false when load or store is set." })),
        load: optionalSchema(booleanSchema({ default: false })),
        store: optionalSchema(booleanSchema({ default: false })),
      },
      additionalProperties: false,
    })),
    memspace: memspaceSchema,
  },
  required: ["op", "address"],
  additionalProperties: false,
});

const deleteCheckpointArgsSchema = objectSchema({
  description: "Remove by id; id 0: all.",
  properties: {
    op: literalSchema("delete_checkpoint"),
    id: listed(numberSchema({ integer: true, minimum: 0 }), checkpointIdSchema.jsonSchema),
  },
  required: ["op", "id"],
  additionalProperties: false,
});

const toggleCheckpointArgsSchema = objectSchema({
  description: "Enable or disable a checkpoint by id.",
  properties: {
    op: literalSchema("toggle_checkpoint"),
    id: checkpointIdSchema,
    enabled: listed(booleanSchema(), { type: "boolean" }),
  },
  required: ["op", "id", "enabled"],
  additionalProperties: false,
});

const setConditionArgsSchema = objectSchema({
  description: "Attach a conditional expression to a checkpoint.",
  properties: {
    op: literalSchema("set_condition"),
    id: checkpointIdSchema,
    expression: stringSchema({ description: "As condition of create_checkpoint.", minLength: 1 }),
  },
  required: ["op", "id", "expression"],
  additionalProperties: false,
});

const listRegistersArgsSchema = objectSchema({
  description: "List available registers (metadata).",
  properties: {
    op: literalSchema("list_registers"),
    memspace: memspaceSchema,
  },
  required: ["op"],
  additionalProperties: false,
});

const getRegistersArgsSchema = objectSchema({
  description: "Read register values, optionally filtered by name or id.",
  properties: {
    op: literalSchema("get_registers"),
    memspace: memspaceSchema,
    registers: optionalSchema(arraySchema(registerSelectorSchema, { description: "Registers to include." })),
  },
  required: ["op"],
  additionalProperties: false,
});

const setRegistersArgsSchema = objectSchema({
  description: "Write register values.",
  properties: {
    op: literalSchema("set_registers"),
    memspace: memspaceSchema,
    writes: arraySchema(registerWriteSchema, { description: "Register writes to apply.", minItems: 1 }),
  },
  required: ["op", "writes"],
  additionalProperties: false,
});

const stepArgsSchema = objectSchema({
  description: "Single-step CPU execution.",
  properties: {
    op: literalSchema("step"),
    count: optionalSchema(numberSchema({ description: "Instructions.", integer: true, minimum: 1, maximum: 0xffff, default: 1 })),
    mode: optionalSchema(stringSchema({ description: "Step mode (into or over).", enum: ["into", "over"] })),
  },
  required: ["op"],
  additionalProperties: false,
});

const stepReturnArgsSchema = objectSchema({
  description: "Continue execution until the current routine returns.",
  properties: {
    op: literalSchema("step_return"),
  },
  required: ["op"],
  additionalProperties: false,
});

const getMonitorStateArgsSchema = objectSchema({
  description: "Read CPU registers and return the current monitor state.",
  properties: {
    op: literalSchema("get_monitor_state"),
    memspace: memspaceSchema,
  },
  required: ["op"],
  additionalProperties: false,
});

const waitForStateArgsSchema = objectSchema({
  description: "Wait until the CPU is stopped (checkpoint or step), at expectedPC if given, or time out. A running CPU never matches; set a checkpoint at expectedPC first.",
  properties: {
    op: literalSchema("wait_for_state"),
    expectedPC: optionalSchema(addressSchema({ description: "PC address to wait for, in the same forms as address." })),
    timeoutMs: optionalSchema(numberSchema({ description: "Maximum wait time in milliseconds.", integer: true, minimum: 1, maximum: 60000, default: 5000 })),
    pollMs: optionalSchema(numberSchema({ description: "Poll interval in milliseconds.", integer: true, minimum: 10, maximum: 1000, default: 100 })),
  },
  required: ["op"],
  additionalProperties: false,
});

const nuclearResetArgsSchema = objectSchema({
  description: "Kill and restart the VICE process (managed instances only).",
  properties: {
    op: literalSchema("nuclear_reset"),
  },
  required: ["op"],
  additionalProperties: false,
});

const continueExecutionArgsSchema = objectSchema({
  description: "Exit the Binary Monitor and resume CPU execution (BM 0xAA Exit).",
  properties: {
    op: literalSchema("continue_execution"),
  },
  required: ["op"],
  additionalProperties: false,
});

/** The report without its stop reason, when the wait itself explains the outcome. */
function withoutReason<T extends { reason?: string }>(report: T, drop: boolean): Omit<T, "reason"> {
  if (!drop) return report;
  const { reason: _reason, ...rest } = report;
  return rest;
}

const INTEGER = { type: "integer" } as const;

const borderColorSchema = listed(numberSchema({ integer: true, minimum: 0, maximum: 15 }), INTEGER);

function optionalInteger(minimum: number, maximum: number, fallback: number) {
  return listed(optionalSchema(numberSchema({ integer: true, minimum, maximum }), fallback), INTEGER);
}

const profileBorderArgsSchema = objectSchema({
  description: "Raster lines per $D020 marker colour; cycles approximate.",
  properties: {
    op: literalSchema("profile_border"),
    markers: listed(arraySchema(objectSchema<{ name: string; color: number }>({
      properties: { name: stringSchema({ minLength: 1 }), color: borderColorSchema },
      required: ["name", "color"],
      additionalProperties: false,
    }), { minItems: 1, maxItems: 8 }), { type: "array", items: { properties: { name: {}, color: {} } } }),
    idleColor: borderColorSchema,
    frames: optionalInteger(1, 32, 8),
    column: listed(optionalSchema(stringSchema({ enum: ["left", "right"] }), "left"), { enum: ["left", "right"] }),
    standard: listed(optionalSchema(stringSchema({ enum: ["pal", "ntsc"] })), { enum: ["pal", "ntsc"] }),
    ...streamLinkProperties,
  },
  required: ["op", "markers", "idleColor"],
  additionalProperties: false,
});

const profileFrameArgsSchema = objectSchema({
  description: "Raster timeline and cycles per routine; frameClock: statistics.",
  properties: {
    op: literalSchema("profile_frame"),
    frameClock: listed(optionalSchema(frameClockSchema), frameClockSchema.jsonSchema),
    frames: optionalInteger(1, 600, 60),
    routines: listed(optionalSchema(arraySchema(objectSchema<{ entry: string; exit?: string }>({
      properties: { entry: addressSchema({ maxLength: 64 }), exit: optionalSchema(addressSchema({ maxLength: 64 })) },
      required: ["entry"],
      additionalProperties: false,
    }), { maxItems: 16 })), { type: "array", items: { properties: { entry: {}, exit: {} } } }),
    mainLoop: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 64 })), { type: "string" }),
  },
  required: ["op"],
  additionalProperties: false,
});

const diagnoseArgsSchema = objectSchema({
  description: "Name the fault of a failing program; on hardware from crash_record.",
  properties: {
    op: literalSchema("diagnose"),
    samples: listed(optionalSchema(numberSchema({ integer: true, minimum: 2, maximum: 10 })), INTEGER),
    sampleIntervalMs: optionalInteger(10, 1000, 50),
    codeRange: listed(optionalSchema(objectSchema<{ start: string; end: string }>({
      properties: { start: addressSchema(), end: addressSchema() },
      required: ["start", "end"],
      additionalProperties: false,
    })), { type: "object", properties: { start: {}, end: {} } }),
    stackDepth: optionalInteger(2, 64, 16),
    frameCounter: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string" }),
    history: optionalInteger(0, 64, 8),
    crashRecord: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string" }),
  },
  required: ["op"],
  additionalProperties: false,
});

const debugOperationSchemas = [
  listCheckpointsArgsSchema,
  getCheckpointArgsSchema,
  createCheckpointArgsSchema,
  deleteCheckpointArgsSchema,
  toggleCheckpointArgsSchema,
  setConditionArgsSchema,
  listRegistersArgsSchema,
  getRegistersArgsSchema,
  setRegistersArgsSchema,
  stepArgsSchema,
  stepReturnArgsSchema,
  getMonitorStateArgsSchema,
  waitForStateArgsSchema,
  nuclearResetArgsSchema,
  continueExecutionArgsSchema,
  profileBorderArgsSchema,
  profileFrameArgsSchema,
  diagnoseArgsSchema,
  traceArgsSchema,
  tryRunArgsSchema,
] as const;

/**
 * Result of step and step_return. A step that did not finish within the wait (the tool then stopped the CPU itself) or
 * that a checkpoint or JAM cut short is not a success.
 */
async function stepResult(
  ctx: DebugCtx,
  outcome: Awaited<ReturnType<DebugCtx["client"]["viceStepReturn"]>> | undefined,
  what: string,
  done: string,
  options: { readonly extra: Record<string, unknown>; readonly requested?: Record<string, unknown>; readonly last?: number },
) {
  const unfinished = outcome !== undefined && outcome.stopped === false;
  const early = !unfinished && outcome !== undefined && (outcome.jammed || (outcome.checkpointIds?.length ?? 0) > 0);
  const { cpu: _cpu, ...report } = await reportCpu(ctx, {
    state: { cpu: "stopped", ...(outcome?.checkpointIds?.length ? { checkpointIds: outcome.checkpointIds } : {}), ...(outcome?.jammed ? { jammed: true } : {}), ...(outcome?.memspace ? { memspace: outcome.memspace } : {}) },
    ...(options.last !== undefined ? { last: options.last } : {}),
  });
  const pc = report.pc ?? (outcome?.pc === undefined ? undefined : formatAddress(outcome.pc));
  const drive = report.steppedDrive;
  const where = drive ? ` with the CPU of drive ${drive.drive} at PC=${drive.pc}, which is the one that steps now; the C64 is at PC=${pc}` : pc === undefined ? " at an unknown PC" : ` at PC=${pc}`;
  if (unfinished) {
    return textResult(`${what} did not finish within the wait; the tool stopped the CPU${where}.`, { success: false, stopped: false, ...options.extra, ...report, ...(pc ? { pc } : {}) });
  }
  if (early) {
    const cause = outcome.jammed ? "a CPU JAM" : `checkpoint ${outcome.checkpointIds!.join(", ")}`;
    return textResult(`${what} was interrupted by ${cause}; CPU stopped${where}.`, { success: false, cpu: "stopped", stoppedEarly: true, ...(options.requested ?? options.extra), ...report });
  }
  if (report.atJam) {
    return textResult(`${what} ended at a JAM instruction${where}: it halts the CPU until a reset, so no step or continue_execution goes further.`, { success: false, cpu: "stopped", ...(options.requested ?? options.extra), ...report });
  }
  return textResult(`${done}; CPU stopped${where}.`, { success: true, ...options.extra, cpu: "stopped", ...report });
}

/** Runs a command on one checkpoint; a missing id is answered with the ids that exist. */
async function onCheckpoint<T>(ctx: DebugCtx, id: number, command: () => Promise<T>): Promise<T> {
  try {
    return await command();
  } catch (error) {
    if (!(error instanceof Error) || !/object does not exist/.test(error.message)) throw error;
    const existing = await ctx.client.viceCheckpointList();
    const list = existing.map((cp) => `${cp.id} (${labelsOf(ctx.client).get(cp.id) ?? place(cp.start, getViceSymbols())})`).join(", ");
    throw new ToolValidationError(`There is no checkpoint ${id}. ${list ? `Existing: ${list}.` : "No checkpoint is set."}`, { path: "$.id" });
  }
}

const conditionFor = (expression: string, path: string) => translateCondition(expression, (name) => getSymbolAddress(name) ?? resolveAddressSymbol(name), path);

const debugOperationHandlers: OperationHandlerMap<DebugOperationMap> = {
  list_checkpoints: async (_args, ctx) => {
    try {
      listCheckpointsArgsSchema.parse(_args);
      ctx.logger.info("Listing VICE checkpoints");
      const checkpoints = await ctx.client.viceCheckpointList();
      return jsonResult(
        { checkpoints: checkpoints.map((cp) => formatCheckpoint(cp, labelsOf(ctx.client).get(cp.id))) },
        { success: true, count: checkpoints.length },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  get_checkpoint: async (args, ctx) => {
    try {
      const parsed = getCheckpointArgsSchema.parse(args);
      const checkpoint = await onCheckpoint(ctx, parsed.id, () => ctx.client.viceCheckpointGet(parsed.id));
      return jsonResult(
        { checkpoint: formatCheckpoint(checkpoint, labelsOf(ctx.client).get(checkpoint.id)) },
        { success: true },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  create_checkpoint: async (args, ctx) => {
    try {
      const parsed = createCheckpointArgsSchema.parse(args);
      const start = parseAddress(parsed.address, "address");
      const end = parsed.endAddress ? parseAddress(parsed.endAddress, "endAddress") : start;
      if (end < start) throw new ToolValidationError(`endAddress ${formatAddress(end)} is below address ${formatAddress(start)}.`, { path: "$.endAddress" });
      const operations = parsed.operations ?? ({} as CheckpointOperationsRecord);
      const condition = parsed.condition === undefined ? undefined : conditionFor(parsed.condition, "$.condition");
      // Read before the checkpoint exists: a running CPU may hit it at once, and that stop is the one to report.
      const wasStopped = parsed.waitMs !== undefined && await cpuState(ctx) === "stopped";
      const created = await ctx.client.viceCheckpointCreate({
        start,
        end,
        stopOnHit: parsed.stopOnHit ?? true,
        enabled: parsed.enabled ?? true,
        temporary: parsed.temporary ?? false,
        operations: {
          execute: operations.execute ?? !(operations.load === true || operations.store === true),
          load: operations.load === true,
          store: operations.store === true,
        },
        memspace: normaliseMemspace(parsed.memspace),
      }, condition);
      if (parsed.label) labelsOf(ctx.client).set(created.id, parsed.label);
      else labelsOf(ctx.client).delete(created.id);
      ctx.logger.info("Created VICE checkpoint", { id: created.id, start: formatAddress(created.start), label: parsed.label });
      // VICE has no silent count: the monitor sends a message for each hit, and every answer waits behind them.
      const slow = created.stopOnHit || !created.enabled ? {}
        : { warning: "VICE reports each hit, so in code that runs often this checkpoint slows every later call. Delete it soon, or count with trace." };
      if (parsed.waitMs !== undefined) {
        // Waiting for the hit means running to it, also from a stop.
        let report: Awaited<ReturnType<typeof reportCpu>>;
        try {
          if (wasStopped) await ctx.client.viceExitMonitor();
          await ctx.client.viceWaitForStop(parsed.waitMs, ctx.signal);
          report = await reportCpu(ctx);
        } catch (error) {
          // A cancelled call gets no answer, so nobody knows the id of the checkpoint it set.
          if (ctx.signal?.aborted) await ctx.client.viceCheckpointDelete(created.id).catch(() => {});
          throw error;
        }
        const hit = report.checkpointIds?.includes(created.id) ?? false;
        return jsonResult(
          {
            checkpoint: { id: created.id, ...(condition ? { condition } : {}) }, hit,
            ...(hit ? {} : { note: `Checkpoint ${created.id} was not hit ${report.cpu === "stopped" ? "before the CPU stopped for another reason" : `within ${parsed.waitMs} ms`} and stays set.` }),
            ...slow,
            ...report,
          },
          { success: true, id: created.id, hit },
        );
      }
      return jsonResult(
        { checkpoint: { ...formatCheckpoint(created, parsed.label), ...(condition ? { condition } : {}) }, ...slow },
        { success: true, id: created.id },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  delete_checkpoint: async (args, ctx) => {
    try {
      const parsed = deleteCheckpointArgsSchema.parse(args);
      if (parsed.id === 0) {
        const ids = (await ctx.client.viceCheckpointList()).map((checkpoint) => checkpoint.id);
        for (const id of ids) {
          await ctx.client.viceCheckpointDelete(id);
          labelsOf(ctx.client).delete(id);
        }
        return textResult(ids.length ? `Deleted checkpoints ${ids.join(", ")}.` : "No checkpoint was set.", { success: true, deleted: ids });
      }
      await onCheckpoint(ctx, parsed.id, () => ctx.client.viceCheckpointDelete(parsed.id));
      labelsOf(ctx.client).delete(parsed.id);
      ctx.logger.info("Deleted VICE checkpoint", { id: parsed.id });
      return textResult(`Deleted checkpoint ${parsed.id}.`, { success: true, id: parsed.id });
    } catch (error) {
      return handleToolError(error);
    }
  },
  toggle_checkpoint: async (args, ctx) => {
    try {
      const parsed = toggleCheckpointArgsSchema.parse(args);
      await onCheckpoint(ctx, parsed.id, () => ctx.client.viceCheckpointToggle(parsed.id, parsed.enabled));
      ctx.logger.info(parsed.enabled ? "Enabled VICE checkpoint" : "Disabled VICE checkpoint", { id: parsed.id });
      return textResult(
        `Checkpoint ${parsed.id} ${parsed.enabled ? "enabled" : "disabled"}.`,
        { success: true, id: parsed.id, enabled: parsed.enabled },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  set_condition: async (args, ctx) => {
    try {
      const parsed = setConditionArgsSchema.parse(args);
      const condition = conditionFor(parsed.expression, "$.expression");
      await onCheckpoint(ctx, parsed.id, () => ctx.client.viceCheckpointSetCondition(parsed.id, condition));
      ctx.logger.info("Updated checkpoint condition", { id: parsed.id });
      return textResult(
        `Updated condition for checkpoint ${parsed.id}: ${condition}.`,
        { success: true, id: parsed.id, condition },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  list_registers: async (args, ctx) => {
    try {
      const parsed = listRegistersArgsSchema.parse(args);
      const memspace = normaliseMemspace(parsed.memspace);
      const metadata = await registerMetadata(ctx, memspace);
      return jsonResult(
        {
          memspace,
          registers: metadata.map((entry) => ({
            id: entry.id,
            name: entry.name,
            bits: entry.bits,
            size: entry.size,
          })),
        },
        { success: true, count: metadata.length, memspace },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  get_registers: async (args, ctx) => {
    try {
      const parsed = getRegistersArgsSchema.parse(args);
      const memspace = normaliseMemspace(parsed.memspace);
      const [metadata, values, cpu] = await Promise.all([registerMetadata(ctx, memspace), ctx.client.viceRegistersGet(memspace), cpuState(ctx)]);
      const metadataById = new Map(metadata.map((entry) => [entry.id, entry]));
      let filtered = values;
      if (parsed.registers && parsed.registers.length > 0) {
        const requested = buildRegisterPredicate(parsed.registers, metadataById);
        filtered = values.filter((value) => requested(value.id));
      }
      const pc = pcOf(formatRegisters(values, metadata));
      return jsonResult(
        {
          memspace,
          cpu,
          ...(pc !== undefined ? { pc: formatAddress(pc) } : {}),
          registers: formatRegisters(filtered, metadata),
        },
        { success: true, count: filtered.length, memspace },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  set_registers: async (args, ctx) => {
    try {
      const parsed = setRegistersArgsSchema.parse(args);
      const memspace = normaliseMemspace(parsed.memspace);
      const metadata = await registerMetadata(ctx, memspace);
      const writes = parsed.writes.map((entry, index) => {
        if (!entry.name && entry.id === undefined) {
          throw new ToolValidationError("Each write must specify a name or id.", { path: "$.writes" });
        }
        const meta = entry.id !== undefined
          ? metadata.find((m) => m.id === entry.id)
          : metadata.find((m) => m.name.toLowerCase() === entry.name!.toLowerCase());
        if (meta && meta.bits > 0 && meta.bits < 32 && entry.value >= 2 ** meta.bits) {
          throw new ToolValidationError(
            `${meta.name} is a ${meta.bits}-bit register; ${entry.value} ($${entry.value.toString(16).toUpperCase()}) is outside 0-${2 ** meta.bits - 1}`,
            { path: `$.writes[${index}].value` },
          );
        }
        return entry;
      });
      const updated = await ctx.client.viceRegistersSet(writes, { memspace, metadata });
      return jsonResult(
        {
          memspace,
          registers: formatRegisters(updated, metadata),
        },
        { success: true, count: updated.length, memspace },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  step: async (args, ctx) => {
    try {
      const parsed = stepArgsSchema.parse(args);
      const count = parsed.count ?? 1;
      const stepOver = parsed.mode === "over";
      const outcome = await ctx.client.viceStepInstructions(count, { stepOver });
      ctx.logger.info("Stepped instructions", { count, stepOver });
      const mode = stepOver ? "over" : "into";
      return await stepResult(ctx, outcome, "Step", `Stepped ${count} instruction${count === 1 ? "" : "s"}${stepOver ? " (over)" : ""}`, {
        extra: { count, mode }, requested: { requestedCount: count, mode }, ...(stepOver ? {} : { last: Math.max(5, Math.min(count, STEP_LINES)) }),
      });
    } catch (error) {
      return handleToolError(error);
    }
  },
  step_return: async (args, ctx) => {
    try {
      stepReturnArgsSchema.parse(args);
      const outcome = await ctx.client.viceStepReturn();
      ctx.logger.info("Stepped until return");
      return await stepResult(ctx, outcome, "Step until return", "Continued execution until the current routine returned", { extra: {} });
    } catch (error) {
      return handleToolError(error);
    }
  },
  get_monitor_state: async (args, ctx) => {
    try {
      const parsed = getMonitorStateArgsSchema.parse(args);
      const memspace = normaliseMemspace(parsed.memspace);
      if (memspace === 0) {
        const report = await reportCpu(ctx);
        if (report.pc !== undefined) return jsonResult({ memspace, ...report }, { success: true, memspace });
      }
      const [{ registers, pc }, { cpu, checkpointIds }] = await Promise.all([registerSnapshot(ctx, memspace), cpuStateOf(ctx)]);
      ctx.logger.info("Read monitor state", { memspace, pc: pc !== undefined ? formatAddress(pc) : "unknown" });
      return jsonResult(
        { memspace, cpu, pc: pc !== undefined ? formatAddress(pc) : undefined, ...(checkpointIds?.length ? { checkpointIds } : {}), registers },
        { success: true, memspace, count: registers.length },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  wait_for_state: async (args, ctx) => {
    try {
      const parsed = waitForStateArgsSchema.parse(args);
      const timeoutMs = parsed.timeoutMs ?? 5000;
      const pollMs = parsed.pollMs ?? 100;
      const targetPC = parsed.expectedPC ? parseAddress(parsed.expectedPC, "expectedPC") : undefined;
      const metadata = await registerMetadata(ctx, 0);
      const pcId = metadata.find((m) => m.name.toUpperCase() === "PC")?.id;
      const signal = (ctx as { signal?: AbortSignal }).signal;
      const cancelled = () => {
        const message = "wait_for_state was cancelled by the client before the wait finished.";
        return {
          content: [{ type: "text" as const, text: message }],
          structuredContent: { type: "json" as const, data: { cancelled: true, message } },
          metadata: { success: false, cancelled: true },
          isError: true as const,
        };
      };
      if (signal?.aborted) return cancelled();
      const deadline = Date.now() + timeoutMs;
      let values: import("../vice/viceClient.js").ViceRegisterValue[] = [];
      let currentPC: number | undefined;
      let settled = false;
      let noSession = false;
      let stoppedElsewhere = false;
      while (!settled) {
        // Without an expected PC and with a debug session, the tracked CPU state decides: wait for
        // the stop event (a checkpoint hit or a step) instead of polling. With an expected PC the PC
        // is read every pollMs whatever the session says, because a session that exists only to hold
        // a disabled stopping checkpoint says nothing about where the PC is. The wait is cut short by
        // a stop event, so a hit is still seen at once. Without a session nothing can stop the CPU,
        // so the PC is polled.
        if (signal?.aborted) return cancelled();
        const remaining = Math.max(0, deadline - Date.now());
        const waiting = ctx.client.viceWaitForStop(targetPC === undefined ? remaining : Math.min(pollMs, remaining), signal);
        let onAbort: (() => void) | undefined;
        const aborted = signal
          ? new Promise<"aborted">((resolve) => { onAbort = () => resolve("aborted"); signal.addEventListener("abort", onAbort, { once: true }); })
          : undefined;
        let wait: Awaited<typeof waiting>;
        try {
          const raced = aborted ? await Promise.race([waiting, aborted]) : await waiting;
          if (raced === "aborted") { waiting.catch(() => {}); return cancelled(); }
          wait = raced;
        } catch (error) {
          if (signal?.aborted) return cancelled();
          throw error;
        } finally {
          if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        }
        if (signal?.aborted) return cancelled();
        values = await ctx.client.viceRegistersGet(0);
        currentPC = pcId !== undefined ? values.find((v) => v.id === pcId)?.value : undefined;
        // Without a session and without an expected PC nothing can stop the CPU: that is not a match.
        noSession = targetPC === undefined && !wait.session;
        // A match needs a stopped CPU. A PC sampled from a running CPU is already stale when it is
        // read, so it says nothing about where the CPU is now.
        settled = (wait.session && wait.stopped) && (targetPC === undefined || currentPC === targetPC);
        if (noSession) break;
        // A CPU held somewhere else (another checkpoint, a step or a pause) cannot reach the expected PC.
        if (!settled && targetPC !== undefined && wait.session && wait.stopped) { stoppedElsewhere = true; break; }
        if (!settled) {
          if (Date.now() >= deadline) {
            // One last look after the deadline: a stop that arrived just before it is a match.
            const last = await ctx.client.viceWaitForStop(0);
            values = await ctx.client.viceRegistersGet(0);
            currentPC = pcId !== undefined ? values.find((v) => v.id === pcId)?.value : undefined;
            settled = (last.session && last.stopped) && (targetPC === undefined || currentPC === targetPC);
            if (!settled && targetPC !== undefined && last.session && last.stopped) stoppedElsewhere = true;
            break;
          }
          // The wait above already took up to pollMs when a session was running the CPU.
          if (targetPC === undefined || !wait.session || wait.stopped) await new Promise<void>((res) => setTimeout(res, pollMs));
        }
      }
      const matched = settled;
      const report = await reportCpu(ctx);
      const { cpu } = report;
      ctx.logger.info("wait_for_state settled", { matched, pc: currentPC !== undefined ? formatAddress(currentPC) : "unknown" });
      return jsonResult(
        {
          matched,
          timedOut: !matched && !noSession && !stoppedElsewhere,
          ...(noSession ? { reason: "no debug session; nothing can stop the CPU" } : {}),
          ...(!matched && targetPC !== undefined && !stoppedElsewhere && cpu === "running" ? { reason: "the CPU is running; a match needs the CPU stopped at expectedPC, for example at a stopping checkpoint set there" } : {}),
          ...(stoppedElsewhere ? { stoppedElsewhere: true, reason: "the CPU is stopped at another address and cannot reach expectedPC until it is resumed (continue_execution or step)" } : {}),
          ...(currentPC !== undefined ? { pc: formatAddress(currentPC) } : {}),
          ...withoutReason(report, noSession || stoppedElsewhere),
        },
        { success: true, matched },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  nuclear_reset: async (args, ctx) => {
    try {
      nuclearResetArgsSchema.parse(args);
      ctx.logger.info("Performing nuclear reset of VICE process");
      const result = await ctx.client.viceNuclearReset();
      if (result && result.success === false) {
        const details = result.details as { code?: unknown; message?: unknown } | undefined;
        const message = typeof details?.message === "string" ? details.message : "VICE did not restart.";
        throw new ToolExecutionError(`VICE nuclear reset failed: ${message}`, {
          ...(typeof details?.code === "string" ? { code: details.code } : {}),
          details: { result },
        });
      }
      labelsOf(ctx.client).clear();
      registerMetadataCache.delete(ctx.client); // a new emulator process may describe its registers differently
      clearViceSymbols(); // a restarted emulator runs no program
      return textResult("VICE process stopped and restarted.", { success: true });
    } catch (error) {
      return handleToolError(error);
    }
  },
  continue_execution: async (args, ctx) => {
    try {
      continueExecutionArgsSchema.parse(args);
      const { atJam, pc } = await cpuState(ctx) === "stopped" ? await reportCpu(ctx, { last: 0 }) : {};
      const result = await ctx.client.viceExitMonitor();
      if (atJam && !result?.stopped) return textResult(`Resumed, but the CPU is at a JAM instruction at PC=${pc}: it halts there until a reset (c64_system op reset).`, { success: false, atJam, pc });
      if (result?.stopped) return textResult("Execution resumed and the CPU stopped again.", { success: true, ...await reportCpu(ctx) });
      if (result?.resumed === false) return textResult("No paused VICE session to resume.", { success: true, resumed: false });
      ctx.logger.info("Continued execution — CPU resumed");
      return textResult("Execution resumed.", { success: true });
    } catch (error) {
      return handleToolError(error);
    }
  },
  profile_border: async (args, ctx) => {
    try {
      const parsed = profileBorderArgsSchema.parse(args);
      const markers = parsed.markers as readonly { name: string; color: number }[];
      const idleColor = parsed.idleColor as number;
      if (new Set(markers.map((marker) => marker.color)).size !== markers.length) {
        throw new ToolValidationError("Each marker needs its own colour.", { path: "$.markers" });
      }
      if (markers.some((marker) => marker.color === idleColor)) {
        throw new ToolValidationError("idleColor must differ from every marker colour.", { path: "$.idleColor" });
      }
      // A stopped emulator renders nothing, so every requested frame would be the same picture.
      if (ctx.platform.id === "vice" && (await cpuState(ctx)) === "stopped") {
        throw new ToolValidationError("profile_border needs a running CPU; resume it first (c64_debug op continue_execution).", { path: "$.op" });
      }
      const requested = (parsed.frames as number | undefined) ?? 8;
      // The same capture as c64_graphics capture_frame, on both backends.
      const capture = await ctx.client.captureFrames({ count: requested, includeBorder: true, stream: streamOptionsOf(parsed), signal: ctx.signal });
      const frames = capture.frames.filter((frame) => frame.complete && frame.pixels.length >= frame.width * frame.height);
      if (frames.length === 0) {
        throw new ToolExecutionError("No complete video frame was captured.");
      }
      const given = parsed.standard as VideoStandard | undefined;
      const standard = given ?? standardFromHeight(frames[0]!.height);
      const report = profileBorder(frames, { markers, column: (parsed.column as BorderColumn | undefined) ?? "left", standard });
      const warnings = [
        ...(capture.warnings ?? []),
        ...report.filter((marker) => marker.splitFrames > 0).map((marker) =>
          `Marker "${marker.name}" appears in separate runs of rows in ${marker.splitFrames} frame(s); lines and approxCycles cover only the longest run.`),
      ];
      return jsonResult(
        {
          source: capture.backend === "vice" ? "vice" : capture.source === "screenshot" ? "screenshot" : "video-stream",
          ...linkResult(capture),
          standard,
          standardSource: given ? "argument" : `detected from the frame height (${frames[0]!.height} rows)`,
          framesCaptured: frames.length,
          framesLost: Math.max(requested - frames.length, missingFrameNumbers(frames.map((frame) => frame.frameNumber))),
          markers: report,
          ...(warnings.length ? { warnings } : {}),
        },
        { success: true, framesCaptured: frames.length },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  profile_frame: async (args, ctx) => {
    try {
      const parsed = profileFrameArgsSchema.parse(args) as {
        frameClock?: FrameClockArg; frames?: number; routines?: { entry: string; exit?: string }[]; mainLoop?: string;
      };
      if (parsed.frameClock === undefined) {
        if (parsed.routines !== undefined || parsed.mainLoop !== undefined) throw new ToolValidationError("routines and mainLoop need a frameClock, for example {\"label\": \"irq\"}: the label that runs once per frame.", { path: "$.frameClock" });
        // The default of 60 is for the statistics; the timeline looks at a few frames.
        const frames = (args as { frames?: unknown }).frames === undefined ? 3 : Math.min(parsed.frames ?? 3, 6);
        return jsonResult(await frameTimeline(ctx, frames), { success: true });
      }
      const symbols = getViceSymbolNames();
      const given = [parsed.frameClock.label, parsed.frameClock.rasterLine].filter((value) => value !== undefined);
      if (given.length !== 1) throw new ToolValidationError("frameClock needs exactly one of label and rasterLine.", { path: "$.frameClock" });
      const spec: FrameClockSpec = parsed.frameClock.label !== undefined
        ? { label: parsed.frameClock.label }
        : { rasterLine: parsed.frameClock.rasterLine! };
      const clock = resolveFrameClock(spec, symbols);
      const routines = resolveRoutines(parsed.routines ?? [], symbols, parseAddress);
      const mainLoop = parsed.mainLoop === undefined ? undefined : parseAddress(parsed.mainLoop, "mainLoop");
      const frames = parsed.frames ?? 60;
      const report = await ctx.client.viceExclusiveMonitor((client) => profileFrames(client, {
        clock, frames, routines, ...(mainLoop !== undefined ? { mainLoop } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
      }));
      const warnings = report.truncatedFrames.length > 0
        ? [`The CPU history did not reach back to the previous stop in frame(s) ${report.truncatedFrames.slice(0, 10).join(", ")}; they are left out of the statistics.`]
        : [];
      return jsonResult(
        { source: "cpu-history", ...report, ...(warnings.length ? { warnings } : {}) },
        { success: true, frames: report.frames },
      );
    } catch (error) {
      if (error instanceof ScenarioValidationError) return handleToolError(new ToolValidationError(error.message, { path: error.path }));
      if (error instanceof FrameProfileError) return handleToolError(new ToolValidationError(error.message, { path: "$" }));
      return handleToolError(error);
    }
  },
  trace: async (args, ctx) => {
    try {
      return await executeTrace(args, ctx);
    } catch (error) {
      return handleToolError(error);
    }
  },
  try_run: async (args, ctx) => {
    try {
      return await executeTryRun(args, ctx);
    } catch (error) {
      return handleToolError(error);
    }
  },
  diagnose: async (args, ctx) => {
    try {
      const parsed = diagnoseArgsSchema.parse(args);
      const range = parsed.codeRange as { start: string; end: string } | undefined;
      const codeRange = range
        ? { start: parseAddress(range.start, "codeRange.start"), end: parseAddress(range.end, "codeRange.end") }
        : undefined;
      if (codeRange && codeRange.end < codeRange.start) {
        throw new ToolValidationError("codeRange.end is below codeRange.start.", { path: "$.codeRange.end" });
      }
      if (ctx.platform.id !== "vice") {
        return await diagnoseHardware(ctx, parsed, codeRange);
      }
      const counterArg = parsed.frameCounter as string | undefined;
      const counter = counterArg === undefined ? undefined : parseAddress(counterArg, "frameCounter");
      if (counter !== undefined && counter > 0xfffe) {
        throw new ToolValidationError("frameCounter is two bytes and must end at $FFFF or below.", { path: "$.frameCounter" });
      }
      // Samples taken over time are only needed when the caller asks for them or VICE has no CPU history.
      if (parsed.samples === undefined) {
        const quick = await diagnoseFromHistory(ctx, {
          lines: (parsed.history as number | undefined) ?? 8, ...(parsed.history === undefined ? {} : { showLast: true }), ...(codeRange ? { codeRange } : {}), ...(counter === undefined ? {} : { frameCounter: counter }),
        });
        if (quick) return jsonResult(quick, { success: true, verdict: quick.verdict });
      }
      const result = await sampleCpu(ctx, {
        samples: (parsed.samples as number | undefined) ?? 3,
        intervalMs: (parsed.sampleIntervalMs as number | undefined) ?? 50,
        history: (parsed.history as number | undefined) ?? 8,
        ...(counter !== undefined ? { counter } : {}),
      });
      const symbols = getViceSymbols();
      const report = diagnoseCrash({
        samples: result.samples,
        memory: result.memory,
        halted: result.halted,
        ...(result.counterFirst !== undefined && result.counterLast !== undefined
          ? { frameCounter: { first: result.counterFirst, last: result.counterLast } }
          : {}),
        ...(codeRange ? { codeRange } : {}),
        ...(getProgramSegments().length > 0 ? { segments: getProgramSegments() } : {}),
        stackDepth: (parsed.stackDepth as number | undefined) ?? 16,
        symbols,
      });
      const { verdict, pc, opcodeAtPc, port01, vectors, stack, notes } = report;
      const counterSymbol = counter === undefined ? undefined : nearestSymbol(counter, symbols);
      return jsonResult(
        {
          verdict,
          pc,
          opcodeAtPc,
          registers: result.registers,
          port01,
          vectors,
          stack,
          ...(result.history ? { last: foldedHistory(analyzeFlow(result.history, result.memory).steps, symbols, (parsed.history as number | undefined) ?? 8) } : {}),
          ...(counter !== undefined
            ? {
                frameCounter: {
                  address: formatWord(counter),
                  ...(counterSymbol ? { symbol: counterSymbol } : {}),
                  first: result.counterFirst,
                  last: result.counterLast,
                },
              }
            : {}),
          notes: [...(result.history?.length === 0 ? [noHistory(verdict, result.halted)] : []), ...notes, ...result.warnings],
        },
        { success: true, verdict },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
};


type RegisterMetadata = import("../vice/viceClient.js").ViceRegisterMetadata;
type RegisterValue = import("../vice/viceClient.js").ViceRegisterValue;
type DebugCtx = Parameters<(typeof debugOperationHandlers)["get_registers"]>[1];

const STATUS_REGISTER_NAMES = new Set(["FL", "SR", "P"]);

/** 6502 status register bits 7..0: N V - B D I Z C (MOS MCS6500 Microcomputer Family Programming Manual, section 3). */
function statusFlags(value: number): string {
  return ["N", "V", "-", "B", "D", "I", "Z", "C"]
    .map((name, index) => (name === "-" ? null : `${name}=${(value >> (7 - index)) & 1}`))
    .filter((entry): entry is string => entry !== null)
    .join(" ");
}

function formatRegisters(values: readonly RegisterValue[], metadata: readonly RegisterMetadata[]) {
  const metadataById = new Map(metadata.map((entry) => [entry.id, entry]));
  return values.map((value) => {
    const meta = metadataById.get(value.id);
    const bits = meta?.bits ?? value.size * 8;
    const digits = Math.max(2, Math.ceil(bits / 4));
    return {
      id: value.id,
      name: meta?.name,
      value: value.value,
      hex: `$${value.value.toString(16).toUpperCase().padStart(digits, "0")}`,
      ...(meta && bits === 8 && STATUS_REGISTER_NAMES.has(meta.name.toUpperCase()) ? { flags: statusFlags(value.value) } : {}),
    };
  });
}

function pcOf(registers: ReadonlyArray<{ name?: string; value: number }>): number | undefined {
  return registers.find((r) => r.name?.toUpperCase() === "PC")?.value;
}

/** The CPU history is empty after a trial or a loaded snapshot, until instructions run again. */
function noHistory(verdict: string, stopped: boolean): string {
  return `The CPU history is empty, so there is no evidence of what ran${verdict === "running" ? "; the verdict says only that the registers and the memory show no fault" : ""}. ${stopped ? "Let the program run first (c64_debug try_run or continue_execution)." : "Repeat diagnose."}`;
}

async function cpuState(ctx: DebugCtx): Promise<"stopped" | "running"> {
  return (await cpuStateOf(ctx)).cpu;
}

/**
 * Takes register samples while the CPU runs between them, and reads the 64 KB the CPU sees together
 * with the last one. A stopped CPU (pause, checkpoint or step) is not resumed: the sample taken then
 * is the last one. Each sample holds the CPU with an owned pause, which leaves it as it was found.
 */
async function sampleCpu(ctx: DebugCtx, options: { samples: number; intervalMs: number; history: number; counter?: number }) {
  const metadata = await registerMetadata(ctx, 0);
  const samples: CpuSample[] = [];
  const warnings: string[] = [];
  let counterFirst: number | undefined;
  for (let index = 0; ; index += 1) {
    if (index > 0) await delay(options.intervalMs);
    const halted = (await cpuState(ctx)) === "stopped";
    const final = halted || index === options.samples - 1;
    const pause = await acquireOwnedPause(ctx.client);
    if (!pause.result.success) {
      throw new ToolExecutionError("The CPU could not be paused for a register sample.", { details: { result: pause.result.details } });
    }
    try {
      const values = await ctx.client.viceRegistersGet(0);
      const registers = formatRegisters(values, metadata);
      const named = (name: string) => {
        const value = registers.find((register) => register.name?.toUpperCase() === name)?.value;
        if (value === undefined) throw new ToolExecutionError(`VICE reported no ${name} register.`);
        return value;
      };
      samples.push({ pc: named("PC"), sp: named("SP") & 0xff });
      if (index === 0 && options.counter !== undefined) {
        const bytes = await ctx.client.readMemoryRaw(options.counter, 2, pause.facade);
        counterFirst = bytes[0]! | (bytes[1]! << 8);
      }
      if (final) {
        const memory = await ctx.client.readMemoryRaw(0, 0x10000, pause.facade);
        const counterLast = options.counter === undefined ? undefined : memory[options.counter]! | (memory[options.counter + 1]! << 8);
        let history: ViceCpuHistoryEntry[] | undefined;
        if (options.history > 0) {
          try {
            history = await ctx.client.viceCpuHistoryGet(options.history);
          } catch (error) {
            // VICE 3.9 has no CPU history command; the verdict does not depend on it.
            warnings.push(`CPU history is not available (needs VICE 3.10): ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        return { samples, memory, halted, registers, counterFirst, counterLast, history, warnings };
      }
    } finally {
      const released = await pause.release();
      if (!released.success) warnings.push(resumeWarning(released.details));
    }
  }
}

/** Runs `frames` frames with a history that holds them, and describes them. */
async function frameTimeline(ctx: DebugCtx, frames: number) {
  return await ctx.client.viceControlCpu(async (client, cpu) => {
    const metadata = await cachedRegisterMetadata(client, 0);
    const timing = await videoTiming(client);
    const depth = await startFreshHistory(client);
    // Wherever the run begins, one frame more holds `frames` complete ones.
    const recording = new Recording(client, cpu, metadata, timing, frames + 1);
    try {
      const deadline = Date.now() + 10_000;
      let stop = await recording.run();
      while (!stop.stopped && !recording.over && Date.now() < deadline) stop = await recording.run();
      const { entries: history } = await recording.result();
      const view = { ...await readMachine(client, metadata, { history: 0 }), history };
      if (stop.stopped) cpu.leaveStopped(stop);
      if (!view.history.length) throw new ToolExecutionError("The CPU history is not available; it needs VICE 3.10.");
      const { line = 0, cycle = 0 } = view.registers;
      return { ...describeTimeline(view.history, view.memory, { line, cycle }, timing, getViceSymbols()), ...(stop.stopped ? { stoppedAt: stop.checkpointIds } : {}) };
    } finally {
      await recording.close();
      if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth);
    }
  });
}

/** Interrupt sources from a snapshot that VICE writes to a temporary directory; undefined when that does not work. */
async function readChips(saveSnapshot: (file: string) => Promise<void>): Promise<ChipState | undefined> {
  const directory = await mkdtemp(join(tmpdir(), "c64bridge-chips-"));
  try {
    const file = join(directory, "state.vsf");
    await saveSnapshot(file);
    return parseChipState(await readFile(file));
  } catch {
    return undefined;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Every fault of the last executed instructions, from one stop of the CPU. Undefined on a VICE without CPU history. */
async function diagnoseFromHistory(ctx: DebugCtx, options: { lines: number; showLast?: boolean; frameCounter?: number; codeRange?: { start: number; end: number } }): Promise<(Diagnosis & CpuState) | undefined> {
  const state = await cpuStateOf(ctx);
  const here = await ctx.client.viceRunsHere();
  const read = await ctx.client.viceInspect(async (client, saveSnapshot) => {
    const view = await readMachine(client, await cachedRegisterMetadata(client, 0), { history: 8192, ...(state.checkpointIds ? { checkpointIds: state.checkpointIds } : {}) });
    if (!view.history?.length) return undefined;
    const banks = await client.banksAvailable();
    const read = async (name: string, start: number, end: number) => {
      const bank = banks.find((entry) => entry.name === name);
      return bank ? Uint8Array.from(await client.memGetBank(start, end, bank.id)) : view.memory.subarray(start, end + 1);
    };
    const [ram, io, chips] = await Promise.all([read("ram", 0, 0xffff), read("io", 0xd000, 0xdfff), here ? readChips(saveSnapshot) : undefined]);
    return { view, ram, io, frameCycles: cyclesPerFrame(await videoTiming(client)), ...(chips ? { chips } : {}) };
  });
  if (!read) return undefined;
  const symbols = getViceSymbols();
  const labels = labelsOf(ctx.client);
  const executed = analyzeFlow(read.view.history!.slice(-1), read.view.memory).steps[0];
  const reason = read.view.checkpoints.map((checkpoint) => describeCheckpointHit(checkpoint, labels.get(checkpoint.id), executed, symbols)).join("; ");
  const { verdict, ...rest } = diagnose({
    ...read, symbols, stopped: state.cpu === "stopped", lines: options.lines, ...(options.showLast ? { showLast: true } : {}), segments: getProgramSegments(), ...(getProgramImage() ? { image: getProgramImage()! } : {}),
    ...(reason ? { reason } : {}), ...(options.codeRange ? { codeRange: options.codeRange } : {}),
    ...(options.frameCounter === undefined ? {} : { frameCounter: options.frameCounter }),
  });
  return { verdict, ...state, ...(reason ? { reason } : {}), ...rest };
}

/**
 * Hardware path (Ultimate 64, C64 Ultimate, U2 family). The REST API has no register read, so the
 * report comes from the `crash_record` block that the program writes (roadmap section 3.1). The
 * machine is paused for the reads and resumed afterwards. The I/O area is not read: a read of
 * `$DC0D` or `$D019` would acknowledge interrupts.
 */
async function diagnoseHardware(
  ctx: DebugCtx,
  parsed: Record<string, unknown>,
  codeRange: { start: number; end: number } | undefined,
) {
  const symbols = getViceSymbols();
  const given = parsed.crashRecord as string | undefined;
  const address = given !== undefined ? parseAddress(given, "crashRecord") : getSymbolAddress("crash_record");
  if (address === undefined) {
    return jsonResult(
      {
        verdict: "no_record",
        notes: ["Hardware has no register read. Pass crashRecord (a label or address), or load the program's labels so that crash_record is known."],
      },
      { success: true, verdict: "no_record" },
    );
  }
  if (address > 0x10000 - CRASH_RECORD_SIZE) {
    throw new ToolValidationError("crashRecord must leave 16 bytes below $10000.", { path: "$.crashRecord" });
  }
  if (address < 0xe000 && address + CRASH_RECORD_SIZE > 0xd000) {
    throw new ToolValidationError("crash_record must be in RAM below $D000 or above $DFFF.", { path: "$.crashRecord" });
  }
  const warnings: string[] = [];
  const pause = await acquireOwnedPause(ctx.client);
  if (!pause.result.success) {
    throw new ToolExecutionError("The machine could not be paused to read the crash record.", { details: { result: pause.result.details } });
  }
  const memory = new Uint8Array(0x10000);
  try {
    memory.set(await ctx.client.readMemoryRaw(0, 0xd000, pause.facade), 0);
    memory.set(await ctx.client.readMemoryRaw(0xe000, 0x2000, pause.facade), 0xe000);
  } finally {
    const released = await pause.release();
    if (!released.success) warnings.push(resumeWarning(released.details));
  }
  const bytes = memory.subarray(address, address + CRASH_RECORD_SIZE);
  const recordSymbol = nearestSymbol(address, symbols);
  const where = { address: formatWord(address), ...(recordSymbol ? { symbol: recordSymbol } : {}) };
  const record = decodeCrashRecord(bytes);
  if (!record || record.reason === 0) {
    const why = record ? "The crash record is present and its reason is 0: no crash was recorded." : `No crash record at ${where.address}: the magic bytes $C6 $52 are missing (the block was never written, or the machine was powered off since).`;
    return jsonResult({ verdict: "no_record", crashRecord: where, notes: [why, ...warnings] }, { success: true, verdict: "no_record" });
  }
  const report = diagnoseRecordedCrash({
    record,
    memory,
    ...(codeRange ? { codeRange } : {}),
    ...(getProgramSegments().length > 0 ? { segments: getProgramSegments() } : {}),
    stackDepth: (parsed.stackDepth as number | undefined) ?? 16,
    symbols,
  });
  const hex = (value: number) => `$${value.toString(16).toUpperCase().padStart(2, "0")}`;
  return jsonResult(
    {
      verdict: report.verdict,
      pc: report.pc,
      opcodeAtPc: report.opcodeAtPc,
      registers: { A: hex(record.a), X: hex(record.x), Y: hex(record.y), SP: hex(record.sp), P: hex(record.p) },
      port01: report.port01,
      vectors: report.vectors,
      stack: report.stack,
      crashRecord: { ...where, reason: record.reasonName, frame: record.frame },
      notes: [...report.notes, ...warnings],
    },
    { success: true, verdict: report.verdict },
  );
}

async function registerSnapshot(ctx: DebugCtx, memspace = 0) {
  const [metadata, values] = await Promise.all([registerMetadata(ctx, memspace), ctx.client.viceRegistersGet(memspace)]);
  const registers = formatRegisters(values, metadata);
  return { registers, pc: pcOf(registers) };
}

const debugOperationDispatcher = createOperationDispatcher<DebugOperationMap>(
  "c64_debug",
  debugOperationHandlers,
);

export const debugModuleGroup = defineToolModule({
  domain: "debug",
  summary: "VICE Binary Monitor debugger operations (breakpoints, registers, stepping), crash diagnosis and border profiling.",
  resources: ["c64://assembly/6510-spec", "c64://memory/map"],
  prompts: ["assembly-program", "memory-debug"],
  defaultTags: ["debug", "vice"],
  workflowHints: [
    "Use debugger tools after pausing execution so memory and screen reads remain stable.",
    "Communicate breakpoint effects clearly and restore original state when toggling them.",
  ],
  supportedPlatforms: ["vice"],
  tools: [
    {
      name: "c64_debug",
      description: "Find why a program fails: name crashes, hangs and wrong behaviour on VICE (Ultimate hardware: from a crash record), trace who changes memory, try a routine, profile raster time, VICE breakpoints.",
      summary: "Diagnoses crashes on Ultimate hardware (from a crash record) or VICE, profiles raster time on C64U/U64 or VICE, and manages VICE breakpoints, registers, and stepping.",
      inputSchema: discriminatedUnionSchema({
        description: "Available debugger operations.",
        variants: debugOperationSchemas.map((schema) => schema.jsonSchema),
      }),
      operationEffects: {
        list_checkpoints: "read", get_checkpoint: "read", create_checkpoint: "write", delete_checkpoint: "write",
        toggle_checkpoint: "write", set_condition: "write", list_registers: "read", get_registers: "read",
        set_registers: "write", step: "write", step_return: "write", get_monitor_state: "read",
        wait_for_state: "read", nuclear_reset: "destructive", continue_execution: "write",
        profile_border: "read", profile_frame: "write", diagnose: "read", trace: "write", try_run: "write",
      },
      operationPlatforms: { profile_border: ["c64u", "vice"], profile_frame: ["vice"], diagnose: ["c64u", "u2", "vice"] },
      tags: ["debug", "breakpoint", "registers", "grouped"],
      examples: [
        {
          name: "List checkpoints",
          description: "Show all breakpoints defined in the emulator.",
          arguments: { op: "list_checkpoints" },
        },
        {
          name: "Step over instruction",
          description: "Advance one instruction without entering subroutines.",
          arguments: { op: "step", mode: "over" },
        },
        {
          name: "Inspect registers",
          description: "Read CPU registers from memspace 0 (default).",
          arguments: { op: "get_registers" },
        },
        {
          name: "Create labelled breakpoint",
          description: "Set a breakpoint at $0810 with a descriptive label.",
          arguments: { op: "create_checkpoint", address: "$0810", label: "entry_point" },
        },
        {
          name: "Get monitor state",
          description: "Read current CPU state including all registers and PC.",
          arguments: { op: "get_monitor_state" },
        },
        {
          name: "Wait for PC",
          description: "Stop at $0810 and wait for it: first create_checkpoint at $0810 (it stops the CPU when hit), then wait_for_state with expectedPC $0810; a running CPU never matches.",
          arguments: { op: "wait_for_state", expectedPC: "$0810", timeoutMs: 5000 },
          // Needs create_checkpoint { address: "$0810" } first.
        },
        {
          name: "Nuclear reset",
          description: "Kill and restart the VICE process, clearing all state.",
          arguments: { op: "nuclear_reset" },
        },
        {
          name: "Continue execution",
          description: "Exit the BM monitor and let the CPU run freely.",
          arguments: { op: "continue_execution" },
        },
      ],
      execute: debugOperationDispatcher,
    },
  ],
});

function handleToolError(error: unknown) {
  if (error instanceof ToolError) {
    return toolErrorResult(error);
  }
  return unknownErrorResult(error);
}

function formatCheckpoint(checkpoint: import("../vice/viceClient.js").ViceCheckpoint, label?: string) {
  return {
    id: checkpoint.id,
    ...(label ? { label } : {}),
    start: formatAddress(checkpoint.start),
    end: formatAddress(checkpoint.end),
    enabled: checkpoint.enabled,
    stopOnHit: checkpoint.stopOnHit,
    temporary: checkpoint.temporary,
    hitCount: checkpoint.hitCount,
    ignoreCount: checkpoint.ignoreCount,
    operations: {
      execute: checkpoint.operations.execute,
      load: checkpoint.operations.load,
      store: checkpoint.operations.store,
    },
    memspace: checkpoint.memspace,
    hasCondition: checkpoint.hasCondition,
  };
}

function formatAddress(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
}

function parseAddress(value: string, label: string): number {
  return parseAddressArg(value, `$.${label}`);
}

function normaliseMemspace(value: number | undefined): import("../vice/viceClient.js").ViceMemspace {
  const allowed = [0, 1, 2, 3, 4] as const;
  if (value === undefined) {
    return 0;
  }
  const numeric = Number(value);
  if (allowed.includes(numeric as typeof allowed[number])) {
    return numeric as import("../vice/viceClient.js").ViceMemspace;
  }
  throw new ToolValidationError("memspace must be between 0 and 4", { path: "$.memspace" });
}

function buildRegisterPredicate(
  selectors: readonly RegisterSelector[],
  metadataById: Map<number, { name: string }>,
): (id: number) => boolean {
  const ids = new Set<number>();
  const names = new Set<string>();
  for (const selector of selectors) {
    if (selector.id !== undefined) {
      ids.add(selector.id);
    }
    if (selector.name) {
      names.add(selector.name.toLowerCase());
    }
  }
  return (id: number) => {
    if (ids.has(id)) {
      return true;
    }
    const meta = metadataById.get(id);
    if (!meta) {
      return false;
    }
    return names.has(meta.name.toLowerCase());
  };
}
