import fs from "node:fs";
import path from "node:path";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import type { PlacedRange, WrittenStatement } from "../memoryMap.js";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";
import { checkProjectInputs, physicalRealpath, type InputDirective } from "./inputScan.js";
import {
  removeWorkDirectory, runProgram,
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

/**
 * Rows of the 64tass memory map: `Data:  64  $2000-$203f  $0040  sprites`. Gap rows are skipped.
 *
 * A section with a gap or with a nested section is a group: a `Section:` row with its name (`.main`, or `.-main` when
 * groups follow inside it), then its blocks, whose name column starts with one `|` per enclosing group. A block
 * without a name of its own belongs to the innermost of these groups. Nested sections are named `main.tables`; they
 * count for the outermost section, because that is the one a manifest segment can name.
 */
export function parseTassMap(text: string): PlacedRange[] {
  const placed: PlacedRange[] = [];
  const groups: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(Data|Section):\s+(\d+)\s+\$([0-9a-f]+)-\$([0-9a-f]+)\s+\$[0-9a-f]+\s*(\|*)\s*(\S*)\s*$/i.exec(line);
    if (!m) continue;
    const depth = m[5]!.length;
    if (m[1]!.toLowerCase() === "section") {
      groups[depth] = m[6]!.replace(/^\.-*/, "");
      continue;
    }
    const name = (m[6] || (depth > 0 ? groups[depth - 1] : undefined))?.split(".")[0];
    placed.push({ start: parseInt(m[3]!, 16), end: parseInt(m[4]!, 16), bytes: Number(m[2]), ...(name ? { name } : {}) });
  }
  return placed;
}

/**
 * Output per statement from the 64tass listing. A row begins with `.` (instruction) or `>` (data) and the address in the
 * output file; a source with `.logical` or `.virtual` has the address at which the code runs as a second column. Rows without bytes reserve space
 * or belong to `.virtual`. Rows without source text continue the statement above; a run of equal rows is shortened to
 * `;  ...repeated 6 times (96 bytes)...`.
 */
export function parseTassListing(text: string): WrittenStatement[] {
  const written: WrittenStatement[] = [];
  let current: WrittenStatement | undefined;
  for (const line of text.split(/\r?\n/)) {
    const repeated = /^;\s*\.\.\.repeated \d+ times? \((\d+) bytes?\)\.\.\./.exec(line);
    if (repeated) {
      if (current) current.end += Number(repeated[1]);
      continue;
    }
    const row = /^([.>])([0-9a-f]{4,6})(?:\t(?:[0-9a-f]{4,6})?)?\t([0-9a-f]{2}(?: [0-9a-f]{2})*)(\t.*)?$/i.exec(line);
    if (!row) {
      current = undefined;
      continue;
    }
    const start = parseInt(row[2]!, 16);
    const bytes = row[3]!.split(" ").length;
    const source = row[4]?.trim() ?? "";
    if (current && source === "" && start === current.end + 1) {
      current.end += bytes;
      continue;
    }
    // An instruction row has the disassembly in front of the source text.
    const instruction = row[1] === ".";
    current = { start, end: start + bytes - 1, instruction, text: instruction ? source.replace(/^[^\t]*\t+/, "") : source };
    written.push(current);
  }
  return written;
}

const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;

/**
 * The argument list comes from this fixed table. Manifest options are limited to `caseSensitive` (default true),
 * `warnings` (default true: `-Wall` without the warning about `lsr` for `lsr a`, the spelling of most sources) and `defines` (name to number or identifier); everything else is rejected.
 */
export function tassArguments(request: BuildRequest, files: { prg: string; labels: string; numeric?: string; map: string; listing?: string; reads?: string }): string[] {
  const options = request.manifest.toolchain.options ?? {};
  for (const key of Object.keys(options)) {
    if (!["caseSensitive", "warnings", "defines"].includes(key)) throw new ToolValidationError(`Unknown 64tass option ${key}; allowed: caseSensitive, warnings, defines.`);
  }
  const args = ["-q", "--no-caret-diag"];
  if (options.caseSensitive !== false) args.push("-C");
  if (options.warnings !== false) args.push("-Wall", "-Wno-implied-reg");
  const defines = options.defines;
  if (defines !== undefined) {
    if (typeof defines !== "object" || defines === null || Array.isArray(defines)) throw new ToolValidationError("64tass option defines must be an object.", { path: "$.toolchain.options.defines" });
    for (const [name, value] of Object.entries(defines)) {
      const text = String(value);
      if (!SAFE_DEFINE_NAME.test(name) || !SAFE_DEFINE_VALUE.test(text)) throw new ToolValidationError(`64tass define ${name} is not a plain name and number or identifier.`);
      args.push("-D", `${name}=${text}`);
    }
  }
  // The first list has the memory locations only; the second one also has the names defined with `=`, such as `lives = $02`.
  args.push("--vice-labels", "-l", files.labels, ...(files.numeric ? ["--vice-labels-numeric", "-l", files.numeric] : []), `--map=${files.map}`, ...(files.listing ? ["-L", files.listing] : []), ...(files.reads ? ["-M", files.reads] : []), "-o", files.prg, request.entry);
  return args;
}

