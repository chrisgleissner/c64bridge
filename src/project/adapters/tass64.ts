import fs from "node:fs";
import path from "node:path";
import { prgEntryAddress } from "../../tools/translation/assembler.js";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import type { PlacedRange, WrittenStatement } from "../memoryMap.js";
import { ToolValidationError } from "../../tools/errors.js";
import { isWithin } from "../../hostPaths.js";
import type { ProjectManifest } from "../manifest.js";
import { namedTassOptions, notUsed, SAFE_DEFINE_NAME, SAFE_DEFINE_VALUE } from "./tassOptions.js";
import { checkProjectInputs, physicalRealpath, type CheckInputsOptions, type InputDirective, type InputUse } from "./inputScan.js";
import {
  removeWorkDirectory, runProgram, TOOL_TIMEOUT_MS,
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

const FLAGS = { ascii: "-a", longBranch: "-B", undocumented: "-i" } as const;
const ALLOWED_OPTIONS = ["caseSensitive", "warnings", ...Object.keys(FLAGS), "defines"];

/**
 * The argument list comes from this fixed table. Manifest options are limited to `caseSensitive` (default true),
 * `warnings` (default true: `-Wall` without the warning about `lsr` for `lsr a`, the spelling of most sources), `ascii`, `longBranch` and
 * `undocumented` (default: what the entry source names in a comment, see `tassOptions.ts`) and `defines` (name to number or identifier); everything else is rejected.
 */
export function tassArguments(request: BuildRequest, files: { prg: string; labels: string; numeric?: string; map: string; listing?: string; reads?: string; search?: readonly string[] }): string[] {
  const options = request.manifest.toolchain.options ?? {};
  for (const key of Object.keys(options)) {
    if (!ALLOWED_OPTIONS.includes(key)) throw new ToolValidationError(`Unknown 64tass option ${key}; allowed: ${ALLOWED_OPTIONS.join(", ")}.`);
  }
  const args = ["-q", "--no-caret-diag"];
  if (options.caseSensitive !== false) args.push("-C");
  if (options.warnings !== false) args.push("-Wall", "-Wno-implied-reg");
  args.push("-Wunused-label"); // see loneNames
  for (const [option, flag] of Object.entries(FLAGS)) {
    const value = options[option];
    if (value !== undefined && typeof value !== "boolean") throw new ToolValidationError(`64tass option ${option} must be true or false.`, { path: `$.toolchain.options.${option}` });
    if (value) args.push(flag);
  }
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
  args.push("--vice-labels", "-l", files.labels, ...(files.numeric ? ["--vice-labels-numeric", "-l", files.numeric] : []), `--map=${files.map}`, ...(files.listing ? ["-L", files.listing] : []), ...(files.reads ? ["-M", files.reads] : []), "-o", files.prg);
  for (const directory of files.search ?? []) args.push("-I", directory);
  // A name that begins with - or @ would be an option or a list of arguments.
  args.push(/^[-@]/.test(request.entry) ? `./${request.entry}` : request.entry);
  return args;
}

/** A directive that is no part of a name such as `music.binary`, or a call of the function `binary`. */
const TASS_READS = /(?<![\w.)\]])\.(include|binclude|binary)\b|(?<![\w.])(binary)\s*\(/gi;

/** The line up to its comment, with the characters of every string replaced, so that a position in it is one in the line. */
function withoutTexts(line: string): string {
  return line.replace(/"[^"]*"?|'[^']*'?|;.*$/g, (part) => (part.startsWith(";") ? "" : "_".repeat(part.length)));
}

/** The manifest with the options that the entry source names and the manifest leaves open. */
export function withNamedOptions(manifest: ProjectManifest, entryText: string): ProjectManifest {
  const named = namedTassOptions(entryText);
  if (!named) return manifest;
  const { caseSensitive: _, search: _search, unused: _unused, ...options } = named;
  return { ...manifest, toolchain: { ...manifest.toolchain, options: { ...options, ...manifest.toolchain.options } } };
}

/** A directive or a function whose name comes from a macro parameter, or the function `binary` under another name: the text does not show what is read. */
const TASS_HIDDEN = /\.[\\@]|[\\@][\w{}]+\s*\(|(?<![\w.])binary\b(?!\s*\()/i;
/** A label or a macro with the name `binary`, and an instruction that uses it. */
const OWN_BINARY = /^binary\b(?!\s*\()|(?<=^(?:\w+:?)?\s+(?:lda|ldx|ldy|sta|stx|sty|jsr|jmp|adc|sbc|and|ora|eor|cmp|cpx|cpy|inc|dec|bit|asl|lsr|rol|ror|b[a-z]{2})\s+)\(?binary\b(?!\s*\()|(?<=^\s+)#binary\b/i;

function* tassUses(bare: string, line: string): Generator<InputUse> {
  for (const match of bare.matchAll(TASS_READS)) {
    yield { name: (match[1] ?? match[2]!).toLowerCase(), rest: line.slice(match.index + match[0].length), ...(match[2] ? { call: true } : {}) };
  }
}

/** The files of a rule for `make` as 64tass writes it with `-M`. */
export function dependenciesOf(rule: string): string[] {
  const files = rule.replace(/\\\r?\n/g, " ").replace(/^.*?:\s/s, "").match(/(?:\\.|[^\s\\])+/g) ?? [];
  return files.map((file) => file.replace(/\\(.)/g, "$1").replace(/\$\$/g, "$"));
}

/** The lines of the sources for messages. `main` is known already; other names are relative to `directory`. */
export function lineReader(main: string, text: string, directory = "."): (file: string, line: number) => string {
  const files = new Map([[main, text.split(/\r?\n/)]]);
  return (file, line) => {
    if (!files.has(file)) {
      let lines: string[] = [];
      try { lines = fs.readFileSync(path.resolve(directory, file), "utf8").split(/\r?\n/); } catch { /* the message stands without the line */ }
      files.set(file, lines);
    }
    return files.get(file)![line - 1] ?? "";
  };
}

const INTERRUPTED = /compilation was interrupted/;

/** The error of a run that reached the time limit; 64tass says where it was when it is asked to end. */
export function stopped<T extends { readonly file: string; readonly line: number; readonly message: string }>(errors: readonly T[], timeoutMs: number, file: string): { file: string; line: number; message: string } {
  const message = `64tass was stopped after ${timeoutMs / 1000} seconds`;
  const place = errors.find((error) => INTERRUPTED.test(error.message));
  return place ? { ...place, message: `${message} here: does this loop end?` } : { file, line: 0, message };
}

/** 64tass goes on at address 0 behind $FFFF, and only warns. */
export const BEYOND = "Output passes $FFFF";
export const isBeyond = ({ message }: { readonly message: string }): boolean => message.includes("[-Wwrap-mem]");

const UNUSED_LABEL = / \[-Wunused-label\]$/;
const MOST_NAMES = 10;

/**
 * 64tass takes a misspelt instruction (`inxx`) for a label and says nothing. Of its warnings about unused labels those stay that
 * name a word alone in its line, as one warning; a label with a colon is meant as one. `isEntry` leaves out the start of the program.
 */
export function loneNames<T extends { readonly file: string; readonly line: number; readonly message: string }>(
  diagnostics: readonly T[], lineOf: (file: string, line: number) => string, isEntry: (name: string) => boolean = () => false,
): T[] {
  const lone = diagnostics.flatMap((diagnostic) => {
    const name = UNUSED_LABEL.test(diagnostic.message) ? /^\s*([A-Za-z_]\w*)\s*(?:;.*)?$/.exec(lineOf(diagnostic.file, diagnostic.line))?.[1] : undefined;
    return name === undefined || isEntry(name) ? [] : [{ diagnostic, name }];
  }).sort((a, b) => (a.diagnostic.file === b.diagnostic.file ? a.diagnostic.line - b.diagnostic.line : 0));
  const others = diagnostics.filter(({ message }) => !UNUSED_LABEL.test(message));
  const [first] = lone;
  if (!first) return others;
  const { file } = first.diagnostic;
  const names = lone.slice(0, MOST_NAMES).map(({ name, diagnostic: at }) => `${name} (${at.file === file ? "line " : `${path.basename(at.file)}:`}${at.line})`);
  const isOne = lone.length === 1;
  const message = `${isOne ? `"${first.name}" stands alone in a line and nothing refers to it` : `${lone.length} names stand alone in a line and nothing refers to them: ${names.join(", ")}${lone.length > MOST_NAMES ? ", ..." : ""}`}. `
    + `64tass takes ${isOne ? "it for a label" : "them for labels"}; if ${isOne ? "it" : "one"} is a misspelt instruction or a macro call without #, it is missing in the program. A colon behind ${isOne ? "the" : "a"} name silences this`;
  return [...others, { ...first.diagnostic, message }];
}

/**
 * Refuses the result of a run that read a file it may not read. The textual check before the run cannot see a directive whose name
 * comes from a macro parameter; the list of 64tass has every file. 64tass writes no list when it stops early. Then only messages about
 * permitted files count, and of a source that hides what it reads, or names a file that was not found, only the last one, because a message can quote what was read.
 */
export function permittedDiagnostics(
  diagnostics: readonly BuildDiagnostic[],
  { ruleFile, cwd, hidden, permits }: { ruleFile: string; cwd: string; hidden: boolean; permits: (real: string) => boolean },
): BuildDiagnostic[] {
  const realOf = (file: string): string | undefined => {
    try { return physicalRealpath(path.resolve(cwd, file)); } catch { return undefined; /* its name cannot be read back, so it cannot be checked */ }
  };
  if (!fs.existsSync(ruleFile)) {
    const known = diagnostics.filter(({ file }) => { const real = realOf(file); return real !== undefined && permits(real); });
    return hidden ? known.slice(-1) : known;
  }
  for (const file of dependenciesOf(fs.readFileSync(ruleFile, "utf8"))) {
    const real = realOf(file);
    if (real === undefined || !permits(real)) throw new ToolValidationError(`${file} is outside the project directory.`, { path: file });
  }
  return [...diagnostics];
}

/**
 * Refuses a 64tass project whose sources read files outside the project directory. 64tass resolves `.include`,
 * `.binclude` and `.binary` itself, so this runs before it starts; see `checkProjectInputs` for the rules and the
 * limits of the textual scan.
 */
export function checkTassInputs(request: Pick<BuildRequest, "projectDir" | "entry">, options: Pick<CheckInputsOptions, "permits" | "search" | "nameOf"> = {}): { hidden: boolean } {
  let hidden = false;
  const directive: InputDirective = {
    uses(line) {
      const bare = withoutTexts(line);
      hidden ||= TASS_HIDDEN.test(bare.replace(OWN_BINARY, ""));
      return tassUses(bare, line);
    },
    binary: new Set(["binary"]),
  };
  const { complete } = checkProjectInputs(request.projectDir, [request.entry], directive, { continued: true, ...options });
  return { hidden: hidden || !complete };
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
  checkInputs: (request) => { checkTassInputs(request); },
  async build(request, tools): Promise<BuildOutput> {
    const tool = tools["64tass"]!;
    // Outputs go to a directory of the tool's own so that a failed run leaves no partial file in the build directory.
    const work = fs.mkdtempSync(path.join(request.outDir, ".64tass-"));
    try {
      const files = {
        prg: path.join(work, "out.prg"), labels: path.join(work, "out.lbl"), numeric: path.join(work, "numeric.lbl"), map: path.join(work, "out.map"), listing: path.join(work, "out.lst"), reads: path.join(work, "out.dep"),
      };
      const entry = fs.readFileSync(path.join(request.projectDir, request.entry), "utf8");
      const timeoutMs = request.timeoutMs ?? TOOL_TIMEOUT_MS;
      const run = await runProgram(tool, tassArguments({ ...request, manifest: withNamedOptions(request.manifest, entry) }, files), { cwd: request.projectDir, timeoutMs, ...(request.signal ? { signal: request.signal } : {}) });
      const { hidden } = checkTassInputs(request);
      const text = `${run.stderr}\n${run.stdout}`;
      const readIf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
      const textIf = (file: string) => readIf(file)?.toString("utf8") ?? "";
      const { diagnostics: reported, unparsed } = parseTassOutput(text);
      const permitted = permittedDiagnostics(reported, { ruleFile: files.reads, cwd: request.projectDir, hidden, permits: (real) => isWithin(request.projectDir, real) });
      const labels = tass64Adapter.parseLabels(textIf(files.labels));
      const written = parseTassListing(textIf(files.listing));
      const linesOf = lineReader(request.entry, entry, request.projectDir);
      const bytes = readIf(files.prg);
      const start = bytes && bytes.length > 2 ? prgEntryAddress(bytes) : undefined;
      const diagnostics = loneNames(permitted, linesOf, (name) => labels.get(name) !== undefined && (labels.get(name) === start || labels.get(name) === written[0]?.start));
      const named = namedTassOptions(entry);
      const leftOut = [...(named?.unused ?? []), ...(named?.search ?? []).map((directory) => `-I ${directory}`)];
      if (leftOut.length > 0) diagnostics.push({ file: request.entry, line: 0, severity: "warning", message: notUsed(leftOut), tool: "64tass" });
      if (run.timedOut) diagnostics.splice(0, diagnostics.length, { ...stopped(diagnostics, timeoutMs, request.entry), severity: "error", tool: "64tass" });
      for (const [index, diagnostic] of diagnostics.entries()) if (isBeyond(diagnostic)) diagnostics[index] = { ...diagnostic, severity: "error", message: BEYOND };
      const hasError = diagnostics.some((d) => d.severity === "error");
      const prg = run.code === 0 && !hasError ? readIf(files.prg) : undefined;
      const unexplained = !prg && !hasError;
      const listing = prg ? textIf(files.listing) : "";
      return {
        ok: prg !== undefined,
        diagnostics,
        ...(prg ? { prg: new Uint8Array(prg) } : {}),
        labels,
        constants: tass64Adapter.parseLabels(textIf(files.numeric)),
        placed: parseTassMap(textIf(files.map)),
        written: prg ? written : [],
        ...(request.listing && prg ? { listing } : {}),
        ...((unexplained || (unparsed.length > 0 && !prg && diagnostics.length === reported.length)) ? { rawOutput: (run.timedOut ? "64tass timed out.\n" : "") + text.trim() } : {}),
      };
    } finally {
      removeWorkDirectory(work);
    }
  },
  parseLabels: (text) => parseSymbolFile(text),
};
