import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";

// Editor files are created here from the published layouts; no third-party artwork is used.
const ctx = { client: new Proxy({}, { get() { throw new Error("backend must not be used"); } }), logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const call = async (args) => {
  const result = await graphicsModuleGroup.invoke("c64_graphics", args, ctx);
  return { result, text: result.content[0].text, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-editor-"));
const rgba = (index) => (((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);
const read = (dir, file) => fs.readFileSync(path.join(dir, file));

/** Writes a PNG; `pixel` returns a colour index or undefined (transparent). */
async function writePng(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x00000000 });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = pixel(x, y);
      if (color !== undefined) image.setPixelColor(rgba(color), x, y);
    }
  }
  await image.write(file);
}
const pixelsOf = async (file) => Buffer.from((await Jimp.read(file)).bitmap.data);

// Sample sprites. Multicolor: pen 0 transparent, 1 own colour, 2 = $D025 colour 2, 3 = $D026 colour 5.
const SHARED = [2, 5];
const mcPen = [(px, y) => (px + y) % 4, (px, y) => (px * 2 + y) % 4];
const mcOwn = [6, 7];
const mcColor = (s, x, y) => [undefined, mcOwn[s], SHARED[0], SHARED[1]][mcPen[s](x >> 1, y)];
const mcSheet = (x, y) => mcColor(Math.floor(x / 24), x % 24, y);
const hiresInk = (s, x, y) => ((x + y + s) % 3 === 0 ? 1 : undefined);
const hiresSheet = (x, y) => hiresInk(Math.floor(x / 24), x % 24, y);

function spdBytes() {
  const out = [0x53, 0x50, 0x44, 1, 1, 0, 11, SHARED[0], SHARED[1]];
  for (let s = 0; s < 2; s += 1) {
    for (let y = 0; y < 21; y += 1) {
      for (let b = 0; b < 3; b += 1) {
        let byte = 0;
        for (let p = 0; p < 4; p += 1) byte |= [0, 2, 1, 3][mcPen[s](b * 4 + p, y)] << (6 - 2 * p);
        out.push(byte);
      }
    }
    out.push(0x80 | mcOwn[s]);
  }
  out.push(0, 0, 1, 0);
  return Buffer.from(out);
}

const SPRITE_FILES = ["bin", "inc", "png"];

test("a hand-made .spd imports to the files convert_sprites writes for the equivalent PNG", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "mc.spd"), spdBytes());
  await writePng(path.join(dir, "mc.png"), 48, 21, mcSheet);
  assert.ok((await call({ op: "convert_sprites", inputPath: path.join(dir, "mc.png"), outputDir: path.join(dir, "png"), name: "hero", mode: "multicolor", sharedColors: SHARED })).data.success !== false);
  const imported = await call({ op: "import", inputPath: path.join(dir, "mc.spd"), outputDir: path.join(dir, "imp"), name: "hero" });
  assert.equal(imported.data.kind, "sprites");
  assert.equal(imported.data.sprites, 2);
  for (const ext of SPRITE_FILES) assert.deepEqual(read(path.join(dir, "imp"), `hero.${ext}`), read(path.join(dir, "png"), `hero.${ext}`), ext);
});

test("a sprite sheet written as .spd and imported again gives identical sprite bytes", async () => {
  const dir = tmp();
  await writePng(path.join(dir, "mc.png"), 48, 21, mcSheet);
  const first = await call({ op: "convert_sprites", inputPath: path.join(dir, "mc.png"), outputDir: path.join(dir, "a"), name: "hero", mode: "multicolor", sharedColors: SHARED, editor: "spd" });
  assert.ok(first.data.files.some((f) => f.path.endsWith("hero.spd")));
  const spd = read(path.join(dir, "a"), "hero.spd");
  assert.equal(spd.subarray(0, 4).toString("latin1"), "SPD\u0001");
  assert.deepEqual(spd, spdBytes());
  const again = await call({ op: "import", inputPath: path.join(dir, "a", "hero.spd"), outputDir: path.join(dir, "b"), name: "hero" });
  assert.equal(again.data.sharedColors[0], SHARED[0]);
  assert.deepEqual(read(path.join(dir, "b"), "hero.bin"), read(path.join(dir, "a"), "hero.bin"));
});

