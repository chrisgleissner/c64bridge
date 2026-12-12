import fs from "node:fs";
import path from "node:path";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";
import type { PlacedRange } from "../memoryMap.js";
import { physicalRealpath } from "./inputScan.js";
import {
  resolveLauncher, runProgram,
  type BuildDiagnostic, type BuildOutput, type BuildRequest, type ResolvedTool, type ToolchainAdapter,
} from "../toolchain.js";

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
      if (BLOCKED_MACROS.has(name)) throw new ToolValidationError(`oscar64 may not define or undefine ${name}; it is a directive or #embed word.`, { path: "$.toolchain.options.defines" });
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

const MAX_INCLUDE_DEPTH = 32;
const MAX_SCANNED_FILES = 2000;

/** Words that `#embed` accepts before the file name (Scanner.cpp of oscar64 f38a1f2; the documented ones plus `ctm_material`). */
const EMBED_WORDS = new Set([
  "rle", "lzo", "word", "ctm_chars", "ctm_material", "ctm_attr1", "ctm_attr2", "ctm_tiles8", "ctm_tiles8sw", "ctm_tiles16",
  "ctm_map8", "ctm_map16", "spd_sprites", "spd_tiles",
]);
/** Names that a macro may not take: an `#embed` word could be replaced by a string with another file name. */
const BLOCKED_MACROS = new Set([...EMBED_WORDS, "include", "embed", "pragma", "compile"]);
const EMBED_NUMBER = /^(?:0[xX][0-9A-Fa-f]+|\d+)[uUlL]*$/;

/**
 * The text as the compiler's scanner sees it before it looks at a directive: lines ending in a backslash are joined
 * with the next one, `//` comments end at the line end, and `/* *\/` comments become one space (their line breaks
 * stay). Comment markers inside string and character literals are text. Each result keeps the number of the physical
 * line where it starts.
 */
export function oscar64LogicalLines(text: string): Array<{ line: number; code: string }> {
  const source = text.replace(/\r\n?/g, "\n");
  const lines: Array<{ line: number; code: string }> = [];
  let code = "";
  let start = 1;
  let line = 1;
  let quote = "";
  let block = false;
  let comment = false;
  const flush = () => {
    lines.push({ line: start, code });
    code = "";
    start = line;
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "\\" && next === "\n") {
      i++;
      line++;
      continue;
    }
    if (ch === "\n") {
      line++;
      quote = "";
      comment = false;
      flush();
      continue;
    }
    if (block) {
      if (ch === "*" && next === "/") {
        block = false;
        i++;
      }
      continue;
    }
    if (comment) continue;
    if (quote) {
      code += ch;
      if (ch === "\\" && next !== undefined && next !== "\n") {
        code += next;
        i++;
      } else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "*") {
      block = true;
      code += " ";
      i++;
    } else if (ch === "/" && next === "/") comment = true;
    else {
      if (ch === "\"" || ch === "'") quote = ch;
      code += ch;
    }
  }
  flush();
  return lines;
}

/** Positions of `#` outside string and character literals. */
function hashPositions(code: string): number[] {
  const positions: number[] = [];
  let quote = "";
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === "\"" || ch === "'") quote = ch;
    else if (ch === "#") positions.push(i);
  }
  return positions;
}

interface FileRequest {
  line: number;
  kind: "include" | "embed" | "compile";
  name: string;
  angle: boolean;
}

/**
 * The files that a source reads, with a ToolValidationError for text that cannot be checked. A directive may only
 * start a line (the compiler also recognises one after other tokens, which is refused here); `#include` and
 * `#embed` take a string literal or an angle-bracket name, `#embed` only integers and the known format words before
 * it, `#pragma compile` a string literal, and `#line` may not set a file name (it changes the base of `#pragma compile`).
 */
