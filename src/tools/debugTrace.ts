/** c64_debug trace and try_run: who touches an address, and what happens when a routine or some frames run. */
import { translateCondition } from "../debugger/condition.js";
import { describeTrace, recordTrace, type TraceAccess, type TraceOptions } from "../debugger/trace.js";
import { runTrial, type TrialOptions } from "../debugger/trial.js";
import { cachedRegisterMetadata } from "../device.js";
import { resolveAddressSymbol } from "../knowledge.js";
import { cpuStateOf, reportCpu } from "./debugStop.js";
import { ToolValidationError } from "./errors.js";
import { ADDRESS_FORMS, parseAddressArg } from "./memory.js";
import { jsonResult } from "./responses.js";
import { addressSchema, booleanSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "./schema.js";
import { assemblyToPrgDetailed } from "./translation/assembler.js";
import { getProgramImage, getSymbolAddress, getViceSymbolNames, getViceSymbols } from "./translation/symbolRegistry.js";
import type { ToolExecutionContext } from "./types.js";

/** Publishes a short JSON schema; the full checks and their messages stay in the parser. */
export function listed<T>(schema: Schema<T>, jsonSchema: Schema<T>["jsonSchema"]): Schema<T> {
  return { jsonSchema, parse: (value, path) => schema.parse(value, path) };
}

const frames = (maximum: number) => listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum })), { type: "integer" });

/** One schema for every operation, so that tools/list describes the address forms once. */
export const sharedAddressSchema = addressSchema({ description: `Address: ${ADDRESS_FORMS}.` });
/** One address, or several separated by commas or in an array; published as the one shared address. */
const addressListSchema: Schema<string> = {
  jsonSchema: sharedAddressSchema.jsonSchema,
  parse: (value, path) => (Array.isArray(value) ? value : typeof value === "string" ? value.split(",").map((part) => part.trim()) : [value])
    .map((entry) => sharedAddressSchema.parse(entry, path)).join(","),
};
export const conditionSchema = listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string", description: "Hit only if true, e.g. A == 0 && @lives > 3; @ reads a byte." });

export const traceArgsSchema = objectSchema({
  description: "Who writes, reads or runs an address (or several: \"a,b\"), by instruction, value, caller and raster cycle; the program runs on.",
  properties: {
    op: literalSchema("trace"),
    address: addressListSchema,
    length: listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: 0x10000 })), { type: "integer", description: "Bytes watched." }),
    access: listed(optionalSchema(stringSchema({ enum: ["store", "load", "execute", "access"] })), { enum: ["store", "load", "execute", "access"] }),
    condition: conditionSchema,
    entry: listed(optionalSchema(addressSchema()), { type: "string", description: "Call this routine first." }),
    frames: frames(3000),
    maxHits: listed(optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: 2000 })), { type: "integer" }),
  },
  required: ["op", "address"],
  additionalProperties: false,
});

export const tryRunArgsSchema = objectSchema({
  description: "Call a routine at address, or without it run the program on; report result, changed memory and faults; then restore.",
  properties: {
    op: literalSchema("try_run"),
    address: listed(optionalSchema(sharedAddressSchema), sharedAddressSchema.jsonSchema),
    regs: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string", description: "A=5 X=$10" }),
    set: listed(optionalSchema(objectSchema({ properties: {}, additionalProperties: true })), { type: "object", description: "Patches: {lives:\"03\",\"loop+2\":\"LDX #8\"}" }),
    frames: frames(1500),
    keep: listed(optionalSchema(booleanSchema()), { type: "boolean", description: "Do not restore." }),
  },
  required: ["op"],
  additionalProperties: false,
});

const MAX_TRACED = 16;