test("Spritemate .spm: legacy and current pixel names import like the PNG, and written .spm imports again", async () => {
  const dir = tmp();
  await writePng(path.join(dir, "hi.png"), 48, 21, hiresSheet);
  await call({ op: "convert_sprites", inputPath: path.join(dir, "hi.png"), outputDir: path.join(dir, "png"), name: "s", mode: "hires" });
  const sprites = [0, 1].map((s) => ({
    color: 1, multicolor: false, double_x: false, double_y: false, overlay: false,
    pixels: Array.from({ length: 21 }, (_, y) => Array.from({ length: 24 }, (_, x) => (hiresInk(s, x, y) ? "i" : "t"))),
  }));
  const legacy = { colors: { t: 11, m1: 5, m2: 13 }, sprites, current_sprite: 0, pen: "i" };
  fs.writeFileSync(path.join(dir, "legacy.spm"), JSON.stringify(legacy));
  const a = await call({ op: "import", inputPath: path.join(dir, "legacy.spm"), outputDir: path.join(dir, "a"), name: "s" });
  assert.equal(a.data.kind, "sprites");
  assert.deepEqual(read(path.join(dir, "a"), "s.bin"), read(path.join(dir, "png"), "s.bin"));
  // Written as .spm from the converter, imported again.
  await call({ op: "convert_sprites", inputPath: path.join(dir, "hi.png"), outputDir: path.join(dir, "w"), name: "s", mode: "hires", editor: "spm" });
  const doc = JSON.parse(read(path.join(dir, "w"), "s.spm").toString());
  assert.equal(doc.sprites.length, 2);
  assert.equal(doc.sprites[0].pixels.length, 21);
  const b = await call({ op: "import", inputPath: path.join(dir, "w", "s.spm"), outputDir: path.join(dir, "b"), name: "s" });
  assert.deepEqual(read(path.join(dir, "b"), "s.bin"), read(path.join(dir, "png"), "s.bin"));
  // Multicolor pens map to the same bit pairs as .spd.
  const mc = { colors: { 0: 11, 2: SHARED[0], 3: SHARED[1] }, sprites: [0, 1].map((s) => ({
    color: mcOwn[s], multicolor: true,
    pixels: Array.from({ length: 21 }, (_, y) => Array.from({ length: 24 }, (_, x) => mcPen[s](x >> 1, y))),
  })) };
  fs.writeFileSync(path.join(dir, "mc.spm"), JSON.stringify(mc));
  await call({ op: "import", inputPath: path.join(dir, "mc.spm"), outputDir: path.join(dir, "c"), name: "s" });
  // A written multicolor .spm carries the pen numbers of the sample.
  await writePng(path.join(dir, "mc.png"), 48, 21, mcSheet);
  await call({ op: "convert_sprites", inputPath: path.join(dir, "mc.png"), outputDir: path.join(dir, "m"), name: "s", mode: "multicolor", sharedColors: SHARED, editor: "spm" });
  const written = JSON.parse(read(path.join(dir, "m"), "s.spm").toString());
  assert.deepEqual(written.colors, { 0: 11, 2: SHARED[0], 3: SHARED[1] });
  for (let s = 0; s < 2; s += 1) {
    for (let y = 0; y < 21; y += 1) assert.deepEqual(written.sprites[s].pixels[y], Array.from({ length: 24 }, (_, x) => mcPen[s](x >> 1, y)));
  }
  const expected = spdBytes();
  const bin = read(path.join(dir, "c"), "s.bin");
  assert.deepEqual(bin.subarray(0, 63), expected.subarray(9, 72));
  assert.deepEqual(bin.subarray(64, 127), expected.subarray(73, 136));
});

// Tiles: 3 x 2 map of 8 x 8 tiles, tile mode, from a PNG; .ctm written and read back.
const tileInk = (cx, cy) => [1, 2, 1, 5, 2, 1][cy * 3 + cx];
const tileBits = (cx, cy) => [3, 5, 3, 9, 5, 3][cy * 3 + cx];
const tilePixel = (x, y) => {
  const cx = x >> 3, cy = y >> 3;
  return (((y & 7) * 8 + (x & 7)) % tileBits(cx, cy)) === 0 ? tileInk(cx, cy) : 6;
};
const TILE_FILES = ["chr", "tiles", "col", "map", "inc", "png"];

