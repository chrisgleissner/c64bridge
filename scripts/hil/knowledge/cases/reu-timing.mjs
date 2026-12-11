// REU transfer timing (data/ultimate/reu.md "Timing, stall, size, wrap" and the differences table; data/gamedev/genres.md).
// CIA 2 timer A (PHI2 ticks at 1 MHz) times stash, fetch, verify and swap of 1,000 and 2,000 bytes with the screen blanked;
// the slope between the two lengths is the cost per byte, so the fixed overhead of a transfer cancels. The CPU speed is
// measured by a loop of known CPU cycles. On the U64 and C64U the run repeats at CPU speed 2 and 3 MHz (Turbo Control Manual).
// One more fetch of 1,000 bytes starts at raster line 56 with the screen on.
import { costs, decodeTiming, LEN_BYTES, timingProgram } from "../reuTiming.mjs";

const CAT = "C64 and Cartridge Settings";
const TURBO = "U64 Specific Settings";
const HELD = { 1: 16, 2: 8, 3: 5 }; // PAL raster lines for 1,000 bytes at 1, 2 and 3 MHz (data/gamedev/genres.md)

export function judgeRun(t, c, target, mhz) {
  const vice = target === "vice";
  const out = [];
  const add = (key, ok, detail, ids) => out.push({ key, ok: Boolean(ok), detail, ids });
  const f2 = (n) => Math.round(n * 1000) / 1000;
  const label = `${mhz} MHz`;
  add(`CPU speed measured at ${label}: ${f2(t.speed)} CPU cycles per PHI2 tick`, Math.abs(t.speed - mhz) <= 0.1 * mhz, `${f2(t.speed)} cycles per tick`);
  for (const r of t.rows.filter((x) => !x.screen)) {
    // The next instructions after the write to $DF01 read the status and the timer: both see the finished transfer.
    add(`${label}: ${r.name} of ${r.n} bytes: the CPU waits for the whole transfer, which takes at least ${r.n} CPU cycles, and END OF BLOCK is set when the next instruction reads $DF00`, r.ticks >= (0.9 * r.n) / t.speed && (r.status & 0x40) !== 0 && (r.status & 0x20) === 0, `${r.ticks} ticks, status $${r.status.toString(16)}`, ["REU-002", "REU-060"]);
  }
  for (const name of ["stash", "fetch", "verify"]) {
    add(`${label}: ${name} costs 1 CPU cycle per byte (${f2(c[name].cyclesPerByte)})`, Math.abs(c[name].cyclesPerByte - 1) <= 0.05, `${f2(c[name].cyclesPerByte)} cycles per byte (slope ${f2(c[name].slope)} ticks)`, ["REU-095"]);
  }
  if (vice) add("VICE: swap costs 2 cycles per byte", Math.abs(c.swap.cyclesPerByte - 2) <= 0.1, `${f2(c.swap.cyclesPerByte)}`, ["REU-095", "REU-154"]);
  if (vice) for (const name of ["stash", "fetch", "verify"]) add(`VICE ${label}: ${name} costs 1 cycle per byte`, Math.abs(c[name].cyclesPerByte - 1) <= 0.05, `${f2(c[name].cyclesPerByte)}`, "REU-154");
  if (HELD[mhz]) add(`${label}: a 1,000-byte fetch moves ${mhz} byte${mhz > 1 ? "s" : ""} per PHI2 tick and holds the CPU for about ${HELD[mhz]} PAL raster lines (${f2(c.fetch.linesPer1000)})`, Math.abs(c.fetch.bytesPerTick - mhz) <= 0.1 * mhz && Math.round(c.fetch.linesPer1000) === HELD[mhz], `${f2(c.fetch.bytesPerTick)} bytes per tick, ${f2(c.fetch.linesPer1000)} lines`, ["REU-060"]);
  add(`${label}: a fetch of 1,000 bytes with the screen on (starting at raster line 56) takes more ticks than with the screen blanked`, c.screen.onTicks > c.screen.offTicks, `${c.screen.onTicks} against ${c.screen.offTicks} ticks`, vice ? ["REU-095", "REU-154"] : ["REU-060"]);
  return out;
}

export default {
  assertions: ["A:REU-002", "A:REU-060", "A:REU-095", "A:REU-154"],
  targets: ["u64", "c64u", "u2", "vice"],
  viceArgs: ["-reu", "-reusize", "16384"],
  description: "REU transfer time: the CPU waits for the transfer, 1 CPU cycle per byte for stash, fetch and verify (VICE swap 2), 16/8/5 raster lines per 1,000 bytes at 1/2/3 MHz, slower with the screen on",
  timeoutMs: 300000,
  async run(ctx) {
    const vice = ctx.target === "vice", turbo = ctx.target === "u64" || ctx.target === "c64u";
    if (ctx.target === "u2") ctx.notApplicable(["REU-154"], "stated for VICE");
    else if (!vice) ctx.notApplicable(["REU-154"], "stated for VICE");
    if (!vice) {
      await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
      await ctx.configSet(CAT, "REU Size", "16 MB");
    }
    const speeds = [1];
    let labels = {};
    if (turbo) {
      const info = (await ctx.rest("GET", `/v1/configs/${encodeURIComponent(TURBO)}/CPU%20Speed`)).json?.[TURBO]?.["CPU Speed"];
      for (const m of [2, 3]) labels[m] = (info?.values ?? []).find((v) => parseInt(String(v).replace(/\D+/g, ""), 10) === m);
      if (!labels[2] || !labels[3]) throw new Error(`CPU Speed values: ${JSON.stringify(info?.values)}`);
      speeds.push(2, 3);
      await ctx.configSet(TURBO, "Turbo Control", "Off");
    }
    const all = {};
    for (const mhz of speeds) {
      if (turbo && mhz > 1) {
        await ctx.configSet(TURBO, "Turbo Control", "Manual");
        await ctx.configSet(TURBO, "CPU Speed", labels[mhz]);
      }
      // The first seconds of a started program run at 1 MHz (forced window); the program waits 8 s (400 frames) first.
      const waitFrames = turbo && mhz > 1 ? 400 : 10;
      await ctx.runPrg(timingProgram({ waitFrames }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: waitFrames * 20 + 1000, timeoutMs: 30000 });
      const mem = await ctx.readmem(0xc000, LEN_BYTES);
      const t = decodeTiming(mem), c = costs(t);
      all[`${mhz}MHz`] = { speed: t.speed, calTicks: t.calTicks, costs: c, rows: t.rows };
      for (const k of judgeRun(t, c, ctx.target, mhz)) ctx.check(k.key, k.ok, k.detail, k.ids);
    }
    ctx.observe("timing", all);
    ctx.expect("timing", "reu.md Timing and differences table: 1 CPU cycle per byte for stash, fetch, verify; VICE swap 2; genres.md: 16, 8 and 5 raster lines per 1,000 bytes at 1, 2, 3 MHz");
  },
};
