// Items of the case light and keyboard LED categories as the C64U's configuration API lists them
// (data/ultimate/hardware.md "What the firmware modes show"). Reads only; no LED is written.
import { readItem } from "../config-item.mjs";

const CATEGORIES = { case: "LED Strip Settings", keyboard: "Keyboard Lighting" };

/**
 * Differences between the items of the two categories and the listed values. `items` maps group -> item -> { values, min, max }.
 * Returns an array of problems; an empty array means the statement holds.
 */
export function ledItemProblems(items) {
  const p = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const need = (cond, text) => { if (!cond) p.push(text); };
  for (const group of ["case", "keyboard"]) {
    for (const item of ["LedStrip Mode", "LedStrip Pattern", "Strip Intensity", "Fixed Color", "Color tint", "LedStrip SID Select", "LedStrip Auto SID Mode"]) {
      need(items[group]?.[item], `${group} lacks ${item}`);
    }
  }
  if (p.length) return p;
  const modes = ["Off", "Fixed Color", "SID Music", "Rainbow", "Rainbow Sparkle", "Sparkle", "Default", "Programmatic"];
  need(same(items.case["LedStrip Mode"].values, modes), `case modes ${items.case["LedStrip Mode"].values}`);
  need(same(items.keyboard["LedStrip Mode"].values, modes.filter((m) => m !== "Sparkle")), `keyboard modes ${items.keyboard["LedStrip Mode"].values}`);
  need(same(items.case["LedStrip Pattern"].values, ["SingleColor", "Left to Right", "Right to Left", "Serpentine", "Outward"]), `case patterns ${items.case["LedStrip Pattern"].values}`);
  need(same(items.keyboard["LedStrip Pattern"].values, ["Single Color", "Left to Right", "Right to Left", "Outward", "Circular"]), `keyboard patterns ${items.keyboard["LedStrip Pattern"].values}`);
  for (const group of ["case", "keyboard"]) {
    const i = items[group]["Strip Intensity"], c = items[group]["Fixed Color"].values;
    need(Number(i.min) === 0 && Number(i.max) === 31, `${group} intensity ${i.min}-${i.max}`);
    need(c?.length === 25 && c[0] === "Red" && c.at(-1) === "White", `${group} fixed colours ${c?.length} ${c?.[0]}..${c?.at(-1)}`);
  }
  return p;
}

/** The U64 family has one category: problems with its modes and patterns (ULT-120). `items` maps item -> { values }. */
export function u64StripProblems(items) {
  const p = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!items["LedStrip Mode"]) return ["no LedStrip Mode item"];
  if (!same(items["LedStrip Mode"].values, ["Off", "Fixed Color", "SID Music", "Rainbow", "Programmatic"])) p.push(`modes ${items["LedStrip Mode"].values}`);
  if (!same(items["LedStrip Pattern"]?.values, ["SingleColor", "Left to Right", "Right to Left"])) p.push(`patterns ${items["LedStrip Pattern"]?.values}`);
  return p;
}

export default {
  assertions: ["A:ULT-119", "A:ULT-120"],
  targets: ["c64u", "u64"],
  description: "LED Strip Settings and Keyboard Lighting items, modes, patterns, intensity range and fixed colours (read only)",
  noReset: true,
  timeoutMs: 60000,
  async run(ctx) {
    if (ctx.target === "u64") {
      const items = {};
      const categories = (await ctx.rest("GET", "/v1/configs")).json.categories;
      const ledCategories = categories.filter((c) => /led|light/i.test(c));
      const cat = await ctx.rest("GET", `/v1/configs/${encodeURIComponent("LED Strip Settings")}`);
      for (const item of ["LedStrip Mode", "LedStrip Pattern"]) { const r = await readItem(ctx, "LED Strip Settings", item); items[item] = { values: r.values }; }
      ctx.observe("ledItemsU64", { ledCategories, items, itemNames: Object.keys(cat.json?.["LED Strip Settings"] ?? {}) });
      ctx.expect("ledItemsU64", "ULT-120: one LED category, modes Off, Fixed Color, SID Music, Rainbow, Programmatic; patterns SingleColor, Left to Right, Right to Left");
      const problems = u64StripProblems(items);
      ctx.check("the U64 has one LED category with the modes and patterns of the document", ledCategories.length === 1 && ledCategories[0] === "LED Strip Settings" && problems.length === 0, `${ledCategories.join(",")} ${problems.join("; ")}`, "ULT-120");
      return;
    }
    const items = {};
    for (const [group, category] of Object.entries(CATEGORIES)) {
      items[group] = {};
      const cat = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(category)}`);
      ctx.check(`${category} exists`, cat.status === 200, `HTTP ${cat.status}`);
      for (const item of Object.keys(cat.json?.[category] ?? {})) {
        const r = await readItem(ctx, category, item);
        items[group][item] = { values: r.values, min: r.item?.min, max: r.item?.max };
      }
    }
    ctx.observe("ledItems", items);
    ctx.expect("ledItems", "both categories list modes, patterns, intensity 0-31, 25 fixed colours, tint, SID select and auto SID mode (hardware.md)");
    const problems = ledItemProblems(items);
    ctx.check("both LED categories list the items and values of the document", problems.length === 0, problems.join("; "), "ULT-119");
  },
};