for (const colorMode of ["char", "tile"]) {
  test(`a tile set written as .ctm and imported again gives identical files (${colorMode} colours)`, async () => {
    const dir = tmp();
    await writePng(path.join(dir, "t.png"), 24, 16, tilePixel);
    const first = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "a"), name: "lvl", colorMode, editor: "ctm" });
    assert.ok(first.data.files.some((f) => f.path.endsWith("lvl.ctm")));
    const ctm = read(path.join(dir, "a"), "lvl.ctm");
    assert.equal(ctm.subarray(0, 4).toString("latin1"), "CTM\u0005");
    const again = await call({ op: "import", inputPath: path.join(dir, "a", "lvl.ctm"), outputDir: path.join(dir, "b"), name: "lvl" });
    assert.equal(again.data.kind, "tiles");
    assert.equal(again.data.colorMode, colorMode);
    for (const ext of TILE_FILES) assert.deepEqual(read(path.join(dir, "b"), `lvl.${ext}`), read(path.join(dir, "a"), `lvl.${ext}`), ext);
  });
}

test("a hand-made .ctm imports to the files convert_tiles writes for the equivalent PNG", async () => {
  const dir = tmp();
  await writePng(path.join(dir, "t.png"), 24, 16, tilePixel);
  await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "png"), name: "lvl", colorMode: "tile" });
  // Rebuild the project from the converter's own binary files in the CharPad layout, byte by byte.
  const chr = read(path.join(dir, "png"), "lvl.chr");
  const tiles = read(path.join(dir, "png"), "lvl.tiles");
  const col = read(path.join(dir, "png"), "lvl.col");
  const map = read(path.join(dir, "png"), "lvl.map");
  const chars = chr.length / 8;
  const words = (list) => Buffer.from(list.flatMap((v) => [v & 255, v >> 8]));
  const ctm = Buffer.concat([
    Buffer.from("CTM\u0005", "latin1"),
    Buffer.from([6, 0, 0, 1, 1, 1]), // paper 6, global colour, per-tile colours, tile system
    words([chars - 1, col.length - 1]), Buffer.from([1, 1]), words([3, 2]),
    chr, Buffer.alloc(chars), words([...tiles]), col, words([...map]),
  ]);
  fs.writeFileSync(path.join(dir, "hand.ctm"), ctm);
  await call({ op: "import", inputPath: path.join(dir, "hand.ctm"), outputDir: path.join(dir, "imp"), name: "lvl" });
  for (const ext of TILE_FILES) assert.deepEqual(read(path.join(dir, "imp"), `lvl.${ext}`), read(path.join(dir, "png"), `lvl.${ext}`), ext);
});

test("a character used with two ink colours is stored twice in .ctm character mode and reported", async () => {
  const dir = tmp();
  // Two cells with the same shape, ink 1 and ink 2.
  await writePng(path.join(dir, "t.png"), 16, 8, (x, y) => ((x & 7) === (y & 7) ? (x < 8 ? 1 : 2) : 6));
  const res = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "a"), name: "dup", colorMode: "char", editor: "ctm" });
  assert.match(JSON.stringify(res.data.warnings), /stored twice/);
  const back = await call({ op: "import", inputPath: path.join(dir, "a", "dup.ctm"), outputDir: path.join(dir, "b"), name: "dup" });
  assert.equal(back.data.charsUsed, 2);
  assert.deepEqual(await pixelsOf(path.join(dir, "b", "dup.png")), await pixelsOf(path.join(dir, "a", "dup.png")));
});

