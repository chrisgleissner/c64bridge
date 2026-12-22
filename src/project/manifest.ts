import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../tools/errors.js";
import { isWithin } from "../hostPaths.js";

export const MANIFEST_FILE = "c64project.json";
export const LEDGER_FILE = "project.json";
export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_SOURCES = 256;
export const MAX_SEGMENTS = 64;

/** What a segment holds. VIC data (sprites, charset, screen, bitmap) is checked against the VIC bank. */
export type SegmentKind = "code" | "data" | "sprites" | "charset" | "screen" | "bitmap";
export const SEGMENT_KINDS: readonly SegmentKind[] = ["code", "data", "sprites", "charset", "screen", "bitmap"];
export const VIC_KINDS: ReadonlySet<SegmentKind> = new Set(["sprites", "charset", "screen", "bitmap"]);

export interface ManifestSegment {
  name: string;
  start: number;
  end: number;
  budget?: number;
  kind: SegmentKind;
  /** Port 01 phases in which the CPU uses the segment; every phase when absent. */
  phases?: string[];
}

export interface Port01Phase {
  phase: string;
  value: number;
}

export interface ProjectManifest {
  name: string;
  toolchain: { kind: string; options?: Record<string, unknown> };
  sources: string[];
  entry: string;
  segments: ManifestSegment[];
  vicBank: 0 | 1 | 2 | 3;
  port01Plan: Port01Phase[];
  /** Accepted and kept for later milestones (asset steps, music, scenarios, packaging); the build does not run them. */
  assets?: unknown[];
  music?: unknown;
  scenarios?: string[];
  package?: unknown;
}

function fail(message: string, jsonPath: string): never {
  throw new ToolValidationError(`${MANIFEST_FILE}: ${message}`, { path: jsonPath });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function address(value: unknown, jsonPath: string): number {
  let n: number | undefined;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    const m = /^(?:\$|0x)([0-9a-f]{1,4})$/i.exec(value);
    if (m) n = parseInt(m[1]!, 16);
  }
  if (n === undefined || !Number.isInteger(n) || n < 0 || n > 0xffff) fail("expected an address 0..65535 or \"$HHHH\".", jsonPath);
  return n;
}

function relativePath(value: unknown, jsonPath: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || value.includes("\0")) fail("expected a non-empty relative path.", jsonPath);
  if (path.isAbsolute(value) || value.split(/[\\/]/).includes("..") || value.startsWith("-")) {
    fail("the path must be relative, below the project directory and must not start with '-'.", jsonPath);
  }
  return value;
}

