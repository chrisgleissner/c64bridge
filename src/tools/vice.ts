import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  type OperationHandlerMap,
  type OperationMap,
  type ToolExecutionContext,
} from "./types.js";
import { parseNumericLiteral } from "../numericArg.js";
import { resolveHostPath } from "../hostPaths.js";
import {
  booleanSchema,
  literalSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
} from "./schema.js";
import { jsonResult, textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";
import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { snapshotReadProblem, snapshotWriteProblem } from "../vice/snapshotFile.js";
import { machineResetInfo, RESOURCE_NAME_PATTERN, resourceNameProblem } from "../vice/resourcePolicy.js";

interface ViceOperationMap extends OperationMap {
  readonly resource_get: {
    readonly name: string;
  };
  readonly snapshot_save: { readonly path: string };
  readonly snapshot_restore: { readonly path: string };
  readonly version: Record<string, never>;
  readonly resource_set: {
    readonly name: string;
    readonly value: string | number;
  };
}

const resourceValueSchema: Schema<string | number> = {
  jsonSchema: {
    type: ["string", "integer"],
    description: "VICE resource value (string or integer).",
  },
  parse(value: unknown, path?: string): string | number {
    const resolvedPath = path ?? "$.value";
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "number" && Number.isInteger(value)) {
      return value;
    }
    throw new ToolValidationError("Resource value must be a string or integer", {
      path: resolvedPath,
      details: { receivedType: typeof value },
    });
  },
};

const resourceNameSchema = stringSchema({
  description: "VICE resource name (example: SidEngine, SidModel).",
  minLength: 1,
  maxLength: 64,
  pattern: RESOURCE_NAME_PATTERN,
});

const resourceGetArgsSchema = objectSchema({
  description: "Read a VICE configuration resource (safe prefixes only).",
  properties: {
    op: literalSchema("resource_get"),
    name: resourceNameSchema,
  },
  required: ["op", "name"],
  additionalProperties: false,
});

const resourceSetArgsSchema = objectSchema({
  description: "Write a VICE configuration resource (safe prefixes only).",
  properties: {
    op: literalSchema("resource_set"),
    name: resourceNameSchema,
    value: resourceValueSchema,
  },
  required: ["op", "name", "value"],
  additionalProperties: false,
});

const snapshotSaveArgsSchema = objectSchema({
  description: "Save snapshot.",
  properties: {
    op: literalSchema("snapshot_save"),
    path: stringSchema({ description: "File path." }),
  },
  required: ["op", "path"],
  additionalProperties: false,
});

const snapshotRestoreArgsSchema = objectSchema({
  description: "Restore snapshot.",
  properties: {
    op: literalSchema("snapshot_restore"),
    path: stringSchema({ description: "File path." }),
  },
  required: ["op", "path"],
  additionalProperties: false,
});

const versionArgsSchema = objectSchema({
  description: "VICE version.",
  properties: { op: literalSchema("version") },
  required: ["op"],
  additionalProperties: false,
});

const viceOperationSchemas = [
  resourceGetArgsSchema,
  resourceSetArgsSchema,
  snapshotSaveArgsSchema,
  snapshotRestoreArgsSchema,
  versionArgsSchema,
] as const;

/**
 * VICE 3.10 writes a snapshot with a 1581 drive (binary monitor dump, 0x41) but rejects it on
 * undump (0x42) with error 0x8f, also in plain VICE without c64bridge. Drive units that run in 1581 mode.
 */
async function drivesIn1581Mode(ctx: { client: { viceResourceGet(name: string): Promise<{ type: string; value: unknown }> } }): Promise<number[]> {
  const units: number[] = [];
  for (const unit of [8, 9, 10, 11]) {
    try {
      const type = await ctx.client.viceResourceGet(`Drive${unit}Type`);
      if (type.type === "int" && Number(type.value) === 1581) units.push(unit);
    } catch {
      // A resource that VICE does not know belongs to no drive.
    }
  }
  return units;
}

const SNAPSHOT_1581_ADVICE = "VICE 3.10 cannot restore a snapshot that contains a 1581 drive. Switch the drive to 1541 or 1571 first (c64_drive set_mode), then save the snapshot.";

