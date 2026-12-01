import fs from "node:fs";
import path from "node:path";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import type { PlacedRange } from "../memoryMap.js";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";
import {
  runProgram,
  type BuildDiagnostic, type BuildOutput, type BuildRequest, type ResolvedTool, type ToolchainAdapter,
} from "../toolchain.js";

/** `file:line:column: error: message` as 64tass prints it with `--no-caret-diag`. */
const DIAGNOSTIC_LINE = /^(.+?):(\d+):(\d+): (fatal error|error|warning|note): (.*)$/;

/** Parses the diagnostics of 64tass 1.5x/1.6x. Lines that match no pattern are returned in `unparsed`. */
export function parseTassOutput(text: string): { diagnostics: BuildDiagnostic[]; unparsed: string[] } {
  const diagnostics: BuildDiagnostic[] = [];
  const unparsed: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const m = DIAGNOSTIC_LINE.exec(line);
    if (!m) {
      unparsed.push(line);
      continue;
    }
    if (m[4] === "note") continue;
    diagnostics.push({
      file: m[1]!, line: Number(m[2]), column: Number(m[3]),
      severity: m[4] === "warning" ? "warning" : "error", message: m[5]!, tool: "64tass",
    });
  }
  return { diagnostics, unparsed };
}

/** Rows of the 64tass memory map: `Data:  64  $2000-$203f  $0040  sprites`. Gap rows are skipped. */
export function parseTassMap(text: string): PlacedRange[] {
  const placed: PlacedRange[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^Data:\s+(\d+)\s+\$([0-9a-f]+)-\$([0-9a-f]+)\s+\$[0-9a-f]+\s*(\S*)\s*$/i.exec(line);
    if (!m) continue;
    placed.push({ start: parseInt(m[2]!, 16), end: parseInt(m[3]!, 16), bytes: Number(m[1]), ...(m[4] ? { name: m[4] } : {}) });
  }
  return placed;
}

const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;

/**
 * The argument list comes from this fixed table. Manifest options are limited to `caseSensitive` (default true),
 * `warnings` (default true: `-Wall`) and `defines` (name to number or identifier); everything else is rejected.
 */
export function tassArguments(request: BuildRequest, files: { prg: string; labels: string; map: string; listing?: string }): string[] {
  const options = request.manifest.toolchain.options ?? {};
  for (const key of Object.keys(options)) {
    if (!["caseSensitive", "warnings", "defines"].includes(key)) throw new ToolValidationError(`Unknown 64tass option ${key}; allowed: caseSensitive, warnings, defines.`);
  }
  const args = ["-q", "--no-caret-diag", "--vice-labels"];
  if (options.caseSensitive !== false) args.push("-C");
  if (options.warnings !== false) args.push("-Wall");
  const defines = options.defines;
  if (defines !== undefined) {
    if (typeof defines !== "object" || defines === null || Array.isArray(defines)) throw new ToolValidationError("64tass option defines must be an object.", { path: "$.toolchain.options.defines" });
    for (const [name, value] of Object.entries(defines)) {
      const text = String(value);
      if (!SAFE_DEFINE_NAME.test(name) || !SAFE_DEFINE_VALUE.test(text)) throw new ToolValidationError(`64tass define ${name} is not a plain name and number or identifier.`);
      args.push("-D", `${name}=${text}`);
    }
  }
  args.push("-l", files.labels, `--map=${files.map}`, ...(files.listing ? ["-L", files.listing] : []), "-o", files.prg, request.entry);
  return args;
}

const INCLUDE_DIRECTIVE = /^\s*(?:[A-Za-z_][\w.]*:?\s+)?\.(include|binclude|binary)\b(.*)$/i;
const MAX_INCLUDE_DEPTH = 32;
const MAX_SCANNED_FILES = 2000;

/**
 * Refuses a 64tass project whose sources read files outside the project directory. 64tass resolves `.include`,
 * `.binclude` and `.binary` itself, so this runs before it starts: every directive in the entry and in the files it
 * includes must take a plain string literal, and the file it names (relative to the including file) must exist
 * inside the project directory after links are resolved. Limitation: the scan is textual. A path built by an
 * expression, a macro parameter or a symbol is refused because it cannot be checked, and a directive in a skipped
 * `.if` branch is checked as well.
 */
