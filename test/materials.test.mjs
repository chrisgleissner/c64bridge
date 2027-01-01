// Terrain and building materials by name: svg:"sand, mossy brick" in convert_tiles. src/assets/materials.ts.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { MATERIALS, MATERIAL_STEPS, colorsOf, paintMaterial } from "../src/assets/materials.js";
import { TRANSPARENT, luminance } from "../src/assets/model.js";
import { findPicture, parsePictureList } from "../src/assets/pictures.js";
import { nameSheet } from "../src/assets/pictureSheet.js";
import { tileColoring } from "../src/assets/tileColors.js";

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
  assert.equal(mixed.data.background, 7, "the pictures stand on the sand");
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

const GARDEN = "grass, gravel path, hedge, animated pond, wooden fence, tree, brick wall";
/** The tiles of a list, in the order of the list, as rows of multicolor pixels. */
async function drawnTiles(list, options = {}) {
  const sheet = await nameSheet(parsePictureList(list, { tiles: true }), { width: 16, height: 16, kind: "multicolor", ownColors: 8, ...options });
  const later = new Set(sheet.animations.flatMap(({ frames }) => frames.slice(1)));
  return { ...sheet, cells: sheet.blocks.filter((_, i) => !later.has(i)).map(({ data }) => Array.from(data)) };
}
const share = (cell, color) => cell.filter((one) => one === color).length / cell.length;
const light = (color) => luminance(color);
/** For each character of a tile the colours that are neither the background nor shared. */
const ownColors = (cell, paper, shared) => [0, 4, 64, 68].map((from) => [...new Set(Array.from({ length: 32 }, (_, i) => cell[from + Math.floor(i / 4) * 8 + (i % 4)]).filter((color) => color !== TRANSPARENT && color !== paper && !shared.includes(color)))]);

test("[A:TOOL-998x] surfaces of a map are calm: one plain colour with few marks, and a hedge is no grass", () => {
  const plain = (name) => { const { material } = findPicture(name, { tiles: true }); const cell = [...paintMaterial(material.kind, material.version, 16, 16, 2)]; return Math.max(...[...new Set(cell)].map((color) => share(cell, color))); };
  for (const name of ["grass", "dry grass", "sand", "path", "earth", "snow", "ice", "water", "deep water", "starry sky"]) assert.ok(plain(name) > 0.8, `${name}: ${plain(name)}`);
  assert.ok(plain("hedge") < 0.6, "the clumps of a hedge have light and shade");
});

test("[A:TOOL-998x] gravel is grey, bricks have light joints, and the rails of a fence go on in the next tile", () => {
  const cell = (name, t) => { const { material } = findPicture(name, { tiles: true }); return [...paintMaterial(material.kind, material.version, 16, 16, 2, t)]; };
  assert.ok(cell("gravel path").every((color) => [11, 12, 15].includes(color)));
  const brick = cell("brick wall");
  assert.ok(Array.from({ length: 16 }, (_, x) => brick[3 * 16 + x]).every((joint) => light(joint) > light(2) + 50));
  const fence = cell("wooden fence"), rows = Array.from({ length: 16 }, (_, y) => fence.slice(y * 16, y * 16 + 16));
  assert.equal(rows.filter((row) => !row.includes(TRANSPARENT)).length, 6, "two rails of three rows");
  assert.ok(share(fence, TRANSPARENT) > 0.25, "the ground shows between the posts");
});

test("[A:TOOL-997t] pictures of a list stand on its ground, each material keeps its colour, and background chooses another", async () => {
  const { cells, paper, shared, ground } = await drawnTiles(GARDEN);
  const [grass, gravel, hedge, pond, fence, tree, brick] = cells;
  assert.equal(paper, 5);
  assert.equal(ground, "grass");
  assert.ok(share(grass, 5) > 0.8 && share(gravel, 12) > 0.5 && share(pond, 6) > 0.8 && share(brick, 2) > 0.4);
  assert.ok(share(hedge, 5) > 0.4 && share(hedge, 0) > 0.2, "the gaps of the hedge are dark");
  assert.ok(share(fence, TRANSPARENT) > 0.25);
  // What a character can show: the background, the shared colours and one from 0 to 7.
  for (const cell of cells) for (const own of ownColors(cell, paper, shared)) assert.ok(own.length <= 1 && own.every((color) => color < 8), `${own}`);
  // A green tree on green grass has a line around it.
  const edge = tree.filter((color, p) => color !== TRANSPARENT && [p - 1, p + 1, p - 8, p + 8].some((q, i) => (i > 1 || Math.floor(q / 8) === Math.floor(p / 8)) && tree[q] === TRANSPARENT));
  assert.ok(edge.length > 10 && !edge.includes(5), `edge ${edge}`);
  assert.equal((await drawnTiles("tree, chest, brick wall")).paper, 0, "without a ground they stand on black");

  const { data } = await tiles({ svg: GARDEN });
  assert.equal(data.background, 5);
  assert.match(data.ground, /^pictures stand on grass, background 5; background:"0"/);
  assert.match(data.more, /background:"5", sharedColors/);
  assert.deepEqual(data.clashes, []);
  assert.equal(data.warnings, undefined);
  const black = await tiles({ svg: GARDEN, background: "0" });
  assert.equal(black.data.background, 0);
  assert.equal(black.data.ground, undefined);
});

