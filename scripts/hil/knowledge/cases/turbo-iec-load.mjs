// KERNAL IEC LOAD from the 1541 of drive A under turbo, and cycle-counted code under turbo (data/ultimate/hardware.md "Pitfalls" and
// "Fastloaders under turbo", data/gamedev/genres.md, genres-world.md; ULT-059), on the Ultimate 64 in "U64 Turbo Registers" mode.
// An empty D64 is created in a scratch folder on /Temp and mounted in drive A (1541, bus 8). One program, started by run_prg:
//  1. waits 5.5 s on CIA 2 (the 1 MHz hold after the start, ULT-060), fills $4000-$43FF with a pattern and SAVEs it as TEST;
//  (the first timed loop after a $D031 write is discarded: the speed takes effect a few ms after the write, ULT-060; the second is kept)
//  2. at the speeds the served text names for LOAD (and at 1 MHz as the control): writes the speed index to $D031, times a fixed-cycle
//     loop with CIA 2 (phi2 ticks, independent of the CPU speed), clears the buffer, LOADs TEST with the KERNAL and compares
//     the buffer with the pattern.
// The host reads the result only after the program has finished (a REST read during an IEC transfer can hang the C64, ULT-187).
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftpList, makeScratch, removeScratch } from "../ftp.mjs";
import { U64_MHZ, expectedRatio } from "./turbo-probe.mjs";

const U64 = "U64 Specific Settings";
const HARDWARE = path.join(REPO, "data/ultimate/hardware.md");
const GENRES = path.join(REPO, "data/gamedev/genres.md");
const GENRES_WORLD = path.join(REPO, "data/gamedev/genres-world.md");
export const FILE_BYTES = 1024;
// CPU cycles of the timed loop (turbo-probe LOOP(1))
const LOOP_CYCLES = 1 * (256 * (255 * 5 + 4 + 5) - 1 + 8) - 1;

/** Speeds (MHz) at which the served text says KERNAL IEC LOAD worked: "worked at 16 and 48 MHz". */
export function parseLoadSpeeds(text) {
  const lines = text.split("\n").filter((l) => l.includes("A:ULT-059") && /KERNAL[^.]*LOAD[^.]*worked at/.test(l));
  if (!lines.length) throw new Error("ULT-059 LOAD statement missing from the served text");
  return lines.map((l) => { const m = /worked at (\d+) and (\d+) MHz/.exec(l); if (!m) throw new Error(`LOAD speeds missing: ${l}`); return [Number(m[1]), Number(m[2])]; });
}

/** Texts that say cycle-counted code runs too fast under turbo (the other ULT-059 lines). */
export function cycleCountedLines(...texts) {
  return texts.flatMap((t) => t.split("\n").filter((l) => l.includes("A:ULT-059") && /runs too fast under turbo/.test(l)));
}

const idxOf = (mhz) => U64_MHZ.indexOf(mhz);

