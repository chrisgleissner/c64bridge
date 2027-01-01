// Background tiles that are drawn in C64 pixels: draw:"wet sand, wooden jetty" in convert_tiles, multicolor at 16x16.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { allTiles, packedTiles, readTiles } from "../scripts/pictures/tiles.mjs";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { MATERIAL_STEPS, paintMaterial } from "../src/assets/materials.js";
import { TRANSPARENT } from "../src/assets/model.js";
import { MOTION_NAMES } from "../src/assets/pictureMotion.js";
import { findPicture, parsePictureList, pictureReport } from "../src/assets/pictures.js";
import { nameSheet } from "../src/assets/pictureSheet.js";
import { pixelSprites } from "../src/assets/pixelSprites.js";
import { convertSprites } from "../src/assets/sprites.js";
import { withPixelTiles } from "../src/assets/pixelTiles.js";

const quiet = () => {};
async function call(op, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiles-"));
  try {
    const result = await toolRegistry.invoke("c64_graphics", { op, ...args, outputDir: dir, name: "x" }, {
      client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
    }).catch((error) => unknownErrorResult(error));
    assert.notEqual(result.isError, true, result.content[0].text);
    return { data: result.structuredContent.data, text: result.content[0].text };
  } finally { fs.rmSync(dir, { recursive: true }); }
}
/** The tiles of a list as 128 colours each, TRANSPARENT where the ground shows. */
async function drawn(list, options = {}) {
  const sheet = await nameSheet(withPixelTiles({ names: parsePictureList(list, { tiles: true }) }).names, { width: 16, height: 16, kind: "multicolor", ownColors: 8, ...options });
  return { ...sheet, cells: sheet.blocks.map(({ data }) => Array.from(data)) };
}
const tiles = allTiles(), surfaces = tiles.filter(({ colors }) => colors), things = tiles.filter(({ colors }) => !colors);
const named = (name) => findPicture(name, { tiles: true });
const picturesOf = ({ still, moves }) => [still, ...Object.values(moves).flat()];
const different = (a, b) => a.filter((one, i) => one !== b[i]).length;
const BEACH = "sand, wet sand, sea with moving water, palm tree, rock, wooden jetty, parasol, grass";

test("[A:TOOL-996y] the drawn tiles are packed as the sources say, in a small file", () => {
  const packed = fs.readFileSync(new URL("../data/graphics/tiles.bin", import.meta.url));
  assert.ok(packed.length < 12_000, `${packed.length} bytes`);
  assert.deepEqual(JSON.parse(brotliDecompressSync(packed).toString("utf8")), JSON.parse(JSON.stringify(packedTiles())));
  assert.ok(tiles.length >= 65, `${tiles.length} tiles`);
});

test("a tile source with a wrong row, sign or line is refused", () => {
  const rows = (count, row = "........") => `~ sand 718 ground\n${`${row}\n`.repeat(count)}`;
  assert.equal(readTiles(rows(16)).length, 1);
  for (const text of [rows(15), rows(17), rows(16, "...3...."), rows(16, "......."), `${rows(16)}- 3\n........\n`, `${rows(16)}what\n`, `= jetty\n${"..__....\n".repeat(16)}`]) assert.throws(() => readTiles(text, "a.txt"), /a\.txt:\d+/);
});

test("[A:TOOL-996y] every drawn tile is found by its name and its synonyms, and by words that are true of it", () => {
  for (const { name, colors, still, also, facts } of tiles) for (const word of [name, ...also]) {
    const found = named(word);
    assert.equal(found.unknown, undefined, word);
    if (colors) {
      const version = found.material?.kind.versions[found.material.version];
      const parts = Array.from({ length: 128 }, (_, p) => version?.rule((p % 8) * 2 + 1, Math.floor(p / 8) + 0.5, { w: 16, h: 16, t: 0 }));
      assert.deepEqual(parts, [...still].map((sign) => (sign === "." ? 0 : sign === "_" ? -1 : Number(sign))), word);
    } else {
      assert.equal(found.tile, name, word);
      for (const fact of facts) { const more = named(`${fact} ${word}`); assert.ok(more.unknown === undefined, `${fact} ${word}: ${more.unknown}`); }
    }
  }
  // The names of the sprites find their usual picture as before, and a name that only the tiles have is a picture too.
  for (const { name } of things) assert.equal(findPicture(name).tile, undefined, name);
  assert.ok(findPicture("jetty").picture.shapes.length >= 3);
  // Another version of the subject is not the drawn one.
  assert.equal(named("dead tree").tile, undefined);
  assert.equal(named("dead tree").unknown, undefined);
  assert.equal(named("red parasol").tile, "parasol");
});

