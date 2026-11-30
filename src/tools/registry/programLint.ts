import fs from "node:fs";
import path from "node:path";
import { arraySchema, booleanSchema, literalSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { readHostFile, resolveHostPath } from "../../hostPaths.js";
import { assembleWithDiagnostics } from "../translation/assembler.js";
import { assemblerHostResolvers, diagnosticsDetails } from "../programRunners.js";
import { LINT_RULES, lintListing, type LintRule } from "../../testing/lint/index.js";
import type { GroupedOperationConfig } from "./utils.js";

const MAX_LINT_SOURCE_CHARS = 400_000;
const MAX_LINT_FILE_BYTES = 1024 * 1024;

function listed<T>(schema: Schema<T>, jsonSchema: Schema<T>["jsonSchema"]): Schema<T> {
  return { jsonSchema, parse: (value, p) => schema.parse(value, p) };
}

const lintArgsSchema = objectSchema({
  description: "Static lint of game assembly: IRQ handlers, zero page, ROM, SEI/CLI, page-crossing timed branches. Findings carry file, line, rule, message.",
  properties: {
    op: literalSchema("lint"),
    source: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: MAX_LINT_SOURCE_CHARS })), { type: "string" }),
    path: listed(optionalSchema(stringSchema({ minLength: 1, maxLength: 4096 })), { type: "string" }),
    rules: listed(optionalSchema(arraySchema(stringSchema({ minLength: 1, maxLength: 40 }), { maxItems: 16 })), { type: "array" }),
    cycles: listed(optionalSchema(booleanSchema()), { type: "boolean" }),
  },
  required: ["op"],
  additionalProperties: false,
});

export const lintOperation: GroupedOperationConfig = {
  op: "lint",
  schema: lintArgsSchema.jsonSchema,
  handler: async (args) => {
    try {
      const parsed = lintArgsSchema.parse(args) as { source?: string; path?: string; rules?: string[]; cycles?: boolean };
      if ((parsed.source === undefined) === (parsed.path === undefined)) {
        throw new ToolValidationError("Pass exactly one of source and path.", { path: "$.source" });
      }
      const rules = parsed.rules?.map((name) => {
        if (!(LINT_RULES as readonly string[]).includes(name)) {
          throw new ToolValidationError(`Unknown lint rule ${name}. Rules: ${LINT_RULES.join(", ")}.`, { path: "$.rules" });
        }
        return name as LintRule;
      });
      let text = parsed.source;
      let fileName: string | undefined;
      if (parsed.path !== undefined) {
        fileName = resolveHostPath(parsed.path, { purpose: "read", maxBytes: MAX_LINT_FILE_BYTES });
        text = (await readHostFile(parsed.path, { maxBytes: MAX_LINT_FILE_BYTES })).toString("utf8");
      }
      const assembled = assembleWithDiagnostics(text!, { ...assemblerHostResolvers, ...(fileName ? { fileName } : {}) });
      if (!assembled.ok) {
        throw new ToolValidationError("Assembly failed", { details: diagnosticsDetails(assembled), path: parsed.path ? "$.path" : "$.source" });
      }
      const cache = new Map<string, string[] | undefined>();
      const lines = (file: string) => {
        if (!cache.has(file)) {
          const mainFile = fileName ?? "(input)";
          try { cache.set(file, file === mainFile ? text!.split(/\r?\n/) : fs.readFileSync(path.resolve(file), "utf8").split(/\r?\n/)); }
          catch { cache.set(file, undefined); }
        }
        return cache.get(file);
      };
      const result = lintListing(assembled, {
        ...(rules ? { rules } : {}),
        sourceLines: (file, line) => lines(file)?.[line - 1],
      });
      return jsonResult(
        {
          clean: result.findings.length === 0,
          count: result.findings.length,
          findings: result.findings,
          ...(result.handlers.length > 0 ? { handlers: result.handlers } : {}),
          ...(parsed.cycles ? { blocks: result.blocks } : {}),
        },
        { success: true },
      );
    } catch (error) {
      if (error instanceof ToolError) return toolErrorResult(error);
      return unknownErrorResult(error);
    }
  },
};
