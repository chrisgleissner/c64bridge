// Cartridge images and a probe program that report which Ultimate devices answer in the I/O areas ($DE00-$DFFF), and the
// expectation that data/ultimate/hardware.md "I/O area" states for each cartridge class (ULT-069 to ULT-078).
import { BASIC_STUB } from './device.mjs';

export const OUT = 0x0200, FLAG = 0x02ff;

const ACIA_BASES = [0xde00, 0xdf00, 0xdf80];
const hex = (n) => n.toString(16);

/** Probe code (no origin, no stub): stores its results at OUT, then the flag $A5 at FLAG. */
export function probeCode() {
  const acia = ACIA_BASES.map((b, i) => ` lda #$1e
 sta $${hex(b + 3)}
 lda $${hex(b + 3)}
 sta $${hex(OUT + 2 * i)}
 lda #$0e
 sta $${hex(b + 3)}
 lda $${hex(b + 3)}
 sta $${hex(OUT + 2 * i + 1)}`).join('\n');
  const count = (addr, value, dst, n, tag) => ` lda #0
 sta $${hex(dst)}
 ldx #${n}
${tag}: lda $${hex(addr)}
 cmp #$${hex(value)}
 bne ${tag}n
 inc $${hex(dst)}
${tag}n: dex
 bne ${tag}`;
  return `${acia}
 lda #$55
 sta $df02
 lda $df02
 sta $${hex(OUT + 8)}
 lda #$aa
 sta $df02
 lda $df02
 sta $${hex(OUT + 9)}
 lda #0
 sta $df02
 ldx #0
rr: lda $df0b,x
 sta $${hex(OUT + 0x10)},x
 inx
 cpx #13
 bne rr
 lda #$55
 sta $df0c
 sta $df0d
 sta $df0e
 sta $df0f
 ldx #0
re: lda $df0c,x
 sta $${hex(OUT + 0x40)},x
 inx
 cpx #4
 bne re
${count(0xde1d, 0xc9, OUT + 0x20, 16, 'u1')}
${count(0xdf1d, 0xc9, OUT + 0x21, 16, 'u2')}
${count(0xdffd, 0xc9, OUT + 0x22, 16, 'u3')}
${count(0xdf21, 0x10, OUT + 0x30, 64, 's1')}
${count(0xdf23, 0x10, OUT + 0x31, 64, 's2')}
 lda #0
 sta $${hex(OUT + 0x32)}
 ldx #64
s3: lda $df20
 bne s3n
 inc $${hex(OUT + 0x32)}
s3n: dex
 bne s3
 lda #$a5
 sta $${hex(FLAG)}`;
}

/** PRG: BASIC stub, probe, loop. */
export const probePrg = () => `${BASIC_STUB}
start: sei
 lda #0
 sta $${hex(FLAG)}
${probeCode()}
hold: jmp hold
`;

/** ROML cartridge body at $8000: CBM80 header, cold start = probe, loop. */
export const probeRoml = () => `* = $8000
 .word cold, cold
 .byte $c3, $c2, $cd, $38, $30
cold: sei
 cld
 lda #0
 sta $${hex(FLAG)}
${probeCode()}
hold: jmp hold
`;

/** Ultimax ROMH body at $E000 with the vectors at $FFFA (EasyFlash starts in Ultimax mode). */
export const probeRomh = () => `* = $e000
cold: sei
 cld
 ldx #$ff
 txs
 lda #0
 sta $${hex(FLAG)}
${probeCode()}
hold: jmp hold
* = $fffa
 .word cold, cold, cold
`;

/** CRT file bytes: header, then CHIP packets { bank, load, data }. */
export function crtFile({ type, subtype = 0, exrom = 0, game = 1, chips, name = 'KC PROBE', magic = 'C64 CARTRIDGE   ' }) {
  const h = Buffer.alloc(0x40);
  h.write(magic, 0, 'latin1');
  h.writeUInt32BE(0x40, 0x10);
  h.writeUInt16BE(0x0100, 0x14);
  h.writeUInt16BE(type, 0x16);
  h[0x18] = exrom;
  h[0x19] = game;
  h[0x1a] = subtype;
  h.write(name, 0x20, 'latin1');
  const parts = chips.map((c) => {
    const p = Buffer.alloc(0x10);
    p.write('CHIP', 0, 'latin1');
    p.writeUInt32BE(0x10 + c.data.length, 4);
    p.writeUInt16BE(0, 8);
    p.writeUInt16BE(c.bank, 0x0a);
    p.writeUInt16BE(c.load, 0x0c);
    p.writeUInt16BE(c.data.length, 0x0e);
    return Buffer.concat([p, Buffer.from(c.data)]);
  });
  return Buffer.concat([h, ...parts]);
}

const pad = (code, size, fill = 0xff) => { const b = Buffer.alloc(size, fill); Buffer.from(code).copy(b); return b; };

/**
 * Cartridge classes: CRT hardware type, subtype, the chip layout and the served expectation. `prohibit` names what the
 * served table (hardware.md) switches off; `uci` is where the UCI is forced on.
 */
