import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolError, ToolExecutionError, ToolValidationError } from "../tools/errors.js";
import { readHostFile, refuseInputAsOutput, resolveHostPath } from "../hostPaths.js";
import { lacksFeature, prgEntryAddress } from "../tools/translation/assembler.js";
import { parseSymbolFile, type ProgramSegment } from "../tools/translation/symbolRegistry.js";
import { ensureOutputDir, isSymlink, writeFileAtomic } from "./files.js";
import { ioLoadProblem } from "../prgRange.js";
import { emptyLedger, readLedger, writeLedger, type Ledger } from "./ledger.js";
import { LEDGER_FILE, MANIFEST_FILE, MAX_MANIFEST_BYTES, INIT_SOURCE, parseManifest, resolveProjectFile, type ProjectManifest } from "./manifest.js";
import { buildMemoryMap, hex, type Finding, type MemoryMap } from "./memoryMap.js";
import { getAdapter, listAdapters, registerAdapter, resolveLauncher, viceLabelText, type BuildDiagnostic, type BuildOutput, type BuildRequest, type ResolvedTool, type ToolInfo, type ToolchainAdapter } from "./toolchain.js";
import { builtinAdapter } from "./adapters/builtin.js";
import { tass64Adapter } from "./adapters/tass64.js";
import { chooseOptions, missingStart, NO_BYTES, SOURCE_TIMEOUT_MS } from "./adapters/tassAttempts.js";
import { namedTassOptions, tassFlags, type TassOptions } from "./adapters/tassOptions.js";
import { ca65Adapter } from "./adapters/ca65.js";
import { oscar64Adapter } from "./adapters/oscar64.js";

registerAdapter(builtinAdapter);
registerAdapter(tass64Adapter);
registerAdapter(ca65Adapter);
registerAdapter(oscar64Adapter);

export const BUILD_DIR = "build";

export interface BuildResult {
  ok: boolean;
  diagnostics: BuildDiagnostic[];
  prgPath?: string;
  labelsPath?: string;
  listingPath?: string;
  /** Load range and entry address of the PRG, and how `run_prg` starts it. */
  start?: ProgramStart;
  memoryMap: MemoryMap;
  tools: ToolInfo[];
  rawOutput?: string;
}

/** Real path of an existing project directory inside the allowed host roots. */
export function resolveProjectDir(dir: string): string {
  const real = resolveHostPath(dir, { purpose: "write" });
  if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) throw new ToolValidationError(`${dir} is not a directory.`, { path: "$.dir" });
  return real;
}

export async function loadManifest(realDir: string): Promise<ProjectManifest> {
  const text = (await readHostFile(path.join(realDir, MANIFEST_FILE), { maxBytes: MAX_MANIFEST_BYTES })).toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ToolValidationError(`${MANIFEST_FILE} is not JSON: ${error instanceof Error ? error.message : String(error)}`, { path: "$" });
  }
  return parseManifest(value);
}

async function describeTools(adapter: ToolchainAdapter): Promise<{ resolved: Record<string, ResolvedTool>; missing: string[] }> {
  const resolved: Record<string, ResolvedTool> = {};
  const missing: string[] = [];
  for (const spec of adapter.tools) {
    const tool = resolveLauncher(spec);
    if (!tool) {
      missing.push(spec.name);
      continue;
    }
    const version = await adapter.version(tool);
    resolved[spec.name] = { ...tool, ...(version ? { version } : {}) };
  }
  return { resolved, missing };
}

/**
 * The build of a project for the built-in assembler whose source only 64tass accepts, with the options that a single source gets.
 * Undefined when 64tass is missing or refuses it too; `problem` is an error of this build only.
 */
