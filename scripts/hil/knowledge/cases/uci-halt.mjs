// Each loop pass first deletes the file (DOS DELETE; a second U64_SAVEMEM over an existing file answers 87,DISK ERR on the U64), then saves.
// U64_SAVEMEM stops the machine for part of the time (data/ultimate/uci.md UCI-258; SoftwareIEC LOAD_EX stops it, UCI-252, source only).
// The first run of this case (UCI-253, "does not halt") passed on a loop whose saves failed with 87,DISK ERR after the first one; the case now checks every save. CIA 2 timers count phi2 cycles, which stop with the machine; CIA 1 TOD counts a clock that does not.
// Phase 1 (reference): a CPU loop until TOD reads 5 s. Phase 2: U64_SAVEMEM commands in a loop until TOD reads 5 s.
// With the machine halted for part of every command, phase 2 counts fewer phi2 cycles per TOD tenth than phase 1.
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { SAMPLE, TIMERS_ON, elapsed, labProgram, runLab } from "../uci-lab.mjs";
import { ftpGet, ftpList, ftpQuote } from "../ftp.mjs";

export const FILE = "/Temp/kc-halt.bin";
/** BCD seconds and tenths bytes to tenths of a second. */
export const tenths = (sec, ten) => ((sec >> 4) * 10 + (sec & 15)) * 10 + (ten & 15);
/**
 * A halt is reported when more than 5 % of the reference interrupts are lost. The 5 s spans resolve a lost tenth of a second at 2 %;
 * 5 % is a chosen limit above that resolution, not derived from the source. A loop of failing saves lost about 1 % on both devices.
 */
export const LOSS = 0.05;
/** Fewest U64_SAVEMEM commands the loop must have run: fewer would average the loss over too few command starts (a 5 s loop of 64 KB saves runs many more). */
export const MIN_COMMANDS = 3;
/** The file U64_SAVEMEM writes holds the 64 KB of C64 memory. */
export const SAVED_SIZE = 65536;

/** Verdict from the two phases: handled interrupts (and phi2 cycles, informational) and TOD tenths each. */
export function evaluate(ref, run, control, saves) {
  const rate = (p) => p.irqs / p.tenths;
  const lost = 1 - rate(run) / rate(ref);
  const out = { refRate: rate(ref), runRate: rate(run), lost, halted: lost > LOSS, spanOk: ref.tenths >= 50 && run.tenths >= 50 };
  if (saves) {
    // A no-op loop (wrong path, error answers) would keep the reference rate: the commands must have succeeded and written the file.
    out.savesOk = saves.commands >= MIN_COMMANDS && saves.failures === 0 && saves.fileSize === SAVED_SIZE;
  }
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
 sta $c836
 sta $c837
 sta $c838
 sta $c839
${TIMERS_ON}${TOD_SET}${SAMPLE("$c800")}${IRQ_ON}
ref: lda $dc09
 cmp #5
 bcc ref
${SAMPLE("$c808")}${TOD_READ("$c804")}
 lda #2
 sta $e0
${TIMERS_ON}${TOD_SET}${SAMPLE("$c810")}
run: lda #<del
 sta cmdptr
 lda #>del
 sta cmdptr+1
 lda #${ascii(FILE).length + 3}
 sta cmdlen
 lda #0
 sta cmdlen+1
 sta outp
 lda #$c9
 sta outp+1
 jsr uci
 lda #<cmd
 sta cmdptr
 lda #>cmd
 sta cmdptr+1
 lda #${ascii(FILE).length + 3}
 sta cmdlen
 lda #0
 sta cmdlen+1
 lda #0
 sta outp
 sta $c950
 sta $c951
 lda #$c9
 sta outp+1
 jsr uci
 inc $c836
 bne cn1
 inc $c837
cn1: lda $c950
 cmp #$30
 bne cfail
 lda $c951
 cmp #$30
 beq cok
cfail: lda $c838
 ora $c839
 bne cnf
 ldy #7
cfc: lda $c950,y
 sta $c840,y
 dey
 bpl cfc
cnf: inc $c838
 bne cok
 inc $c839
cok: lda $dc09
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
  const data = `${IRQ_HANDLER}ctl:\n .byte ${CONTROL.join(", ")}\ncmd:\n .byte 4, $0f\n .text "${FILE}"\n .byte 0\ndel:\n .byte 1, 9\n .text "${FILE}"\n .byte 0\n`;
  return labProgram({ body, data });
}

export default {
  assertions: ["A:UCI-258"],
  targets: ["u64", "c64u"],
  description: "The machine is stopped during U64_SAVEMEM: handled timer interrupts per TOD tenth fall against a CPU-loop reference; every save must succeed",
  timeoutMs: 150000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    try {
      const mem = await runLab(ctx, program(), { length: 0x50, timeoutMs: 90000 });
      const at = (o) => [...mem.subarray(o, o + 4)];
      const ref = { cycles: elapsed(at(0), at(8)), irqs: mem[0x30] | (mem[0x31] << 8), tenths: tenths(mem[4], mem[5]) };
      const run = { cycles: elapsed(at(0x10), at(0x18)), irqs: mem[0x32] | (mem[0x33] << 8), tenths: tenths(mem[0x14], mem[0x15]) };
      const control = { irqs: mem[0x34] | (mem[0x35] << 8), tenths: tenths(mem[0x24], mem[0x25]) };
      const fileBytes = ftpGet(HOSTS[ctx.target], FILE);
      const saves = { commands: mem[0x36] | (mem[0x37] << 8), failures: mem[0x38] | (mem[0x39] << 8), firstFailure: Buffer.from(mem.subarray(0x40, 0x48)).toString("latin1"), fileSize: fileBytes ? fileBytes.length : -1 };
      const r = evaluate(ref, run, control, saves);
      ctx.observe("halt", { ref, run, control, saves, ...r });
      ctx.check("the reference loop and the U64_SAVEMEM loop each ran at least 5 s of TOD", r.spanOk, JSON.stringify({ ref, run }));
      ctx.check("positive control: while a DMA-frozen OPEN_TCP is in flight the handled timer interrupts per TOD tenth fall by more than half, so the metric sees a stopped machine", r.controlOk, JSON.stringify({ control, lost: r.controlLost }), "UCI-258");
      ctx.check(`every U64_SAVEMEM command of the loop answered 00,OK (at least ${MIN_COMMANDS} commands) and the file holds ${SAVED_SIZE} bytes`, r.savesOk, JSON.stringify(saves), "UCI-258");
      ctx.check(`during DELETE and U64_SAVEMEM commands the handled timer interrupts per TOD tenth fall by more than ${LOSS * 100} % against a CPU loop: the machine is stopped for part of the time (the share of the DELETE is not separated)`, r.halted && r.controlOk && r.savesOk, JSON.stringify(r), "UCI-258");
    } finally {
      // The file is removed and its absence is checked: on the C64U /Temp is the RAM disk (no SD card on the bench).
      ftpQuote(HOSTS[ctx.target], `DELE ${FILE}`);
      ctx.check("the saved file is removed", !String(ftpList(HOSTS[ctx.target], "/Temp/") ?? "").split(/\r?\n/).includes(FILE.split("/").pop()), "kc-halt.bin is still in /Temp");
    }
  },
};
