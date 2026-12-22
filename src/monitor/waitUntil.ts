/*
C64 Bridge - An MCP Server for the Commodore 64 Ultimate
Copyright (C) 2025 Christian Gleissner

Licensed under the GNU General Public License v2.0 or later.
See <https://www.gnu.org/licenses/> for details.
*/

/**
 * `c64_memory` op `wait_until`, synchronous form (contract C7): blocks until a typed condition on memory, the
 * screen or a VICE checkpoint is met, the timeout or iteration cap is reached, or the request is cancelled.
 *
 * Pinning: the backend facade is pinned once at the start and every read, and the checkpoint cleanup, goes to
 * that facade. Addresses and symbols are resolved once at the start. A later `c64_select_backend` or a new
 * symbol table cannot retarget a running wait.
 */

import { performance } from "node:perf_hooks";
import type { C64Facade } from "../device.js";
import { readScreenThroughFacade } from "./screenRead.js";
import { rangeOverlapsIo } from "../ioRange.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../tools/errors.js";
import { jsonResult } from "../tools/responses.js";
import { renderData, screenText } from "../mcp/resultText.js";
import type { JsonSchema, ResultWireText, ToolExecutionContext, ToolRunResult } from "../tools/types.js";
import { parseAddressArg } from "../tools/memory.js";
import { parseCondition, readPlan, hex, type Condition, type Observation, type ReadTarget } from "./conditions.js";
import { pollUntil, type PollerDeps, type WaitResult } from "./poller.js";

export const DEFAULT_POLL_INTERVAL_MS = 250;
export const MIN_POLL_INTERVAL_MS = 50;
export const MAX_POLL_INTERVAL_MS = 60_000;
export const MAX_TIMEOUT_MS = 3_600_000;
export const DEFAULT_MAX_ITERATIONS = 10_000;
export const MAX_MAX_ITERATIONS = 100_000;

const TOP_LEVEL_KEYS = new Set(["op", "condition", "pollIntervalMs", "timeoutMs", "maxIterations", "includeIo"]);

export const WAIT_UNTIL_DESCRIPTION =
  "Wait until a condition on memory, screen or a VICE checkpoint holds. Timeout/maxIterations: success with met false. A failed read ends it: communication_failure, with the data so far. Addresses and backend stay fixed.";

const conditionSchema: JsonSchema = {
  type: "object",
  description: "{type: equals|not_equals|masked|range|threshold|changed|screen_text|screen_changed|checkpoint, address, bytes|mask,value|min,max,width|comparison,value,width|length|text|kind}; comparison gt|gte|lt|lte, width 1|2|4, kind exec|load|store",
};

export const waitUntilArgsJsonSchema: JsonSchema = {
  type: "object",
  properties: {
    condition: conditionSchema,
    pollIntervalMs: { type: "integer", minimum: MIN_POLL_INTERVAL_MS, maximum: MAX_POLL_INTERVAL_MS, default: DEFAULT_POLL_INTERVAL_MS },
    timeoutMs: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_MS, description: "Required timeout ms." },
    maxIterations: { type: "integer", minimum: 1, maximum: MAX_MAX_ITERATIONS, default: DEFAULT_MAX_ITERATIONS },
    includeIo: { type: "boolean", default: false, description: "Ultimate: allow $D000-$DFFF." },
  },
  required: ["condition", "timeoutMs"],
  additionalProperties: false,
};

function integerOption(raw: unknown, path: string, name: string, min: number, max: number, fallback: number | undefined): number {
  if (raw === undefined) {
    if (fallback === undefined) throw new ToolValidationError(`${name} is required (${min}..${max})`, { path });
    return fallback;
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) throw new ToolValidationError(`${name} must be an integer`, { path, details: { received: raw } });
  if (raw < min || raw > max) throw new ToolValidationError(`${name} must be ${min}..${max}`, { path, details: { minimum: min, maximum: max, received: raw } });
  return raw;
}