export const CLASSES = {
  normal: { label: 'normal 8 KB cartridge (no prohibit)', type: 0, rows: ['ULT-069'], prohibit: [], uci: null },
  dexx: { label: 'Ocean type 1 (PROHIBIT_DEXX)', type: 5, rows: ['ULT-070'], prohibit: ['aciaDE'], uci: null },
  dfxx: { label: 'Super Games (PROHIBIT_DFXX)', type: 8, rows: ['ULT-071'], prohibit: ['aciaDF', 'reu', 'uciDF', 'sampler'], uci: null },
  io: { label: 'Epyx Fastload (PROHIBIT_IO)', type: 10, rows: ['ULT-072'], prohibit: ['aciaDE', 'aciaDF', 'reu', 'uciDF', 'sampler'], uci: null },
  ef1: { label: 'EasyFlash subtype 1', type: 32, subtype: 1, rows: ['ULT-073'], prohibit: ['aciaDE', 'aciaDF', 'uciDF', 'sampler'], uci: 'uciDE' },
  efOther: { label: 'EasyFlash subtype 0', type: 32, subtype: 0, rows: ['ULT-074'], prohibit: ['aciaDE', 'aciaDF', 'reu', 'uciDF', 'sampler'], uci: 'uciDE' },
  fc3s1: { label: 'Final Cartridge III subtype 1', type: 3, subtype: 1, rows: ['ULT-075'], prohibit: ['aciaDE', 'aciaDF', 'sampler'], uci: null },
  c128s1: { label: 'C128 std-IO subtype 1', magic: 'C128 CARTRIDGE  ', type: 1, subtype: 1, rows: ['ULT-075'], prohibit: ['aciaDE', 'aciaDF', 'sampler'], uci: 'uciDF' },
  c128s2: { label: 'C128 std-IO subtype 2', magic: 'C128 CARTRIDGE  ', type: 1, subtype: 2, rows: ['ULT-076'], prohibit: ['aciaDF', 'sampler'], uci: 'uciDF' },
};

/** The image of a class: assembled code via `assemble` (returns { prg }) placed as the class needs. */
export async function classImage(cls, assemble) {
  const raw = async (src) => Buffer.from((await assemble(src)).prg).subarray(2);
  if (cls === 'ef1' || cls === 'efOther') {
    const romh = await padRomh(assemble);
    return crtFile({ ...CLASSES[cls], exrom: 1, game: 0, chips: [{ bank: 0, load: 0x8000, data: Buffer.alloc(0x2000, 0xff) }, { bank: 0, load: 0xa000, data: romh }] });
  }
  const code = pad(await raw(probeRoml()), 0x2000);
  const c = CLASSES[cls];
  if (cls === 'dfxx' || cls === 'fc3s1') {
    // 16 KB banks at $8000 (Super Games: 4 banks, Final Cartridge III: 4 banks); each holds the probe in its first 8 KB.
    const data = Buffer.concat([code, Buffer.alloc(0x2000, 0xff)]);
    return crtFile({ ...c, exrom: 0, game: 0, chips: [0, 1, 2, 3].map((bank) => ({ bank, load: 0x8000, data })) });
  }
  if (cls === 'c128s1' || cls === 'c128s2') return crtFile({ ...c, exrom: 0, game: 1, chips: [{ bank: 0, load: 0x8000, data: code }] });
  if (cls === 'io') return crtFile({ ...c, exrom: 0, game: 1, chips: [{ bank: 0, load: 0x8000, data: code }] });
  if (cls === 'dexx') return crtFile({ ...c, exrom: 0, game: 1, chips: [0, 1].map((bank) => ({ bank, load: 0x8000, data: code })) });
  return crtFile({ ...c, exrom: 0, game: 1, chips: [{ bank: 0, load: 0x8000, data: code }] });
}

/** The ROMH image: code at the start of the 8 KB, vectors at offset $1FFA. */
async function padRomh(assemble) {
  const prg = Buffer.from((await assemble(probeRomh())).prg);
  // The assembler writes one block from $E000 to $FFFB; its first two bytes are the load address.
  const out = Buffer.alloc(0x2000, 0xff);
  prg.subarray(2).copy(out, 0, 0, Math.min(prg.length - 2, 0x2000));
  return out;
}

/**
 * What the probe must show for `aciaBase` (0xDE00, 0xDF00, 0xDF80, or null for Off) under class `cls` (null: a PRG) with
 * REU, sampler and UCI switched on in the configuration. `uciSetting` is the Command Interface setting.
 */
export function expectedDevices(cls, aciaBase, { uciSetting = 'Enabled' } = {}) {
  const c = cls ? CLASSES[cls] : { prohibit: [], uci: null };
  const off = (k) => c.prohibit.includes(k);
  const acia = { 0xde00: !off('aciaDE'), 0xdf00: !off('aciaDF'), 0xdf80: true };
  return {
    aciaDE00: aciaBase === 0xde00 && acia[0xde00], aciaDF00: aciaBase === 0xdf00 && acia[0xdf00], aciaDF80: aciaBase === 0xdf80 && acia[0xdf80],
    reu: !off('reu'), sampler: !off('sampler'),
    uciDF1C: c.uci === 'uciDF' ? true : c.uci ? false : uciSetting === 'Enabled' && !off('uciDF'), uciDE1C: c.uci === 'uciDE',
  };
}

/** Decode the probe result bytes (a Buffer of $100 bytes from OUT) into the same device flags. */
export function decodeProbe(b) {
  const aciaAt = (i) => b[2 * i] === 0x1e && b[2 * i + 1] === 0x0e;
  return {
    aciaDE00: aciaAt(0), aciaDF00: aciaAt(1), aciaDF80: aciaAt(2),
    reu: b[8] === 0x55 && b[9] === 0xaa,
    sampler: b[0x30] === 64 && b[0x31] === 64 && b[0x32] === 64,
    uciDE1C: b[0x20] === 16, uciDF1C: b[0x21] === 16, uciDFFC: b[0x22] === 16,
    reuExtReads: [...b.subarray(0x10, 0x1d)], reuExtWriteBack: [...b.subarray(0x40, 0x44)],
  };
}
