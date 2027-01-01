// Poses side by side in one svg: a model draws them without counting columns, so they must play like the pictures of pixels.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";

const quiet = () => {};
const call = async (args) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poses-"));
  const result = await toolRegistry.invoke("c64_graphics", { outputDir: dir, name: "x", ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  });
  return { text: result.content[0].text, data: result.structuredContent ?? result.metadata, bin: fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => /\.(bin|chr)$/.test(f)))), inc: fs.readFileSync(path.join(dir, "x.inc"), "utf8") };
};
const box = (x, width = 4) => `<rect x='${x}' y='5' width='${width}' height='6' fill='#5'/>`;
const sheet = (...shapes) => `<svg viewBox='0 0 72 21'>${shapes.join("")}</svg>`;

test("[A:TOOL-998p] an svg with three poses side by side is an animation of three sprites", async () => {
  const { text, bin, inc } = await call({ op: "convert_sprites", svg: sheet(box(2), box(28), box(58)), anim: "@8fps" });
  assert.equal(bin.length, 3 * 64);
  assert.match(text, /"?anim1"?:\s*3|animations/);
  assert.match(inc, /x_anim_anim1 = 0/);
  // Each cell has its own box: columns 2-5, 4-7 and 10-13 of the cell.
  assert.deepEqual([0, 1, 2].map((i) => [...bin.subarray(i * 64 + 15, i * 64 + 18)]), [[0x3c, 0, 0], [0x0f, 0, 0], [0, 0x3c, 0]]);
});

test("[A:TOOL-998p] named sequences choose the poses, play them both ways and mirrored; equal poses are stored once", async () => {
  const { bin, inc } = await call({ op: "convert_sprites", svg: sheet(box(2), box(28), box(50)), anim: "walk: 1 2 3 2 @8fps; left: walk flip" });
  assert.match(inc, /x_anim_walk = /);
  assert.match(inc, /x_anim_left = /);
  // Pose 3 equals pose 1, so there are two poses and their mirror images.
  assert.equal(bin.length, 4 * 64);
});

test("[A:TOOL-998p] the pairs of a multicolor svg are settled without a warning", async () => {
  const { text, bin } = await call({ op: "convert_sprites", mode: "multicolor", svg: `<svg viewBox='0 0 24 21'>${box(3, 5)}<rect x='14' y='5' width='4' height='6' fill='#2'/></svg>` });
  assert.doesNotMatch(text, /pair/);
  assert.notEqual(bin[15] | bin[16], 0);
});

test("tiles take poses side by side as well", async () => {
  const { inc } = await call({ op: "convert_tiles", svg: "<svg viewBox='0 0 16 8'><rect x='0' y='2' width='8' height='2' fill='#6'/><rect x='8' y='4' width='8' height='2' fill='#6'/></svg>", anim: "flow: 1-2 @8fps" });
  assert.match(inc, /x_flow_anim_flow = 0/);
});

test("poses that touch at the edges of their cells stay poses and do not become one figure", async () => {
  const touching = sheet("<rect x='0' y='5' width='72' height='6' fill='#5'/>", box(4), box(30));
  assert.doesNotMatch((await call({ op: "convert_sprites", svg: touching, anim: "1-3 @8fps" })).text, /"figure"/);
  assert.match((await call({ op: "convert_sprites", svg: touching })).text, /"figure":"72 x 21 pixels/); // without anim: one figure of three sprites
});
