import fs from "node:fs";
import path from "node:path";
import { OPCODE_CYCLES } from "6502-toolkit/opcodeInventory";
import type { ListingEntry } from "6502-toolkit/assembler";
import { MANIFEST_FILE, parseManifest, type ProjectManifest } from "../../project/manifest.js";
import { BEYOND, checkTassInputs, isBeyond, lineReader, loneNames, parseTassOutput, permittedDiagnostics, stopped, tass64Adapter, tassArguments, withNamedOptions } from "../../project/adapters/tass64.js";
import { overwrittenOutput } from "../../project/memoryMap.js";
import { resolveLauncher, removeWorkDirectory, runProgram, TOOL_TIMEOUT_MS, type BuildRequest } from "../../project/toolchain.js";
import { SOURCE_TIMEOUT_MS } from "../../project/adapters/tassAttempts.js";
import type { TassOptions } from "../../project/adapters/tassOptions.js";
import { prgEntryAddress } from "../../tools/translation/assembler.js";
import { parseSymbolFile, SymbolTable } from "../../tools/translation/symbolRegistry.js";
import { isWithin, resolveHostPath } from "../../hostPaths.js";

/** Line number, address in the output file, address at which the code runs (only in a source with `.logical` or `.virtual`), bytes and text. */
const LISTING_ROW = /^(\d*)\t([.>])([0-9a-f]{4,6})(?:\t([0-9a-f]{4,6})?)?\t([0-9a-f]{2}(?: [0-9a-f]{2})*)?(.*)$/i;
const FILE_ROW = /^:\d+\t;\*{6}\s+(?:Processing input file|Processing file|Return to file): (.+)$/;
const REPEATED_ROW = /^\t;\t\t\.\.\.repeated \d+ times? \((\d+) bytes?\)\.\.\./;
const MAX_ENTRY_BYTES = 8;

/**
 * A 64tass listing written with `--line-numbers` as the listing entries that the lint rules read. The address is the one at
 * which the code runs. File names stay as 64tass was given them.
 */
export function tassListingEntries(text: string, labels: ReadonlyMap<string, number>): ListingEntry[] {
  return listingRows(text, labels).map(({ entry }) => entry);
}

/** The entries with their address in the output file, which differs in a block that runs elsewhere. */
function listingRows(text: string, labels: ReadonlyMap<string, number>): Array<{ entry: ListingEntry; output: number }> {
  const names = new Map<number, string[]>();
  for (const [name, address] of labels) names.set(address, [...(names.get(address) ?? []), name]);
  const entries: Array<{ entry: ListingEntry; output: number }> = [];
  let file = "";
  let previous: { byteCount: number } | undefined;
  for (const line of text.split(/\r?\n/)) {
    const processed = FILE_ROW.exec(line);
    if (processed) file = processed[1]!;
    const repeated = REPEATED_ROW.exec(line);
    if (repeated && previous) previous.byteCount += Number(repeated[1]);
    const row = LISTING_ROW.exec(line);
    if (!row) continue;
    const bytes = (row[5]?.split(" ") ?? []).map((byte) => parseInt(byte, 16));
    if (row[1] === "" && previous) {
      previous.byteCount += bytes.length;
      continue;
    }
    // Before the source text of an instruction stands its disassembly.
    const columns = row[6]!.replace(/^\t+/, "");
    const instruction = row[2] === "." && bytes.length > 0;
    const source = instruction ? columns.replace(/^[^\t]*\t+/, "") : columns;
    const address = parseInt(row[4] ?? row[3]!, 16);
    const word = /^([A-Za-z_]\w*)/.exec(source)?.[1];
    const own = word ? (names.get(address) ?? []).filter((name) => name === word || name.endsWith(`:${word}`)) : [];
    const timing = instruction ? OPCODE_CYCLES[bytes[0]!] : undefined;
    const entry = {
      file, line: Number(row[1]), text: source, address, bytes: bytes.slice(0, MAX_ENTRY_BYTES), byteCount: bytes.length,
      ...(own.length > 0 ? { labels: own } : {}),
      ...(timing ? { cycles: timing.base, maxCycles: timing.base + (timing.pageCross ? 1 : 0) + (timing.branch ? 2 : 0) } : {}),
    };
    entries.push({ entry, output: parseInt(row[3]!, 16) });
    previous = entry;
  }
  return entries;
}

