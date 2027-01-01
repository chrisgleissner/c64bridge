/**
 * Arguments, confined host input and output, engines and error mapping shared by the SIDSource operations of
 * `c64_sound` and `c64_sidsource`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import YAML, { isMap, isSeq, parseDocument, type YAMLMap } from "yaml";
import { classifyError, parseSidSource, SIDSOURCE_ASSEMBLERS, SIDSOURCE_SYMBOL_FORMATS, MUSIC_STYLES, type ConvertResult, type SidSourceReadOptions } from "sidsource";
import { createLibsidplayfpEngine, type SidEmulation, type SidEngine, type TraceRequest, type RenderRequest } from "sidsource/engine";
import { detectFormat, findFormat, formatDefinitions, type FormatDefinition } from "sidsource/export";
import { formatSidSource } from "sidsource/format";
import { SidSourceTransformError } from "sidsource/transform";
import { defaultHostOutputDir, inputReplacedBy, readHostFile, resolveHostChildPath, resolveHostPath } from "../hostPaths.js";
import { hostSidSourceReadOptions, hostSidSourceReadOptionsFor } from "../sidsourceHost.js";
import { getPlatformStatus } from "../platform.js";
import { convertOnGrid } from "./sidsourceGrid.js";
import { NOTE_PATTERN, resolveSidSystem } from "./audio.js";
import { existsError, storeArtifact, type Artifact } from "./hostOutput.js";
import { cancelledResult, type ToolExecutionContext, type ToolRunResult } from "./types.js";
import {
  addressNumberSchema, arraySchema, booleanSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema, type Schema,
} from "./schema.js";
import { ToolError, ToolExecutionError, ToolValidationError, toolErrorResult } from "./errors.js";
import { writeSessionArtifact } from "../runArtifacts.js";
import { jsonResult } from "./responses.js";
import type { ToolEffect } from "./access.js";
import type { GroupedOperationConfig } from "./registry/utils.js";

// Argument values after schema parsing; every property is optional unless the operation lists it as required.
export type Args = {
  sidsource?: string | Record<string, unknown>; inputPath?: string; comparePath?: string; outputPath?: string; outputDir?: string;
  overwrite?: boolean; includeScore?: boolean; configure?: boolean; from?: string; to?: string; strict?: boolean; verify?: boolean; song?: number;
  voices?: number; system?: "PAL" | "NTSC"; model?: "6581" | "8580"; durationSeconds?: number; loop?: boolean;
  output?: "prg" | "sid" | "game"; origin?: number; dataOrigin?: number; zeroPage?: number; symbols?: readonly string[]; assembler?: string; relocation?: boolean; maxCycles?: number;
  name?: string; licence?: string; author?: string; fields?: Record<string, unknown>; durations?: string; includeOriginal?: boolean; rightsPermitted?: boolean;
  forDevice?: boolean; action?: string; semitones?: number; bpm?: number; factor?: number; order?: readonly string[];
  grid?: number; seed?: number; maxShift?: number; scope?: { voices?: string[]; sections?: string[] }; sids?: number;
  budgetCycles?: number; budgetBytes?: number; allowChanges?: boolean; level?: "T0" | "T1" | "A0" | "A1"; ladder?: boolean; audible?: boolean;
  songlengthsPath?: string; stilPath?: string; hvscDir?: string; hvscPath?: string; sidIdPath?: string; style?: string;
  profile?: string; root?: string; cycleBudget?: number; bars?: number; voice?: number; target?: number; bass?: number;
  drums?: number; section?: string; after?: string; at?: number; harmony?: "arp" | "line"; instrument?: string; driverPath?: string; sfxPreset?: string; effect?: number;
};
export type ArgName = keyof Args;

const text = (extra: { enum?: readonly string[]; description?: string; pattern?: RegExp } = {}) => optionalSchema(stringSchema({ minLength: 1, ...extra }));
const flag = (description?: string) => optionalSchema(booleanSchema(description ? { description } : {}));
const int = (minimum: number, maximum?: number, description?: string) => optionalSchema(numberSchema({
  integer: true, minimum, ...(maximum === undefined ? {} : { maximum }), ...(description ? { description } : {}),
}));
const address = (minimum: number, maximum: number, description?: string) => optionalSchema(addressNumberSchema({
  minimum, maximum, ...(description ? { description } : {}),
}));
const num = (description?: string) => optionalSchema(numberSchema(description ? { description } : {}));

const scoreSchema: Schema<string | Record<string, unknown> | undefined> = {
  jsonSchema: { description: "Inline score (text or object).", type: ["string", "object"] },
  parse(value, path) {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    throw new ToolValidationError("Expected SIDSOURCE string or object", { path: path ?? "$" });
  },
};

export const PROPERTIES: { [K in ArgName]-?: Schema<unknown> } = {
  sidsource: scoreSchema,
  inputPath: text({ description: "Host input file." }),
  comparePath: text({ description: "Second file." }),
  outputPath: text(),
  outputDir: text(),
  overwrite: flag("Replace existing files."),
  includeScore: flag(),
  configure: flag("Set up SID playback."),
  from: text(),
  to: text(),
  strict: flag("Write nothing if content is lost."),
  verify: flag(),
  song: int(0, 256),
  voices: int(1, 24),
  system: text({ enum: ["PAL", "NTSC"] }),
  model: text({ enum: ["6581", "8580"] }),
  durationSeconds: optionalSchema(numberSchema({ minimum: 0.5, maximum: 600 })),
  loop: flag(),
  output: text({ enum: ["prg", "sid", "game"] }),
  origin: address(0, 0xffff, "Game build address."),
  dataOrigin: address(0, 0xffff),
  zeroPage: address(2, 0xfb),
  symbols: optionalSchema(arraySchema(stringSchema({ enum: [...SIDSOURCE_SYMBOL_FORMATS] }))),
  assembler: text({ enum: [...SIDSOURCE_ASSEMBLERS], description: "Also write a source include." }),
  relocation: flag("Also write a relocation table."),
  maxCycles: int(1, undefined, "Limit per play call."),
  name: text(),
  licence: text(),
  author: text(),
  fields: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })),
  durations: text(),
  includeOriginal: flag(),
  rightsPermitted: flag("You may redistribute the original."),
  forDevice: flag("Use the machine's clock and SID model, not its SID count."),
  action: text(),
  semitones: int(-96, 96),
  bpm: num(),
  factor: num(),
  order: optionalSchema(arraySchema(stringSchema({ minLength: 1 }), { minItems: 1 })),
  grid: num("Note grid in beats; imports find it."),
  seed: int(0, 0xffffffff, "Random seed (compose: 65)."),
  maxShift: num(),
  scope: optionalSchema(objectSchema({
    properties: {
      voices: optionalSchema(arraySchema(stringSchema({ minLength: 1 }))),
      sections: optionalSchema(arraySchema(stringSchema({ minLength: 1 }))),
    },
  })),
  sids: int(1, 8),
  budgetCycles: int(1),
  budgetBytes: int(1),
  allowChanges: flag("Allow lossy steps."),
  level: text({ enum: ["T0", "T1", "A0", "A1"] }),
  ladder: flag(),
  audible: flag("Judge by what is heard, samples included."),
  songlengthsPath: text(),
  stilPath: text(),
  hvscDir: text(),
  hvscPath: text(),
  sidIdPath: text({ description: "sidid.cfg" }),
  style: optionalSchema(stringSchema({ enum: Object.keys(MUSIC_STYLES), default: "chiptune" }), "chiptune"),
  profile: text({ description: "e.g. funk-vc-dorian" }),
  root: text({ pattern: NOTE_PATTERN, description: "Tonic and lead register." }),
  cycleBudget: int(1),
  bars: int(1, 1024),
  voice: int(1, 24),
  sfxPreset: text({ description: "shot, explosion, pickup, jump, hit, power_up, menu_blip, game_over" }),
  effect: int(0, 31, "Effect index."),
  target: int(1, 24),
  bass: int(1, 24),
  drums: int(1, 24),
  section: text(),
  after: text(),
  at: int(1),
  harmony: text({ enum: ["arp", "line"] }),
  instrument: text(),
  driverPath: text({ description: "sf2 or ct driver: a song or player." }),
};

/* ------------------------------------------------------------------------------------------------ host input/output */