/** Fails with the reason VICE would not give, where VICE reads and writes the files that this server sees. */
async function refuseSnapshotPath(ctx: ToolExecutionContext, file: string, problemOf: (file: string) => Promise<string | undefined>): Promise<void> {
  if (await ctx.client.viceSharesFileSystem?.() === false) return;
  const problem = await problemOf(file);
  if (problem) throw new ToolValidationError(problem, { path: "$.path" });
}

const viceOperationHandlers: OperationHandlerMap<ViceOperationMap> = {
  resource_get: async (args, ctx) => {
    try {
      const parsed = resourceGetArgsSchema.parse(args);
      ensureSafeResourceName(parsed.name, "$.name");
      ctx.logger.info("Reading VICE resource", { name: parsed.name });

      // VICE answers an unknown resource with an error; an empty string is a legitimate value
      // (for example an unset file name).
      const value = await readResource(ctx, parsed.name);

      return jsonResult(
        {
          name: parsed.name,
          type: value.type,
          value: value.value,
        },
        { success: true, name: parsed.name, type: value.type },
      );
    } catch (error) {
      return handleToolError(error);
    }
  },
  snapshot_save: async (args, ctx) => {
    try {
      const parsed = snapshotSaveArgsSchema.parse(args);
      const path = resolveHostPath(parsed.path, { purpose: "write" });
      const drives = await drivesIn1581Mode(ctx);
      if (drives.length > 0) {
        const names = drives.map((unit) => `drive ${unit}`).join(" and ");
        throw new ToolValidationError(
          `Refusing to save a snapshot: ${names} ${drives.length === 1 ? "is" : "are"} in mode 1581. ${SNAPSHOT_1581_ADVICE}`,
          { path: "$.op", details: { drives, mode: "1581" } },
        );
      }
      await refuseSnapshotPath(ctx, path, snapshotWriteProblem);
      await ctx.client.viceSnapshotSave(path);
      return textResult(`Saved VICE snapshot to ${path}.`, { success: true, path });
    } catch (error) {
      return handleToolError(error);
    }
  },
  snapshot_restore: async (args, ctx) => {
    try {
      const parsed = snapshotRestoreArgsSchema.parse(args);
      const path = resolveHostPath(parsed.path, { purpose: "read" });
      await refuseSnapshotPath(ctx, path, snapshotReadProblem);
      let pc: number;
      try {
        pc = await ctx.client.viceSnapshotRestore(path);
        clearViceSymbols(); // labels belong to the program that the snapshot replaced
      } catch (error) {
        if (error instanceof Error && /BM error 0x8f\b.*undump/.test(error.message)) {
          const drives = await drivesIn1581Mode(ctx);
          const now = drives.length > 0 ? ` A drive is currently in mode 1581 (${drives.map((unit) => `drive ${unit}`).join(", ")}).` : "";
          throw new ToolExecutionError(
            `VICE rejected the snapshot (${error.message}). The usual cause is a snapshot saved with a 1581 drive.${now} ${SNAPSHOT_1581_ADVICE}`,
            { details: { drives, cause: error.message } },
          );
        }
        throw error;
      }
      const pcText = `$${pc.toString(16).toUpperCase().padStart(4, "0")}`;
      return textResult(`Restored VICE snapshot ${path}; program counter ${pcText}.`, { success: true, path, pc: pcText });
    } catch (error) {
      return handleToolError(error);
    }
  },
  version: async (_args, ctx) => {
    try {
      const info = await ctx.client.viceVersionInfo();
      return textResult(`VICE ${info.version} (SVN revision ${info.svnRevision}).`, { success: true, version: info.version, svnRevision: info.svnRevision });
    } catch (error) {
      return handleToolError(error);
    }
  },
  resource_set: async (args, ctx) => {
    try {
      const parsed = resourceSetArgsSchema.parse(args);
      ensureSafeResourceName(parsed.name, "$.name");
      ctx.logger.info("Writing VICE resource", {
        name: parsed.name,
        valueType: typeof parsed.value,
      });

      // VICE stores each resource as an integer or a string, and the set command must use that
      // type: read it first and convert the value, as c64_config does on VICE.
      const current = await readResource(ctx, parsed.name);
      const value = coerceResourceValue(parsed.value, current.type, parsed.name);
      const reset = machineResetInfo(await ctx.client.viceResourceSet(parsed.name, value));
      return textResult([`Updated VICE resource ${parsed.name} (${current.type}) to ${JSON.stringify(value)}.`, reset.note].filter(Boolean).join(" "), {
        success: true,
        ...reset,
        name: parsed.name,
        type: current.type,
        value,
      });
    } catch (error) {
      return handleToolError(error);
    }
  },
};

