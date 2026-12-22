import fs from "node:fs";
import path from "node:path";
import { parseSymbolFile } from "../../tools/translation/symbolRegistry.js";
import { ToolValidationError } from "../../tools/errors.js";
import type { ManifestSegment } from "../manifest.js";
import { resolveProjectFile } from "../manifest.js";
import type { PlacedRange } from "../memoryMap.js";
import {
  removeWorkDirectory, runProgram,
  type BuildDiagnostic, type BuildOutput, type BuildRequest, type ResolvedTool, type ToolchainAdapter,
} from "../toolchain.js";
import { checkProjectInputs, type InputDirective } from "./inputScan.js";

type Tool = "ca65" | "ld65";

/** `file:line: Error: message`, the form of ca65 and of the ld65 messages that refer to a file. */
const FILE_LINE = /^(.+?):(\d+): (Error|Warning|Fatal error|Note): (.*)$/;
/** `ld65: Error: message`, an ld65 message without a file. */
const LD65_PLAIN = /^ld65: (Error|Warning): (.*)$/;

function parseCc65Output(text: string, tool: Tool): { diagnostics: BuildDiagnostic[]; unparsed: string[] } {
  const diagnostics: BuildDiagnostic[] = [];
  const unparsed: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const located = FILE_LINE.exec(line);
    if (located) {
      if (located[3] === "Note") continue;
      diagnostics.push({ file: located[1]!, line: Number(located[2]), severity: located[3] === "Warning" ? "warning" : "error", message: located[4]!.trim(), tool });
      continue;
    }
    const plain = tool === "ld65" ? LD65_PLAIN.exec(line) : null;
    if (plain) {
      diagnostics.push({ file: "", line: 0, severity: plain[1] === "Warning" ? "warning" : "error", message: plain[2]!.trim(), tool });
      continue;
    }
    unparsed.push(line);
  }
  return { diagnostics, unparsed };
}

/** Parses the diagnostics of ca65 (`file:line: Error: message`). Notes are skipped; other lines are returned in `unparsed`. */
export function parseCa65Output(text: string): { diagnostics: BuildDiagnostic[]; unparsed: string[] } {
  return parseCc65Output(text, "ca65");
}

/** Parses the diagnostics of ld65: `file:line: Warning: ...` for config and object locations, `ld65: Error: ...` without a file (file "" and line 0). */
export function parseLd65Output(text: string): { diagnostics: BuildDiagnostic[]; unparsed: string[] } {
  return parseCc65Output(text, "ld65");
}