export interface Input {
  bytes: Buffer; name: string; stem: string; file?: string; read: SidSourceReadOptions;
  /** The host files read so far: `file`, and the libraries and samples of a parsed score. No output may replace one. */
  reads: Set<string>;
  /** What the caller should know about how the score was read. */
  notes?: string[];
}

/** The input of an operation: the host file `inputPath`, or the inline score `sidsource`. Exactly one is required. */
export async function readInput(args: Args): Promise<Input> {
  const input = await readScoreInput(args);
  // Models write the argument `loop` into the score. At the top level it has one meaning, so it counts as the argument.
  const line = /^loop:[ \t]*(true|false)[ \t]*\r?\n/m;
  const loop = /\.(?:ya?ml|sidsource)$/i.test(input.name) ? line.exec(scoreText(input)) : null;
  if (loop) {
    args.loop ??= loop[1] === "true";
    input.bytes = Buffer.from(scoreText(input).replace(line, ""), "utf8");
  }
  if (/\.(?:ya?ml|sidsource)$/i.test(input.name)) understand(input);
  return input;
}

/** What models write beside the format and what can mean one thing only: a `key`, which the notes give anyway, and a SID without its defaults. */
function understand(input: Input): void {
  const text = scoreText(input);
  const key = /^key:[^\n]*\n/m;
  let score = text.replace(key, "");
  const ignored = score === text ? [] : ["key is ignored: the notes give it"];
  if (/^sids:/m.test(score)) {
    const document = parseDocument(score);
    const sids = document.get("sids");
    let changed = false;
    const set = (sid: YAMLMap, name: string, value: unknown) => { sid.set(name, value); changed = true; };
    if (document.errors.length === 0 && isSeq(sids)) sids.items.forEach((sid, index) => {
      if (!isMap(sid)) return;
      if (typeof sid.get("model") === "number") set(sid, "model", String(sid.get("model")));
      if (!sid.has("id")) set(sid, "id", index + 1);
      if (!sid.has("address") && index === 0) set(sid, "address", "$D400");
    });
    if (changed) score = document.toString();
  }
  if (score === text) return;
  input.bytes = Buffer.from(score, "utf8");
  input.notes = ignored;
}

