/**
 * The disk of a checked run: a copy of its own in drive 8, the states that a program must survive, and what the program
 * has changed on it.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { changedSectors, readDirectory, readDiskFile, type DiskFileEntry } from "../../disk/cbmDisk.js";
import { BATCH_TIMEOUT_MS, type RunAheadMonitor } from "../viceRunAhead.js";
import { DISK_SETTLE, type DiskAction, type DiskImage } from "./script.js";

/** The drive before the program starts. */
export interface DiskState { readonly protected?: boolean; readonly removed?: boolean; readonly off?: boolean }

export interface DriveControl {
  resourceGet(name: string): Promise<{ readonly value: unknown }>;
  resourceSet(name: string, value: number): Promise<unknown>;
  /** Puts an image into the drive; "" takes the disk out, and VICE writes to the file what the drive has changed. */
  attachDisk(file: string): Promise<void>;
}

const DRIVE = "Drive8Type";
const PROTECTED = "AttachDevice8d0Readonly";
/** Drives by the kind of image; a D64 and a G64 need a 1541 or its successor, which VICE has already. */
const DRIVES: Readonly<Record<string, number>> = { ".d71": 1571, ".g71": 1571, ".d81": 1581 };

/** Whether the drive that a case starts with `first` in reads `other`; a 1571 reads the disks of a 1541. */
export function readsToo(first: DiskImage | undefined, other: DiskImage): boolean {
  const [drive, wanted] = [DRIVES[first?.extension ?? ""], DRIVES[other.extension]];
  return drive === wanted || (drive === 1571 && wanted === undefined);
}

interface Disk { readonly image: DiskImage; readonly file: string; now: Buffer; protected: boolean }

/** The bytes of a file as text: letters of both cases, RETURN as a new line, "." for anything else. */
export const contentText = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte === 13 ? "\n" : byte >= 0x20 && byte < 0x5e ? String.fromCharCode(byte)
  : byte >= 0x61 && byte <= 0x7a ? String.fromCharCode(byte - 0x20) : byte >= 0xc1 && byte <= 0xda ? String.fromCharCode(byte - 0x80) : ".").join("");

export class CaseDisk {
  /** The disk of the run, then the other ones that were inserted. */
  private readonly disks: Disk[] = [];
  private inserted: Disk | undefined;
  /** The disk in a drive that is switched off; VICE loses it with the drive. */
  private kept: Disk | undefined;
  private type = 1541;
  private on = true;
  /** What VICE does with the next disk that is put in. */
  private readOnly = false;
  /**
   * The machine was started with the drive switched off. VICE 3.10 does not answer any more when the drive is switched on
   * after a power cycle that it missed, so this emulator is of no use for another run.
   */
  spent = false;

  /** `directory` is a folder of this run alone. */
  constructor(private readonly drive: DriveControl, private readonly directory: string) {}

  /** Before the machine starts. */
  async start(image: DiskImage | undefined, { protected: readOnly = false, removed = false, off = false }: DiskState): Promise<void> {
    const type = Number((await this.drive.resourceGet(DRIVE)).value);
    if (type !== 0) this.type = type;
    this.on = !off;
    this.spent = off;
    await this.drive.resourceSet(DRIVE, off ? 0 : this.typeFor(image));
    this.readOnly = readOnly;
    await this.drive.resourceSet(PROTECTED, readOnly ? 1 : 0);
    if (!image) return;
    const disk = await this.store(image, readOnly);
    if (!removed && !off) await this.insert(disk);
    // The disk is in the drive when it is switched on.
    if (off) this.kept = disk;
  }

  /** While the machine stands still. */
  async change(action: DiskAction): Promise<void> {
    if (typeof action !== "string") await this.put(this.disks.find(({ image }) => image === action) ?? await this.store(action, action.protected ?? false));
    else if (action === "remove") { if (this.on) await this.take(); else this.kept = undefined; }
    else if (action === "insert") {
      if (!this.disks[0]) throw new Error("There is no disk to insert.");
      await this.put(this.disks[0]);
    } else if (action === "off") {
      if (!this.on) return;
      this.kept = this.inserted;
      await this.take();
      this.on = false;
      await this.drive.resourceSet(DRIVE, 0);
    } else if (action === "on") {
      if (this.on) return;
      this.on = true;
      const { kept } = this;
      this.kept = undefined;
      await this.drive.resourceSet(DRIVE, this.typeFor(kept?.image));
      if (kept) await this.insert(kept);
    } else {
      // What the drive has written belongs to the file before it cannot be written any more.
      const disk = this.inserted ?? this.kept ?? this.disks[0];
      if (!disk) return;
      const { inserted } = this;
      await this.take();
      disk.protected = action === "protect";
      if (inserted) await this.insert(inserted);
    }
  }

  /** Takes the disk out and puts the drive back as it was. Afterwards the images hold what the program has written. */
  async finish(): Promise<void> {
    await this.take();
    await this.drive.resourceSet(PROTECTED, 0);
    if (!this.spent) await this.drive.resourceSet(DRIVE, this.type);
    for (const disk of this.disks) disk.now = await fs.readFile(disk.file);
  }

