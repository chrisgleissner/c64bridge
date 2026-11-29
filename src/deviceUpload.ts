// Upload of host files and folders to Ultimate storage (SD card, USB drives) over FTP.
// The FTP connection is reached through the FtpSession interface so tests can inject a fake.
import fs from "node:fs";
import path from "node:path";
import { assertSafeDevicePath } from "./devicePathSafety.js";
import { resolveHostPath } from "./hostPaths.js";
import { ToolError, ToolExecutionError, ToolValidationError } from "./tools/errors.js";

export interface RemoteEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

/** The FTP operations the upload needs. Directories are absolute device paths; names are single path segments. */
export interface FtpSession {
  /** Entries of a folder, or null when the folder does not exist. */
  listDir(dir: string): Promise<RemoteEntry[] | null>;
  makeDir(dir: string): Promise<void>;
  /** Stores a host file as dir/name. The firmware truncates an existing file when the transfer starts. */
  upload(dir: string, name: string, localFile: string): Promise<void>;
  /** Size in bytes reported by SIZE, or null when the file does not exist. */
  size(dir: string, name: string): Promise<number | null>;
  /** Closes the connection; aborts a transfer in progress. */
  close(): void;
}

export interface UploadOptions {
  readonly inputPath: string;
  readonly path: string;
  readonly overwrite: boolean;
  /** Called once validation and local planning have passed; the session is closed on every path after it opens. */
  readonly openSession: () => Promise<FtpSession>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (completed: number, total: number, message: string) => void;
}

export interface UploadedFile {
  readonly source: string;
  readonly path: string;
  readonly bytes: number;
  readonly replaced: boolean;
}

export interface UploadResult {
  readonly destination: string;
  readonly files: UploadedFile[];
  readonly createdFolders: string[];
  readonly skipped: string[];
  readonly cancelled: boolean;
}

export const MAX_UPLOAD_FILES = 500;
const PROTECTED_ROOTS = new Set(["flash", "temp"]);
const DISK_IMAGE_EXTENSIONS = /\.(d64|d71|d81|d80|d82|g64|g71|t64|dnp|d2m|d4m)$/i;

interface LocalFile {
  readonly local: string;
  /** Path below the destination folder, with "/" separators. */
  readonly rel: string;
  readonly bytes: number;
}

interface LocalPlan {
  readonly files: LocalFile[];
  readonly skipped: string[];
}

const UNSAFE_NAME = /[\u0000-\u001f\u007f\\]/;

/** Host names become FTP command arguments, so a control character (CR, LF) or backslash is refused. */
function assertSafeHostName(name: string, where: string): void {
  if (UNSAFE_NAME.test(name)) {
    throw new ToolValidationError(
      `${where} ${JSON.stringify(name)} contains a control character or backslash, which cannot be used in a device file name. Rename it. Nothing was uploaded.`,
      { path: "$.inputPath" },
    );
  }
}

/** Name the upload is stored under: the last component of inputPath as given (so a symbolic link keeps its own name). */
function uploadName(inputPath: string, real: string): string {
  const given = path.basename(inputPath.replace(/[\\/]+$/, ""));
  return given === "" || given === "." || given === ".." || given === "~" ? path.basename(real) : given;
}

export function isDiskImageName(name: string): boolean {
  return DISK_IMAGE_EXTENSIONS.test(name);
}

/** Splits a device path and applies the folder rules that need no device access. */
export function parseDestination(value: string): string[] {
  const parts = value.split("/").filter((part) => part !== "");
  if (parts.length === 0) {
    throw new ToolValidationError("path must name a folder on a storage device, for example /USB2/Demos. The device root cannot be written to.", { path: "$.path" });
  }
  assertSafeDevicePath(`/${parts.join("/")}`, "Destination path");
  if (parts.some((part) => part.includes("\\"))) {
    throw new ToolValidationError("path must not contain a backslash; use / between folders.", { path: "$.path" });
  }
  if (PROTECTED_ROOTS.has(parts[0].toLowerCase())) {
    throw new ToolValidationError(
      `Uploads to /${parts[0]} are refused: /Flash holds the configuration and ROMs, and /Temp is a RAM disk that is wiped at reboot. Use a folder on the SD card or a USB drive.`,
      { path: "$.path" },
    );
  }
  const image = parts.find(isDiskImageName);
  if (image) {
    throw new ToolValidationError(
      `Uploads into a disk image are refused: "${image}" in the path is a disk image. Upload the file to a normal folder and mount the image from there.`,
      { path: "$.path" },
    );
  }
  return parts;
}

