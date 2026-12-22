/*
 * The host file of a disk image that VICE has attached to drive 8.
 *
 * VICE's 1541 keeps the track under the head in memory and writes it to the host file only when the head moves, the
 * image is detached, or a snapshot is saved. Two faults follow from that:
 * - after a SAVE the directory track is still in memory, so the file shows an unclosed ("splat") entry;
 * - when the host replaced the content of the file in the meantime, that late write destroys the new image.
 *
 * settleDriveImage makes VICE write the track now, by saving a snapshot, which does not disturb the running program,
 * and puts the host's bytes back in that track when the image was replaced. A D81 needs another way: see d81Image.ts.
 */
import { promises as fs } from "node:fs";
import { savedSnapshot, type SnapshotClient, snapshotModule } from "./driveSnapshot.js";

/** The part of the monitor client this module needs. */
export type DriveImageClient = SnapshotClient;

export interface SettledDriveImage {
  /**
   * "current": the host file holds everything the drive wrote. "changed_on_host": the file was changed or replaced
   * while it was attached, so the drive works on an older disk. "unknown": VICE did not show the disk (drive off, an
   * image type without GCR tracks, or no snapshot).
   */
  readonly state: "current" | "changed_on_host" | "unknown";
  /** The late write hit a file that the host had changed; the host's bytes were put back. */
  readonly discardedWrite: boolean;
  /** D81: the drive's write stayed, although the host may have changed the file since the mount. */
  readonly undecided?: boolean;
}

/** Image types of which VICE keeps one or more tracks in memory. */
const BUFFERED_IMAGE = /\.(d64|d71|d81|g64|g71)$/i;

const isG64 = (imagePath: string) => /\.g(64|71)$/i.test(imagePath);

export const isD81 = (imagePath: string) => /\.d81$/i.test(imagePath);

export function hasTrackBuffer(imagePath: string): boolean {
  return BUFFERED_IMAGE.test(imagePath);
}

/** The raw tracks of drive 8 from a VICE snapshot (module GCRIMAGE0), by track number; null without such a module. */
export function snapshotDiskTracks(snapshot: Buffer): Map<number, Buffer> | null {
  const module = snapshotModule(snapshot, "GCRIMAGE0");
  if (!module) return null;
  const halfTracks = module.readUInt32LE(0);
  const tracks = new Map<number, Buffer>();
  for (let i = 0, at = 4; i < halfTracks && at + 4 <= module.length; i += 1) {
    const length = module.readUInt32LE(at);
    at += 4;
    if (at + length > module.length) return null;
    if (i % 2 === 0 && length > 0) tracks.set(i / 2 + 1, module.subarray(at, at + length));
    at += length;
  }
  return tracks;
}

const GCR_NIBBLE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 1, 0, 12, 4, 5, 0, 0, 2, 3, 0, 15, 6, 7, 0, 9, 10, 11, 0, 13, 14, 0];

/** The sectors of a raw track whose header and data block decode with the right checksum. */
export function decodeTrack(raw: Buffer): Map<number, Buffer> {
  const bits = raw.length * 8;
  const bit = (at: number) => (raw[(at % bits) >> 3]! >> (7 - (at & 7))) & 1;
  const bytes = (start: number, count: number): Buffer => {
    const out = Buffer.alloc(count);
    for (let i = 0; i < count * 2; i += 1) {
      let code = 0;
      for (let b = 0; b < 5; b += 1) code = (code << 1) | bit(start + i * 5 + b);
      out[i >> 1] = (out[i >> 1]! << 4) | GCR_NIBBLE[code]!;
    }
    return out;
  };
  // A sync is at least 10 one bits; the block starts at the first zero bit after it. The scan passes the end of the
  // track once, so that a block whose sync lies across the end is found too.
  const starts: number[] = [];
  let ones = 0;
  for (let at = 0; at < bits + 400; at += 1) {
    if (bit(at) === 1) { ones += 1; continue; }
    if (ones >= 10) starts.push(at);
    ones = 0;
  }
  const sectors = new Map<number, Buffer>();
  let sector: number | undefined;
  for (const start of starts) {
    const kind = bytes(start, 1)[0];
    if (kind === 0x08) {
      sector = bytes(start, 4)[2];
    } else if (kind === 0x07 && sector !== undefined) {
      const block = bytes(start, 258);
      const data = block.subarray(1, 257);
      if (data.reduce((sum, value) => sum ^ value, 0) === block[257]) sectors.set(sector, data);
      sector = undefined;
    }
  }
  return sectors;
}