/** A directive that is no part of a name such as `music.binary`, or a call of the function `binary`. */
const TASS_READS = /(?<![\w.)\]])\.(include|binclude|binary)\b|(?<![\w.])(binary)\s*\(/gi;

/** The line up to its comment, with the characters of every string replaced, so that a position in it is one in the line. */
function withoutTexts(line: string): string {
  return line.replace(/"[^"]*"?|'[^']*'?|;.*$/g, (part) => (part.startsWith(";") ? "" : "_".repeat(part.length)));
}

const TASS_DIRECTIVE: InputDirective = {
  *uses(line) {
    for (const match of withoutTexts(line).matchAll(TASS_READS)) {
      yield { name: (match[1] ?? match[2]!).toLowerCase(), rest: line.slice(match.index + match[0].length), ...(match[2] ? { call: true } : {}) };
    }
  },
  binary: new Set(["binary"]),
};

/** The files of a rule for `make` as 64tass writes it with `-M`. */
export function dependenciesOf(rule: string): string[] {
  const files = rule.replace(/\\\r?\n/g, " ").replace(/^.*?:\s/s, "").match(/(?:\\.|[^\s\\])+/g) ?? [];
  return files.map((file) => file.replace(/\\(.)/g, "$1").replace(/\$\$/g, "$"));
}

/**
 * Refuses the result of a run that read a file it may not read. The textual check before the run cannot see a directive whose name
 * comes from a macro parameter; the list of 64tass has every file. Without a list, after a fatal error, `fatal` is true: then only
 * the last message may be shown, because the others can quote such a file.
 */
export function checkTassDependencies(ruleFile: string, cwd: string, permits: (real: string) => boolean): { fatal: boolean } {
  if (!fs.existsSync(ruleFile)) return { fatal: true };
  for (const file of dependenciesOf(fs.readFileSync(ruleFile, "utf8"))) {
    let real: string | undefined;
    try { real = physicalRealpath(path.resolve(cwd, file)); } catch { /* its name cannot be read back, so it cannot be checked */ }
    if (real === undefined || !permits(real)) throw new ToolValidationError(`${file} is outside the project directory.`, { path: file });
  }
  return { fatal: false };
}

/**
 * Refuses a 64tass project whose sources read files outside the project directory. 64tass resolves `.include`,
 * `.binclude` and `.binary` itself, so this runs before it starts; see `checkProjectInputs` for the rules and the
 * limits of the textual scan.
 */
export function checkTassInputs(request: BuildRequest, permits?: (real: string) => boolean): void {
  checkProjectInputs(request.projectDir, [request.entry], TASS_DIRECTIVE, { continued: true, ...(permits ? { permits } : {}) });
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
        prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), numeric: path.join(work, "numeric.lbl"), map: path.join(work, "out.map"), listing: path.join(work, "out.lst"), reads: path.join(work, "out.dep"),
      };
      const run = await runProgram(tool, tassArguments(request, files), { cwd: request.projectDir, ...(request.signal ? { signal: request.signal } : {}) });
      const { fatal } = checkTassDependencies(files.reads, request.projectDir, (real) => isWithin(request.projectDir, real));
      const text = `${run.stderr}\n${run.stdout}`;
      const parsed = parseTassOutput(text);
      const diagnostics = fatal ? parsed.diagnostics.slice(-1) : parsed.diagnostics;
      const unparsed = fatal ? [] : parsed.unparsed;
      const hasError = diagnostics.some((d) => d.severity === "error");
      const readIf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
      const prg = run.code === 0 && !hasError ? readIf(files.prg) : undefined;
      const unexplained = !prg && !hasError;
      const listing = prg ? readIf(files.listing)?.toString("utf8") ?? "" : "";
      return {
        ok: prg !== undefined,
        diagnostics,
        ...(prg ? { prg: new Uint8Array(prg) } : {}),
        labels: tass64Adapter.parseLabels(readIf(files.labels)?.toString("utf8") ?? ""),
        constants: tass64Adapter.parseLabels(readIf(files.numeric)?.toString("utf8") ?? ""),
        placed: parseTassMap(readIf(files.map)?.toString("utf8") ?? ""),
        written: parseTassListing(listing),
        ...(request.listing && prg ? { listing } : {}),
        ...((unexplained || (unparsed.length > 0 && !prg)) ? { rawOutput: (run.timedOut ? "64tass timed out.\n" : "") + text.trim() } : {}),
      };
    } finally {
      removeWorkDirectory(work);
    }
  },
  parseLabels: (text) => parseSymbolFile(text),
};
