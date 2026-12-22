/** The one rule for the files that a tool writes on the host: an existing file is replaced only with `overwrite: true`. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveHostPath } from "../hostPaths.js";
import { ToolValidationError } from "./errors.js";

export interface Artifact { outputPath: string; bytes: number; sha256: string }

export const existsError = (path: string, argument: string) =>
  new ToolValidationError(`${path} exists; pass overwrite: true to replace it`, { path: argument });

/** Checks the output files before the work starts; `storeArtifact` checks each one again when it writes. */
export function refuseExistingFiles(paths: readonly string[], overwrite: boolean, argument: string): void {
  const existing = overwrite ? undefined : paths.find((path) => existsSync(path));
  if (existing !== undefined) throw existsError(existing, argument);
}

/** A replaced file is written next to the target and renamed over it, so it never holds a part of the new content. */
async function replaceFile(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = join(dirname(path), `.c64bridge-${randomUUID()}.tmp`);
  const previous = await stat(path).catch(() => undefined);
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    if (previous) await chmod(temporary, previous.mode & 0o777);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function storeArtifact(path: string, content: Uint8Array | string, overwrite: boolean, argument = "$.outputPath"): Promise<Artifact> {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  await mkdir(dirname(path), { recursive: true });
  // The path was checked before the work started, which can take minutes. A directory or symbolic link replaced since
  // then would redirect the write, so the path is checked again and must still resolve to itself.
  if (resolveHostPath(path, { purpose: "write" }) !== path) {
    throw new ToolValidationError(`The output path changed while the operation ran: ${path}`, { path: argument });
  }
  if (overwrite) {
    await replaceFile(path, bytes);
  } else {
    try {
      await writeFile(path, bytes, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw existsError(path, argument);
      throw error;
    }
  }
  return { outputPath: path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