/** Collects the files to upload. Symbolic links and names starting with "." are skipped and reported. */
export function planLocalFiles(inputPath: string): LocalPlan {
  // The "write" purpose applies the same confinement and hidden-path checks without requiring a regular file.
  const root = resolveHostPath(inputPath, { purpose: "write" });
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    throw new ToolValidationError(`Host path does not exist: ${root}`, { path: "$.inputPath" });
  }
  const files: LocalFile[] = [];
  const skipped: string[] = [];
  const rootName = uploadName(inputPath, root);
  assertSafeHostName(rootName, "The name");
  if (stat.isFile()) {
    files.push({ local: root, rel: rootName, bytes: stat.size });
  } else if (stat.isDirectory()) {
    if (isDiskImageName(rootName)) {
      throw new ToolValidationError(
        `The folder "${rootName}" has a disk image extension; the device would treat it as an image. Rename it before uploading.`,
        { path: "$.inputPath" },
      );
    }
    const walk = (dir: string, rel: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const entryRel = `${rel}/${entry.name}`;
        const full = path.join(dir, entry.name);
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) {
          skipped.push(entryRel);
        } else if (entry.isDirectory()) {
          assertSafeHostName(entry.name, "The folder");
          if (isDiskImageName(entry.name)) {
            throw new ToolValidationError(
              `The folder "${entryRel}" has a disk image extension; the device would treat it as an image. Rename it before uploading.`,
              { path: "$.inputPath" },
            );
          }
          walk(full, entryRel);
        } else if (entry.isFile()) {
          assertSafeHostName(entry.name, "The file");
          files.push({ local: full, rel: entryRel, bytes: fs.statSync(full).size });
        } else {
          skipped.push(entryRel);
        }
      }
    };
    walk(root, rootName);
  } else {
    throw new ToolValidationError(`Host path is neither a file nor a folder: ${root}`, { path: "$.inputPath" });
  }
  if (files.length === 0) {
    throw new ToolValidationError(`Nothing to upload below ${root}: it has no regular files outside dot-files and symbolic links.`, { path: "$.inputPath" });
  }
  if (files.length > MAX_UPLOAD_FILES) {
    throw new ToolValidationError(`${files.length} files exceed the limit of ${MAX_UPLOAD_FILES} files per upload. Upload subfolders separately.`, { path: "$.inputPath" });
  }
  const empty = files.filter((file) => file.bytes === 0).map((file) => file.rel);
  if (empty.length > 0) {
    throw new ToolValidationError(
      `Empty files cannot be uploaded: the firmware creates no file for an empty upload but reports success. Remove or fill: ${empty.join(", ")}. Nothing was uploaded.`,
      { path: "$.inputPath", details: { emptyFiles: empty } },
    );
  }
  // The device matches names without regard to case: a file and a folder, two files or two folders
  // that differ only in case would address the same entry.
  const seen = new Map<string, { kind: "file" | "folder"; name: string }>();
  const note = (rel: string, kind: "file" | "folder"): void => {
    const key = rel.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined && !(other.kind === "folder" && kind === "folder" && other.name === rel)) {
      throw new ToolValidationError(`"${other.name}" and "${rel}" differ only in case; the device matches names without regard to case. Rename one. Nothing was uploaded.`, { path: "$.inputPath" });
    }
    seen.set(key, { kind, name: rel });
  };
  for (const file of files) {
    const segments = file.rel.split("/");
    for (let i = 1; i < segments.length; i += 1) note(segments.slice(0, i).join("/"), "folder");
    note(file.rel, "file");
  }
  return { files, skipped };
}