export interface ParsedWaitArgs {
  readonly condition: unknown;
  readonly pollIntervalMs: number;
  readonly timeoutMs: number;
  readonly maxIterations: number;
  readonly includeIo: boolean;
}

export function parseWaitUntilArgs(raw: unknown): ParsedWaitArgs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ToolValidationError("Arguments must be an object", { path: "$" });
  const args = raw as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (!TOP_LEVEL_KEYS.has(key)) throw new ToolValidationError(`Unknown property "${key}"; allowed: ${[...TOP_LEVEL_KEYS].filter((k) => k !== "op").join(", ")}`, { path: `$.${key}` });
  }
  if (args.condition === undefined) throw new ToolValidationError("condition is required", { path: "$.condition" });
  const timeoutMs = integerOption(args.timeoutMs, "$.timeoutMs", "timeoutMs", 1, MAX_TIMEOUT_MS, undefined);
  const pollIntervalMs = integerOption(args.pollIntervalMs, "$.pollIntervalMs", "pollIntervalMs", MIN_POLL_INTERVAL_MS, MAX_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS);
  const maxIterations = integerOption(args.maxIterations, "$.maxIterations", "maxIterations", 1, MAX_MAX_ITERATIONS, DEFAULT_MAX_ITERATIONS);
  if (args.includeIo !== undefined && typeof args.includeIo !== "boolean") throw new ToolValidationError("includeIo must be true or false", { path: "$.includeIo" });
  return { condition: args.condition, pollIntervalMs, timeoutMs, maxIterations, includeIo: args.includeIo === true };
}

interface CheckpointRunner {
  checkpointOperation<T>(fn: (client: import("../vice/viceClient.js").ViceClient) => Promise<T>): Promise<T>;
}

function sleepUntilAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * The text of a wait: what was seen last, once, and what was seen first when that differs. The data also has both as records
 * with iteration and time, which the counters state.
 */
function waitWire(data: WaitResult & { readonly warnings?: readonly string[] }, message?: string): ResultWireText {
  const { observed, firstObservation, lastObservation, error, ...facts } = data;
  const first = firstObservation && lastObservation && firstObservation.value !== lastObservation.value ? firstObservation.value : undefined;
  const isScreen = facts.target.type === "screen";
  const seen = (value: string | number | null, title = "") => `${title}${screenText(String(value ?? ""))}`;
  const lines = [
    ...(message === undefined ? [] : [message]),
    renderData({ ...facts, ...(isScreen && observed !== null ? {} : { observed, ...(first === undefined ? {} : { firstObserved: first }) }) }),
    ...(isScreen && observed !== null ? [seen(observed), ...(first === undefined ? [] : [seen(first, "first ")])] : []),
  ];
  return { text: lines.join("\n"), covers: Object.keys(data) };
}

function resultFor(result: WaitResult, warnings: string[]): ToolRunResult {
  const data = { ...result, ...(warnings.length ? { warnings } : {}) };
  if (result.reason === "cancelled") {
    const message = `wait_until was cancelled after ${result.iterations} iteration(s) and ${result.elapsedMs} ms`;
    return {
      content: [{ type: "text", text: message }],
      structuredContent: { type: "json", data: { message, cancelled: true, ...data } },
      metadata: { success: false, cancelled: true, reason: "cancelled" },
      isError: true,
      wire: { ...waitWire(data, message), covers: ["message", "cancelled", ...Object.keys(data)] },
    };
  }
  if (result.reason === "communication_failure") {
    const message = `wait_until stopped by a communication failure after ${result.iterations} iteration(s): ${result.error ?? "read failed"}`;
    return {
      content: [{ type: "text", text: message }],
      structuredContent: { type: "json", data },
      metadata: { success: false, reason: "communication_failure", error: { kind: "execution", details: { reason: "communication_failure" } } },
      isError: true,
      wire: waitWire(data, message),
    };
  }
  return jsonResult(data, { success: true, met: result.met, reason: result.reason }, waitWire(data));
}