/** Rows of the `Segment list:` table of an ld65 map (`name start end size align`, hex). Segments of size 0 are skipped. */
export function parseLd65Map(text: string): PlacedRange[] {
  const placed: PlacedRange[] = [];
  let inTable = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^Segment list:\s*$/.test(line)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (/^[A-Za-z][A-Za-z ]* list( by \w+)?:\s*$/.test(line)) break;
    const m = /^(\S+)\s+([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+([0-9A-Fa-f]+)\s+[0-9A-Fa-f]+\s*$/.exec(line);
    if (!m) continue;
    const size = parseInt(m[4]!, 16);
    if (size === 0) continue;
    placed.push({ name: m[1]!, start: parseInt(m[2]!, 16), end: parseInt(m[3]!, 16), bytes: size });
  }
  return placed;
}

const SAFE_DEFINE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_DEFINE_VALUE = /^[A-Za-z0-9_$.+-]{1,64}$/;
const ALLOWED_OPTIONS = ["units", "config", "defines", "cpu"];

export interface Ca65Options {
  /** Source files, each assembled to its own object file. */
  units: string[];
  /** Project-relative path of an ld65 configuration; absent when the adapter generates one from the manifest segments. */
  config?: string;
  defines: Array<[string, string]>;
  cpu: "6502" | "6502X";
}

function sourceKey(file: string): string {
  return path.posix.normalize(file.replace(/\\/g, "/"));
}

/**
 * Validates `toolchain.options` of a ca65 project: `units` (manifest sources, default the entry), `config` (an
 * ld65 configuration file inside the project), `defines` (name to number or identifier) and `cpu` (`6502` or
 * `6502X`). Everything else is rejected.
 */
export function ca65Options(request: Pick<BuildRequest, "projectDir" | "entry" | "manifest">): Ca65Options {
  const options = request.manifest.toolchain.options ?? {};
  for (const key of Object.keys(options)) {
    if (!ALLOWED_OPTIONS.includes(key)) throw new ToolValidationError(`Unknown ca65 option ${key}; allowed: ${ALLOWED_OPTIONS.join(", ")}.`, { path: "$.toolchain.options" });
  }
  let units = [request.entry];
  if (options.units !== undefined) {
    if (!Array.isArray(options.units) || options.units.length === 0 || options.units.some((u) => typeof u !== "string")) {
      throw new ToolValidationError("ca65 option units must be a non-empty array of source paths.", { path: "$.toolchain.options.units" });
    }
    units = options.units as string[];
    const keys = new Set<string>();
    for (const unit of units) {
      if (keys.has(sourceKey(unit))) throw new ToolValidationError(`ca65 unit ${unit} is listed twice (duplicate units).`, { path: "$.toolchain.options.units" });
      keys.add(sourceKey(unit));
    }
    const sources = new Set(request.manifest.sources.map(sourceKey));
    for (const unit of units) {
      if (!sources.has(sourceKey(unit))) throw new ToolValidationError(`ca65 unit ${unit} is not in sources.`, { path: "$.toolchain.options.units" });
    }
  }
  const defines: Array<[string, string]> = [];
  if (options.defines !== undefined) {
    const value = options.defines;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ToolValidationError("ca65 option defines must be an object.", { path: "$.toolchain.options.defines" });
    for (const [name, raw] of Object.entries(value)) {
      if (typeof raw !== "number" && typeof raw !== "string") throw new ToolValidationError(`ca65 define ${name} must be a number or a string.`, { path: "$.toolchain.options.defines" });
      const text = String(raw);
      if (!SAFE_DEFINE_NAME.test(name) || !SAFE_DEFINE_VALUE.test(text)) throw new ToolValidationError(`ca65 define ${name} is not a plain name and number or identifier.`, { path: "$.toolchain.options.defines" });
      defines.push([name, text]);
    }
  }
  const cpu = options.cpu ?? "6502";
  if (cpu !== "6502" && cpu !== "6502X") throw new ToolValidationError("ca65 option cpu must be 6502 or 6502X.", { path: "$.toolchain.options.cpu" });
  const result: Ca65Options = { units, defines, cpu };
  if (options.config !== undefined) {
    const config = options.config;
    if (typeof config !== "string" || config === "" || path.isAbsolute(config) || config.startsWith("-") || config.includes("\0") || config.split(/[\\/]/).includes("..")) {
      throw new ToolValidationError("ca65 option config must be a relative path of a file inside the project directory.", { path: "$.toolchain.options.config" });
    }
    const real = resolveProjectFile(request.projectDir, config, "$.toolchain.options.config");
    checkLd65Config(fs.readFileSync(real, "utf8"), config);
    result.config = config;
  }
  return result;
}


const PLAIN_OUTPUT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.]*$/;

/** The text with `#` comments blanked out (quotes respected), so offsets and line numbers stay the same. */
function blankComments(text: string): string {
  let out = "";
  let quoted = false;
  let comment = false;
  for (const ch of text) {
    if (ch === "\n") {
      comment = false;
      quoted = false;
      out += ch;
    } else if (comment) out += " ";
    else if (ch === "\"") {
      quoted = !quoted;
      out += ch;
    } else if (ch === "#" && !quoted) {
      comment = true;
      out += " ";
    } else out += ch;
  }
  return out;
}

/**
 * Checks a user ld65 configuration before ld65 reads it. ld65 writes every memory area `file` and every entry of a
 * `FILES` section, so each of them must be `%O` (the PRG, `-o`), an empty name, or a plain file name without a
 * directory part; the plain names land in the throw-away work directory. Anything else could write outside the
 * project. Throws ToolValidationError naming `label:line`. Returns whether some output uses `%O`.
 */
