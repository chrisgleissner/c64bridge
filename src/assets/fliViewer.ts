// The viewer program of the FLI modes: LOAD and RUN on a PAL or NTSC C64. On every raster line of the picture it writes
// $D018 (screen RAM) and $D011 (forces the VIC-II to read it), and one colour: $D027 of the sprite that covers the three
// left columns (afli) or $D021 (fli). The CPU does nothing else.
//
// Timing. The write to $D011 lands on cycle 14, the VIC-II then holds the CPU until cycle 55, so each line has the same
// free cycles and a late line cannot shift the next one. A double raster interrupt puts the first write on its cycle.
// Verified against x64sc (test/fliViewerVice.test.mjs).
import { keepsSpriteColor, type FliData } from "../vicFli.js";

const LOAD_ADDRESS = 0x0801;
const COLOR_SOURCE = 0x3c00;
/** VIC bank 1: eight screen RAMs, the bitmap, and one solid sprite after it. */
const SCREENS_ADDRESS = 0x4000;
const BITMAP_ADDRESS = 0x6000;
const SPRITE_ADDRESS = 0x7f40;
const PRG_END = SPRITE_ADDRESS + 64;

/** 10 SYS2061 */
const BASIC_STUB = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];

/**
 * Per video standard: the cycles of a raster line, the cycles that the double interrupt needs before it compares $D012
 * (`settle`), and those from there to the code of the second picture line, with the sprite (`lead`) and without it
 * (`leadWithoutSprite`). The last three were measured with the x64sc monitor.
 */
export const FLI_STANDARDS = {
  pal: { cycles: 63, settle: 44, lead: 253, leadWithoutSprite: 258 },
  ntsc: { cycles: 65, settle: 46, lead: 261, leadWithoutSprite: 266 },
  ntscold: { cycles: 64, settle: 45, lead: 257, leadWithoutSprite: 262 },
} as const;
export type FliStandard = keyof typeof FLI_STANDARDS;

export interface FliViewerPicture {
  readonly borderColor: number;
  readonly bitmapData: Uint8Array;
  readonly colorRam: Uint8Array;
  readonly fli: FliData;
}

const word = (value: number): [number, number] => [value & 0xff, value >> 8];

/** Machine code at a fixed address. */
class Code {
  readonly bytes: number[] = [];
  constructor(private readonly origin: number) {}
  get here(): number { return this.origin + this.bytes.length; }
  add(...bytes: number[]): void { this.bytes.push(...bytes); }
  lda(value: number): void { this.add(0xa9, value); }
  sta(address: number): void { this.add(0x8d, ...word(address)); }
  poke(value: number, address: number): void { this.lda(value); this.sta(address); }
  /** Instructions of exactly `cycles` cycles that change only flags. */
  wait(cycles: number): void {
    if (cycles === 1 || cycles < 0) throw new Error(`cannot wait ${cycles} cycles`);
    let left = cycles;
    if (left & 1) { this.add(0x24, 0xea); left -= 3; } // BIT $EA
    for (; left > 0; left -= 2) this.add(0xea); // NOP
  }
  branch(opcode: number, target: number): void { this.add(opcode, (target - this.here - 2) & 0xff); }
}

const FIRST_LINE = 51;
const IRQ_LINE = 45;
/** Cycles that the VIC-II takes from the CPU on a line that reads the screen RAM (15 to 54). */
const FETCH_CYCLES = 40;
/** Cycles that one sprite takes from the CPU on each line that shows it, when the CPU is reading. */
const SPRITE_CYCLES = 5;

/**
 * The interrupt handlers of one video standard. Returns the address of the first. `timing` is FLI_STANDARDS[standard].
 */
function interrupts(
  code: Code, picture: FliViewerPicture, timing: (typeof FLI_STANDARDS)[FliStandard],
): number {
  const sprite = picture.fli.sprite;
  const colorRegister = sprite ? 0xd027 : 0xd021;
  const colors = picture.fli.lineColors;
  const screenByte = (line: number): number => ((line & 7) << 4) | 0x08;

  const second = code.here;
  code.add(0x9a); // TXS: drop the frame of the second interrupt
  code.wait(timing.settle);
  code.add(0xad, 0x12, 0xd0, 0xcd, 0x12, 0xd0, 0xf0, 0x00); // LDA $D012, CMP $D012, BEQ: one cycle of jitter gone
  code.add(0xa2, 0x00); // LDX #0
  code.wait(sprite ? timing.lead : timing.leadWithoutSprite);
  // Cycles that the CPU has between two fetches of screen RAM.
  const free = timing.cycles - FETCH_CYCLES - (sprite ? SPRITE_CYCLES : 0);
  for (let line = 1; line < 200; line += 1) {
    const fetches = FIRST_LINE + line <= 247;
    const restart = sprite && keepsSpriteColor(line);
    const rest = free - 6 - 12 + (fetches ? 0 : FETCH_CYCLES);
    if (fetches && rest > 1) code.wait(rest);
    code.lda(restart ? FIRST_LINE - 1 + line + 11 : colors[line]!);
    const target = restart ? 0xd001 : colorRegister;
    if (fetches && rest === 1) code.add(0x9d, ...word(target)); // STA abs,X takes one cycle more
    else code.sta(target);
    if (fetches) {
      code.poke(screenByte(line), 0xd018);
      code.poke(0x38 | ((FIRST_LINE + line) & 7), 0xd011);
    } else {
      code.wait(rest + 12);
    }
  }
  code.poke(0x3b, 0xd011);
  const first = code.here + 19;
  code.poke(first & 0xff, 0xfffe);
  code.poke(first >> 8, 0xffff);
  code.poke(IRQ_LINE, 0xd012);
  code.add(0x0e, 0x19, 0xd0, 0x40); // ASL $D019, RTI

  code.poke(0x3b, 0xd011);
  code.poke(screenByte(0), 0xd018);
  code.poke(colors[0]!, colorRegister);
  if (sprite) code.poke(FIRST_LINE - 1, 0xd001);
  code.poke(second & 0xff, 0xfffe);
  code.poke(second >> 8, 0xffff);
  code.add(0xee, 0x12, 0xd0, 0x0e, 0x19, 0xd0, 0xba, 0x58); // INC $D012, ASL $D019, TSX, CLI
  for (let i = 0; i < 40; i += 1) code.add(0xea);
  return first;
}

