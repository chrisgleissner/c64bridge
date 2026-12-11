// Programs of the case reu-carts: a register read-back test that runs as a PRG and as the code of a cartridge image, a CRT
// builder, and the GeoRAM window test.
import { assemble, BASIC_STUB } from "./device.mjs";
import { bytesAt, hex } from "./reuProgram.mjs";

/** Pairs (register address, value) written and read back; an REU keeps all four, an absent one reads the bus. */
export const READBACK = [[0xdf02, 0xa5], [0xdf03, 0x5a], [0xdf04, 0x3c], [0xdf05, 0xc3]];
/** Result bytes at $C000: the four read-back values; $C010 = 1 when the test ran. */
export const readbackBody = () => `${READBACK.map(([a, v], i) => ` lda #$${hex(v)}
 sta $${hex(a, 4)}
 lda $${hex(a, 4)}
 sta $${hex(0xc000 + i, 4)}`).join("\n")}
 lda #1
 sta $c010`;
export const readbackPrg = () => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${readbackBody()}
 lda #$a5
 sta $cfff
hang: jmp hang
`;
/** The same code as the ROM of a cartridge at $8000 (cold start vector, CBM80 signature). */
export const readbackCartSource = () => `* = $8000
 .word start
 .word start
 .byte $c3, $c2, $cd, $38, $30
start: sei
 lda #0
 sta $cfff
${readbackBody()}
 lda #$a5
 sta $cfff
hang: jmp hang
`;

/**
 * A CRT file: hardware type `type`, EXROM/GAME lines, one CHIP of `rom` (8 or 16 KB) at $8000.
 * Normal 16 KB cartridge: type 0, EXROM 0, GAME 0. Super Games: type 8 (c64_crt.cc: prohibits $DFxx, REU included).
 */
export function crtImage({ type, exrom, game, rom, name }) {
  const header = Buffer.alloc(64);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 16);
  header.writeUInt16BE(0x0100, 20);
  header.writeUInt16BE(type, 22);
  header[24] = exrom;
  header[25] = game;
  header.write(name, 32, "latin1");
  const chip = Buffer.alloc(16 + rom.length);
  chip.write("CHIP", 0, "latin1");
  chip.writeUInt32BE(16 + rom.length, 4);
  chip.writeUInt16BE(0, 8);
  chip.writeUInt16BE(0, 10);
  chip.writeUInt16BE(0x8000, 12);
  chip.writeUInt16BE(rom.length, 14);
  rom.copy(chip, 16);
  return Buffer.concat([header, chip]);
}

/** Assemble `readbackCartSource` into a 16 KB ROM image (the PRG load address is dropped). */
export async function readbackRom() {
  const { prg } = await assemble(readbackCartSource());
  const rom = Buffer.alloc(0x4000, 0xff);
  prg.subarray(2).copy(rom, 0);
  return rom;
}

/** True when the four values read back as written (the REU registers hold them). */
export const readbackHeld = (mem) => READBACK.every(([, v], i) => mem[i] === v);

// GeoRAM window: the page register is written at an even address in $DF80-$DFFE, the block register at an odd one.
/** A selection: `page` and `block` byte, written to `even` and `odd` register addresses. */
export const select = ({ page, block, even = 0xdffe, odd = 0xdfff }) => ` lda #$${hex(page)}
 sta $${hex(even, 4)}
 lda #$${hex(block)}
 sta $${hex(odd, 4)}`;

/**
 * Locations written with a marker at $DE00 and $DEFF (marker m, and m+1), in this order, through the registers $DFFE/$DFFF.
 * (page byte bits 5-0 = page, bits 7-6 = block bits 9-8.)
 */
export const GEO_LOCATIONS = [
  { name: "block 0 page 1", page: 1, block: 0, marker: 0x11 },
  { name: "block 0 page 2", page: 2, block: 0, marker: 0x22 },
  { name: "block 3 page 1", page: 1, block: 3, marker: 0x33 },
  { name: "block 8 page 1", page: 1, block: 8, marker: 0x44 },
  { name: "block 256 page 1 (page byte $41)", page: 0x41, block: 0, marker: 0x55 },
];
/** Alternative register addresses read back with: even in $DF80-$DFFE, odd in $DF81-$DFFF, not the pair $DFFE/$DFFF. */
export const GEO_ALT = [{ even: 0xdf80, odd: 0xdf81 }, { even: 0xdfa6, odd: 0xdfb1 }, { even: 0xdfc0, odd: 0xdfff }];

export function geoProgram() {
  const rd = (loc, sel, slot) => `${select({ ...loc, ...sel })}
 lda $de00
 sta $${hex(slot, 4)}
 lda $deff
 sta $${hex(slot + 1, 4)}`;
  // Diagnostics at $C150: no register written yet (the power-up block), a write and an immediate read, the same after selecting page 0 block 0, a second location.
  const diag = ` ldx #15
dg0: lda $de00,x
 sta $c160,x
 dex
 bpl dg0
 lda #$a5
 sta $de10
 lda $de10
 sta $c150
${select({ page: 0, block: 0 })}
 lda $de10
 sta $c151
 lda #$5a
 sta $de11
 lda $de11
 sta $c152
 lda $de10
 sta $c153
 lda $de11
 sta $c154
 lda $de11
 sta $c155
 ldx #15
dg1: lda $de00,x
 sta $c170,x
 dex
 bpl dg1`;
  const writes = GEO_LOCATIONS.map((l) => `${select(l)}
 lda #$${hex(l.marker)}
 sta $de00
 lda #$${hex(l.marker + 1)}
 sta $deff`).join("\n");
  const reads = GEO_LOCATIONS.map((l, i) => rd(l, {}, 0xc100 + 2 * i)).join("\n");
  const alt = GEO_ALT.map((a, k) => GEO_LOCATIONS.slice(0, 3).map((l, i) => rd(l, a, 0xc120 + 8 * k + 2 * i)).join("\n")).join("\n");
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${readbackBody()}
${diag}
${writes}
${reads}
${alt}
 lda #$a5
 sta $cfff
hang: jmp hang
`;
}
export { bytesAt };

/**
 * Memory writes that start a PRG from the BASIC prompt after a machine reboot: the program at $0801, the end of the BASIC text
 * in $2D/$2E and "RUN" + CR in the keyboard buffer. A run_prg start boots with a generic cartridge definition, which carries no
 * GeoRAM; only machine:reboot starts the default cartridge (machine:reset keeps the active one), which is the GeoRAM when `RAM Expansion Unit` = `GeoRAM Mode`
 * (c64.cc: start_cartridge with a definition, or set_cartridge(NULL)).
 */
export function keyStartWrites(prg) {
  const body = [...prg].slice(2);
  const end = 0x0801 + body.length;
  return [[0x0801, body], [0x2d, [end & 255, end >> 8]], [0x0277, [0x52, 0x55, 0x4e, 0x0d]], [0xc6, [4]]];
}
