import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { homeDirectory } from "../hostPaths.js";
import { ToolExecutionError, ToolValidationError } from "../tools/errors.js";
import { CONSTANTS_HEADING, LABELS_HEADING } from "../tools/translation/symbolRegistry.js";
import type { ManifestSegment, ProjectManifest } from "./manifest.js";
import type { PlacedRange, WrittenStatement } from "./memoryMap.js";

export interface ToolInfo {
  name: string;
  version: string;
  path: string;
}

export interface BuildDiagnostic {
  file: string;
  line: number;
  column?: number;
  severity: "error" | "warning";
  message: string;
  tool: string;
}

export interface BuildRequest {
  /** Real path of the project directory. Tools run with this as the working directory. */
  projectDir: string;
  manifest: ProjectManifest;
  /** Entry and sources as paths relative to `projectDir`, validated to lie inside it. */
  entry: string;
  segments: readonly ManifestSegment[];
  /** Absolute path of the directory for tool outputs (inside the project directory). */
  outDir: string;
  listing: boolean;
  /** Time limit of the tool. Default: TOOL_TIMEOUT_MS. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BuildOutput {
  /** True when the tool succeeded and produced a PRG. */
  ok: boolean;
  diagnostics: BuildDiagnostic[];
  prg?: Uint8Array;
  /** Label name to address. */
  labels: ReadonlyMap<string, number>;
  /** Names defined with `=`, which the tool does not list as labels: zero-page variables, and plain numbers too. */
  constants?: ReadonlyMap<string, number>;
  /** Where the tool placed output: named segments or sections where it reports them, else unnamed blocks. */
  placed: PlacedRange[];
  /** Output per source statement, where the tool reports it. */
  written?: WrittenStatement[];
  /** Listing text, when requested and the tool delivers one. */
  listing?: string;
  /** The tool's own output, set when errors could not be parsed into diagnostics. */
  rawOutput?: string;
}

/** How a tool is started: an executable, or `java -jar <jar>` for Java tools such as Kick Assembler. */
export type Launcher =
  | { kind: "executable"; executable: string; env: string }
  | { kind: "java-jar"; jarEnv: string; javaEnv?: string };

/** A named tool of a toolchain, for example `ca65` and `ld65` of the cc65 toolchain. */
export interface ToolSpec {
  name: string;
  launcher: Launcher;
}

/** A tool found on this host. `command` and `prefixArgs` start it; the manifest never supplies either. */
export interface ResolvedTool {
  name: string;
  command: string;
  prefixArgs: readonly string[];
  /** Path reported to the caller: the executable, or the jar for a Java tool. */
  path: string;
  version?: string;
}

/**
 * One toolchain behind `c64_project build`. A toolchain declares its `tools`; the framework resolves each tool and
 * passes the result to `version` and `build`. The parts of the roadmap interface: tool detection (`tools`),
 * `version`, `build` (run the tools, map errors to file and line, return the placed address ranges),
 * `parseLabels` (the tool's own label output into the internal symbol format) and `checkInputs` (refuse sources
 * that read files outside the project before any external tool starts).
 */
export interface ToolchainAdapter {
  /** The `toolchain.kind` of the manifest. */
  readonly kind: string;
  readonly tools: readonly ToolSpec[];
  version(tool: ResolvedTool): Promise<string | undefined>;
  build(request: BuildRequest, tools: Readonly<Record<string, ResolvedTool>>): Promise<BuildOutput>;
  /** Label output of the tool into the internal symbol format (name to address). */
  parseLabels(text: string): Map<string, number>;
  /** Throws ToolValidationError when a source reads a file outside the project. Not needed for the built-in assembler. */
  checkInputs?(request: BuildRequest): void;
}

/**
 * `al C:0810 .name` lines in address then name order, so that equal label sets give equal files. The constants have a
 * heading of their own, by which `parseSymbolFile` knows them. They come first, because VICE shows the last name of an address.
 */