async function buildWithTass(request: BuildRequest, errors: readonly BuildDiagnostic[]): Promise<{ output: BuildOutput; tools: ToolInfo[] } | { problem: BuildDiagnostic } | undefined> {
  const { resolved, missing } = await describeTools(tass64Adapter);
  if (missing.length > 0) return undefined;
  const text = fs.readFileSync(path.join(request.projectDir, request.entry), "utf8");
  const run = async (options: TassOptions) => {
    const asTass = { ...request, manifest: { ...request.manifest, toolchain: { kind: "64tass" as const, options: { ...options } } }, timeoutMs: SOURCE_TIMEOUT_MS };
    const output = await tass64Adapter.build(asTass, resolved);
    return { ...output, errors: output.diagnostics.filter(({ severity }) => severity === "error"), final: output.rawOutput !== undefined || output.diagnostics.some(({ message }) => message.startsWith("64tass was stopped")) };
  };
  try {
    tass64Adapter.checkInputs?.(request);
    const named = namedTassOptions(text);
    const { caseSensitive = false, search: _, unused: _unused, ...own } = named ?? {};
    const { result, options, why } = named ? { result: await run({ caseSensitive, ...own }), options: { caseSensitive, ...own }, why: "" } : await chooseOptions(run);
    if (!result.ok) {
      if (result.errors.length > 0) return undefined;
      const reason = result.rawOutput?.split("\n").pop()?.trim().slice(0, 200) || "it wrote no program";
      return { problem: { file: request.entry, line: 0, severity: "warning", message: `64tass could not run (${reason})`, tool: "64tass" } };
    }
    const lacking = errors.find((error) => lacksFeature([error]))!;
    const { loadAddress } = request.manifest.toolchain.options ?? {};
    const problem = missingStart(text, result.prg!, typeof loadAddress === "number" ? loadAddress : undefined);
    if (problem) return { problem: { file: request.entry, line: 0, severity: "error", message: `64tass accepts this source, but ${problem}`, tool: "64tass" } };
    const { errors: _errors, final: _final, ...output } = result;
    const toolchain = JSON.stringify({ kind: "64tass", options });
    const message = `Built with 64tass${tassFlags(options)}, because the built-in assembler lacks ${lacking.message.split(" is not supported")[0]}${why}. To keep it, set toolchain to ${toolchain} in ${MANIFEST_FILE}`;
    return {
      output: { ...output, diagnostics: [...output.diagnostics, { file: request.entry, line: lacking.line, severity: "warning", message, tool: "64tass" }] },
      tools: Object.values(resolved).map((tool) => ({ name: tool.name, version: tool.version ?? "unknown", path: tool.path })),
    };
  } catch (error) {
    // The errors of the assembler that the manifest names stand.
    if (request.signal?.aborted || !(error instanceof ToolError)) throw error;
    return undefined;
  }
}

/** Tools of every adapter that are available on this host. The built-in assembler is listed with the toolkit version. */
export async function detectTools(): Promise<ToolInfo[]> {
  const tools: ToolInfo[] = [];
  for (const adapter of listAdapters()) {
    if (adapter.tools.length === 0) {
      tools.push({ name: adapter.kind, version: (await adapter.version({ name: adapter.kind, command: "", prefixArgs: [], path: "builtin" })) ?? "unknown", path: "builtin" });
      continue;
    }
    const { resolved } = await describeTools(adapter);
    for (const tool of Object.values(resolved)) tools.push({ name: tool.name, version: tool.version ?? "unknown", path: tool.path });
  }
  return tools;
}

function removeIfPresent(file: string): void {
  fs.rmSync(file, { force: true });
}

export interface ProgramStart {
  load: string;
  end: string;
  entry: string;
  startedBy: string;
}

const BASIC_START = 0x0801;
const SYSTEM_AREA_END = 0x0200;

/**
 * True when the PRG at $0801 begins with a BASIC line, which RUN needs: a link with a non-zero high byte, a line
 * number, a statement that begins with a keyword token, a letter or a colon, and a zero byte within 255 characters.
 */
function beginsWithBasicLine(prg: Uint8Array): boolean {
  if (prg.length < 8 || prg[3] === 0) return false;
  const end = prg.indexOf(0, 6);
  if (end < 0 || end - 6 > 255) return false;
  const first = prg.subarray(6, end).find((byte) => byte !== 0x20);
  return first !== undefined && ((first >= 0x80 && first <= 0xa2) || first === 0xcb || (first >= 0x41 && first <= 0x5a) || first === 0x3a);
}

/** Warning for a cartridge whose test hook has its variables in the ROM area, where they never change. */
export function hookInRom(labels: ReadonlyMap<string, number> | undefined): string | undefined {
  const frame = labels?.get("th_frame");
  if (frame === undefined || frame < 0x8000 || frame > 0xbfff) return undefined;
  return `While the cartridge ROM is at th_frame (${hex(frame)}), the test hook counts no frame and shows no input. Put its variables into RAM: c64://gamedev/test-hook#in-a-cartridge.`;
}

/** The start code of a cartridge at $8004: "CBM80" in PETSCII. */
const isCartridge = (prg: Uint8Array): boolean => prg[0] === 0 && prg[1] === 0x80 && Buffer.from(prg.subarray(6, 11)).equals(Buffer.from([0xc3, 0xc2, 0xcd, 0x38, 0x30]));

