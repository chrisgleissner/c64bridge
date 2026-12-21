/** What the VIC-II shows at the moment of the stop, and whether there is anything to show where it looks. */
import type { Finding } from "./findings.js";
import { hex2, hex4 } from "./flow.js";

export interface VicReport {
  readonly summary: string;
  readonly findings: readonly Finding[];
}

/** RAM at power-on holds runs of $00 and $FF with a few random bits; both also mean "nothing was put here". */
function untouched(bytes: Uint8Array): boolean {
  return bytes.filter((byte) => byte !== 0 && byte !== 0xff).length <= bytes.length * 0.03;
}

/** `ram` is the 64 KB of RAM; `io` the 4 KB at $D000 as the chips read. */
export function describeVic(io: Uint8Array, ram: Uint8Array): VicReport {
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
  if (!(d011 & 0x10)) parts.push("display off (DEN=0)");
  if (!bitmap && !charRom && untouched(ram.subarray(charset, charset + 0x800))) {
    findings.push({ kind: "vic_empty_charset", text: `The VIC reads characters from RAM at $${hex4(charset)} ($DD00 selects bank $${hex4(bank)}, $D018=$${hex2(d018)}), and no character data is there (only $00 and $FF). The character ROM is visible only in banks $0000 and $8000. It reads the screen from $${hex4(screen)}.` });
  }
  const written = ram.subarray(0x0400, 0x07e8);
  if (screen !== 0x0400 && untouched(ram.subarray(screen, screen + 1000)) && !untouched(written)) {
    findings.push({ kind: "vic_empty_screen", text: `The VIC shows the screen at $${hex4(screen)} ($DD00 bank $${hex4(bank)}, $D018=$${hex2(d018)}), which holds no text; $0400 does. Write to $${hex4(screen)} or select the bank and screen that the program fills.` });
  }
  const enabled = io[0x015]!;
  if (enabled) {
    const pointers = Array.from({ length: 8 }, (_, n) => n).filter((n) => enabled & (1 << n)).map((n) => ({ n, data: bank + ram[screen + 0x3f8 + n]! * 64 }));
    parts.push(`sprites ${pointers.map(({ n, data }) => `${n}:$${hex4(data)}`).join(" ")}`);
    const rom = (data: number) => (bank === 0 || bank === 0x8000) && (data & 0x3fff) >= 0x1000 && (data & 0x3fff) < 0x2000;
    const blank = pointers.filter(({ data }) => !rom(data) && ram.subarray(data, data + 63).every((byte) => byte === 0));
    const inRom = pointers.filter(({ data }) => rom(data));
    if (blank.length) findings.push({ kind: "vic_empty_sprite", text: `Sprite ${blank.map(({ n }) => n).join(", ")} is enabled, but its data at $${hex4(blank[0]!.data)} is all zero. The pointers are read from $${hex4(screen + 0x3f8)}.` });
    if (inRom.length) findings.push({ kind: "vic_sprite_in_rom", text: `Sprite ${inRom.map(({ n }) => n).join(", ")} points to $${hex4(inRom[0]!.data)}, where the VIC sees the character ROM and not RAM.` });
  }
  return { summary: `VIC: ${parts.join(", ")}`, findings };
}
