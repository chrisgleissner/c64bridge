// A REST memory read while the C64 sends to an IEC device can hang the sending program (data/ultimate/hardware.md
// "Pitfalls", ULT-187; issue #275). The KERNAL sends the last byte of a transfer with EOI: it releases CLK and waits
// at $ED55 without a timeout for the listener's 70 us DATA pulse (1541ultimate software/io/iec/iec_code.iec,
// RECEIVE_BYTE). A REST read is a DMA access that stops the CPU; a stop that covers the pulse makes the C64 miss it.
//
// A machine-code loop prints "A" and CR to the Ultimate's IEC printer (device 4, secondary address 7) and ends every
// pass with CLRCHN, so every pass sends one byte with EOI. It counts passes at $C100-$C102 and copies the jiffy clock
// ($A1/$A2) to $C103/$C104 in every pass (recorded only).
// Controls: 10 s without reads, then 100 GET /v1/info requests 30 ms apart; the loop must still run after each. Stimulus: 4 KB reads 30 ms apart; the loop must
// stop, with the C64 in the EOI wait ($A3 bit 7 set, CLK and DATA released, $ED57 on the stack).
// The printer writes ASCII into a scratch folder on /Temp, removed at the end.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftpList, makeScratch, removeScratch } from "../ftp.mjs";

const program = `${BASIC_STUB}
start: lda #0
 sta $c0ff
 sta $c100
 sta $c101
 sta $c102
 lda #1
 ldx #4
 ldy #7
 jsr $ffba
 lda #0
 ldx #0
 ldy #0
 jsr $ffbd
 jsr $ffc0
 lda #$a5
 sta $c0ff
loop: ldx #1
 jsr $ffc9
 lda #$41
 jsr $ffd2
 lda #$0d
 jsr $ffd2
 jsr $ffcc
 inc $c100
 bne count
 inc $c101
 bne count
 inc $c102
count: sei
 lda $a1
 sta $c103
 lda $a2
 sta $c104
 cli
 jmp loop
`;

const CONTROL_MS = 10000;
const STIMULUS_MS = 60000;

export default {
  assertions: ["A:ULT-187"],
  targets: ["u64", "c64u"],
  description: "REST reads while a program sends to the IEC printer: the KERNAL misses the EOI acknowledgement and waits at $ED55",
  timeoutMs: 180000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    if (leftover?.length) ctx.observe("scratchLeftover", leftover);
    const state = async () => {
      const [c0, c1, c2, l1, l2] = await ctx.readmem(0xc100, 5);
      const [, j1, j2] = await ctx.readmem(0xa0, 3);
      return { passes: c0 | (c1 << 8) | (c2 << 16), lastPass: (l1 << 8) | l2, now: (j1 << 8) | j2 };
    };
    // The loop runs if its pass count grows over a second without large reads. (The jiffy clock cannot tell: the
    // KERNAL send routine runs with interrupts disabled, so the clock stops while the loop waits.)
    try {
      await ctx.configSet("Printer Settings", "Output file", `/Temp/${SCRATCH_DIR}/printer`);
      await ctx.configSet("Printer Settings", "Output type", "ASCII");
      await ctx.configSet("Printer Settings", "Bus ID", "4");
      await ctx.configSet("Printer Settings", "IEC printer", "Enabled");
      await ctx.runPrg(program);
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 15000 });

      const before = await state();
      await ctx.sleep(CONTROL_MS);
      const after = await state();
      await ctx.sleep(1000);
      const later = await state();
      const rate = (after.passes - before.passes) / (CONTROL_MS / 1000);
      ctx.observe("control", { before, after, later, passesPerSecond: +rate.toFixed(1) });
      ctx.expect("control", "without reads the loop keeps sending (one EOI per pass) for 10 s");
      ctx.check("no reads for 10 s: the printing loop still runs", later.passes > after.passes && rate > 20, JSON.stringify({ after, later, rate }), "ULT-187");

      // Second control: REST requests that do not access C64 memory (GET /v1/info), at the pace of the stimulus.
      let infos = 0;
      for (let round = 0; round < 10; round++) {
        for (let i = 0; i < 10; i++, infos++) { await ctx.rest("GET", "/v1/info"); await ctx.sleep(30); }
      }
      await ctx.sleep(1000);
      const s1 = await state();
      await ctx.sleep(1000);
      const s2 = await state();
      ctx.observe("restWithoutMemoryAccess", { requests: infos, s1, s2 });
      ctx.check(`${infos} REST requests without memory access: the printing loop still runs`, s2.passes > s1.passes && s1.passes > later.passes, JSON.stringify({ later, s1, s2 }), "ULT-187");

      // Reads with gaps, so the CPU runs between them (back-to-back 4 KB reads keep it stopped nearly all the time);
      // after every ten reads, one second without reads shows whether the loop still runs.
      const end = Date.now() + STIMULUS_MS;
      let reads = 0, stopped = null;
      while (Date.now() < end) {
        for (let i = 0; i < 10; i++, reads++) { await ctx.readmem(0x0400, 4096); await ctx.sleep(30); }
        const s = await state();
        await ctx.sleep(1000);
        const t = await state();
        if (t.passes === s.passes) { stopped = t; break; }
      }
      ctx.observe("stimulus", { reads, stopped, ms: STIMULUS_MS - Math.max(0, end - Date.now()) });
      ctx.expect("stimulus", "4 KB REST reads 30 ms apart stop the loop in the KERNAL EOI wait at $ED55");
      ctx.check("REST reads while printing: the loop stops", stopped !== null, `${reads} reads`, "ULT-187");
      if (stopped) {
        const [a3] = await ctx.readmem(0xa3, 1);
        const [dd00] = await ctx.readmem(0xdd00, 1);
        const stack = await ctx.readmem(0x0100, 256);
        let ret = false;
        for (let i = 0; i < 255; i++) if (stack[i] === 0x57 && stack[i + 1] === 0xed) ret = true;
        const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
        ctx.observe("stoppedState", { a3: h(a3), dd00: h(dd00), stackHasED57: ret });
        ctx.check("the C64 waits for the EOI acknowledgement: $A3 bit 7 set, CLK and DATA released, no line driven by the C64, $ED57 on the stack",
          (a3 & 0x80) !== 0 && (dd00 & 0xc0) === 0xc0 && (dd00 & 0x38) === 0 && ret, `$A3 ${h(a3)}, $DD00 ${h(dd00)}, $ED57 on stack ${ret}`, "ULT-187");
      }
    } finally {
      // The reset ends the hung loop; a change of output type makes the printer close its file before it is deleted.
      await ctx.reset();
      await ctx.sleep(2000);
      await ctx.configSet("Printer Settings", "IEC printer", "Disabled");
      await ctx.configSet("Printer Settings", "Output type", "RAW");
      const names = String(ftpList(host, `/Temp/${SCRATCH_DIR}/`) ?? "").split(/\r?\n/).filter(Boolean);
      const left = removeScratch(host, "/Temp", names.filter((n) => !(leftover || []).includes(n)), leftover || []);
      ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
    }
  },
};