export function loadProgram(speedIdx) {
  const blocks = speedIdx.map((idx, k) => `
 lda #${idx}
 sta $d031
 lda #<($c108+${16 * k})
 jsr measure
 lda #<($c108+${16 * k})
 jsr measure
 jsr clear
 jsr doload
 stx $c102+${16 * k}
 sty $c103+${16 * k}
 lda #0
 rol
 sta $c100+${16 * k}
 lda $90
 sta $c101+${16 * k}
 jsr verify
 sta $c104+${16 * k}`).join("\n");
  return `${BASIC_STUB}
start:
; wait about 5.5 s on CIA 2 (84 steps of 65536 ticks of timer B) to leave the 1 MHz hold after the start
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
wt: lda $dd06
 cmp #$ab
 bcs wt
 lda #0
 sta $dd0e
 sta $dd0f
 jsr fill
 jsr dosave
 stx $c0f0
 lda #0
 rol
 sta $c0f1
 lda $90
 sta $c0f2
${blocks}
 lda #0
 sta $d031
 lda #$a5
 sta $c0ff
hang: jmp hang

name: .text "TEST"
fill: lda #0
 sta $fb
 lda #$40
 sta $fc
 ldy #0
f1: jsr pat
 sta ($fb),y
 iny
 bne f1
 inc $fc
 lda $fc
 cmp #$${(0x40 + FILE_BYTES / 256).toString(16)}
 bne f1
 rts
; pattern byte for ($fb),y with high byte $fc: 5 * y + high byte
pat: tya
 asl
 asl
 sta $fd
 tya
 clc
 adc $fd
 clc
 adc $fc
 rts
clear: lda #0
 sta $fb
 lda #$40
 sta $fc
 ldy #0
cl1: lda #0
 sta ($fb),y
 iny
 bne cl1
 inc $fc
 lda $fc
 cmp #$${(0x40 + FILE_BYTES / 256).toString(16)}
 bne cl1
 rts
; number of buffer bytes that differ from the pattern (saturating at 255) in A
verify: lda #0
 sta $fe
 sta $fb
 lda #$40
 sta $fc
 ldy #0
v1: jsr pat
 cmp ($fb),y
 beq v2
 lda $fe
 cmp #$ff
 beq v2
 inc $fe
v2: iny
 bne v1
 inc $fc
 lda $fc
 cmp #$${(0x40 + FILE_BYTES / 256).toString(16)}
 bne v1
 lda $fe
 rts
dosave: lda #4
 ldx #<name
 ldy #>name
 jsr $ffbd
 lda #1
 ldx #8
 ldy #1
 jsr $ffba
 lda #0
 sta $fb
 lda #$40
 sta $fc
 lda #$fb
 ldx #<$${(0x4000 + FILE_BYTES).toString(16)}
 ldy #>$${(0x4000 + FILE_BYTES).toString(16)}
 jsr $ffd8
 rts
doload: lda #4
 ldx #<name
 ldy #>name
 jsr $ffbd
 lda #1
 ldx #8
 ldy #1
 jsr $ffba
 lda #0
 ldx #0
 ldy #0
 jsr $ffd5
 rts
; fixed-cycle loop timed by CIA 2 timers A and B chained (32 bits), big-endian result at $C0xx (A = low byte of the address)
measure: sei
 sta $fb
 lda #$c1
 sta $fc
 lda $d011
 and #$ef
 sta $d011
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
 lda #1
 sta $fd
 ldx #0
 ldy #0
 lda #$11
 sta $dd0e
m1: dey
 bne m1
 dex
 bne m1
 dec $fd
 bne m1
 lda #0
 sta $dd0e
 sta $dd0f
 ldy #0
 lda $dd07
 sta ($fb),y
 iny
 lda $dd06
 sta ($fb),y
 iny
 lda $dd05
 sta ($fb),y
 iny
 lda $dd04
 sta ($fb),y
 lda $d011
 ora #$10
 sta $d011
 cli
 rts
`;
}

const cia32 = (m, o) => (0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2));

/** Decode $C0F0 (SAVE) and the 16-byte records at $C100 (carry, ST, end address, mismatches, ticks at +8). */
export function decodeLoad(m, speeds) {
  return {
    save: { carry: m[0xf1], st: m[0xf2], end: m[0xf0] },
    loads: speeds.map((mhz, k) => {
      const o = 0x100 + 16 * k;
      return { mhz, carry: m[o], st: m[o + 1], end: m[o + 2] + 256 * m[o + 3], mismatches: m[o + 4], ratio: +(LOOP_CYCLES / cia32(m, o + 8)).toFixed(3) };
    }),
  };
}

/**
 * Failures of a decoded run: the SAVE and every LOAD ended without a KERNAL error and with status 0 or EOF ($40), the end
 * address is the file's end, the buffer equals the pattern, and the speed took effect (the CIA-timed loop within 3 percent of
 * the expected cycles per phi2; neighbouring indices differ by more than 4 percent).
 */
export function loadFailures(d, speedsMhz, fileBytes = FILE_BYTES) {
  const f = [];
  if (d.save.carry || (d.save.st & 0xbf)) f.push(`SAVE: carry ${d.save.carry}, ST $${d.save.st.toString(16)}`);
  for (const l of d.loads) {
    const idx = idxOf(l.mhz);
    if (Math.abs(l.ratio / expectedRatio(idx) - 1) > 0.03) f.push(`${l.mhz} MHz: ${l.ratio} cycles per phi2`);
    if (l.carry || (l.st & 0xbf)) f.push(`${l.mhz} MHz: LOAD carry ${l.carry}, ST $${l.st.toString(16)}`);
    if (l.end !== 0x4000 + fileBytes) f.push(`${l.mhz} MHz: end address $${l.end.toString(16)}`);
    if (l.mismatches) f.push(`${l.mhz} MHz: ${l.mismatches} bytes differ`);
  }
  return f;
}