export function checkLd65Config(text: string, label: string): { usesOutput: boolean } {
  const code = blankComments(text);
  const lineOf = (index: number) => code.slice(0, index).split("\n").length;
  let usesOutput = false;
  const check = (value: string, index: number, what: string): void => {
    const quoted = value.startsWith("\"");
    const name = quoted ? value.slice(1, -1) : value;
    if (name === "%O") usesOutput = true;
    else if (!(quoted && (name === "" || PLAIN_OUTPUT_NAME.test(name)))) {
      throw new ToolValidationError(`${label}:${lineOf(index)}: ${what} ${value} is not %O or a plain file name; an ld65 config may not name a path.`, { path: "$.toolchain.options.config" });
    }
  };
  for (const m of code.matchAll(/\bfile\s*=\s*("[^"\n]*"|[^\s;,}]+)/gi)) check(m[1]!, m.index!, "output file");
  for (const m of code.matchAll(/\bFILES\s*\{([^}]*)\}/gi)) {
    for (const entry of m[1]!.matchAll(/("[^"\n]*"|[^\s:;{}]+)\s*:/g)) check(entry[1]!, m.index! + m[0].indexOf(m[1]!) + entry.index!, "FILES entry");
  }
  return { usesOutput };
}

/**
 * Names defined with `=` in the debug file of ld65 (`sym` lines of type `equ`); the VICE label file leaves them out.
 * The `CPU_` constants are predefined by ca65.
 */
export function parseLd65Constants(text: string): Map<string, number> {
  const constants = new Map<string, number>();
  for (const [, name, value] of text.matchAll(/^sym\s.*\bname="([^"]+)".*\bval=0x([0-9A-F]+),.*\btype=equ\b/gim)) {
    if (!name!.startsWith("CPU_") && parseInt(value!, 16) <= 0xffff) constants.set(name!, parseInt(value!, 16));
  }
  return constants;
}

/** Arguments of one ca65 run (fixed table, no shell): `[--cpu 6502X] -g [-D name=value]... -o object [-l listing] unit`. */
export function ca65UnitArguments(options: Ca65Options, unit: string, files: { object: string; listing?: string }): string[] {
  const args: string[] = [];
  if (options.cpu !== "6502") args.push("--cpu", options.cpu);
  // -g puts every label, not only the exported ones, into the object file so that ld65 -Ln lists it.
  args.push("-g");
  for (const [name, value] of options.defines) args.push("-D", `${name}=${value}`);
  args.push("-o", files.object);
  if (files.listing) args.push("-l", files.listing);
  args.push(unit);
  return args;
}

/** Arguments of the ld65 run. */
export function ld65Arguments(config: string, files: { prg: string; map: string; labels: string; debug: string }, objects: readonly string[]): string[] {
  return ["-C", config, "-o", files.prg, "-m", files.map, "-Ln", files.labels, "--dbgfile", files.debug, ...objects];
}

const hex = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * ld65 configuration for the manifest segments: one memory area and one `rw` segment of the same name each. Every
 * area is written to its own file `<filePrefix>seg_<name>.bin`, which holds only the bytes the segment uses.
 * `fillval` is the value that ld65 writes for reserved space (`.res` without a value) and alignment; ld65 uses $00
 * without it.
 */
export function ca65Config(segments: readonly ManifestSegment[], filePrefix: string, fillval?: number): string {
  if (segments.length === 0) throw new ToolValidationError("ca65 needs manifest segments or options.config.", { path: "$.segments" });
  if (/["%\\\0\r\n]/.test(filePrefix)) throw new ToolValidationError("The work path contains a character that an ld65 configuration cannot hold.");
  const area = (s: ManifestSegment) => `    ${s.name}: file = "${filePrefix}seg_${s.name}.bin", start = ${hex(s.start)}, size = ${hex(s.end - s.start + 1)};`;
  return [
    "MEMORY {", ...segments.map(area), "}",
    "SEGMENTS {", ...segments.map((s) => `    ${s.name}: load = ${s.name}, type = rw${fillval === undefined ? "" : `, fillval = $${fillval.toString(16).toUpperCase().padStart(2, "0")}`};`), "}",
    "",
  ].join("\n");
}

/**
 * Builds a PRG from memory area files: areas in address order, empty areas dropped, the first remaining start
 * address as load address, gaps between areas filled with $00. Returns undefined when every area is empty.
 */
export function stitchPrg(areas: ReadonlyArray<{ start: number; bytes: Uint8Array }>): Uint8Array | undefined {
  const used = areas.filter((a) => a.bytes.length > 0).sort((a, b) => a.start - b.start);
  if (used.length === 0) return undefined;
  const load = used[0]!.start;
  const end = Math.max(...used.map((a) => a.start + a.bytes.length));
  const prg = new Uint8Array(2 + end - load);
  prg[0] = load & 0xff;
  prg[1] = load >> 8;
  for (const area of used) prg.set(area.bytes, 2 + area.start - load);
  return prg;
}

const CA65_READS = /^\s*(?:[A-Za-z_@][\w@]*)?(?::\s*(?:[A-Za-z_@][\w@]*)?)*\s*\.(include|incbin)\b(.*)$/i;
const CA65_DIRECTIVE: InputDirective = {
  uses(line) {
    const match = CA65_READS.exec(line);
    return match ? [{ name: match[1]!.toLowerCase(), rest: match[2]! }] : [];
  },
  binary: new Set(["incbin"]),
};

/**
 * Refuses a ca65 project whose sources read files outside the project directory: `.include` and `.incbin` (also
 * with the extra arguments of `.incbin "file", start, size`) must name their file with a plain string literal.
 * See `checkProjectInputs` for the limits of the textual scan.
 */
export function checkCa65Inputs(request: BuildRequest): void {
  checkProjectInputs(request.projectDir, ca65Options(request).units, CA65_DIRECTIVE);
}

/** ld65 names a segment without a memory area, but not the segments that the manifest declares. */
export function explainMissingArea(diagnostic: BuildDiagnostic, segments: readonly ManifestSegment[]): BuildDiagnostic {
  const segment = /^Missing memory area assignment for segment ['‘"]?([^'’"]+)['’"]?/.exec(diagnostic.message)?.[1];
  if (segment === undefined) return diagnostic;
  const other = segments.find((s) => s.name.toLowerCase() === segment.toLowerCase());
  const fix = other
    ? `ca65 segment names are case-sensitive; rename the manifest segment to ${segment} or use .segment "${other.name}"`
    : `add ${segment} to the segments of the manifest or use .segment with a declared name${segment === "CODE" ? " (CODE is the segment of code without a .segment line)" : ""}`;
  return { ...diagnostic, message: `${diagnostic.message.replace(/\.$/, "")}. The manifest declares: ${segments.map((s) => s.name).join(", ")}; ${fix}.` };
}

async function toolVersion(tool: ResolvedTool): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await runProgram(tool, ["--version"], { cwd: path.dirname(tool.path), timeoutMs: 10_000 });
    return /V(\d+(?:\.\d+)*\S*)/.exec(`${stdout}\n${stderr}`)?.[1];
  } catch {
    return undefined;
  }
}

export const ca65Adapter: ToolchainAdapter = {
  kind: "ca65",
  tools: [
    { name: "ca65", launcher: { kind: "executable", executable: "ca65", env: "C64BRIDGE_TOOL_CA65" } },
    { name: "ld65", launcher: { kind: "executable", executable: "ld65", env: "C64BRIDGE_TOOL_LD65" } },
  ],
  version: toolVersion,
  checkInputs: checkCa65Inputs,
  async build(request, tools): Promise<BuildOutput> {
    const ca65 = tools.ca65!;
    const ld65 = tools.ld65!;
    const options = ca65Options(request);
    const generated = options.config === undefined;
    if (generated && request.segments.length === 0) throw new ToolValidationError("ca65 needs manifest segments or options.config.", { path: "$.segments" });
    const signal = request.signal ? { signal: request.signal } : {};
    // Outputs go to a directory of the tool's own so that a failed run leaves no partial file in the build directory.
    const work = fs.mkdtempSync(path.join(request.outDir, ".ca65-"));
    try {
      const rel = (file: string) => path.relative(request.projectDir, file).split(path.sep).join("/");
      const diagnostics: BuildDiagnostic[] = [];
      const unparsed: string[] = [];
      const texts: string[] = [];
      let timedOut = false;
      let failed = false;
      const objects: string[] = [];
      const listings: string[] = [];
      for (const [index, unit] of options.units.entries()) {
        const files = { object: path.join(work, `u${index}.o`), ...(request.listing ? { listing: path.join(work, `u${index}.lst`) } : {}) };
        const run = await runProgram(ca65, ca65UnitArguments(options, unit, files), { cwd: request.projectDir, ...signal });
        const text = `${run.stderr}\n${run.stdout}`;
        const parsed = parseCa65Output(text);
        diagnostics.push(...parsed.diagnostics);
        unparsed.push(...parsed.unparsed);
        texts.push(text.trim());
        timedOut ||= run.timedOut;
        if (run.code !== 0 || parsed.diagnostics.some((d) => d.severity === "error") || !fs.existsSync(files.object)) failed = true;
        objects.push(files.object);
        if (files.listing) listings.push(files.listing);
      }
      const rawOutput = (extra = "") => (timedOut ? "ca65 or ld65 timed out.\n" : "") + [...texts, extra].filter((t) => t !== "").join("\n");
      if (failed) {
        return { ok: false, diagnostics, labels: new Map(), placed: [], ...(unparsed.length > 0 || !diagnostics.some((d) => d.severity === "error") ? { rawOutput: rawOutput() } : {}) };
      }
      // ld65 runs in the work directory with absolute paths, so a plain output file name of the configuration lands there.
      const generatedFile = path.join(work, "out.cfg");
      const configFile = generated ? generatedFile : resolveProjectFile(request.projectDir, options.config!, "$.toolchain.options.config");
      if (generated) fs.writeFileSync(generatedFile, ca65Config(request.segments, ""));
      const usesOutput = generated || checkLd65Config(fs.readFileSync(configFile, "utf8"), options.config!).usesOutput;
      const files = { prg: path.join(work, "out.prg"), map: path.join(work, "out.map"), labels: path.join(work, "out.lbl"), debug: path.join(work, "out.dbg") };
      const run = await runProgram(ld65, ld65Arguments(configFile, files, objects), { cwd: work, ...signal });
      const text = `${run.stderr}\n${run.stdout}`;
      const parsed = parseLd65Output(text);
      // The generated configuration names every manifest segment, so a segment that no source uses is not a defect.
      const linkDiagnostics = parsed.diagnostics
        .filter((d) => !(generated && d.file === configFile && /^Segment ‘?[^’]*’? does not exist$/.test(d.message)))
        .map((d) => (d.file === configFile ? { ...d, file: generated ? "<generated ld65 config>" : options.config! } : d))
        .map((d) => (generated ? explainMissingArea(d, request.segments) : d));
      diagnostics.push(...linkDiagnostics);
      timedOut ||= run.timedOut;
      const readIf = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file) : undefined);
      const hasError = diagnostics.some((d) => d.severity === "error");
      const map = readIf(files.map)?.toString("utf8") ?? "";
      const placed = parseLd65Map(map);
      let prg: Uint8Array | undefined;
      if (run.code === 0 && !hasError) {
        if (generated) {
          const areas = placed.map((p) => ({ name: p.name!, start: p.start, bytes: new Uint8Array(readIf(path.join(work, `seg_${p.name}.bin`)) ?? []) }));
          // Variables (`.res` without a value) need addresses, not bytes in the PRG: in the zero page they would make the
          // PRG load at $0002 and overwrite the system area. An rw segment writes them as fill bytes, so a second link
          // with another fill value shows which all-zero areas hold nothing else.
          const zero = areas.filter((area) => area.bytes.length > 0 && area.bytes.every((byte) => byte === 0));
          const reserved = new Set<string>();
          if (zero.length > 0 && zero.length < areas.length) {
            const probe = { prg: path.join(work, "fill.prg"), map: path.join(work, "fill.map"), labels: path.join(work, "fill.lbl"), debug: path.join(work, "fill.dbg") };
            const probeConfig = path.join(work, "fill.cfg");
            fs.writeFileSync(probeConfig, ca65Config(request.segments, "fill_", 0xff));
            const second = await runProgram(ld65, ld65Arguments(probeConfig, probe, objects), { cwd: work, ...signal });
            if (second.code === 0) {
              for (const area of zero) {
                const filled = readIf(path.join(work, `fill_seg_${area.name}.bin`));
                if (filled?.length === area.bytes.length && filled.every((byte) => byte === 0xff)) reserved.add(area.name);
              }
            }
          }
          prg = stitchPrg(areas.filter((area) => !reserved.has(area.name)));
          if (!prg) diagnostics.push({ file: "", line: 0, severity: "error", message: "The link produced no bytes: no segment holds any bytes.", tool: "ld65" });
        } else {
          const bytes = readIf(files.prg);
          prg = bytes ? new Uint8Array(bytes) : undefined;
        }
      }
      const explanation = usesOutput ? "ld65 produced no output file." : "ld65 wrote no PRG: no memory area of options.config uses `file = %O`, which is the only output the adapter reads.";
      const unexplained = !prg && !diagnostics.some((d) => d.severity === "error");
      const listing = request.listing && prg ? listings.map((file) => readIf(file)?.toString("utf8") ?? "").join("\n") : undefined;
      return {
        ok: prg !== undefined,
        diagnostics,
        ...(prg ? { prg } : {}),
        labels: ca65Adapter.parseLabels(readIf(files.labels)?.toString("utf8") ?? ""),
        constants: parseLd65Constants(readIf(files.debug)?.toString("utf8") ?? ""),
        placed,
        ...(listing !== undefined ? { listing } : {}),
        ...((unexplained || (unparsed.length + parsed.unparsed.length > 0 && !prg))
          ? { rawOutput: rawOutput([text.trim(), unexplained ? explanation : ""].filter((t) => t !== "").join("\n")) }
          : {}),
      };
    } finally {
      removeWorkDirectory(work);
    }
  },
  parseLabels: (text) => parseSymbolFile(text),
};
