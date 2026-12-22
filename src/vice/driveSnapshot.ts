/* The drive in a VICE snapshot, for settling the attached disk image. These saves are the settling itself, so they do not go through ViceBackend.saveSnapshot. */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { snapshotModules } from "./snapshotFile.js";

/** The part of the monitor client that saves a snapshot. */
export interface SnapshotClient {
  dumpSnapshot(filename: string, options?: { readonly saveRoms?: boolean; readonly saveDisks?: boolean }): Promise<void>;
}

/** The content of the first module with this name; null without one. */
export function snapshotModule(snapshot: Buffer, wanted: string): Buffer | null {
  return snapshotModules(snapshot).find(({ name }) => name === wanted)?.data ?? null;
}

/** Saves a snapshot to a private directory and returns its bytes. */
export async function savedSnapshot(client: SnapshotClient, options: { readonly saveDisks: boolean }): Promise<Buffer> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-drive-"));
  try {
    const file = path.join(directory, "drive.vsf");
    await client.dumpSnapshot(file, options);
    return await fs.readFile(file);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