test("[A:TOOL-997t] lists of other games keep the surface of each material and bring in no strange hue", async () => {
  const lists = [
    ["sand, sea, wooden planks, brick wall, barrel", { 0: 7, 1: 6, 2: 8, 3: 2 }], ["floor tiles, dungeon wall, lava, torch, skull", { 0: 12, 1: 12 }],
    ["snow, ice, deep water, pine tree, snowman", { 0: 1, 1: 3, 2: 6 }], ["metal, starry sky, grate, conveyor belt, computer", { 0: 12, 1: 0 }],
  ];
  for (const [list, bases] of lists) {
    const { cells } = await drawnTiles(list);
    for (const [index, base] of Object.entries(bases)) {
      const cell = cells[index];
      assert.ok(share(cell, base) >= 0.4, `${list.split(", ")[index]} in "${list}": ${[...new Set(cell)]}`);
    }
  }
  // Lava without orange: glowing seams between dark plates.
  const lava = (await drawnTiles("floor tiles, dungeon wall, lava, torch, skull")).cells[2];
  assert.ok(share(lava, 7) > 0.15 && share(lava, 11) > 0.4, `${[...new Set(lava)]}`);
});

test("[A:TOOL-997t] a mark without a fitting colour goes, rather than become one of another hue", () => {
  const coloring = tileColoring([6, 14, 3], [0.88, 0.1, 0.02]);
  assert.deepEqual(coloring([0, 6, 14, 3]).colors, [6, 14, 3]);
  assert.deepEqual(coloring([6, 2, 8, 9]).colors, [6, 6, 6]);
  assert.equal(coloring([6, 8, 15, 9]).colors[1], 15);
});

test("[A:TOOL-998x] a colour word changes the light and the shadow of a material with its surface", () => {
  const { material, color } = findPicture("blue roof", { tiles: true });
  assert.equal(color, undefined, "a version of its own");
  assert.equal(material.version, 1);
  const roof = MATERIALS.find(({ names }) => names.includes("roof")).versions[0];
  assert.deepEqual(colorsOf(roof, 5), [5, 13, 0]);
  const brick = MATERIALS.find(({ names }) => names.includes("brick")).versions[0];
  assert.deepEqual(colorsOf(brick, 6), [6, 14, 15], "the joints stay grey");
});

test("[A:TOOL-997u] an animated tile keeps its place in the list", async () => {
  for (const list of ["grass, animated water, sand", "animated water, grass, sand", "grass, sand, animated water"]) {
    const { cells, animations } = await drawnTiles(list);
    const at = list.split(", ").findIndex((name) => name.includes("water"));
    assert.equal(animations.length, 1);
    assert.equal(cells.length, 3);
    assert.ok(share(cells[at], 6) > 0.8, list);
    assert.ok(share(cells[list.split(", ").indexOf("grass")], 5) > 0.8, list);
  }
});

test("[A:TOOL-997t] waves are seen in every tile set, and hires tiles show their pattern in one ink", async () => {
  const { blocks, animations } = await drawnTiles("sand, cliff, cactus, animated water, palm tree, path, skull, hay");
  assert.equal(new Set(animations[0].frames.map((frame) => blocks[frame].data.join())).size, MATERIAL_STEPS);
  const hires = await drawnTiles("grass, gravel, brick wall, hedge", { kind: "hires", paper: 0 });
  assert.deepEqual(hires.cells.map((cell) => [...new Set(cell)].sort((a, b) => a - b)), [[0, 5], [0, 12], [0, 2], [0, 5]]);
});

