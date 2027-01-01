// Terrain and building materials by name: svg:"sand, mossy brick" in convert_tiles. src/assets/materials.ts.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { MATERIALS, MATERIAL_STEPS, paintMaterial } from "../src/assets/materials.js";
import { findPicture } from "../src/assets/pictures.js";

const quiet = () => {};
async function tiles(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "materials-"));
  const result = await toolRegistry.invoke("c64_graphics", { op: "convert_tiles", outputDir: dir, name: "x", ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  });
  assert.ok(!result.isError, result.content[0].text);
  const names = fs.readdirSync(dir);
  fs.rmSync(dir, { recursive: true });
  return { data: result.structuredContent.data, names };
}
const all = MATERIALS.flatMap((kind) => kind.versions.map((version, index) => ({ kind, version, index, name: `${version.word} ${kind.names[0]}`.trim() })));

test("[A:TOOL-998x] every material continues at all four sides: the place beyond a border is the place at the opposite one", () => {
  for (const { kind, index, version, name } of all) {
    for (const [w, h] of [[16, 16], [32, 32], [32, 16]]) {
      const tile = { w, h, t: 0 };
      const at = (x, y) => version.rule((Math.floor(x / 2) + 0.5) * 2, y + 0.5, tile);
      const wrong = Array.from({ length: w * h }, (_, p) => [p % w, Math.floor(p / w)]).filter(([x, y]) => [[x - w, y], [x + w, y], [x, y - h], [x, y + h]].some(([a, b]) => at(a, b) !== at(x, y)));
      assert.deepEqual(wrong.slice(0, 3), [], `${name} ${w}x${h}: ${wrong.length} pixels`);
    }
    const colors = new Set(paintMaterial(kind, index, 16, 16, 2)).size;
    assert.ok(colors >= 2 && colors <= 4, `${name} has ${colors} colours`);
  }
});

test("[A:TOOL-998x] each name and version is its own tile, and is found by its words", () => {
  const names = MATERIALS.flatMap((kind) => kind.names);
  assert.equal(new Set(names).size, names.length);
  for (const { kind, index, name } of all) {
    const found = findPicture(name, { tiles: true });
    assert.equal(found.material?.kind, kind, name);
    assert.equal(found.material.version, index, name);
  }
  for (const kind of MATERIALS) {
    const drawn = kind.versions.map((_, index) => paintMaterial(kind, index, 16, 16, 2).join());
    assert.equal(new Set(drawn).size, drawn.length, kind.names[0]);
  }
});

test("[A:TOOL-998x] the same word is a material in tiles and a thing in sprites", () => {
  for (const [word, picture] of [["brick", /^f:/], ["ice", /^f:/], ["grass", /^g:/], ["water", /^f:/]]) {
    assert.ok(findPicture(word, { tiles: true }).material, word);
    assert.match(findPicture(word).picture.id, picture);
  }
  assert.equal(findPicture("spiked wall", { tiles: true }).material, undefined, "a version that only the picture has");
  assert.ok(findPicture("sand").material, "no picture has this name");
});

test("[A:TOOL-998x] materials and pictures share one tile set without a clash; materials alone choose their background", async () => {
  const mixed = await tiles({ svg: "sand, water, grass, stone, palm tree, chest" });
  assert.equal(mixed.data.tiles, 6);
  assert.equal(mixed.data.background, 0);
  assert.deepEqual(mixed.data.clashes, []);
  const sand = await tiles({ svg: "sand" });
  assert.deepEqual(sand.data.clashes, []);
  const all6 = await tiles({ svg: "lava, brick, mossy stone, wood, ice, metal", tileWidth: 32, tileHeight: 32 });
  assert.deepEqual(all6.data.clashes, []);
  assert.deepEqual((await tiles({ svg: "sand, brick", background: 6, sharedColors: [1, 9] })).data.sharedColors, [1, 9]);
});

test("[A:TOOL-998x] animated water, or flow in anim, gives the steps of a movement that closes", async () => {
  const { data, names } = await tiles({ svg: "animated water, sand" });
  assert.ok(data.animatedChars > 0);
  assert.ok(names.includes("x.anim"));
  assert.equal((await tiles({ svg: "water, sand" })).data.animatedChars, undefined);
  assert.ok((await tiles({ svg: "lava, brick", anim: "flow: flow @4fps" })).data.animatedChars > 0);
  for (const kind of MATERIALS) kind.versions.forEach((version, index) => {
    const steps = Array.from({ length: MATERIAL_STEPS + 1 }, (_, step) => Buffer.from(paintMaterial(kind, index, 16, 16, 2, step / MATERIAL_STEPS)).toString("hex"));
    assert.equal(steps[0], steps[MATERIAL_STEPS], kind.names[0]);
    if (version.moves) assert.ok(new Set(steps).size > 1, `${version.word} ${kind.names[0]}`);
  });
});
