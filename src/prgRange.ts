/** Address rules for a PRG that BASIC or the firmware loads and starts with the processor port at its default ($01 = $37). */

const IO_START = 0xd000;
const IO_END = 0xdfff;
const COLOUR_RAM_START = 0xd800;
const COLOUR_RAM_END = 0xdbff;

const hex = (value: number): string => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * What goes wrong when a PRG with this load range (inclusive) is loaded, or undefined. A loader writes $D000-$DFFF to the VIC-II, SID
 * and CIA registers and not to the RAM below them. A PRG that lies in colour RAM alone reaches it as intended.
 */
export function ioLoadProblem(load: number, end: number): string | undefined {
  if (load > IO_END || end < IO_START) return undefined;
  if (load >= COLOUR_RAM_START && end <= COLOUR_RAM_END) return undefined;
  return `The PRG covers ${hex(load)}-${hex(end)}. A C64 or an Ultimate that loads it writes ${hex(Math.max(load, IO_START))}-${hex(Math.min(end, IO_END))} to the VIC-II, SID and CIA registers instead of the RAM below them, which stops the keyboard and the interrupts. Keep that data (and data above $DFFF, because a PRG is one block) below $D000 in the PRG and copy it at run time; set $01 to $34 while writing to the RAM at $D000-$DFFF.`;
}

const ROMS = [
  { name: "BASIC ROM", start: 0xa000, end: 0xbfff },
  { name: "KERNAL ROM", start: 0xe000, end: 0xffff },
];

/**
 * One warning for each area of a load range (inclusive) in which the CPU does not see the loaded bytes: $D000-$DFFF (see ioLoadProblem)
 * and the parts under a ROM. The load itself reaches the RAM under a ROM, and a program that changes $01 first is right to use it.
 */
export function rangeWarnings(load: number, end: number): string[] {
  const io = ioLoadProblem(load, end);
  const roms = ROMS.filter((rom) => load <= rom.end && end >= rom.start).map((rom) =>
    `${hex(Math.max(load, rom.start))}-${hex(Math.min(end, rom.end))} lies under ${rom.name}: the CPU reads ROM there until the program changes $01.`);
  return [...(io ? [io] : []), ...roms];
}

/** Why SYS cannot start code at this address, or undefined: SYS runs with the ROMs and the I/O registers visible. */
export function sysEntryProblem(entry: number): string | undefined {
  const what = entry >= 0xa000 && entry <= 0xbfff ? "BASIC ROM is visible at $A000-$BFFF"
    : entry >= IO_START && entry <= IO_END ? "the I/O registers are visible at $D000-$DFFF"
      : entry >= 0xe000 ? "KERNAL ROM is visible at $E000-$FFFF"
        : undefined;
  if (!what) return undefined;
  return `SYS cannot start code at ${hex(entry)}: ${what} while BASIC runs ($01 = $37), so the CPU would not execute the program. Begin with a start routine below $A000 or at $C000-$CFFF that changes $01 and then jumps to ${hex(entry)}.`;
}