export function viceLabelText(labels: ReadonlyMap<string, number>, constants: ReadonlyMap<string, number> = new Map()): string {
  const lines = (symbols: Array<[string, number]>) => symbols
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}\n`).join("");
  const numbers = lines([...constants].filter(([name]) => !labels.has(name)));
  return `${numbers ? `${CONSTANTS_HEADING}\n${numbers}${LABELS_HEADING}\n` : ""}${lines([...labels])}`;
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Where users install tools. A client that is started from a desktop often gives the server a PATH without them. */
const usualToolDirectories = () => [path.join(homeDirectory(), ".local", "bin"), path.join(homeDirectory(), "bin"), "/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin"];

function findOnPath(executable: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? "").split(path.delimiter), ...usualToolDirectories()]) {
    if (!dir) continue;
    const candidate = path.join(dir, executable);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Resolves a launcher. An executable is the operator variable (absolute path) or the fixed name on PATH or in a usual directory.
 * A Java tool needs the operator variable with the absolute path of the jar, and `java` on PATH or in `javaEnv`.
 */
export function resolveLauncher(spec: ToolSpec): ResolvedTool | undefined {
  const launcher = spec.launcher;
  if (launcher.kind === "executable") {
    const configured = process.env[launcher.env];
    const found = configured ? (path.isAbsolute(configured) && isExecutable(configured) ? configured : undefined) : findOnPath(launcher.executable);
    return found ? { name: spec.name, command: found, prefixArgs: [], path: found } : undefined;
  }
  const jar = process.env[launcher.jarEnv];
  if (!jar || !path.isAbsolute(jar) || !fs.existsSync(jar)) return undefined;
  const javaConfigured = launcher.javaEnv ? process.env[launcher.javaEnv] : undefined;
  const java = javaConfigured ? (path.isAbsolute(javaConfigured) && isExecutable(javaConfigured) ? javaConfigured : undefined) : findOnPath("java");
  return java ? { name: spec.name, command: java, prefixArgs: ["-jar", jar], path: jar } : undefined;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The signal that ended the program, when it was not the time limit. */
  signal?: string;
}

export const TOOL_TIMEOUT_MS = 60_000;
/** A program that is asked to end at the time limit can still say where it was; after this time it is killed. */
const END_GRACE_MS = 1_000;
const TOOL_MAX_BUFFER = 8 * 1024 * 1024;

/** Removes the work directory of a build. A process that the tool started itself may still write into it for a moment. */
export function removeWorkDirectory(directory: string): void {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}

/** Starts a program with an argument list and no shell. It has ended when the promise settles, also after a cancellation. */
export function runProgram(tool: ResolvedTool, args: readonly string[], options: { cwd: string; signal?: AbortSignal; timeoutMs?: number }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const limit = options.timeoutMs ?? TOOL_TIMEOUT_MS;
    let timedOut = false;
    const timers: NodeJS.Timeout[] = [];
    const child = execFile(
      tool.command, [...tool.prefixArgs, ...args],
      { cwd: options.cwd, maxBuffer: TOOL_MAX_BUFFER, killSignal: "SIGKILL", shell: false, windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) },
      (error, stdout, stderr) => {
        timers.forEach(clearTimeout);
        if (error && (error as { name?: string }).name === "AbortError") {
          // Node reports the cancellation at once and only asks the process to end, which may still write its files.
          if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return reject(error);
          child.once("exit", () => reject(error));
          child.kill("SIGKILL");
          return;
        }
        const e = error as (NodeJS.ErrnoException & { signal?: string | null }) | null;
        if (e && (typeof e.code === "string")) return reject(new ToolExecutionError(`${tool.name} could not run: ${e.message}`, { details: { code: e.code } }));
        resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut, ...(e?.signal && !timedOut ? { signal: e.signal } : {}) });
      },
    );
    // The time limit of execFile closes the output before it ends the program, and the last message would be lost.
    timers.push(setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, limit), setTimeout(() => child.kill("SIGKILL"), limit + END_GRACE_MS));
  });
}

const adapters = new Map<string, ToolchainAdapter>();

export function registerAdapter(adapter: ToolchainAdapter): void {
  adapters.set(adapter.kind, adapter);
}

export function getAdapter(kind: string): ToolchainAdapter {
  const adapter = adapters.get(kind);
  if (!adapter) {
    throw new ToolValidationError(`Unknown toolchain ${kind}. Available: ${[...adapters.keys()].join(", ")}.`, { path: "$.toolchain.kind" });
  }
  return adapter;
}

export function listAdapters(): readonly ToolchainAdapter[] {
  return [...adapters.values()];
}
