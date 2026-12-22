/**
 * From a source to a program, for every operation that takes assembly source. The built-in assembler needs no installation and
 * comes first. 64tass, where it is installed, takes over a source that names it in a comment or that the built-in assembler
 * rejects. The outcome decides, not a guess about the syntax: a source is assembled by the first assembler that accepts it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { namedTassOptions, tassFlags, type TassOptions } from "../project/adapters/tassOptions.js";
import { tass64Adapter } from "../project/adapters/tass64.js";
import { resolveLauncher } from "../project/toolchain.js";
import { assembleWithTass, projectAbove, type TassResult, type TassSource } from "../testing/lint/tass.js";
import { ToolError } from "./errors.js";
import { assemblerHostResolvers } from "./programRunners.js";
import { assembleWithDiagnostics, lacksFeature, prgEntryAddress, type AssembledSource, type AssemblyDiagnostic } from "./translation/assembler.js";

type TassSuccess = Extract<TassResult, { ok: true }>;

const TOO_FAR = /^branch too far by /;
const SETS_ADDRESS = /^[^;"']*\*\s*=|\.org\b/m;
const SYSTEM_AREA_END = 0x0200;
const MUCH_FEWER = 3;

/** The lines of a file for messages. The main source is known already. */
function lineReader(fileName: string, text: string): (file: string, line: number) => string {
  const files = new Map([[fileName, text.split(/\r?\n/)]]);
  return (file, line) => {
    if (!files.has(file)) {
      let lines: string[] = [];
      try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/); } catch { /* the message stands without the line */ }
      files.set(file, lines);
    }
    return files.get(file)![line - 1] ?? "";
  };
}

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

/** Whether `-a` is right for a source that does not say so, from what it changes in the program. */
export function needsAscii(plain: Uint8Array, ascii: Uint8Array): boolean {
  if (plain.length !== ascii.length) return true;
  // The bytes of lower-case letters are graphics characters in PETSCII and in screen codes. Capitals as they are written are letters there.
  return plain.some((byte, index) => byte !== ascii[index] && ((byte >= 0x61 && byte <= 0x7a) || (byte >= 0x41 && byte <= 0x5a && ascii[index] === byte - 0x40)));
}

/** The program that the user built from this source, beside it. */
function builtBefore(fileName: string | undefined): Buffer | undefined {
  if (fileName === undefined) return undefined;
  try { return fs.readFileSync(`${fileName.slice(0, -path.extname(fileName).length || undefined)}.prg`); } catch { return undefined; }
}

/** Runs 64tass until it accepts the source: names without regard to case and then with it, and far branches as jumps when nothing else is wrong. */
async function attempt(source: TassSource, options: TassOptions, signal: AbortSignal | undefined): Promise<{ result: TassResult; options: TassOptions } | undefined> {
  const run = async (tried: TassOptions) => {
    const result = await assembleWithTass({ ...source, options: tried }, os.tmpdir(), signal);
    return result && { result, options: tried };
  };
  let last = await run(options);
  if (!last || last.result.ok || source.project) return last;
  if (options.caseSensitive === undefined) {
    const other = await run({ ...options, caseSensitive: true });
    if (other && (other.result.ok || other.result.errors.length < last.result.errors.length)) last = other;
  }
  if (!last.result.ok && last.result.errors.every(({ message }) => TOO_FAR.test(message))) {
    const long = await run({ ...last.options, longBranch: true });
    if (long?.result.ok) last = long;
  }
  return last;
}

interface TassOutcome { readonly result: TassResult; readonly note: string }

