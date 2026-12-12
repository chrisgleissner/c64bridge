import fs from "node:fs";
import path from "node:path";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";
import type { PlacedRange } from "../memoryMap.js";
import {
  runProgram,
  type BuildDiagnostic, type BuildOutput, type BuildRequest, type ResolvedTool, type ToolchainAdapter,
} from "../toolchain.js";
import { checkProjectInputs, type InputDirective } from "./inputScan.js";

/** `<absolute path>(<line>, <column>) : error 3005: message`, the form of a diagnostic that refers to a source file. */
const FILE_DIAGNOSTIC = /^(.+)\((\d+), (\d+)\) : (error|warning) (\d+): (.*)$/;
/** `oscar64: error 3004: message`, a diagnostic without a file (command line, missing source file). */
const PLAIN_DIAGNOSTIC = /^oscar64: (error|warning) (\d+): (.*)$/;

/**
 * Parses the diagnostics of oscar64 1.32. A file inside `projectDir` is reported relative to it (with `/`), any
 * other path stays as printed. The message keeps oscar64's own code (`error 3005: ...`). Lines that match neither
 * form are returned in `unparsed`.
 */
export function parseOscar64Output(text: string, projectDir: string): { diagnostics: BuildDiagnostic[]; unparsed: string[] } {
  const diagnostics: BuildDiagnostic[] = [];
  const unparsed: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const located = FILE_DIAGNOSTIC.exec(line);
    if (located) {
      const file = located[1]!;
      const inside = path.isAbsolute(file) && isWithin(projectDir, file);
      diagnostics.push({
        file: inside ? path.relative(projectDir, file).split(path.sep).join("/") : file,
        line: Number(located[2]), column: Number(located[3]),
        severity: located[4] === "warning" ? "warning" : "error", message: `${located[4]} ${located[5]}: ${located[6]!.trim()}`, tool: "oscar64",
      });
      continue;
    }
    const plain = PLAIN_DIAGNOSTIC.exec(line);
    if (plain) {
      diagnostics.push({ file: "", line: 0, severity: plain[1] === "warning" ? "warning" : "error", message: `${plain[1]} ${plain[2]}: ${plain[3]!.trim()}`, tool: "oscar64" });
      continue;
    }
    unparsed.push(line);
  }
  return { diagnostics, unparsed };
}

/** Section types that occupy RAM in the final program. ZEROPAGE and SSTACK hold no program bytes in the map's address space. */
const PLACED_TYPES = new Set(["DATA", "BSS", "HEAP", "STACK"]);

/**
 * Rows of the `sections` block of an oscar64 map (`0880 - 0891 : DATA, code`; start inclusive, end exclusive) as
 * unnamed placed ranges with an inclusive end. Types DATA, BSS, HEAP and STACK with a size above 0 are kept. HEAP and
 * STACK are kept because they occupy RAM: the memory-map check must flag a VIC bank or a data segment that the
 * manifest declares inside them. ZEROPAGE and SSTACK are skipped.
 */
export function parseOscar64Map(text: string): PlacedRange[] {
  const placed: PlacedRange[] = [];
  let inSections = false;
  for (const line of text.split(/\r?\n/)) {
    if (!inSections) {
      inSections = line.trim() === "sections";
      continue;
    }
    if (line.trim() === "") break;
    const m = /^([0-9A-Fa-f]+) - ([0-9A-Fa-f]+) : ([A-Z]+),/.exec(line);
    if (!m || !PLACED_TYPES.has(m[3]!)) continue;
    const start = parseInt(m[1]!, 16);
    const end = parseInt(m[2]!, 16);
    if (end <= start) continue;
    placed.push({ start, end: end - 1, bytes: end - start });
  }
  return placed;
}

const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;
const ALLOWED_OPTIONS = ["optimize", "defines"];
const OPTIMIZE_LEVELS = ["O0", "O1", "O2", "O3", "Os"];

export interface Oscar64Options {
  /** Optimisation level; absent when the compiler default applies. */
  optimize?: string;
  defines: Array<[string, string]>;
  /** The entry is a C++ file, compiled with `-pp`. */
  cpp: boolean;
}

/**
 * Validates `toolchain.options` of an oscar64 project: `optimize` (`O0`, `O1`, `O2`, `O3` or `Os`) and `defines`
 * (name to number or identifier). Everything else is rejected. The entry must be a `.c` or `.cpp` file.
 */
