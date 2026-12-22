/*
 * Memory reads that do not disturb the CIAs of a running program.
 *
 * VICE 3.10 answers a monitor read of a CIA timer or control register ($4-$7, $E, $F) with ciacore_read, and each one
 * runs the chip's interrupt flag pipeline for one cycle (cia_ifr_current in core/ciacore.c, whose comment allows one
 * call per cycle). The registers repeat 16 times in $DC00-$DCFF and in $DD00-$DDFF, so a read of a whole page puts the
 * pipeline 96 cycles ahead of the clock. Until the clock has caught up, a read of $DC0D or $DD0D does not clear the
 * flags. The KERNAL's serial routine then sees an old timer flag, takes it for the end of the file (ST = 64), and the
 * program loses data.
 *
 * One pass over the 16 registers costs 6 cycles, which matters only when the CPU is stopped directly before two
 * consecutive reads of the flag register. So a block reads the registers once and repeats them for the mirrors, and
 * further blocks reuse them until the CPU runs or something is written.
 */

/** The 16 registers of a CIA by page. The owner clears it when they can have changed. */
export type CiaRegisterCache = Map<number, Promise<Buffer>>;

const REGISTERS = 16;
const CIA_PAGES = [0xdc00, 0xdd00];

/** Whether the range contains a mirror of a CIA register, that is more than $xx00-$xx0F of a CIA page. */
export function readsCiaMirrors(start: number, end: number): boolean {
  return CIA_PAGES.some((page) => end >= page + REGISTERS && start <= page + 0xff);
}

/** Whether the CPU sees the chips at $D000-$DFFF with this value of $01. A cartridge in Ultimax mode shows them always. */
export function ioVisible(port: number): boolean {
  return (port & 4) !== 0 && (port & 3) !== 0;
}

/**
 * Reads `start` to `end` of a memory view that shows the chips, with one read of each CIA register at most. The CPU
 * stays stopped between the partial reads, so together they are one moment.
 */
export async function readWithoutCiaMirrors(read: (start: number, end: number) => Promise<Buffer>, start: number, end: number, cache: CiaRegisterCache = new Map()): Promise<Buffer> {
  if (!readsCiaMirrors(start, end)) return read(start, end);
  const result = Buffer.alloc(end - start + 1);
  const copy = async (from: number, to: number) => { if (from <= to) (await read(from, to)).copy(result, from - start); };
  const pages = CIA_PAGES.filter((page) => start <= page + 0xff && end >= page);
  let next = start;
  for (const page of pages) {
    await copy(next, page - 1);
    const first = Math.max(start, page);
    const last = Math.min(end, page + 0xff);
    let pending = cache.get(page);
    if (!pending) {
      pending = read(page, page + REGISTERS - 1);
      cache.set(page, pending);
      pending.catch(() => cache.delete(page));
    }
    const registers = await pending;
    for (let address = first; address <= last; address += 1) result[address - start] = registers[address & 15] ?? 0;
    next = last + 1;
  }
  await copy(next, end);
  return result;
}