test("Koala and Art Studio files import to the PNG that shows the same picture", async () => {
  const dir = tmp();
  // Koala: cell pattern from the cell number; bitmap pairs 0..3, screen RAM colours 2 and 5, colour RAM 7, background 6.
  const koala = Buffer.alloc(10003);
  koala[0] = 0x00; koala[1] = 0x60;
  for (let cell = 0; cell < 1000; cell += 1) {
    for (let r = 0; r < 8; r += 1) koala[2 + cell * 8 + r] = [0x1b, 0xe4, 0x55, 0xaa][(cell + r) % 4];
    koala[2 + 8000 + cell] = 0x25;
    koala[2 + 9000 + cell] = 0x07;
  }
  koala[2 + 10000] = 6;
  fs.writeFileSync(path.join(dir, "pic.koa"), koala);
  const colorOf = (pair) => [6, 2, 5, 7][pair];
  await writePng(path.join(dir, "koala-ref.png"), 320, 200, (x, y) => {
    const cell = (y >> 3) * 40 + (x >> 3);
    return colorOf((koala[2 + cell * 8 + (y & 7)] >> (6 - (x & 6))) & 3);
  });
  const k = await call({ op: "import", inputPath: path.join(dir, "pic.koa"), outputDir: path.join(dir, "k"), name: "pic" });
  assert.equal(k.data.kind, "image");
  assert.deepEqual(await pixelsOf(path.join(dir, "k", "pic.png")), await pixelsOf(path.join(dir, "koala-ref.png")));

  const art = Buffer.alloc(9009);
  art[0] = 0x00; art[1] = 0x20;
  for (let cell = 0; cell < 1000; cell += 1) {
    for (let r = 0; r < 8; r += 1) art[2 + cell * 8 + r] = (cell * 37 + r * 91) & 0xff;
    art[2 + 8000 + cell] = 0x1b;
  }
  fs.writeFileSync(path.join(dir, "pic.art"), art);
  await writePng(path.join(dir, "art-ref.png"), 320, 200, (x, y) => {
    const cell = (y >> 3) * 40 + (x >> 3);
    return art[2 + cell * 8 + (y & 7)] & (0x80 >> (x & 7)) ? 1 : 11;
  });
  const a = await call({ op: "import", inputPath: path.join(dir, "pic.art"), outputDir: path.join(dir, "a"), name: "pic" });
  assert.equal(a.data.format, "artstudio");
  assert.deepEqual(await pixelsOf(path.join(dir, "a", "pic.png")), await pixelsOf(path.join(dir, "art-ref.png")));
});

test("Tiled .tmx (csv and base64 zlib layers) imports to the PNG of the composed map", async () => {
  const dir = tmp();
  // Tileset image: tile 0 is a diagonal in colour 1, tile 1 a box in colour 5; 8 x 8 each, side by side.
  await writePng(path.join(dir, "tiles.png"), 16, 8, (x, y) => ((x < 8 ? (x === y) : (x === 8 || x === 15 || y === 0 || y === 7)) ? (x < 8 ? 1 : 5) : undefined));
  const gids = [1, 2, 0, 2, 1, 1];
  const tmx = (data) => `<?xml version="1.0" encoding="UTF-8"?>\n<map version="1.10" orientation="orthogonal" width="3" height="2" tilewidth="8" tileheight="8">\n <tileset firstgid="1" name="t" tilewidth="8" tileheight="8" tilecount="2" columns="2"><image source="tiles.png" width="16" height="8"/></tileset>\n <layer id="1" name="l" width="3" height="2">${data}</layer>\n</map>\n`;
  fs.writeFileSync(path.join(dir, "csv.tmx"), tmx(`<data encoding="csv">${gids.join(",")}</data>`));
  const raw = Buffer.alloc(24);
  gids.forEach((g, i) => raw.writeUInt32LE(g, i * 4));
  fs.writeFileSync(path.join(dir, "b64.tmx"), tmx(`<data encoding="base64" compression="zlib">${zlib.deflateSync(raw).toString("base64")}</data>`));
  const tileColor = (gid, x, y) => (gid === 1 ? (x === y ? 1 : undefined) : gid === 2 ? (x === 0 || x === 7 || y === 0 || y === 7 ? 5 : undefined) : undefined);
  await writePng(path.join(dir, "ref.png"), 24, 16, (x, y) => tileColor(gids[(y >> 3) * 3 + (x >> 3)], x & 7, y & 7));
  for (const name of ["csv", "b64"]) {
    const res = await call({ op: "import", inputPath: path.join(dir, `${name}.tmx`), outputDir: path.join(dir, name), name: "map" });
    assert.equal(res.data.format, "tmx");
    assert.deepEqual(await pixelsOf(path.join(dir, name, "map.png")), await pixelsOf(path.join(dir, "ref.png")), name);
  }
});

