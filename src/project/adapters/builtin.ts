import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { assembleWithDiagnostics, type DiagnosticsResult, type ListingEntry } from "6502-toolkit/assembler";
import { isWithin } from "../../hostPaths.js";
import type { PlacedRange } from "../memoryMap.js";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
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

function placedRanges(result: DiagnosticsResult): PlacedRange[] {
  if (result.segments.length > 0) {
    return result.segments.filter((s) => s.used > 0).map((s) => ({ name: s.name, start: s.start, end: s.end, bytes: s.used }));
  }
  const prg = result.prg;
  if (!prg || prg.length < 3) return [];
  const start = prg[0]! | (prg[1]! << 8);
  const bytes = prg.length - 2;
  return [{ start, end: start + bytes - 1, bytes }];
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
    return {
      ok: result.ok && result.prg !== undefined,
      diagnostics: result.diagnostics.map((d) => ({
        file: d.file, line: d.line, severity: d.severity, message: d.suggestion ? `${d.message} (did you mean ${d.suggestion}?)` : d.message, tool: "builtin",
      })),
      ...(result.prg ? { prg: result.prg } : {}),
      labels: result.symbols ?? new Map(),
      placed: placedRanges(result),
      ...(request.listing && result.ok ? { listing: formatListing(result.listing) } : {}),
    };
  },
  parseLabels: (text) => parseSymbolFile(text),
};