/** The labels, and each scoped label (`main:loop`) also by its last part where that is unique. */
function withShortNames(labels: ReadonlyMap<string, number>): Map<string, number> {
  const result = new Map(labels);
  const short = new Map<string, number | undefined>();
  for (const [name, address] of labels) {
    const last = name.split(":").pop()!;
    if (last !== name) short.set(last, short.has(last) ? undefined : address);
  }
  for (const [name, address] of short) if (address !== undefined && !result.has(name)) result.set(name, address);
  return result;
}

/** The nearest project directory at or above the file inside the allowed host directories, with its manifest. */
export function projectAbove(file: string): { dir: string; manifest: ProjectManifest } | undefined {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, MANIFEST_FILE);
    if (fs.existsSync(manifest)) {
      try { return { dir, manifest: parseManifest(JSON.parse(fs.readFileSync(resolveHostPath(manifest, { purpose: "read" }), "utf8"))) }; }
      catch { return undefined; }
    }
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** A source for 64tass: a file, or a text that is not in a file. */
export interface TassSource {
  /** The file; for a text the name that stands for it in messages. */
  readonly file: string;
  readonly text?: string;
  readonly project?: { readonly dir: string; readonly manifest: ProjectManifest };
  /** Options for a source without a 64tass project; a project has its own. */
  readonly options?: TassOptions;
  /** Directories for included files, relative to that of the source. */
  readonly search?: readonly string[];
}

interface TassProblem { readonly file: string; readonly line: number; readonly message: string }

export type TassResult =
  | { readonly ok: true; readonly prg: Uint8Array; readonly listing: ListingEntry[]; readonly symbols: SymbolTable; readonly warnings: TassProblem[]; readonly errors: readonly TassProblem[] }
  | {
    readonly ok: false; readonly errors: TassProblem[];
    /** 64tass could not run, for this reason; then there are no errors of the source. */
    readonly unusable?: string;
    /** It was stopped at the time limit, or it could not run: another run gives no other result. */
    readonly final?: boolean;
  };

const MOST_REASON = 200;

/** Output that replaced other output: 64tass accepts it, and the program is damaged. */
function damage(rows: ReadonlyArray<{ entry: ListingEntry; output: number }>): { errors: TassProblem[]; warnings: TassProblem[] } {
  const written = rows.filter(({ entry }) => entry.byteCount > 0).map(({ entry, output }) => ({
    start: output, end: output + entry.byteCount - 1, instruction: entry.cycles !== undefined, text: entry.text, file: entry.file, line: entry.line,
  }));
  const twice = overwrittenOutput(written).map(({ severity, message, by }) => ({ severity, problem: { file: by.file!, line: by.line!, message } }));
  const of = (kind: string) => twice.filter(({ severity }) => severity === kind).map(({ problem }) => problem);
  return { errors: of("error"), warnings: of("warning") };
}

/** Any file that the tools may read; the error of `resolveHostPath` names the allowed directories. */
const permitsHostFile = (real: string): boolean => { resolveHostPath(real, { purpose: "read" }); return true; };

/** Labels of the first list, and the names of the second one that are only numbers. */
function symbolsOf(labels: string, numeric: string): SymbolTable {
  const places = withShortNames(parseSymbolFile(labels));
  const all = new SymbolTable(places);
  for (const [name, value] of withShortNames(parseSymbolFile(numeric))) {
    if (all.has(name)) continue;
    all.set(name, value);
    all.constants.add(name);
  }
  return all;
}

