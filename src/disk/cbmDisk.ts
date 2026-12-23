/*
 * Commodore disk images on the host: the directory and the files of a D64, D71, D81, G64 or G71, and a new D64 from files.
 *
 * Layouts: 1541 and 1571 with the block allocation map (BAM) on track 18, sector 0 and the directory from sector 1; 1581
 * with the header on track 40, sector 0, the BAM in sectors 1 and 2 and the directory from sector 3. A file is a chain of
 * sectors: bytes 0 and 1 name the next one, or 0 and the position of the last byte in the last sector.
 */
import { decodeTrack, imageTracks } from "../vice/driveImage.js";

export type CbmFileType = "DEL" | "SEQ" | "PRG" | "USR" | "REL" | "CBM";
const TYPES: readonly CbmFileType[] = ["DEL", "SEQ", "PRG", "USR", "REL", "CBM"];

export interface DiskFileEntry {
  readonly name: string;
  readonly type: CbmFileType;
  readonly blocks: number;
  /** False for a file that was never closed; the directory of the C64 shows it with a "*". */
  readonly closed: boolean;
  /** The DOS does not scratch this file; the directory of the C64 shows it with a "<". */
  readonly locked: boolean;
  readonly start: readonly [track: number, sector: number];
}

export interface DiskDirectory {
  readonly title: string;
  readonly id: string;
  readonly files: readonly DiskFileEntry[];
  readonly blocksFree: number;
}

const SECTOR = 256;
const DIRECTORY_TRACK = 18;
const D64_TRACKS = 35;
const DIRECTORY_ENTRIES = 18 * 8;
const DATA_BYTES = SECTOR - 2;

const sectorsOf = (track: number): number => (track < 18 ? 21 : track < 25 ? 19 : track < 31 ? 18 : 17);

/** PETSCII as the C64 shows it after a reset, in upper case. A shifted letter becomes a lower-case one, any other byte {$xx}. */
export function nameToText(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    if (byte === 0xa0) break; // the padding
    if (byte >= 0x20 && byte <= 0x5b || byte === 0x5d) text += String.fromCharCode(byte);
    else if (byte >= 0xc1 && byte <= 0xda) text += String.fromCharCode(byte - 0x60);
    else text += `{$${byte.toString(16).toUpperCase().padStart(2, "0")}}`;
  }
  return text;
}

/** A file name or disk title as PETSCII; letters of both cases become the unshifted ones, which the C64 shows in upper case. */
function textToName(text: string, what: string, refused: RegExp): Buffer {
  const upper = text.toUpperCase();
  if (upper.length === 0 || upper.length > 16) throw new Error(`${what} "${text}" must have 1 to 16 characters`);
  if (!/^[\x20-\x5b\x5d]*$/.test(upper) || refused.test(upper)) throw new Error(`${what} "${text}" has a character that a C64 disk command cannot use; take letters, digits, spaces and . - + /`);
  return Buffer.from(upper.padEnd(16, "\xa0"), "latin1");
}

type SectorReader = (track: number, sector: number) => Buffer | undefined;

/** The sectors of an image by track and sector; undefined where the image has none. */
function sectorReader(image: Buffer, imagePath: string): { read: SectorReader; kind: "d64" | "d71" | "d81" } {
  if (/\.g(64|71)$/i.test(imagePath) || image.toString("latin1", 0, 4) === "GCR-") {
    const decoded = new Map<number, Map<number, Buffer>>();
    const layout = imageTracks("image.g64", image);
    const sided = image.toString("latin1", 0, 8) === "GCR-1571";
    return {
      kind: sided ? "d71" : "d64",
      read: (track, sector) => {
        // Side 2 of a G71 begins at half track 84, that is the 43rd whole track.
        const entry = layout.find((candidate) => candidate.track === (sided && track > D64_TRACKS ? track - D64_TRACKS + 42 : track));
        if (!entry) return undefined;
        const sectors = decoded.get(track) ?? decodeTrack(image.subarray(entry.start, entry.start + entry.length));
        decoded.set(track, sectors);
        return sectors.get(sector);
      },
    };
  }
  const at = (offset: number) => (offset + SECTOR <= image.length ? image.subarray(offset, offset + SECTOR) : undefined);
  if (image.length >= 819_200) return { kind: "d81", read: (track, sector) => (track >= 1 && sector < 40 ? at(((track - 1) * 40 + sector) * SECTOR) : undefined) };
  const sided = image.length >= 349_696;
  return {
    kind: sided ? "d71" : "d64",
    read: (track, sector) => {
      const layout = imageTracks(sided ? "image.d71" : "image.d64", image).find((candidate) => candidate.track === track);
      return layout && sector * SECTOR < layout.length ? at(layout.start + sector * SECTOR) : undefined;
    },
  };
}

