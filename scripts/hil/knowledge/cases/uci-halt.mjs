// The machine is halted during U64_SAVEMEM (data/ultimate/uci.md UCI-253; SoftwareIEC LOAD_EX is the same stop in the
// source). CIA 2 timers count phi2 cycles, which stop with the machine; CIA 1 TOD counts a clock that does not.
// Phase 1 (reference): a CPU loop until TOD reads 5 s. Phase 2: U64_SAVEMEM commands in a loop until TOD reads 5 s.
// With the machine halted for part of every command, phase 2 counts fewer phi2 cycles per TOD tenth than phase 1.
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { SAMPLE, TIMERS_ON, elapsed, labProgram, runLab } from "../uci-lab.mjs";
import { ftpQuote } from "../ftp.mjs";

export const FILE = "/Temp/kc-halt.bin";
/** BCD seconds and tenths bytes to tenths of a second. */
export const tenths = (sec, ten) => ((sec >> 4) * 10 + (sec & 15)) * 10 + (ten & 15);
/** Fewer than 95 % of the reference cycles per TOD tenth: more than 5 % lost, 2.5 times the 2 % TOD resolution of a 5 s span. */
export const LOSS = 0.05;

/** Verdict from the two phases: handled interrupts (and phi2 cycles, informational) and TOD tenths each. */
export function evaluate(ref, run, control) {
  const rate = (p) => p.irqs / p.tenths;
  const lost = 1 - rate(run) / rate(ref);
  const out = { refRate: rate(ref), runRate: rate(run), lost, halted: lost > LOSS, spanOk: ref.tenths >= 50 && run.tenths >= 50 };
  if (control) {
    out.controlLost = 1 - rate(control) / rate(ref);
    // The control must show the same metric dropping by far more than the limit, or a missing drop proves nothing.
    out.controlOk = out.controlLost > 0.5 && control.tenths >= 50;
  }
  return out;
}

/** 1000-cycle timer A interrupt of CIA 1; the handler counts at $C830 (phase 1) or $C832 (phase 2, selected by $F8). */
const IRQ_ON = ` lda #<irqh
 sta $0314
 lda #>irqh
 sta $0315
 lda #<999
 sta $dc04
 lda #>999
 sta $dc05
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #$81
 sta $dc0d
 lda #$11
 sta $dc0e
 cli
`;
const IRQ_OFF = ` sei
 lda #$7f
 sta $dc0d
 lda $dc0d
`;
const IRQ_HANDLER = `irqh: lda $dc0d
 ldx $e0
 inc $c830,x
 bne irqe
 inc $c831,x
irqe: jmp $ea81
`;

const TOD_SET = ` lda #0
 sta $dc0f
 lda #1
 sta $dc0b
 lda #0
 sta $dc0a
 sta $dc09
 sta $dc08
`;
const TOD_READ = (at) => ` lda $dc0b
 lda $dc0a
 lda $dc09
 sta ${at}
 lda $dc08
 sta ${at}+1
`;

/** Positive control: OPEN_TCP to 192.0.2.1 (TEST-NET-1, nobody answers) pushed with DMA ($81) keeps the C64 frozen for the whole connect timeout. */
export const CONTROL = [3, 7, 80, 0, ...ascii("192.0.2.1")];

export function program() {
  const body = ` lda #0
 sta $e0
 sta $c830
 sta $c831
 sta $c832
 sta $c833
 sta $c834
 sta $c835
${TIMERS_ON}${TOD_SET}${SAMPLE("$c800")}${IRQ_ON}
ref: lda $dc09
 cmp #5
 bcc ref
${SAMPLE("$c808")}${TOD_READ("$c804")}
 lda #2
 sta $e0
${TIMERS_ON}${TOD_SET}${SAMPLE("$c810")}
run: lda #<cmd
 sta cmdptr
 lda #>cmd
 sta cmdptr+1
 lda #${ascii(FILE).length + 3}
 sta cmdlen
 lda #0
 sta cmdlen+1
 lda #0
 sta outp
 lda #$c9
 sta outp+1
 jsr uci
 lda $dc09
 cmp #5
 bcc run
${SAMPLE("$c818")}${TOD_READ("$c814")}
 lda #4
 sta $e0
 lda #<ctl
 sta cmdptr
 lda #>ctl
 sta cmdptr+1
 lda #${CONTROL.length}
 sta cmdlen
 lda #0
 sta cmdlen+1
 lda #$81
 sta upush+1
${TOD_SET}
 jsr uci
 lda #$01
 sta upush+1
${TOD_READ("$c824")}${IRQ_OFF}`;
  const data = `${IRQ_HANDLER}ctl:\n .byte ${CONTROL.join(", ")}\ncmd:\n .byte 4, $0f\n .text "${FILE}"\n .byte 0\n`;
  return labProgram({ body, data });
}

export default {
  assertions: ["A:UCI-253"],
  targets: ["u64", "c64u"],
  description: "The machine is halted during U64_SAVEMEM: handled timer interrupts per TOD tenth fall against a CPU-loop reference",
  timeoutMs: 150000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    try {
      const mem = await runLab(ctx, program(), { length: 0x40, timeoutMs: 90000 });
      const at = (o) => [...mem.subarray(o, o + 4)];
      const ref = { cycles: elapsed(at(0), at(8)), irqs: mem[0x30] | (mem[0x31] << 8), tenths: tenths(mem[4], mem[5]) };
      const run = { cycles: elapsed(at(0x10), at(0x18)), irqs: mem[0x32] | (mem[0x33] << 8), tenths: tenths(mem[0x14], mem[0x15]) };
      const control = { irqs: mem[0x34] | (mem[0x35] << 8), tenths: tenths(mem[0x24], mem[0x25]) };
      const r = evaluate(ref, run, control);
      ctx.observe("halt", { ref, run, control, ...r });
      ctx.check("the reference loop and the U64_SAVEMEM loop each ran at least 5 s of TOD", r.spanOk, JSON.stringify({ ref, run }));
      ctx.check("positive control: while a DMA-frozen OPEN_TCP is in flight the handled timer interrupts per TOD tenth fall by more than half, so the metric sees a stopped machine", r.controlOk, JSON.stringify({ control, lost: r.controlLost }), "UCI-253");
      ctx.check(`during U64_SAVEMEM commands the handled timer interrupts per TOD tenth stay within ${LOSS * 100} % of a CPU loop (the machine keeps running)`, !r.halted && r.controlOk, JSON.stringify(r), "UCI-253");
    } finally {
      ftpQuote(HOSTS[ctx.target], `DELE ${FILE}`);
    }
  },
};