/** How the PRG starts, and findings about a PRG that cannot be loaded or started as it is. */
function describeStart(prg: Uint8Array, labels: ReadonlyMap<string, number>): { start: ProgramStart; findings: Finding[] } {
  const load = prg[0]! | (prg[1]! << 8);
  const end = Math.min(0xffff, load + Math.max(1, prg.length - 2) - 1);
  const findings: Finding[] = [];
  if (load < SYSTEM_AREA_END && end >= SYSTEM_AREA_END) {
    findings.push({
      severity: "error", code: "system_area", address: hex(load),
      message: `The PRG would load at ${hex(load)}-${hex(end)} and overwrite the zero page, the stack and the system vectors. Only reserve space below $0200 (no initialised bytes) and set the values at run time.`,
    });
  }
  const ioProblem = ioLoadProblem(load, end);
  if (ioProblem) findings.push({ severity: "warning", code: "io_load", address: hex(Math.max(load, 0xd000)), message: ioProblem });
  const atBasicStart = load === BASIC_START;
  if (atBasicStart && !beginsWithBasicLine(prg)) {
    findings.push({
      severity: "warning", code: "no_start_line", address: hex(load),
      message: "The PRG loads at $0801, where RUN expects BASIC text, but it does not begin with a BASIC line. Begin the source with a SYS line, as the project created by op init does.",
    });
  }
  const cartridge = isCartridge(prg);
  const hook = cartridge ? hookInRom(labels) : undefined;
  if (hook) findings.push({ severity: "warning", code: "hook_in_rom", address: hex(labels.get("th_frame")!), message: hook });
  const entry = cartridge ? prg[2]! | (prg[3]! << 8) : prgEntryAddress(prg);
  return {
    start: {
      load: hex(load), end: hex(end), entry: hex(entry),
      startedBy: cartridge ? "the reset; make a .crt with c64_disk build_image, then c64_program run_crt" : atBasicStart ? "RUN" : `SYS ${load} on VICE; an Ultimate types RUN, which does not start a PRG at ${hex(load)}`,
    },
    findings,
  };
}

/**
 * Segments and labels of a PRG that `c64_project build` wrote (`<project>/build/<name>.prg`), for registration when that
 * PRG is started. Undefined for any other file, and when the manifest cannot be read.
 */
export async function projectOfPrg(prgPath: string): Promise<{ segments: ProgramSegment[]; labels?: Map<string, number> } | undefined> {
  try {
    const real = resolveHostPath(prgPath, { purpose: "read" });
    const outDir = path.dirname(real);
    if (path.basename(outDir) !== BUILD_DIR) return undefined;
    const manifest = await loadManifest(path.dirname(outDir));
    if (path.basename(real) !== `${manifest.name}.prg`) return undefined;
    const labelsFile = path.join(outDir, `${manifest.name}.labels`);
    const labels = fs.existsSync(labelsFile) ? parseSymbolFile((await readHostFile(labelsFile)).toString("utf8")) : undefined;
    return { segments: manifestSegments(manifest), ...(labels ? { labels } : {}) };
  } catch {
    return undefined;
  }
}

export function manifestSegments(manifest: ProjectManifest): ProgramSegment[] {
  return manifest.segments.map((s) => ({ name: s.name, start: s.start, end: s.end }));
}

/**
 * Builds the project. The labels and segments of the program that runs in the machine stay registered: a build starts
 * nothing, and `run_prg` or `run_scenario` registers those of the new PRG when it starts.
 *
 * Every failure after the manifest was read, also one before the tool starts, removes the outputs of the previous build
 * and records a failed build, so that no later step takes the old PRG for the result of the current sources.
 */
export async function buildProject(dir: string, options: { listing?: boolean; signal?: AbortSignal } = {}): Promise<BuildResult> {
  const realDir = resolveProjectDir(dir);
  const manifest = await loadManifest(realDir);
  const ledger: Ledger = readLedger(realDir) ?? emptyLedger(manifest.name);
  const outDir = ensureOutputDir(realDir, path.join(realDir, BUILD_DIR));
  // A failed build removes its outputs, so a source with the name of one would be lost in both cases.
  refuseInputAsOutput(outputFiles(outDir, manifest.name), [...manifest.sources, manifest.entry].map((source) => path.resolve(realDir, source)), "$.sources");
  try {
    return await runBuild(realDir, manifest, ledger, outDir, options);
  } catch (error) {
    for (const file of outputFiles(outDir, manifest.name)) removeIfPresent(file);
    ledger.name = manifest.name;
    ledger.lastBuild = { ok: false, tools: [], errors: 1 };
    try { writeLedger(realDir, ledger); } catch { /* the build error is the one to report */ }
    throw error;
  }
}

