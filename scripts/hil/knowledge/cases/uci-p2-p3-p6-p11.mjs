// UCI candidates of the pilot audit (pilot-uci.md) not covered by the other cases:
//   P2 (UCI-032): ECHO of 800 bytes, 40 times with PUSH_CMD $01 and 40 times with $81 (DMA), timed with CIA 2.
//   P3 (UCI-054): stuck interface after an abandoned READ_DIR of a directory with more than 100 entries (read only),
//      then the documented recovery ($02 until STATE < data-last, $04, $08) and IDENTIFY.
//   P6 (UCI-051, UCI-052): LOAD_CONFIG of an existing .cfg without a terminating $00 after an ECHO of 600 'A' (5 times),
//      and with $00 (5 times). The file sets an item to the value it already has, so nothing is effectuated.
//   P11 (UCI-204, UCI-206): SoftwareIEC OPEN "$" on channel 2, CHKIN, CLOSE: status bytes of OPEN and CHKIN.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from "../ftp.mjs";
import { UCI_ABORT_DONE, UCI_RECOVER, UCI_ROUTINE, UCI_ZP, ascii, commandBytes, parseSlot, uciProgram } from "../uci-asm.mjs";
import fs from "node:fs";
import path from "node:path";

const RUN = Date.now().toString(36).slice(-4);
// A directory with more than 100 entries per target; the bench U2's storage has none, so P3 does not run on u2.
const BIGDIR = { c64u: "/USB2/Printer", u64: "/USB2" };
const FRAMES_50 = ` ldx #50
fw1: lda $d012
 bne fw1
 lda $d011
 bmi fw1
fw2: lda $d012
 beq fw2
 dex
 bne fw1`;

// P2: the routine with the PUSH_CMD value taken from `ctrlv`.
const P2_ROUTINE = UCI_ROUTINE.replace("upush: lda #$01\n sta $df1c", "upush: lda ctrlv\n sta $df1c");
const N = 40;
const measure = (tag, ctrl, dst) => ` lda #$${ctrl.toString(16)}
 sta ctrlv
 lda #${N}
 sta loops
 lda #0
 sta $c7f8
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 lda #$11
 sta $dd0e
${tag}l: lda #<echo
 sta cmdptr
 lda #>echo
 sta cmdptr+1
 lda #<802
 sta cmdlen
 lda #>802
 sta cmdlen+1
 lda #$00
 sta outp
 lda #$c0
 sta outp+1
 jsr uci
 ldy #6
 lda $c006
 ora $c7f8
 sta $c7f8
 dec loops
 bne ${tag}l
 lda #0
 sta $dd0e
 lda $dd06
 sta $${(dst).toString(16)}
 lda $dd07
 sta $${(dst + 1).toString(16)}
 lda $dd04
 sta $${(dst + 2).toString(16)}
 lda $dd05
 sta $${(dst + 3).toString(16)}
 lda $c003
 sta $${(dst + 4).toString(16)}
 lda $c004
 sta $${(dst + 5).toString(16)}
 lda $c7f8
 sta $${(dst + 6).toString(16)}`;
const p2Program = `${BASIC_STUB}${UCI_ZP}
ctrlv = $c7fe
loops = $c7fd
start: sei
 lda #0
 sta $cfff
${FRAMES_50}
${UCI_RECOVER("rcv")}
${measure("a", 0x01, 0xc800)}
${measure("b", 0x81, 0xc808)}
${measure("c", 0x01, 0xc810)}
${measure("d", 0x81, 0xc818)}
 lda #$a5
 sta $cfff
uhang: jmp uhang
${P2_ROUTINE}
echo:
${commandBytes([0x01, 0xf0, ...Array.from({ length: 800 }, (_, i) => 0x41 + (i % 26))])}
`;

// P3 post code: manual READ_DIR, stop after the first block, record, recover, wait until the firmware has handled the
// ABORT (ABORT_P clear; without it IDENTIFY failed in 10 of 600 runs on U64 ea0ec543, 2026-12-04), IDENTIFY into slot $C780.
const p3Post = ` lda #$01
 sta $df1d
 lda #$14
 sta $df1d
 lda #$01
 sta $df1c
 ldy #0
 ldx #0
p3w: lda $df1c
 and #$30
 cmp #$10
 bne p3d
 dex
 bne p3w
 dey
 bne p3w
p3d: lda $df1c
 sta $c700
 ldx #0
p3r: lda $df1c
 bpl p3s
 lda $df1e
 inx
 bne p3r
p3s: stx $c701
 lda $df1c
 sta $c702
 ldx #0
 ldy #0
p3z: dex
 bne p3z
 dey
 bne p3z
 lda $df1c
 sta $c703
${UCI_RECOVER("p3c")}
 lda $df1c
 sta $c704
${UCI_ABORT_DONE("p3a")}
 lda $df1c
 sta $c706
 lda #<idcmd
 sta cmdptr
 lda #>idcmd
 sta cmdptr+1
 lda #2
 sta cmdlen
 lda #0
 sta cmdlen+1
 lda #$80
 sta outp
 lda #$c7
 sta outp+1
 jsr uci
 lda $df1c
 sta $c705
 jmp p3end
idcmd: .byte $01, $01
p3end:`;

