import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../tools/errors.js";
import { isWithin } from "../hostPaths.js";

/** True when the path exists and is a symbolic link. */
export function isSymlink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Creates `dir` when needed; it must be a real directory (not a link) whose real path lies inside `root`. */
export function ensureOutputDir(root: string, dir: string): string {
  if (isSymlink(dir)) throw new ToolValidationError(`${dir} is a symbolic link; the output directory must be a real directory inside the project.`, { path: "$.dir" });
  fs.mkdirSync(dir, { recursive: true });
  const real = fs.realpathSync(dir);
  if (!isWithin(root, real) || real === root) throw new ToolValidationError(`${dir} resolves outside the project directory.`, { path: "$.dir" });
  return real;
}

/**
 * Writes through a uniquely named temporary file in the same directory, flushes it and renames it over the target.
 * A symbolic link at the target is refused; the temporary file is created exclusively.
 */
export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  if (isSymlink(file)) throw new ToolValidationError(`${file} is a symbolic link; refusing to write through it.`, { path: file });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  const fd = fs.openSync(temp, "wx", 0o644);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}
