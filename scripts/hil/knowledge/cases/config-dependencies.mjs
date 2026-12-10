// The configuration categories, items and values that c64bridge depends on (src/ultimateConfigDependencies.ts), checked
// on the live device of every Ultimate target, the U2 family included (issue #290). Reads only.
import { checkConfigDependencies } from "../configDependencies.mjs";

export default {
  assertions: [],
  targets: ["u64", "c64u", "u2"],
  description: "configuration dependencies of src/: categories, items and allowed values on the live device",
  noReset: true,
  timeoutMs: 120000,
  async run(ctx) {
    const all = await ctx.rest("GET", "/v1/configs");
    ctx.check("configuration categories", all.status === 200, `GET /v1/configs: ${all.status}`);
    await checkConfigDependencies(ctx, all.json?.categories ?? []);
  },
};
