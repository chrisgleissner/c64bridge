// The viewer of hires FLI pictures with two sprites over the three left columns (src/vicFliStrip.ts). Like fliViewer.ts
// it writes $D018 and $D011 on every raster line, and here one of the four sprite colours on most lines.
//
// Cycles. On PAL 63 - 40 (screen RAM) - 7 (two sprites) = 16 are left. LDA, STA $D018, LDA, STA $D011 need 12 of them,
// too many for LDA, STA of a colour. So six of eight screen RAMs lie where one value fits both registers: SAX $D011 then
// stores A AND $3F (X), which has bit 5 set, and the vertical scroll in bits 0 to 2, which $D018 ignores. On the other
// two lines of eight, one loads Y and the other stores it.
//
// Memory. Each line has sprite pixels of its own without a write: the eight screen RAMs bring eight pointers, and with 21
// sprite rows a pointer and a row meet again only after 168 lines. That needs 16 sprites, so the VIC-II reads the lower
// part of the picture from another bank, and each bank has room where the other one holds the picture.
import { isStripLoadLine, STRIP_BANK_LINE, STRIP_LOAD_LEAD, STRIP_RESTARTS, STRIP_WIDTH, type FliStrip } from "../vicFliStrip.js";
import { FIRST_LINE, IRQ_LINE, word, type Code, type FLI_STANDARDS, type FliStandard } from "./fliCode.js";
import type { FliViewerPicture } from "./fliViewer.js";

/** VIC banks 1 and 3. The program loads below $8000 and copies the lower part of the picture to bank 3. */
const UPPER_BANK = 0x4000;
const LOWER_BANK = 0xc000;
/** Screen RAM number of the picture lines 0 to 7 of a character row. All but those of lines 1 and 5 have bit 1 set. */
const UPPER_SCREENS = [2, 0, 3, 6, 7, 1, 14, 15];
const LOWER_SCREENS = [2, 0, 3, 6, 7, 1, 10, 11];
const BITMAP = 0x2000;
/** Offsets of the 16 sprites: free parts of the bitmap. */
const UPPER_SPRITES = 0x3040;
const LOWER_SPRITES = 0x2000;
/** Bytes of a screen RAM and of the bitmap above the bank switch. */
const UPPER_CELLS = STRIP_BANK_LINE * 5;
const UPPER_BITMAP = UPPER_CELLS * 8;
const LOWER_CELLS = 1000 - UPPER_CELLS;
/** Where the lower part of the bitmap is loaded and, in the unused screen RAM 5, its sprites; that of the screen RAMs lies behind their upper part. */
const LOWER_BITMAP_SOURCE = 0x3100;
const LOWER_SPRITES_SOURCE = 0x5400;
const PRG_END = 0x7f80;
/** Screen RAM 15 reaches past PRG_END: the unused number 4 carries its lower part, and the code sets its pointers. */
const LOWER_CELLS_SOURCES = UPPER_SCREENS.map((screen) => UPPER_BANK + (screen === 15 ? 4 : screen) * 0x400 + UPPER_CELLS);

const SPRITE_COLORS = [0xd027, 0xd025, 0xd028, 0xd026];
const SPRITE_Y = [0xd001, 0xd003];
const FETCH_CYCLES = 40;
const TWO_SPRITES_CYCLES = 7;

/** The value of $D018 for a picture line, with the low bits that $D011 needs. */
const screenByte = (line: number): number =>
  ((line < STRIP_BANK_LINE ? UPPER_SCREENS : LOWER_SCREENS)[line & 7]! << 4) | 0x08 | ((FIRST_LINE + line) & 7);

