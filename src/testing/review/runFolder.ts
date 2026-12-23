/** Folders for the disks of a run. The name has the process, so that the next one can remove what a killed server left. */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const PREFIX = "c64bridge-run-";
let swept: Promise<void> | undefined;

function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Removes the folders of processes that do not run any more. */
export async function sweepRunFolders(root = tmpdir()): Promise<void> {
  for (const name of await readdir(root).catch(() => [])) {
    const pid = name.startsWith(PREFIX) ? /^(\d+)-/.exec(name.slice(PREFIX.length))?.[1] : undefined;
    if (pid !== undefined && !isRunning(Number(pid))) await rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
  }
}

/** Runs `fn` with a folder of its own and removes it. */
export async function withRunFolder<T>(fn: (directory: string) => Promise<T>): Promise<T> {
  await (swept ??= sweepRunFolders());
  const directory = await mkdtemp(path.join(tmpdir(), `${PREFIX}${process.pid}-`));
  try { return await fn(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
