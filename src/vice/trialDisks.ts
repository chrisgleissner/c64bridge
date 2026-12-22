/*
 * The disks of a trial (c64_debug try_run). A VICE snapshot brings back the memory of a drive, but not the disk: VICE keeps
 * the tracks of a D64 or G64 in memory and writes them to the host file. After a trial that saved a file, the restored
 * drive has the block map from before the save and would write its next file over the blocks of the trial's file.
 *
 * So the disks are compared before and after the trial. The host file of the image that the bridge has mounted is put back,
 * and VICE attaches it again, before the snapshot is loaded. Of any other disk only the change is reported.
 */
import { promises as fs } from "node:fs";
import type { SettledDriveImage } from "./driveImage.js";
import { savedSnapshot, type SnapshotClient } from "./driveSnapshot.js";
import { snapshotModules } from "./snapshotFile.js";

export interface TrialDiskClient extends SnapshotClient {
  resourceGet(name: string): Promise<{ readonly value: unknown }>;
  resourceSet(name: string, value: string | number): Promise<unknown>;
}

/** The disks by drive number, and what the drives were doing. */
interface Disks {
  readonly content: ReadonlyMap<number, Buffer>;
  /** Drives whose head is writing: the sector is incomplete in memory. */
  readonly writing: readonly number[];
  /** Drives without true drive emulation. VICE writes their files itself, and a snapshot does not show it. */
  readonly virtual: readonly number[];
}

/** Port control register of VIA 2 in its module (viacore.c); bits 7 to 5 = 110 put the head of a 1541 or 1571 in write mode. */
const PCR = 17;

/** Undefined when VICE writes its files to another computer or container. */
async function readDisks(client: SnapshotClient): Promise<Disks | undefined> {
  const snapshot = await savedSnapshot(client, { saveDisks: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!snapshot) return undefined;
  const content = new Map<number, Buffer>();
  const writing: number[] = [];
  const virtual: number[] = [];
  for (const { name, data } of snapshotModules(snapshot)) {
    const unit = 8 + Number(name[name.length - 1]);
    if (/^(GCRIMAGE|P64IMAGE|IMAGE)[0-3]$/.test(name)) content.set(unit, data);
    if (/^VIA2D[0-3]$/.test(name) && (data[PCR]! & 0xe0) === 0xc0) writing.push(unit);
    const drive = /^DRIVE(8|9|10|11)$/.exec(name);
    if (drive && data[0] === 0) virtual.push(Number(drive[1]));
  }
  return { content, writing, virtual };
}

/** What became of the disks after a trial; empty when it wrote to none. */
export interface TrialDiskOutcome {
  /** The mounted image has its old content again. */
  readonly undone?: string;
  /** Sentences about disks that keep what the trial wrote. */
  readonly kept: readonly string[];
}

export class TrialDisks {
  private constructor(
    private readonly before: Disks | undefined,
    /** The image that the bridge has mounted in drive 8, with its host file before the trial. */
    private readonly mounted: { readonly path: string; readonly file: Buffer; readonly changedOnHost: boolean } | undefined,
  ) {}

  /** Reads the disks before a trial. `settled` is the state of the mounted image, whose host file holds all writes of the drive. */
  static async read(client: SnapshotClient, image: string | undefined, settled: SettledDriveImage | undefined): Promise<TrialDisks> {
    const file = image === undefined ? undefined : await fs.readFile(image).catch(() => undefined);
    return new TrialDisks(await readDisks(client), image !== undefined && file ? { path: image, file, changedOnHost: settled?.state === "changed_on_host" } : undefined);
  }

  get writing(): readonly number[] {
    return this.before?.writing ?? [];
  }

  /** Undoes what the trial wrote, before the snapshot is loaded. The pending track of drive 8 has been settled, with this result. */
  async undo(client: TrialDiskClient, settled: SettledDriveImage | undefined): Promise<TrialDiskOutcome> {
    const after = this.before && await readDisks(client);
    if (!this.before || !after) return { kept: ["VICE does not share its files with this server, so what the trial wrote to a disk stays there."] };
    const changed = new Set([...this.before.content].filter(([unit, disk]) => !after.content.get(unit)?.equals(disk)).map(([unit]) => unit));
    const kept: string[] = [];
    let undone: string | undefined;
    if (this.mounted) {
      const { path, file, changedOnHost } = this.mounted;
      const now = await fs.readFile(path).catch(() => undefined);
      const differs = !now?.equals(file);
      if (settled?.state === "changed_on_host" && !changedOnHost) {
        // The new content belongs to the host.
        if (changed.has(8) || differs) kept.push(`The host changed ${path} during the trial: mount it again.`);
      } else if (changedOnHost) {
        if (differs) await this.writeBack();
        if (changed.has(8)) kept.push(`The host had changed ${path} before the trial, and the drive still works on the old disk, which keeps what the trial wrote: mount it again.`);
      } else if (differs || changed.has(8)) {
        await this.attachAgain(client);
        undone = path;
      }
      changed.delete(8);
    }
    for (const unit of changed) kept.push(`The disk in drive ${unit} keeps what the trial wrote, and the restored drive does not know it: reset drive ${unit} before the program writes to it.`);
    for (const unit of after.virtual) if (unit !== 8 || !this.mounted) kept.push(`Drive ${unit} has no true drive emulation, so files that the trial wrote there stay.`);
    return { ...(undone ? { undone } : {}), kept };
  }

  /** VICE has gone during the trial: only the host file can be put back. */
  async undoWithoutVice(): Promise<void> {
    const now = this.mounted && await fs.readFile(this.mounted.path).catch(() => undefined);
    if (now && now.length === this.mounted!.file.length && !now.equals(this.mounted!.file)) await this.writeBack();
  }

  /** In place, because VICE keeps the file open. */
  private async writeBack(): Promise<void> {
    const { path, file } = this.mounted!;
    const handle = await fs.open(path, "r+");
    try {
      await handle.write(file, 0, file.length, 0);
      await handle.truncate(file.length);
    } finally {
      await handle.close();
    }
  }

  /** Another write protection makes VICE detach the image, which writes a pending track, and attach the file again. */
  private async attachAgain(client: TrialDiskClient): Promise<void> {
    const name = "AttachDevice8d0Readonly";
    const readonly = Number((await client.resourceGet(name)).value) === 1 ? 1 : 0;
    await client.resourceSet(name, 1 - readonly);
    try {
      await this.writeBack();
    } finally {
      await client.resourceSet(name, readonly);
    }
  }
}