/** Imports a .tmx text and returns pixel(x, y) as a VIC-II colour index, or -1 for a transparent pixel. */
async function importedMap(dir, name, tmx) {
  fs.writeFileSync(path.join(dir, `${name}.tmx`), tmx);
  const { data, result } = await call({ op: "import", inputPath: path.join(dir, `${name}.tmx`), outputDir: path.join(dir, name), name: "map" });
  assert.ok(data, JSON.stringify(result?.content));
  const { bitmap } = await Jimp.read(path.join(dir, name, "map.png"));
  return {
    data,
    pixel: (x, y) => {
      const at = (y * bitmap.width + x) * 4;
      if (bitmap.data[at + 3] === 0) return -1;
      return VIC_PALETTE.findIndex((color) => color.every((value, i) => value === bitmap.data[at + i]));
    },
  };
}
const tmxMap = (width, height, body) => `<map version="1.10" orientation="orthogonal" width="${width}" height="${height}" tilewidth="8" tileheight="8">${body}</map>`;
const tmxLayer = (gids, attributes = "") => `<layer name="l" ${attributes}><data encoding="csv">${gids.join(",")}</data></layer>`;

for (const [name, size, columns] of [["margin at the left and top only", [36, 18], 'columns="4"'], ["margin on every side", [37, 19], 'columns="4"'], ["no columns attribute", [36, 18], ""]]) {
  test(`G-06: Tiled tilesets with margin and spacing import the right tiles (${name})`, async () => {
    const dir = tmp();
    // Tile n (0-7), four per row, is drawn in colour n + 1; margin 1, spacing 1.
    await writePng(path.join(dir, "tiles.png"), size[0], size[1], (x, y) => ((x - 1) % 9 < 8 && (y - 1) % 9 < 8 && x > 0 && y > 0 && x < 36 && y < 18 ? Math.floor((x - 1) / 9) + 4 * Math.floor((y - 1) / 9) + 1 : undefined));
    const tileset = `<tileset firstgid="1" name="t" tilewidth="8" tileheight="8" spacing="1" margin="1" tilecount="8" ${columns}><image source="tiles.png"/></tileset>`;
    const { pixel } = await importedMap(dir, "m", tmxMap(8, 1, tileset + tmxLayer([1, 2, 3, 4, 5, 6, 7, 8])));
    for (const at of [0, 7]) assert.deepEqual(Array.from({ length: 8 }, (_, i) => pixel(i * 8 + at, at)), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
}

const plainTileset = (firstgid, source, width, height) => `<tileset firstgid="${firstgid}" name="t${firstgid}" tilewidth="${width}" tileheight="${height}" columns="1"><image source="${source}"/></tileset>`;

test("[A:TOOL-943] Tiled tiles larger or smaller than the grid are anchored at the bottom left of their cell", async () => {
  const dir = tmp();
  // 16x16 tile: upper half colour 2, lower half 5, right half of each 1 brighter in index; 4x4 tile: colour 7.
  await writePng(path.join(dir, "tall.png"), 16, 16, (x, y) => (y < 8 ? 2 : 5) + (x < 8 ? 0 : 1));
  await writePng(path.join(dir, "small.png"), 4, 4, () => 7);
  const sets = plainTileset(1, "tall.png", 16, 16) + plainTileset(2, "small.png", 4, 4);
  const { pixel } = await importedMap(dir, "tall", tmxMap(2, 3, sets + tmxLayer([2, 0, 0, 0, 1, 0])));
  assert.deepEqual([0, 1, 2].map((row) => [pixel(4, row * 8 + 4), pixel(12, row * 8 + 4)]), [[-1, -1], [2, 3], [5, 6]]);
  assert.deepEqual([pixel(0, 3), pixel(0, 4), pixel(3, 7), pixel(4, 7)], [-1, 7, 7, -1], "the small tile lies at the bottom left");
  // A tall tile in the first row is cut at the top of the map, one in the last column at its right edge.
  const cut = await importedMap(dir, "cut", tmxMap(2, 1, sets + tmxLayer([0, 1])));
  assert.deepEqual([cut.pixel(4, 4), cut.pixel(12, 4)], [-1, 5]);
});

test("[A:TOOL-943] Tiled layers in hidden groups are not drawn, and layer and group offsets move the tiles", async () => {
  const dir = tmp();
  await writePng(path.join(dir, "two.png"), 8, 16, (_x, y) => (y < 8 ? 2 : 5));
  const set = plainTileset(1, "two.png", 8, 8);
  const colors = async (name, layers) => {
    const { pixel } = await importedMap(dir, name, tmxMap(2, 1, set + layers));
    return [pixel(4, 4), pixel(12, 4)];
  };
  assert.deepEqual(await colors("hidden", tmxLayer([1, 1]) + `<group visible="0"><group>${tmxLayer([2, 2])}</group></group>`), [2, 2]);
  assert.deepEqual(await colors("after", `<group visible="0">${tmxLayer([2, 2])}</group>` + tmxLayer([1, 0])), [2, -1]);
  assert.deepEqual(await colors("shown", tmxLayer([1, 1]) + `<group>${tmxLayer([2, 0], 'visible="0"')}${tmxLayer([0, 2])}</group>`), [2, 5]);
  assert.deepEqual(await colors("offset", `<group offsetx="3">${tmxLayer([1, 0], 'offsetx="5"')}</group>`), [-1, 2]);
});

test("[A:TOOL-994] Tiled: the transparent colour of a tileset image, escaped file names and layer opacity are read as Tiled shows them", async () => {
  const dir = tmp();
  // Tile 1 is a square of colour 5 on magenta, tile 2 is solid colour 7.
  const image = new Jimp({ width: 16, height: 8, color: 0xff00ffff });
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 16; x += 1) if (x >= 8 || (x > 1 && x < 6 && y > 1 && y < 6)) image.setPixelColor(rgba(x >= 8 ? 7 : 5), x, y);
  await image.write(path.join(dir, "a & b.png"));
  const map = (trans, opacity, and = "&amp;") => tmxMap(2, 1, `<tileset firstgid="1" tilewidth="8" tileheight="8" columns="2"><image source="a ${and} b.png" ${trans} width="16" height="8"/></tileset>`
    + tmxLayer([2, 0]) + tmxLayer([1, 1], opacity) + tmxLayer([2, 2], 'opacity="0"'));
  for (const [name, trans, and] of [["plain", 'trans="ff00ff"', "&amp;"], ["hash", 'trans="#FF00FF"', "&#38;"], ["hex", 'trans="ff00ff"', "&#x26;"]]) {
    const { pixel, data } = await importedMap(dir, name, map(trans, 'opacity="0.5"', and));
    assert.deepEqual([pixel(0, 0), pixel(3, 3), pixel(8, 0), pixel(11, 3)], [7, 5, -1, 5], name);
    assert.ok(data.warnings.some((warning) => /opacity below 1/.test(warning)), JSON.stringify(data.warnings));
  }
  const { pixel, data } = await importedMap(dir, "opaque", map("", ""));
  assert.notEqual(pixel(0, 0), 7, "without trans the magenta is a colour");
  assert.ok(!data.warnings.some((warning) => /opacity/.test(warning)));
  fs.writeFileSync(path.join(dir, "bad.tmx"), map('trans="pink"', ""));
  assert.match((await call({ op: "import", inputPath: path.join(dir, "bad.tmx"), outputDir: dir, name: "bad" })).text, /trans must be a colour such as ff00ff/);
});

test("Petmate screens import to the PNG drawn with the upper case character set", async () => {
  const dir = tmp();
  const row = [0, 1].map((code) => ({ code, color: 1 + code }));
  fs.writeFileSync(path.join(dir, "s.petmate"), JSON.stringify({ version: 2, screens: [0], framebufs: [{ width: 2, height: 1, backgroundColor: 6, borderColor: 14, charset: "upper", name: "s", framebuf: [row] }] }));
  const glyphs = [[0x3c, 0x66, 0x6e, 0x6e, 0x60, 0x62, 0x3c, 0x00], [0x18, 0x3c, 0x66, 0x7e, 0x66, 0x66, 0x66, 0x00]];
  await writePng(path.join(dir, "ref.png"), 16, 8, (x, y) => (glyphs[x >> 3][y] & (0x80 >> (x & 7)) ? 1 + (x >> 3) : 6));
  const res = await call({ op: "import", inputPath: path.join(dir, "s.petmate"), outputDir: path.join(dir, "o"), name: "scr" });
  assert.equal(res.data.format, "petmate");
  assert.deepEqual(await pixelsOf(path.join(dir, "o", "scr.png")), await pixelsOf(path.join(dir, "ref.png")));
});

test("a file of an unsupported version fails and names the version", async () => {
  const dir = tmp();
  const attempt = async (file, bytes, pattern) => {
    fs.writeFileSync(path.join(dir, file), bytes);
    const res = await call({ op: "import", inputPath: path.join(dir, file), outputDir: path.join(dir, `o-${file}`), name: "x" });
    assert.equal(res.result.isError, true, file);
    assert.match(res.text, pattern, file);
    assert.ok(!fs.existsSync(path.join(dir, `o-${file}`)), "nothing is written");
  };
  const spd = spdBytes(); spd[3] = 2;
  await attempt("v2.spd", spd, /\.spd version 2/);
  await attempt("v6.ctm", Buffer.from("CTM\u0006abcdefghijklmnopqrstuvwx", "latin1"), /\.ctm version 6/);
  await attempt("v9.spm", JSON.stringify({ version: "2", colors: { 0: 1, 2: 2, 3: 3 }, sprites: [] }), /\.spm version "2"/);
  await attempt("v2.tmx", '<map version="2.0" orientation="orthogonal" width="1" height="1" tilewidth="8" tileheight="8"></map>', /\.tmx version 2\.0/);
  await attempt("v9.petmate", JSON.stringify({ version: 9, framebufs: [] }), /workspace version 9/);
});

test("import detects the format from content when the extension says nothing, and rejects unknown files", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "noext"), spdBytes());
  assert.equal((await call({ op: "import", inputPath: path.join(dir, "noext"), outputDir: path.join(dir, "a"), name: "x" })).data.format, "spd");
  fs.writeFileSync(path.join(dir, "unknown.bin"), Buffer.from([1, 2, 3, 4]));
  const res = await call({ op: "import", inputPath: path.join(dir, "unknown.bin"), outputDir: path.join(dir, "b"), name: "x" });
  assert.equal(res.result.isError, true);
  assert.match(res.text, /not recognised/);
});