export function oscar64FileRequests(text: string, label: string): FileRequest[] {
  const requests: FileRequest[] = [];
  for (const { line, code } of oscar64LogicalLines(text)) {
    const where = `${label}:${line}`;
    for (const at of hashPositions(code)) {
      const m = /^#\s*(include|embed|pragma\s+compile|line|define|undef|assign)\b/.exec(code.slice(at));
      if (!m) continue;
      const directive = m[1]!.replace(/\s+/g, " ");
      const shown = directive === "pragma compile" ? "#pragma compile" : `#${directive}`;
      if (directive === "define" || directive === "undef" || directive === "assign") {
        const macro = /^\s*([A-Za-z_]\w*)/.exec(code.slice(at + m[0].length))?.[1];
        if (macro !== undefined && BLOCKED_MACROS.has(macro)) {
          throw new ToolValidationError(`${where}: #${directive} ${macro}: a source may not define or undefine ${macro}; it is a directive or #embed word, and a macro could replace it with another file name.`, { path: where });
        }
        continue;
      }
      if (code.slice(0, at).trim() !== "") throw new ToolValidationError(`${where}: ${shown} must start its line; the compiler also accepts it after other tokens, which cannot be checked.`, { path: where });
      const rest = code.slice(at + m[0].length);
      if (directive === "line") {
        if (rest.includes("\"")) throw new ToolValidationError(`${where}: #line with a file name changes where #pragma compile looks for files and cannot be checked.`, { path: where });
        continue;
      }
      const plain = `${where}: ${shown} must name its file with a plain string literal${directive === "pragma compile" ? "" : " or <name>"}; an expression cannot be checked.`;
      let name: string;
      let angle = false;
      if (directive === "pragma compile") {
        const literal = /^\s*\(\s*"([^"\\\n]*)"\s*\)\s*$/.exec(rest);
        if (!literal) throw new ToolValidationError(plain, { path: where });
        name = literal[1]!;
      } else {
        let tail = rest;
        if (directive === "embed") {
          let numbers = true;
          for (;;) {
            const word = /^\s*([A-Za-z0-9_$]+)/.exec(tail);
            if (!word) break;
            const isNumber = EMBED_NUMBER.test(word[1]!);
            if (!(isNumber && numbers) && !EMBED_WORDS.has(word[1]!)) {
              throw new ToolValidationError(`${where}: ${word[1]} is not an #embed format word or a number; a macro cannot be checked.`, { path: where });
            }
            if (!isNumber) numbers = false;
            tail = tail.slice(word[0].length);
          }
        }
        const quoted = /^\s*"([^"\\\n]*)"\s*$/.exec(tail);
        const bracketed = quoted ? null : /^\s*<([^>\\\n]*)>\s*$/.exec(tail);
        if (!quoted && !bracketed) {
          if (/\\/.test(tail) && /^\s*[<"]/.test(tail)) throw new ToolValidationError(`${where}: a file name with a backslash cannot be checked.`, { path: where });
          throw new ToolValidationError(plain, { path: where });
        }
        name = (quoted ?? bracketed)![1]!;
        angle = bracketed !== null;
      }
      if (name === "") throw new ToolValidationError(`${where}: ${shown} names an empty file.`, { path: where });
      requests.push({ line, kind: directive === "pragma compile" ? "compile" : directive as "include" | "embed", name, angle });
    }
  }
  return requests;
}

/** Real path of an existing file or directory, resolving links as the operating system does for the string; undefined when it does not exist. */
function existingPath(candidate: string): string | undefined {
  try {
    return physicalRealpath(candidate);
  } catch {
    return undefined;
  }
}

/** The compiler's own directories: the directory above `bin` (a search path of the compiler) and its `include` directory. */
export function oscar64Directories(): { root: string; include: string } | undefined {
  const tool = resolveLauncher(oscar64Adapter.tools[0]!);
  if (!tool) return undefined;
  try {
    // The compiler locates itself through /proc/self/exe, which is the real path of the executable.
    const root = path.dirname(path.dirname(fs.realpathSync.native(tool.path)));
    const include = fs.realpathSync.native(path.join(root, "include"));
    return { root, include };
  } catch {
    return undefined;
  }
}

/**
 * Refuses an oscar64 project whose sources read files outside the project directory. The scan follows what the
 * compiler does: it runs in a work directory below `request.outDir` and looks a quoted name up relative to that
 * working directory, then the including file's directory, then its own directory, its `include` directory and
 * `include/oscar64`; an angle-bracket name skips the including file's directory. The first existing file is read, and it
 * must be inside the project or inside the compiler's include directory. A name that exists nowhere must lie inside
 * the project relative to the including file. `#pragma compile` is resolved relative to the compiling file only. Files
 * in the project are scanned in turn; embedded files and compiler headers are not. See `oscar64FileRequests` for the
 * accepted forms.
 */
