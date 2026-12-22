import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { assembleWithDiagnostics, type DiagnosticsResult, type ListingEntry } from "../../tools/translation/assembler.js";
import { isWithin } from "../../hostPaths.js";
import type { PlacedRange } from "../memoryMap.js";
import { constantsOf, parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import type { BuildOutput, BuildRequest, ToolchainAdapter } from "../toolchain.js";

const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

function toolkitVersion(): string {
  try {
    const entry = createRequire(import.meta.url).resolve("6502-toolkit");
    return (JSON.parse(fs.readFileSync(path.join(path.dirname(entry), "..", "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Reads an include inside the project directory; a path that leaves it (also through a link) is an error. */
function readInside(projectDir: string, requested: string, baseDir: string): { real: string; relative: string; bytes: Buffer } {
  const real = fs.realpathSync(path.resolve(baseDir, requested));
  if (!isWithin(projectDir, real)) throw new Error(`${requested} is outside the project directory.`);
  const stat = fs.statSync(real);
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) throw new Error(`${requested} is not a regular file of at most ${MAX_SOURCE_BYTES} bytes.`);
  return { real, relative: path.relative(projectDir, real), bytes: fs.readFileSync(real) };
}

export function formatListing(entries: readonly ListingEntry[]): string {
  return entries.map((entry) => {
    const bytes = entry.bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ") + (entry.byteCount > entry.bytes.length ? " ..." : "");
    const cycles = entry.cycles === undefined ? "" : String(entry.cycles);
    return `${entry.address.toString(16).padStart(4, "0")}  ${bytes.padEnd(27)} ${cycles.padStart(3)}  ${entry.text}`;
  }).join("\n") + "\n";
}

/**
 * Where the assembler placed output: the named segments, and the output that belongs to none (before the first
 * `.segment`, or in a source without `.segment`) as unnamed blocks taken from the listing. Bytes between two unnamed
 * blocks count as output only when one declared range holds both blocks: `.res` space has no listing entry of its own,
 * while the gap between two `* =` blocks in different ranges is only the zero filling of the PRG.
 */
function placedRanges(result: DiagnosticsResult, declared: BuildRequest["segments"]): PlacedRange[] {
  const named = result.segments.filter((s) => s.used > 0).map((s): PlacedRange => ({ name: s.name, start: s.start, end: s.end, bytes: s.used }));
  const entries = result.listing.filter((entry) => entry.segment === undefined && entry.byteCount > 0)
    .map((entry) => ({ start: entry.address, end: entry.address + entry.byteCount - 1 }))
    .sort((a, b) => a.start - b.start);
  const blocks: Array<{ start: number; end: number }> = [];
  for (const entry of entries) {
    const last = blocks[blocks.length - 1];
    const joined = last !== undefined
      && (entry.start <= last.end + 1 || declared.some((s) => s.start <= last.start && s.end >= entry.start));
    if (joined) last.end = Math.max(last.end, entry.end);
    else blocks.push(entry);
  }
  // `.res` space at the end of a source without segments is part of the PRG.
  const last = blocks[blocks.length - 1];
  if (last && named.length === 0 && result.prg) last.end = Math.max(last.end, (result.prg[0]! | (result.prg[1]! << 8)) + result.prg.length - 3);
  return [...named, ...blocks.map((b) => ({ start: b.start, end: b.end, bytes: b.end - b.start + 1 }))];
}

/** The assembler of the `6502-toolkit` package: no installation, named segments checked against the manifest ranges. */
export const builtinAdapter: ToolchainAdapter = {
  kind: "builtin",
  tools: [],
  async version() {
    return toolkitVersion();
  },
  async build(request: BuildRequest): Promise<BuildOutput> {
    const root = request.projectDir;
    const entry = readInside(root, request.entry, root);
    const segments = Object.fromEntries(request.segments.map((s) => [s.name, { start: s.start, end: s.end }]));
    const loadAddress = request.manifest.toolchain.options?.loadAddress;
    const result = assembleWithDiagnostics(entry.bytes.toString("utf8"), {
      fileName: entry.relative,
      ...(typeof loadAddress === "number" && Number.isInteger(loadAddress) && loadAddress >= 0 && loadAddress <= 0xffff ? { loadAddress } : {}),
      ...(request.segments.length > 0 ? { segments } : {}),
      resolveInclude: (requested, from) => {
        const file = readInside(root, requested, path.dirname(path.resolve(root, from)));
        return { contents: file.bytes.toString("utf8"), fileName: file.relative };
      },
      resolveIncbin: (requested, from) => readInside(root, requested, path.dirname(path.resolve(root, from))).bytes,
    });
    const symbols = result.symbols ?? new Map<string, number>();
    const constants = constantsOf(symbols);
    return {
      ok: result.ok && result.prg !== undefined,
      diagnostics: result.diagnostics.map((d) => ({
        file: d.file, line: d.line, severity: d.severity, message: d.suggestion ? `${d.message} (did you mean ${d.suggestion}?)` : d.message, tool: "builtin",
      })),
      ...(result.prg ? { prg: result.prg } : {}),
      labels: new Map([...symbols].filter(([name]) => !constants.has(name))),
      constants: new Map([...symbols].filter(([name]) => constants.has(name))),
      placed: placedRanges(result, request.segments),
      written: result.listing.filter((entry) => entry.byteCount > 0).map((entry) => ({
        start: entry.address, end: entry.address + entry.byteCount - 1, instruction: entry.cycles !== undefined, text: entry.text,
      })),
      ...(request.listing && result.ok ? { listing: formatListing(result.listing) } : {}),
    };
  },
  parseLabels: (text) => parseSymbolFile(text),
};