const MAP_HEAD = '<map version="1.10" orientation="orthogonal" width="1" height="1" tilewidth="8" tileheight="8">';
const importTmx = async (dir, name, text) => {
  fs.writeFileSync(path.join(dir, name), text);
  return call({ op: "import", inputPath: path.join(dir, name), outputDir: path.join(dir, `o-${name}`), name: "m" });
};

test("hostile .tmx files fail quickly with validation errors", async () => {
  const dir = tmp();
  const cpu = (fn) => { const before = process.cpuUsage(); return fn().then((r) => ({ r, ms: (process.cpuUsage(before).user + process.cpuUsage(before).system) / 1000 })); };
  // Over the size cap.
  const big = await importTmx(dir, "big.tmx", `${MAP_HEAD}${" ".repeat(2 * 1024 * 1024)}</map>`);
  assert.equal(big.result.isError, true);
  assert.match(big.text, /larger than/);
  // Unterminated tags and quotes, many of them, inside the cap.
  const hostile = `${MAP_HEAD}${'<tileset firstgid="1 '.repeat(40000)}`;
  const t1 = await cpu(() => importTmx(dir, "open.tmx", hostile));
  assert.equal(t1.r.result.isError, true);
  assert.ok(t1.ms < 2000, `took ${t1.ms} ms of CPU`);
  const quotes = `${MAP_HEAD}<tileset a="${'b="'.repeat(600000)}`;
  const t2 = await cpu(() => importTmx(dir, "quotes.tmx", quotes));
  assert.equal(t2.r.result.isError, true);
  assert.ok(t2.ms < 2000, `took ${t2.ms} ms of CPU`);
  // Groups without an end, after a valid tileset.
  await writePng(path.join(dir, "one.png"), 8, 8, () => 1);
  const groups = `${MAP_HEAD}<tileset firstgid="1" tilewidth="8" tileheight="8"><image source="one.png"/></tileset>${"<group ".repeat(280000)}`;
  const t3 = await cpu(() => importTmx(dir, "groups.tmx", groups));
  assert.equal(t3.r.result.isError, true);
  assert.match(t3.r.text, /unterminated <group>/);
  assert.ok(t3.ms < 2000, `took ${t3.ms} ms of CPU`);
});

