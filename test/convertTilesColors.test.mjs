import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { convertTiles, renderTileSet } from "../src/assets/tiles.js";

const ctx = { client: new Proxy({}, { get() { throw new Error("backend must not be used"); } }), logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const call = (args) => graphicsModuleGroup.invoke("c64_graphics", args, ctx);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-tile-colors-"));
const rgba = (index) => (index === undefined ? 0 : ((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);

async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0 });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.setPixelColor(rgba(pixel(x, y)), x, y);
  await image.write(file);
}
const indexed = (width, height, pixel) => {
  const pixels = new Int8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) pixels[y * width + x] = pixel(x, y);
  return { width, height, pixels };
};
/** Repeatable pseudo random integers below n. */
function random(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 16) % n;
  };
}

/**
 * The picture that the VIC-II shows in multicolor text mode, from the written files alone. Colour RAM bit 3 clear: a
 * hires character in colour 0 to 7. Set: bit pairs 00 $D021, 01 $D022, 10 $D023, 11 colour RAM bits 0 to 2.
 */
function vicPicture(dir, name, { tileWidth, tileHeight, mapColumns, mapRows, background, sharedColors, tiles }, colorMode) {
  const read = (ext) => fs.readFileSync(path.join(dir, `${name}.${ext}`));
  const [chr, tileChars, col, map] = ["chr", "tiles", "col", "map"].map(read);
  const cols = tileWidth / 8;
  const per = cols * (tileHeight / 8);
  assert.ok(tiles <= 256);
  return (x, y) => {
    assert.ok(x < mapColumns * tileWidth && y < mapRows * tileHeight);
    const tile = map[Math.floor(y / tileHeight) * mapColumns + Math.floor(x / tileWidth)];
    const cell = Math.floor((y % tileHeight) / 8) * cols + Math.floor((x % tileWidth) / 8);
    const color = col[colorMode === "tile" ? tile : tile * per + cell];
    const byte = chr[tileChars[tile * per + cell] * 8 + (y % 8)];
    if (color < 8) return (byte >> (7 - (x % 8))) & 1 ? color : background;
    return [background, sharedColors[0], sharedColors[1], color & 7][(byte >> (6 - (x % 8 & 6))) & 3];
  };
}

// Five rows of solid colour 5 and one row in which every cell has black and one other colour.
const skyline = (x, y) => (y < 40 ? 5 : (x + y) % 3 === 0 ? [1, 2, 3, 4, 6, 7][Math.floor(x / 8) % 6] : 0);

test("[A:TOOL-986] convert_tiles takes the paper colour with which the fewest pixels change, not a large solid area", async () => {
  const dir = tmp();
  const inputPath = path.join(dir, "a.png");
  await writeImage(inputPath, 320, 48, skyline);
  const result = await call({ op: "convert_tiles", inputPath, outputDir: path.join(dir, "out"), name: "sky", colorMode: "char" });
  const data = JSON.parse(result.content[0].text);
  assert.equal(data.background, 0);
  assert.deepEqual(data.clashes, []);
  assert.match(data.warnings.join("\n"), /Background 0 was chosen, not the most frequent colour 5, because fewer pixels change colour \(0 instead of \d+\)/);

  const chosen = await call({ op: "convert_tiles", inputPath, outputDir: path.join(dir, "five"), name: "sky", colorMode: "char", background: "5" });
  const five = JSON.parse(chosen.content[0].text);
  assert.equal(five.background, 5);
  assert.equal(five.clashes.length, 40);
  const lost = five.clashes.reduce((sum, clash) => sum + clash.replacedPixels, 0);
  assert.match(five.warnings.join("\n"), new RegExp(`With background 0 0 pixel\\(s\\) would change colour instead of ${lost}`));

  for (const background of ["16", "", "transparent", "-1"]) {
    const refused = await call({ op: "convert_tiles", inputPath, outputDir: path.join(dir, "no"), name: "sky", colorMode: "char", background });
    assert.equal(refused.isError, true, background);
    assert.match(refused.content[0].text, /background must be a colour index 0 to 15/);
  }
});

test("[A:TOOL-986] the paper colour is the most frequent colour when no other changes fewer pixels", () => {
  const { set, warnings } = convertTiles(indexed(16, 8, (x, y) => (x + y === 4 ? 1 : 6)), { colorMode: "char" });
  assert.equal(set.background, 6);
  assert.deepEqual(warnings, []);
});