export default {
  assertions: ["A:ULT-059"],
  targets: ["u64"],
  needs: ["config:U64 Specific Settings"],
  description: "KERNAL IEC LOAD from drive A at the served turbo speeds, and a fixed-cycle loop in phi2 time at each speed",
  timeoutMs: 240_000,
  async run(ctx) {
    const host = HOSTS.u64;
    const hw = fs.readFileSync(HARDWARE, "utf8");
    const served = parseLoadSpeeds(hw);
    const loadMhz = [...new Set(served.flat())];
    if (loadMhz.some((m) => idxOf(m) < 0)) throw new Error(`served LOAD speeds ${loadMhz} are not in the U64 speed table`);
    const cycleLines = cycleCountedLines(hw, fs.readFileSync(GENRES, "utf8"), fs.readFileSync(GENRES_WORLD, "utf8"));
    ctx.check("ULT-059 cycle-counted code statements found in the served text", cycleLines.length >= 3, `${cycleLines.length} lines`, "ULT-059");
    const speeds = [1, ...loadMhz];
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    const image = `/Temp/${SCRATCH_DIR}/iec.d64`;
    let mounted = false;
    try {
      await ctx.configSet(U64, "Turbo Control", "U64 Turbo Registers");
      const made = await ctx.rest("PUT", `/v1/files${image}:create_d64?diskname=KC`);
      ctx.check("empty D64 created", made.status === 200, `HTTP ${made.status} ${made.text.slice(0, 120)}`);
      const mount = await ctx.rest("PUT", `/v1/drives/a:mount?image=${encodeURIComponent(image)}&type=d64&mode=readwrite`);
      mounted = mount.status === 200;
      ctx.check("D64 mounted in drive A", mounted, `HTTP ${mount.status} ${mount.text.slice(0, 120)}`);
      await ctx.writemem(0xc0ff, [0]);
      await ctx.runPrg(loadProgram(speeds.map(idxOf)));
      // No reads while the program runs: 5.5 s hold, SAVE and one LOAD per speed of a 1 KB file (a few seconds each at the speed of the
      // emulated 1541), the result flag after that.
      await ctx.sleep(30_000);
      let flag = (await ctx.readmem(0xc0ff, 1))[0];
      for (let i = 0; flag !== 0xa5 && i < 10; i++) { await ctx.sleep(5000); flag = (await ctx.readmem(0xc0ff, 1))[0]; }
      ctx.check("the program finished", flag === 0xa5, `flag $${flag.toString(16)}`);
      const m = Buffer.from(await ctx.readmem(0xc000, 0x200));
      ctx.artifact("load.bin", m);
      const d = decodeLoad(m, speeds);
      ctx.observe("iecLoad", d);
      const failures = loadFailures(d, speeds);
      ctx.check("ULT-059 KERNAL IEC LOAD of a 1 KB file from drive A worked at every speed of the served text, and at 1 MHz", failures.length === 0, failures.join("; "), "ULT-059");
      // Cycle-counted code: the fixed-cycle loop (an exact number of CPU cycles) takes fewer phi2 ticks at every speed above 1 MHz,
      // by the factor of the speed table (47 for the 48 MHz entry, which delivers one cycle less per phi2).
      const fast = d.loads.filter((l) => l.mhz > 1).every((l) => l.ratio > 1.9) && Math.abs(d.loads[0].ratio - 1) <= 0.03;
      ctx.check("ULT-059 a cycle-counted loop runs faster than at 1 MHz at each turbo speed (CIA 2 ticks)", fast, JSON.stringify(d.loads.map((l) => [l.mhz, l.ratio])), "ULT-059");
    } finally {
      if (mounted) { try { await ctx.rest("PUT", "/v1/drives/a:remove"); } catch { /* reported by the scratch check */ } }
      await ctx.reset();
      await ctx.sleep(1500);
      const names = String(ftpList(host, `/Temp/${SCRATCH_DIR}/`) ?? "").split(/\r?\n/).filter(Boolean);
      const left = removeScratch(host, "/Temp", names.filter((n) => !(leftover || []).includes(n)), leftover || []);
      ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
    }
  },
};