test("[A:TOOL-996y] surfaces repeat: the rows and columns that meet differ no more than neighbouring ones inside", () => {
  for (const { name, still, colors } of surfaces) {
    const row = (y) => [...still.slice((y % 16) * 8, (y % 16) * 8 + 8)], column = (x) => Array.from({ length: 16 }, (_, y) => still[y * 8 + (x % 8)]);
    const rows = Array.from({ length: 16 }, (_, y) => different(row(y), row(y + 1))), columns = Array.from({ length: 8 }, (_, x) => different(column(x), column(x + 1)));
    assert.ok(rows[15] <= Math.max(...rows.slice(0, 15)), `${name}: rows ${rows}`);
    assert.ok(columns[7] <= Math.max(...columns.slice(0, 7)), `${name}: columns ${columns}`);
    assert.equal(named(name).material.kind.versions[named(name).material.version].colors, colors);
  }
});

test("[A:TOOL-996y] no tile is a flat area, neither as it is drawn nor with the colours of a set", async () => {
  for (const tile of tiles) for (const picture of picturesOf(tile)) {
    const counts = new Map();
    for (const sign of picture) counts.set(sign, (counts.get(sign) ?? 0) + 1);
    assert.ok(counts.size >= 2 && Math.max(...counts.values()) <= 0.95 * 128, `${tile.name}: ${[...counts]}`);
  }
  for (const list of [BEACH, "grass, ice, snow, mud, water, tree", "stone floor, castle wall, lava, torch, ice, wet sand", "moon ground, starry sky, metal panel, glass wall, ice, energy field", ...surfaces.map(({ name }) => `grass, ${name}, tree`)]) {
    const { cells } = await drawn(list);
    cells.forEach((cell, i) => assert.ok(new Set(cell).size >= 2, `${list.split(", ")[i]} in "${list}" is flat`));
  }
});

test("[A:TOOL-996y] one call draws a beach: nothing is missing, no word is lost, and the sea moves", async () => {
  const { data, text } = await call("convert_tiles", { draw: BEACH });
  assert.equal(data.missing, undefined);
  assert.doesNotMatch(text, /no version|is drawn as a plain|drawn without/);
  assert.equal(data.tiles, 8);
  assert.ok(data.animatedChars > 0);
  assert.deepEqual(data.clashes, []);
  assert.equal(data.background, 7, "the things stand on the sand");
  const items = parsePictureList("wet sand, wooden jetty, wooden floor", { tiles: true });
  assert.ok(items.every(({ unknown }) => unknown === undefined));
  assert.doesNotMatch(pictureReport(items).versions ?? "", /no version/);
});

test("[A:TOOL-996y] a character has the background, the two shared colours and one from 0 to 7", async () => {
  for (const list of [BEACH, "stone floor, castle wall, torch, door, treasure chest, spikes, barrel", ...things.map(({ name }) => `grass, water, ${name}, brick`)]) {
    const { cells, paper, shared } = await drawn(list);
    for (const cell of cells) for (const from of [0, 4, 64, 68]) {
      const own = new Set(Array.from({ length: 32 }, (_, i) => cell[from + Math.floor(i / 4) * 8 + (i % 4)]).filter((color) => color !== TRANSPARENT && color !== paper && !shared.includes(color)));
      assert.ok(own.size <= 1 && [...own].every((color) => color < 8), `${list}: ${[...own]}`);
    }
  }
});

test("[A:TOOL-996y] hires and another size keep the usual picture, and a colour word changes the main colour of a tile", async () => {
  const { data } = await call("convert_tiles", { draw: "parasol, jetty, palm tree", tileWidth: 32, tileHeight: 32 });
  assert.equal(data.tiles, 3);
  assert.deepEqual(data.clashes, []);
  assert.equal((await call("convert_tiles", { draw: "grass, parasol, jetty", mode: "hires" })).data.tiles, 3);
  const [{ cells: [, red] }, { cells: [, blue] }] = [await drawn("sand, parasol"), await drawn("sand, blue parasol")];
  assert.ok(red.includes(2) && !blue.includes(2) && blue.includes(6), `${[...new Set(blue)]}`);
});

