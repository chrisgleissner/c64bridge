// Cycles per raster line and lines per frame for each System Mode value of an Ultimate 64 / C64 Ultimate
// (data/ultimate/hardware.md "Video system mode"; ULT-014..018). The frame program of vic-cia-hw counts the CPU cycles of 50 frames
// with CIA 2 and the highest raster line; the carrier relation of the "/L" modes is analog and is not observed here.
import * as P from "../../../../test/helpers/viceVicCiaPrograms.mjs";

const STORE = "U64 Specific Settings";
const FINISH = `
finish   lda #$a5
         sta $cfff
hang     jmp hang
`;
const withFinish = (src) => src.replace("start    sei\n", "start    sei\n         lda #0\n         sta $cfff\n") + FINISH;
// A bad line stalls the CPU for up to 43 cycles; one that lands on a raster poll moves a sync point of the frame program by that much, which is
// 43 / 50 = 0.86 cycles per frame over 50 frames (seen once on the C64U, 19,656.86 for NTSC-50/L). With the screen off (DEN = 0) there is no bad line.
const SCREEN_OFF = `         lda $d011
         and #$ef
         sta $d011
         ldx #2
vsw1     lda $d012
         cmp #$80
         bne vsw1
vsw2     lda $d012
         cmp #$80
         beq vsw2
         dex
         bne vsw1
`;
export const screenOffProgram = (src) => src.replace(/( {9}sei {20}; no KERNAL IRQ[^\n]*\n)/, `$1${SCREEN_OFF}`);

/** Expected frame per System Mode value: cycles per line x lines. */
export const MODES = [
  { mode: "NTSC", id: "ULT-014", cyclesPerLine: 65, lines: 263 },
  { mode: "PAL-60", id: "ULT-015", cyclesPerLine: 65, lines: 263 },
  { mode: "NTSC-50", id: "ULT-016", cyclesPerLine: 63, lines: 312 },
  { mode: "PAL-60/L", id: "ULT-017", cyclesPerLine: 65, lines: 263 },
  { mode: "NTSC-50/L", id: "ULT-018", cyclesPerLine: 63, lines: 312 },
];

/**
 * Tolerance of the mean cycles per frame. Each of the two sync points of the frame program is found by the polling loop `sync`
 * (`lda $d011` 4, `bpl` 3, `lda $d012` 4, `cmp` 2, `bne` 3 = 16 cycles per pass), so each is detected 0 to 15 cycles after the line starts and
 * the difference of the two is within 15 cycles; each timer read adds at most 1 cycle. Over 50 frames: (15 + 1 + 1) / 50 = 0.34, so 0.35.
 * (Observed on the C64U with the screen off: 0.22 above the table value. A line or cycle-per-line error is at least 63 cycles per frame.)
 */
export const TOLERANCE = 0.35;

/** Failures of one mode: the highest raster line and the cycles per frame (the mean over 50 frames) against the table. */
export function modeFailures(m, { cyclesPerFrame, highestRasterLine }) {
  const f = [];
  if (highestRasterLine + 1 !== m.lines) f.push(`${m.mode}: ${highestRasterLine + 1} lines per frame, expected ${m.lines}`);
  const expected = m.cyclesPerLine * m.lines;
  if (Math.abs(cyclesPerFrame - expected) > TOLERANCE) f.push(`${m.mode}: ${cyclesPerFrame} cycles per frame, expected ${expected} (${m.cyclesPerLine} x ${m.lines})`);
  return f;
}

export const startSentinel = 0x5a;
/** What the byte at $CFFF says after a timeout. */
export function startOutcome(last) {
  if (last === startSentinel) return "the program did not start (the sentinel is still there)";
  if (last === 0) return "the program started and did not finish";
  return `$CFFF holds $${last.toString(16)}`;
}

export default {
  assertions: ["A:ULT-014", "A:ULT-015", "A:ULT-016", "A:ULT-017", "A:ULT-018", "A:ULT-019"],
  targets: ["u64", "c64u"],
  description: "System Mode set to each of the five non-PAL values; cycles per frame over 50 frames and lines per frame counted with the frame program",
  timeoutMs: 240000,
  async run(ctx) {
    const observed = {};
    for (const m of MODES) {
      await ctx.configSet(STORE, "System Mode", m.mode);
      await ctx.sleep(2500);
      // The program stores 0 at $CFFF when it starts and $A5 when it ends; the sentinel $5A tells a program that never started (the machine
      // was reset or re-synchronised by the mode switch, or the start was lost) from one that started and did not finish.
      await ctx.writemem(0xcfff, [startSentinel]);
      await ctx.runPrg(withFinish(screenOffProgram(P.frameProgram)));
      try {
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 30000 });
      } catch (e) {
        const last = (await ctx.readmem(0xcfff, 1))[0];
        throw new Error(`${m.mode}: ${startOutcome(last)} (${e.message})`);
      }
      const f = await ctx.readmem(0xc000, P.frameResultLength);
      const elapsed = (s) => (0xffff - (f[s + 1] * 256 + f[s])) * 65536 + (0xffff - (f[s + 3] * 256 + f[s + 2]));
      const got = { cyclesPerFrame: (elapsed(8) - elapsed(0)) / 50, highestRasterLine: 256 + f[16] };
      observed[m.mode] = got;
      const fails = modeFailures(m, got);
      ctx.check(`${m.mode}: ${m.cyclesPerLine} cycles per line, ${m.lines} lines per frame`, fails.length === 0, `${fails.join("; ")} ${JSON.stringify(got)}`, [m.id, "ULT-019"]);
    }
    ctx.observe("modes", observed);
  },
};