export function checkOscar64Inputs(request: BuildRequest, directories: { root: string; include: string } | null = oscar64Directories() ?? null): void {
  oscar64Options(request);
  const projectDir = request.projectDir;
  const outDir = request.outDir ?? path.join(projectDir, "build");
  // The compiler's work directory is a new empty directory below outDir; only a leading ".." leaves it, so a lexical
  // resolution against a placeholder with the same depth gives the same files.
  const work = path.join(outDir, ".oscar64-work");
  const inProject = (real: string) => isWithin(projectDir, real);
  const inCompilerHeaders = (real: string) => directories !== null && isWithin(directories.include, real);
  const seen = new Set<string>();
  const visit = (file: string, depth: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (seen.size > MAX_SCANNED_FILES || depth > MAX_INCLUDE_DEPTH) throw new ToolValidationError("The sources include too many files or nest includes too deeply.", { path: "$.sources" });
    const rel = path.relative(projectDir, file);
    const fileDir = path.dirname(file);
    for (const wanted of oscar64FileRequests(fs.readFileSync(file, "utf8"), rel)) {
      const { name, kind, angle } = wanted;
      const where = `${rel}:${wanted.line}`;
      const outside = () => new ToolValidationError(`${where}: ${name} is outside the project directory.`, { path: where });
      if (angle && (path.isAbsolute(name) || name.split("/").includes("..") || name.includes("\\")) ) {
        throw new ToolValidationError(`${where}: <${name}> is not allowed; an angle-bracket name may not be absolute or contain "..".`, { path: where });
      }
      if (path.isAbsolute(name)) throw outside();
      if (!isPlainRelativeName(name)) {
        throw new ToolValidationError(`${where}: ${name} is not a plain relative path: segments may use only letters, digits and _+.- , must not be empty or ".", and ".." may only start the name.`, { path: where });
      }
      if (kind !== "compile" && directories === null) {
        throw new ToolValidationError(`${where}: ${name} cannot be checked because the compiler cannot locate the oscar64 installation (its include directory is one of the search paths).`, { path: where });
      }
      // Every directory in which the compiler may look for the name, in any order.
      const candidates: string[] = [];
      if (kind === "compile") candidates.push(`${fileDir}/${name}`);
      else {
        candidates.push(path.resolve(work, name));
        if (!angle) candidates.push(`${fileDir}/${name}`);
        candidates.push(`${directories!.root}/${name}`, `${directories!.include}/${name}`, `${directories!.include}/oscar64/${name}`);
      }
      const found = [...new Set(candidates.map(existingPath).filter((real): real is string => real !== undefined))];
      for (const real of found) {
        if (!inProject(real) && !(kind !== "compile" && inCompilerHeaders(real))) throw outside();
      }
      if (found.length === 0) {
        // Nothing is read. A missing project file is reported by the compiler; a name that leaves the project is not accepted.
        if (angle) throw new ToolValidationError(`${where}: <${name}> was not found in the compiler include directory.`, { path: where });
        if (!inProject(path.resolve(fileDir, name))) throw outside();
        continue;
      }
      if (kind !== "embed") {
        for (const real of found) if (inProject(real) && fs.statSync(real).isFile()) visit(real, depth + 1);
      }
    }
  };
  const entry = existingPath(path.resolve(projectDir, request.entry));
  if (entry === undefined || !inProject(entry)) throw new ToolValidationError(`${request.entry} is outside the project directory.`, { path: "$.sources" });
  visit(entry, 0);
}

const NAME_SEGMENT = /^[A-Za-z0-9_+.-]+$/;

/** A relative name whose segments are plain (letters, digits, `_+.-`; not empty, not `.`), with `..` only before the other segments. */
function isPlainRelativeName(name: string): boolean {
  let leading = true;
  for (const segment of name.split("/")) {
    if (segment === "..") {
      if (!leading) return false;
      continue;
    }
    leading = false;
    if (segment === "." || !NAME_SEGMENT.test(segment)) return false;
  }
  return true;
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
    // The compiler also runs there (an empty directory) with an absolute entry: it looks up a name relative to the
    // working directory first, and in the project directory that would reach files above the project.
    const work = fs.mkdtempSync(path.join(request.outDir, ".oscar64-"));
    try {
      const files = { prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), map: path.join(work, "out.map"), listing: path.join(work, "out.asm") };
      const run = await runProgram(tool, oscar64Arguments(options, path.join(request.projectDir, request.entry), files), { cwd: work, ...(request.signal ? { signal: request.signal } : {}) });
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