/** PRG, label file and listing of a project. */
function outputFiles(outDir: string, name: string): [string, string, string] {
  return [path.join(outDir, `${name}.prg`), path.join(outDir, `${name}.labels`), path.join(outDir, `${name}.lst`)];
}

async function runBuild(realDir: string, manifest: ProjectManifest, ledger: Ledger, outDir: string, options: { listing?: boolean; signal?: AbortSignal }): Promise<BuildResult> {
  for (const [i, source] of manifest.sources.entries()) resolveProjectFile(realDir, source, `$.sources[${i}]`);
  resolveProjectFile(realDir, manifest.entry, "$.entry");
  const baseMap = (placed: BuildOutput["placed"], written?: BuildOutput["written"]) => buildMemoryMap({
    segments: manifest.segments, placed, ...(written ? { written } : {}), vicBank: manifest.vicBank, port01Plan: manifest.port01Plan, ...(ledger.baseline ? { previous: ledger.baseline } : {}),
  });
  const [prgFile, labelsFile, listingFile] = outputFiles(outDir, manifest.name);

  const finish = (result: BuildResult, used?: Record<string, number>): BuildResult => {
    ledger.name = manifest.name;
    ledger.lastBuild = {
      ok: result.ok,
      tools: result.tools.map((t) => ({ name: t.name, version: t.version })),
      errors: result.diagnostics.filter((d) => d.severity === "error").length + result.memoryMap.findings.filter((f) => f.severity === "error").length,
      ...(result.prgPath ? { prgPath: result.prgPath, prgBytes: fs.statSync(result.prgPath).size } : {}),
      ...(used ? { used } : {}),
    };
    if (result.ok && used) ledger.baseline = used;
    writeLedger(realDir, ledger);
    return result;
  };

  const declaredOverlaps = baseMap([]);
  if (declaredOverlaps.overlaps.length > 0) {
    for (const file of [prgFile, labelsFile, listingFile]) removeIfPresent(file);
    return finish({ ok: false, diagnostics: [], memoryMap: declaredOverlaps, tools: [] });
  }

  const adapter = getAdapter(manifest.toolchain.kind);
  const { resolved, missing } = await describeTools(adapter);
  if (missing.length > 0) {
    throw new ToolValidationError(
      `The ${adapter.kind} toolchain needs ${missing.join(", ")}, which was not found. Install it, or set the operator variable for its path (for example C64BRIDGE_TOOL_${missing[0]!.toUpperCase()}).`,
      { path: "$.toolchain.kind" },
    );
  }
  let tools: ToolInfo[] = adapter.tools.length === 0
    ? [{ name: adapter.kind, version: (await adapter.version({ name: adapter.kind, command: "", prefixArgs: [], path: "builtin" })) ?? "unknown", path: "builtin" }]
    : Object.values(resolved).map((t) => ({ name: t.name, version: t.version ?? "unknown", path: t.path }));
  const request = {
    projectDir: realDir, manifest, entry: manifest.entry, segments: manifest.segments, outDir, listing: options.listing === true,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  adapter.checkInputs?.(request);
  let output;
  try {
    output = await adapter.build(request, resolved);
  } catch (error) {
    if (error instanceof ToolError || (error instanceof Error && error.name === "AbortError")) throw error;
    throw new ToolExecutionError(`${adapter.kind} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!output.ok && adapter.kind === "builtin" && lacksFeature(output.diagnostics)) {
    const taken = await buildWithTass(request, output.diagnostics);
    if (taken && "problem" in taken) output = { ...output, diagnostics: [...output.diagnostics, taken.problem] };
    else if (taken) ({ output, tools } = taken);
  }
  if (output.ok && (output.prg?.length ?? 0) <= 2) {
    const empty: BuildDiagnostic = { file: manifest.entry, line: 0, severity: "error", message: NO_BYTES, tool: adapter.kind };
    output = { ...output, ok: false, diagnostics: [empty, ...output.diagnostics] };
  }
  const memoryMap = baseMap(output.placed, output.written);
  const described = output.ok && output.prg && output.prg.length > 2 ? describeStart(output.prg, output.labels) : undefined;
  if (described) memoryMap.findings.push(...described.findings);
  const ok = output.ok && !memoryMap.findings.some((f) => f.severity === "error");
  const used = Object.fromEntries(memoryMap.segments.map((s) => [s.name, s.used]));
  const result: BuildResult = {
    ok,
    diagnostics: output.diagnostics,
    memoryMap,
    tools,
    ...(output.rawOutput ? { rawOutput: output.rawOutput.slice(0, 8000) } : {}),
  };
  if (ok && output.prg) {
    writeFileAtomic(prgFile, output.prg);
    writeFileAtomic(labelsFile, viceLabelText(output.labels, output.constants));
    result.prgPath = prgFile;
    result.labelsPath = labelsFile;
    if (described) result.start = described.start;
    if (output.listing !== undefined) {
      writeFileAtomic(listingFile, output.listing);
      result.listingPath = listingFile;
    } else {
      removeIfPresent(listingFile);
    }
  } else {
    for (const file of [prgFile, labelsFile, listingFile]) removeIfPresent(file);
  }
  return finish(result, ok ? used : undefined);
}

export function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export interface InitResult {
  dir: string;
  files: string[];
}

/** The include of c64://gamedev/test-hook. It is written in the syntax that the built-in assembler and 64tass share. */
const TEST_HOOK = "src/testhook.asm";
const TEST_HOOK_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "starfall", "src", "testhook.asm");

export async function initProject(dir: string, name: string, toolchain: string): Promise<InitResult> {
  getAdapter(toolchain);
  const real = resolveHostPath(dir, { purpose: "write" });
  fs.mkdirSync(real, { recursive: true });
  const manifestPath = path.join(real, MANIFEST_FILE);
  const entry = toolchain === "oscar64" ? "src/main.c" : "src/main.asm";
  const sourcePath = path.join(real, ...entry.split("/"));
  const ledgerPath = path.join(real, LEDGER_FILE);
  const hookPath = toolchain === "builtin" || toolchain === "64tass" ? path.join(real, ...TEST_HOOK.split("/")) : undefined;
  for (const existing of [manifestPath, sourcePath, ledgerPath, ...(hookPath ? [hookPath] : [])]) {
    if (fs.existsSync(existing) || isSymlink(existing)) throw new ToolValidationError(`${existing} already exists; init does not overwrite files.`, { path: "$.dir" });
  }
  const source = new Map([["builtin", INIT_SOURCE], ["ca65", INIT_SOURCE_CA65], ["oscar64", INIT_SOURCE_OSCAR64]]).get(toolchain) ?? INIT_SOURCE_TASS;
  parseManifest({ name, toolchain: { kind: toolchain }, sources: [entry], entry, segments: [] });
  const manifest = {
    name,
    toolchain: { kind: toolchain },
    sources: [entry],
    entry,
    // The segment of ca65 code without a .segment line is CODE.
    segments: [{ name: toolchain === "ca65" ? "CODE" : "code", start: 0x0801, end: 0x9fff, kind: "code" }],
    vicBank: 0,
    port01Plan: [{ phase: "run", value: 0x37 }],
  };
  fs.mkdirSync(path.join(real, "src"), { recursive: true });
  try {
    fs.writeFileSync(sourcePath, source, { flag: "wx" });
    if (hookPath) fs.writeFileSync(hookPath, fs.readFileSync(TEST_HOOK_SOURCE), { flag: "wx" });
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    fs.writeFileSync(ledgerPath, `${JSON.stringify(emptyLedger(name), null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ToolValidationError("A project file was created concurrently; init does not overwrite files.", { path: "$.dir" });
    throw error;
  }
  return { dir: real, files: [MANIFEST_FILE, entry, ...(hookPath ? [TEST_HOOK] : []), "project.json"] };
}

const INIT_SOURCE_TASS = `; Minimal project: sets the border colour and loops.
; For c64_test, include the test hook behind the main loop: .include "testhook.asm" (c64://gamedev/test-hook).
* = $0801
        .word (+), 10
        .null $9e, format("%d", start)
+       .word 0
start   lda #$05
        sta $d020
        jmp start
`;

const INIT_SOURCE_CA65 = `; Minimal project: sets the border colour and loops.
; BASIC line 10 SYS 2061 starts the program; the CODE segment starts at $0801.
.segment "CODE"
        .word next_line, 10
        .byte $9e, "2061", 0
next_line:
        .word 0
start:  lda #$05
        sta $d020
        jmp start
.assert start = 2061, error, "update the SYS address in the BASIC line"
`;

const INIT_SOURCE_OSCAR64 = `// Minimal project: cycles the border colour.
#include <c64/vic.h>

int main(void)
{
    for (;;)
        vic.color_border++;
    return 0;
}
`;
