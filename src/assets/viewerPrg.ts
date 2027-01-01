// A stand-alone program that shows a converted bitmap: LOAD and RUN on any PAL or NTSC C64.
import type { PreparedVicBitmap } from "../vicBitmap.js";
import { buildFliViewerPrg } from "./fliViewer.js";

const LOAD_ADDRESS = 0x0801;
/** Screen RAM and bitmap lie where the VIC-II shows them, so the program has to copy only the colour RAM. */
const SCREEN_ADDRESS = 0x0c00;
const COLOR_SOURCE = 0x1000;
const BITMAP_ADDRESS = 0x2000;

/** 10 SYS2061 */
const BASIC_STUB = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];

const word = (value: number): [number, number] => [value & 0xff, value >> 8];

export function buildViewerPrg(picture: PreparedVicBitmap): Uint8Array {
  if (picture.fli) return buildFliViewerPrg({ ...picture, fli: picture.fli });
  const poke = (value: number, address: number): number[] => [0xa9, value, 0x8d, ...word(address)]; // LDA #, STA
  const setBits = (bits: number, address: number): number[] => [0xad, ...word(address), 0x09, bits, 0x8d, ...word(address)]; // LDA, ORA #, STA
  // 1000 bytes of colour RAM in four parts of 250.
  const copy = [0, 250, 500, 750].flatMap((at) => [0xbd, ...word(COLOR_SOURCE + at), 0x9d, ...word(0xd800 + at)]);
  const code = [
    0x78, // SEI: no KERNAL interrupt, so no cursor writes into the screen RAM
    0xa2, 0x00, // LDX #0
    ...copy,
    0xe8, 0xe0, 0xfa, // INX, CPX #250
    0xd0, (256 - (copy.length + 5)) & 0xff, // BNE
    ...setBits(0x03, 0xdd02),
    ...setBits(0x03, 0xdd00), // VIC bank 0
    ...poke(0, 0xd015),
    ...poke(picture.borderColor, 0xd020),
    ...poke(picture.backgroundColor, 0xd021),
    ...poke(picture.mode === "multicolor" ? 0x18 : 0x08, 0xd016),
    ...poke(((SCREEN_ADDRESS / 0x400) << 4) | 0x08, 0xd018),
    ...poke(0x3b, 0xd011),
  ];
  const stop = LOAD_ADDRESS + BASIC_STUB.length + code.length;
  code.push(0x4c, ...word(stop)); // JMP to itself

  const prg = new Uint8Array(2 + BITMAP_ADDRESS + picture.bitmapData.length - LOAD_ADDRESS);
  const place = (bytes: ArrayLike<number>, address: number): void => prg.set(bytes, 2 + address - LOAD_ADDRESS);
  prg.set(word(LOAD_ADDRESS));
  place([...BASIC_STUB, ...code], LOAD_ADDRESS);
  place(picture.screenRam, SCREEN_ADDRESS);
  place(picture.colorRam, COLOR_SOURCE);
  place(picture.bitmapData, BITMAP_ADDRESS);
  return prg;
}
