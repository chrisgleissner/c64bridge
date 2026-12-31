/** The module list of a VICE snapshot file, and the repair of what VICE 3.10 saves but does not read back. */
import { promises as fs } from "node:fs";
import path from "node:path";
import { repairHeadPosition } from "./drive1581.js";

const FILE_HEADER = 58; // magic, version, machine name, VICE version
const MODULE_HEADER = 22; // name (16), version (2), size including this header (4)

const MAGIC = "VICE Snapshot File\x1a";

/** Why VICE cannot read `file` as a snapshot; it only answers with a general error. */
export async function snapshotReadProblem(file: string): Promise<string | undefined> {
  let start: string;
  try {
    const handle = await fs.open(file, "r");
    try {
      const head = Buffer.alloc(MAGIC.length);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      start = head.toString("latin1", 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return `No snapshot file at ${file}.`;
    return `The snapshot file ${file} cannot be read (${code}).`;
  }
  return start === MAGIC ? undefined : `${file} is not a VICE snapshot.`;
}

/** Why VICE cannot write a snapshot to `file`. */
export async function snapshotWriteProblem(file: string): Promise<string | undefined> {
  const folder = path.dirname(file);
  try {
    if ((await fs.stat(folder)).isDirectory()) {
      await fs.access(folder, fs.constants.W_OK);
      return undefined;
    }
  } catch { /* reported below */ }
  return `The snapshot cannot be saved: the folder ${folder} is missing or not writable.`;
}

export interface SnapshotModule {
  readonly name: string;
  readonly major: number;
  /** Offset of the module header in the file. */
  readonly offset: number;
  readonly data: Buffer;
}

/** The complete modules of the file, in order. */
export function snapshotModules(file: Uint8Array): SnapshotModule[] {
  const buffer = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const found: SnapshotModule[] = [];
  for (let offset = FILE_HEADER; offset + MODULE_HEADER <= buffer.length;) {
    const size = buffer.readUInt32LE(offset + 18);
    if (size < MODULE_HEADER || offset + size > buffer.length) break;
    found.push({
      name: buffer.toString("latin1", offset, offset + 16).replace(/\0.*$/s, ""), major: buffer[offset + 16]!, offset,
      data: buffer.subarray(offset + MODULE_HEADER, offset + size),
    });
    offset += size;
  }
  return found;
}

/** Track buffer (25 bytes per kbit/s at 500 kbit/s) and its sync bits, which fdd_snapshot_read_module expects. */
const FDD_TRACK_BYTES = 12_500 + 1_563;
/** Fields of the FDD module before the track buffer. */
const FDD_FIELDS = 29;

/**
 * VICE saves a 1581 that never had a disk without a track buffer but refuses to load that (drive/iec/fdd.c), and it
 * resets the machine after a refused load. An empty track buffer makes the snapshot loadable.
 */
export function repairSnapshot(file: Buffer): Buffer {
  let repaired = file;
  for (const { name, offset, data } of snapshotModules(file).reverse()) {
    if (!/^FDD\d$/.test(name) || data.length !== FDD_FIELDS) continue;
    const end = offset + MODULE_HEADER + FDD_FIELDS;
    repaired = Buffer.concat([repaired.subarray(0, end), Buffer.alloc(FDD_TRACK_BYTES), repaired.subarray(end)]);
    repaired.writeUInt32LE(MODULE_HEADER + FDD_FIELDS + FDD_TRACK_BYTES, offset + 18);
  }
  return repaired;
}

/** CPU module of x64sc (mainc64cpu.c; MAINC64CPU, before VICE 3.11 MAINCPU): clock (8), A, X, Y, SP, PC (2), P and three words of 4 come before the JAM flag. */
const JAM_FLAG = 27;

/**
 * Clears the flag of a CPU that executed a JAM. After it has loaded a set flag, VICE does not stay at the JAM but
 * repeats the last opcode it had executed before (the variable `lastop` in 6510dtvcore.c is not part of a snapshot).
 * Without the flag the CPU executes the JAM again and halts there.
 */
export function clearJam(file: Buffer): boolean {
  const cpu = snapshotModules(file).find(({ name, major }) => (name === "MAINC64CPU" || name === "MAINCPU") && major === 1);
  if (!cpu || cpu.data.length < JAM_FLAG + 4 || cpu.data.readUInt32LE(JAM_FLAG) === 0) return false;
  cpu.data.writeUInt32LE(0, JAM_FLAG);
  return true;
}

/** Repairs a saved file. A file that cannot be read here (VICE runs elsewhere) stays as it is. */
export async function repairSnapshotFile(file: string): Promise<void> {
  const saved = await fs.readFile(file).catch(() => undefined);
  if (!saved) return;
  const repaired = repairSnapshot(saved);
  const changed = [clearJam(repaired), repairHeadPosition(repaired), repaired !== saved];
  if (changed.includes(true)) await fs.writeFile(file, repaired);
}
