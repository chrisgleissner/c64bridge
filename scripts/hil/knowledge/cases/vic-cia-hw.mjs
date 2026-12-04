// VIC-II and CIA facts that test/knowledge/vicCiaVice.test.mjs checks on VICE, run on the device with the same programs
// (test/helpers/viceVicCiaPrograms.mjs; audit vic-io physical candidates 1, 2, 3 and the $DE00 part of 5):
//   VIC-033..036, VIC-099/100: unused register bits read 1, $D02F-$D03F read $FF, mirrors every $40, $D01E read clears,
//      $D019 latch; VIC-017..019: $D018 after CHR$(14)/CHR$(142);
//   VIC-045/046/037/001: cycles per frame over 50 frames and the highest raster line (video standard as configured);
//   VIC-034: $D01E read clears, $D01E/$D01F ignore writes;
//   CIA-020/043/055/054/048: ICR read-clear and mask writes (set, clear, bits written as 0 unchanged), one-shot stop, TOD hour latch;
//   $DE00 read 4096 times (open I/O 1 with no cartridge), histogram recorded.
// No configuration is changed.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import * as P from "../../../../test/helpers/viceVicCiaPrograms.mjs";

const FINISH = `
finish   lda #$a5
         sta $cfff
hang     jmp hang
`;
const withFinish = (src) => src.replace("start    sei\n", "start    sei\n         lda #0\n         sta $cfff\n") + FINISH;

// $DE00 histogram: 4096 reads, counts per value in $C400-$C5FF (16 bit, lo at $C400+v, hi at $C500+v).
const de00Program = `* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
start    sei
         lda #0
         sta $cfff
         ldx #0
clr      sta $c400,x
         sta $c500,x
         inx
         bne clr
         lda #16
         sta $fb
         ldy #0
rd       ldx $de00
         inc $c400,x
         bne nx
         inc $c500,x
nx       dey
         bne rd
         dec $fb
         bne rd
         jmp finish
`;

// VIC-034 write part and CIA-055 unchanged-bits part (review cycle 3, finding 2). Results at $C000:
//   $C000/$C001: $D01E/$D01F read after both were cleared by a read and then written with $FF, sprites off: $00 if the
//                write is ignored, $FF if the registers were writable.
//   $C002: CIA 1 ICR after $7F (clear all masks), $81 (set the timer A mask), $82 (set the timer B mask; bit 0 written as
//          0) and a timer A one-shot underflow: $81 when the timer A mask stayed set, $01 when the $82 write cleared it.
const writeAndMaskProgram = `* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
start    sei
         lda #0
         sta $d015
         lda $d01e
         lda $d01f
         lda #$ff
         sta $d01e
         sta $d01f
         lda $d01e
         sta $c000
         lda $d01f
         sta $c001
         lda #$7f
         sta $dc0d
         lda $dc0d
         lda #$81
         sta $dc0d
         lda #$82
         sta $dc0d
         lda #$10
         sta $dc04
         lda #0
         sta $dc05
         lda #$19
         sta $dc0e
         ldy #0
w1       ldx #0
w2       dex
         bne w2
         dey
         bne w1
         lda $dc0d
         sta $c002
         lda #$7f
         sta $dc0d
         lda $dc0d
         jmp finish
`;

