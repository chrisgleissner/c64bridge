/**
 * From a source to a program, for every operation that takes assembly source. The built-in assembler needs no installation and
 * comes first. 64tass, where it is installed, takes over what the built-in one lacks, and a source that names it in a comment.
 * A program that comes back as "ok" is the one that the author wrote: a mistake that 64tass accepts stays an error, or becomes a
 * warning where the source needs 64tass.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chooseOptions, missingStart, NO_BYTES, TOO_FAR } from "../project/adapters/tassAttempts.js";
import { lineReader } from "../project/adapters/tass64.js";
import { namedTassOptions, notUsed, tassFlags, type NamedTassOptions, type TassOptions } from "../project/adapters/tassOptions.js";
import { assembleWithTass, projectAbove, type TassResult, type TassSource } from "../testing/lint/tass.js";
import { ToolError, ToolExecutionError } from "./errors.js";
import { assemblerHostResolvers } from "./programRunners.js";
import { assembleWithDiagnostics, lacksFeature, prgEntryAddress, type AssembledSource, type AssemblyDiagnostic } from "./translation/assembler.js";

type TassSuccess = Extract<TassResult, { ok: true }>;

/** One entry for a mistake that several lines share; numbers in a message (the distance of a branch) make no difference. */
function mergeAlike(diagnostics: readonly AssemblyDiagnostic[]): AssemblyDiagnostic[] {
  const groups = new Map<string, AssemblyDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.severity} ${TOO_FAR.test(diagnostic.message) ? "branch" : diagnostic.message}`;
    groups.set(key, [...(groups.get(key) ?? []), diagnostic]);
  }
  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0]!;
    const lines = group.slice(0, 10).map(({ file, line }) => (file === group[0]!.file ? `${line}` : `${path.basename(file)}:${line}`));
    return { ...group[0]!, message: `${group[0]!.message} (lines ${lines.join(", ")}${group.length > 10 ? ", ..." : ""})` };
  });
}

/** The program that the user built from this source, beside it. */
function builtBefore(fileName: string | undefined): Buffer | undefined {
  if (fileName === undefined) return undefined;
  try { return fs.readFileSync(`${fileName.slice(0, -path.extname(fileName).length || undefined)}.prg`); } catch { return undefined; }
}

interface TassOutcome { readonly result: TassResult; readonly note: string }

/** Options of the command in the comment that were not taken over, for the end of a note. */
const leftOut = (named: NamedTassOptions | undefined): string => (named?.unused ? ` ${notUsed(named.unused)}` : "");

async function withTass(source: TassSource, text: string, named: NamedTassOptions | undefined, signal: AbortSignal | undefined): Promise<TassOutcome | undefined> {
  const { search, unused: _, ...own } = named ?? {};
  const run = async (options: TassOptions = {}) => {
    const result = await assembleWithTass({ ...source, options, ...(search ? { search } : {}) }, os.tmpdir(), signal);
    return result ?? { ok: false as const, errors: [], final: true, isMissing: true };
  };
  // The call of the author has its options, and a project has those of its manifest.
  const { result, options, why } = source.project || named
    ? { result: await run(named && { ...own, caseSensitive: own.caseSensitive === true }), options: named ?? {}, why: "" }
    : await chooseOptions(run, builtBefore(source.text === undefined ? source.file : undefined));
  if ("isMissing" in result) return undefined;
  if (!result.ok) return { result, note: result.unusable === undefined ? `The errors are those of 64tass.${leftOut(named)}` : "" };
  const noStart = source.project ? undefined : missingStart(text, result.prg);
  if (noStart) return { result: { ok: false, errors: [{ file: source.file, line: 0, message: noStart }] }, note: "" };
  return { result, note: `Assembled with 64tass${source.project ? "" : tassFlags(options)}${why}.${leftOut(named)}` };
}

/** The address for SYS: the target of a BASIC line at $0801, else the first instruction, else the load address. */
function entryOf({ prg, listing }: TassSuccess): number {
  const load = prg[0]! | (prg[1]! << 8);
  const entry = prgEntryAddress(prg);
  if (entry !== load) return entry;
  return listing.find(({ cycles, address }) => cycles !== undefined && address >= load && address < load + prg.length - 2)?.address ?? load;
}

function asSource({ result, note }: TassOutcome, lineOf: (file: string, line: number) => string): AssembledSource {
  const diagnostics = (problems: ReadonlyArray<{ file: string; line: number; message: string }>, severity: "error" | "warning") =>
    mergeAlike(problems.map(({ file, line, message }) => ({ severity, file, line, message, text: lineOf(file, line) })));
  const common = { assembler: "64tass" as const, segments: [], truncated: false, ...(note ? { note } : {}) };
  if (!result.ok) return { ...common, ok: false, diagnostics: diagnostics(result.errors, "error"), listing: [] };
  return {
    ...common, ok: true, prg: result.prg, entryAddress: entryOf(result), symbols: result.symbols, listing: result.listing,
    diagnostics: diagnostics(result.warnings, "warning"),
  };
}

/**
 * Whether the errors of the built-in assembler contain one about the source itself that 64tass accepts in silence: output over other
 * output or beyond the memory, and an unknown instruction for which 64tass wrote nothing, because it takes the word for a label.
 */
function isMistaken({ diagnostics }: AssembledSource, { listing }: TassSuccess): boolean {
  const writes = new Set(listing.filter(({ byteCount }) => byteCount > 0).map(({ file, line }) => `${path.resolve(file)}:${line}`));
  return diagnostics.some(({ severity, message, file, line }) => {
    if (severity !== "error") return false;
    if (/^Overlapping output|^Output passes \$FFFF/.test(message)) return true;
    if (!/^Unknown instruction|alone in column 0/.test(message) || writes.has(`${path.resolve(file)}:${line}`)) return false;
    // In column 0 a name of more than four characters is a label, as 64tass takes it; a mistyped instruction is shorter.
    const label = /^Unknown instruction "(\w+)".*alone in column 0/.exec(message)?.[1];
    return label === undefined || (label.length <= 4 && !label.includes("_"));
  });
}

/** Warnings that can mean another program than the author wants: all of 64tass, and of the built-in assembler those about the order of operators. */
export const doubts = ({ assembler, diagnostics }: Pick<AssembledSource, "assembler" | "diagnostics">): AssemblyDiagnostic[] => diagnostics
  .filter(({ severity, message }) => severity === "warning" && (assembler === "64tass" || message.startsWith("assemblers read ")));

export interface SourceOptions {
  /** Real path of the source file; without it the source is a text. */
  readonly fileName?: string;
  readonly signal?: AbortSignal;
}

const NO_TASS = "The source is written for 64tass, which was not found. Install it, or set C64BRIDGE_TOOL_64TASS to its absolute path: the same call then assembles this source.";
const instead = (reason: string) => `The source names 64tass, which ${reason}: assembled with the built-in assembler, whose bytes can differ.`;

/** Assembles a source with the assembler that it needs. */
export async function assembleSource(text: string, options: SourceOptions = {}): Promise<AssembledSource> {
  const result = await assembled(text, options);
  if (!result.ok || !result.prg || result.prg.length > 2) return result;
  const empty: AssemblyDiagnostic = { severity: "error", file: options.fileName ?? "(input)", line: 0, message: NO_BYTES, text: "" };
  return { ...result, ok: false, prg: undefined, listing: [], diagnostics: [empty, ...result.diagnostics] };
}

async function assembled(text: string, { fileName, signal }: SourceOptions): Promise<AssembledSource> {
  const file = fileName ?? "(input)";
  const lineOf = lineReader(file, text);
  const project = fileName ? projectAbove(fileName) : undefined;
  const kind = project?.manifest.toolchain.kind;
  const tass = async (named: NamedTassOptions | undefined): Promise<TassOutcome | undefined> => {
    const source: TassSource = { file, ...(fileName ? {} : { text }), ...(kind === "64tass" ? { project: project! } : {}) };
    try { return await withTass(source, text, named, signal); }
    catch (error) {
      if (signal?.aborted || !(error instanceof ToolError)) throw error;
      const result = error instanceof ToolExecutionError ? { ok: false as const, errors: [], unusable: error.message } : { ok: false as const, errors: [{ file, line: 0, message: error.message }] };
      return { result, note: "" };
    }
  };
  if (kind === "64tass") {
    const byProject = await tass(undefined);
    const reason = byProject && !byProject.result.ok ? byProject.result.unusable : undefined;
    if (reason !== undefined) return asSource({ result: { ok: false, errors: [{ file, line: 0, message: `64tass could not run (${reason})` }] }, note: "" }, lineOf);
    if (byProject) return asSource(byProject, lineOf);
  }
  const builtin: AssembledSource = { ...assembleWithDiagnostics(text, { ...assemblerHostResolvers, ...(fileName ? { fileName } : {}) }), assembler: "builtin" };
  const named = namedTassOptions(text);
  // A project of another toolchain is written for that one.
  if ((builtin.ok && !named) || (kind !== undefined && kind !== "builtin" && kind !== "64tass")) return builtin;
  const isForeign = lacksFeature(builtin.diagnostics);
  const other = await tass(named);
  const unusable = other && !other.result.ok ? other.result.unusable : undefined;
  if (!other || unusable !== undefined) {
    if (builtin.ok) return { ...builtin, note: instead(unusable === undefined ? "was not found" : `could not run (${unusable})`) };
    if (!named && !isForeign) return builtin;
    return { ...builtin, note: unusable === undefined ? NO_TASS : `64tass could not run (${unusable}); the errors are those of the built-in assembler.` };
  }
  if (!other.result.ok) return named || isForeign ? asSource(other, lineOf) : builtin;
  if (builtin.ok && Buffer.from(other.result.prg).equals(builtin.prg!)) return named?.unused ? { ...builtin, note: notUsed(named.unused) } : builtin;
  return !builtin.ok && !isForeign && isMistaken(builtin, other.result) ? builtin : asSource(other, lineOf);
}
