// VIC-II and CIA facts that test/knowledge/vicCiaVice.test.mjs checks on VICE, run on the device with the same programs
// (test/helpers/viceVicCiaPrograms.mjs; audit vic-io physical candidates 1, 2, 3 and the $DE00 part of 5):
//   VIC-033..036, VIC-099/100: unused register bits read 1, $D02F-$D03F read $FF, mirrors every $40, $D01E read clears,
//      $D019 latch; VIC-017..019: $D018 after CHR$(14)/CHR$(142);
//   VIC-045/046/037/001: cycles per frame over 50 frames and the highest raster line (video standard as configured);
//   CIA-020/043/055/054/048: ICR read-clear and mask writes, one-shot stop, TOD hour latch;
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
    ctx.check("unused bits read 1 (VIC-033)", maskFail.length === 0, maskFail.join(", "), "VIC-018");
    ctx.check("$D02F-$D03F read $FF (VIC-036)", vic.d02f_d03f === "all $FF", vic.d02f_d03f);
    ctx.check("mirrors (VIC-034)", r[0x40] === r[0x20] && r[0x41] === r[0x20] && r[0x42] === r[0x20] && r[0x43] === r[0x21], JSON.stringify(vic.mirrors), "VIC-035");
    ctx.check("$D01E read clears (VIC-099)", r[0x51] === 0x03 && r[0x52] === 0, `${h(r[0x51])} ${h(r[0x52])}`);
    ctx.check("$D019 latch (VIC-100)", (r[0x50] & 0xf4) === 0x74 && (r[0x53] & 0x84) === 0x84 && (r[0x54] & 0x84) === 0, `${vic.d019NoSourceEnabled} ${vic.d019AfterEnable} ${vic.d019AfterAck}`);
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
    ctx.check("ICR read clears, bit 7 with mask (CIA-020/043)", c[0] === 1 && c[1] === 0 && c[3] === 0x81 && c[4] === 0 && c[5] === 1, JSON.stringify(cia), "CIA-054");
    ctx.check("one-shot stops (CIA-055)", (c[2] & 0x09) === 0x08, cia.craAfterOneShot, "CIA-043");
    ctx.check("$DD00 bits 0-1 = %11 (VIC bank 0) after the KERNAL reset", (c[12] & 0x03) === 0x03, cia.dd00, "VIC-010");
    ctx.check("TOD hour latch (CIA-048)", c[8] === 1 && c[9] === 0 && c[10] >= 1 && c[10] <= 9 && c[11] === 3, JSON.stringify(cia));

    // $DE00
    const d = await go(de00Program, 0x600);
    const hist = {};
    for (let v = 0; v < 256; v++) { const n = d[0x400 + v] | (d[0x500 + v] << 8); if (n) hist[h(v)] = n; }
    const top = Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 8);
    ctx.observe("de00", { reads: 4096, distinctValues: Object.keys(hist).length, top });
  },
};