export function buildFliViewerPrg(picture: FliViewerPicture): Uint8Array {
  const sprite = picture.fli.sprite;
  const code = new Code(LOAD_ADDRESS + BASIC_STUB.length);
  code.add(0x78); // SEI
  code.poke(0x7f, 0xdc0d);
  code.sta(0xdd0d);
  code.add(0xad, 0x0d, 0xdc, 0xad, 0x0d, 0xdd);
  code.poke(0x35, 0x0001); // RAM at $E000, for the interrupt vectors
  code.poke(0x00, 0xd011);
  code.add(0xa2, 0x00); // LDX #0
  const copy = code.here;
  for (const at of [0, 250, 500, 750]) code.add(0xbd, ...word(COLOR_SOURCE + at), 0x9d, ...word(0xd800 + at));
  code.add(0xe8, 0xe0, 0xfa); // INX, CPX #250
  code.branch(0xd0, copy);
  code.add(0xad, 0x02, 0xdd, 0x09, 0x03, 0x8d, 0x02, 0xdd); // DDR of the bank bits
  code.add(0xad, 0x00, 0xdd, 0x29, 0xfc, 0x09, 0x02, 0x8d, 0x00, 0xdd); // VIC bank 1
  code.poke(picture.borderColor, 0xd020);
  code.poke(0, 0xd021);
  code.poke(sprite ? 0x08 : 0x18, 0xd016);
  code.poke(sprite ? 1 : 0, 0xd015);
  for (const register of [0xd010, 0xd017, 0xd01b, 0xd01c, 0xd01d]) code.poke(0, register);
  code.poke(24, 0xd000);
  code.poke(0x01, 0xd01a);
  // The highest low byte of the raster line past 255 tells the standard: $37 PAL, $06 NTSC, $05 6567R56A.
  const above = code.here;
  code.add(0xad, 0x11, 0xd0); // LDA $D011
  code.branch(0x10, above);
  code.add(0xa2, 0x00); // LDX #0
  const track = code.here;
  code.add(0xad, 0x12, 0xd0, 0x8d, 0xfe, 0x02); // LDA $D012, STA $02FE
  code.add(0xec, 0xfe, 0x02); // CPX $02FE
  code.add(0xb0, 0x03, 0xae, 0xfe, 0x02); // BCS +3, LDX $02FE
  code.add(0xad, 0x11, 0xd0);
  code.branch(0x30, track);
  // The vectors of the handlers that fit, patched in below.
  code.add(0xa0, 0x00); // LDY #0
  code.add(0xe0, 0x06, 0xd0, 0x02, 0xa0, 0x02); // CPX #$06, BNE, LDY #2
  code.add(0xe0, 0x05, 0xd0, 0x02, 0xa0, 0x04); // CPX #$05, BNE, LDY #4
  const table = code.bytes.length + 1;
  code.add(0xb9, 0, 0, 0x8d, 0xfe, 0xff, 0xb9, 0, 0, 0x8d, 0xff, 0xff); // LDA table,Y
  const nmi = code.here + 31;
  code.poke(nmi & 0xff, 0xfffa);
  code.poke(nmi >> 8, 0xfffb);
  code.poke(IRQ_LINE, 0xd012);
  code.poke(0x3b, 0xd011);
  code.add(0x0e, 0x19, 0xd0, 0x58); // ASL $D019, CLI
  const idle = code.here;
  code.add(0x4c, ...word(idle)); // JMP to itself
  while (code.here < nmi) code.add(0xea);
  code.add(0x40); // RTI: RESTORE does nothing
  const vectors = code.here;
  code.add(0, 0, 0, 0, 0, 0);
  code.bytes.splice(table, 2, ...word(vectors));
  code.bytes.splice(table + 6, 2, ...word(vectors + 1));
  (["pal", "ntsc", "ntscold"] as const).forEach((name, i) => {
    const entry = interrupts(code, picture, FLI_STANDARDS[name]);
    code.bytes.splice(vectors - LOAD_ADDRESS - BASIC_STUB.length + i * 2, 2, ...word(entry));
  });
  if (code.here > COLOR_SOURCE) throw new Error("the FLI viewer code does not fit below its data");

  const prg = new Uint8Array(2 + PRG_END - LOAD_ADDRESS);
  const place = (bytes: ArrayLike<number>, address: number): void => prg.set(bytes, 2 + address - LOAD_ADDRESS);
  prg.set(word(LOAD_ADDRESS));
  place([...BASIC_STUB, ...code.bytes], LOAD_ADDRESS);
  place(picture.colorRam, COLOR_SOURCE);
  const pointer = (SPRITE_ADDRESS % 0x4000) / 64;
  for (let k = 0; k < 8; k += 1) {
    place(picture.fli.screens.subarray(k * 1000, k * 1000 + 1000), SCREENS_ADDRESS + k * 0x400);
    place([pointer], SCREENS_ADDRESS + k * 0x400 + 0x3f8);
  }
  place(picture.bitmapData, BITMAP_ADDRESS);
  place(new Uint8Array(63).fill(0xff), SPRITE_ADDRESS);
  return prg;
}
