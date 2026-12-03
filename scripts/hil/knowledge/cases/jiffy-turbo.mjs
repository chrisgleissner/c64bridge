// Jiffy clock rate at turbo speeds (data/ultimate/uci.md "The jiffy clock keeps its rate under turbo (not verified)";
// pilot audit P13). With Turbo Control Manual the jiffy clock $A0-$A2 is read over REST 10 s apart at CPU Speed 1 MHz
// and at the highest speed, three times each. The CIA 1 timer counts phi2, so the rate should stay 60 per second.
import { performance } from "node:perf_hooks";

const jiffies = (b) => (b[0] << 16) | (b[1] << 8) | b[2];

export default {
  assertions: ["A:ULT-001"],
  // Not VICE: it has no turbo, and its emulation speed follows the host (and stops during monitor reads), so a host
  // clock comparison measures VICE, not the C64.
  targets: ["u64", "c64u"],
  description: "Jiffy clock $A0-$A2 over 10 s at CPU Speed 1 MHz and at the top speed (Turbo Control Manual), 3 times each",
  timeoutMs: 180000,
  async run(ctx) {
    const speeds = [" 1", ctx.info.product === "C64 Ultimate" ? "64" : "48"];
    const rates = {};
    for (const speed of speeds) {
      await ctx.configSet("U64 Specific Settings", "Turbo Control", "Manual");
      await ctx.configSet("U64 Specific Settings", "CPU Speed", speed);
      await ctx.sleep(1500);
      rates[speed] = [];
      for (let rep = 0; rep < 3; rep++) {
        const t0 = performance.now(); const a = jiffies(await ctx.readmem(0xa0, 3)); const t0e = performance.now();
        await ctx.sleep(10000);
        const t1 = performance.now(); const b = jiffies(await ctx.readmem(0xa0, 3)); const t1e = performance.now();
        const seconds = ((t1 + t1e) - (t0 + t0e)) / 2000;
        rates[speed].push({ delta: b - a, seconds: +seconds.toFixed(3), perSecond: +((b - a) / seconds).toFixed(2) });
      }
    }
    ctx.observe("rates", rates);
    ctx.expect("rate", "60 jiffies per second (600 +/- 3 in 10 s) at every CPU speed");
    for (const [speed, list] of Object.entries(rates)) {
      for (const r of list) ctx.check(`speed ${speed}`, Math.abs(r.perSecond - 60) < 0.5, JSON.stringify(r), "ULT-001");
    }
  },
};
