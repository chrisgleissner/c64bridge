// The colours of source images: the documented palette, other known C64 palettes, and colours of no palette.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { importImageAsVicBitmap } from "../src/vicBitmap.js";
import { bitmapToIndexed } from "../src/assets/bitmapFiles.js";

const ctx = { client: new Proxy({}, { get() { throw new Error("backend must not be used"); } }), logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const call = async (args) => {
  const result = await graphicsModuleGroup.invoke("c64_graphics", args, ctx);
  assert.ok(!result.isError, JSON.stringify(result.content));
  return JSON.parse(result.content[0].text);
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-palettes-"));

/** Writes a PNG whose pixel (x, y) has the colour "RRGGBB" that color(x, y) gives. */
async function writeHexImage(file, width, height, color) {
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.setPixelColor(parseInt(`${color(x, y)}FF`, 16), x, y);
  await image.write(file);
}

/** Converts a sheet with sprite n filled with colors[n]; returns the result and the colour table of the include. */
async function spriteColors(colors) {
  const dir = tmp();
  await writeHexImage(path.join(dir, "sheet.png"), colors.length * 24, 21, (x) => colors[Math.floor(x / 24)]);
  const data = await call({ op: "convert_sprites", inputPath: path.join(dir, "sheet.png"), outputDir: path.join(dir, "out"), name: "pal", mode: "hires" });
  const table = fs.readFileSync(path.join(dir, "out", "pal.inc"), "utf8").split("pal_color:")[1].split("pal_multicolor")[0];
  return { data, indexes: [...table.matchAll(/\$([0-9a-f]{2})/gi)].map((match) => parseInt(match[1], 16)) };
}

const ALL = Array.from({ length: 16 }, (_, index) => index);
const spec = fs.readFileSync(new URL("../data/graphics/vic-spec.md", import.meta.url), "utf8");
const documented = [...spec.matchAll(/^\| (\d+) \| [^|]+\| `#([0-9A-F]{6})` \|$/gm)].map((match) => ({ index: Number(match[1]), rgb: match[2] }));

// Copied from the .vpl files of VICE 3.10; godot has #FF7777 instead of #FE7777, which the tolerance of 1 must accept.
const PALETTES = {
  "pepto-pal": "000000 FFFFFF 68372B 70A4B2 6F3D86 588D43 352879 B8C76F 6F4F25 433900 9A6759 444444 6C6C6C 9AD284 6C5EB5 959595",
  godot: "000000 FFFFFF 880000 AAFFEE CC44CC 00CC55 0000AA EEEE77 DD8855 664400 FF7777 333333 777777 AAFF66 0088FF BBBBBB",
  vice: "000000 FDFEFC BE1A24 30E6C6 B41AE2 1FD21E 211BAE DFF60A B84104 6A3304 FE4A57 424540 70746F 59FE59 5F53FE A4A7A2",
  rgb: "000000 FFFFFF FF0000 00FFFF FF00FF 00FF00 0000FF FFFF00 FF8000 804000 FF8080 404040 808080 80FF80 8080FF C0C0C0",
};

test("[A:TOOL-944] the documented RGB values give their own colour index, without a warning", async () => {
  assert.deepEqual(documented.map((entry) => entry.index), ALL);
  const { data, indexes } = await spriteColors(documented.map((entry) => entry.rgb));
  assert.deepEqual(indexes, ALL);
  assert.equal(data.warnings, undefined);
  assert.equal(data.sourcePalette, undefined);
});

for (const [name, values] of Object.entries(PALETTES)) {
  test(`[A:TOOL-945] a sprite sheet drawn in the ${name} palette keeps its colour indexes`, async () => {
    const { data, indexes } = await spriteColors(values.split(" "));
    assert.deepEqual(indexes, ALL);
    assert.equal(data.sourcePalette, name);
    assert.equal(data.warnings, undefined);
  });
}

test("[A:TOOL-945] render_bitmap and convert_tiles translate a known palette too", async () => {
  const dir = tmp();
  const colors = PALETTES["pepto-pal"].split(" ");
  await writeHexImage(path.join(dir, "bars.png"), 320, 200, (x) => colors[(x >> 3) % 16]);
  const prepared = await importImageAsVicBitmap({ imagePath: path.join(dir, "bars.png"), mode: "hires" });
  assert.equal(prepared.sourcePalette, "pepto-pal");
  const shown = bitmapToIndexed(prepared);
  assert.deepEqual(ALL.map((n) => shown.pixels[n * 8]), ALL);
  const tiles = await call({ op: "convert_tiles", inputPath: path.join(dir, "bars.png"), outputDir: path.join(dir, "out"), name: "t", colorMode: "char" });
  assert.equal(tiles.sourcePalette, "pepto-pal");
});

test("[A:TOOL-946] colours of no known palette are listed with the index they became", async () => {
  // Greys 12 and 15 of a palette the converters do not know become one colour.
  const { data, indexes } = await spriteColors(["000000", "6A6A6A", "8F8F8F", "123456"]);
  assert.deepEqual(indexes.slice(0, 3), [0, 12, 12]);
  assert.equal(data.sourcePalette, undefined);
  const text = data.warnings.join(" ");
  for (const [rgb, index] of [["6A6A6A", 12], ["8F8F8F", 12], ["123456", indexes[3]]]) assert.ok(text.includes(`#${rgb} -> ${index} (504 pixels)`), text);
  assert.ok(!text.includes("#000000"), text);
});

test("[A:TOOL-946] a picture with many colours gets one short warning with the number of pixels", async () => {
  const dir = tmp();
  await writeHexImage(path.join(dir, "photo.png"), 320, 200, (x, y) => [x & 0xff, y, 128].map((value) => value.toString(16).padStart(2, "0")).join(""));
  const { warnings } = await importImageAsVicBitmap({ imagePath: path.join(dir, "photo.png"), mode: "hires" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /of its 64000 opaque pixels are not exact colours/);
  assert.ok(warnings[0].length < 260);
});