export default {
  // UCI-054b is checked by uci-basics. UCI-206 (CHKIN block sizes and status bytes) is recorded in p11 but not checked.
  assertions: ["A:UCI-032", "A:UCI-054", "A:UCI-054c", "A:UCI-051", "A:UCI-052", "A:UCI-204"],
  // u2: UCI-032, UCI-052 and UCI-054c name the C64U (and U64); P2 is recorded, P3 needs a directory of the U2 with more
  // than 100 entries (none on the bench U2, so UCI-054 is not checked there), P6 checks UCI-051, P11 UCI-204.
  targets: ["u64", "c64u", "u2"],
  description: "UCI: DMA flag $81 against $01 for ECHO timing (P2), recovery from an abandoned READ_DIR (P3), LOAD_CONFIG without $00 (P6), SoftwareIEC OPEN/CHKIN status bytes (P11)",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const h = (b) => `$${b.toString(16).padStart(2, "0")}`;
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");

    // P2
    await ctx.runPrg(p2Program);
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 60000 });
    const t = await ctx.readmem(0xc800, 32);
    const dec = (o) => ({ cycles: (65535 - (t[o] | (t[o + 1] << 8))) * 65536 + (65535 - (t[o + 2] | (t[o + 3] << 8))), lastRespCount: t[o + 4] | (t[o + 5] << 8), timeout: t[o + 6] !== 0 });
    const p2 = { push01_a: dec(0), push81_b: dec(8), push01_c: dec(16), push81_d: dec(24) };
    for (const v of Object.values(p2)) v.cyclesPerEcho = Math.round(v.cycles / N);
    const m01 = (p2.push01_a.cycles + p2.push01_c.cycles) / 2, m81 = (p2.push81_b.cycles + p2.push81_d.cycles) / 2;
    p2.ratio81to01 = Number((m81 / m01).toFixed(4));
    ctx.observe("p2", p2);
    ctx.expect("p2", "UCI-032: $80 DMA is no speed-up: means differ by less than 5 %");
    if (ctx.target === "u2") ctx.notApplicable("UCI-032", "stated for the C64U 1.2.1; the U2 timings are recorded (p2)");
    else {
      ctx.check("P2 replies complete", Object.values(p2).filter((v) => typeof v === "object").every((v) => !v.timeout && v.lastRespCount === 802), JSON.stringify(p2), "UCI-032");
      ctx.check("PUSH_CMD $81 is no speed-up: ECHO time within 5 % of $01", Math.abs(p2.ratio81to01 - 1) < 0.05, `ratio ${p2.ratio81to01}`, "UCI-032");
    }

    // P3
    if (!BIGDIR[ctx.target]) {
      ctx.observe("p3", `not run: no directory with more than 100 entries is known on ${ctx.target}`);
      if (ctx.target === "u2") ctx.notApplicable("UCI-054c", "stated for the C64 Ultimate 1.2.1 only");
    } else {
      const dir = [...ascii(BIGDIR[ctx.target]), 0];
      await ctx.runPrg(uciProgram([[0x01, 0x11, ...dir], [0x01, 0x13]], { stub: BASIC_STUB, post: p3Post }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 30000 });
      const m3 = await ctx.readmem(0xc000, 0x800);
      const cd = parseSlot(m3.subarray(0, 128)), od = parseSlot(m3.subarray(128, 256)), id = parseSlot(m3.subarray(0x780, 0x800));
      const s = m3.subarray(0x700, 0x706);
      const p3 = { dir: BIGDIR[ctx.target], changeDir: cd.status, openDir: od.status, readDirFirstState: h(s[0]), firstBlockBytes: s[1], afterBlockState: h(s[2]), stuckStateAfterWait: h(s[3]), afterRecovery: h(s[4]), afterAbortHandled: h(m3[0x706]), identify: { resp: id.resp, status: id.status, timeout: id.timeout }, afterIdentify: h(s[5]) };
      ctx.observe("p3", p3);
      ctx.expect("p3", "UCI-054: after $02.., $04, $08 and the wait for ABORT_P clear, STATE idle and ERROR clear; IDENTIFY returns ULTIMATE-II DOS V1.2");
      ctx.check("P3 stuck state reached", (s[3] & 0x30) === 0x30, p3.stuckStateAfterWait);
      // Recorded, not judged: on C64U 1.2.1 the documented sequence left STATE busy ($16) while the next command worked.
      ctx.check("P3 recovery: ERROR clear", (s[4] & 0x08) === 0, p3.afterRecovery, "UCI-054");
      // UCI-054c only on the C64U: a check and a notApplicable record for one ID in one run make the run an error.
      ctx.check("P3 IDENTIFY after recovery", id.resp === "ULTIMATE-II DOS V1.2", JSON.stringify(p3.identify), ctx.target === "c64u" ? ["UCI-054", "UCI-054c"] : ["UCI-054"]);
      if (ctx.target === "c64u") ctx.check("C64U: $DF1C $16 after the sequence, $00 after the next IDENTIFY", s[4] === 0x16 && s[5] === 0x00, `${p3.afterRecovery} -> ${p3.afterIdentify}`, "UCI-054c");
      else ctx.notApplicable("UCI-054c", "stated for the C64 Ultimate 1.2.1 only; the U64 values are recorded (p3)");
    }

    // P6
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    const cfgName = `x${RUN}.cfg`;
    const local = path.join(ctx.workDir, cfgName);
    fs.writeFileSync(local, "[C64 and Cartridge Settings]\r\nCommand Interface=Enabled\r\n");
    try {
      ftp(host, ["-T", local, `ftp://${host}/Temp/${SCRATCH_DIR}/${cfgName}`]);
      const fname = ascii(`/Temp/${SCRATCH_DIR}/${cfgName}`);
      const echo600 = [0x01, 0xf0, ...Array(600).fill(0x41)];
      const cmds = [];
      for (let i = 0; i < 5; i++) cmds.push(echo600, [0x04, 0x50, ...fname]);
      for (let i = 0; i < 5; i++) cmds.push([0x04, 0x50, ...fname, 0]);
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 60000 });
      const m6 = await ctx.readmem(0xc000, cmds.length * 128);
      const sl = (k) => parseSlot(m6.subarray(k * 128, k * 128 + 128));
      const unterminated = [1, 3, 5, 7, 9].map((k) => sl(k).status || `(no status) ${sl(k).resp}`);
      const terminated = [10, 11, 12, 13, 14].map((k) => sl(k).status || `(no status) ${JSON.stringify(sl(k).resp)}`);
      ctx.observe("p6", { file: `/Temp/${SCRATCH_DIR}/${cfgName}`, content: "[C64 and Cartridge Settings] Command Interface=Enabled", unterminated, terminated });
      ctx.expect("p6", "UCI-051/052: 88,CANNOT OPEN CONFIG FILE without $00 after stale bytes; 00,OK with $00");
      // uci.md states 5 of 5 for both, so every call is checked (review c5 finding 8): the stale ECHO bytes follow the
      // unterminated name in each call, so no call may open the file.
      ctx.check("LOAD_CONFIG: with $00 every call answers 00,OK; without $00 after stale bytes no call does", terminated.every((x) => x === "00,OK") && unterminated.every((x) => !x.startsWith("00")), JSON.stringify({ unterminated, terminated }), "UCI-051");
      if (ctx.target === "u2") ctx.notApplicable("UCI-052", "the 88 counts are stated for the C64U and the U64; the U2 statuses are recorded (p6)");
      else ctx.check("LOAD_CONFIG without $00 answers 88,CANNOT OPEN CONFIG FILE in every call", unterminated.every((x) => x.startsWith("88")), JSON.stringify(unterminated), "UCI-052");
    } finally {
      const left = removeScratch(host, "/Temp", [cfgName], leftover || []);
      ctx.check("cleanup", left.length === 0, `left: ${left.join(", ")}`);
      fs.rmSync(local, { force: true });
    }

    // P11
    await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const p11cmds = [[0x05, 0x13, 0x02, 0x00, 0x24], [0x05, 0x15, 0x02, 0x00], [0x05, 0x14, 0x02, 0x00]];
    await ctx.runPrg(uciProgram(p11cmds, { stub: BASIC_STUB }));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 30000 });
    const m11 = await ctx.readmem(0xc000, 3 * 128);
    const r11 = ["open $", "chkin", "close"].map((n, k) => { const x = parseSlot(m11.subarray(k * 128, k * 128 + 128)); return { cmd: n, statCount: x.statCount, statusHex: x.statusHex, status: x.status, respCount: x.respCount, blocks: x.blocks, respHead: x.respHex.slice(0, 40), timeout: x.timeout }; });
    ctx.observe("p11", r11);
    ctx.expect("p11", "UCI-204: OPEN has no status bytes; UCI-206: CHKIN first block 32 bytes, no status bytes, then $00 at the end of the continuation");
    ctx.check("SoftwareIEC OPEN returns no status bytes", r11[0].statCount === 0 && !r11[0].timeout, JSON.stringify(r11[0]), "UCI-204");
  },
};