const sectorsPerTrack = (track: number) => { const t = (track - 1) % 35 + 1; return t < 18 ? 21 : t < 25 ? 19 : t < 31 ? 18 : 17; };

/** Byte range of a track in the host file, by track number; of a G64 or G71 by its position among the whole tracks. */
type TrackLayout = ReadonlyArray<{ readonly track: number; readonly start: number; readonly length: number }>;

export function imageTracks(imagePath: string, file: Buffer): TrackLayout {
  const layout: Array<{ track: number; start: number; length: number }> = [];
  if (isG64(imagePath)) {
    // G64: signature (8), version, number of half tracks, maximum track size, then one offset per half track.
    for (let half = 0; file.length >= 12 && half < file[9]! && 16 + half * 4 <= file.length; half += 2) {
      const offset = file.readUInt32LE(12 + half * 4);
      if (offset > 0 && offset + 2 <= file.length) layout.push({ track: half / 2 + 1, start: offset + 2, length: file.readUInt16LE(offset) });
    }
    return layout;
  }
  // D64 with 35 to 42 tracks (17 sectors from track 31), D71 with the same zones on both sides.
  const twoSided = /\.d71$/i.test(imagePath);
  for (let track = 1, start = 0; start < file.length; track += 1) {
    const length = (twoSided ? sectorsPerTrack(track) : track > 35 ? 17 : sectorsPerTrack(track)) * 256;
    if (start + length > file.length) break; // the rest is the error map
    layout.push({ track, start, length });
    start += length;
  }
  return layout;
}

/** Whether the file holds the disk's track. Sectors that do not decode are not compared. */
function trackMatches(imagePath: string, file: Buffer, entry: TrackLayout[number], disk: ReadonlyMap<number, Buffer>): boolean {
  const raw = disk.get(entry.track);
  if (!raw) return true;
  const stored = file.subarray(entry.start, entry.start + entry.length);
  if (isG64(imagePath)) return stored.equals(raw.subarray(0, stored.length));
  for (const [sector, data] of decodeTrack(raw)) {
    if (sector * 256 < entry.length && !stored.subarray(sector * 256, sector * 256 + 256).equals(data)) return false;
  }
  return true;
}

/**
 * Makes VICE write a pending track of the attached image and tells whether the host file is the drive's disk.
 * The CPU must be stopped (any monitor command stops it), so the program cannot write in between.
 *
 * A host image that differs from the drive's disk only in the pending track cannot be told apart from the drive's own
 * earlier write of that track: the drive writes the directory track twice for a save, and a save with unchanged data
 * leaves every other track as it was. The write of the drive then stays, because undoing it would destroy a save.
 */
export async function settleDriveImage(client: DriveImageClient, imagePath: string): Promise<SettledDriveImage> {
  const before = await fs.readFile(imagePath);
  const disk = snapshotDiskTracks(await savedSnapshot(client, { saveDisks: true })); // this writes a pending track to the host file
  const after = await fs.readFile(imagePath);
  if (!disk) return { state: "unknown", discardedWrite: false };

  const layout = imageTracks(imagePath, before);
  const same = (a: Buffer, b: Buffer, entry: TrackLayout[number]) =>
    a.subarray(entry.start, entry.start + entry.length).equals(b.subarray(entry.start, entry.start + entry.length));
  const written = layout.filter((entry) => !same(before, after, entry));
  const others = layout.filter((entry) => !written.includes(entry));
  const isDisk = (file: Buffer) => others.every((entry) => trackMatches(imagePath, file, entry, disk));
  // The drive changes tracks inside a D64 or D71, never its size.
  const resized = before.length !== after.length && !isG64(imagePath);

  if (written.length === 0 && !resized) {
    return { state: isDisk(before) ? "current" : "changed_on_host", discardedWrite: false };
  }
  // The drive wrote every other track earlier, so in its own file they all match.
  if (!resized && isDisk(before)) return { state: "current", discardedWrite: false };
  // Put back only the tracks that now hold the drive's disk. Another change came from a program on the host that is still
  // writing the image, and its bytes are newer than `before`.
  const late = resized ? [] : written.filter((entry) => trackMatches(imagePath, after, entry, disk));
  if (late.length === 0) return { state: "changed_on_host", discardedWrite: false };
  const handle = await fs.open(imagePath, "r+"); // in place: VICE keeps the file open
  try {
    for (const { start, length } of late) {
      const from = isG64(imagePath) ? start - 2 : start; // a G64 track begins with its length
      await handle.write(before, from, start + length - from, from);
    }
  } finally {
    await handle.close();
  }
  return { state: "changed_on_host", discardedWrite: true };
}