export default {
  // Not listed: VIC-046 (old NTSC 6567R56A timing; the bench devices are PAL) and VIC-001 (CPU clock frequency; the
  // frame length is counted in CPU cycles, which does not measure the clock).
  assertions: ["A:VIC-033", "A:VIC-034", "A:VIC-035", "A:VIC-036", "A:VIC-099", "A:VIC-100", "A:VIC-017", "A:VIC-018", "A:VIC-019", "A:VIC-045", "A:VIC-037", "A:CIA-020", "A:CIA-043", "A:CIA-055", "A:CIA-054", "A:CIA-048", "A:VIC-010"],
  targets: ["u64", "c64u", "vice"],
  description: "VIC-II registers, $D018, frame length and raster range, CIA 1 ICR and TOD latch with the VICE experiment programs; $DE00 open-bus histogram",
  timeoutMs: 120000,
  async run(ctx) {
    const vice = JSON.parse(fs.readFileSync(path.join(REPO, "test/fixtures/knowledge/vic-io/vice-3.10-vic-cia.json"), "utf8"));
    const go = async (src, len) => {
      await ctx.runPrg(withFinish(src));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      return ctx.readmem(0xc000, len);
    };
    const h = (b) => `$${b.toString(16).padStart(2, "0")}`;

    // VIC registers
    const r = await go(P.vicRegistersProgram, P.vicRegistersResultLength);
    const maskFail = [];
    for (let i = 0; i < 0x40; i++) {
      const m = vice.vicRegisterUnusedMask[i];
      if (i === 0x12 || i === 0x19) continue;
      if ((r[i] & m) !== m) maskFail.push(`$D0${i.toString(16)}=${h(r[i])} mask ${h(m)}`);
    }
    const vic = {
      regs: Buffer.from(r.subarray(0, 0x40)).toString("hex"),
      unusedBitsNotOne: maskFail, d019: h(r[0x19]),
      d02f_d03f: [...r.subarray(0x2f, 0x40)].every((b) => b === 0xff) ? "all $FF" : Buffer.from(r.subarray(0x2f, 0x40)).toString("hex"),
      mirrors: { d060: h(r[0x40]), d0a0: h(r[0x41]), d3e0: h(r[0x42]), d020: h(r[0x20]), d361: h(r[0x43]), d021: h(r[0x21]) },
      d019NoSourceEnabled: h(r[0x50]), d01eFirst: h(r[0x51]), d01eSecond: h(r[0x52]), d019AfterEnable: h(r[0x53]), d019AfterAck: h(r[0x54]),
      d018: [r[0x60], r[0x61], r[0x62]].map(h),
    };
    ctx.observe("vicRegisters", vic);
    ctx.check("unused bits read 1 (VIC-033)", maskFail.length === 0, maskFail.join(", "));
    ctx.check("$D02F-$D03F read $FF (VIC-036)", vic.d02f_d03f === "all $FF", vic.d02f_d03f);
    ctx.check("mirrors every $40 (VIC-035)", r[0x40] === r[0x20] && r[0x41] === r[0x20] && r[0x42] === r[0x20] && r[0x43] === r[0x21], JSON.stringify(vic.mirrors));
    // VIC-034 has two parts: a read clears $D01E (this check) and a write is ignored (the write check below).
    ctx.check("$D01E read clears (VIC-034)", r[0x51] === 0x03 && r[0x52] === 0, `${h(r[0x51])} ${h(r[0x52])}`);
    // $D019: no source enabled reads $7x (unused bits 1), enabling a pending source sets bit 7, writing 1 clears latch and bit 7.
    ctx.check("$D019 latch, write 1 clears, bit 7 follows the enabled sources (VIC-099 VIC-100)", (r[0x50] & 0xf4) === 0x74 && (r[0x53] & 0x84) === 0x84 && (r[0x54] & 0x84) === 0, `${vic.d019NoSourceEnabled} ${vic.d019AfterEnable} ${vic.d019AfterAck}`);
    ctx.check("$D018 $15/$17/$15 (VIC-017..019)", r[0x60] === 0x15 && r[0x61] === 0x17 && r[0x62] === 0x15, vic.d018.join(" "), ["VIC-017", "VIC-018", "VIC-019"]);

    // Frame length
    const std = ctx.hw ? await ctx.configGet("U64 Specific Settings", "System Mode").catch(() => "unknown") : "vice default";
    const f = await go(P.frameProgram, P.frameResultLength);
    const elapsed = (s) => (0xffff - (f[s + 1] * 256 + f[s])) * 65536 + (0xffff - (f[s + 3] * 256 + f[s + 2]));
    const per = (elapsed(8) - elapsed(0)) / 50;
    const lines = 256 + f[16] + 1;
    ctx.observe("frame", { systemMode: std, cyclesPerFrame: per, highestRasterLine: 256 + f[16], linesPerFrame: lines });
    ctx.check("cycles per frame = 63 x 312 (PAL) or 65 x 263 (NTSC) (VIC-045)", Math.abs(per - 19656) < 1 || Math.abs(per - 17095) < 1, String(per));
    // The highest raster line is read with RST8 ($D011 bit 7) as bit 8 of the raster counter.
    ctx.check("highest raster line 311 (PAL) or 262 (NTSC), read with $D011 bit 7 as bit 8", (lines === 312 && Math.abs(per - 19656) < 1) || (lines === 263 && Math.abs(per - 17095) < 1), `${256 + f[16]}, ${per} cycles`, ["VIC-037", "VIC-045"]);

    // CIA
    const c = await go(P.ciaProgram, P.ciaResultLength);
    const cia = { icrNoMask: h(c[0]), icrSecond: h(c[1]), craAfterOneShot: h(c[2]), icrMask: h(c[3]), icrMaskSecond: h(c[4]), icrMaskRemoved: h(c[5]), todHours: h(c[8]), tenthsFrozen: h(c[9]), tenthsAfterRelease: h(c[10]), seconds: h(c[11]), dd00: h(c[12]) };
    ctx.observe("cia", cia);
    ctx.check("ICR read clears, bit 7 only with the mask bit set, $81 sets and $01 clears the mask (CIA-020 CIA-054 CIA-055)", c[0] === 1 && c[1] === 0 && c[3] === 0x81 && c[4] === 0 && c[5] === 1, JSON.stringify(cia));
    ctx.check("one-shot timer stops after the underflow (CIA-043)", (c[2] & 0x09) === 0x08, cia.craAfterOneShot);
    ctx.check("$DD00 bits 0-1 = %11 (VIC bank 0) after the KERNAL reset", (c[12] & 0x03) === 0x03, cia.dd00, "VIC-010");
    ctx.check("TOD hour latch (CIA-048)", c[8] === 1 && c[9] === 0 && c[10] >= 1 && c[10] <= 9 && c[11] === 3, JSON.stringify(cia));

    // $D01E/$D01F writes ignored (VIC-034), ICR mask bits written as 0 stay unchanged (CIA-055)
    const w = await go(writeAndMaskProgram, 3);
    const wm = { d01eAfterWriteFF: h(w[0]), d01fAfterWriteFF: h(w[1]), icrAfter81Then82: h(w[2]) };
    ctx.observe("writeAndMask", wm);
    ctx.check("$D01E/$D01F ignore a write of $FF (VIC-034)", w[0] === 0 && w[1] === 0, `${wm.d01eAfterWriteFF} ${wm.d01fAfterWriteFF}`);
    ctx.check("ICR mask: $82 sets bit 1 and leaves the timer A mask bit (written as 0) set (CIA-055)", w[2] === 0x81, wm.icrAfter81Then82);

    // $DE00
    const d = await go(de00Program, 0x600);
    const hist = {};
    for (let v = 0; v < 256; v++) { const n = d[0x400 + v] | (d[0x500 + v] << 8); if (n) hist[h(v)] = n; }
    const top = Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 8);
    ctx.observe("de00", { reads: 4096, distinctValues: Object.keys(hist).length, top });
  },
};
