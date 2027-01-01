// A drawing as a 40x25 text screen: per cell the character of the ROM set (upper case and graphics) and the colour
// with the smallest perceptual error, all cells on one background colour.
import { getChargenGlyphs } from "../chargen.js";
import { spaces, targetPicture, type Rgb } from "../vicConvert.js";

export interface PetsciiScreen {
  /** 1000 screen codes. */
  readonly screen: Uint8Array;
  /** 1000 colour RAM values. */
  readonly colors: Uint8Array;
  readonly backgroundColor: number;
  /** One colour index per pixel of the 320x200 screen. */
  readonly pixels: Uint8Array;
}

/**
 * `rgba` is a 320x200 picture. The error of a glyph in colour f on background b is the sum of what colour f costs on
 * its set pixels and colour b on the others, so the sums of the set pixels per glyph and colour decide every choice.
 */
export function convertPetscii(
  rgba: Uint8Array, palette: readonly Rgb[], reference: readonly Rgb[], options: { fill: number; background?: number },
): PetsciiScreen {
  const target = targetPicture(320, 200, rgba, palette, reference, options.fill);
  const lab = spaces(palette).lab;
  const glyphs = new Uint8Array(256 * 64);
  for (const glyph of getChargenGlyphs()) {
    glyph.bitmap.forEach((bits, y) => {
      for (let x = 0; x < 8; x += 1) glyphs[glyph.screenCode * 64 + y * 8 + x] = (bits >> (7 - x)) & 1;
    });
  }
  const set: number[][] = Array.from({ length: 256 }, (_, g) => Array.from({ length: 64 }, (__, i) => i).filter((i) => glyphs[g * 64 + i]));
  const backgrounds = options.background === undefined ? Array.from({ length: 16 }, (_, c) => c) : [options.background];
  const totals = backgrounds.map(() => 0);
  const choices = backgrounds.map(() => new Uint16Array(1000));
  const errors = new Float64Array(64 * 16);
  const total = new Float64Array(16);
  const sums = new Float64Array(16);
  for (let cell = 0; cell < 1000; cell += 1) {
    total.fill(0);
    for (let i = 0; i < 64; i += 1) {
      const p = (Math.floor(cell / 40) * 8 + (i >> 3)) * 320 + (cell % 40) * 8 + (i & 7);
      for (let c = 0; c < 16; c += 1) {
        const error = Math.sqrt((target.lab[p * 3]! - lab[c * 3]!) ** 2 + (target.lab[p * 3 + 1]! - lab[c * 3 + 1]!) ** 2 + (target.lab[p * 3 + 2]! - lab[c * 3 + 2]!) ** 2);
        errors[i * 16 + c] = error;
        total[c]! += error;
      }
    }
    const least = backgrounds.map(() => Infinity);
    for (let g = 0; g < 256; g += 1) {
      sums.fill(0);
      for (const i of set[g]!) for (let c = 0; c < 16; c += 1) sums[c]! += errors[i * 16 + c]!;
      backgrounds.forEach((background, b) => {
        let ink = 0;
        for (let c = 1; c < 16; c += 1) if (sums[c]! < sums[ink]!) ink = c;
        const cost = total[background]! - sums[background]! + sums[ink]!;
        // Of equal glyphs the first stays: the space before the block in the background colour.
        if (cost < least[b]! - 1e-9 || (g === 32 && cost <= least[b]! + 1e-9)) {
          least[b] = cost;
          choices[b]![cell] = (g << 4) | ink;
        }
      });
    }
    least.forEach((cost, b) => { totals[b]! += cost; });
  }
  const best = totals.indexOf(Math.min(...totals));
  const backgroundColor = backgrounds[best]!;
  const screen = new Uint8Array(1000);
  const colors = new Uint8Array(1000);
  const pixels = new Uint8Array(320 * 200);
  choices[best]!.forEach((choice, cell) => {
    const g = choice >> 4;
    screen[cell] = g;
    colors[cell] = choice & 15;
    for (let i = 0; i < 64; i += 1) {
      pixels[(Math.floor(cell / 40) * 8 + (i >> 3)) * 320 + (cell % 40) * 8 + (i & 7)] = glyphs[g * 64 + i] ? choice & 15 : backgroundColor;
    }
  });
  return { screen, colors, backgroundColor, pixels };
}

/** 10 SYS2061, then code that copies screen and colour RAM, sets the colours and stays, so that READY does not write over the picture. */
export function buildPetsciiPrg(picture: PetsciiScreen, borderColor: number): Uint8Array {
  const word = (value: number): [number, number] => [value & 0xff, value >> 8];
  const poke = (value: number, address: number): number[] => [0xa9, value, 0x8d, ...word(address)];
  const data = 0x0900;
  const copy = [0, 250, 500, 750].flatMap((at) => [
    0xbd, ...word(data + at), 0x9d, ...word(0x0400 + at),
    0xbd, ...word(data + 1000 + at), 0x9d, ...word(0xd800 + at),
  ]);
  const code = [
    0x78, 0xa2, 0x00, // SEI, LDX #0
    ...copy,
    0xe8, 0xe0, 0xfa, 0xd0, (256 - (copy.length + 5)) & 0xff, // INX, CPX #250, BNE
    ...poke(0, 0xd015), ...poke(borderColor, 0xd020), ...poke(picture.backgroundColor, 0xd021),
    ...poke(0x15, 0xd018), ...poke(0xc8, 0xd016), ...poke(0x1b, 0xd011),
  ];
  const start = 0x0801;
  const stub = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];
  code.push(0x4c, ...word(start + stub.length + code.length));
  const prg = new Uint8Array(2 + data + 2000 - start);
  prg.set(word(start));
  prg.set([...stub, ...code], 2);
  prg.set(picture.screen, 2 + data - start);
  prg.set(picture.colors, 2 + data + 1000 - start);
  return prg;
}