/** Runs with RAM everywhere: the picture below line STRIP_BANK_LINE goes to bank 3, which reaches under the I/O area. */
export function stripCopies(code: Code): void {
  const loop = (bytes: number, parts: ReadonlyArray<readonly [number, number]>): void => {
    code.add(0xa2, 0x00); // LDX #0
    const start = code.here;
    for (const [from, to] of parts) code.add(0xbd, ...word(from), 0x9d, ...word(to)); // LDA abs,X, STA abs,X
    code.add(0xe8); // INX
    if (bytes < 256) code.add(0xe0, bytes); // CPX #
    code.branch(0xd0, start);
  };
  const pages = (from: number, to: number, count: number): Array<[number, number]> => Array.from({ length: count }, (_, i) => [from + i * 256, to + i * 256]);
  // RESTORE does nothing from here on: the vector points at the operand $40, which is RTI.
  const rti = code.here + 1;
  code.lda(0x40);
  code.poke(rti & 0xff, 0xfffa);
  code.poke(rti >> 8, 0xfffb);
  code.poke(0x34, 0x0001);
  loop(256, [
    ...pages(LOWER_BITMAP_SOURCE, LOWER_BANK + BITMAP + UPPER_BITMAP, 15),
    ...pages(LOWER_SPRITES_SOURCE, LOWER_BANK + LOWER_SPRITES, 4),
  ]);
  loop(LOWER_CELLS / 2, LOWER_CELLS_SOURCES.flatMap((source, i) => [0, LOWER_CELLS / 2].map((half): [number, number] => [
    source + half, LOWER_BANK + LOWER_SCREENS[i]! * 0x400 + UPPER_CELLS + half,
  ])));
  for (const sprite of [0, 1]) {
    for (let i = 0; i < 8; i += 1) {
      code.poke(UPPER_SPRITES / 64 + sprite * 8 + i, UPPER_BANK + UPPER_SCREENS[i]! * 0x400 + 0x3f8 + sprite);
      code.poke(LOWER_SPRITES / 64 + sprite * 8 + i, LOWER_BANK + LOWER_SCREENS[i]! * 0x400 + 0x3f8 + sprite);
    }
  }
}

/**
 * The bank switch stores a constant that keeps the other bits of $DD00. Returns the function that tells this code where
 * the constant lies in the handlers of each video standard.
 */
export function bankOperandPatch(code: Code): (standard: number, operand: number) => void {
  code.add(0xad, 0x00, 0xdd, 0x29, 0xfc); // LDA $DD00, AND #$FC
  const at = code.bytes.length;
  for (let i = 0; i < 3; i += 1) code.sta(0);
  return (standard, operand) => { code.bytes.splice(at + standard * 3 + 1, 2, ...word(operand)); };
}

/** The state of the sprites at the start of the picture. */
function startValues(code: Code, strip: FliStrip): void {
  SPRITE_COLORS.forEach((address, register) => code.poke(strip.colors[register]!, address));
  code.lda(FIRST_LINE - 1);
  for (const address of SPRITE_Y) code.sta(address);
}

export function stripRegisters(code: Code, strip: FliStrip): void {
  code.poke(24, 0xd002);
  code.poke(0x02, 0xd01c);
  code.poke(0x03, 0xd015);
  startValues(code, strip);
}

/** The store of a picture line besides $D018 and $D011. */
function storeOf(strip: FliStrip, line: number): { readonly value: number; readonly address: number } | undefined {
  if (line === STRIP_BANK_LINE) return { value: 0, address: 0xdd00 };
  const restart = STRIP_RESTARTS.get(line);
  if (restart) return { value: FIRST_LINE - 1 + restart.start, address: SPRITE_Y[restart.sprite]! };
  const register = SPRITE_COLORS.findIndex((_, r) => strip.colors[line * 4 + r] !== strip.colors[line * 4 - 4 + r]);
  return register < 0 ? undefined : { value: strip.colors[line * 4 + register]!, address: SPRITE_COLORS[register]! };
}

