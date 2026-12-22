/*
 * The host file of a D81 that VICE has attached to drive 8.
 *
 * VICE's 1581 reads and writes the host file one side of a track at a time (20 sectors) and keeps that side in memory
 * (drive/iec/fdd.c). A changed side is written when the head moves to another one or the image is detached. After a save
 * that is the directory: the file shows an unclosed entry until then, and when the host has rebuilt the file in the
 * meantime, the late write puts the old directory into the new image.
 *
 * A snapshot does not make VICE write the side, as it does for a D64, but its FDD module contains it. So the bridge
 * writes the side to the file itself.
 *
 * The drive reads everything else from the host file, so there is no complete old disk to compare the file with. The
 * content of the file at the mount, and the directory in both versions, decide who changed it: see lastWriter.
 */
import { promises as fs } from "node:fs";
import type { DriveImageClient, SettledDriveImage } from "./driveImage.js";
import { savedSnapshot, snapshotModule } from "./snapshotFile.js";

const SECTOR = 512; // physical; two sectors of the DOS
const SECTORS = 10;
export const D81_SIDE_BYTES = SECTOR * SECTORS;
/** Logical track 40, sectors 0 to 19: header, block allocation map and the first 17 directory sectors. */
const DIRECTORY_SIDE = 78;
/** 80 tracks of 40 sectors, also with one error byte per sector. */
const D81_BYTES = new Set([819_200, 822_400]);

/** The side of a track that the drive holds. */
export interface HeldSide {
  /** The drive has written to it, and the host file does not have it yet. */
  readonly pending: boolean;
  /** Position in the image: side 0 is track 1, sectors 0 to 19, side 1 track 1, sectors 20 to 39. */
  readonly side: number;
  /** The physical sectors that decode with a correct checksum, by number from 0. */
  readonly sectors: ReadonlyMap<number, Buffer>;
}

export interface D81Client extends DriveImageClient {
  resourceSet(name: string, value: string | number): Promise<void>;
}

/** What the bridge knows about an attached D81. */
export interface AttachedD81 {
  /** The host file when it last held everything the drive had written. */
  known: Buffer;
  readonly inode: number;
  changedOnHost: boolean;
  /** The drive wrote over other changes of the file, and nothing shows whether the host made them. */
  undecided: boolean;
}