for (const colorMode of ["char", "tile"]) {
  test(`[A:TOOL-987] convert_tiles mode multicolor, colours per ${colorMode}: the files show the drawing on a VIC-II, hires characters included`, async () => {
    const dir = tmp();
    const next = random(colorMode === "char" ? 7 : 8);
    // $D021 = 9, $D022 = 12, $D023 = 15. A cell is multicolor with one colour 0 to 7, or hires with one colour 0 to 7.
    const common = [9, 12, 15];
    const size = colorMode === "tile" ? 16 : 8;
    const kinds = Array.from({ length: 12 }, () => ({ hires: next(3) === 0, own: next(8), bits: Array.from({ length: 256 }, () => next(4)) }));
    const layout = Array.from({ length: 10 * 6 }, () => next(kinds.length));
    const pixel = (x, y) => {
      const kind = kinds[layout[Math.floor(y / size) * 10 + Math.floor(x / size)]];
      const cx = x % size;
      const cy = y % size;
      if (kind.hires) return kind.bits[cy * size + cx] < 2 ? common[0] : kind.own;
      return [...common, kind.own][kind.bits[cy * size + (cx & ~1)]];
    };
    await writeImage(path.join(dir, "m.png"), size * 10, size * 6, pixel);
    const result = await call({ op: "convert_tiles", inputPath: path.join(dir, "m.png"), outputDir: dir, name: "level", colorMode, mode: "multicolor", tileWidth: size, tileHeight: size });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.clashes, []);
    assert.equal(data.background, 9);
    assert.deepEqual([...data.sharedColors].sort((a, b) => a - b), [12, 15]);
    const shown = vicPicture(dir, "level", data, colorMode);
    const preview = await Jimp.read(path.join(dir, "level.png"));
    for (let y = 0; y < size * 6; y += 1) {
      for (let x = 0; x < size * 10; x += 1) {
        assert.equal(shown(x, y), pixel(x, y), `pixel ${x},${y}`);
        assert.equal(preview.getPixelColor(x, y), rgba(pixel(x, y)), `preview ${x},${y}`);
      }
    }
    const include = fs.readFileSync(path.join(dir, "level.inc"), "utf8");
    assert.match(include, /set bit 4 of \$D016, \$D021 = 9/);
    assert.match(include, new RegExp(`level_mc1 = ${data.sharedColors[0]}\\nlevel_mc2 = ${data.sharedColors[1]}\\n`));
  });
}

test("[A:TOOL-987] the common colours of a multicolor set are the best of all combinations", () => {
  for (let seed = 1; seed <= 3; seed += 1) {
    const next = random(seed);
    const colors = Array.from({ length: 6 }, () => next(16));
    const cells = Array.from({ length: 12 }, () => Array.from({ length: 4 }, () => colors[next(6)]));
    const image = indexed(96, 8, (x, y) => cells[Math.floor(x / 8)][((x >> 1) + y) % 4]);
    const changed = (options) => {
      const { set } = convertTiles(image, { colorMode: "char", mode: "multicolor", ...options });
      const shown = renderTileSet(set).pixels;
      return { set, count: image.pixels.reduce((sum, color, i) => sum + (color === shown[i] ? 0 : 1), 0) };
    };
    const own = changed({});
    let fewest = Infinity;
    // Colours that the picture does not use cannot help; one of them stands for all.
    const candidates = [...new Set([...colors, Array.from({ length: 16 }, (_, color) => color).find((color) => !colors.includes(color))])];
    for (const background of candidates) {
      for (const a of candidates) for (const b of candidates) if (a < b) fewest = Math.min(fewest, changed({ background, sharedColors: [a, b] }).count);
    }
    assert.equal(own.count, fewest, `seed ${seed}: ${own.set.background}, ${own.set.shared}`);
  }
});

test("convert_tiles mode multicolor counts pixel pairs that differ, and keeps given common colours", () => {
  const image = indexed(8, 8, (x, y) => (x === 3 && y === 2 ? 7 : x === 5 ? 1 : x >> 1 === 2 ? 1 : x < 2 ? 12 : 11));
  const { set, warnings } = convertTiles(image, { colorMode: "char", mode: "multicolor", background: 11, sharedColors: [12, 1] });
  assert.deepEqual([set.background, set.shared], [11, [12, 1]]);
  assert.match(warnings.join("\n"), /^1 multicolor pixel pair\(s\) differ.*\(first at \(2, 2\)\)/m);
  const transparent = convertTiles(indexed(8, 8, (x) => (x < 4 ? -1 : 8)), { colorMode: "char", mode: "multicolor" });
  assert.equal(transparent.set.background, 0);
  assert.match(transparent.warnings.join("\n"), /Transparent pixels became paper\. Background 0/);
  assert.deepEqual(transparent.clashes, []);
});

test("convert_tiles refuses common colours without multicolor mode, and a .ctm file of a multicolor set", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "a.png"), 16, 8, (x) => x >> 2);
  const base = { op: "convert_tiles", inputPath: path.join(dir, "a.png"), outputDir: path.join(dir, "out"), name: "t", colorMode: "char" };
  const shared = await call({ ...base, sharedColors: [1, 2] });
  assert.match(shared.content[0].text, /needs mode multicolor/);
  const ctm = await call({ ...base, mode: "multicolor", editor: "ctm" });
  assert.match(ctm.content[0].text, /editor ctm writes hires tile sets only/);
  assert.equal(fs.existsSync(path.join(dir, "out")), false);
});

test("a noisy picture as large as the limit is refused in reasonable time", () => {
  const next = random(3);
  const image = indexed(1024, 1024, () => next(16));
  const start = process.cpuUsage();
  assert.throws(() => convertTiles(image, { colorMode: "char", mode: "multicolor" }), /more than 256 distinct characters/);
  const { user, system } = process.cpuUsage(start);
  assert.ok(user + system < 10_000_000, `${(user + system) / 1000} ms`);
});
