// The 1 MHz hold after a start and `$D031` writes around it (data/ultimate/hardware.md "Timing", ULT-061), on the
// Ultimate 64. The program probes the CPU speed with a fixed loop timed by CIA 2 and stamps each probe with a 32-bit
// CIA 1 clock (PHI2 ticks since program start). Three runs by run_prg: the request repeated before every probe, the
// request written once at program start, and one write 5.5 s after program start. A fourth start without a reset
// before it: reset, wait 6 s, load the program by DMA and type RUN.
import { BASIC_STUB } from "../device.mjs";

const U64 = "U64 Specific Settings";
export const PHI2 = 985248;
const LATE_WRITE = 83; // CIA 1 timer B steps of 65536 ticks: 5.5 s

export const windowProgram = (variant) => `${BASIC_STUB}
start: sei
 lda $a0
 sta $c00c
 lda $a1
 sta $c00d
 lda $a2
 sta $c00e
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $d011
 and #$ef
 sta $d011
 lda #0
 sta $c0ff
 sta $c000
 sta $c005
 sta $c006
 sta $dc0e
 sta $dc0f
 lda #$ff
 sta $dc04
 sta $dc05
 sta $dc06
 sta $dc07
 lda #$51
 sta $dc0f
 lda #$11
 sta $dc0e
${variant === "single" ? " lda #$0f\n sta $d031" : ""}${variant === "late" ? `w0: lda $dc06
 cmp #${0xff - LATE_WRITE}
 bcs w0
 lda #$0f
 sta $d031` : ""}
loop:${variant === "repeat" ? " lda #$0f\n sta $d031" : ""}
 jsr probe
 inc $c005
 bne n1
 inc $c006
n1: lda $dd05
 cmp #$fd
 bcs fast
 lda $dc06
 cmp #$80
 bcs loop
 bcc done
fast: lda #1
 sta $c000
done: ldx #3
cp: lda $dc04,x
 sta $c001,x
 dex
 bpl cp
 lda $dd04
 sta $c008
 lda $dd05
 sta $c009
; a second probe 0.5 s later, without another write
 lda $dc06
 sec
 sbc #8
 sta $c007
w1: lda $dc06
 cmp $c007
 bcs w1
 jsr probe
 lda $dd04
 sta $c00a
 lda $dd05
 sta $c00b
 lda #0
 sta $d031
 lda $d011
 ora #$10
 sta $d011
 lda #$a5
 sta $c0ff
hang: jmp hang
probe: lda #0
 sta $dd0e
 lda #$ff
 sta $dd04
 sta $dd05
 lda #$11
 sta $dd0e
 ldy #2
 ldx #0
p1: dex
 bne p1
 dey
 bne p1
 lda #0
 sta $dd0e
 rts
`;

/**
 * Decodes $C000-$C00E: first fast probe (or timeout), its end since program start, the two probe lengths, and the KERNAL jiffy clock
 * at program start (the jiffy clock counts 60 Hz ticks since the reset, so `sinceReset` = start offset plus `seconds`).
 */
export function decodeWindow(m) {
  const since = (0xffff - m.readUInt16LE(3)) * 65536 + (0xffff - m.readUInt16LE(1));
  const seconds = +(since / PHI2).toFixed(4);
  const startAfterReset = +(((m[12] << 16) | (m[13] << 8) | m[14]) / 60).toFixed(3);
  return { fast: m[0] === 1, seconds, attempts: m.readUInt16LE(5), ticks: 0xffff - m.readUInt16LE(8), laterTicks: 0xffff - m.readUInt16LE(10), startAfterReset, sinceReset: +(startAfterReset + seconds).toFixed(3) };
}

/**
 * Failures of the hold itself (ULT-202, GDEV-800). Times count from the program start for a run_prg start (it does not reset the KERNAL
 * jiffy clock) and from the jiffy clock start after a REST reset for `afterResetNow` (`sinceReset`: the boot time before the clock starts is not counted).
 *  - the first probes run at 1 MHz (more than one attempt) and a later probe runs fast;
 *  - run_prg start: the first fast probe ends between RUN_PRG_HOLD[0] and RUN_PRG_HOLD[1] s after the program start. The bounds are the
 *    committed bench of 2026-11-13 (U64: a write at 2.458 s still ran at 1 MHz, the probe after the write at 2.546 s ended 2.551 s;
 *    C64U 2.545 to 2.572 s, registry ULT-060b) with a margin of 0.05 s for the probe length and the polling step;
 *  - after a reset: the hold ends after the run_prg figure of the same run (the reset adds the start of the core) and within `limit`,
 *    the 5 s that the polling loop of data/gamedev/techniques.md covers (25 attempts, 0.2 s apart).
 */
export const RUN_PRG_HOLD = [2.4, 2.65];
export function holdFailures(runs, limit = 5) {
  const f = [];
  const prg = Object.entries(runs).filter(([n]) => n !== "afterResetNow").map(([, r]) => r.seconds);
  for (const [name, r] of Object.entries(runs)) {
    if (!(r.fast && r.attempts > 1)) { f.push(`${name}: no 1 MHz hold before the first fast probe (${JSON.stringify(r)})`); continue; }
    if (name === "afterResetNow") {
      const t = r.sinceReset;
      if (!(t <= limit)) f.push(`${name}: the first fast probe ended ${t} s after the reset, over ${limit} s`);
      else if (prg.length && !(t > Math.max(...prg))) f.push(`${name}: ${t} s after the reset is not longer than the run_prg hold ${Math.max(...prg)} s`);
    } else if (!(r.seconds >= RUN_PRG_HOLD[0] && r.seconds <= RUN_PRG_HOLD[1])) {
      f.push(`${name}: the first fast probe ended ${r.seconds} s after the program start, outside ${RUN_PRG_HOLD[0]} to ${RUN_PRG_HOLD[1]} s`);
    }
  }
  return f;
}