/** Validates the manifest read from `c64project.json`. Throws ToolValidationError with the JSON path of the defect. */
export function parseManifest(value: unknown): ProjectManifest {
  if (!isRecord(value)) fail("expected an object.", "$");
  const name = value.name;
  if (typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(name)) fail("name must be 1-64 characters of A-Z a-z 0-9 _ . -.", "$.name");
  const tc = value.toolchain;
  if (!isRecord(tc) || typeof tc.kind !== "string" || !/^[a-z0-9_-]{1,32}$/.test(tc.kind)) fail("expected { kind, options? }.", "$.toolchain");
  if (tc.options !== undefined && !isRecord(tc.options)) fail("options must be an object.", "$.toolchain.options");
  if (!Array.isArray(value.sources) || value.sources.length === 0 || value.sources.length > MAX_SOURCES) fail(`expected 1-${MAX_SOURCES} source paths.`, "$.sources");
  const sources = value.sources.map((s, i) => relativePath(s, `$.sources[${i}]`));
  const entry = relativePath(value.entry, "$.entry");
  if (!sources.includes(entry)) fail("entry must be one of sources.", "$.entry");
  if (!Array.isArray(value.segments) || value.segments.length > MAX_SEGMENTS) fail(`expected up to ${MAX_SEGMENTS} segments.`, "$.segments");
  const names = new Set<string>();
  const segments = value.segments.map((raw, i): ManifestSegment => {
    const p = `$.segments[${i}]`;
    if (!isRecord(raw)) fail("expected an object.", p);
    if (typeof raw.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(raw.name)) fail("name must be an identifier of up to 32 characters.", `${p}.name`);
    if (names.has(raw.name)) fail(`duplicate segment name ${raw.name}.`, `${p}.name`);
    names.add(raw.name);
    const start = address(raw.start, `${p}.start`);
    const end = address(raw.end, `${p}.end`);
    if (end < start) fail("end is below start.", `${p}.end`);
    let budget: number | undefined;
    if (raw.budget !== undefined) {
      if (typeof raw.budget !== "number" || !Number.isInteger(raw.budget) || raw.budget < 0 || raw.budget > 0x10000) fail("budget must be an integer 0..65536.", `${p}.budget`);
      budget = raw.budget;
    }
    const kind = (raw.kind ?? "code") as SegmentKind;
    if (!SEGMENT_KINDS.includes(kind)) fail(`kind must be one of ${SEGMENT_KINDS.join(", ")}.`, `${p}.kind`);
    let phases: string[] | undefined;
    if (raw.phases !== undefined) {
      if (!Array.isArray(raw.phases) || raw.phases.some((x) => typeof x !== "string")) fail("phases must be a list of phase names.", `${p}.phases`);
      phases = raw.phases as string[];
    }
    return { name: raw.name, start, end, kind, ...(budget !== undefined ? { budget } : {}), ...(phases ? { phases } : {}) };
  });
  const bank = value.vicBank ?? 0;
  if (bank !== 0 && bank !== 1 && bank !== 2 && bank !== 3) fail("vicBank must be 0, 1, 2 or 3.", "$.vicBank");
  const planRaw = value.port01Plan ?? [{ phase: "run", value: 0x37 }];
  if (!Array.isArray(planRaw) || planRaw.length > 16) fail("expected up to 16 phases.", "$.port01Plan");
  const port01Plan = planRaw.map((raw, i): Port01Phase => {
    const p = `$.port01Plan[${i}]`;
    if (!isRecord(raw) || typeof raw.phase !== "string" || raw.phase.length === 0 || raw.phase.length > 32) fail("expected { phase, value }.", p);
    if (typeof raw.value !== "number" || !Number.isInteger(raw.value) || raw.value < 0 || raw.value > 255) fail("value must be 0..255.", `${p}.value`);
    return { phase: raw.phase, value: raw.value };
  });
  for (const [i, seg] of segments.entries()) {
    for (const phase of seg.phases ?? []) {
      if (!port01Plan.some((p) => p.phase === phase)) fail(`phase ${phase} is not in port01Plan.`, `$.segments[${i}].phases`);
    }
  }
  let scenarios: string[] | undefined;
  if (value.scenarios !== undefined) {
    if (!Array.isArray(value.scenarios) || value.scenarios.length > 256) fail("expected a list of paths.", "$.scenarios");
    scenarios = value.scenarios.map((s, i) => relativePath(s, `$.scenarios[${i}]`));
  }
  if (value.assets !== undefined && (!Array.isArray(value.assets) || value.assets.length > 256)) fail("expected a list of { op, args }.", "$.assets");
  return {
    name,
    toolchain: { kind: tc.kind, ...(tc.options ? { options: tc.options } : {}) },
    sources,
    entry,
    segments,
    vicBank: bank,
    port01Plan,
    ...(value.assets ? { assets: value.assets as unknown[] } : {}),
    ...(value.music !== undefined ? { music: value.music } : {}),
    ...(scenarios ? { scenarios } : {}),
    ...(value.package !== undefined ? { package: value.package } : {}),
  };
}

/** Resolves a manifest path below the real project directory; the file must be a regular file inside it. */
export function resolveProjectFile(realDir: string, relative: string, jsonPath: string): string {
  const joined = path.resolve(realDir, relative);
  let real: string;
  try {
    real = fs.realpathSync(joined);
  } catch {
    throw new ToolValidationError(`${relative} does not exist in the project directory.`, { path: jsonPath });
  }
  if (!isWithin(realDir, real) || !fs.statSync(real).isFile()) {
    throw new ToolValidationError(`${relative} is not a regular file inside the project directory.`, { path: jsonPath });
  }
  return real;
}

export const INIT_SOURCE = `; Minimal project: sets the border colour and loops.
; For c64_test, include the test hook behind the main loop: .include "testhook.asm" (c64://gamedev/test-hook).
; BASIC line 10 SYS 2061 starts the program with RUN; the code segment starts at $0801.
; Keep start directly behind the BASIC line, or change the SYS address (2061 = $080D).
.segment code
        .word next_line, 10
        .byte $9e, "2061", 0
next_line:
        .word 0
start:  lda #$05
        sta $d020
        jmp start
`;