interface TargetFile extends LocalFile {
  /** Canonical (existing-case) folder parts of the target folder. */
  readonly dirParts: string[];
  readonly name: string;
  readonly replaces: boolean;
}

interface RemotePlan {
  readonly targets: TargetFile[];
  readonly createFolders: string[][];
  readonly clashes: string[];
}

const join = (parts: readonly string[]): string => `/${parts.join("/")}`;

/** Checks the whole upload against the device listings. Nothing is written. */
async function planRemote(session: FtpSession, destParts: string[], files: LocalFile[], overwrite: boolean): Promise<RemotePlan> {
  const listings = new Map<string, RemoteEntry[] | null>();
  const list = async (parts: string[]): Promise<RemoteEntry[] | null> => {
    const key = join(parts).toLowerCase();
    if (!listings.has(key)) listings.set(key, await session.listDir(join(parts)));
    return listings.get(key) ?? null;
  };
  const find = (entries: RemoteEntry[], name: string): RemoteEntry | undefined =>
    entries.find((entry) => entry.name.toLowerCase() === name.toLowerCase());

  const root = await list([]);
  if (root === null) throw new ToolExecutionError("The device FTP server did not list its root folder.");
  const storages = root.filter((entry) => entry.isDirectory && !PROTECTED_ROOTS.has(entry.name.toLowerCase())).map((entry) => entry.name);
  if (!find(root, destParts[0])) {
    throw new ToolValidationError(
      `Storage "${destParts[0]}" does not exist on the device. Available storage: ${storages.length > 0 ? storages.map((name) => `/${name}`).join(", ") : "none"}.`,
      { path: "$.path", details: { storage: storages } },
    );
  }

  const clashes: string[] = [];
  const createFolders: string[][] = [];
  const createdKeys = new Set<string>();

  /** Canonical parts of a folder below the root; parts past the first missing one keep the requested case. */
  const locate = async (parts: readonly string[], base: { canonical: string[]; exists: boolean } = { canonical: [], exists: true }): Promise<{ canonical: string[]; exists: boolean }> => {
    const canonical: string[] = [...base.canonical];
    let exists = base.exists;
    for (const part of parts) {
      if (exists) {
        const entries = await list(canonical);
        const match = entries ? find(entries, part) : undefined;
        if (match) {
          if (!match.isDirectory) {
            throw new ToolValidationError(`"${join([...canonical, match.name])}" is a file on the device, not a folder. Nothing was uploaded.`, { path: "$.path" });
          }
          canonical.push(match.name);
          continue;
        }
        exists = false;
      }
      canonical.push(part);
      const key = join(canonical).toLowerCase();
      if (!createdKeys.has(key)) {
        createdKeys.add(key);
        createFolders.push([...canonical]);
      }
    }
    return { canonical, exists };
  };

  const dest = await locate(destParts);
  const targets: TargetFile[] = [];
  for (const file of files) {
    const segments = file.rel.split("/");
    const name = segments.pop() as string;
    const folder = await locate(segments, dest);
    let replaces = false;
    let storeName = name;
    if (folder.exists) {
      const match = find((await list(folder.canonical)) ?? [], name);
      if (match?.isDirectory) {
        clashes.push(`${join([...folder.canonical, match.name])} is a folder`);
      } else if (match) {
        replaces = true;
        storeName = match.name;
        if (!overwrite) clashes.push(`${join([...folder.canonical, match.name])} already exists`);
      }
    }
    targets.push({ ...file, dirParts: folder.canonical, name: storeName, replaces });
  }
  return { targets, createFolders, clashes };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new UploadCancelled();
}

class UploadCancelled extends Error {}

