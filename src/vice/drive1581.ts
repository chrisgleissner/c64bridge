/*
 * What VICE 3.10 loses of a 1581 when it saves and loads a snapshot. The other drives come back complete.
 *
 * - drive/iec/fdd.c writes the position of the head within the track with one byte of the two. The disk therefore jumps
 *   to another angle, and a sector that is being read ends with a checksum error or is not found.
 * - drive/iec/cia1581d.c has an empty undump_ciapb, so the lines of the serial bus stay as the drive left them before
 *   the load. In the middle of a transfer both sides then wait for each other.
 */
import { promises as fs } from "node:fs";
import type { ViceClient } from "./viceClient.js";
import { snapshotModules } from "./snapshotFile.js";

/** Fields of the FDD module before the track; the head position is a 32-bit number at 23. */
const FDD_FIELDS = 29;
const HEAD = 23;
/** Offsets in the module of the floppy controller (wd1770.c). */
const WD = { sector: 2, type: 8, step: 12, count: 16 };
/** Bytes of a sector with its checksum. */
const BLOCK = 514;

/**
 * The position of the head from what the controller is doing in the track: it counts the bytes of the field that it reads
 * or writes. Undefined between sectors, where the angle of the disk does not matter.
 */
function headPosition(fdd: Buffer, controller: Buffer): number | undefined {
  const size = Math.floor((fdd.length - FDD_FIELDS) * 8 / 9); // one byte per position and one bit that marks an address mark
  const [type, step, count] = [controller.readInt32LE(WD.type), controller.readInt32LE(WD.step), controller.readInt32LE(WD.count)];
  if (type !== 2 || step < 7) return undefined; // type 2: read or write a sector; from step 7 on it has found an address mark
  const byte = (at: number) => fdd[FDD_FIELDS + at % size]!;
  const marked = (at: number) => byte(at) === 0xa1 && (fdd[FDD_FIELDS + size + ((at % size) >> 3)]! & (0x80 >> (at % size & 7))) !== 0;
  for (let at = 0; at < size; at += 1) {
    if (!marked(at) || byte(at + 1) !== 0xfe) continue;
    const end = at + 8; // after track, side, sector, size and checksum
    let position = end - count; // step 7: reads this address mark
    if (step > 7 && byte(at + 4) !== controller[WD.sector]) continue;
    if (step === 8) position = end + 43 - count; // looks for the data mark, for at most 43 bytes
    if (step === 9) {
      let data = end;
      while (data < end + 60 && !(marked(data) && (byte(data + 1) & 0xf8) === 0xf8)) data += 1;
      position = data + 2 + BLOCK - count;
    }
    if (step === 10) position = end + count; // writes the gap and the mark
    if (step === 11) position = end + 38 + BLOCK + 1 - count;
    position = (position + size) % size;
    if ((position & 0xff) === fdd[HEAD]) return position;
  }
  return undefined;
}

/** Puts the whole head position into the snapshot of every 1581 that is reading or writing a sector. Tells whether it changed the file. */
export function repairHeadPosition(file: Buffer): boolean {
  const modules = snapshotModules(file);
  let repaired = false;
  for (const { name, data } of modules) {
    const unit = /^FDD(\d)$/.exec(name)?.[1];
    const controller = unit === undefined ? undefined : modules.find((module) => module.name === `WD1770${unit}`)?.data;
    if (!controller || controller.length < WD.count + 4 || data.length <= FDD_FIELDS) continue;
    const position = headPosition(data, controller);
    if (position === undefined || position === data.readUInt32LE(HEAD)) continue;
    data.writeUInt32LE(position, HEAD);
    repaired = true;
  }
  return repaired;
}

/**
 * After a snapshot was loaded: has every 1581 put its saved levels on the serial bus again, by writing port B of its CIA.
 * VICE passes only a change on to the bus, so the opposite levels are written first; the CPUs stand still meanwhile.
 */
export async function restoreSerialBus(client: Pick<ViceClient, "memSet">, snapshot: string): Promise<void> {
  const file = await fs.readFile(snapshot).catch(() => undefined); // not there when VICE runs elsewhere
  for (const { name, data } of file ? snapshotModules(file) : []) {
    const unit = /^CIA1581D([0-3])$/.exec(name)?.[1];
    if (unit === undefined || data.length < 4) continue;
    const memspace = Number(unit) + 1 as 1 | 2 | 3 | 4;
    const [portB, directionB] = [data[1]!, data[3]!];
    for (const [register, value] of [[0x4003, 0xff], [0x4001, ~(portB | ~directionB) & 0xff], [0x4001, portB], [0x4003, directionB]] as const) {
      await client.memSet(register, Buffer.from([value]), 0, memspace);
    }
  }
}
