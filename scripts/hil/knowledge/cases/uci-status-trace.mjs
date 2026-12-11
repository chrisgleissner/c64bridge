// Trace of $DF1C around the completion of an IDENTIFY (data/ultimate/uci.md "Exchange" steps 4 and 5, "Registers").
// A stray status byte $61 (STATE data-last, STAT_AV set, DATA_AV clear, CMD_BUSY set) was read once right after the
// busy wait on a C64U, a value the public gateware order cannot produce: the software clears CMD_BUSY (accept) before
// it validates the data, and DATA_AV and STAT_AV are registered in the same clock from the same state bit.
// The program pushes IDENTIFY 200 times with `sta $DF1C` and 200 times with `inc $DF1C` and counts every value that
// $DF1C returns from the push until 8 reads after STATE first shows data, and separately the first value seen in a data
// state. The case reports the histogram; the check lists which values lie outside the public order.
import { DRAIN_ROUTINE, WAIT_IDLE, hex, labProgram, runLab } from "../uci-lab.mjs";

export const REPEAT = 200;
/** Values of the public order: idle, busy (STATE 01, CMD_BUSY), data states before the valid bits are registered or after one is consumed. */
export const PUBLIC_ORDER = new Set([0x00, 0x11, 0x10, 0x20, 0x60, 0xa0, 0xe0, 0x24, 0x04, 0x12, 0x01]);

const style = (t, push, h1, h2) => ` lda #0
 sta $e0
n${t}: ${WAIT_IDLE(`w${t}`)}
 lda #1
 sta $df1d
 sta $df1d
 lda #0
 sta $e1
 sta $e2
 sta $e3
 sta $e4
${push}
r${t}: lda $df1c
 tax
 lda ${h1},x
 cmp #$ff
 beq a${t}
 inc ${h1},x
a${t}: txa
 and #$20
 beq c${t}
 lda $e1
 bne b${t}
 inc $e1
 lda ${h2},x
 cmp #$ff
 beq b${t}
 inc ${h2},x
b${t}: inc $e2
 lda $e2
 cmp #8
 bcs d${t}
c${t}: inc $e3
 bne r${t}
 inc $e4
 lda $e4
 cmp #$20
 bcc r${t}
d${t}: jsr drain
 lda #$02
 sta $df1c
${WAIT_IDLE(`x${t}`)}
 inc $e0
 lda $e0
 cmp #${REPEAT}
 beq e${t}
 jmp n${t}
e${t}:
`;

/** Program: histograms at $C800 (sta, all reads), $C900 (sta, first data read), $CA00 (inc, all), $CB00 (inc, first data). */
export function program() {
  // The histograms start at zero: RAM keeps the text of earlier programs, which the first version counted as readings.
  const clear = ` ldx #0
 lda #0
clr: sta $c800,x
 sta $c900,x
 sta $ca00,x
 sta $cb00,x
 inx
 bne clr
`;
  const body = `${clear}${style("s", " lda #1\n sta $df1c", "$c800", "$c900")}${style("i", " inc $df1c", "$ca00", "$cb00")}`;
  return labProgram({ body, data: `${DRAIN_ROUTINE}` });
}

const histogram = (mem, at) => Object.fromEntries([...mem.subarray(at, at + 256)].map((n, v) => [v, n]).filter(([, n]) => n > 0));

/** Parses the four histograms; returns { sta: { all, first }, inc: { all, first } } keyed by value. */
export function readTrace(mem) {
  return { sta: { all: histogram(mem, 0), first: histogram(mem, 0x100) }, inc: { all: histogram(mem, 0x200), first: histogram(mem, 0x300) } };
}

/** Values of a histogram that are not part of the public order. */
export const outside = (h) => Object.keys(h).map(Number).filter((v) => !PUBLIC_ORDER.has(v));

/** First-data values must show CMD_BUSY clear (the accept comes before the validate): any value with bit 0 set while STATE is data is torn. */
export function evaluate(t) {
  const out = {};
  for (const style of ["sta", "inc"]) {
    const first = Object.keys(t[style].first).map(Number);
    out[style] = {
      distinct: Object.keys(t[style].all).map(Number).map((v) => hex(v)),
      outside: outside(t[style].all).map((v) => hex(v)),
      firstData: Object.fromEntries(Object.entries(t[style].first).map(([v, n]) => [hex(Number(v)), n])),
      torn: first.filter((v) => (v & 0x20) !== 0 && (v & 0x01) !== 0).map((v) => hex(v)),
      reached: first.length > 0 && Object.values(t[style].first).reduce((a, b) => a + b, 0) === REPEAT,
    };
  }
  return out;
}

/** One style passes when every push reached data, no first-data read was torn and every value seen lies in the public order. */
export const traceOk = (r) => r.reached && r.torn.length === 0 && r.outside.length === 0;

export default {
  assertions: ["A:UCI-018", "A:UCI-039"],
  targets: ["u64", "c64u", "u2"],
  description: "$DF1C trace around the completion of IDENTIFY, 200 pushes with sta and 200 with inc: the status values seen and whether any lies outside the public order",
  timeoutMs: 240000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const mem = await runLab(ctx, program(), { from: 0xc800, length: 0x400, artifact: "trace.bin" });
    const r = evaluate(readTrace(mem));
    ctx.observe("trace", r);
    for (const s of ["sta", "inc"]) {
      ctx.check(`${s}: all ${REPEAT} pushes reach a data state, the first data read shows CMD_BUSY clear, and no value outside the public order occurs`, traceOk(r[s]), JSON.stringify(r[s]), s === "sta" ? "UCI-018" : "UCI-039");
    }
  },
};