export async function executeTrace(args: unknown, ctx: ToolExecutionContext) {
  const parsed = traceArgsSchema.parse(args) as {
    address: string; length?: number; access?: TraceAccess; condition?: string; entry?: string; frames?: number; maxHits?: number;
  };
  const starts = [...new Set(parsed.address.split(",").map((entry) => parseAddressArg(entry, "$.address")))];
  if (starts.length > MAX_TRACED) throw new ToolValidationError(`trace watches at most ${MAX_TRACED} addresses at once.`, { path: "$.address" });
  const start = starts[0]!;
  const end = start + (parsed.length ?? 1) - 1;
  if (Math.max(...starts) + end - start > 0xffff) throw new ToolValidationError("address + length goes beyond $FFFF.", { path: "$.length" });
  const options: TraceOptions = {
    start, end, ...(starts.length > 1 ? { starts } : {}), access: parsed.access ?? "store", frames: parsed.frames ?? 50, maxHits: parsed.maxHits ?? 200,
    ...(parsed.entry === undefined ? {} : { entry: parseAddressArg(parsed.entry, "$.entry") }),
    ...(parsed.condition === undefined ? {} : { condition: translateCondition(parsed.condition, (name) => getSymbolAddress(name) ?? resolveAddressSymbol(name), "$.condition") }),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  };
  const symbols = getViceSymbols();
  const image = getProgramImage();
  const record = await ctx.client.viceControlCpu(async (client, cpu) => recordTrace(client, cpu, await cachedRegisterMetadata(client, 0), symbols, { ...options, ...(image ? { image } : {}) }));
  const state = await cpuStateOf(ctx);
  return jsonResult(
    { ...describeTrace(record, options, symbols), ...(record.stop ? await reportCpu(ctx, { state }) : { cpu: state.cpu }) },
    { success: true, hits: record.hits.length },
  );
}

const byte = (value: unknown, path: string): number => {
  const number = typeof value === "number" ? value : typeof value === "string" && /^(\$|0x)[0-9a-f]+$/i.test(value) ? parseInt(value.replace(/^(\$|0x)/i, ""), 16)
    : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(number) || number < 0 || number > 255) throw new ToolValidationError(`${path} must be a byte such as 5 or "$05"`, { path });
  return number;
};

/** Hex bytes, or one or more assembly instructions separated by a newline. */
function patchBytes(address: number, text: unknown, path: string): { bytes: Uint8Array; code?: boolean } {
  if (typeof text === "number") return { bytes: Uint8Array.of(byte(text, path)) };
  if (typeof text !== "string" || !text.trim()) throw new ToolValidationError("A patch is hex bytes (\"A9 05\") or an instruction (\"LDX #8\")", { path });
  const hex = text.trim().replace(/^\$/, "").replace(/\s+/g, "");
  if (/^([0-9a-f]{2})+$/i.test(hex)) return { bytes: Uint8Array.from(Buffer.from(hex, "hex")) };
  const names = new Set(text.match(/[A-Za-z_][\w]*/g) ?? []);
  const labels = [...getViceSymbolNames()].filter(([name]) => names.has(name)).map(([name, value]) => `${name} = $${value.toString(16)}`);
  const source = [...labels, `*=$${address.toString(16)}`, ...text.split(/\n/).map((line) => (/^\s/.test(line) || /^\S+:/.test(line) ? line : ` ${line}`))].join("\n");
  return { bytes: assemblyToPrgDetailed(source).prg.slice(2), code: true };
}

export async function executeTryRun(args: unknown, ctx: ToolExecutionContext) {
  const parsed = tryRunArgsSchema.parse(args) as {
    address?: string; regs?: string; set?: Record<string, unknown>; frames?: number; keep?: boolean;
  };
  const registers = new Map<"A" | "X" | "Y" | "P", number>();
  for (const part of parsed.regs?.trim().split(/[\s,]+/) ?? []) {
    const match = /^([AXYP])=(\S+)$/i.exec(part);
    if (!match) throw new ToolValidationError(`"${part}" is not a register value: write regs as "A=5 X=$10", with A, X, Y or P`, { path: "$.regs" });
    registers.set(match[1]!.toUpperCase() as "A" | "X" | "Y" | "P", byte(match[2], "$.regs"));
  }
  const writes = Object.entries(parsed.set ?? {}).map(([where, value]) => {
    const address = parseAddressArg(where, `$.set.${where}`);
    return { address, ...patchBytes(address, value, `$.set.${where}`) };
  });
  const options: TrialOptions = {
    ...(parsed.address === undefined ? {} : { address: parseAddressArg(parsed.address, "$.address") }),
    registers, writes, frames: parsed.frames ?? 50, keep: parsed.keep ?? false, ...(ctx.signal ? { signal: ctx.signal } : {}),
  };
  const symbols = getViceSymbols();
  const image = getProgramImage();
  const report = await ctx.client.viceControlCpu(async (client, cpu) => runTrial(client, cpu, await cachedRegisterMetadata(client, 0), symbols, { ...options, ...(image ? { image } : {}) }));
  const { cpu } = await cpuStateOf(ctx);
  return jsonResult({ ...report, cpu }, { success: true, outcome: report.outcome });
}