/** Sizes of the images with sectors, without and with one byte for each sector that names its error. */
const SIZES: Readonly<Record<string, readonly number[]>> = {
  d64: [683, 768, 802].flatMap((sectors) => [sectors * SECTOR, sectors * (SECTOR + 1)]), d71: [1366 * SECTOR, 1366 * (SECTOR + 1)], d81: [3200 * SECTOR, 3200 * (SECTOR + 1)],
};
const SIGNATURES: Readonly<Record<string, string>> = { g64: "GCR-1541", g71: "GCR-1571" };

/** Why a file cannot be an image of the kind that its name says, or undefined. */
export function imageProblem(image: Buffer, imagePath: string): string | undefined {
  const kind = /\.(\w+)$/.exec(imagePath)?.[1]?.toLowerCase() ?? "";
  const signature = SIGNATURES[kind];
  if (signature !== undefined) return image.toString("latin1", 0, 8) === signature ? undefined : `it does not begin with ${signature}`;
  const sizes = SIZES[kind];
  return !sizes || sizes.includes(image.length) ? undefined : `it has ${image.length} bytes, but a ${kind.toUpperCase()} has ${sizes.filter((_, index) => index % 2 === 0).join(", ").replace(/, (\d+)$/, " or $1")}`;
}

/** Track and sector of each sector whose content differs; a sector that one of the images lacks is left out. */
export function changedSectors(before: Buffer, after: Buffer, imagePath: string): Array<readonly [track: number, sector: number]> {
  const [old, now] = [sectorReader(before, imagePath), sectorReader(after, imagePath)];
  const changed: Array<readonly [number, number]> = [];
  for (let track = 1; track <= 80; track += 1) {
    for (let sector = 0; sector < 40; sector += 1) {
      const [left, right] = [old.read(track, sector), now.read(track, sector)];
      if (left && right && !left.equals(right)) changed.push([track, sector]);
    }
  }
  return changed;
}

/** The sectors of a chain; `complete` is false when a link leaves the disk or returns to a sector of the chain. */
function chain(read: SectorReader, track: number, sector: number): { sectors: Buffer[]; complete: boolean } {
  const sectors: Buffer[] = [];
  const seen = new Set<number>();
  while (track !== 0) {
    const data = read(track, sector);
    if (!data || seen.has(track * SECTOR + sector)) return { sectors, complete: false };
    seen.add(track * SECTOR + sector);
    sectors.push(data);
    [track, sector] = [data[0]!, data[1]!];
  }
  return { sectors, complete: true };
}

export function readDirectory(image: Buffer, imagePath: string): DiskDirectory {
  const { read, kind } = sectorReader(image, imagePath);
  const track = kind === "d81" ? 40 : DIRECTORY_TRACK;
  const header = read(track, 0);
  if (!header) throw new Error(`The image has no readable directory track (${track})`);
  let blocksFree = 0;
  if (kind === "d81") {
    for (let t = 1; t <= 80; t += 1) if (t !== track) blocksFree += read(track, t <= 40 ? 1 : 2)?.[0x10 + ((t - 1) % 40) * 6] ?? 0;
  } else {
    for (let t = 1; t <= D64_TRACKS; t += 1) if (t !== DIRECTORY_TRACK) blocksFree += header[t * 4]!;
    // The 1571 keeps the counts of tracks 36 to 70 behind the title; track 53 holds the map of side 2.
    if (kind === "d71" && (header[3]! & 0x80) !== 0) for (let t = 36; t <= 70; t += 1) if (t !== 53) blocksFree += header[0xdd + t - 36]!;
  }
  const files: DiskFileEntry[] = [];
  for (const sector of chain(read, track, kind === "d81" ? 3 : 1).sectors) {
    for (let at = 0; at < SECTOR; at += 32) {
      const type = sector[at + 2]!;
      if (type === 0) continue; // unused or scratched
      files.push({
        name: nameToText(sector.subarray(at + 5, at + 21)),
        type: TYPES[type & 7] ?? "DEL",
        blocks: sector.readUInt16LE(at + 30),
        closed: (type & 0x80) !== 0,
        locked: (type & 0x40) !== 0,
        start: [sector[at + 3]!, sector[at + 4]!],
      });
    }
  }
  const title = kind === "d81" ? 4 : 0x90;
  return { title: nameToText(header.subarray(title, title + 16)), id: nameToText(header.subarray(title + 18, title + 20)), files, blocksFree };
}

