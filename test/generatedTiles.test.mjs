// Tile sheets of an image generator as characters and tiles (assets/generatedTiles.ts through convert_tiles), with
// sheets of known content and one made with Codex's image tool (test/fixtures/generated/tiles.png, reduced in size).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import { Jimp } from "jimp";
import { tileSheet } from "../src/assets/generatedTiles.js";
import { convertTiles, renderTileSet } from "../src/assets/tiles.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "generated", "tiles.png");
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "tiles-"));
const MAGENTA = [255, 0, 255];

// Eight tiles of 16x16 that a multicolor charset can hold: paper grey, shared black and brown, one colour 0-7 each.
const COLORS = [5, 7, 2, 1, 6, 3, 4, 7];
const truth = (tile, x, y) => {
  const own = COLORS[tile];
  const u = x >> 1;
  return [
    y < 4 ? own : (u + y) % 5 === 0 ? 0 : 9,
    (u * 3 + y * 5) % 7 < 2 ? own : 9,
    y % 4 === 3 || (u + (y >> 2) * 2) % 4 === 0 ? 0 : own,
    (u + y) % 4 === 0 ? own : 12,
    (y + (u >> 1)) % 4 === 0 ? own : 0,
    u === 0 || u === 7 || y === 0 || y === 15 ? 0 : u === (y >> 1) ? 9 : own,
    u === 1 || u === 6 ? own : y % 4 === 1 ? own : 12,
    (u * u + y * 3) % 6 < 2 ? 0 : own,
  ][tile];
};

/** A sheet as an image model draws one: drawn pixels of `pitch` real pixels, slightly soft, tiles 4 across. */
function sheet({ pitch = 10.3, gap = 24, background = MAGENTA, margin = gap } = {}) {
  const tile = 16 * pitch;
  const width = Math.round(margin * 2 + 4 * tile + 3 * gap);
  const height = Math.round(margin * 2 + 2 * tile + gap);
  const data = new Uint8Array(width * height * 4);
  const at = (x, y) => {
    const column = Math.floor((x - margin) / (tile + gap));
    const row = Math.floor((y - margin) / (tile + gap));
    const u = Math.floor((x - margin - column * (tile + gap)) / pitch);
    const v = Math.floor((y - margin - row * (tile + gap)) / pitch);
    return column < 0 || column > 3 || row < 0 || row > 1 || u < 0 || u > 15 || v < 0 || v > 15 ? background : VIC_PALETTE[truth(row * 4 + column, u, v)];
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sum = [0, 0, 0];
      for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) at(x + dx, y + dy).forEach((value, c) => { sum[c] += value; });
      data.set([...sum.map((value) => Math.round(value / 5)), 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const differences = (image) => {
  let wrong = 0;
  for (let tile = 0; tile < 8; tile += 1) {
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) if (image.pixels[(Math.floor(tile / 4) * 16 + y) * 64 + (tile % 4) * 16 + x] !== truth(tile, x, y)) wrong += 1;
    }
  }
  return wrong;
};

test("a sheet with gaps gives its tiles back pixel for pixel, as characters", () => {
  const made = tileSheet(sheet(), { frames: 8 });
  assert.deepEqual([made.tileWidth, made.tileHeight, made.mode, made.image.width, made.image.height], [16, 16, "multicolor", 64, 32]);
  assert.equal(differences(made.image), 0);
  const result = convertTiles(made.image, { tileWidth: 16, tileHeight: 16, colorMode: "char", mode: "multicolor", background: made.background, sharedColors: made.sharedColors });
  assert.deepEqual(result.clashes, []);
  assert.equal(result.set.map.length, 8);
  assert.ok(result.charsUsed <= 32, String(result.charsUsed));
  assert.equal(differences(renderTileSet(result.set)), 0);
});

test("a seamless sheet is cut by frames, which it needs", () => {
  const seamless = sheet({ gap: 0, margin: 0 });
  assert.equal(differences(tileSheet(seamless, { frames: 8 }).image), 0);
  assert.throws(() => tileSheet(seamless, {}), /give frames, the number of tiles/);
  assert.throws(() => tileSheet(seamless, { frames: 7 }), /do not divide/);
  assert.throws(() => tileSheet(sheet(), { frames: 6 }), /Found 8 tiles, not 6/);
});

test("given colours are used, and hires characters have one colour beside the paper", () => {
  const made = tileSheet(sheet(), { background: 0, sharedColors: [9, 12] });
  assert.deepEqual([made.background, made.sharedColors], [0, [9, 12]]);
  const hires = tileSheet(sheet(), { mode: "hires", tileWidth: 8, tileHeight: 8 });
  assert.deepEqual([hires.sharedColors, hires.image.width], [undefined, 32]);
});

async function run(args) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op: "convert_tiles", ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  return { result, data: result.structuredContent?.data, text: result.content[0].text, image: result.content.find((entry) => entry.type === "image") };
}