/** Adds what was already written to an error raised after the first write. */
function withProgress(error: unknown, created: string[], uploaded: UploadedFile[], current: string | undefined): ToolExecutionError {
  const base = error instanceof ToolError
    ? error
    : new ToolExecutionError(error instanceof Error ? error.message : String(error), { code: "upload_failed" });
  const parts = [
    created.length > 0 ? `Folders created: ${created.join(", ")}.` : "No folders were created.",
    uploaded.length > 0 ? `Files stored and verified: ${uploaded.map((file) => file.path).join(", ")}.` : "No files were stored and verified.",
    current ? `${current} was being transferred and may be truncated or incomplete on the device; the firmware truncates a file when an upload starts.` : "",
  ].filter(Boolean);
  return new ToolExecutionError(`${base.message} ${parts.join(" ")}`, {
    code: base.code,
    details: { ...(base.details ?? {}), createdFolders: created, storedFiles: uploaded.map((file) => file.path), ...(current ? { incompleteFile: current } : {}) },
  });
}

/**
 * Uploads a host file or folder below a device folder. A file goes to path/<name>; a folder goes to
 * path/<folder name>/..., with its structure; the name is the last component of inputPath as given.
 * Arguments and host files are validated before the FTP connection is opened. The upload is then checked
 * against the device listings before anything is written, missing folders are created and each file is
 * stored and confirmed with SIZE.
 */
export async function uploadToDevice(options: UploadOptions): Promise<UploadResult> {
  const { signal } = options;
  const destParts = parseDestination(options.path);
  const local = planLocalFiles(options.inputPath);
  const uploaded: UploadedFile[] = [];
  const created: string[] = [];
  const result = (cancelled: boolean): UploadResult =>
    ({ destination: join(destParts), files: uploaded, createdFolders: created, skipped: local.skipped, cancelled });
  if (signal?.aborted) return result(true);
  const session = await options.openSession();
  const onAbort = (): void => session.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  let writing = false;
  let current: string | undefined;
  try {
    throwIfAborted(signal);
    const plan = await planRemote(session, destParts, local.files, options.overwrite);
    if (plan.clashes.length > 0) {
      const shown = plan.clashes.slice(0, 10).join("; ");
      const more = plan.clashes.length > 10 ? `; and ${plan.clashes.length - 10} more` : "";
      throw new ToolValidationError(
        `Nothing was uploaded: ${shown}${more}. ${plan.clashes.some((clash) => clash.endsWith("already exists")) ? "Set overwrite: true to replace existing files (the firmware truncates a file when an upload starts, so a replacement cannot be undone), or choose another path." : "Choose another path."}`,
        { path: "$.path", details: { clashes: plan.clashes } },
      );
    }
    writing = true;
    for (const folder of plan.createFolders) {
      throwIfAborted(signal);
      await session.makeDir(join(folder));
      created.push(join(folder));
    }
    let done = 0;
    for (const target of plan.targets) {
      throwIfAborted(signal);
      const remote = join([...target.dirParts, target.name]);
      options.onProgress?.(done, plan.targets.length, `Uploading ${target.rel}`);
      current = remote;
      await session.upload(join(target.dirParts), target.name, target.local);
      const size = await session.size(join(target.dirParts), target.name);
      if (size !== target.bytes) {
        throw new ToolExecutionError(
          `Upload of ${target.rel} to ${remote} failed verification: the device reports ${size === null ? "no file" : `${size} bytes`}, expected ${target.bytes} bytes.`,
          { code: "upload_size_mismatch", details: { file: remote, expectedBytes: target.bytes, deviceBytes: size } },
        );
      }
      current = undefined;
      uploaded.push({ source: target.rel, path: remote, bytes: target.bytes, replaced: target.replaces });
      done += 1;
      options.onProgress?.(done, plan.targets.length, `Uploaded ${target.rel}`);
    }
    return result(false);
  } catch (error) {
    if (signal?.aborted) return result(true);
    throw writing ? withProgress(error, created, uploaded, current) : error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    session.close();
  }
}