  /** The drive is on, and one whose motor can be read at $1C00. */
  get has1541(): boolean { return this.on && this.inserted !== undefined && this.typeFor(this.inserted.image) !== 1581; }

  /** The disk of the run at its end. */
  get image(): DiskImage | undefined {
    const [disk] = this.disks;
    return disk && { ...disk.image, bytes: disk.now };
  }

  /** What the program changed: `+ "NOTES" (SEQ, 2 blocks), changed "INDEX"`; for another disk with its name. Undefined without a disk. */
  changes(): string | undefined {
    if (this.disks.length === 0) return undefined;
    const lines = this.disks.map(({ image, now }, index) => {
      const texts = diskChanges(Buffer.from(image.bytes), now, `image${image.extension}`);
      return index === 0 ? texts.join(", ") || "disk unchanged" : texts.length > 0 ? `on ${image.name}: ${texts.join(", ")}` : "";
    });
    return lines.filter((line) => line !== "").join("; ");
  }

  /** A file on the disk of the run, by its exact name; undefined when there is none. */
  file(name: string): { readonly bytes: Buffer; readonly closed: boolean } | undefined {
    const [disk] = this.disks;
    if (!disk) return undefined;
    const known = readDirectory(disk.now, disk.file).files.find((entry) => entry.name.toUpperCase() === name.toUpperCase());
    return known && { bytes: readDiskFile(disk.now, disk.file, known.name).bytes, closed: known.closed };
  }

  private typeFor(image: DiskImage | undefined): number { return DRIVES[image?.extension ?? ""] ?? this.type; }

  private async store(image: DiskImage, readOnly: boolean): Promise<Disk> {
    const disk = { image, file: path.join(this.directory, `disk${this.disks.length}${image.extension}`), now: Buffer.from(image.bytes), protected: readOnly };
    await fs.writeFile(disk.file, image.bytes);
    this.disks.push(disk);
    return disk;
  }

  /** Into the drive, or for the time when it is switched on. */
  private async put(disk: Disk): Promise<void> {
    if (this.on) await this.insert(disk); else this.kept = disk;
  }

  private async insert(disk: Disk): Promise<void> {
    await this.take();
    if (disk.protected !== this.readOnly) {
      this.readOnly = disk.protected;
      await this.drive.resourceSet(PROTECTED, disk.protected ? 1 : 0);
    }
    await this.drive.attachDisk(disk.file);
    this.inserted = disk;
  }

  private async take(): Promise<void> {
    if (this.inserted) await this.drive.attachDisk("");
    this.inserted = undefined;
  }
}

/** The boot of a machine with a drive: the program starts when a 1541 has noticed the disk that was put in just before. */
export function bootWithDisk<T>(boot: () => Promise<T>, monitor: Pick<RunAheadMonitor, "batch" | "exitMonitor">): () => Promise<T> {
  return async () => {
    const ready = await boot();
    await monitor.batch(() => Promise.all(Array.from({ length: DISK_SETTLE }, () => monitor.exitMonitor())), BATCH_TIMEOUT_MS);
    return ready;
  };
}

const MOST_SECTORS = 4;

/** Files that were added, changed, removed or not closed; without one the sectors that a program wrote itself. */
export function diskChanges(before: Buffer, after: Buffer, name: string): string[] {
  if (before.equals(after)) return [];
  const files = (image: Buffer) => new Map(readDirectory(image, name).files.map((entry) => [entry.name, { entry, bytes: entry.type === "CBM" ? Buffer.alloc(0) : readDiskFile(image, name, entry.name).bytes }]));
  let old: ReturnType<typeof files>, now: ReturnType<typeof files>;
  try { [old, now] = [files(before), files(after)]; } catch { return ["the directory cannot be read any more"]; }
  const size = ({ type, blocks, closed }: DiskFileEntry) => `(${type}, ${blocks} block${blocks === 1 ? "" : "s"}${closed ? "" : ", not closed"})`;
  const texts = [...now].flatMap(([file, { entry, bytes }]) => {
    const known = old.get(file);
    if (!known) return [`+ "${file}" ${size(entry)}`];
    return known.bytes.equals(bytes) && known.entry.closed === entry.closed ? [] : [`changed "${file}" ${size(entry)}`];
  });
  const changes = [...texts, ...[...old.keys()].filter((file) => !now.has(file)).map((file) => `- "${file}"`)];
  if (changes.length > 0) return changes;
  const sectors = changedSectors(before, after, name).map(([track, sector]) => `${track}/${sector}`);
  if (sectors.length === 0) return ["no file changed, but the drive wrote to the disk"];
  return [`no file changed, but sector${sectors.length === 1 ? "" : "s"} ${sectors.slice(0, MOST_SECTORS).join(", ")}${sectors.length > MOST_SECTORS ? ` and ${sectors.length - MOST_SECTORS} more` : ""} (track/sector)`];
}