/**
 * Failures of ULT-061. A probe is 2,574 CPU cycles: below 768 ticks (the program's threshold) it ran faster than 3 MHz,
 * at index 15 it takes about 55 ticks. Tolerances:
 *  - one write inside the window takes effect when it ends, and repeating does not shorten the wait: both runs get
 *    fast after more than one probe, within 20 ms of each other (one probe is up to 3 ms, and the end of the hold
 *    varied by a few ms between runs of the bench).
 *  - "saw the speed at once": the first probe ran fast (attempt 1).
 */
export function windowFailures(r) {
  const f = [];
  const quick = (v) => v.fast && v.ticks < 100 && v.laterTicks < 100;
  if (!(quick(r.late) && r.late.attempts === 1)) f.push(`one write after the window: ${JSON.stringify(r.late)}`);
  if (!(quick(r.afterReset) && r.afterReset.attempts === 1)) f.push(`start 6 s after a reset: ${JSON.stringify(r.afterReset)}`);
  if (!(r.repeat.fast && r.repeat.attempts > 1)) f.push(`repeated writes: no 1 MHz window seen: ${JSON.stringify(r.repeat)}`);
  if (!(r.single.fast && r.single.attempts > 1)) f.push(`one write inside the window did not take effect after it: ${JSON.stringify(r.single)}`);
  else if (Math.abs(r.repeat.seconds - r.single.seconds) > 0.02) f.push(`end of the wait: repeated ${r.repeat.seconds} s, single ${r.single.seconds} s`);
  return f;
}

export default {
  assertions: ["A:ULT-061", "A:ULT-202", "A:GDEV-800"],
  targets: ["u64", "c64u"],
  needs: ["config:U64 Specific Settings"],
  description: "$D031 writes inside and after the 1 MHz hold after a start: repeated, single, late, and a start 6 s after a reset, timed by CIA",
  timeoutMs: 180_000,
  async run(ctx) {
    await ctx.configSet(U64, "Turbo Control", ctx.target === "c64u" ? "C64U Turbo Registers" : "U64 Turbo Registers");
    const result = async () => {
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 12000, timeoutMs: 30000, intervalMs: 2000 });
      return decodeWindow(Buffer.from(await ctx.readmem(0xc000, 15)));
    };
    const r = {};
    for (const variant of ["repeat", "single", "late"]) {
      await ctx.writemem(0xc0ff, [0]);
      await ctx.runPrg(windowProgram(variant));
      r[variant] = await result();
    }
    // No run_prg: its reset would start a new window. The PRG goes into BASIC memory by DMA and RUN is typed.
    const prg = Buffer.from((await ctx.assemble(windowProgram("single"))).prg);
    await ctx.reset();
    await ctx.sleep(6000);
    await ctx.writemem(0xc0ff, [0]);
    await ctx.writemem(prg.readUInt16LE(0), prg.subarray(2));
    await ctx.writemem(0x0277, [...Buffer.from("RUN\r")]);
    await ctx.writemem(0x00c6, [4]);
    r.afterReset = await result();
    // A start 2 s after a reset: the window is still open, and the jiffy clock at program start gives the time since the reset.
    await ctx.reset();
    for (let i = 0; i < 40; i++) {
      await ctx.sleep(500);
      const screen = Buffer.from(await ctx.readmem(0x0400, 1000));
      if (screen.includes(Buffer.from([18, 5, 1, 4, 25, 46]))) break;
    }
    await ctx.writemem(0xc0ff, [0]);
    await ctx.writemem(prg.readUInt16LE(0), prg.subarray(2));
    await ctx.writemem(0x0277, [...Buffer.from("RUN\r")]);
    await ctx.writemem(0x00c6, [4]);
    r.afterResetNow = await result();
    ctx.observe("window", r);
    ctx.expect("window", "one write after the hold and a start 6 s after a reset run fast at the first probe; one write inside the hold takes effect when it ends, at the same time as a repeated write");
    const f = windowFailures(r);
    if (ctx.target === "u64") ctx.check("ULT-061 $D031 writes around the 1 MHz hold", f.length === 0, f.length ? f.join("; ") : JSON.stringify(r), "ULT-061");
    else { ctx.notApplicable(["ULT-061"], "stated for the Ultimate 64 Elite; the C64U figures are recorded in the observation"); ctx.observe("windowFailuresByUlt061", f); }
    const h = holdFailures({ repeat: r.repeat, single: r.single, afterResetNow: r.afterResetNow });
    ctx.check("the 1 MHz hold after a run_prg start and after a reset ends 2.4 to 2.65 s after a run_prg start and, after a reset, later than that and within the 5 s that the polling loop covers", h.length === 0, h.length ? h.join("; ") : JSON.stringify({ repeat: r.repeat, single: r.single, afterResetNow: r.afterResetNow }), ["ULT-202", "GDEV-800"]);
  },
};