test(".tmx limits: tileset count, corrupt compressed layers and image-collection tilesets", async () => {
  const dir = tmp();
  await writePng(path.join(dir, "tiles.png"), 8, 8, () => 1);
  const set = (gid) => `<tileset firstgid="${gid}" tilewidth="8" tileheight="8" columns="1"><image source="tiles.png" width="8" height="8"/></tileset>`;
  const many = await importTmx(dir, "many.tmx", `${MAP_HEAD}${Array.from({ length: 17 }, (_, i) => set(i + 1)).join("")}<layer name="l"><data encoding="csv">1</data></layer></map>`);
  assert.match(many.text, /more than 16 tilesets/);
  const sixteen = await importTmx(dir, "sixteen.tmx", `${MAP_HEAD}${Array.from({ length: 16 }, (_, i) => set(i + 1)).join("")}<layer name="l"><data encoding="csv">1</data></layer></map>`);
  assert.equal(sixteen.result.isError, undefined);
  const bad = await importTmx(dir, "bad.tmx", `${MAP_HEAD}${set(1)}<layer name="ground"><data encoding="base64" compression="zlib">AAAA</data></layer></map>`);
  assert.equal(bad.result.isError, true);
  assert.match(bad.text, /Layer "ground"/);
  const bomb = zlib.deflateSync(Buffer.alloc(1 << 20)).toString("base64");
  const large = await importTmx(dir, "bomb.tmx", `${MAP_HEAD}${set(1)}<layer name="deep"><data encoding="base64" compression="zlib">${bomb}</data></layer></map>`);
  assert.match(large.text, /Layer "deep"/);
  const collection = await importTmx(dir, "coll.tmx", `${MAP_HEAD}<tileset firstgid="1" tilewidth="8" tileheight="8"><tile id="0"><image source="tiles.png" width="8" height="8"/></tile></tileset><layer name="l"><data encoding="csv">1</data></layer></map>`);
  assert.match(collection.text, /Image-collection tilesets/);
});

