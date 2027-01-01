/**
 * The complete arguments of a tool. The listing that a client sends with every request leaves out rare arguments and
 * operations ("..."), so they are in the resource c64://help/<tool>#<op>, and an argument without a listed type is read
 * as the type that the operation expects.
 */
import { completeSchema } from "./schema.js";
import { textResult } from "./responses.js";
import type { JsonSchema, OperationInputMetadata, ToolDescriptor, ToolRunResult } from "./types.js";
import { LISTING_TEXT } from "./listingText.js";
import { ToolValidationError, toolErrorResult } from "./errors.js";
import { OPERATION_DISCRIMINATOR, unlistedParameters } from "./types.js";

export const HELP_URI_PREFIX = "c64://help/";

const typesOf = (schema: JsonSchema | undefined): string[] => (schema?.type === undefined ? [] : [schema.type].flat().filter((type) => type !== "null"));

export function operationsOf(tool: ToolDescriptor): readonly OperationInputMetadata[] {
  return (tool.inputSchema as { "x-c64bridge-operations"?: readonly OperationInputMetadata[] } | undefined)?.["x-c64bridge-operations"] ?? [];
}

/** ` 1-12` for a number, `, at most 64 entries` for a list, `, at most 64 characters` for a text. */
function limitsText({ minimum, maximum, maxItems, maxLength }: JsonSchema): string {
  if (maxItems !== undefined) return `, at most ${maxItems} entries`;
  if (maxLength !== undefined) return `, at most ${maxLength} characters`;
  if (maximum !== undefined) return minimum === undefined ? ` up to ${maximum}` : ` ${minimum}-${maximum}`;
  return minimum === undefined ? "" : `, ${minimum} or more`;
}

/** `integer 1-12`, `"png" | "gif"`, `array of {path, type}` */
function typeText(listed: JsonSchema): string {
  const schema = completeSchema(listed);
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (alternatives) return alternatives.map(typeText).join(" | ");
  const names = typesOf(schema).map((type) => {
    if (type === "array" && schema.items && !Array.isArray(schema.items)) return `array of ${typeText(schema.items as JsonSchema)}`;
    if (type === "object" && schema.properties && Object.keys(schema.properties).length > 0) {
      const required = new Set(schema.required);
      return `{${Object.entries(schema.properties).map(([name, property]) => `${name}${required.has(name) ? "" : "?"}: ${typeText(property)}`).join(", ")}}`;
    }
    return type;
  });
  return `${names.join(" or ") || "any value"}${limitsText(schema)}`;
}

function operationHelp(tool: ToolDescriptor, { op, description, required, inputSchema }: OperationInputMetadata): string {
  const properties = Object.entries(inputSchema.properties ?? {}).filter(([name]) => name !== OPERATION_DISCRIMINATOR);
  const rows = properties
    .sort(([a], [b]) => Number(required.includes(b)) - Number(required.includes(a)))
    .map(([name, listed]) => {
      const schema = completeSchema(listed);
      const text = LISTING_TEXT[tool.name]?.help?.[name] ?? listed.description ?? schema.description;
      return `- ${name}${required.includes(name) ? " (required)" : ""}: ${typeText(schema)}`
        + `${schema.default === undefined ? "" : `, default ${JSON.stringify(schema.default)}`}${text ? `. ${text}` : ""}`;
    });
  const examples = tool.metadata.examples?.filter((example) => example.arguments?.[OPERATION_DISCRIMINATOR] === op) ?? [];
  const backends = tool.metadata.operationPlatforms?.[op] ?? tool.metadata.platforms;
  return [
    `## ${op}`,
    ...(description ? [description] : []),
    ...(backends ? [`Backends: ${backends.join(", ")}.`] : []),
    rows.length > 0 ? rows.join("\n") : "No arguments.",
    ...examples.map((example) => `Example: ${JSON.stringify(example.arguments)}`),
  ].join("\n");
}

/** The help of a tool as Markdown: one section for each operation, or only the operations that `names` lists with commas. */
export function toolHelp(tool: ToolDescriptor, names?: string): string {
  const operations = operationsOf(tool);
  const chosen = names?.split(",").map((name) => operations.find(({ op }) => op === name.trim()));
  if (chosen && chosen.every((operation) => operation !== undefined)) {
    const start = LISTING_TEXT[tool.name]?.start;
    return [`# ${tool.name}`, ...(start && chosen.some((operation) => start.ops.includes(operation!.op)) ? [start.text] : []), ...chosen.map((operation) => operationHelp(tool, operation!))].join("\n\n");
  }
  return [
    `# ${tool.name}`,
    tool.description,
    ...(operations.length > 0
      ? operations.map((operation) => operationHelp(tool, operation))
      : [typeText(tool.inputSchema ?? { type: "object" })]),
  ].join("\n\n");
}

/** An error about a missing or an unknown argument names the help of the operation, because the listing leaves out rare arguments. */
const ARGUMENT_ERROR = /^(Missing required|Unexpected) property /;

function argumentHelp(tool: ToolDescriptor, op: unknown): string {
  const known = operationsOf(tool).some((operation) => operation.op === op);
  return ` All arguments: ${HELP_URI_PREFIX}${tool.name}${known ? `#${String(op)}` : ""}`;
}

/** One line for each operation; the complete help of a large tool is cut off on its way to the model. */
const overview = (tool: ToolDescriptor, start: string): string => [
  `# ${tool.name}`, start, operationsOf(tool).map(({ op, description }) => `- ${op}: ${(description ?? "").split(/(?<=\.)\s/)[0]}`).join("\n"),
  'The arguments of one: {op:"help", name:"convert_sprites"}',
].join("\n\n");