export async function executeWaitUntil(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const args = parseWaitUntilArgs(rawArgs);
    if (ctx.signal?.aborted) {
      return resultFor({ met: false, reason: "cancelled", target: {}, expected: "", observed: null, firstObservation: null, lastObservation: null, iterations: 0, elapsedMs: 0, backend: ctx.platform?.id ?? "unknown" }, []);
    }
    // Pin the facade once; every later read and the checkpoint cleanup use it.
    const facade = ctx.taskFacade ?? await ctx.client.pinFacade?.();
    const backend: string = facade?.type ?? (ctx.client.getActiveBackendType ? await ctx.client.getActiveBackendType() : ctx.platform?.id) ?? "unknown";

    const condition: Condition = parseCondition(args.condition, (raw, path) => parseAddressArg(raw, path));
    const target = readPlan(condition);
    if (condition.type === "checkpoint" && backend !== "vice") {
      throw new ToolValidationError(`The checkpoint condition needs the VICE backend; the active backend is ${backend}. Use a memory or screen condition, or select VICE with c64_select_backend.`, { path: "$.condition.type", details: { backend } });
    }
    if (target.kind === "memory" && backend !== "vice" && !args.includeIo && rangeOverlapsIo(target.address, target.length)) {
      throw new ToolValidationError(
        `${hex(target.address, 4)}-${hex(target.address + target.length - 1, 4)} overlaps the I/O area $D000-$DFFF; on Ultimate hardware reading it can clear pending CIA interrupts. Pass includeIo: true to read it anyway, or choose an address outside it.`,
        { path: "$.condition.address" },
      );
    }

    const warnings: string[] = [];
    let checkpointId: number | undefined;
    let runner: CheckpointRunner | undefined;
    let result: WaitResult;
    try {
      if (condition.type === "checkpoint") {
        runner = facade as unknown as CheckpointRunner;
        if (typeof runner?.checkpointOperation !== "function") {
          throw new ToolValidationError("The active VICE backend does not support checkpoints", { path: "$.condition.type" });
        }
        const created = await runner.checkpointOperation((client) => client.checkpointCreate({
          start: condition.address,
          end: condition.address,
          stopOnHit: false,
          enabled: true,
          temporary: false,
          operations: { execute: condition.kind === "exec", load: condition.kind === "load", store: condition.kind === "store" },
          memspace: 0,
        }));
        checkpointId = created.id;
      }

      const read = async (t: ReadTarget): Promise<Observation> => {
        if (t.kind === "memory") return { kind: "bytes", bytes: await ctx.client.readMemoryRaw(t.address, t.length, facade) };
        if (t.kind === "screen") return { kind: "screen", text: await readScreenThroughFacade(ctx, facade) };
        const info = await runner!.checkpointOperation((client) => client.checkpointGet(checkpointId!));
        return { kind: "hits", count: info.hitCount };
      };
      const deps: PollerDeps = {
        read,
        now: () => performance.now(),
        sleep: sleepUntilAbort,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        onProgress: (done, total, message) => ctx.reportProgress?.(done, total, message),
      };
      result = await pollUntil(condition, { pollIntervalMs: args.pollIntervalMs, timeoutMs: args.timeoutMs, maxIterations: args.maxIterations, backend }, deps);
    } finally {
      if (runner && checkpointId !== undefined) {
        try {
          await runner.checkpointOperation((client) => client.checkpointDelete(checkpointId!));
        } catch (error) {
          warnings.push(`Temporary checkpoint ${checkpointId} could not be removed: ${error instanceof Error ? error.message : String(error)}`);
          ctx.logger.warn("wait_until could not remove its checkpoint", { id: checkpointId });
        }
      }
    }
    return resultFor(result, warnings);
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}
