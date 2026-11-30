import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../tools/errors.js";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { setProgramSegments } from "../tools/translation/symbolRegistry.js";
import { setViceSymbols } from "../tools/translation/symbolRegistry.js";
import { emptyLedger, readLedger, writeLedger, type Ledger } from "./ledger.js";
import { MANIFEST_FILE, MAX_MANIFEST_BYTES, INIT_SOURCE, parseManifest, resolveProjectFile, type ProjectManifest } from "./manifest.js";
import { buildMemoryMap, type MemoryMap } from "./memoryMap.js";
import { getAdapter, listAdapters, registerAdapter, type BuildDiagnostic, type ToolInfo } from "./toolchain.js";
import { builtinAdapter } from "./adapters/builtin.js";
import { tass64Adapter } from "./adapters/tass64.js";

registerAdapter(builtinAdapter);
registerAdapter(tass64Adapter);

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

export async function detectTools(): Promise<ToolInfo[]> {
  const tools: ToolInfo[] = [];
  for (const adapter of listAdapters()) {
    const toolPath = await adapter.detect();
    if (toolPath) tools.push({ name: adapter.kind, version: (await adapter.version(toolPath)) ?? "unknown", path: toolPath });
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
  const outDir = path.join(realDir, BUILD_DIR);
  fs.mkdirSync(outDir, { recursive: true });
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
    return finish({ ok: false, diagnostics: [], memoryMap: declaredOverlaps, tools: [] });
  }

  const adapter = getAdapter(manifest.toolchain.kind);
  const toolPath = await adapter.detect();
  if (!toolPath) {
    throw new ToolValidationError(
      `The ${adapter.kind} toolchain is not installed or not on PATH. Install it, or set the operator variable for its path (C64BRIDGE_TOOL_${adapter.kind.toUpperCase()}).`,
      { path: "$.toolchain.kind" },
    );
  }
  const tool: ToolInfo = { name: adapter.kind, version: (await adapter.version(toolPath)) ?? "unknown", path: toolPath };
  let output;
  try {
    output = await adapter.build({
      projectDir: realDir, manifest, entry: manifest.entry, segments: manifest.segments, outDir, listing: options.listing === true,
      ...(options.signal ? { signal: options.signal } : {}),
    }, toolPath);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ToolValidationError(error instanceof Error ? error.message : String(error), { path: "$.toolchain.options" });
  }
  const memoryMap = baseMap(output.placed);
  const ok = output.ok && !memoryMap.findings.some((f) => f.severity === "error");
  const used = Object.fromEntries(memoryMap.segments.map((s) => [s.name, s.used]));
  const result: BuildResult = {
    ok,
    diagnostics: output.diagnostics,
    memoryMap,
    tools: [tool],
    ...(output.rawOutput ? { rawOutput: output.rawOutput.slice(0, 8000) } : {}),
  };
  if (ok && output.prg) {
    fs.writeFileSync(prgFile, output.prg);
    fs.writeFileSync(labelsFile, adapter.exportLabels(output.labels));
    result.prgPath = prgFile;
    result.labelsPath = labelsFile;
    if (output.listing !== undefined) {
      fs.writeFileSync(listingFile, output.listing);
      result.listingPath = listingFile;
    } else {
      removeIfPresent(listingFile);
    }
    setViceSymbols(output.labels);
    setProgramSegments(manifest.segments.map((s) => ({ name: s.name, start: s.start, end: s.end })));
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

export async function initProject(dir: string, name: string, toolchain: string): Promise<InitResult> {
  getAdapter(toolchain);
  const real = resolveHostPath(dir, { purpose: "write" });
  fs.mkdirSync(real, { recursive: true });
  const manifestPath = path.join(real, MANIFEST_FILE);
  const sourcePath = path.join(real, "src", "main.asm");
  for (const existing of [manifestPath, sourcePath]) {
    if (fs.existsSync(existing)) throw new ToolValidationError(`${existing} already exists; init does not overwrite files.`, { path: "$.dir" });
  }
  const source = toolchain === "builtin" ? INIT_SOURCE : INIT_SOURCE_TASS;
  parseManifest({ name, toolchain: { kind: toolchain }, sources: ["src/main.asm"], entry: "src/main.asm", segments: [] });
  const manifest = {
    name,
    toolchain: { kind: toolchain },
    sources: ["src/main.asm"],
    entry: "src/main.asm",
    segments: [{ name: "code", start: 0x0801, end: 0x9fff, kind: "code" }],
    vicBank: 0,
    port01Plan: [{ phase: "run", value: 0x37 }],
  };
  fs.mkdirSync(path.join(real, "src"), { recursive: true });
  fs.writeFileSync(sourcePath, source);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  writeLedger(real, emptyLedger(name));
  return { dir: real, files: [MANIFEST_FILE, "src/main.asm", "project.json"] };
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
