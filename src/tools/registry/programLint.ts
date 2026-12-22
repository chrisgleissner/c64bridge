import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { arraySchema, booleanSchema, literalSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { readHostFile, resolveHostPath } from "../../hostPaths.js";
import { assembleWithDiagnostics } from "../translation/assembler.js";
import { assemblerHostResolvers, refuseFileName } from "../programRunners.js";
import { MANIFEST_FILE } from "../../project/manifest.js";
import { assembleWithTass, projectAbove } from "../../testing/lint/tass.js";
import { LINT_RULES, lintListing, type LintInput, type LintRule } from "../../testing/lint/index.js";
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

interface AssembledForLint {
  /** Undefined when the source did not assemble. */
  input?: LintInput;
  /** Set when it was not the built-in assembler. */
  assembler?: "64tass";
  errors: Array<{ file: string; line: number; message: string }>;
  note: string;
}

const NOT_CHECKED = "The source did not assemble, so no rule ran";

/**
 * Assembles a source for the rules. A file is assembled by 64tass when it belongs to a 64tass project, or when the built-in
 * assembler rejects it and 64tass accepts it; the rules then read the 64tass listing.
 */
async function assembleForLint(text: string, fileName: string | undefined, signal: AbortSignal | undefined): Promise<AssembledForLint> {
  const project = fileName ? projectAbove(fileName) : undefined;
  const kind = project?.manifest.toolchain.kind;
  const withTass = async () => {
    try { return await assembleWithTass(fileName!, project, os.tmpdir(), signal); }
    catch (error) {
      if (signal?.aborted || !(error instanceof ToolError)) throw error;
      return { ok: false as const, errors: [{ file: fileName!, line: 0, message: error.message }] };
    }
  };
  const byProject = kind === "64tass" ? await withTass() : undefined;
  if (byProject?.ok) return { input: byProject.input, assembler: "64tass", errors: [], note: "" };
  if (byProject) return { errors: byProject.errors, note: `${NOT_CHECKED}. The errors are those of 64tass, the assembler of the project; the first one is shown.` };
  const builtin = assembleWithDiagnostics(text, { ...assemblerHostResolvers, ...(fileName ? { fileName } : {}) });
  if (builtin.ok) return { input: builtin, errors: [], note: "" };
  const errors = builtin.diagnostics.filter((d) => d.severity === "error").map(({ file, line, message }) => ({ file, line, message }));
  const other = fileName && (kind === undefined || kind === "builtin") ? await withTass() : undefined;
  if (other?.ok) return { input: other.input, assembler: "64tass", errors: [], note: "" };
  const reach = kind && kind !== "builtin" ? `The project uses ${kind}; lint reads only the syntax of the built-in assembler${kind === "64tass" ? ", because 64tass is not installed" : " and 64tass"}.`
    : fileName ? "lint reads the syntax of the built-in assembler, and of 64tass where that is installed."
      : "lint reads the syntax of the built-in assembler; pass a 64tass source as path.";
  return { errors, note: `${NOT_CHECKED}. ${reach} The first error is shown.` };
}

/** lint reads one main source and what it includes; for a directory the error names the file to pass. */
function refuseDirectory(directory: string): void {
  if (!fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
  const project = projectAbove(path.join(directory, MANIFEST_FILE));
  const main = project?.dir === directory ? `, here ${path.join(directory, project.manifest.entry)}` : "";
  throw new ToolValidationError(`path is a directory: ${directory}. Pass the main source file${main}.`, { path: "$.path" });
}

export const lintOperation: GroupedOperationConfig = {
  op: "lint",
  schema: lintArgsSchema.jsonSchema,
  handler: async (args, ctx) => {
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
      if (parsed.source !== undefined) refuseFileName(parsed.source, "$.source");
      let text = parsed.source;
      let fileName: string | undefined;
      if (parsed.path !== undefined) {
        refuseDirectory(resolveHostPath(parsed.path, { purpose: "write" }));
        fileName = resolveHostPath(parsed.path, { purpose: "read", maxBytes: MAX_LINT_FILE_BYTES });
        text = (await readHostFile(parsed.path, { maxBytes: MAX_LINT_FILE_BYTES })).toString("utf8");
      }
      const assembled = await assembleForLint(text!, fileName, ctx.signal);
      if (!assembled.input) {
        const { errors, note } = assembled;
        const [first] = errors;
        return jsonResult({ checked: false, errors: errors.length, findings: first ? [{ rule: "assembly-error", ...first }] : [], note }, { success: true });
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
      const result = lintListing(assembled.input, {
        ...(rules ? { rules } : {}),
        sourceLines: (file, line) => lines(file)?.[line - 1],
      });
      return jsonResult(
        {
          clean: result.findings.length === 0,
          ...(assembled.assembler ? { assembler: assembled.assembler } : {}),
          count: result.findings.length,
          findings: result.findings,
          ...(result.handlers.length > 0 ? { handlers: result.handlers } : {}),
          ...(parsed.cycles ? { blocks: result.blocks } : {}),
          ...(result.truncated ? { truncated: true } : {}),
        },
        { success: true },
      );
    } catch (error) {
      if (error instanceof ToolError) return toolErrorResult(error);
      return unknownErrorResult(error);
    }
  },
};
