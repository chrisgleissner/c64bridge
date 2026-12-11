// Allowed values of configuration items that the served documents name (GDEV-123 to GDEV-126, TOOL-008), read from the
// device with GET /v1/configs/<category>/<item>. Read-only: nothing is changed.
import { readItem } from "../config-item.mjs";

const U64S = "U64 Specific Settings";
const C64S = "C64 and Cartridge Settings";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Verdicts of the claims on one target from the allowed values read: { turbo, speed, reu, mode, pref }. Exported for the unit test. */
export function evaluate(target, v) {
  const t = (x) => (x ?? []).map((s) => String(s).trim());
  const turbo = t(v.turbo), speed = t(v.speed);
  const label = target === "c64u" ? "C64U Turbo Registers" : "U64 Turbo Registers";
  const other = target === "c64u" ? "U64 Turbo Registers" : "C64U Turbo Registers";
  return {
    // GDEV-123: the register mode is `C64U Turbo Registers` on the C64U and `U64 Turbo Registers` on the Ultimate 64 family.
    turbo: [turbo.includes(label) && !turbo.includes(other) && turbo.includes("Off") && turbo.includes("Manual") && turbo.includes("TurboEnable Bit"), turbo.join("|")],
    // GDEV-124: the Ultimate 64 Elite offers 5 MHz and not 64 MHz; the C64 Ultimate offers 64 MHz and not 5 MHz.
    speed: [target === "c64u" ? speed.includes("64") && !speed.includes("5") : speed.includes("5") && !speed.includes("64"), speed.join(" ")],
    reu: [same(t(v.reu), ["Disabled", "Enabled", "GeoRAM Mode"]) && t(v.reuSize).length === 8 && t(v.reuSize)[0] === "128 KB" && t(v.reuSize)[7] === "16 MB", `${t(v.reu).join("|")}; size ${t(v.reuSize).join("|")}`],
    mode: [same(t(v.mode), ["PAL", "NTSC", "PAL-60", "NTSC-50", "PAL-60/L", "NTSC-50/L"]), t(v.mode).join("|")],
    pref: [same(t(v.pref), ["Auto", "Internal", "External", "Manual"]), t(v.pref).join("|")],
  };
}

export default {
  assertions: ["A:GDEV-123", "A:GDEV-124", "A:GDEV-125", "A:GDEV-126", "A:TOOL-008"],
  targets: ["u64", "c64u"],
  description: "Allowed values of Turbo Control, CPU Speed, RAM Expansion Unit, System Mode and Cartridge Preference read over REST",
  timeoutMs: 60_000,
  async run(ctx) {
    const v = {
      turbo: (await readItem(ctx, U64S, "Turbo Control")).values,
      speed: (await readItem(ctx, U64S, "CPU Speed")).values,
      reu: (await readItem(ctx, C64S, "RAM Expansion Unit")).values,
      reuSize: (await readItem(ctx, C64S, "REU Size")).values,
      mode: (await readItem(ctx, U64S, "System Mode")).values,
      pref: (await readItem(ctx, C64S, "Cartridge Preference")).values,
    };
    ctx.observe("allowedValues", v);
    const r = evaluate(ctx.target, v);
    ctx.check("GDEV-123 Turbo Control offers the register mode of the product", r.turbo[0], r.turbo[1], "GDEV-123");
    ctx.check("GDEV-124 CPU Speed offers 5 MHz and no 64 MHz (U64 Elite) or 64 MHz and no 5 MHz (C64U)", r.speed[0], r.speed[1], "GDEV-124");
    ctx.check("GDEV-125 RAM Expansion Unit values", r.reu[0], r.reu[1], "GDEV-125");
    ctx.check("GDEV-126 System Mode values", r.mode[0], r.mode[1], "GDEV-126");
    ctx.check("TOOL-008 Cartridge Preference values", r.pref[0], r.pref[1], "TOOL-008");
  },
};
