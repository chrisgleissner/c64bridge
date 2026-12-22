/* VICE snapshot files: a header, then modules that each start with their name and size. */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/** The part of the monitor client that saves a snapshot. */
export interface SnapshotClient {
  dumpSnapshot(filename: string, options?: { readonly saveRoms?: boolean; readonly saveDisks?: boolean }): Promise<void>;
}

const HEADER_BYTES = 58; // magic, version, machine name, VICE version
const MODULE_HEADER_BYTES = 22; // name (16), version (2), size including this header (4)

/** The content of the first module with this name; null without one. */
export function snapshotModule(snapshot: Buffer, wanted: string): Buffer | null {
  let offset = HEADER_BYTES;
  while (offset + MODULE_HEADER_BYTES <= snapshot.length) {
    const name = snapshot.toString("latin1", offset, offset + 16).replace(/\0.*$/s, "");
    const size = snapshot.readUInt32LE(offset + 18);
    if (size < MODULE_HEADER_BYTES || offset + size > snapshot.length) return null;
    if (name === wanted) return snapshot.subarray(offset + MODULE_HEADER_BYTES, offset + size);
    offset += size;
  }
  return null;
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
