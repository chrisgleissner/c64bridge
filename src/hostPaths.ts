// Confinement of host file paths that originate from tool arguments.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolValidationError } from "./tools/errors.js";

export type HostPathPurpose = "read" | "write";

export interface ResolveHostPathOptions {
  readonly purpose: HostPathPurpose;
  /** Read only: largest file accepted, in bytes. Default 16 MiB. */
  readonly maxBytes?: number;
  /** Replaces the default allowed roots. Intended for tests. */
  readonly roots?: readonly string[];
}

export const DEFAULT_MAX_READ_BYTES = 16 * 1024 * 1024;
export const DISK_IMAGE_MAX_READ_BYTES = 64 * 1024 * 1024;
export const ALLOWED_DIRS_ENV = "C64BRIDGE_ALLOWED_DIRS";
export const ALLOW_HIDDEN_PATHS_ENV = "C64BRIDGE_ALLOW_HIDDEN_PATHS";

/** True when candidate equals root or lies inside it. Both must be absolute. */
export function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Real path of the deepest existing ancestor, with the nonexistent remainder appended. */
function realpathOfDeepest(target: string): string {
  const pending: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...pending.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      let isLink = false;
      try { isLink = fs.lstatSync(current).isSymbolicLink(); } catch { /* does not exist */ }
      // A dangling symlink would be followed by a later write, so its target cannot be vetted.
      if (isLink) throw new ToolValidationError(`Host path is a dangling symbolic link: ${current}`, { path: current });
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...pending.reverse());
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

function safeRealpath(p: string): string {
  try { return realpathOfDeepest(path.resolve(p)); } catch { return path.resolve(p); }
}

/** The user's home: $HOME, else os.homedir(). Bun's os.homedir() does not follow $HOME. */
export function homeDirectory(): string {
  return process.env.HOME || os.homedir();
}

/** Parent of task state, default run directories and diagnostics: C64BRIDGE_STATE_DIR, else ~/.c64bridge. Read at call time. */
export function stateRootDir(): string {
  const configured = process.env.C64BRIDGE_STATE_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(homeDirectory(), ".c64bridge");
}

/**
 * Expand exactly "~" and a leading "~/" (or "~" followed by the platform separator)
 * to the home directory. JSON tool arguments never pass through a shell, so clients
 * that follow the documented ~/.c64bridge root send the literal tilde. "~user" forms
 * are not expanded.
 */
function expandHome(input: string): string {
  if (input === "~") return homeDirectory();
  if (input.startsWith("~/") || input.startsWith(`~${path.sep}`)) {
    return path.join(homeDirectory(), input.slice(2));
  }
  return input;
}

/** Allowed roots (real paths). Reads cwd, environment and home directory at call time. */
export function allowedHostRoots(): string[] {
  const roots: string[] = [];
  const cwd = safeRealpath(process.cwd());
  const home = safeRealpath(homeDirectory());
  if (cwd !== home && cwd !== path.parse(cwd).root) roots.push(cwd);
  roots.push(safeRealpath(path.join(homeDirectory(), ".c64bridge")));
  roots.push(safeRealpath(stateRootDir()));
  roots.push(safeRealpath(os.tmpdir()));
  const extra = process.env[ALLOWED_DIRS_ENV];
  if (extra) {
    for (const entry of extra.split(path.delimiter)) {
      const trimmed = entry.trim();
      if (trimmed && trimmed !== "*") roots.push(safeRealpath(trimmed));
    }
  }
  return [...new Set(roots)];
}

/**
 * Resolve a file name that the server appends to an already resolved directory.
 * The final path is checked again: a symbolic link planted at that name in a
 * shared directory (for example the temp directory) must not redirect the write
 * outside the allowed roots.
 */
export function resolveHostChildPath(dir: string, ...names: string[]): string {
  return resolveHostPath(path.join(dir, ...names), { purpose: "write" });
}

/** True when both paths name one file: the same path, a link to it, or another spelling on a file system that ignores case. */
function sameHostFile(a: string, b: string): boolean {
  if (a === b) return true;
  const [first, second] = [a, b].map((file) => {
    try { return fs.statSync(file, { bigint: true }); } catch { return undefined; }
  });
  return first !== undefined && second !== undefined && first.ino !== 0n && first.dev === second.dev && first.ino === second.ino;
}

/**
 * The first of `inputs` that one of `targets` would replace. The operations that read a host file and write another one
 * refuse such a target, also with `overwrite`, because the content of the input would be lost.
 */
export function inputReplacedBy(targets: readonly string[], inputs: Iterable<string | undefined>): string | undefined {
  for (const input of inputs) {
    if (input === undefined) continue;
    const file = path.resolve(expandHome(input));
    if (targets.some((target) => sameHostFile(file, target))) return file;
  }
  return undefined;
}

/** Refuses `targets` when one of them is an input file. */
export function refuseInputAsOutput(targets: readonly string[], inputs: Iterable<string | undefined>, argument: string): void {
  const input = inputReplacedBy(targets, inputs);
  if (input !== undefined) {
    throw new ToolValidationError(`The output would replace the input file ${input}. Choose another output name or directory.`, { path: argument, details: { input } });
  }
}

/** Default output directory under the working directory, or under the state root (~/.c64bridge by default) when the working directory is not an allowed root. */
export function defaultHostOutputDir(...names: string[]): string {
  try {
    return resolveHostPath(path.join(process.cwd(), ...names), { purpose: "write" });
  } catch (error) {
    if (!(error instanceof ToolValidationError)) throw error;
    return resolveHostPath(path.join(stateRootDir(), ...names), { purpose: "write" });
  }
}

