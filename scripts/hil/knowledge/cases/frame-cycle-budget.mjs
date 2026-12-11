// Free CPU cycles per frame at 1 MHz (data/gamedev/architecture.md, "Free CPU cycles per frame"): a counting loop runs for exactly
// FRAMES frames, timed by CIA 2 (timer A periodic with the frame length, timer B counting its underflows), and the cycles that the
// loop itself takes (known from its code) divided by the elapsed cycles give the share of the frame that the CPU got.
// Variants: screen off (no steal; the loop formula must give the whole frame), text screen, text screen with 8 double-height
// sprites in the same lines, with the sprites in staggered lines.
import { BASIC_STUB } from "../device.mjs";

export const FRAMES = 250;
export const MODES = { PAL: { cyclesPerFrame: 19656, mode: "PAL" }, NTSC: { cyclesPerFrame: 17095, mode: "NTSC" } };
/** Cycles of one block of the loop: 128 inner passes of three LDA abs, DEX, BNE (127 x 17 + 16 = 2,175), LDX #128 (2) and the block counter and ICR test (14), see the program. The loop only reads memory: a loop with write cycles loses fewer cycles to bad lines (the CPU continues during write cycles while BA is low). */
export const BLOCK_CYCLES = 2191;

/** The work done by the counting loop in cycles, from its counters: blocks N = fd*256 + y (the Y register, stored at $C001); each 256th block takes 4 more cycles; the final test is not taken (-1). */
export function workCycles(fc, fd) {
  const blocks = fd * 256 + fc;
  return BLOCK_CYCLES * blocks + 4 * fd - 1;
}

/** Cycles that elapsed from the start of the timers until the loop noticed the end: FRAMES whole frames plus the time since the last timer A underflow. */
export function elapsedCycles(frameCycles, counterA, frames = FRAMES) {
  return frames * frameCycles + (frameCycles - 1 - counterA);
}

/** Free cycles per frame from the result bytes at $C000: unused, Y (blocks mod 256), blocks / 256, timer A counter low, high. */
export function freePerFrame(frameCycles, r) {
  const work = workCycles(r[1], r[2]);
  const elapsed = elapsedCycles(frameCycles, r[3] | (r[4] << 8));
  return (work / elapsed) * frameCycles;
}

export function program(frameCycles, variant) {
  const sprites = variant === "sprites" || variant === "spread";
  const latch = frameCycles - 1;
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 sta $fd
 tay
 lda #$7f
 sta $dd0d
 lda $dd0d
${variant === "off" ? ` lda $d011
 and #$ef
 sta $d011
 ldx #2
wf: lda $d012
 cmp #$80
 bne wf
wg: lda $d012
 cmp #$80
 beq wg
 dex
 bne wf
` : ""}${sprites ? ` ldx #62
 lda #$ff
sd: sta $2000,x
 dex
 bpl sd
 ldx #7
sp: lda #$80
 sta $07f8,x
 txa
 asl
 tay
 txa
 asl
 asl
 asl
 clc
 adc #40
 sta $d000,y
${variant === "spread" ? ` txa
 asl
 asl
 asl
 asl
 clc
 adc #60
` : ` lda #100
`} sta $d001,y
 dex
 bpl sp
 lda #0
 sta $d010
 lda #$ff
 sta $d017
 sta $d015
` : ""}
 ldy #0
 lda #<${latch}
 sta $dd04
 lda #>${latch}
 sta $dd05
 lda #<${FRAMES - 1}
 sta $dd06
 lda #>${FRAMES - 1}
 sta $dd07
 lda #$51
 sta $dd0f
 lda #$01
 sta $dd0e
 lda $dd0d
blk: ldx #128
inner: lda $c000
 lda $c000
 lda $c000
 dex
 bne inner
 iny
 bne nc
 inc $fd
nc: lda $dd0d
 and #$02
 beq blk
 lda #0
 sta $dd0e
 sta $dd0f
 lda $dd04
 sta $c003
 lda $dd05
 sta $c004
 sty $c001
 lda $fd
 sta $c002
 lda #$a5
 sta $cfff
hang: jmp hang
`;
}

/**
 * The figures of data/gamedev/architecture.md. The tolerance is the error of the method: the loop ends at an unknown place of the last
 * frame, within one block (BLOCK_CYCLES = 2,191 cycles) of the end; the CPU share in that block can differ from the average share by
 * at most the share a bad line steals (40 of 63 cycles = 0.63), spread over 250 frames: 2,191 x 0.63 / 250 = 5.5, so 6 cycles.
 */
export const DOCUMENTED = { PAL: 17783, NTSC: 15222 };
export const DOCUMENTED_SPREAD = { PAL: 17447, NTSC: 14887 };
export const TOLERANCE = 6;
export const CONTROL_TOLERANCE = 1;

/** Failures of the three comparisons for one video standard. */
export function budgetFailures(std, frameCycles, free, documented = DOCUMENTED[std], spread = DOCUMENTED_SPREAD[std]) {
  const f = [];
  if (Math.abs(free.off - frameCycles) > CONTROL_TOLERANCE) f.push(`${std}: screen off gave ${free.off} free cycles, expected the whole frame of ${frameCycles}`);
  if (!(free.text < free.off && free.sprites < free.text)) f.push(`${std}: free cycles do not fall from screen off ${free.off} to text ${free.text} to sprites ${free.sprites}`);
  if (Math.abs(free.sprites - documented) > TOLERANCE) f.push(`${std}: text screen with eight double-height sprites gave ${free.sprites} free cycles, the document says ${documented}`);
  if (Math.abs(free.spread - spread) > TOLERANCE) f.push(`${std}: sprites at staggered Y gave ${free.spread} free cycles, the document says ${spread}`);
  return f;
}

export default {
  assertions: ["A:GDEV-514", "A:GDEV-789"],
  targets: ["u64", "vice"],
  description: "Free CPU cycles per frame in PAL and NTSC with a text screen and eight double-height sprites, over 250 frames timed by CIA 2",
  timeoutMs: 360000,
  async run(ctx) {
    const result = {};
    // VICE runs the PAL variants only (its video standard is the default of the emulator).
    for (const std of ctx.hw ? Object.values(MODES) : [MODES.PAL]) {
      if (ctx.hw) await ctx.configSet("U64 Specific Settings", "System Mode", std.mode);
      await ctx.sleep(2500);
      for (const variant of ["off", "text", "sprites", "spread"]) {
        await ctx.writemem(0xcfff, [0]);
        await ctx.runPrg(program(std.cyclesPerFrame, variant));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 6000, timeoutMs: 60000, intervalMs: 1000 });
        const r = await ctx.readmem(0xc000, 5);
        (result[std.mode] ??= {})[variant] = +freePerFrame(std.cyclesPerFrame, r).toFixed(1);
      }
    }
    ctx.observe("freePerFrame", result);
    for (const std of Object.values(MODES)) {
      if (!result[std.mode]) { ctx.notApplicable(std.mode === "PAL" ? [] : ["GDEV-789"], "VICE: the video standard is not configurable here"); continue; }
      const fails = budgetFailures(std.mode, std.cyclesPerFrame, result[std.mode]);
      ctx.check(`${std.mode}: free cycles per frame with a text screen and eight double-height sprites (screen off gives the whole frame)`, fails.length === 0, `${fails.join("; ")} ${JSON.stringify(result[std.mode])}`, std.mode === "PAL" ? "GDEV-514" : "GDEV-789");
    }
  },
};