async function withTass(source: TassSource, text: string, named: TassOptions | undefined, signal: AbortSignal | undefined): Promise<TassOutcome | undefined> {
  const first = await attempt(source, named ?? {}, signal);
  if (!first) return undefined;
  if (!first.result.ok) return { result: first.result, note: "The errors are those of 64tass." };
  if (source.project) return { result: first.result, note: "Assembled with 64tass." };
  const load = first.result.prg[0]! | (first.result.prg[1]! << 8);
  if (first.result.prg.length < 3 || (load < SYSTEM_AREA_END && !SETS_ADDRESS.test(text))) {
    const message = "the source sets no start address; begin with * = $0801 and a BASIC line, or with * = $c000";
    return { result: { ok: false, errors: [{ file: source.file, line: 0, message }] }, note: "" };
  }
  let chosen = { result: first.result, options: first.options, why: "" };
  if (named === undefined) {
    const second = await attempt(source, { ...first.options, ascii: true }, signal);
    if (second?.result.ok && !Buffer.from(second.result.prg).equals(first.result.prg)) {
      const before = builtBefore(source.text === undefined ? source.file : undefined);
      const isAscii = before?.equals(first.result.prg) ? false : before?.equals(second.result.prg) || needsAscii(first.result.prg, second.result.prg);
      chosen = isAscii ? { result: second.result, options: second.options, why: " (-a: text as PETSCII)" } : { ...chosen, why: " (without -a: text as it is written)" };
    }
  }
  const far = chosen.options.longBranch && !named?.longBranch ? "; -B turns the branches that are too far into jumps, and 64tass needs it for this source" : "";
  return { result: chosen.result, note: `Assembled with 64tass${tassFlags(chosen.options)}${chosen.why}${far}.` };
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

export interface SourceOptions {
  /** Real path of the source file; without it the source is a text. */
  readonly fileName?: string;
  readonly signal?: AbortSignal;
}

const NO_TASS = "The source is written for 64tass, which was not found. Install it, or set C64BRIDGE_TOOL_64TASS to its absolute path: the same call then assembles this source.";

/** Assembles a source with the assembler that accepts it. */
export async function assembleSource(text: string, { fileName, signal }: SourceOptions = {}): Promise<AssembledSource> {
  const file = fileName ?? "(input)";
  const lineOf = lineReader(file, text);
  const project = fileName ? projectAbove(fileName) : undefined;
  const kind = project?.manifest.toolchain.kind;
  const tass = async (named: TassOptions | undefined): Promise<TassOutcome | undefined> => {
    const source: TassSource = { file, ...(fileName ? {} : { text }), ...(kind === "64tass" ? { project: project! } : {}) };
    try { return await withTass(source, text, named, signal); }
    catch (error) {
      if (signal?.aborted || !(error instanceof ToolError)) throw error;
      return { result: { ok: false, errors: [{ file, line: 0, message: error.message }] }, note: "" };
    }
  };
  if (kind === "64tass") {
    const byProject = await tass(undefined);
    if (byProject) return asSource(byProject, lineOf);
  }
  const builtin: AssembledSource = { ...assembleWithDiagnostics(text, { ...assemblerHostResolvers, ...(fileName ? { fileName } : {}) }), assembler: "builtin" };
  const named = namedTassOptions(text);
  if (builtin.ok && !named) return builtin;
  // A project of another toolchain is written for that one.
  const other = kind === undefined || kind === "builtin" || kind === "64tass" ? await tass(named) : undefined;
  if (builtin.ok) return other?.result.ok && !Buffer.from(other.result.prg).equals(builtin.prg!) ? asSource(other, lineOf) : builtin;
  const isForeign = named !== undefined || lacksFeature(builtin.diagnostics);
  if (!other) return isForeign && !resolveLauncher(tass64Adapter.tools[0]!) ? { ...builtin, note: NO_TASS } : builtin;
  const result = asSource(other, lineOf);
  if (result.ok || isForeign) return result;
  const errors = ({ diagnostics }: AssembledSource) => diagnostics.filter(({ severity }) => severity === "error").length;
  // 64tass takes a misspelt instruction for a label, so a few errors less do not show that the source is written for it.
  return errors(result) * MUCH_FEWER <= errors(builtin) ? result : builtin;
}