async function readScoreInput(args: Args): Promise<Input> {
  if ((args.inputPath === undefined) === (args.sidsource === undefined)) {
    throw new ToolValidationError("Provide exactly one of inputPath and sidsource", { path: "$.inputPath" });
  }
  if (args.inputPath === undefined) {
    const source = typeof args.sidsource === "string" ? args.sidsource : JSON.stringify(args.sidsource);
    const reads = new Set<string>();
    return { bytes: Buffer.from(source, "utf8"), name: "score.yaml", stem: "score", read: hostSidSourceReadOptionsFor(undefined, reads), reads };
  }
  return readFileInput(args.inputPath);
}

export async function readFileInput(inputPath: string): Promise<Input> {
  const file = resolveHostPath(inputPath, { purpose: "read" });
  let bytes: Buffer;
  try {
    bytes = await readHostFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ToolValidationError(`Host file not found: ${file}`, { path: file });
    throw error;
  }
  const name = basename(file);
  const stem = basename(name, extname(name)).replace(/\.(?:sidsource|sidwave)$/i, "");
  // Libraries of a score's `imports` are resolved next to the score and may not leave its directory.
  const reads = new Set([file]);
  return { bytes, name, stem, file, read: hostSidSourceReadOptionsFor(file, reads), reads };
}

export const scoreText = (input: Input) => input.bytes.toString("utf8");
export const parseScore = (input: Input) => parseSidSource(scoreText(input), input.read);
export const isSid = (bytes: Uint8Array) => bytes.length >= 4 && /^[PR]SID$/.test(String.fromCharCode(...bytes.subarray(0, 4)));

export { existsError, type Artifact };

/** Refuses to replace a file that the operation read, also with `overwrite`. */
export function refuseInputs(paths: readonly string[], inputs: Iterable<string | undefined>, argument: string): void {
  const input = inputReplacedBy(paths, inputs);
  if (input !== undefined) throw new ToolValidationError(`The output file is an input file: ${input}`, { path: argument });
}

/**
 * Resolves and checks an output file before any long work starts. Without `outputPath` the file gets a new name in
 * `directory`, by default the artifacts directory. An existing file is replaced only with `overwrite`, and a file in
 * `protect` never; the sets are read again before the write, because a score names its libraries and samples when it is parsed.
 */
export function planOutput(args: Args, defaultStem: string, extension: string, protect: ReadonlyArray<ReadonlySet<string> | undefined> = [], directory?: string) {
  const path = args.outputPath !== undefined
    ? resolveHostPath(args.outputPath, { purpose: "write" })
    : resolveHostChildPath(directory ?? defaultHostOutputDir("artifacts", "sidsource"), `${defaultStem}-${randomUUID().slice(0, 8)}${extension}`);
  const checkInputs = () => protect.forEach((inputs) => refuseInputs([path], inputs ?? [], "$.outputPath"));
  checkInputs();
  if (args.overwrite !== true && existsSync(path)) throw existsError(path, "$.outputPath");
  return {
    path,
    write: async (content: Uint8Array | string, ctx: ToolExecutionContext) => {
      checkInputs();
      return writeArtifact(path, content, args.overwrite === true, ctx);
    },
  };
}