/** Assembles a source with 64tass; undefined when 64tass is not installed. Nothing is written beside the source. */
export async function assembleWithTass(source: TassSource, workParent: string, signal?: AbortSignal): Promise<TassResult | undefined> {
  const tool = resolveLauncher(tass64Adapter.tools[0]!);
  if (!tool) return undefined;
  const project = source.project?.manifest.toolchain.kind === "64tass" ? source.project : undefined;
  const isText = source.text !== undefined;
  const work = fs.mkdtempSync(path.join(fs.realpathSync(workParent), "c64bridge-64tass-"));
  try {
    const main = isText ? path.join(work, "source.asm") : source.file;
    if (isText) fs.writeFileSync(main, source.text!);
    const text = source.text ?? fs.readFileSync(main, "utf8");
    const root = project?.dir ?? path.dirname(main);
    // The includes of a text are taken from the working directory, as the built-in assembler does.
    const home = isText ? process.cwd() : path.dirname(main);
    const search = [...(isText ? [home] : []), ...(source.search ?? []).map((directory) => path.resolve(home, directory))];
    const manifest = project ? withNamedOptions(project.manifest, text)
      : { toolchain: { kind: "64tass", options: { caseSensitive: false, warnings: false, ...source.options } } } as unknown as ProjectManifest;
    const request: BuildRequest = { projectDir: root, entry: path.relative(root, main), outDir: workParent, listing: true, manifest, segments: [] };
    const nameOf = isText ? (file: string) => (file === main ? source.file : file) : undefined;
    const { hidden } = checkTassInputs(request, { search, ...(project ? {} : { permits: permitsHostFile }), ...(nameOf ? { nameOf } : {}) });
    const file = (name: string) => path.join(work, name);
    const files = { prg: file("out.prg"), labels: file("out.lbl"), numeric: file("numeric.lbl"), map: file("out.map"), listing: file("out.lst"), reads: file("out.dep"), search };
    const timeoutMs = project ? TOOL_TIMEOUT_MS : SOURCE_TIMEOUT_MS;
    const run = await runProgram(tool, ["--line-numbers", ...tassArguments(request, files)], { cwd: root, timeoutMs, ...(signal ? { signal } : {}) });
    const { diagnostics, unparsed } = parseTassOutput(`${run.stderr}\n${run.stdout}`);
    const named = (name: string) => (path.resolve(root, name) === main ? source.file : path.resolve(root, name));
    const found = permittedDiagnostics(diagnostics, { ruleFile: files.reads, cwd: root, hidden, permits: (real) => isWithin(root, real) || (!project && permitsHostFile(real)) })
      .map((d) => ({ ...d, file: named(d.file) }));
    const errors = found.filter(({ severity }) => severity === "error");
    if (run.timedOut) {
      return { ok: false, final: true, errors: [stopped(errors, timeoutMs, source.file)] };
    }
    const beyond = found.filter(isBeyond);
    if (errors.length > 0 || beyond.length > 0) return { ok: false, errors: [...errors, ...beyond.map((problem) => ({ ...problem, message: BEYOND }))] };
    if (run.code !== 0 || !fs.existsSync(files.prg)) {
      if (diagnostics.length > 0) return { ok: false, errors: [{ file: source.file, line: 0, message: "64tass refused a file that this server may not read" }] };
      const end = run.signal ? `it ended with ${run.signal}` : hidden ? "" : unparsed[unparsed.length - 1]?.trim().slice(0, MOST_REASON);
      return { ok: false, final: true, errors: [], unusable: end || `it ended with code ${run.code} and no program` };
    }
    const read = (name: string) => fs.readFileSync(name, "utf8");
    const symbols = symbolsOf(read(files.labels), read(files.numeric));
    const rows = listingRows(read(files.listing), symbols).map(({ entry, output }) => ({ entry: { ...entry, file: named(entry.file) }, output }));
    const damaged = damage(rows);
    if (damaged.errors.length > 0) return { ok: false, errors: damaged.errors };
    const prg = new Uint8Array(fs.readFileSync(files.prg));
    const isEntry = (name: string) => prg.length > 2 && symbols.get(name) === prgEntryAddress(prg);
    return { ok: true, prg, listing: rows.map(({ entry }) => entry), symbols, warnings: [...loneNames(found, lineReader(source.file, text), isEntry), ...damaged.warnings], errors: [] };
  } finally {
    removeWorkDirectory(work);
  }
}
