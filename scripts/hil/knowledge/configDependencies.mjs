// Live check of the configuration dependencies of src/ (src/ultimateConfigDependencies.ts): each category and item that
// the code uses exists with the allowed values the code writes or compares, and nothing the list denies to this product
// exists. Reads only: one GET per listed item of a category the device has.
import { ULTIMATE_CONFIG_DEPENDENCIES, CATEGORY_ALIASES, dependencyProblems } from "../../../dist/ultimateConfigDependencies.js";

/** Runs the check on ctx's device; `categories` is the list from GET /v1/configs. Returns the problems. */
export async function checkConfigDependencies(ctx, categories) {
  const items = {};
  // Every listed item of a category that the device has, also an item that the list denies to this product (the check
  // then reports it); a category can be reported under an alias.
  for (const d of ULTIMATE_CONFIG_DEPENDENCIES) {
    const actual = [d.category, ...(CATEGORY_ALIASES[d.category] ?? [])].find((name) => categories.includes(name));
    if (d.item === undefined || actual === undefined) continue;
    const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(actual)}/${encodeURIComponent(d.item)}`);
    items[`${actual}/${d.item}`] = r.status === 200 ? r.json?.[actual]?.[d.item] ?? null : null;
  }
  const problems = dependencyProblems(ctx.target, { categories, items });
  ctx.check("configuration dependencies", problems.length === 0, problems.join("; "));
  ctx.observe("configDependencies", `${ULTIMATE_CONFIG_DEPENDENCIES.length} entries, ${Object.keys(items).length} items read, ${problems.length} problems`);
  return problems;
}
