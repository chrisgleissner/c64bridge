import fs from "node:fs";
import path from "node:path";
import { OPCODE_CYCLES } from "6502-toolkit/opcodeInventory";
import type { ListingEntry } from "6502-toolkit/assembler";
import { MANIFEST_FILE, parseManifest, type ProjectManifest } from "../../project/manifest.js";
import { parseTassOutput, tass64Adapter, tassArguments } from "../../project/adapters/tass64.js";
import { resolveLauncher, removeWorkDirectory, runProgram, type BuildRequest } from "../../project/toolchain.js";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import { resolveHostPath } from "../../hostPaths.js";
import type { LintInput } from "./index.js";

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

export type TassLint = { ok: true; input: LintInput } | { ok: false; errors: Array<{ file: string; line: number; message: string }> };

/** Assembles a file with 64tass for the lint rules; undefined when 64tass is not installed. Nothing is written beside the source. */
export async function assembleWithTass(file: string, project: { dir: string; manifest: ProjectManifest } | undefined, workParent: string, signal?: AbortSignal): Promise<TassLint | undefined> {
  const tool = resolveLauncher(tass64Adapter.tools[0]!);
  if (!tool) return undefined;
  const root = project?.dir ?? path.dirname(file);
  const manifest = project?.manifest.toolchain.kind === "64tass" ? project.manifest : { toolchain: { kind: "64tass" } } as ProjectManifest;
  const request: BuildRequest = { projectDir: root, entry: path.relative(root, file), outDir: workParent, listing: true, manifest, segments: [] };
  tass64Adapter.checkInputs!(request);
  const work = fs.mkdtempSync(path.join(workParent, "c64bridge-lint-"));
  try {
    const files = { prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), map: path.join(work, "out.map"), listing: path.join(work, "out.lst") };
    const run = await runProgram(tool, ["--line-numbers", ...tassArguments(request, files)], { cwd: root, ...(signal ? { signal } : {}) });
    const errors = parseTassOutput(`${run.stderr}\n${run.stdout}`).diagnostics.filter((d) => d.severity === "error");
    const absolute = (name: string) => path.resolve(root, name);
    if (run.code !== 0 || errors.length > 0) {
      return { ok: false, errors: errors.length > 0 ? errors.map((d) => ({ file: absolute(d.file), line: d.line, message: d.message })) : [{ file, line: 0, message: run.timedOut ? "64tass timed out." : "64tass failed." }] };
    }
    const symbols = withShortNames(parseSymbolFile(fs.readFileSync(files.labels, "utf8")));
    const listing = tassListingEntries(fs.readFileSync(files.listing, "utf8"), symbols).map((entry) => ({ ...entry, file: absolute(entry.file) }));
    return { ok: true, input: { listing, symbols } };
  } finally {
    removeWorkDirectory(work);
  }
}
