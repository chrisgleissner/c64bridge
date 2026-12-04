// Jiffy clock rate at turbo speeds (data/ultimate/uci.md "The jiffy clock keeps its rate under turbo"; pilot audit
// P13). With Turbo Control Manual a program runs with interrupts enabled (the KERNAL IRQ keeps the jiffy clock
// $A0-$A2) and counts a 32-bit loop counter at $C000-$C003. Jiffy clock and counter are read over REST 10 s apart at
// CPU Speed 1 MHz and at the highest speed, three times each. The counter rate shows that the speed took effect; the
// CIA 1 timer counts phi2, so the jiffy rate should stay 60 per second.
import { performance } from "node:perf_hooks";
import { BASIC_STUB } from "../device.mjs";

const jiffies = (b) => (b[0] << 16) | (b[1] << 8) | b[2];

// 9 CPU cycles per count (inc abs 6 + taken bne 3) apart from carries, KERNAL IRQ and badlines. The KERNAL IRQ costs a
// fixed number of CPU cycles per jiffy, so its share of time falls as the speed rises; the ratio of the counter rates is
// therefore a little above the cycle ratio (C64U 1.2.1: 63.84 against 63 cycles per phi2). The check (>= 0.9 x the
// cycle ratio) only shows that the speed took effect.
const program = `${BASIC_STUB}
start: lda #0
 sta $c000
 sta $c001
 sta $c002
 sta $c003
 cli
loop: inc $c000
 bne loop
 inc $c001
 bne loop
 inc $c002
 bne loop
 inc $c003
 jmp loop
`;

export default {
  assertions: ["A:ULT-001"],
  // Not VICE: it has no turbo, and its emulation speed follows the host (and stops during monitor reads), so a host
  // clock comparison measures VICE, not the C64.
  targets: ["u64", "c64u"],
  needs: ["config:U64 Specific Settings"],
  description: "Jiffy clock $A0-$A2 over 10 s at CPU Speed 1 MHz and at the top speed (Turbo Control Manual), 3 times each, with a counter loop that shows the CPU speed",
  timeoutMs: 180000,
  async run(ctx) {
    const top = ctx.info.product === "C64 Ultimate" ? "64" : "48";
    const speeds = [" 1", top];
    const rates = {};
    // Each value is timed by the host clock at the midpoint of its REST read. A read that a TCP reconnect delayed
    // (device.mjs retryingConnector, 2.5 s per attempt) has its midpoint far from the moment the device read the memory,
    // which on 2026-12-04 gave 53.4 and 66.6 jiffies per second. A read is therefore made again when it took longer than
    // SAMPLE_MS (normally 12-30 ms); half of SAMPLE_MS per end is at most 0.5 % of the 10 s interval.
    const SAMPLE_MS = 50;
    const slowReads = [];
    const timedRead = async (addr, len) => {
      for (let i = 1; i <= 5; i++) {
        const t = performance.now();
        const b = await ctx.readmem(addr, len);
        const elapsed = performance.now() - t;
        if (elapsed <= SAMPLE_MS) return { b, at: t + elapsed / 2 };
        slowReads.push(Math.round(elapsed));
      }
      throw new Error(`REST sampling at $${addr.toString(16).toUpperCase().padStart(4, "0")}: five reads exceeded ${SAMPLE_MS} ms (last ${slowReads.at(-1)} ms)`);
    };
    try {
      for (const speed of speeds) {
        await ctx.configSet("U64 Specific Settings", "Turbo Control", "Manual");
        await ctx.configSet("U64 Specific Settings", "CPU Speed", speed);
        await ctx.runPrg(program);
        // Past the 1 MHz window after the run_prg reset (hardware.md ULT-060: about 2.6 s after program start).
        await ctx.sleep(5000);
        rates[speed] = [];
        for (let rep = 0; rep < 3; rep++) {
          const j0 = await timedRead(0xa0, 3), c0 = await timedRead(0xc000, 4);
          await ctx.sleep(10000);
          const j1 = await timedRead(0xa0, 3), c1 = await timedRead(0xc000, 4);
          const seconds = (j1.at - j0.at) / 1000, delta = jiffies(j1.b) - jiffies(j0.b);
          const counts = (c1.b.readUInt32LE(0) - c0.b.readUInt32LE(0)) >>> 0;
          rates[speed].push({ delta, seconds: +seconds.toFixed(3), perSecond: +(delta / seconds).toFixed(2), countsPerSecond: Math.round(counts / ((c1.at - c0.at) / 1000)) });
        }
      }
    } finally {
      ctx.observe("rates", rates);
      if (slowReads.length) ctx.observe("slowReadsMadeAgainMs", slowReads);
    }
    ctx.expect("rate", "60 jiffies per second (600 +/- 3 in 10 s) at every CPU speed");
    for (const [speed, list] of Object.entries(rates)) {
      for (const r of list) ctx.check(`speed ${speed}`, Math.abs(r.perSecond - 60) < 0.5, JSON.stringify(r), "ULT-001");
    }
    // The top speed took effect: the counter ran at least 0.9 x (top - 1) times as fast as at 1 MHz (hardware.md
    // ULT-053: one cycle per phi2 less than the nominal factor at the top entry).
    const median = (l) => l.map((r) => r.countsPerSecond).sort((x, y) => x - y)[1];
    const ratio = median(rates[top]) / median(rates[" 1"]);
    ctx.observe("speedRatio", +ratio.toFixed(2));
    ctx.expect("speedRatio", `at least ${(0.9 * (Number(top) - 1)).toFixed(1)} (counter rate at ${top} MHz over 1 MHz)`);
    ctx.check(`CPU Speed ${top} took effect`, ratio >= 0.9 * (Number(top) - 1), `ratio ${ratio.toFixed(2)}`, "ULT-001");
  },
};