/** The help of one operation or of the whole tool, for a client that calls `{op: "help"}` instead of reading the resource. */
export function helpCall(tool: ToolDescriptor, args: unknown): ToolRunResult | undefined {
  const operations = operationsOf(tool);
  const { [OPERATION_DISCRIMINATOR]: given, ...others } = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  // Also "help convert_sprites" and "help:convert_sprites".
  const [, op, named] = /^(help)(?:\W+(\w+))?$/.exec(String(given)) ?? [];
  const rest = { named, ...others };
  if (op !== "help" || operations.length === 0 || operations.some((operation) => operation.op === "help")) return undefined;
  const topic = Object.values(rest).find((value) => typeof value === "string" && operations.some((operation) => operation.op === value));
  const start = LISTING_TEXT[tool.name]?.start;
  return textResult(topic || !start ? toolHelp(tool, topic as string | undefined) : overview(tool, start.text));
}

/** Names that the operations of one tool use for the same thing. A name that the operation lacks is read as its counterpart. */
const COUNTERPARTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  c64_graphics: { inputPath: "imagePath", imagePath: "inputPath", mode: "format", format: "mode" },
};

/** What true and false mean for an argument that takes a text. */
const YES_OR_NO: Readonly<Record<string, Readonly<Record<string, string>>>> = { dither: { true: "diffusion", false: "none" }, anim: { true: "@8fps" } };

export function readCounterparts(tool: ToolDescriptor, args: unknown): unknown {
  const names = COUNTERPARTS[tool.name];
  if (!names || typeof args !== "object" || args === null || Array.isArray(args)) return args;
  const properties = operationsOf(tool).find((operation) => operation.op === (args as Record<string, unknown>)[OPERATION_DISCRIMINATOR])?.inputSchema.properties;
  if (!properties) return args;
  return Object.fromEntries(Object.entries(args).map(([name, given]) => {
    const value = (name === "mode" || name === "format") && given === "multicolour" ? "multicolor" : YES_OR_NO[name]?.[String(given)] ?? given;
    const other = names[name];
    if (other === undefined || name in properties || !(other in properties) || other in args) return [name, value];
    const allowed = properties[other]!.enum;
    return [allowed === undefined || allowed.includes(value as never) ? other : name, value];
  }));
}

/** Runs a call and adds the address of the help to an error about its arguments. */
export async function withArgumentHelp(tool: ToolDescriptor, op: unknown, call: () => Promise<ToolRunResult>, args?: unknown): Promise<ToolRunResult> {
  // A call without arguments, or with "help" as one, asks what the operation needs.
  const values = Object.entries((args ?? {}) as Record<string, unknown>).filter(([name]) => name !== OPERATION_DISCRIMINATOR).map(([, value]) => value);
  const asked = operationsOf(tool).some((operation) => operation.op === op) && values.every((value) => value === "" || value === "help");
  let result: ToolRunResult;
  try { result = await call(); }
  catch (error) {
    // An error about a known op itself says that it does not run here; its arguments do not matter then.
    const refused = error instanceof ToolValidationError && error.path === "$.op";
    if (!(error instanceof ToolValidationError) || !((asked && !refused) || ARGUMENT_ERROR.test(error.message))) throw error;
    result = toolErrorResult(error);
  }
  const [first, ...rest] = result.content;
  // Help answers a wrong call only; a fault of the device or a refusal by the backend stays as it is.
  const fault = (result.metadata?.error ?? {}) as { kind?: string; path?: string };
  if (asked && result.isError && fault.kind === "validation" && fault.path !== "$.op" && first?.type === "text") return { ...result, content: [{ ...first, text: `${first.text}\n\n${toolHelp(tool, String(op))}` }, ...rest] };
  if (!result.isError || first?.type !== "text" || !ARGUMENT_ERROR.test(first.text)) return result;
  return { ...result, content: [{ ...first, text: `${first.text}${argumentHelp(tool, op)}` }, ...rest] };
}

/** Whether a value read from JSON has one of the types. */
function hasType(value: unknown, types: readonly string[]): boolean {
  if (Array.isArray(value)) return types.includes("array");
  if (typeof value === "number") return types.includes("number") || (types.includes("integer") && Number.isInteger(value));
  if (typeof value === "boolean") return types.includes("boolean");
  return typeof value === "object" && value !== null && types.includes("object");
}

/** Some clients send an argument without a listed type as text, so `"3"` or `"{...}"` is read as the number or object that the operation expects. */
export function readUnlistedArguments(tool: ToolDescriptor, args: unknown): unknown {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
  const op = (args as Record<string, unknown>)[OPERATION_DISCRIMINATOR];
  const properties = operationsOf(tool).find((operation) => operation.op === op)?.inputSchema.properties;
  if (!properties) return args;
  const unlisted = unlistedParameters(tool.inputSchema, tool.name);
  const read = Object.entries(args).map(([name, value]) => {
    const types = Object.keys(properties).includes(name) ? typesOf(properties[name]) : [];
    if (typeof value !== "string" || !unlisted.has(name) || types.length === 0 || types.includes("string")) return [name, value];
    try {
      const parsed: unknown = JSON.parse(value);
      return [name, hasType(parsed, types) ? parsed : value];
    } catch { return [name, value]; }
  });
  return Object.fromEntries(read);
}