test("[A:TOOL-996z] what flows and burns has key pictures or moves as a whole, and the round closes", async () => {
  for (const { name, moves } of surfaces) {
    if (!Object.keys(moves).length) continue;
    const { material } = named(name);
    const steps = Array.from({ length: MATERIAL_STEPS + 1 }, (_, step) => paintMaterial(material.kind, material.version, 16, 16, 2, step / MATERIAL_STEPS).join());
    assert.equal(steps[0], steps[MATERIAL_STEPS], name);
    assert.equal(new Set(steps).size, MATERIAL_STEPS, name);
  }
  for (const { name, moves } of things) for (const [move, keys] of Object.entries(moves)) {
    assert.ok(MOTION_NAMES.includes(move), `${name} ${move}`);
    assert.ok(new Set(keys).size >= 2, `${name} ${move}`);
  }
  const fire = await drawn("grass, campfire, torch", { anim: "campfire: flicker; torch: flicker" });
  assert.equal(fire.animations.length, 2);
  for (const { frames } of fire.animations) assert.ok(new Set(frames).size >= 3);
  // A movement without key pictures bends the drawn pixels.
  const sway = await drawn("grass, palm tree", { anim: "palm tree: sway" });
  assert.ok(new Set(sway.animations[0].frames).size >= 2);
});

test("[A:TOOL-996w] a step without a pixel of its own colour takes that of its movement", async () => {
  // Four frames in one row: two steps of one picture (own colour 15, then none) and two of another (none, then 5).
  const pixels = Int8Array.from({ length: 96 * 21 }, (_, p) => { const x = p % 96, frame = Math.floor(x / 24); return x % 24 < 4 ? 0 : x % 24 < 8 ? 1 : x % 24 < 12 ? [15, 1, 0, 5][frame] : -1; });
  const own = (sameColors) => convertSprites({ image: { width: 96, height: 21, pixels }, mode: "multicolor", sharedColors: [0, 1], sameColors }).set.sprites.map(({ color }) => color);
  assert.deepEqual(own([0, 0, 1, 1]), [15, 15, 5, 5]);
  assert.deepEqual(own(false), [15, 1, 1, 5], "single pictures have no colour to share");
  const sheet = await nameSheet(parsePictureList("cow, heart"), { width: 24, height: 21, kind: "multicolor", sprites: true, anim: "hop: hop @8fps; left: hop flip" });
  for (const { frames } of sheet.animations) assert.equal(new Set(frames.map((frame) => sheet.groups[frame])).size, 1);
  assert.equal(new Set(sheet.groups).size, 2);
});

test("[A:TOOL-996w] the steps of a movement have one own colour, also beside other sprites and when a step shows none", async () => {
  for (const svg of ["skeleton, cow", "skeleton", "viking, skeleton, ghost"]) {
    const { data } = await call("convert_sprites", { svg, anim: "walk: walk @8fps; left: walk flip" });
    const colors = [data.colors].flat();
    assert.ok(colors.length === 1 || new Set(colors).size <= svg.split(", ").length, `${svg}: ${colors}`);
  }
  // Every sprite that walks, in a list with another one.
  for (const sprite of pixelSprites().values()) {
    if (!sprite.moves.has("walk") || sprite.name === "cow") continue;
    const { data } = await call("convert_sprites", { svg: `${sprite.name}, heart`, anim: "walk: walk @8fps" });
    const own = new Set([data.colors].flat());
    assert.ok(own.size <= 2, `${sprite.name}: ${data.colors}`);
  }
  const walk = pixelSprites().get(findPicture("skeleton").picture.id).moves.get("walk");
  assert.equal(new Set(walk.map(String)).size, 4, "four key pictures");
  // In profile, with clear steps and swinging arms: the legs are wide apart in two of them, and the arms are not at rest.
  const width = (key, from, to) => { const columns = [...key].flatMap((role, p) => (role >= 0 && Math.floor(p / 12) >= from && Math.floor(p / 12) <= to ? [p % 12] : [])); return Math.max(...columns) - Math.min(...columns) + 1; };
  const legs = walk.map((key) => width(key, 18, 20));
  assert.ok(legs.filter((wide) => wide >= 8).length === 2 && legs.filter((wide) => wide <= 6).length === 2, `${legs}`);
  assert.ok(new Set(walk.map((key) => [...key].slice(10 * 12, 15 * 12).join())).size >= 3, "the arms swing");
});
