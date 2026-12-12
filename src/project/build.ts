import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ToolError, ToolExecutionError, ToolValidationError } from "../tools/errors.js";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { clearViceSymbols, setProgramSegments, setViceSymbols } from "../tools/translation/symbolRegistry.js";
import { ensureOutputDir, isSymlink, writeFileAtomic } from "./files.js";
import { emptyLedger, readLedger, writeLedger, type Ledger } from "./ledger.js";
import { LEDGER_FILE, MANIFEST_FILE, MAX_MANIFEST_BYTES, INIT_SOURCE, parseManifest, resolveProjectFile, type ProjectManifest } from "./manifest.js";
import { buildMemoryMap, type MemoryMap } from "./memoryMap.js";
import { getAdapter, listAdapters, registerAdapter, resolveLauncher, viceLabelText, type BuildDiagnostic, type ResolvedTool, type ToolInfo, type ToolchainAdapter } from "./toolchain.js";
import { builtinAdapter } from "./adapters/builtin.js";
import { tass64Adapter } from "./adapters/tass64.js";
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

export async function buildProject(dir: string, options: { listing?: boolean; signal?: AbortSignal } = {}): Promise<BuildResult> {
  const realDir = resolveProjectDir(dir);
  const manifest = await loadManifest(realDir);
  for (const [i, source] of manifest.sources.entries()) resolveProjectFile(realDir, source, `$.sources[${i}]`);
  resolveProjectFile(realDir, manifest.entry, "$.entry");
  const ledger: Ledger = readLedger(realDir) ?? emptyLedger(manifest.name);
  const baseMap = (placed: Parameters<typeof buildMemoryMap>[0]["placed"]) => buildMemoryMap({
    segments: manifest.segments, placed, vicBank: manifest.vicBank, port01Plan: manifest.port01Plan, ...(ledger.baseline ? { previous: ledger.baseline } : {}),
  });
  const outDir = ensureOutputDir(realDir, path.join(realDir, BUILD_DIR));
  const prgFile = path.join(outDir, `${manifest.name}.prg`);
  const labelsFile = path.join(outDir, `${manifest.name}.labels`);
  const listingFile = path.join(outDir, `${manifest.name}.lst`);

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
    clearViceSymbols();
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
  const tools: ToolInfo[] = adapter.tools.length === 0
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
  const memoryMap = baseMap(output.placed);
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
    writeFileAtomic(labelsFile, viceLabelText(output.labels));
    result.prgPath = prgFile;
    result.labelsPath = labelsFile;
    if (output.listing !== undefined) {
      writeFileAtomic(listingFile, output.listing);
      result.listingPath = listingFile;
    } else {
      removeIfPresent(listingFile);
    }
    setViceSymbols(output.labels);
    setProgramSegments(manifest.segments.map((s) => ({ name: s.name, start: s.start, end: s.end })));
  } else {
    for (const file of [prgFile, labelsFile, listingFile]) removeIfPresent(file);
    clearViceSymbols();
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

export async function initProject(dir: string, name: string, toolchain: string): Promise<InitResult> {
  getAdapter(toolchain);
  const real = resolveHostPath(dir, { purpose: "write" });
  fs.mkdirSync(real, { recursive: true });
  const manifestPath = path.join(real, MANIFEST_FILE);
  const entry = toolchain === "oscar64" ? "src/main.c" : "src/main.asm";
  const sourcePath = path.join(real, ...entry.split("/"));
  const ledgerPath = path.join(real, LEDGER_FILE);
  for (const existing of [manifestPath, sourcePath, ledgerPath]) {
    if (fs.existsSync(existing) || isSymlink(existing)) throw new ToolValidationError(`${existing} already exists; init does not overwrite files.`, { path: "$.dir" });
  }
  const source = new Map([["builtin", INIT_SOURCE], ["ca65", INIT_SOURCE_CA65], ["oscar64", INIT_SOURCE_OSCAR64]]).get(toolchain) ?? INIT_SOURCE_TASS;
  parseManifest({ name, toolchain: { kind: toolchain }, sources: [entry], entry, segments: [] });
  const manifest = {
    name,
    toolchain: { kind: toolchain },
    sources: [entry],
    entry,
    segments: [{ name: "code", start: 0x0801, end: 0x9fff, kind: "code" }],
    vicBank: 0,
    port01Plan: [{ phase: "run", value: 0x37 }],
  };
  fs.mkdirSync(path.join(real, "src"), { recursive: true });
  try {
    fs.writeFileSync(sourcePath, source, { flag: "wx" });
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    fs.writeFileSync(ledgerPath, `${JSON.stringify(emptyLedger(name), null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ToolValidationError("A project file was created concurrently; init does not overwrite files.", { path: "$.dir" });
    throw error;
  }
  return { dir: real, files: [MANIFEST_FILE, entry, "project.json"] };
}

const INIT_SOURCE_TASS = `; Minimal project: sets the border colour and loops.
* = $0801
        .word (+), 10
        .null $9e, format("%d", start)
+       .word 0
start   lda #$05
        sta $d020
        jmp start
`;

const INIT_SOURCE_CA65 = `; Minimal project: sets the border colour and loops.
; BASIC line 10 SYS 2061 starts the program; the code segment starts at $0801.
.segment "code"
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