/** The directory as the C64 lists it: blocks, name, type, "*" for a file that was not closed, "<" for one that is locked against scratching. */
export function directoryLines(directory: DiskDirectory): string[] {
  return directory.files.map(({ blocks, name, type, closed, locked }) => `${blocks} "${name}" ${closed ? "" : "*"}${type}${locked ? "<" : ""}`);
}

/** The bytes of a file; those of a PRG begin with its load address. An exact name wins over one in another letter case. */
export function readDiskFile(image: Buffer, imagePath: string, name: string): { entry: DiskFileEntry; bytes: Buffer; complete: boolean } {
  const { files } = readDirectory(image, imagePath);
  const entry = files.find((file) => file.name === name) ?? files.find((file) => file.name.toUpperCase() === name.toUpperCase());
  if (!entry) throw new Error(`The disk has no file "${name}". It has: ${files.map((file) => `"${file.name}"`).join(", ") || "no files"}`);
  if (entry.type === "CBM") throw new Error(`"${entry.name}" is a partition, not a file`);
  const { sectors, complete } = chain(sectorReader(image, imagePath).read, ...entry.start);
  const bytes = Buffer.concat(sectors.map((sector) => sector.subarray(2, sector[0] === 0 ? Math.max(2, sector[1]! + 1) : SECTOR)));
  return { entry, bytes, complete };
}

export interface NewDiskFile {
  readonly name: string;
  readonly type: "PRG" | "SEQ" | "USR";
  readonly bytes: Uint8Array;
}

/**
 * A 35-track D64 with these files in this order. As the DOS does, a file starts on the tracks below the directory (17 down
 * to 1, then 19 to 35) and its sectors are 10 apart.
 */