test("overlay sets round trip through .spd and .spm, and errors name $.editor", async () => {
  const dir = tmp();
  // Black outline pixels over red and green multicolor fill, two cells.
  await writePng(path.join(dir, "ov.png"), 48, 21, (x, y) => ((x + y) % 7 === 0 ? 0 : [2, 5][((x >> 1) + y) % 2]));
  const base = { op: "convert_sprites", inputPath: path.join(dir, "ov.png"), mode: "multicolor", overlay: true, sharedColors: SHARED };
  const ref = await call({ ...base, outputDir: path.join(dir, "ref"), name: "ov", editor: "spd" });
  assert.equal(ref.data.spritesPerFrame, 2);
  await call({ ...base, outputDir: path.join(dir, "refm"), name: "ov", editor: "spm" });
  assert.equal(read(path.join(dir, "ref"), "ov.spd")[9 + 63] & 0x10, 0x10);
  for (const [dirName, file] of [["ref", "ov.spd"], ["refm", "ov.spm"]]) {
    const back = await call({ op: "import", inputPath: path.join(dir, dirName, file), outputDir: path.join(dir, `b-${file}`), name: "ov" });
    assert.equal(back.data.frames, 2, file);
    for (const ext of SPRITE_FILES) assert.deepEqual(read(path.join(dir, `b-${file}`), `ov.${ext}`), read(path.join(dir, "ref"), `ov.${ext}`), `${file} ${ext}`);
  }
  const wrong = await call({ ...base, outputDir: path.join(dir, "w"), name: "ov", editor: "ctm" });
  assert.equal(wrong.result.isError, true);
  assert.match(wrong.text, /\$\.editor\b/);
});

test("writeCtm refuses an empty tile set with a validation error", async () => {
  const { writeCtm } = await import("../src/assets/charPad.js");
  const empty = { charset: { glyphs: 0, bytes: new Uint8Array(0) }, tileWidth: 8, tileHeight: 8, colorMode: "tile", background: 0, tiles: [], map: [], mapColumns: 0, mapRows: 0 };
  assert.throws(() => writeCtm(empty), /at least one character/);
});