export async function writeArtifact(path: string, content: Uint8Array | string, overwrite: boolean, ctx: ToolExecutionContext): Promise<Artifact> {
  await cancellationPoint(ctx);
  return storeArtifact(path, content, overwrite);
}

/**
 * Writes a set of files that belong together. A cancellation stops the call before the first file; after that the set
 * is completed. A function as content is evaluated when its file is written.
 */
export async function writeArtifacts(
  files: ReadonlyArray<{ path: string; content: Uint8Array | string | (() => Uint8Array) }>, overwrite: boolean, ctx: ToolExecutionContext,
): Promise<Artifact[]> {
  await cancellationPoint(ctx);
  const written: Artifact[] = [];
  for (const { path, content } of files) written.push(await storeArtifact(path, typeof content === "function" ? content() : content, overwrite));
  return written;
}

/**
 * Writes a score produced by an operation and returns the artifact, with the text when `includeScore` is set. A score
 * with `imports` is written next to its input file by default, because the library paths are relative to the score. It may
 * replace that file, which is an edit in place, but none of its libraries and samples.
 */
export async function writeScore(args: Args, input: Pick<Input, "stem" | "file"> & Partial<Pick<Input, "reads">>, suffix: string, score: string, ctx: ToolExecutionContext) {
  const directory = input.file !== undefined && record(YAML.parse(score)).imports !== undefined ? dirname(input.file) : undefined;
  const others = new Set([...(input.reads ?? [])].filter((file) => file !== input.file));
  const artifact = await planOutput(args, `${input.stem}-${suffix}`, ".sidsource.yaml", [others], directory).write(score, ctx);
  return { ...artifact, ...(args.includeScore ? { sidsource: score } : {}) };
}

export const documentText = (score: unknown) => formatSidSource(YAML.stringify(score));

/**
 * Runs before anything is written: reads a cancellation that arrived while synchronous library work blocked the event
 * loop. That work itself runs to its end.
 */
async function cancellationPoint(ctx: ToolExecutionContext): Promise<void> {
  if (!ctx.signal) return;
  // The timer starts a new turn of the event loop, whose input phase runs before the immediate.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setImmediate(resolve));
  ctx.signal.throwIfAborted();
}

/* ------------------------------------------------------------------------------------------------ approximations */

const RECOVERED = "Experimental recovery from register writes: an approximate score with a verdict.";
/**
 * Importers that read a file only in part, beyond the losses they count. The library itself marks only the formats it
 * recovers from register writes.
 */
const PARTIAL_IMPORTS: Readonly<Record<string, string>> = {
  abc: "ABC import is approximate: ornaments, chord symbols and voice overlays are omitted.",
  jch: "JCH import is approximate: the filter, most commands and per-voice looping are not imported.",
  sf2: "SID Factory II import (drivers 11 to 16) is approximate: playback differs from the original driver.",
  cheesecutter: "CheeseCutter import is approximate: playback differs from the original player.",
};

/** Formats whose export embeds a driver file of the user, given to `convert` as `driverPath`. */
export const DRIVER_EXPORTS: ReadonlySet<string> = new Set(["sf2", "cheesecutter"]);

/** The label of a conversion that is approximate by nature, by its source format. */
export function approximation(from: string): { approximate?: true; approximateNote?: string } {
  const note = PARTIAL_IMPORTS[from] ?? (findFormat(from)?.readIsApproximate ? RECOVERED : undefined);
  return note === undefined ? {} : { approximate: true, approximateNote: note };
}

/* ------------------------------------------------------------------------------------------------ engine and device */

/**
 * libsidplayfp engines bound to the call: every render and trace gets the cancellation signal and reports progress as
 * 100 units per engine pass.
 */