/** The interrupt handlers of one video standard: the address of the first, and of the constant of the bank switch. */
export function stripInterrupts(
  code: Code, strip: FliStrip, timing: (typeof FLI_STANDARDS)[FliStandard],
): { readonly first: number; readonly bankOperand: number } {
  let bankOperand = 0;
  const second = code.here;
  code.add(0x9a); // TXS: drop the frame of the second interrupt
  code.wait(timing.settle);
  code.add(0xad, 0x12, 0xd0, 0xcd, 0x12, 0xd0, 0xf0, 0x00); // LDA $D012, CMP $D012, BEQ: one cycle of jitter gone
  code.add(0xa2, 0x3f); // LDX #$3F
  // The sprite pointers of the first line come from the screen RAM of the line before, so the one of the first line is
  // set only in the 11 cycles between the fetch of the pointers and that of the screen RAM.
  const late = 6;
  code.wait(timing.leadWithTwoSprites - 6 - late);
  code.poke(screenByte(0), 0xd018);
  code.wait(late);
  const spare = timing.cycles - 63;
  for (let line = 1; line < 200; line += 1) {
    const fetches = FIRST_LINE + line <= 247;
    const store = storeOf(strip, line);
    let used: number;
    if (isStripLoadLine(line)) {
      code.add(0xa0, storeOf(strip, line + STRIP_LOAD_LEAD)?.value ?? 0, 0xea); // LDY #, NOP
      used = 4;
    } else if (isStripLoadLine(line - STRIP_LOAD_LEAD)) {
      if (store) code.add(0x8c, ...word(store.address)); // STY
      else code.wait(4);
      used = 4;
    } else {
      if (line === STRIP_BANK_LINE) bankOperand = code.here + 1;
      if (store) code.poke(store.value, store.address);
      else code.wait(6);
      used = 6;
    }
    if (!fetches) {
      code.poke(screenByte(line), 0xd018); // for the sprite pointers
      code.wait(timing.cycles - TWO_SPRITES_CYCLES - used - 6);
      continue;
    }
    if (spare === 2) code.wait(2);
    code.lda(screenByte(line));
    if (spare === 1) code.add(0x9d, ...word(0xd018 - 0x3f)); // STA abs,X takes one cycle more
    else code.sta(0xd018);
    if (used === 6) code.add(0x8f, ...word(0xd011)); // SAX
    else code.poke(0x38 | ((FIRST_LINE + line) & 7), 0xd011);
  }
  code.poke(0x3b, 0xd011);
  startValues(code, strip);
  code.add(0xad, 0x00, 0xdd, 0x09, 0x02, 0x8d, 0x00, 0xdd); // LDA $DD00, ORA #2, STA $DD00: from bank 3 to bank 1
  const first = code.here + 19;
  code.poke(first & 0xff, 0xfffe);
  code.poke(first >> 8, 0xffff);
  code.poke(IRQ_LINE, 0xd012);
  code.add(0x0e, 0x19, 0xd0, 0x40); // ASL $D019, RTI

  code.poke(0x3b, 0xd011);
  code.poke(screenByte(7), 0xd018);
  code.poke(second & 0xff, 0xfffe);
  code.poke(second >> 8, 0xffff);
  code.add(0xee, 0x12, 0xd0, 0x0e, 0x19, 0xd0, 0xba, 0x58); // INC $D012, ASL $D019, TSX, CLI
  for (let i = 0; i < 40; i += 1) code.add(0xea);
  return { first, bankOperand };
}

/** The three bytes of each sprite for a picture line. */
function spriteRows(strip: FliStrip, line: number): [number[], number[]] {
  const colors = strip.colors.subarray(line * 4, line * 4 + 4);
  const front = [0, 0, 0], back = [0, 0, 0];
  for (let x = 0; x < STRIP_WIDTH; x += 2) {
    const pair = strip.pixels.subarray(line * STRIP_WIDTH + x, line * STRIP_WIDTH + x + 2);
    const behind = [15, colors[1]!, colors[2]!, colors[3]!].findIndex((color) => pair.every((pixel) => pixel === color || pixel === colors[0]));
    if (behind < 0) throw new Error(`the sprites cannot show the left columns of line ${line}`);
    const color = behind === 0 ? 15 : colors[behind]!;
    back[x >> 3]! |= behind << (6 - (x & 7));
    pair.forEach((pixel, i) => { if (pixel !== color) front[x >> 3]! |= 0x80 >> ((x & 7) + i); });
  }
  return [front, back];
}

/** The program file: `start` holds the load address, the BASIC line and the code. */
export function placeStripPicture(picture: FliViewerPicture, strip: FliStrip, start: readonly number[]): Uint8Array {
  const load = start[0]! | (start[1]! << 8);
  if (load + start.length - 2 > LOWER_BITMAP_SOURCE) throw new Error("the FLI viewer code does not fit below its data");
  const prg = new Uint8Array(2 + PRG_END - load);
  const place = (bytes: ArrayLike<number>, address: number): void => prg.set(bytes, 2 + address - load);
  prg.set(start);
  UPPER_SCREENS.forEach((screen, i) => {
    place(picture.fli.screens.subarray(i * 1000, i * 1000 + UPPER_CELLS), UPPER_BANK + screen * 0x400);
    place(picture.fli.screens.subarray(i * 1000 + UPPER_CELLS, i * 1000 + 1000), LOWER_CELLS_SOURCES[i]!);
  });
  // The VIC-II fetches the first line in time, so there screen RAM has to bring the light grey of the other lines.
  place([0xff, 0xff, 0xff], UPPER_BANK + UPPER_SCREENS[0]! * 0x400);
  place(picture.bitmapData.subarray(0, UPPER_BITMAP), UPPER_BANK + BITMAP);
  place(picture.bitmapData.subarray(UPPER_BITMAP), LOWER_BITMAP_SOURCE);
  for (let line = 0; line < 200; line += 1) {
    // Fetched at the end of the line before, with its bank and its screen RAM.
    const sprites = line <= STRIP_BANK_LINE ? UPPER_BANK + UPPER_SPRITES : LOWER_SPRITES_SOURCE;
    spriteRows(strip, line).forEach((bytes, sprite) => place(bytes, sprites + (sprite * 8 + ((line + 7) & 7)) * 64 + (line % 21) * 3));
  }
  return prg;
}