export function checkTassInputs(request: BuildRequest): void {
  const root = request.projectDir;
  const seen = new Set<string>();
  const visit = (file: string, depth: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (seen.size > MAX_SCANNED_FILES || depth > MAX_INCLUDE_DEPTH) throw new ToolValidationError("The sources include too many files or nest includes too deeply.", { path: "$.sources" });
    const rel = path.relative(root, file);
    for (const [index, line] of fs.readFileSync(file, "utf8").split(/\r?\n/).entries()) {
      const m = INCLUDE_DIRECTIVE.exec(line);
      if (!m) continue;
      const where = `${rel}:${index + 1}`;
      const literal = /^\s*(?:"([^"]*)"|'([^']*)')\s*(?:,|;|$)/.exec(m[2]!);
      if (!literal) throw new ToolValidationError(`${where}: .${m[1]!.toLowerCase()} must name its file with a plain string literal; an expression cannot be checked.`, { path: where });
      const requested = literal[1] ?? literal[2]!;
      let real: string;
      try {
        real = fs.realpathSync(path.resolve(path.dirname(file), requested));
      } catch {
        // A missing file is reported by 64tass, but only for a path that stays inside the project.
        if (!isWithin(root, path.resolve(path.dirname(file), requested))) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
        continue;
      }
      if (!isWithin(root, real)) throw new ToolValidationError(`${where}: ${requested} is outside the project directory.`, { path: where });
      if (m[1]!.toLowerCase() !== "binary" && fs.statSync(real).isFile()) visit(real, depth + 1);
    }
  };
  visit(fs.realpathSync(path.resolve(root, request.entry)), 0);
}

export const tass64Adapter: ToolchainAdapter = {
  kind: "64tass",
  tools: [{ name: "64tass", launcher: { kind: "executable", executable: "64tass", env: "C64BRIDGE_TOOL_64TASS" } }],
  async version(tool: ResolvedTool) {
    try {
      const { stdout, stderr } = await runProgram(tool, ["--version"], { cwd: path.dirname(tool.path), timeoutMs: 10_000 });
      return /V(\d+(?:\.\d+)*\S*)/.exec(`${stdout}\n${stderr}`)?.[1];
    } catch {
      return undefined;
    }
  },
  checkInputs: checkTassInputs,
  async build(request, tools): Promise<BuildOutput> {
    const tool = tools["64tass"]!;
    // Outputs go to a directory of the tool's own so that a failed run leaves no partial file in the build directory.
    const work = fs.mkdtempSync(path.join(request.outDir, ".64tass-"));
    try {
      const files = {
        prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), map: path.join(work, "out.map"),
        ...(request.listing ? { listing: path.join(work, "out.lst") } : {}),
      };
      const run = await runProgram(tool, tassArguments(request, files), { cwd: request.projectDir, ...(request.signal ? { signal: request.signal } : {}) });
      const text = `${run.stderr}\n${run.stdout}`;
      const { diagnostics, unparsed } = parseTassOutput(text);
      const hasError = diagnostics.some((d) => d.severity === "error");
      const readIf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
      const prg = run.code === 0 && !hasError ? readIf(files.prg) : undefined;
      const unexplained = !prg && !hasError;
      return {
        ok: prg !== undefined,
        diagnostics,
        ...(prg ? { prg: new Uint8Array(prg) } : {}),
        labels: tass64Adapter.parseLabels(readIf(files.labels)?.toString("utf8") ?? ""),
        placed: parseTassMap(readIf(files.map)?.toString("utf8") ?? ""),
        ...(files.listing && prg ? { listing: readIf(files.listing)?.toString("utf8") ?? "" } : {}),
        ...((unexplained || (unparsed.length > 0 && !prg)) ? { rawOutput: (run.timedOut ? "64tass timed out.\n" : "") + text.trim() } : {}),
      };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
  parseLabels: (text) => parseSymbolFile(text),
};