export function engineFactory(ctx: ToolExecutionContext): (emulation: SidEmulation) => SidEngine {
  let passes = 0;
  let reported = -1;
  const control = <T extends RenderRequest | TraceRequest>(request: T, emulation: SidEmulation): T => {
    const pass = passes++;
    return {
      ...request,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onProgress: (fraction: number) => {
        const completed = pass * 100 + Math.floor(fraction * 20) * 5;
        if (completed > reported) {
          reported = completed;
          ctx.reportProgress?.(completed, undefined, `${emulation} pass ${pass + 1}`);
        }
        request.onProgress?.(fraction);
      },
    };
  };
  return (emulation) => {
    // The engine is an optional peer of sidsource that c64bridge installs, so it is resolved from here.
    const engine = createLibsidplayfpEngine({ emulation, importModule: () => import("libsidplayfp-wasm") });
    return {
      id: engine.id,
      get version() { return engine.version; },
      render: (request) => engine.render(control(request, emulation)),
      trace: (request) => engine.trace(control(request, emulation)),
    };
  };
}

export const backendOf = (ctx: ToolExecutionContext) => ctx.platform?.id ?? getPlatformStatus().id;
export const record = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});

/**
 * Model of the SID at $D400 on Ultimate hardware, when a fitted socket chip is the only decoder mapped there.
 * An UltiSID at $D400 has no single model, so the answer is undefined.
 */
async function primarySidModel(ctx: ToolExecutionContext): Promise<"6581" | "8580" | undefined> {
  const settings = async (category: string) => {
    const reply = record(await ctx.client.configGet(category));
    const values = record(reply[category] ?? reply);
    return (name: string) => String(record(values[name]).current ?? values[name] ?? "");
  };
  try {
    const address = await settings("SID Addressing");
    if ([1, 2].some((n) => address(`UltiSID ${n} Address`).toUpperCase() === "$D400")) return undefined;
    const sockets = await settings("SID Sockets Configuration");
    const models = [1, 2]
      .filter((n) => address(`SID Socket ${n} Address`).toUpperCase() === "$D400" && sockets(`SID Socket ${n}`) === "Enabled")
      .map((n) => sockets(`SID Detected Socket ${n}`).trim());
    return models.length === 1 && (models[0] === "6581" || models[0] === "8580") ? models[0] : undefined;
  } catch {
    return undefined;
  }
}

export async function deviceFacts(ctx: ToolExecutionContext) {
  const backend = backendOf(ctx);
  const { system, source } = await resolveSidSystem(ctx, undefined);
  const model = backend === "vice" ? undefined : await primarySidModel(ctx);
  return { backend, system, systemSource: source, ...(model ? { sidModel: model } : {}) };
}

/* ------------------------------------------------------------------------------------------------ operations */

/**
 * The input format of an operation: `from` when given, SIDSource for an inline score, else detected from the content and
 * the file name. A PRG has no header, so its extension decides.
 */
export function detectInput(input: Input, from?: string): { format: FormatDefinition; by: string; confidence: number; warnings: string[] } {
  const readable = formatDefinitions().filter((format) => format.read !== undefined).map((format) => format.id).concat("prg");
  const chosen = (id: string, by: string, confidence: number, warnings: string[] = []) => {
    const format = findFormat(id)!;
    if (!readable.includes(format.id)) {
      throw new ToolValidationError(`${input.name} is ${format.name}, which can be written but not read`, { path: "$.inputPath", details: { allowed: readable } });
    }
    return { format, by, confidence, warnings };
  };
  if (from !== undefined) {
    if (!findFormat(from)) throw new ToolValidationError(`Unknown format "${from}"`, { path: "$.from", details: { allowed: readable } });
    return chosen(from, "from", 1);
  }
  if (input.file === undefined) return chosen("sidsource", "inline score", 1);
  const detection = detectFormat(input.bytes, input.name);
  if (detection.best) return chosen(detection.best.id, detection.best.by, detection.best.confidence, detection.warnings);
  if (detection.candidates.length === 1 && detection.candidates[0]!.id === "prg") return chosen("prg", "extension", 0.5);
  const hint = /\.(d64|d71|d81|g64)$/i.test(input.name) ? " A disk image is mounted with c64_disk."
    : /\.crt$/i.test(input.name) ? " A cartridge starts with c64_program op run_crt." : "";
  const candidates = detection.candidates.map((candidate) => `${candidate.id} (${candidate.confidence})`).join(", ");
  throw new ToolValidationError(
    candidates ? `Cannot tell the format of ${input.name}; it could be ${candidates}. Pass from.${hint}`
      : `${input.name} is not a supported music file: neither its content nor its extension matches a format.${hint}`,
    { path: "$.inputPath", details: { allowed: readable } },
  );
}