function crc16(bytes: Buffer): number {
  let crc = 0xcdb4; // after the three $A1 of the address mark
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = ((crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}

/** The side of a track in the FDD module of drive 8; null when the snapshot has none or no track is loaded. */
export function heldSide(snapshot: Buffer): HeldSide | null {
  const module = snapshotModule(snapshot, "FDD0");
  if (!module || module.length < 29) return null;
  // Fields before the track: 15 bytes, two 32-bit numbers, the head position (32 bits), track * 2 + head, dirty flag.
  const trackHead = module[27]!;
  const body = module.subarray(29);
  const size = Math.floor(body.length * 8 / 9); // one byte per position and one bit that marks an address mark
  if (trackHead === 0xff || size < D81_SIDE_BYTES) return null;
  const data = body.subarray(0, size);
  const mark = (at: number) => data[at] === 0xa1 && (body[size + (at >> 3)]! & (0x80 >> (at & 7))) !== 0;
  const at = (start: number, count: number) => start + count <= size ? data.subarray(start, start + count) : Buffer.concat([data.subarray(start), data.subarray(0, start + count - size)]);
  const sectors = new Map<number, Buffer>();
  let sector: number | undefined;
  for (let position = 0; position < size; position += 1) {
    if (!mark(position) || mark((position + 1) % size)) continue; // the last $A1 of an address mark
    const kind = data[(position + 1) % size];
    const start = (position + 1) % size;
    if (kind === 0xfe) {
      const id = at(start, 7);
      const valid = crc16(id) === 0 && id[1] === trackHead >> 1 && id[2] === ((trackHead & 1) ^ 1) && id[4] === 2;
      sector = valid ? id[3]! - 1 : undefined;
    } else if (kind === 0xfb && sector !== undefined) {
      const block = at(start, 1 + SECTOR + 2);
      if (sector >= 0 && sector < SECTORS && crc16(block) === 0) sectors.set(sector, Buffer.from(block.subarray(1, 1 + SECTOR)));
      sector = undefined;
    }
  }
  return { pending: module[28] !== 0, side: trackHead ^ 1, sectors };
}

/** The 32-byte directory entries of the directory side. */
function entries(side: Buffer): Buffer[] {
  return Array.from({ length: 17 * 8 }, (_, i) => side.subarray(3 * 256 + i * 32, 3 * 256 + i * 32 + 32));
}
const closed = (entry: Buffer) => (entry[2]! & 0x80) !== 0;
const open = (entry: Buffer) => entry[2] !== 0 && !closed(entry);
const start = (entry: Buffer) => entry[3]! * 256 + entry[4]!;
const isPartition = (entry: Buffer) => (entry[2]! & 7) === 5;
const isReplaced = (entry: Buffer) => (entry[2]! & 0x20) !== 0; // "@:" is in progress
const sameName = (a: Buffer, b: Buffer) => a.subarray(5, 21).equals(b.subarray(5, 21));
const sameSize = (a: Buffer, b: Buffer) => a.subarray(30, 32).equals(b.subarray(30, 32));

/**
 * Who changed the file since `known`, when the drive's side of the directory differs from the one in the file. The DOS
 * writes the data of a new file to other tracks, so the file has the open entry on disk before the drive holds the closed
 * one. A closed entry whose open form is missing in the file therefore shows that the host wrote the file. A changed
 * title, or entries that the drive has never seen, need a format, which leaves the directory empty.
 */
export function lastWriter(known: Buffer, file: Buffer, held: Buffer): "drive" | "host" | "unknown" {
  const inFile = entries(file);
  const inDrive = entries(held);
  const used = (entry: Buffer) => entry[2] !== 0 || start(entry) !== 0;
  if (!inDrive.some(used)) return "unknown";
  if (inDrive.some((entry) => closed(entry) && inFile.some((other) => open(other) && start(other) === start(entry) && sameName(other, entry)))) return "drive";
  const title = (side: Buffer) => side.subarray(4, 0x1b);
  if (title(held).equals(title(known)) && !title(file).equals(title(held))) return "host";
  for (const [i, entry] of inDrive.entries()) {
    const other = inFile[i]!;
    if (closed(entry) && !isPartition(entry) && !isReplaced(other)
      && !inFile.some((candidate) => start(candidate) === start(entry) && (sameName(candidate, entry) || sameSize(candidate, entry)))) return "host";
    if (closed(other) && !used(entry) && !inDrive.some((candidate) => start(candidate) === start(other))) return "host";
  }
  return "unknown";
}

/** Writes a side to the file in place, because VICE keeps the file open. */
async function writeSide(imagePath: string, offset: number, bytes: Buffer): Promise<void> {
  const handle = await fs.open(imagePath, "r+");
  try {
    await handle.write(bytes, 0, bytes.length, offset);
  } finally {
    await handle.close();
  }
}

/** Reads what the bridge has to know about a D81 when it is attached. */
export async function attachedD81(imagePath: string): Promise<AttachedD81> {
  return { known: await fs.readFile(imagePath), inode: (await fs.stat(imagePath)).ino, changedOnHost: false, undecided: false };
}

/**
 * Brings the host file up to date with the side that the drive holds, unless the host has replaced the file: then VICE
 * drops the side, and the file stays as the host wrote it. When nothing shows who changed the file, the write of the
 * drive stays, because it can be a save that exists nowhere else, and `undecided` is set.
 * The CPU must be stopped (any monitor command stops it).
 */
export async function settleD81(client: D81Client, imagePath: string, attached: AttachedD81): Promise<SettledDriveImage> {
  const snapshot = await savedSnapshot(client, { saveDisks: false });
  const before = await fs.readFile(imagePath);
  const held = heldSide(snapshot);
  if (!held) return { state: attached.changedOnHost ? "changed_on_host" : "unknown", discardedWrite: false };
  const result = (discardedWrite: boolean): SettledDriveImage => ({
    state: attached.changedOnHost ? "changed_on_host" : "current", discardedWrite, ...(attached.undecided ? { undecided: true } : {}),
  });
  // VICE writes to the file that it opened. A file that took its place under the same name is not touched.
  if ((await fs.stat(imagePath)).ino !== attached.inode) {
    attached.changedOnHost = true;
    return result(false);
  }
  const offset = held.side * D81_SIDE_BYTES;
  const inFile = before.subarray(offset, offset + D81_SIDE_BYTES);
  if (before.length === attached.known.length && inFile.length < D81_SIDE_BYTES) return result(false); // track 81 and above is not in the image
  const drive = Buffer.from(inFile);
  for (const [sector, bytes] of held.sectors) bytes.copy(drive, sector * SECTOR);
  const resized = before.length !== attached.known.length;
  if (!resized && drive.equals(inFile)) {
    if (!attached.changedOnHost) attached.known = before;
    return result(false);
  }
  if (!held.pending) { // the file had this side when the drive read or wrote it
    attached.changedOnHost = true;
    return result(false);
  }
  const writer = resized ? "host"
    : before.equals(attached.known) ? "drive"
    : held.side === DIRECTORY_SIDE ? lastWriter(attached.known.subarray(offset, offset + D81_SIDE_BYTES), inFile, drive)
    : "unknown";
  if (writer === "host") {
    attached.changedOnHost = true;
    if (!D81_BYTES.has(before.length)) return result(false); // the host is still writing: VICE could not attach it again
    try {
      // Another write protection makes VICE detach the image, which writes the side now, and attach the file again.
      await client.resourceSet("AttachDevice8d0Readonly", 1);
      await client.resourceSet("AttachDevice8d0Readonly", 0);
    } finally {
      await writeSide(imagePath, offset, inFile);
      if (resized) await fs.truncate(imagePath, before.length);
    }
    attached.known = before;
    return result(true);
  }
  await writeSide(imagePath, offset, drive);
  attached.known = await fs.readFile(imagePath);
  attached.undecided ||= writer === "unknown";
  return result(false);
}