const viceOperationDispatcher = createOperationDispatcher<ViceOperationMap>(
  "c64_vice",
  viceOperationHandlers,
);

export const viceModuleGroup = defineToolModule({
  domain: "vice",
  summary: "VICE emulator helpers for safe runtime resource access.",
  resources: ["c64://memory/map"],
  prompts: ["assembly-program", "memory-debug"],
  defaultTags: ["vice", "emulator"],
  workflowHints: [
    "Use emulator helpers when running on VICE to inspect or tweak safe runtime resources.",
    "Explain that resource changes only persist for the current emulator session unless saved in VICE manually.",
  ],
  supportedPlatforms: ["vice"],
  tools: [
    {
      name: "c64_vice",
      description: "VICE resources, snapshots.",
      summary: "Reads or updates selected VICE resources that are safe to expose through MCP.",
      inputSchema: discriminatedUnionSchema({
        description: "VICE emulator operations.",
        variants: viceOperationSchemas.map((schema) => schema.jsonSchema),
      }),
      operationEffects: { resource_get: "read", resource_set: "write", snapshot_save: "write", snapshot_restore: "destructive", version: "read" },
      tags: ["vice", "resource", "grouped"],
      examples: [
        {
          name: "Read SID engine",
          description: "Read the SID engine (integer; 0 FastSID, 1 ReSID).",
          arguments: { op: "resource_get", name: "SidEngine" },
        },
      ],
      execute: viceOperationDispatcher,
    },
  ],
});

/** The value of a resource. Monitor error 1 of this command means that this VICE has no resource of that name. */
async function readResource(ctx: Pick<ToolExecutionContext, "client">, name: string): Promise<{ readonly type: string; readonly value: unknown }> {
  try {
    return await ctx.client.viceResourceGet(name);
  } catch (error) {
    if (!(error instanceof Error) || !/BM error 0x1 .*resource get/.test(error.message)) throw error;
    throw new ToolExecutionError(`VICE does not know the resource ${name}: ${error.message}`, { cause: error });
  }
}

function handleToolError(error: unknown) {
  if (error instanceof ToolError) {
    return toolErrorResult(error);
  }
  return unknownErrorResult(error);
}

/** A number in the forms of `parseNumericLiteral`, with an optional sign. */
function signedLiteral(text: string): number | undefined {
  const literal = parseNumericLiteral(text.replace(/^[+-]/, ""), "$.value");
  return literal === undefined || !text.startsWith("-") ? literal : -literal;
}

function coerceResourceValue(value: string | number, type: string, name: string): string | number {
  if (type !== "int") return String(value);
  const text = typeof value === "string" ? value.trim().toLowerCase() : value;
  const parsed = text === "true" ? 1 : text === "false" ? 0 : typeof text === "number" ? text : signedLiteral(text) ?? Number.NaN;
  if (!Number.isInteger(parsed) || parsed < -0x80000000 || parsed > 0x7fffffff) {
    throw new ToolValidationError(`VICE resource ${name} is an integer resource; ${JSON.stringify(value)} is not a 32-bit integer`, { path: "$.value", details: { name, type } });
  }
  return parsed;
}

function ensureSafeResourceName(name: string, path: string): void {
  const problem = resourceNameProblem(name);
  if (problem) {
    throw new ToolValidationError(problem.message, { path, details: { name } });
  }
}
