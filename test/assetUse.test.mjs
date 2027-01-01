// The answer of a converter names the labels of the include file, so that a model need not open it.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";

const quiet = () => {};
const run = async (args) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "use-"));
  const result = await toolRegistry.invoke("c64_graphics", { outputDir: dir, name: "hero", ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  });
  assert.ok(!result.isError, result.content[0].text);
  const shown = result.wire?.shown?.use ?? JSON.parse(result.content[0].text).use;
  return { use: shown, inc: fs.readFileSync(path.join(dir, "hero.inc"), "utf8") };
};
const box = (x) => `<rect x='${x}' y='4' width='5' height='6' fill='#5'/>`;

for (const [name, args, animated] of [
  ["one sprite", { op: "convert_sprites", svg: `<svg viewBox='0 0 24 21'>${box(4)}</svg>` }],
  ["animated sprites", { op: "convert_sprites", anim: "walk: 1-3 @8fps", svg: `<svg viewBox='0 0 72 21'>${box(4)}${box(30)}${box(60)}</svg>` }, "hero_step"],
  ["tiles", { op: "convert_tiles", pixels: "a:\n11111111\n1......1\n\nb:\n.1.1.1.1" }],
  ["animated tiles", { op: "convert_tiles", pixels: "water:\n..66....\n.6..6...\n\nanim flow: water left 2 @8fps" }, "hero_animate"],
]) {
  test(`the answer for ${name} names labels that the include file has, and the routine of an animation`, async () => {
    const { use, inc } = await run(args);
    const labels = [...new Set(use.match(/hero_\w+/g))];
    assert.ok(labels.length >= 3, use);
    for (const label of labels) assert.match(inc, new RegExp(`^${label}(:| =)`, "m"));
    assert.equal(/jsr (\w+)/.exec(use)?.[1], animated);
  });
}
