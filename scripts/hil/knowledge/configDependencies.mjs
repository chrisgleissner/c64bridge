// Live check of the configuration dependencies of src/ (src/ultimateConfigDependencies.ts): each category and item that
// the code uses exists with the allowed values the code writes or compares, and nothing the list denies to this product
// exists. Reads only: one GET per listed item of a category the device has.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../session.mjs";

// The module is loaded from its TypeScript source, as device.mjs loads the assembler: the case then depends on a tracked
// file (the ledger records its blob), not on an ignored build output in dist/.
let dependencyModule;
async function loadDependencies() {
  if (!dependencyModule) {
    const { tsImport } = await import("tsx/esm/api");
    dependencyModule = await tsImport(pathToFileURL(path.join(REPO, "src/ultimateConfigDependencies.ts")).href, import.meta.url);
  }
  return dependencyModule;
}

/** Runs the check on ctx's device; `categories` is the list from GET /v1/configs. Returns the problems. */
export async function checkConfigDependencies(ctx, categories) {
  const { ULTIMATE_CONFIG_DEPENDENCIES, CATEGORY_ALIASES, dependencyProblems } = await loadDependencies();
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
