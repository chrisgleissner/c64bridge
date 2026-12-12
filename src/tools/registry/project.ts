import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  type OperationHandlerMap,
  type OperationMap,
} from "../types.js";
import { booleanSchema, literalSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolExecutionError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { buildProject, detectTools, initProject, resolveProjectDir } from "../../project/build.js";
import { readLedger } from "../../project/ledger.js";

/** Publishes a short JSON schema in tools/list and keeps the full validation of `schema`. */
function listed<T>(schema: Schema<T>, jsonSchema: Schema<T>["jsonSchema"]): Schema<T> {
  return { jsonSchema, parse: (value, path) => schema.parse(value, path) };
}

const dirSchema = listed(stringSchema({ minLength: 1, maxLength: 4096 }), { type: "string" });

const initArgsSchema = objectSchema({
  description: "Create project",
  properties: {
    op: literalSchema("init"),
    dir: dirSchema,
    name: listed(stringSchema({ pattern: /^[A-Za-z0-9_.-]{1,64}$/, example: "mygame" }), { type: "string" }),
    toolchain: listed(optionalSchema(stringSchema({ enum: ["builtin", "64tass", "ca65", "oscar64"] })), { enum: ["builtin", "64tass", "ca65", "oscar64"] }),
  },
  required: ["op", "dir", "name"],
  additionalProperties: false,
});

const buildArgsSchema = objectSchema({
  description: "Build; memory map check",
  properties: {
    op: literalSchema("build"),
    dir: dirSchema,
    listing: listed(optionalSchema(booleanSchema()), {}),
  },
  required: ["op", "dir"],
  additionalProperties: false,
});

const statusArgsSchema = objectSchema({
  description: "Ledger and detected tools",
  properties: { op: literalSchema("status"), dir: dirSchema },
  required: ["op", "dir"],
  additionalProperties: false,
});

interface ProjectOperationMap extends OperationMap {
  readonly init: Record<string, unknown>;
  readonly build: Record<string, unknown>;
  readonly status: Record<string, unknown>;
}

function failure(error: unknown, op: string) {
  if (error instanceof ToolError) return toolErrorResult(error);
  if (error instanceof Error && error.name === "AbortError") return toolErrorResult(new ToolExecutionError(`${op} was cancelled.`));
  return unknownErrorResult(error);
}

const handlers: OperationHandlerMap<ProjectOperationMap> = {
  init: async (args) => {
    try {
      const parsed = initArgsSchema.parse(args) as { dir: string; name: string; toolchain?: string };
      const result = await initProject(parsed.dir, parsed.name, parsed.toolchain ?? "builtin");
      return jsonResult(result, { success: true });
    } catch (error) {
      return failure(error, "init");
    }
  },
  build: async (args, ctx) => {
    try {
      const parsed = buildArgsSchema.parse(args) as { dir: string; listing?: boolean };
      const result = await buildProject(parsed.dir, { ...(parsed.listing ? { listing: true } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });
      return jsonResult(result, { success: result.ok });
    } catch (error) {
      return failure(error, "build");
    }
  },
  status: async (args) => {
    try {
      const parsed = statusArgsSchema.parse(args) as { dir: string };
      const realDir = resolveProjectDir(parsed.dir);
      return jsonResult({ ledger: readLedger(realDir) ?? null, tools: await detectTools() }, { success: true });
    } catch (error) {
      return failure(error, "status");
    }
  },
};

export const projectModuleGroup = defineToolModule({
  domain: "project",
  summary: "Game projects: manifest, build with memory map, build ledger.",
  resources: ["c64://gamedev/index"],
  prompts: ["game-development"],
  defaultTags: ["project", "gamedev"],
  workflowHints: [
    "init writes c64project.json; declare segments with address ranges and budgets, then build.",
    "A passing build returns prgPath and labelsPath for c64_program run_prg and c64_test run_scenario.",
  ],
  supportedPlatforms: ["c64u", "u2", "vice"],
  tools: [
    {
      name: "c64_project",
      description: "Grouped entry point for game project builds.",
      summary: "Create and build game projects.",
      inputSchema: discriminatedUnionSchema({
        description: "Manifest and ops: skill game-development.",
        variants: [initArgsSchema.jsonSchema, buildArgsSchema.jsonSchema, statusArgsSchema.jsonSchema],
      }),
      operationEffects: { init: "write", build: "write", status: "read" },
      tags: ["project", "gamedev", "grouped"],
      examples: [
        { name: "Build a project", description: "Build and check the memory map.", arguments: { op: "build", dir: "." } },
      ],
      execute: createOperationDispatcher<ProjectOperationMap>("c64_project", handlers),
    },
  ],
});
