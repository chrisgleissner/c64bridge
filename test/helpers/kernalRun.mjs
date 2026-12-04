// Runs routines of the KERNAL ROM image (901227-03) in the 6502-toolkit CPU emulator, with a minimal memory and I/O model.
// Used by the PETSCII, keyboard and CIA initialisation tests of test/knowledge/ and by the fixture generator
// test/fixtures/knowledge/vic-io/extract-kernal.mjs. The ROM images ship with VICE; callers skip when they are absent.
import fs from "node:fs";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { findRomImage } from "./knowledgeVice.mjs";

// The image is looked up by test/helpers/knowledgeVice.mjs (KNOWLEDGE_VICE_ROM_DIR, VICE_ROM_DIR, the system VICE directories)
// and accepted only with the SHA-256 registered in doc/knowledge/sources.md.
export const kernalPath = (name = "kernal-901227-03.bin") => findRomImage(`C64/${name}`);
export const romAvailable = () => kernalPath() !== null;
export const loadKernal = (name) => {
  const file = kernalPath(name);
  if (!file) throw new Error(`KERNAL image ${name ?? "kernal-901227-03.bin"} is not installed (node scripts/fetch-vice-roms.mjs)`);
  return fs.readFileSync(file);
};

/** A machine with the KERNAL at $E000 and cursor state for a 40-column screen at $0400 (cursor at row 0, column 0). */
function machine(rom, io = {}, fill = 0xff) {
  const mem = new Uint8Array(65536);
  mem.set(rom, 0xe000);
  mem.fill(fill, 0x400, 0x800); // sentinel; callers retry with another value because a drawn code can equal it
  const ioWrites = [];
  const cpu = new Cpu6502(mem, {
    write(address, value) { if (address >= 0xd000 && address < 0xe000) ioWrites.push({ address, value }); },
    read: io.read,
  });
  const zp = { 0xd1: 0x00, 0xd2: 0x04, 0xd3: 0, 0xd5: 39, 0xd6: 0, 0xf3: 0x00, 0xf4: 0xd8, 0xc7: 0, 0xd4: 0, 0xd8: 0, 0xc9: 0, 0xd0: 0 };
  for (const [k, v] of Object.entries(zp)) mem[+k] = v;
  for (let i = 0; i < 25; i++) mem[0xd9 + i] = 0x80 | (0x04 + ((i * 40) >> 8)); // screen line link table: every line starts a logical line
  mem[0x286] = 14; mem[0x288] = 4;
  return { mem, cpu, ioWrites };
}

/**
 * Sends `code` to the screen editor output routine ($E716, the part of CHROUT that handles the screen).
 * `state` may preset: reverse ($C7), quote ($D4), insert ($D8), column ($D3), row ($D6).
 */
export function screenOutput(rom, code, state = {}) {
  const first = screenOutputWith(rom, code, state, 0xff);
  return first.changedCells > 0 ? first : screenOutputWith(rom, code, state, 0x00);
}
function screenOutputWith(rom, code, state, fill) {
  const { mem, cpu, ioWrites } = machine(rom, {}, fill);
  if (state.reverse) mem[0xc7] = 0x12;
  if (state.quote) mem[0xd4] = 1;
  if (state.column !== undefined) mem[0xd3] = state.column;
  if (state.row !== undefined) mem[0xd6] = state.row;
  const before = mem.slice(0x400, 0x800);
  cpu.call(0xe716, { a: code }, 200000);
  const changed = [];
  for (let i = 0; i < 1000; i++) if (mem[0x400 + i] !== before[i]) changed.push(i);
  return {
    screen: mem[0x400 + (state.column ?? 0) + 40 * (state.row ?? 0)],
    changedCells: changed.length,
    column: mem[0xd3], row: mem[0xd6], reverse: mem[0xc7] !== 0, quote: mem[0xd4] !== 0, colour: mem[0x286],
    colourRamWrite: mem[0xd800 + (state.column ?? 0) + 40 * (state.row ?? 0)],
    ioWrites,
  };
}

/** Runs the I/O initialisation routine IOINIT ($FDA3) and returns every write to $D000-$DFFF and the zero-page port. */
export function ioinit(rom) {
  const { mem, cpu, ioWrites } = machine(rom);
  const portWrites = [];
  const cpu2 = new Cpu6502(mem, { write(address, value) { if (address >= 0xd000 && address < 0xe000) portWrites.push({ address, value }); else if (address <= 1) portWrites.push({ address, value }); } });
  mem[0x2a6] = 1; // PAL
  cpu2.call(0xfda3, {}, 1000);
  return portWrites;
}

/** The four keyboard decode tables of the KERNAL: normal, shift, Commodore, control; 64 entries indexed by column*8+row. */
export function keyboardTables(rom) {
  const at = (a) => [...rom.subarray(a - 0xe000, a - 0xe000 + 64)];
  return { normal: at(0xeb81), shift: at(0xebc2), commodore: at(0xec03), control: at(0xec78) };
}

/**
 * Runs the keyboard scan SCNKEY ($EA87) with the given PRB bits (mask) pulled low in every column, as a joystick in
 * control port 1 does, and returns the matrix position ($CB, column*8+row; 64 means no key) it finds.
 */
export function scanWithPortBLow(rom, mask) {
  const mem = new Uint8Array(65536);
  mem.set(rom, 0xe000);
  mem[0x289] = 10; mem[0xc5] = 0x40; mem[0xcb] = 0x40;
  let column = 0xff;
  const cpu = new Cpu6502(mem, {
    write(a, v) { if (a === 0xdc00) column = v; },
    read(a) { if (a === 0xdc01) return 0xff & ~mask; if (a === 0xdc00) return column; return undefined; },
  });
  cpu.sp = 0xff; cpu.pc = 0xea87;
  for (let i = 0; i < 100000 && cpu.pc !== 0xea61 && cpu.pc !== 0xea81 && cpu.pc !== 0xff4e; i++) cpu.step();
  return mem[0xcb];
}