/** Real paths of the files the server reads its configuration from, and of the background task state file. */
function protectedHostFiles(): string[] {
  const files: string[] = [];
  const configured = process.env.C64BRIDGE_CONFIG;
  if (configured) files.push(configured);
  files.push(path.join(process.cwd(), ".c64bridge.json"));
  files.push(path.join(homeDirectory(), ".c64bridge.json"));
  files.push(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".c64bridge.json"));
  files.push(taskStateFile());
  return files.map(safeRealpath);
}

/** The background task state file: C64_TASK_STATE_FILE, else tasks.json below the state root. */
function taskStateFile(): string {
  const taskState = process.env.C64_TASK_STATE_FILE;
  return taskState ? path.resolve(taskState) : path.join(stateRootDir(), "tasks.json");
}

/** Real paths of server-owned directories; no tool may read or write anything inside them. */
function protectedHostTrees(): string[] {
  const stateFile = taskStateFile();
  const tasksHome = path.dirname(stateFile);
  const diagnostics = process.env.C64BRIDGE_DIAGNOSTICS_DIR?.trim();
  const cwd = safeRealpath(process.cwd());
  return [
    // The task state lock: a planted claim file would block every task operation.
    `${stateFile}.lock`,
    // Background task folders (task.json, result.json, log) and the find/run state.
    path.join(tasksHome, "tasks"),
    path.join(tasksHome, "meta"),
    // Diagnostics session files: the audit trail of tool calls.
    diagnostics ? path.resolve(diagnostics) : path.join(stateRootDir(), "diagnostics"),
  ].map(safeRealpath)
    // An operator who points state at a directory that contains the working directory keeps using it.
    .filter((tree) => !isWithin(tree, cwd));
}

function hiddenPathsAllowed(): boolean {
  return process.env[ALLOW_HIDDEN_PATHS_ENV]?.trim() === "1";
}

function confinementDisabled(): boolean {
  const extra = process.env[ALLOWED_DIRS_ENV];
  return !!extra && extra.trim() === "*";
}

/**
 * Resolve a tool-supplied path to an absolute real path inside the allowed roots.
 * Throws ToolValidationError for paths outside the roots, dangling symlinks and oversized reads.
 */
export function resolveHostPath(input: string, options: ResolveHostPathOptions): string {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    throw new ToolValidationError("Host path must be a non-empty string without NUL bytes.");
  }
  const resolved = path.resolve(expandHome(input));
  const disabled = !options.roots && confinementDisabled();
  const real = disabled ? resolved : realpathOfDeepest(resolved);
  if (!disabled) {
    const roots = options.roots ? options.roots.map(safeRealpath) : allowedHostRoots();
    if (!roots.some((root) => isWithin(root, real))) {
      throw new ToolValidationError(
        `Host path is outside the allowed directories: ${resolved}. Allowed roots: ${roots.join(", ")}. `
          + `Copy the file into the working directory, or add directories with the ${ALLOWED_DIRS_ENV} environment variable (entries separated by "${path.delimiter}"; "*" disables confinement).`,
        { path: resolved, details: { allowedRoots: roots, env: ALLOWED_DIRS_ENV } },
      );
    }
  }
  if (protectedHostFiles().includes(real) || protectedHostTrees().some((tree) => isWithin(tree, real))) {
    throw new ToolValidationError(
      `Host path is a server configuration or state file and cannot be used by tools: ${resolved}.`,
      { path: resolved },
    );
  }
  if (!disabled && !hiddenPathsAllowed()) {
    const roots = options.roots ? options.roots.map(safeRealpath) : allowedHostRoots();
    const visible = roots.some((root) => isWithin(root, real)
      && !path.relative(root, real).split(path.sep).some((part) => part.startsWith(".") && part !== "." && part !== ".."));
    if (!visible) {
      throw new ToolValidationError(
        `Host path has a hidden component (name starting with ".") below an allowed directory: ${resolved}. `
          + `Set ${ALLOW_HIDDEN_PATHS_ENV}=1 to allow hidden paths.`,
        { path: resolved, details: { env: ALLOW_HIDDEN_PATHS_ENV } },
      );
    }
  }
  if (options.purpose === "read") {
    const limit = options.maxBytes ?? DEFAULT_MAX_READ_BYTES;
    let stat: fs.Stats | undefined;
    try { stat = fs.statSync(real); } catch { stat = undefined; }
    if (stat && !stat.isFile()) {
      throw new ToolValidationError(`Host path is not a regular file: ${resolved}`, { path: resolved });
    }
    if (stat && stat.size > limit) {
      throw new ToolValidationError(`Host file is too large to read: ${resolved} is ${stat.size} bytes, limit is ${limit} bytes.`, { path: resolved });
    }
  }
  return real;
}

/**
 * Resolve a tool-supplied path and read it as a regular file. The file is
 * opened first (without following a final symbolic link and without blocking
 * on a FIFO) and the type and size are checked on the opened handle, so the
 * file cannot be swapped between the check and the read. The size limit is
 * enforced on the bytes actually read.
 */
export async function readHostFile(input: string, options: Omit<ResolveHostPathOptions, "purpose"> = {}): Promise<Buffer> {
  const real = resolveHostPath(input, { ...options, purpose: "read" });
  const limit = options.maxBytes ?? DEFAULT_MAX_READ_BYTES;
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const handle = await fs.promises.open(real, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new ToolValidationError(`Host path is not a regular file: ${real}`, { path: real });
    }
    if (stat.size > limit) {
      throw new ToolValidationError(`Host file is too large to read: ${real} is ${stat.size} bytes, limit is ${limit} bytes.`, { path: real });
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > limit) {
        throw new ToolValidationError(`Host file is too large to read: ${real} grew beyond the limit of ${limit} bytes.`, { path: real });
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}