/** The input of an operation as a SIDSource score; an input in another format is converted first. */
export async function scoreOf(input: Input, args: Args, ctx: ToolExecutionContext) {
  const { format } = detectInput(input, args.from);
  if (format.id === "sidsource") return { text: scoreText(input), document: parseScore(input), converted: undefined };
  if (format.read === undefined) throw new ToolValidationError(`${format.name} holds no score to read`, { path: "$.inputPath" });
  const converted = await convertOnGrid(input.bytes, format.id, {
    inputName: input.name, to: "sidsource", from: format.id, song: args.song || undefined, seconds: args.durationSeconds,
    readOptions: input.read, createEngine: engineFactory(ctx), signal: ctx.signal,
  });
  ctx.signal?.throwIfAborted();
  const text = Buffer.from(converted.output).toString("utf8");
  return { text, document: parseSidSource(text, hostSidSourceReadOptions), converted };
}

/** Conversion losses, the worst first, cut to `limit` entries. */
export function lossReport(losses: ConvertResult["losses"], limit: number) {
  const rank = { lost: 0, approx: 1, info: 2 };
  const shown = capped([...losses].sort((a, b) => rank[a.severity] - rank[b.severity]), limit);
  return { losses: shown.items, omitted: shown.omitted, total: losses.length };
}

export const capped = <T>(items: readonly T[], limit: number) => (items.length > limit
  ? { items: items.slice(0, limit), omitted: items.length - limit }
  : { items, omitted: 0 });

/** The data of a result together with shorter forms of some of its keys for the text (ResultWireText.shown). */
export class ShortenedResult {
  constructor(readonly data: Record<string, unknown>, readonly shown: Record<string, unknown>) {}
}

/** A shortened result whose text names a file with all data as JSON; without a place for the file the text has all data. */
export function shortenedWithFile(name: string, data: Record<string, unknown>, shown: Record<string, unknown>): ShortenedResult {
  let file: string;
  try { file = writeSessionArtifact(`${name}.json`, JSON.stringify(data, null, 1)); }
  catch { return new ShortenedResult(data, {}); }
  return new ShortenedResult({ ...data, completeFile: file }, shown);
}

type Run = (args: Args, ctx: ToolExecutionContext) => Promise<Record<string, unknown> | ShortenedResult>;

export function required(args: Args, name: ArgName, message = "Missing required property for this operation or action"): NonNullable<Args[ArgName]> {
  const value = args[name];
  if (value === undefined) throw new ToolValidationError(message, { path: `$.${name}` });
  return value;
}

export function failure(ctx: ToolExecutionContext, error: unknown): ToolRunResult {
  if (ctx.signal?.aborted) return cancelledResult();
  if (error instanceof ToolError) return toolErrorResult(error);
  if (error instanceof SidSourceTransformError) {
    return toolErrorResult(new ToolValidationError(error.message, { details: { code: error.code } }));
  }
  const { category, message, details } = classifyError(error);
  if (category === "aborted") return cancelledResult();
  if (category === "usage" || category === "input" || category === "validation") {
    return toolErrorResult(new ToolValidationError(message, { path: typeof details.path === "string" ? details.path : undefined, details }));
  }
  return toolErrorResult(new ToolExecutionError(message, { code: category, details }));
}

export interface Definition { op: string; effect: ToolEffect; description: string; required?: ArgName[]; optional?: ArgName[]; run: Run }

export const SCORE: ArgName[] = ["sidsource", "inputPath"];
export const SCORE_OUT: ArgName[] = [...SCORE, "outputPath", "overwrite", "includeScore"];

export function operation({ op, description, required: requiredNames = [], optional = [], run }: Definition): GroupedOperationConfig {
  const properties: Record<string, Schema<unknown>> = { op: literalSchema(op) };
  for (const name of [...requiredNames, ...optional]) properties[name] = PROPERTIES[name];
  const schema = objectSchema<Record<string, unknown>>({
    description,
    properties,
    required: ["op", ...requiredNames],
  });
  return {
    op,
    schema: schema.jsonSchema,
    handler: async (rawArgs, ctx) => {
      try {
        const args = schema.parse(rawArgs) as Args;
        if (ctx.signal?.aborted) return cancelledResult();
        const data = await run(args, ctx);
        return data instanceof ShortenedResult
          ? jsonResult(data.data, { success: true }, { shown: data.shown })
          : jsonResult(data, { success: true });
      } catch (error) {
        return failure(ctx, error);
      }
    },
  };
}