test("[A:TOOL-997t] pictures among surfaces keep their main colour and a dark line, with an own colour for each character", async () => {
  const lists = [
    ["sand, cliff, cactus, water, palm tree, path, skull, hay", { 2: 5, 4: 5, 6: 1 }], ["earth, grass, wheat, white fence, cow, chicken, tractor, pumpkin", { 4: 1 }],
    ["floor tiles, dungeon wall, mossy stone wall, lava, door, torch, chest, skull", { 4: 8, 6: 8, 7: 1 }], ["sand, sea, wooden planks, cobblestone, barrel, anchor, sailboat, brick wall", { 4: 8 }],
    ["jungle, earth, river, grass, mossy stone, tree, snake, banana", { 5: 5, 6: 5, 7: 7 }], ["cobblestone, castle wall, red carpet, crown, shield, key", { 3: 7, 5: 7 }],
  ];
  let several = 0;
  for (const [list, mains] of lists) {
    const { cells, paper, shared } = await drawnTiles(list);
    for (const cell of cells) for (const own of ownColors(cell, paper, shared)) { assert.ok(own.length <= 1 && own.every((color) => color < 8), `${list}: ${own}`); }
    for (const [index, main] of Object.entries(mains)) {
      const name = `${list.split(", ")[index]} in "${list}"`, drawn = cells[index].filter((color) => color !== TRANSPARENT);
      assert.ok(share(drawn, main) > 0.25, `${name}: ${[...new Set(drawn)]}`);
      const edge = cells[index].filter((color, p) => color !== TRANSPARENT && [p - 8, p + 8].some((q) => cells[index][q] === TRANSPARENT));
      assert.ok(edge.filter((color) => light(color) < light(paper) - 20 || color === 0).length > edge.length * 0.8, `${name}: line ${edge}`);
    }
    several += cells.filter((cell) => new Set(ownColors(cell, paper, shared).flat()).size > 1).length;
  }
  assert.ok(several > 0, "characters of one picture have different own colours");
  const whole = await drawnTiles(GARDEN, { whole: true });
  for (const cell of whole.cells) assert.ok(new Set(ownColors(cell, whole.paper, whole.shared).flat()).size <= 1, "colorMode tile");
});

test("[A:TOOL-997t] marks are light or dark neighbours of their surface: no brown waves, no red joints", () => {
  assert.ok(!tileColoring([6, 14, 3], [0.88, 0.1, 0.02], true)([7, 8, 9, 6]).colors.some((color) => [8, 9].includes(color)));
  assert.deepEqual(tileColoring([12, 15, 11], [0.6, 0.15, 0.25])([12, 7, 8, 2]).colors, [12, 12, 12]);
  assert.equal(tileColoring([12, 15, 11], [0.6, 0.15, 0.25])([12, 7, 8, 0]).colors[2], 0);
});

test("[A:TOOL-998x] names of two words mean the material of the first: a log wall is no brick, a frozen lake no water", () => {
  const named = (name) => { const { material, unknown } = findPicture(name, { tiles: true }); assert.ok(material && !unknown, `${name}: ${unknown}`); return `${material.kind.versions[material.version].word} ${material.kind.names[0]}`.trim(); };
  const expected = {
    ice: "frozen lake, frozen pond, icy water, ice wall, ice floor", "log wall": "log wall, log cabin wall, timber wall", wood: "wooden wall, plank wall, wooden path",
    "bamboo wall": "bamboo wall", metal: "metal wall, steel wall", palisade: "palisade", crystal: "crystal wall", "glass wall": "glass wall", "brown stone": "mud wall",
    "stone path": "stone path", "sandy path": "sandy path, sand path", path: "path, dirt path, dirt road", cobble: "cobbled path, cobblestone path", snow: "snowy path, deep snow", stone: "stone wall", brick: "brick wall, wall",
    "block stone": "stone brick, concrete wall", "large floor": "stone floor, dungeon floor", "muddy earth": "mud, river bank", "dark grass": "forest floor, moss", "flowery grass": "flower bed", "thatched roof": "straw roof", "iron fence": "iron bars, prison bars",
    "cracked stone": "cracked stone wall", "autumn leaves": "leaf litter",
  };
  for (const [material, names] of Object.entries(expected)) for (const name of names.split(", ")) assert.equal(named(name), material, name);
  assert.ok(!findPicture("frozen lake", { tiles: true }).material.kind.versions[0].moves);
});

test("[A:TOOL-997t] pictures stand on the first ground of the list, and lava keeps its glow", async () => {
  const harbour = await drawnTiles("sand, sea, wooden planks, cobblestone, barrel, anchor, sailboat, brick wall");
  assert.equal(harbour.paper, 7, "the pictures stand on sand, not in boxes of the grey of the cobbles");
  const dungeon = await drawnTiles("floor tiles, dungeon wall, mossy stone wall, lava, door, torch, chest, skull");
  assert.ok(share(dungeon.cells[3], 7) > 0.05, "yellow in the lava");
});
