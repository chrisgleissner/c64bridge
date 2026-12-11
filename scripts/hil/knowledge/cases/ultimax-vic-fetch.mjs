// VIC-II fetches in Ultimax cartridge mode on VICE (data/memory/memory-map.md; MEM-122): a 8 KB cartridge image with EXROM = 1 and
// GAME = 0 (Ultimax) holds code at $E000 (reset vector at $FFFC) and a solid character pattern at ROMH offset $1008 (VIC address
// $3008). The code fills the screen with character 1 and sets $D018 from $0FF0, so that the host selects what the VIC reads as the
// character set: $3000 (cartridge ROMH), $0800 (RAM, pattern $F0 written by the code) or $1000 (the character ROM in a normal
// configuration, glyph "A" for character 1). The video frame shows which pattern the top left character cell holds.
export const PATTERNS = { romh: [1, 1, 1, 1, 1, 1, 1, 1], ram: [1, 1, 1, 1, 0, 0, 0, 0] };
export const GLYPH_A = [0x18, 0x3c, 0x66, 0x7e, 0x66, 0x66, 0x66, 0x00];

/** The CRT file: header, one CHIP packet of 8 KB at $E000 (type 0, bank 0) with the code, the pattern and the vectors. */
export function cartridge(code, patternAt = 0x1008) {
  const rom = Buffer.alloc(0x2000, 0xff);
  Buffer.from(code).copy(rom, 0);
  Buffer.alloc(8, 0xff).copy(rom, patternAt);
  rom.writeUInt16LE(0xe000, 0x1ffc); // reset
  rom.writeUInt16LE(0xe000, 0x1ffa); // NMI
  rom.writeUInt16LE(0xe000, 0x1ffe); // IRQ
  const header = Buffer.alloc(0x40);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 0x10);
  header.writeUInt16BE(0x0100, 0x14);
  header.writeUInt16BE(0, 0x16); // generic cartridge
  header[0x18] = 1; // EXROM line inactive (high)
  header[0x19] = 0; // GAME line active (low): Ultimax
  header.write("ULTIMAX TEST", 0x20, "latin1");
  const chip = Buffer.alloc(0x10);
  chip.write("CHIP", 0, "latin1");
  chip.writeUInt32BE(0x10 + rom.length, 4);
  chip.writeUInt16BE(0, 8); // ROM
  chip.writeUInt16BE(0, 0xa); // bank 0
  chip.writeUInt16BE(0xe000, 0xc);
  chip.writeUInt16BE(rom.length, 0xe);
  return Buffer.concat([header, chip, rom]);
}

export const CODE_SRC = `* = $e000
reset: sei
 ldx #$ff
 txs
 cld
 lda #$00
 sta $d020
 sta $d021
 lda #$03
 sta $dd00
 ldx #7
cp: lda ram,x
 sta $0808,x
 dex
 bpl cp
 ldx #0
fl: lda #1
 sta $0400,x
 sta $0500,x
 sta $0600,x
 sta $06e8,x
 sta $d800,x
 sta $d900,x
 sta $da00,x
 sta $dae8,x
 inx
 bne fl
 lda #$1c
 sta $0ff0
 lda #$1b
 sta $d011
loop: lda $0ff0
 sta $d018
 jmp loop
ram: .byte $f0,$f0,$f0,$f0,$f0,$f0,$f0,$f0
`;

/** Rows of the top left character cell as 0/1 (1 = a pixel with the foreground colour 1) from a display frame. */
/** The first character column of the display starts 8 pixels right of the frame offsetX (measured with the RAM pattern $F0, whose first set pixel is the 9th). */
export const CELL_X = 8;
export function cell(d, x0 = CELL_X, y0 = 0) {
  const rows = [];
  for (let y = 0; y < 8; y++) {
    const row = [];
    for (let x = 0; x < 8; x++) row.push(d.pixels[(d.offsetY + y0 + y) * d.debugWidth + d.offsetX + x0 + x] === 1 ? 1 : 0);
    rows.push(row);
  }
  return rows;
}

const asBits = (rows) => rows.map((r) => r.reduce((a, b) => (a << 1) | b, 0));

/** Failures of the three frames: the cell for the ROMH and RAM character bases and the cell for the base $1000. */
export function fetchFailures({ romh, ram, rom1000 }) {
  const f = [];
  if (asBits(romh).some((b) => b !== 0xff)) f.push(`character base $3000: cell ${asBits(romh).map((b) => b.toString(16)).join(" ")}, expected the cartridge pattern ff x 8`);
  if (asBits(ram).some((b) => b !== 0xf0)) f.push(`character base $0800: cell ${asBits(ram).map((b) => b.toString(16)).join(" ")}, expected the RAM pattern f0 x 8`);
  if (asBits(rom1000).every((b, i) => b === GLYPH_A[i])) f.push("character base $1000 shows the glyph of the character ROM");
  return f;
}

export default {
  assertions: ["A:MEM-122"],
  targets: ["vice"],
  description: "Ultimax cartridge: the VIC reads character data from ROMH at $3000 and from RAM, and does not see the character ROM at $1000",
  timeoutMs: 120000,
  async run(ctx) {
    const { prg } = await ctx.assemble(CODE_SRC);
    await ctx.runCrt(cartridge(prg.subarray(2)));
    await ctx.sleep(3000);
    const frames = {};
    for (const [name, d018] of [["romh", 0x1c], ["ram", 0x12], ["rom1000", 0x14]]) {
      await ctx.writemem(0x0ff0, [d018]);
      await ctx.sleep(800);
      const d = await ctx.display();
      frames[name] = cell(d);
    }
    ctx.observe("cells", Object.fromEntries(Object.entries(frames).map(([k, v]) => [k, asBits(v).map((b) => b.toString(16))])));
    const f = fetchFailures(frames);
    ctx.check("in Ultimax mode the VIC reads character data from ROMH ($3000) and RAM ($0800) and not from the character ROM ($1000)", f.length === 0, f.join("; "), "MEM-122");
  },
};
