// Free CPU cycles per 64 MHz frame beside a Upic-style display IRQ (data/ultimate/upic.md "Renderer and CPU budget").
// The program turns the screen off (DEN = 0) and installs a raster IRQ at line 20. Per displayed row the IRQ waits for the
// next raster line, resyncs turbo ($D031 = $80, then $8F) and stores 192 column bytes to $D020, so every row occupies one
// raster line; after the last row it sets $D020 = 0 and counts the frame. The store loop is simpler than the generated
// 16-cycles-per-two-pixels routine of a Upic renderer (15 cycles per column instead), which is enough because a row costs
// one raster line either way. The main program waits out the forced 1 MHz window of a started program (6 s), then counts for
// 50 frames per window height the iterations of a 12-cycle loop between two frame changes; free cycles = 12 x count.
// Windows of 256, 240 and 224 rows. The host reads nothing over REST while the program counts: a REST read stalls the CPU.
import { BASIC_STUB } from "../device.mjs";

export const ROWS = [256, 240, 224];
export const SAMPLES = 50;
export const RESULT = 0xc100; // 3 x 50 sixteen-bit loop counts; $C0FF = $A5 when done

/** Assembler source of the program. */
export const freeCyclesProgram = () => `${BASIC_STUB}
frames = $c0f0
nrows = $c0f1
lo = $c0f2
hi = $c0f3
rowcnt = $f8
cur = $f9
start: sei
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #0
 sta $c0ff
 sta frames
 lda $d011
 and #$6f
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
 lda #$11
 sta $dd0e
w6: lda $dd06
 cmp #$a3
 bcs w6
 lda #$8f
 sta $d031
 lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 lda #<nmi
 sta $fffa
 lda #>nmi
 sta $fffb
 lda #20
 sta $d012
 lda #1
 sta $d01a
 lda #$ff
 sta $d019
 lda #$35
 sta $01
 cli
 lda #<$${RESULT.toString(16)}
 sta $fb
 lda #>$${RESULT.toString(16)}
 sta $fc
 lda #0
 sta $fd
cfg: ldx $fd
 lda rowtab,x
 sta nrows
 lda #3
 sta $fe
st: lda frames
st1: cmp frames
 beq st1
 dec $fe
 bne st
 lda #${SAMPLES}
 sta $fe
cnt: lda frames
c0: cmp frames
 beq c0
 lda frames
 ldx #0
 ldy #0
cl: inx
 bne cc
 iny
cc: cmp frames
 beq cl
 stx lo
 sty hi
 ldy #0
 lda lo
 sta ($fb),y
 iny
 lda hi
 sta ($fb),y
 clc
 lda $fb
 adc #2
 sta $fb
 bcc nc
 inc $fc
nc: dec $fe
 bne cnt
 inc $fd
 lda $fd
 cmp #${ROWS.length}
 bne cfg
 sei
 lda #0
 sta $d01a
 sta $d031
 lda #$a5
 sta $c0ff
hang: jmp hang

nmi: rti

irq: pha
 txa
 pha
 tya
 pha
 lda #$ff
 sta $d019
 lda nrows
 sta rowcnt
rowl: lda $d012
 sta cur
rw: lda $d012
 cmp cur
 beq rw
 lda #$80
 sta $d031
 lda #$8f
 sta $d031
 ldx #0
col: lda $1000,x
 sta $d020
 inx
 cpx #192
 bne col
 dec rowcnt
 bne rowl
 lda #0
 sta $d020
 inc frames
 pla
 tay
 pla
 tax
 pla
 rti

rowtab: .byte 0, 240, 224
`;

/** Free cycles per frame from the 50 loop counts (12 cycles per iteration): median, extremes and relative spread. */
export function freeCycles(counts) {
  const cyc = counts.map((c) => 12 * c).sort((a, b) => a - b);
  const median = (cyc[24] + cyc[25]) / 2;
  return { median, min: cyc[0], max: cyc.at(-1), spread: (cyc.at(-1) - cyc[0]) / median };
}

export default {
  assertions: ["A:UPIC-059", "A:UPIC-060", "A:UPIC-061", "A:UPIC-065"],
  targets: ["c64u"],
  description: "Free CPU cycles per 64 MHz frame beside a raster IRQ that spends one raster line per displayed row, for 256, 240 and 224 rows (50 frames each)",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.configSet("U64 Specific Settings", "Turbo Control", "C64U Turbo Registers");
    await ctx.writemem(0xc0ff, [0]);
    await ctx.runPrg(freeCyclesProgram());
    // 6 s window, 3 x 53 frames of 20 ms, start-up: about 11 s. The first poll comes later, so no REST read falls into a count.
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 16000, timeoutMs: 40000, intervalMs: 1000 });
    const raw = await ctx.readmem(RESULT, 2 * SAMPLES * ROWS.length);
    const result = {};
    ROWS.forEach((rows, k) => {
      const counts = Array.from({ length: SAMPLES }, (_, i) => raw.readUInt16LE(2 * (k * SAMPLES + i)));
      result[rows] = { ...freeCycles(counts), counts };
    });
    ctx.observe("freeCycles", result);
    ctx.artifact("free-cycles.json", result);
    ctx.check("the CPU ran at the top speed (more than 100,000 free cycles per frame)", ROWS.every((r) => result[r].median > 100000), JSON.stringify(Object.values(result).map((r) => r.median)));
    // Tolerances: a count is exact to a few loop iterations (the counts were identical in all 50 frames of the trial), so every
    // sample must stay within 0.05 percent of the median (about 8 loop iterations); the served figures are the trial medians,
    // and each measured median must lie within 0.1 percent of its figure (the IRQ entry and the first line wait vary by far less).
    const served = { 256: 218964, 240: 282456, 224: 345936 };
    const ids = { 256: "UPIC-059", 240: "UPIC-060", 224: "UPIC-061" };
    for (const rows of ROWS) {
      const r = result[rows];
      ctx.check(`${rows} rows: free cycles per frame within 0.1 percent of ${served[rows]}, all ${SAMPLES} samples within 0.05 percent of the median`, Math.abs(r.median / served[rows] - 1) <= 0.001 && r.spread <= 0.0005, JSON.stringify({ median: r.median, min: r.min, max: r.max }), ids[rows]);
    }
    // UPIC-065: each hidden row returns one raster line, 63 x 63 = 3,969 cycles; two steps of 16 rows, within 0.2 percent.
    const step = [result[240].median - result[256].median, result[224].median - result[240].median];
    ctx.check("16 hidden rows return 16 raster lines of 3,969 cycles (within 0.2 percent), twice", step.every((s) => Math.abs(s / (16 * 3969) - 1) <= 0.002), JSON.stringify(step), "UPIC-065");
  },
};
