import fs from "node:fs";
import path from "node:path";
import { OPCODE_CYCLES } from "6502-toolkit/opcodeInventory";
import type { ListingEntry } from "6502-toolkit/assembler";
import { MANIFEST_FILE, parseManifest, type ProjectManifest } from "../../project/manifest.js";
import { checkTassInputs, parseTassOutput, permittedDiagnostics, tass64Adapter, tassArguments, withNamedOptions } from "../../project/adapters/tass64.js";
import { resolveLauncher, removeWorkDirectory, runProgram, type BuildRequest } from "../../project/toolchain.js";
import type { TassOptions } from "../../project/adapters/tassOptions.js";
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
  const names = new Map<number, string[]>();
  for (const [name, address] of labels) names.set(address, [...(names.get(address) ?? []), name]);
  const entries: Array<{ -readonly [K in keyof ListingEntry]: ListingEntry[K] }> = [];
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
    entries.push(entry);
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
}

interface TassProblem { readonly file: string; readonly line: number; readonly message: string }

export type TassResult =
  | { readonly ok: true; readonly prg: Uint8Array; readonly listing: ListingEntry[]; readonly symbols: SymbolTable; readonly warnings: TassProblem[] }
  | { readonly ok: false; readonly errors: TassProblem[] };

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
  const work = fs.mkdtempSync(path.join(workParent, "c64bridge-64tass-"));
  try {
    let main = source.file;
    if (source.text !== undefined) {
      main = path.join(work, "source.asm");
      fs.writeFileSync(main, source.text);
    }
    // The includes of a text are taken from the working directory, as the built-in assembler does.
    const root = project?.dir ?? (source.text === undefined ? path.dirname(source.file) : work);
    const manifest = project ? withNamedOptions(project.manifest, fs.readFileSync(main, "utf8"))
      : { toolchain: { kind: "64tass", options: { caseSensitive: false, warnings: false, ...source.options } } } as unknown as ProjectManifest;
    const request: BuildRequest = { projectDir: root, entry: path.relative(root, main), outDir: workParent, listing: true, manifest, segments: [] };
    const { hidden } = checkTassInputs(request, project ? {} : { permits: permitsHostFile, ...(source.text === undefined ? {} : { rootDir: process.cwd() }) });
    const file = (name: string) => path.join(work, name);
    const files = { prg: file("out.prg"), labels: file("out.lbl"), numeric: file("numeric.lbl"), map: file("out.map"), listing: file("out.lst"), reads: file("out.dep") };
    const search = source.text === undefined ? [] : ["-I", process.cwd()];
    const run = await runProgram(tool, ["--line-numbers", ...search, ...tassArguments(request, files)], { cwd: root, ...(signal ? { signal } : {}) });
    const reported = permittedDiagnostics(parseTassOutput(`${run.stderr}\n${run.stdout}`).diagnostics, {
      ruleFile: files.reads, cwd: root, hidden, permits: (real) => isWithin(root, real) || (!project && permitsHostFile(real)),
    });
    const named = (name: string) => (path.resolve(root, name) === main ? source.file : path.resolve(root, name));
    const found = reported.map((d) => ({ ...d, file: named(d.file) }));
    const errors = found.filter(({ severity }) => severity === "error");
    if (run.code !== 0 || errors.length > 0) {
      return { ok: false, errors: errors.length > 0 ? errors : [{ file: source.file, line: 0, message: run.timedOut ? "64tass timed out." : "64tass failed." }] };
    }
    const read = (name: string) => fs.readFileSync(name, "utf8");
    const symbols = symbolsOf(read(files.labels), read(files.numeric));
    const listing = tassListingEntries(read(files.listing), symbols).map((entry) => ({ ...entry, file: named(entry.file) }));
    return { ok: true, prg: new Uint8Array(fs.readFileSync(files.prg)), listing, symbols, warnings: found };
  } finally {
    removeWorkDirectory(work);
  }
}