export function buildD64(options: { readonly title: string; readonly id?: string; readonly files: readonly NewDiskFile[] }): Buffer {
  const { files } = options;
  const needed = files.reduce((sum, { bytes }) => sum + Math.ceil(bytes.length / DATA_BYTES), 0);
  if (files.length > DIRECTORY_ENTRIES) throw new Error(`A D64 holds at most ${DIRECTORY_ENTRIES} files, not ${files.length}`);
  if (needed > 664) throw new Error(`The files need ${needed} blocks, and a D64 has 664`);

  const starts: number[] = [];
  let size = 0;
  for (let track = 1; track <= D64_TRACKS; track += 1) { starts[track] = size; size += sectorsOf(track) * SECTOR; }
  const image = Buffer.alloc(size);
  const sector = (track: number, number: number) => image.subarray(starts[track]! + number * SECTOR, starts[track]! + (number + 1) * SECTOR);
  const free = new Map(Array.from({ length: D64_TRACKS }, (_, i) => [i + 1, new Set(Array.from({ length: sectorsOf(i + 1) }, (_unused, s) => s))]));
  const take = (track: number, first: number): number => {
    const count = sectorsOf(track);
    let number = first % count;
    while (!free.get(track)!.has(number)) number = (number + 1) % count;
    free.get(track)!.delete(number);
    return number;
  };

  const order = [...Array.from({ length: 17 }, (_, i) => 17 - i), ...Array.from({ length: 17 }, (_, i) => 19 + i)];
  const entries: Buffer[] = [];
  const names = new Set<string>();
  let next = 0;
  for (const { name, type, bytes } of files) {
    if (bytes.length === 0) throw new Error(`File "${name}" is empty; a C64 file has at least one byte`);
    const petscii = textToName(name, "File name", /["*?:,=]|^[$@#]/);
    const key = petscii.toString("latin1");
    if (names.has(key)) throw new Error(`Two files have the name "${name.toUpperCase()}"`);
    names.add(key);
    let previous: Buffer | undefined;
    let start: [number, number] | undefined;
    let last = -10;
    for (let at = 0; at < bytes.length; at += DATA_BYTES) {
      while (free.get(order[next]!)!.size === 0) next += 1;
      const track = order[next]!;
      const number = take(track, last + 10);
      last = number;
      const part = bytes.subarray(at, at + DATA_BYTES);
      const data = sector(track, number);
      data[1] = part.length + 1; // the last sector: track 0 and the position of the last byte
      data.set(part, 2);
      if (previous) previous.set([track, number]);
      else start = [track, number];
      previous = data;
    }
    const entry = Buffer.alloc(32);
    entry[2] = 0x80 | TYPES.indexOf(type);
    entry.set(start!, 3);
    petscii.copy(entry, 5);
    entry.writeUInt16LE(Math.ceil(bytes.length / DATA_BYTES), 30);
    entries.push(entry);
  }

  take(DIRECTORY_TRACK, 0);
  let number = take(DIRECTORY_TRACK, 1);
  for (let i = 0; i === 0 || i < entries.length; i += 8) {
    const data = sector(DIRECTORY_TRACK, number);
    entries.slice(i, i + 8).forEach((entry, slot) => entry.copy(data, slot * 32));
    if (i + 8 < entries.length) data.set([DIRECTORY_TRACK, number = take(DIRECTORY_TRACK, number + 3)]);
    else data.set([0, 0xff]);
  }

  const bam = sector(DIRECTORY_TRACK, 0);
  bam.set([DIRECTORY_TRACK, 1, 0x41]);
  for (const [track, sectors] of free) {
    bam[track * 4] = sectors.size;
    for (const value of sectors) bam[track * 4 + 1 + (value >> 3)]! |= 1 << (value & 7);
  }
  bam.fill(0xa0, 0x90, 0xab);
  textToName(options.title, "Disk title", /"/).copy(bam, 0x90);
  bam.write((options.id ?? "01").toUpperCase(), 0xa2, 2, "latin1");
  bam.write("2A", 0xa5, "latin1");
  return image;
}

const isD64 = (image: Uint8Array) => image.length === 174848 || image.length === 175531;
const sectorAt = (image: Buffer, track: number, number: number): Buffer => {
  let start = number * SECTOR;
  for (let before = 1; before < track; before += 1) start += sectorsOf(before) * SECTOR;
  return image.subarray(start, start + SECTOR);
};

/** Takes sectors of a D64 until `left` blocks are free, without a file for them: what a program meets on a full disk. */
export function leaveBlocks(image: Buffer, left: number): void {
  if (!isD64(image)) throw new Error("Only a D64 of 35 tracks can be filled.");
  const bam = sectorAt(image, DIRECTORY_TRACK, 0);
  for (let track = 1; track <= D64_TRACKS; track += 1) {
    if (track === DIRECTORY_TRACK) continue;
    for (let number = 0; number < sectorsOf(track); number += 1) {
      const place = track * 4 + 1 + (number >> 3);
      if ((bam[place]! & (1 << (number & 7))) === 0) continue;
      if (left > 0) { left -= 1; continue; }
      bam[place]! &= ~(1 << (number & 7));
      bam[track * 4]! -= 1;
    }
  }
}

/** Fills the directory of a D64 with small files, so that no other one gets a place in it. */
export function fillDirectory(image: Buffer): void {
  if (!isD64(image)) throw new Error("Only a D64 of 35 tracks can be filled.");
  const bam = sectorAt(image, DIRECTORY_TRACK, 0);
  const take = (track: number): number | undefined => {
    for (let number = 0; number < sectorsOf(track); number += 1) {
      const place = track * 4 + 1 + (number >> 3);
      if ((bam[place]! & (1 << (number & 7))) === 0) continue;
      bam[place]! &= ~(1 << (number & 7));
      bam[track * 4]! -= 1;
      return number;
    }
    return undefined;
  };
  let block: [number, number] = [1, 0];
  let count = 0;
  const seen = new Set<number>();
  for (let number = 1; !seen.has(number);) {
    seen.add(number);
    const data = sectorAt(image, DIRECTORY_TRACK, number);
    for (let slot = 0; slot < 8; slot += 1) {
      if (data[slot * 32 + 2] !== 0) continue;
      for (let track = 1; track <= D64_TRACKS; track += 1) {
        const free = track === DIRECTORY_TRACK ? undefined : take(track);
        if (free === undefined) continue;
        block = [track, free];
        break;
      }
      const content = sectorAt(image, ...block);
      content.fill(0);
      content.set([0, 2, 0x2a]);
      const entry = Buffer.alloc(30);
      entry[0] = 0x80 | TYPES.indexOf("SEQ");
      entry.set(block, 1);
      entry.fill(0xa0, 3, 19);
      entry.write(`FILE ${String(count += 1).padStart(3, "0")}`, 3, "latin1");
      entry[28] = 1;
      data.set(entry, slot * 32 + 2);
    }
    const next = data[0] === 0 ? take(DIRECTORY_TRACK) : data[1]!;
    if (next === undefined) return;
    if (data[0] === 0) sectorAt(image, DIRECTORY_TRACK, next).fill(0).set([0, 0xff]);
    data.set([DIRECTORY_TRACK, next]);
    number = next;
  }
}