export function oscar64Options(request: Pick<BuildRequest, "entry" | "manifest">): Oscar64Options {
  const options = request.manifest.toolchain.options ?? {};
  for (const key of Object.keys(options)) {
    if (!ALLOWED_OPTIONS.includes(key)) throw new ToolValidationError(`Unknown oscar64 option ${key}; allowed: ${ALLOWED_OPTIONS.join(", ")}.`, { path: "$.toolchain.options" });
  }
  const extension = path.extname(request.entry).toLowerCase();
  if (extension !== ".c" && extension !== ".cpp") throw new ToolValidationError("The oscar64 entry must be a .c or .cpp file.", { path: "$.entry" });
  const result: Oscar64Options = { defines: [], cpp: extension === ".cpp" };
  if (options.optimize !== undefined) {
    if (typeof options.optimize !== "string" || !OPTIMIZE_LEVELS.includes(options.optimize)) {
      throw new ToolValidationError(`oscar64 option optimize must be one of ${OPTIMIZE_LEVELS.join(", ")}.`, { path: "$.toolchain.options.optimize" });
    }
    result.optimize = options.optimize;
  }
  if (options.defines !== undefined) {
    const value = options.defines;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ToolValidationError("oscar64 option defines must be an object.", { path: "$.toolchain.options.defines" });
    for (const [name, raw] of Object.entries(value)) {
      if (typeof raw !== "number" && typeof raw !== "string") throw new ToolValidationError(`oscar64 define ${name} must be a number or a string.`, { path: "$.toolchain.options.defines" });
      const text = String(raw);
      if (!SAFE_DEFINE_NAME.test(name) || !SAFE_DEFINE_VALUE.test(text)) throw new ToolValidationError(`oscar64 define ${name} is not a plain name and number or identifier.`, { path: "$.toolchain.options.defines" });
      result.defines.push([name, text]);
    }
  }
  return result;
}

/**
 * Arguments of the oscar64 run (fixed table, no shell): `-n -g [-O<level>] [-pp] [-dNAME=value]... -o=<prg> entry`.
 * Oscar64 takes the output name after `=`; it writes `.lbl`, `.map` and `.asm` files next to the PRG.
 */
export function oscar64Arguments(options: Oscar64Options, entry: string, files: { prg: string }): string[] {
  const args = ["-n", "-g"];
  if (options.optimize) args.push(`-${options.optimize}`);
  if (options.cpp) args.push("-pp");
  for (const [name, value] of options.defines) args.push(`-d${name}=${value}`);
  args.push(`-o=${files.prg}`, entry);
  return args;
}

const OSCAR64_DIRECTIVES: InputDirective = {
  pattern: [
    // Angle brackets name a system header, which is not checked.
    /^\s*#\s*(include)\b(?!\s*<)(.*)$/,
    /^\s*#\s*pragma\s+(compile)\s*\((.*)$/,
    // `#embed [size [skip]] [format] "file"`: the words and numbers before the file are skipped.
    /^\s*#\s*(embed)\b(?!(?:\s+\w+)*\s*<)(?:\s+\w+)*(.*)$/,
  ],
  binary: new Set(["embed"]),
  label: (name) => (name === "compile" ? "#pragma compile" : `#${name}`),
};

/**
 * Refuses an oscar64 project whose sources read files outside the project directory: `#include "file"`,
 * `#pragma compile("file")` and the quoted file of `#embed` must name their file with a plain string literal.
 * Included and compiled files are scanned in turn; embedded files are only checked. Angle-bracket forms name
 * system files and are not checked. See `checkProjectInputs` for the limits of the textual scan.
 */
export function checkOscar64Inputs(request: BuildRequest): void {
  oscar64Options(request);
  checkProjectInputs(request.projectDir, [request.entry], OSCAR64_DIRECTIVES);
}

export const oscar64Adapter: ToolchainAdapter = {
  kind: "oscar64",
  tools: [{ name: "oscar64", launcher: { kind: "executable", executable: "oscar64", env: "C64BRIDGE_TOOL_OSCAR64" } }],
  async version(tool: ResolvedTool) {
    try {
      // `-v` without a source file prints `Starting oscar64 1.32.273` and exits.
      const { stdout, stderr } = await runProgram(tool, ["-v"], { cwd: path.dirname(tool.path), timeoutMs: 10_000 });
      return /oscar64 (\d+(?:\.\d+)*)/.exec(`${stdout}\n${stderr}`)?.[1];
    } catch {
      return undefined;
    }
  },
  checkInputs: checkOscar64Inputs,
  async build(request, tools): Promise<BuildOutput> {
    const tool = tools.oscar64!;
    const options = oscar64Options(request);
    // Outputs go to a directory of the tool's own so that a failed run leaves no partial file in the build directory.
    const work = fs.mkdtempSync(path.join(request.outDir, ".oscar64-"));
    try {
      const files = { prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), map: path.join(work, "out.map"), listing: path.join(work, "out.asm") };
      const run = await runProgram(tool, oscar64Arguments(options, request.entry, files), { cwd: request.projectDir, ...(request.signal ? { signal: request.signal } : {}) });
      const text = `${run.stderr}\n${run.stdout}`;
      const { diagnostics, unparsed } = parseOscar64Output(text, request.projectDir);
      const hasError = diagnostics.some((d) => d.severity === "error");
      const readIf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
      const prg = run.code === 0 && !hasError ? readIf(files.prg) : undefined;
      const unexplained = !prg && !hasError;
      return {
        ok: prg !== undefined,
        diagnostics,
        ...(prg ? { prg: new Uint8Array(prg) } : {}),
        labels: oscar64Adapter.parseLabels(readIf(files.labels)?.toString("utf8") ?? ""),
        placed: parseOscar64Map(readIf(files.map)?.toString("utf8") ?? ""),
        ...(request.listing && prg ? { listing: readIf(files.listing)?.toString("utf8") ?? "" } : {}),
        ...((unexplained || (unparsed.length > 0 && !prg)) ? { rawOutput: (run.timedOut ? "oscar64 timed out.\n" : "") + text.trim() } : {}),
      };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  },
  parseLabels: (text) => parseSymbolFile(text),
};
