// LOAD_REU as the refill command of an audio ring (data/ultimate/streaming.md "Ring buffer", STRM-026, STRM-027, STRM-028,
// STRM-031, STRM-033): instance 2 reads a file in 64 KB slices from its current position, length 0 loads nothing, a range past
// 16 MB is cut, FILE_SEEK restarts the file, instance 1 stays free; the time of one slice and whether the C64 keeps executing
// during it; the palette commands 04 51 to 04 54 on firmware that has them and on firmware that does not.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftp, ftpList, ftpQuote, makeScratch, removeScratch } from "../ftp.mjs";
import { FRAMES_50, UCI_ABORT_DONE, UCI_RECOVER, ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SLICE = 0x10000;
export const FILE_BYTES = 3 * SLICE;
const PAL_HZ = 985248;
/** One cycle of the polling loop below: inc zp 5, bne taken 3, lda abs 4, and 2, cmp 2, beq taken 3. */
export const LOOP_CYCLES = 19;

/** File content: byte i is a function of i that differs in every 16-byte window. */
export const fileByte = (i) => (i * 7 + (i >> 8) * 3 + (i >> 16) * 11 + 5) & 255;
export const fileBytes = (from, n) => Buffer.from(Array.from({ length: n }, (_, k) => fileByte(from + k)));

const le32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const loadReu = (target, addr, len) => [target, 0x21, ...le32(addr), ...le32(len)];

/** The reu-DMA fetch of 16 bytes from REU `reu` to C64 `c64`. */
const fetch16 = (c64, reu) => ` lda #${c64 & 255}
 sta $df02
 lda #${c64 >> 8}
 sta $df03
 lda #${reu & 255}
 sta $df04
 lda #${(reu >> 8) & 255}
 sta $df05
 lda #${reu >> 16}
 sta $df06
 lda #16
 sta $df07
 lda #0
 sta $df08
 sta $df0a
 lda #$91
 sta $df01`;

/**
 * Cycles per loop iteration while the command interface is busy, relative to the same loop against a CIA one-shot timer of
 * known length. Equal loops give a ratio of 1; cycles taken from the C64 (a halt) raise the ratio. Exported for the unit test.
 */
export function haltRatio({ busyIterations, busyCycles, calIterations, calCycles }) {
  if (!(busyIterations > 0) || !(calIterations > 0)) return NaN;
  return (busyCycles / busyIterations) / (calCycles / calIterations);
}

/**
 * True when the loop speed during the command equals the reference speed within the counting error: each loop count is exact
 * to one iteration, so the ratio is exact to 1/busyIterations + 1/calIterations. A halt of the C64 raises the ratio far beyond it.
 */
export function haltWithinQuantisation(t) {
  const r = haltRatio(t);
  return t.calIterations > 500 && t.busyIterations > 100 && Math.abs(r - 1) <= 1 / t.busyIterations + 1 / t.calIterations;
}

/** The assembler of the timing step: command bytes pushed by hand, polling loop, timer values stored at $CF00. */
export function measureCode(cmd) {
  return ` lda $d011
 and #$ef
 sta $d011
${FRAMES_50.replace(/fw1/g, "mf1").replace(/fw2/g, "mf2")}
 lda #0
 sta $dd0e
 sta $dd0f
 sta $10
 sta $11
 lda #<20000
 sta $dd04
 lda #>20000
 sta $dd05
 lda #$19
 sta $dd0e
cal: inc $10
 bne cal1
 inc $11
cal1: lda $dd0e
 and #$01
 cmp #$01
 beq cal
 lda $10
 sta $cf04
 lda $11
 sta $cf05
 lda #0
 sta $10
 sta $11
 ldx #0
mpush: lda mcmd,x
 sta $df1d
 inx
 cpx #${cmd.length}
 bne mpush
 lda #0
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
 lda #$01
 sta $df1c
mloop: inc $10
 bne m1
 inc $11
m1: lda $df1c
 and #$30
 cmp #$10
 beq mloop
 lda #0
 sta $dd0e
 lda $dd06
 sta $cf00
 lda $dd07
 sta $cf01
 lda $dd04
 sta $cf02
 lda $dd05
 sta $cf03
 lda $10
 sta $cf06
 lda $11
 sta $cf07
 lda $d011
 ora #$10
 sta $d011
${UCI_RECOVER("mr")}
${UCI_ABORT_DONE("mw")}
 jmp mend
mcmd:
 .byte ${cmd.map((b) => `$${b.toString(16).padStart(2, "0")}`).join(", ")}
mend:`;
}

/** The assembler of the in-flight step: a command is pushed, a second push follows while STATE is busy; $DF1C is stored at $CF10 (before) and $CF11 (after the second push), $CF12 at the end. */
export function concurrentCode(cmd) {
  return ` ldx #0
cpush: lda ccmd,x
 sta $df1d
 inx
 cpx #${cmd.length}
 bne cpush
 lda #$01
 sta $df1c
 lda #$02
 sta $df1d
 lda #$03
 sta $df1d
 lda $df1c
 sta $cf10
 lda #$01
 sta $df1c
 lda $df1c
 sta $cf11
cwait: lda $df1c
 and #$30
 cmp #$10
 beq cwait
 lda $df1c
 sta $cf12
${UCI_RECOVER("cr")}
${UCI_ABORT_DONE("cw")}
 jmp cend
ccmd:
 .byte ${cmd.map((b) => `$${b.toString(16).padStart(2, "0")}`).join(", ")}
cend:`;
}

/** Decode the bytes at $CF00: timer B (hi, lo), timer A (hi, lo) read as TB lo/hi order of the routine; calibration and busy loop counts. */
export function parseTiming(b) {
  const tb = b[0] | (b[1] << 8), ta = b[2] | (b[3] << 8);
  return { busyCycles: (65535 - tb) * 65536 + (65535 - ta), calIterations: b[4] | (b[5] << 8), busyIterations: b[6] | (b[7] << 8), calCycles: 20001 };
}

export default {
  assertions: ["A:STRM-026", "A:STRM-027", "A:STRM-028", "A:STRM-031", "A:STRM-033"],
  targets: ["u64", "c64u", "u2"],
  description: "LOAD_REU as the refill command: instance 2 slices, position, length 0, truncation, seek, instance 1, time and C64 execution during a slice, palette commands 04 51-54",
  timeoutMs: 300_000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    await ctx.configSet("C64 and Cartridge Settings", "RAM Expansion Unit", "Enabled");
    await ctx.configSet("C64 and Cartridge Settings", "REU Size", "16 MB");
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder (precondition)", leftover, "cannot create /Temp scratch folder");
    if (!leftover) return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kc3-reload-"));
    const local = path.join(tmp, "s.bin"), small = path.join(tmp, "p.bin");
    fs.writeFileSync(local, fileBytes(0, FILE_BYTES));
    fs.writeFileSync(small, fileBytes(1000, 64));
    const dir = `/Temp/${SCRATCH_DIR}`;
    const up = (f, n) => ftp(host, ["-T", f, `ftp://${host}${dir}/${n}`], { allowFail: true }) !== null;
    ctx.check("test files stored (precondition)", up(local, "s.bin") && up(small, "p.bin"), "FTP upload failed");
    const name = (n) => [...ascii(`${dir}/${n}`), 0];
    try {
      // Commands: slot k holds the reply of command k.
      const cmds = [
        ["close leftover 2", [0x02, 0x03]], ["close leftover 1", [0x01, 0x03]],
        ["open 2 s.bin", [0x02, 0x02, 0x01, ...name("s.bin")]],
        ["open 1 p.bin", [0x01, 0x02, 0x01, ...name("p.bin")]],
        ["LOAD_REU 2 slice 1 to $000000", loadReu(0x02, 0x000000, SLICE)],
        ["LOAD_REU 2 length 0 at $0A0000", loadReu(0x02, 0x0a0000, 0)],
        ["LOAD_REU 2 slice 2 to $010000", loadReu(0x02, 0x010000, SLICE)],
        ["LOAD_REU 1 to $0B0000 (64 bytes)", loadReu(0x01, 0x0b0000, 64)],
        ["FILE_SEEK 2 to 0", [0x02, 0x06, ...le32(0)]],
        ["LOAD_REU 2 to $0C0000 (16)", loadReu(0x02, 0x0c0000, 16)],
        ["LOAD_REU 2 to $FFFFF0 (256)", loadReu(0x02, 0xfffff0, 256)],
        ["FILE_SEEK 2 to 65536", [0x02, 0x06, ...le32(SLICE)]],
        ["LOAD_REU 2 to $0D0000 (16)", loadReu(0x02, 0x0d0000, 16)],
        ["close 2", [0x02, 0x03]], ["close 1", [0x01, 0x03]],
        ["palette 04 51", [0x04, 0x51]],
        ["palette 04 52", [0x04, 0x52, ...new Array(48).fill(0)]],
        ["palette 04 53", [0x04, 0x53, 0x00, 0x00, 0x00, 0x00]],
        ["palette 04 54", [0x04, 0x54]],
      ];
      // Fetch the REU regions after the commands. The two palette-changing commands run only where 04 51 answered a palette.
      const fetches = [[0x000000, 0xca00], [0x00fff0, 0xca10], [0x010000, 0xca20], [0x0a0000, 0xca30], [0x0b0000, 0xca40], [0x0c0000, 0xca50], [0xfffff0, 0xca70], [0x0d0000, 0xca80]];
      const pre = fetches.map(([, c64]) => ` lda #$ee\n ldy #15\nz${c64.toString(16)}: sta $${c64.toString(16)},y\n dey\n bpl z${c64.toString(16)}`).join("\n");
      // Sentinel for the length-0 step: stash 16 bytes of $ee to REU $0A0000, then clear the C64 buffer so a fetch that moved nothing shows 0.
      const sentinel = `${fetch16(0xca30, 0x0a0000).replace("$91", "$90")}\n lda #0\n ldy #15\nzs: sta $ca30,y\n dey\n bpl zs`;
      const post = fetches.map(([reu, c64]) => fetch16(c64, reu)).join("\n");
      // The palette commands change nothing on a U2 (unknown command); on the Ultimate 64 family only 04 51 is sent (read only).
      const send = ctx.target === "u2" ? cmds : cmds.filter(([l]) => !/04 5[234]/.test(l));
      if (send.length * 128 > 0xa00) throw new Error("command slots overlap the fetch area at $CA00");
      await ctx.runPrg(uciProgram(send.map((c) => c[1]), { stub: BASIC_STUB, pre: `${pre}\n${sentinel}`, post }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 60000 });
      const mem = await ctx.readmem(0xc000, send.length * 128);
      const slots = Object.fromEntries(send.map(([label], k) => [label, parseSlot(mem.subarray(k * 128, k * 128 + 128))]));
      const reg = Buffer.from(await ctx.readmem(0xca00, 0x90));
      const at = (c64) => reg.subarray(c64 - 0xca00, c64 - 0xca00 + 16);
      ctx.observe("status", Object.fromEntries(Object.entries(slots).map(([k, s]) => [k, `${s.status} ${s.resp.trim()}`.trim()])));
      const text = (l) => `${slots[l]?.status ?? ""}${slots[l]?.resp ?? ""}`;
      const eq = (c64, from) => at(c64).equals(fileBytes(from, 16));
      const open2 = slots["open 2 s.bin"], open1 = slots["open 1 p.bin"];
      // STRM-026: LOAD_REU `02 21 addr len` with length $10000 moves one 64 KB slice
      ctx.check("STRM-026 both instances open a file at once (instance 1 stays free), LOAD_REU on instance 2 with length $10000 loads a 64 KB slice into the REU (first and last bytes of the slice match the file)",
        /^00/.test(open2.status) && /^00/.test(open1.status) && /\$010000 BYTES LOADED TO REU \$000000/.test(text("LOAD_REU 2 slice 1 to $000000")) && eq(0xca00, 0) && eq(0xca10, SLICE - 16),
        `${text("open 2 s.bin")} | ${text("open 1 p.bin")} | ${text("LOAD_REU 2 slice 1 to $000000")}; first ${eq(0xca00, 0)}, last ${eq(0xca10, SLICE - 16)}`, "STRM-026");
      // STRM-027: no seek (the second slice continues), length 0 loads 0 bytes, truncation, FILE_SEEK
      const zero = text("LOAD_REU 2 length 0 at $0A0000");
      const trunc = text("LOAD_REU 2 to $FFFFF0 (256)");
      ctx.check("STRM-027 the second LOAD_REU continues at the file position (no seek: slice 2 holds bytes from 65536), length 0 loads 0 bytes and moves nothing", /\$000000 BYTES LOADED/.test(zero) && eq(0xca20, SLICE) && at(0xca30).every((b) => b === 0xee),
        `${zero}; slice 2 start ${eq(0xca20, SLICE)}; length-0 target untouched ${at(0xca30).every((b) => b === 0xee)}`, "STRM-027");
      ctx.check("STRM-027 FILE_SEEK 02 06 <pos> restarts the reading: after seek 0 the next LOAD_REU holds bytes 0..15, after seek 65536 bytes 65536..", eq(0xca50, 0) && eq(0xca80, SLICE) && /^00/.test(slots["FILE_SEEK 2 to 0"].status), `seek 0 ${eq(0xca50, 0)}; seek 65536 ${eq(0xca80, SLICE)}; ${text("FILE_SEEK 2 to 0")}`, "STRM-027");
      ctx.check("STRM-027 a range past the 16 MB REU is cut and answers 02,REQUEST TRUNCATED (16 bytes of the file arrive at $FFFFF0)", /^02,REQUEST TRUNCATED/.test(slots["LOAD_REU 2 to $FFFFF0 (256)"].status) && eq(0xca70, 16), `${trunc}; bytes at $FFFFF0 = file 16..31: ${eq(0xca70, 16)}`, "STRM-027");
      // STRM-031: the palette commands
      const pal = slots["palette 04 51"];
      const unknown = /^21,UNKNOWN COMMAND/;
      if (ctx.target === "u2") {
        const all = ["palette 04 51", "palette 04 52", "palette 04 53", "palette 04 54"].map((l) => slots[l].status);
        ctx.check("STRM-031 firmware without the palette commands (U2+L 3.15a bc1e47f85) answers 21,UNKNOWN COMMAND to 04 51, 04 52, 04 53 and 04 54", all.every((s) => unknown.test(s)), all.join(" | "), "STRM-031");
      } else {
        ctx.check("STRM-031 firmware with the palette commands answers 04 51 with the palette (48 bytes), not 21,UNKNOWN COMMAND", !unknown.test(pal.status) && pal.respCount >= 48, `${pal.status} ${pal.respCount}`, "STRM-031");
      }

      // ---- STRM-033: a second PUSH_CMD while the first command is busy is refused (ERROR) and the first completes
      const sliceCmd = loadReu(0x02, 0x100000, SLICE);
      const openSlice = [0x02, 0x02, 0x01, ...name("s.bin")];
      await ctx.runPrg(uciProgram([{ bytes: openSlice, after: concurrentCode(sliceCmd) }, [0x02, 0x03]], { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 60000 });
      const c = Buffer.from(await ctx.readmem(0xcf10, 3));
      ctx.observe("inFlight", { before: c[0], afterSecondPush: c[1], end: c[2] });
      ctx.check("STRM-033 while a LOAD_REU of 64 KB is busy, a second PUSH_CMD is refused: STATE busy before it, ERROR (bit 3) set after it", (c[0] & 0x30) === 0x10 && (c[1] & 0x08) === 0x08, `before $${c[0].toString(16)}, after $${c[1].toString(16)}`, "STRM-033");

      // ---- STRM-028: time of one 64 KB slice and C64 execution during it, per storage
      const storages = [["/Temp", "Temp"]];
      for (const root of ["/USB2", "/USB0"]) if (ftpList(host, `${root}/`)) storages.push([root, root.slice(1)]);
      const timings = {};
      for (const [root, label] of storages) {
        if (root !== "/Temp") {
          ftpQuote(host, `MKD ${root}/${SCRATCH_DIR}`);
          if (ftp(host, ["-T", local, `ftp://${host}${root}/${SCRATCH_DIR}/s.bin`], { allowFail: true }) === null) continue;
        }
        const file = [...ascii(`${root}/${SCRATCH_DIR}/s.bin`), 0];
        await ctx.writemem(0xcf00, new Array(8).fill(0));
        await ctx.runPrg(uciProgram([{ bytes: [0x02, 0x02, 0x01, ...file], after: measureCode(sliceCmd) }, [0x02, 0x03]], { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 90000 });
        const t = parseTiming(Buffer.from(await ctx.readmem(0xcf00, 8)));
        timings[label] = { ...t, ms: (t.busyCycles / PAL_HZ) * 1000, ratio: haltRatio(t) };
        if (root !== "/Temp") ftpQuote(host, `DELE ${root}/${SCRATCH_DIR}/s.bin`);
        if (root !== "/Temp") ftpQuote(host, `RMD ${root}/${SCRATCH_DIR}`);
      }
      ctx.observe("sliceTiming", timings);
      const cpu = await ctx.configGet("U64 Specific Settings", "CPU Speed").catch(() => " 1");
      ctx.check("STRM-028 the C64 keeps executing during a 64 KB LOAD_REU: the polling loop takes the same cycles per iteration as against a CIA timer (ratio 1 within one loop iteration of each count)", String(cpu).trim() === "1" && Object.values(timings).length > 0 && Object.values(timings).every(haltWithinQuantisation),
        JSON.stringify(timings), "STRM-028");
    } finally {
      const left = removeScratch(host, "/Temp", ["s.bin", "p.bin"], leftover || []);
      ctx.check("scratch cleanup", left.length === 0, `left: ${left.join(", ")}`);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