test("[A:TOOL-998a] convert_tiles: the tile set of an image model becomes a charset, tiles and a map", { timeout: 120_000 }, async () => {
  const out = dir();
  const answer = await run({ inputPath: FIXTURE, frames: 8, fit: "auto", outputDir: out, name: "land" });
  assert.notEqual(answer.result.isError, true, answer.text);
  assert.ok(answer.image, "preview");
  assert.deepEqual([answer.data.tiles, answer.data.tileWidth, answer.data.mapColumns, answer.data.mapRows], [8, 16, 4, 2]);
  assert.deepEqual(answer.data.clashes, []);
  assert.ok(answer.data.charsUsed <= 32);
  assert.equal(fs.statSync(path.join(out, "land.map")).size, 8);
  const chars = fs.readFileSync(path.join(out, "land.tiles"));
  const set = fs.readFileSync(path.join(out, "land.chr"));
  // Every tile shows a pattern of its own, none is one flat square.
  const shown = Array.from({ length: 8 }, (_, t) => Buffer.concat([...chars.subarray(t * 4, t * 4 + 4)].map((c) => set.subarray(c * 8, c * 8 + 8))).toString("hex"));
  assert.equal(new Set(shown).size, 8);
});

test("convert_tiles: a small pixel image without frames and fit is converted as before", { timeout: 120_000 }, async () => {
  const folder = dir();
  const image = new Jimp({ width: 16, height: 8, color: 0x000000ff });
  image.bitmap.data.set([255, 255, 255, 255], 0);
  await image.write(path.join(folder, "small.png"));
  const answer = await run({ inputPath: path.join(folder, "small.png") });
  assert.deepEqual([answer.data.tileWidth, answer.data.tiles, answer.data.mapColumns, answer.data.charsUsed], [8, 2, 2, 2], answer.text);
  assert.equal(answer.data.layout, undefined);
  const refused = await run({ inputPath: FIXTURE, fit: "auto", anim: "1-2" });
  assert.match(refused.text, /anim belongs to pixel text/);
});

test("convert_tiles: the textures of a seamless sheet of an image model stay textures", { timeout: 120_000 }, async () => {
  const { Jimp } = await import("jimp");
  const { tileSheet } = await import("../dist/assets/generatedTiles.js");
  const { bitmap } = await Jimp.read("test/fixtures/generated/tiles-seamless.png");
  const { image } = tileSheet(bitmap, { frames: 8 });
  const colours = (tile) => {
    const seen = new Set();
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const at = (Math.floor(tile / (image.width / 16)) * 16 + y) * image.width + (tile % (image.width / 16)) * 16 + x;
        seen.add(image.pixels[at]);
      }
    }
    return seen.size;
  };
  // Grass, earth, brick, stone, water, crate and lava; sand is nearly one colour in the picture itself.
  for (const tile of [0, 1, 2, 3, 4, 5, 7]) assert.ok(colours(tile) >= 2, `tile ${tile} is one flat colour`);
});
