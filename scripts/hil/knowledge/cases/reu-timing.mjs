// REU transfer timing (data/ultimate/reu.md "Timing, stall, size, wrap" and the differences table; data/gamedev/genres.md).
// CIA 2 timer A (PHI2 ticks at 1 MHz) times stash, fetch, verify and swap of 1,000 and 2,000 bytes with the screen blanked;
// the slope between the two lengths is the cost per byte, so the fixed overhead of a transfer cancels. The CPU speed is
// measured by a loop of known CPU cycles. On the U64 and C64U the run repeats at CPU speed 2 and 3 MHz (Turbo Control Manual).
// One more fetch of 1,000 bytes starts at raster line 56 with the screen on.
import { CAL_CYCLES, costs, decodeTiming, LEN_BYTES, timingProgram } from "../reuTiming.mjs";

const CAT = "C64 and Cartridge Settings";
const TURBO = "U64 Specific Settings";
const CAL_EDGE = 8;
const HELD = { 1: 16, 2: 8, 3: 5 }; // PAL raster lines for 1,000 bytes at 1, 2 and 3 MHz (data/gamedev/genres.md)

/**
 * Judge one speed's run. The tolerances come from the measurement. CIA 2 timer A is read as whole PHI2 ticks, so a tick count has an
 * error of at most 1 tick and the difference of two counts at most 2. The CPU speed comes from a loop of 1,281 CPU cycles; the timer
 * also counts the `sta $dd0e` that starts it and the `lda $dd05` that reads it (4 cycles each, CAL_EDGE = 8 in all), so the loop
 * takes between 1,281 and 1,289 cycles of timer time. A cost per byte is judged within 5 %, which covers the 2-tick error over
 * 1,000 bytes (at most 0.6 % at 3 MHz) and the speed error (at most 0.7 %).
 */
export function judgeRun(t, c, target, mhz) {
  const vice = target === "vice";
  const out = [];
  const add = (key, ok, detail, ids) => out.push({ key, ok: Boolean(ok), detail, ids });
  const f2 = (n) => Math.round(n * 1000) / 1000;
  const label = `${mhz} MHz`;
  add(`CPU speed measured at ${label}: ${f2(t.speed)} CPU cycles per PHI2 tick`, t.calTicks >= CAL_CYCLES / mhz - 1 && t.calTicks <= (CAL_CYCLES + CAL_EDGE) / mhz + 1, `${f2(t.speed)} cycles per tick (${t.calTicks} ticks for ${CAL_CYCLES} cycles)`);
  for (const r of t.rows.filter((x) => !x.screen)) {
    // The next instructions after the write to $DF01 read the status and the timer: both see the finished transfer.
    add(`${label}: ${r.name} of ${r.n} bytes: the CPU waits for the whole transfer, which takes at least ${r.n} CPU cycles, and END OF BLOCK is set when the next instruction reads $DF00`, r.ticks >= r.n / t.speed - 1 && (r.status & 0x40) !== 0 && (r.status & 0x20) === 0, `${r.ticks} ticks, status $${r.status.toString(16)}`, ["REU-002", "REU-060"]);
  }
  for (const name of ["stash", "fetch", "verify"]) {
    add(`${label}: ${name} costs 1 CPU cycle per byte (${f2(c[name].cyclesPerByte)})`, Math.abs(c[name].cyclesPerByte - 1) <= 0.05, `${f2(c[name].cyclesPerByte)} cycles per byte (slope ${f2(c[name].slope)} ticks)`, ["REU-095"]);
  }
  // reu.vhd: a swap reads and writes both blocks, two cycles per byte.
  add(`${label}: swap costs 2 CPU cycles per byte (${f2(c.swap.cyclesPerByte)})`, Math.abs(c.swap.cyclesPerByte - 2) <= 0.1, `${f2(c.swap.cyclesPerByte)} cycles per byte`, vice ? ["REU-095", "REU-154"] : ["REU-095"]);
  if (vice) for (const name of ["stash", "fetch", "verify"]) add(`VICE ${label}: ${name} costs 1 cycle per byte`, Math.abs(c[name].cyclesPerByte - 1) <= 0.05, `${f2(c[name].cyclesPerByte)}`, "REU-154");
  if (HELD[mhz]) add(`${label}: a 1,000-byte fetch moves ${mhz} byte${mhz > 1 ? "s" : ""} per PHI2 tick and holds the CPU for about ${HELD[mhz]} PAL raster lines (${f2(c.fetch.linesPer1000)})`, Math.abs(c.fetch.ticks[1] - c.fetch.ticks[0] - 1000 / mhz) <= 2 && Math.round(c.fetch.linesPer1000) === HELD[mhz], `${f2(c.fetch.bytesPerTick)} bytes per tick, ${f2(c.fetch.linesPer1000)} lines`, ["REU-060"]);
  // A bad line makes the VIC take the bus for about 40 cycles; the fetch starts at raster 56 and lasts at least 5 lines, so it holds at least one (line 59).
  add(`${label}: a fetch of 1,000 bytes with the screen on (starting at raster line 56) takes at least 40 CPU cycles longer than with the screen blanked`, c.screen.onTicks - c.screen.offTicks >= 40 / t.speed, `${c.screen.onTicks} against ${c.screen.offTicks} ticks`);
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
