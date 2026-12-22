/** What the VIC-II shows at the moment of the stop, and whether there is anything to show where it looks. */
import type { Finding } from "./findings.js";
import { hex2, hex4 } from "./flow.js";

export interface VicReport {
  readonly summary: string;
  readonly findings: readonly Finding[];
}

/**
 * RAM that nothing was written to: only zeros, or the pattern after power-on (VICE: four bytes $00, four bytes $FF,
 * shifted by two and inverted every 16 KB). A few bytes may differ, because VICE flips random bits in the pattern.
 */
function untouched(ram: Uint8Array, start: number, length: number): boolean {
  const bytes = ram.subarray(start, start + length);
  if (bytes.every((byte) => byte === 0)) return true;
  const high = bytes.filter((byte, index) => byte === ((start + index + 2) & 4 ? 0xff : 0)).length;
  const low = bytes.filter((byte, index) => byte === ((start + index + 2) & 4 ? 0 : 0xff)).length;
  return Math.max(high, low) >= length * 0.97;
}

const blank = (ram: Uint8Array, start: number, length: number): boolean => ram.subarray(start, start + length).every((byte) => byte === 0);

/**
 * `ram` is the 64 KB of RAM; `io` the 4 KB at $D000 as the chips read. `writes` says whether the program writes into a
 * range. Memory of zeros is also what a correct program leaves blank, so it is a finding only together with something
 * else that shows what the program expects there.
 */
export function describeVic(io: Uint8Array, ram: Uint8Array, writes: (start: number, end: number) => boolean = () => false): VicReport {
  const d011 = io[0x011]!;
  const d016 = io[0x016]!;
  const d018 = io[0x018]!;
  const bank = (3 - (io[0xd00]! & 3)) * 0x4000;
  const screen = bank + ((d018 >> 4) & 15) * 0x400;
  const bitmap = (d011 & 0x20) !== 0;
  const multicolour = (d016 & 0x10) !== 0;
  const extended = (d011 & 0x40) !== 0;
  const charset = bank + ((d018 >> 1) & 7) * 0x800;
  const picture = bank + ((d018 & 8) << 10);
  const charRom = (bank === 0 || bank === 0x8000) && (charset & 0x3fff) >= 0x1000 && (charset & 0x3fff) < 0x2000;
  const findings: Finding[] = [];
  const parts = [`bank $${hex4(bank)}`, `screen $${hex4(screen)}`];
  if (bitmap) parts.push(`bitmap $${hex4(picture)}`);
  else parts.push(charRom ? `characters from ROM ($${hex4(charset)})` : `characters $${hex4(charset)}`);
  if (multicolour) parts.push("multicolour");
  if (extended) parts.push("extended colour");
  if (extended && (bitmap || multicolour)) findings.push({ kind: "vic_mode_invalid", text: `ECM is set together with ${bitmap ? "BMM" : "MCM"} ($D011=$${hex2(d011)} $D016=$${hex2(d016)}): the VIC shows black.` });
  const display = (d011 & 0x10) !== 0;
  if (!display) parts.push("display off (DEN=0)");
  const characters = ram.subarray(screen, screen + 1000);
  // Blank characters are a mistake when the screen holds a text, and an empty background when it does not.
  if (display && !bitmap && !charRom && untouched(ram, charset, 0x800) && (!blank(ram, charset, 0x800) || (new Set(characters).size > 1 && !untouched(ram, screen, 1000)))) {
    findings.push({ kind: "vic_empty_charset", text: `The VIC reads characters from RAM at $${hex4(charset)} ($DD00 selects bank $${hex4(bank)}, $D018=$${hex2(d018)}), and no character data is there (all $00, or the pattern of RAM after power-on). The character ROM is visible only in banks $0000 and $8000. It reads the screen from $${hex4(screen)}.` });
  }
  // $0400 holds the text of the BASIC start in any case. Only a program that writes there and not to the shown screen has mixed them up.
  if (display && !bitmap && screen !== 0x0400 && untouched(ram, screen, 1000) && !untouched(ram, 0x0400, 1000) && writes(0x0400, 0x07e7) && !writes(screen, screen + 999)) {
    findings.push({ kind: "vic_empty_screen", text: `The VIC shows the screen at $${hex4(screen)} ($DD00 bank $${hex4(bank)}, $D018=$${hex2(d018)}), which holds no text; $0400 does. Write to $${hex4(screen)} or select the bank and screen that the program fills.` });
  }
  const enabled = io[0x015]!;
  if (enabled) {
    const pointers = Array.from({ length: 8 }, (_, n) => n).filter((n) => enabled & (1 << n)).map((n) => ({ n, data: bank + ram[screen + 0x3f8 + n]! * 64 }));
    parts.push(`sprites ${pointers.map(({ n, data }) => `${n}:$${hex4(data)} at ${io[n * 2]! + (io[0x10]! & (1 << n) ? 256 : 0)},${io[n * 2 + 1]!}`).join("; ")}`);
    const rom = (data: number) => (bank === 0 || bank === 0x8000) && (data & 0x3fff) >= 0x1000 && (data & 0x3fff) < 0x2000;
    const inPicture = (n: number) => {
      const x = io[n * 2]! + (io[0x10]! & (1 << n) ? 256 : 0);
      return display && x > 0 && x < 344 && io[n * 2 + 1]! >= 30 && io[n * 2 + 1]! < 250;
    };
    const empty = pointers.filter(({ n, data }) => !rom(data) && untouched(ram, data, 63) && inPicture(n));
    const inRom = pointers.filter(({ n, data }) => rom(data) && inPicture(n));
    if (empty.length) findings.push({ kind: "vic_empty_sprite", text: `Sprite ${empty.map(({ n }) => n).join(", ")} is enabled, but its data at $${hex4(empty[0]!.data)} holds no picture (all $00, or the pattern of RAM after power-on). The pointers are read from $${hex4(screen + 0x3f8)}.` });
    if (inRom.length) findings.push({ kind: "vic_sprite_in_rom", text: `Sprite ${inRom.map(({ n }) => n).join(", ")} points to $${hex4(inRom[0]!.data)}, where the VIC sees the character ROM and not RAM.` });
  }
  return { summary: `VIC: ${parts.join(", ")}`, findings };
}
