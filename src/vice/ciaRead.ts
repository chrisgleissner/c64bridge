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
 * A block therefore reads the registers once and repeats them for the mirrors, and further blocks reuse them until the CPU
 * runs or something is written. One pass over the 16 registers still costs 6 cycles. The KERNAL receives every byte of a
 * file with two reads of the flag register that are 4 cycles apart. When the CPU is stopped directly before them, 6 register
 * reads bring the flag back and 5 do not (measured on x64sc 3.10); of a LOAD, about one block read in 160 cut the file
 * short. CiaTimers says how a caller stays below that.
 */

/**
 * How a block read treats the timer and control registers. "together": in one pass, for a CPU that stays stopped. "apart":
 * the CPU runs on between the timers and the control registers, for a read of a running machine. "skip": they are not read
 * and give 0, for the debugger, which looks at the ports only. A read of nothing but registers is what the caller wants to
 * see, so "skip" leaves it alone.
 */
export type CiaTimers = "together" | "apart" | "skip";

/** The 16 registers of a CIA by page. The owner clears it when they can have changed. */
export type CiaRegisterCache = Map<number, Promise<Buffer>>;

const REGISTERS = 16;
const CIA_PAGES = [0xdc00, 0xdd00];

/** Whether the range contains a mirror of a CIA register, that is more than $xx00-$xx0F of a CIA page. */
export function readsCiaMirrors(start: number, end: number): boolean {
  return CIA_PAGES.some((page) => end >= page + REGISTERS && start <= page + 0xff);
}

/** Whether a read of the range needs readWithoutCiaMirrors. */
export function readsCiaRegisters(start: number, end: number, timers: CiaTimers): boolean {
  return readsCiaMirrors(start, end) || (timers === "apart" && readsBothGroups(start, end)) || (timers === "skip" && CIA_PAGES.some((page) => (start < page && end >= page) || (start < page + REGISTERS && end >= page + REGISTERS)));
}

/** Whether the CPU sees the chips at $D000-$DFFF with this value of $01. A cartridge in Ultimax mode shows them always. */
export function ioVisible(port: number): boolean {
  return (port & 4) !== 0 && (port & 3) !== 0;
}

/** The first control register; the timers are registers 4 to 7. */
const CONTROL = 14;

/** Registers of a CIA that a read leaves alone, by the last digit of the address: the ports, the clock, the shift register and the flags. */
const HARMLESS = [[0, 3], [8, 13]] as const;

/** Whether an address is a timer or a control register of a CIA, or a mirror of one. */
export function isCiaTimer(address: number): boolean {
  const register = address & 15;
  return (address & 0xfe00) === 0xdc00 && !HARMLESS.some(([first, last]) => register >= first && register <= last);
}

/**
 * $D000-$DFFF of a machine that is stopped in every frame, without the timers and the control registers, which give 0. All reads are
 * sent before the first answer, so a batch takes them.
 */
export async function readChipsWithoutTimers(read: (start: number, end: number) => Promise<Buffer>): Promise<Buffer> {
  const ranges: Array<readonly [number, number]> = [[0xd000, 0xdbff], ...CIA_PAGES.flatMap((page) => HARMLESS.map(([first, last]) => [page + first, page + last] as const)), [0xde00, 0xdfff]];
  const parts = await Promise.all(ranges.map(([start, end]) => read(start, end)));
  const chips = Buffer.alloc(0x1000);
  for (const [index, part] of parts.entries()) part.copy(chips, ranges[index]![0] - 0xd000);
  for (const page of CIA_PAGES) for (let at = page + REGISTERS; at <= page + 0xff; at += 1) chips[at - 0xd000] = chips[page + (at & 15) - 0xd000]!;
  return chips;
}

async function readRegisters(read: (start: number, end: number) => Promise<Buffer>, page: number, timers: CiaTimers, run: () => Promise<void>): Promise<Buffer> {
  if (timers === "together") return read(page, page + REGISTERS - 1);
  if (timers === "apart") {
    const first = await read(page, page + CONTROL - 1);
    await run();
    return Buffer.concat([first, await read(page + CONTROL, page + REGISTERS - 1)]);
  }
  const [ports, others] = [await read(page, page + 3), await read(page + 8, page + CONTROL - 1)];
  return Buffer.concat([ports, Buffer.alloc(4), others, Buffer.alloc(2)]);
}

/** Whether the range contains a timer and a control register of the same CIA. */
function readsBothGroups(start: number, end: number): boolean {
  return CIA_PAGES.some((page) => start <= page + 7 && end >= page + CONTROL);
}

/**
 * Reads `start` to `end` of a memory view that shows the chips, with one read of each CIA register at most. The CPU
 * stays stopped between the partial reads, so together they are one moment.
 */
export async function readWithoutCiaMirrors(read: (start: number, end: number) => Promise<Buffer>, start: number, end: number, cache: CiaRegisterCache = new Map(), timers: CiaTimers = "together", run: () => Promise<void> = async () => undefined): Promise<Buffer> {
  if (!readsCiaRegisters(start, end, timers)) return read(start, end);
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
      pending = readRegisters(read, page, timers, run);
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
