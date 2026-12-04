import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";

const ASSEMBLY = path.join(REPO, "data/ultimate/bench/turbo-cpu.asm");
const DECODER = path.join(REPO, "scripts/turbo-bench.mjs");
const SPEEDS = {
  u64: [1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48],
  c64u: [1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64],
};

export function badTurboClockPoints(points, target) {
  return SPEEDS[target].flatMap((mhz, idx) => {
    const matching = points.filter((point) => point.idx === idx);
    const [point] = matching;
    const expected = mhz - Number(idx >= 14);
    if (matching.length === 1 && point.mhz === mhz && point.status !== 255 &&
        point.cond === "screen blank" && point.load === "RAM lda" &&
        point.interference === 0 && Math.abs(point.multiple - expected) < 0.2) return [];
    return [{ idx, mhz, expected, observed: matching }];
  });
}

export default {
  assertions: ["A:ULT-053", "A:ULT-053b"],
  targets: ["u64", "c64u"],
  needs: ["config:U64 Specific Settings"],
  description: "Blanked RAM loop cycles per phi2 at every turbo speed index",
  timeoutMs: 110_000,
  async run(ctx) {
    const c64u = ctx.target === "c64u";
    const category = "U64 Specific Settings";
    await ctx.configSet(category, "Turbo Control", c64u ? "C64U Turbo Registers" : "U64 Turbo Registers");
    const settings = { COND_MASK: "$02", VAR_MASK: "$01", SPEED_TABLE: c64u ? "2" : "1" };
    let src = fs.readFileSync(ASSEMBLY, "utf8");
    for (const [name, value] of Object.entries(settings)) {
      const setting = new RegExp(`^(${name}\\s*=\\s*)\\S+`, "m");
      if (!setting.test(src)) throw new Error(`Missing turbo benchmark parameter ${name}`);
      src = src.replace(setting, (_, prefix) => prefix + value);
    }
    await ctx.writemem(0xc005, [0]);
    await ctx.runPrg(src);
    // 16 indices × 3 repeats with one workload and one display condition.
    // Wait before reading RAM to avoid disturbing the timing loop.
    await ctx.sleep(50_000);
    const raw = await ctx.readmem(0xc000, 3840);
    if (raw.length !== 3840 || raw[5] !== 0xa5) throw new Error("Turbo clock benchmark did not finish before the capture");
    const file = ctx.artifact("turbo-clock.bin", raw);
    const decoded = JSON.parse(execFileSync(process.execPath, [DECODER, "--decode", file, "--json", "--out", ctx.artifactDir], { encoding: "utf8" }));
    const { header } = decoded;
    const expectedHeader = { version: 1, done: true, program: 1, idxMask: 0xffff, condMask: 2, varMask: 1, nrep: 3, useD031: 1, badbit: 0, speedTable: Number(settings.SPEED_TABLE) };
    if (Object.entries(expectedHeader).some(([key, value]) => header[key] !== value) || decoded.points.length !== 16) {
      throw new Error(`Unexpected turbo clock benchmark header: ${JSON.stringify(header)}`);
    }
    ctx.observe("points", decoded.points);
    ctx.expect("clock ratios", SPEEDS[ctx.target].map((mhz, idx) => mhz - Number(idx >= 14)));
    const bad = badTurboClockPoints(decoded.points, ctx.target);
    const passed = bad.length === 0;
    if (c64u) {
      ctx.notApplicable("ULT-053", "Ultimate 64 timing table");
      ctx.check("C64U ratios", passed, JSON.stringify(bad), "ULT-053b");
    } else {
      ctx.notApplicable("ULT-053b", "Commodore 64 Ultimate timing table");
      ctx.check("U64 ratios", passed, JSON.stringify(bad), "ULT-053");
    }
  },
};
