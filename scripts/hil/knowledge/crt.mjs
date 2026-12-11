// Minimal .crt files for the knowledge cases: header, CHIP packets and a probe program that copies the I/O registers
// $DE1B-$DE1F and $DF1B-$DF1F and 16 reads of $DE1D and $DF1D into RAM at $0800 (the only RAM an Ultimax cartridge sees).
import { assemble } from "./device.mjs";

export const RESULT = 0x0800;

/** .crt image: `chips` = [{ bank, load, data }]. `machine` 64 or 128 selects the header magic. */
export function buildCrt({ machine = 64, type, subtype = 0, exrom = 0, game = 1, chips, name = "probe" }) {
  const head = Buffer.alloc(0x40);
  head.write(machine === 128 ? "C128 CARTRIDGE  " : "C64 CARTRIDGE   ", 0, "latin1");
  head.writeUInt32BE(0x40, 0x10);
  head.writeUInt16BE(0x0100, 0x14);
  head.writeUInt16BE(type, 0x16);
  head[0x18] = exrom;
  head[0x19] = game;
  head[0x1a] = subtype;
  head.write(name, 0x20, "latin1");
  const packets = chips.map(({ bank = 0, load, data }) => {
    const p = Buffer.alloc(16 + data.length);
    p.write("CHIP", 0, "latin1");
    p.writeUInt32BE(16 + data.length, 4);
    p.writeUInt16BE(0, 8);
    p.writeUInt16BE(bank, 10);
    p.writeUInt16BE(load, 12);
    p.writeUInt16BE(data.length, 14);
    data.copy(p, 16);
    return p;
  });
  return Buffer.concat([head, ...packets]);
}

/** Probe code: stores at RESULT+$10 $DE1B-$DE1F, +$20 $DF1B-$DF1F, +$30 16 reads of $DE1D, +$40 16 reads of $DF1D, then $A5 at RESULT. */
export const probeBody = (result = RESULT) => ` sei
 cld
 ldx #$ff
 txs
 ldx #4
c1: lda $de1b,x
 sta $${(result + 0x10).toString(16)},x
 lda $df1b,x
 sta $${(result + 0x20).toString(16)},x
 dex
 bpl c1
 ldx #15
c2: lda $de1d
 sta $${(result + 0x30).toString(16)},x
 lda $df1d
 sta $${(result + 0x40).toString(16)},x
 dex
 bpl c2
 lda #$a5
 sta $${result.toString(16)}
hang: jmp hang
`;
export const probeSource = (origin, result = RESULT) => `* = $${origin.toString(16)}\n${probeBody(result)}`;

async function code(origin) {
  const { prg } = await assemble(probeSource(origin));
  return prg.subarray(2);
}

/** 8 KB ROML image with the CBM80 header; the probe starts at $8009. */
export async function romlImage() {
  const rom = Buffer.alloc(0x2000, 0xff);
  rom.set([0x09, 0x80, 0x09, 0x80, 0xc3, 0xc2, 0xcd, 0x38, 0x30], 0);
  rom.set(await code(0x8009), 9);
  return rom;
}

/** 8 KB ROMH image for Ultimax: the probe at its start and the three vectors pointing at it (the image is mapped at $E000). */
export async function romhImage(origin = 0xe000) {
  const rom = Buffer.alloc(0x2000, 0xff);
  rom.set(await code(origin), 0);
  for (const v of [0x1ffa, 0x1ffc, 0x1ffe]) rom.writeUInt16LE(origin, v);
  return rom;
}

/** Normal-layout cartridge: ROML chip at $8000 (EXROM 0, GAME 1). */
export async function normalCrt({ type, subtype = 0, machine = 64 }) {
  return buildCrt({ machine, type, subtype, chips: [{ load: 0x8000, data: await romlImage() }] });
}

/** EasyFlash layout (EXROM 1, GAME 0): ROML chip at $8000 and ROMH chip at $A000 of bank 0; start through the Ultimax vectors. */
export async function easyFlashCrt({ subtype = 0 }) {
  return buildCrt({ type: 32, subtype, exrom: 1, game: 0, chips: [{ load: 0x8000, data: Buffer.alloc(0x2000, 0xff) }, { load: 0xa000, data: await romhImage() }] });
}

/** What the probe stored: $DE1B-$DE1F, $DF1B-$DF1F, and whether 16 reads of $DE1D / $DF1D all returned $C9 or $49. */
export function parseProbe(mem) {
  if (mem[0] !== 0xa5) return { ran: false };
  const at = (o, n) => [...mem.subarray(o, o + n)];
  const on = (o) => at(o, 16).every((b) => (b & 0x7f) === 0x49);
  return { ran: true, de: at(0x10, 5), df: at(0x20, 5), deOn: on(0x30), dfOn: on(0x40), deSamples: at(0x30, 16), dfSamples: at(0x40, 16) };
}

/** PSID v2 file with an RTS init and play routine at $1000 and $1003 (the built-in SID player cartridge runs it). */
export function minimalSid() {
  const h = Buffer.alloc(0x7c);
  h.write("PSID", 0, "latin1");
  h.writeUInt16BE(2, 4);
  h.writeUInt16BE(0x7c, 6);
  h.writeUInt16BE(0, 8);
  h.writeUInt16BE(0x1000, 10);
  h.writeUInt16BE(0x1003, 12);
  h.writeUInt16BE(1, 14);
  h.writeUInt16BE(1, 16);
  h.write("kc probe", 0x16, "latin1");
  return Buffer.concat([h, Buffer.from([0x00, 0x10, 0x60, 0x00, 0x00, 0x60])]);
}
