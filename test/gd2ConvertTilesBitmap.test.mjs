import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { VIC_PALETTE, importImageAsVicBitmap } from "../src/vicBitmap.js";
import { bitmapToIndexed, decodeBitmapFile, encodeBitmapFile } from "../src/assets/bitmapFiles.js";

// display: false and convert_* never touch the client; a throwing client proves it.
const ctx = { client: new Proxy({}, { get() { throw new Error("backend must not be used"); } }), logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const call = async (args) => {
  const result = await graphicsModuleGroup.invoke("c64_graphics", args, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-tiles-"));
const rgba = (index) => (((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);

async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) image.setPixelColor(rgba(pixel(x, y)), x, y);
  }
  await image.write(file);
}

/** Pattern k (0..39): pixel k of the 8x8 cell and pixel (k * 7 + 3) % 64 are ink; the rest is paper. */
const patternBits = (k) => new Set([k % 64, (k * 7 + 3) % 64]);
const cellPattern = (cx, cy) => (cx * 3 + cy * 5 + ((cx * cy) % 7)) % 40;
const tilePixel = (x, y) => (patternBits(cellPattern(Math.floor(x / 8), Math.floor(y / 8))).has((y % 8) * 8 + (x % 8)) ? 1 : 0);

const readTileOutput = (dir, name, wordMap = false) => ({
  chr: fs.readFileSync(path.join(dir, `${name}.chr`)),
  tiles: fs.readFileSync(path.join(dir, `${name}.tiles`)),
  col: fs.readFileSync(path.join(dir, `${name}.col`)),
  map: fs.readFileSync(path.join(dir, `${name}.map`)),
  wordMap,
});

/** Draws the picture from the written files only, as a game would: map -> tile -> characters -> bits. */
function renderFromFiles({ chr, tiles, col, map }, { tileCells, mapColumns, mapRows, background, colorMode }) {
  const width = mapColumns * tileCells * 8;
  const pixels = new Int8Array(width * mapRows * tileCells * 8);
  for (let m = 0; m < mapColumns * mapRows; m += 1) {
    const tile = map[m];
    for (let c = 0; c < tileCells * tileCells; c += 1) {
      const char = tiles[tile * tileCells * tileCells + c];
      const ink = col[colorMode === "tile" ? tile : tile * tileCells * tileCells + c];
      const x0 = ((m % mapColumns) * tileCells + (c % tileCells)) * 8;
      const y0 = (Math.floor(m / mapColumns) * tileCells + Math.floor(c / tileCells)) * 8;
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) pixels[(y0 + y) * width + x0 + x] = chr[char * 8 + y] & (0x80 >> x) ? ink : background;
      }
    }
  }
  return pixels;
}

for (const colorMode of ["char", "tile"]) {
  test(`convert_tiles ${colorMode}: 40 unique cells give exactly 40 characters and a map that re-renders to the source pixels`, async () => {
    const dir = tmp();
    const cells = new Set();
    for (let cy = 0; cy < 25; cy += 1) for (let cx = 0; cx < 40; cx += 1) cells.add(cellPattern(cx, cy));
    assert.equal(cells.size, 40, "the source image has 40 distinct cells");
    await writeImage(path.join(dir, "t.png"), 320, 200, tilePixel);
    const { data, result } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "level", colorMode });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.equal(data.charsUsed, 40);
    assert.equal(data.charsMax, 256);
    assert.equal(data.clashes.length, 0);
    const files = readTileOutput(path.join(dir, "out"), "level");
    assert.equal(files.chr.length, 40 * 8);
    assert.equal(files.map.length, 1000);
    const rendered = renderFromFiles(files, { tileCells: 1, mapColumns: 40, mapRows: 25, background: data.background, colorMode });
    for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) assert.equal(rendered[y * 320 + x], tilePixel(x, y), `pixel ${x},${y}`);
  });
}

test("convert_tiles char mode keeps one ink colour per character; shapes are shared across colours", async () => {
  const dir = tmp();
  // 4 x 1 cells of one shape (bit 0 set); the ink alternates between colours 1 and 2 on paper 0.
  await writeImage(path.join(dir, "t.png"), 32, 8, (x, y) => (x % 8 === 0 && y === 0 ? ([1, 2][Math.floor(x / 8) % 2]) : 0));
  const { data } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "c", colorMode: "char" });
  assert.equal(data.charsUsed, 1);
  assert.equal(data.tiles, 2, "two tiles: same character, different ink");
  assert.deepEqual([...fs.readFileSync(path.join(dir, "out", "c.col"))], [1, 2]);
  assert.deepEqual([...fs.readFileSync(path.join(dir, "out", "c.map"))], [0, 1, 0, 1]);
});

test("convert_tiles with 16x16 tiles builds tiles from four characters and reports a clash with coordinates", async () => {
  const dir = tmp();
  // Two 16x16 tiles side by side. The second has pixels in colours 1, 2 and 3 on paper 0 inside one 8x8 cell.
  await writeImage(path.join(dir, "t.png"), 32, 16, (x, y) => (y === 0 && x === 16 ? 1 : y === 0 && x === 17 ? 2 : y === 0 && x === 18 ? 1 : y === 8 && x === 20 ? 3 : 0));
  const { data } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "big", colorMode: "tile", tileWidth: 16, tileHeight: 16 });
  assert.equal(data.mapColumns, 2);
  assert.equal(data.tiles, 2);
  assert.equal(data.clashes.length, 1, JSON.stringify(data.clashes));
  const [clash] = data.clashes;
  assert.deepEqual([clash.x, clash.y, clash.width, clash.height], [16, 0, 16, 16]);
  assert.deepEqual(clash.colors.slice().sort(), [0, 1, 2, 3], "paper plus the three inks");
  assert.deepEqual(clash.kept.slice().sort(), [0, 1]);
  assert.equal(clash.replacedPixels, 2, "the colour 2 and colour 3 pixels are replaced; colour 1 (two pixels) is kept");
  assert.equal(fs.readFileSync(path.join(dir, "out", "big.tiles")).length, 2 * 4);
});

const LETTER_A = ["..####..", ".##..##.", ".##..##.", ".######.", ".##..##.", ".##..##.", ".##..##.", "........"];
const LETTER_A_HEX = "3c66667e66666600";

/** Like writeImage, but a negative colour index writes a transparent pixel. */
async function writeTransparentImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x00000000 });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if (pixel(x, y) >= 0) image.setPixelColor(rgba(pixel(x, y)), x, y);
  }
  await image.write(file);
}

for (const [colorMode, inks] of [["char", [2, 2, 2, 2]], ["char", [2, 2, 7, 5]], ["tile", [2, 2, 7, 5]], ["char", [0, 0, 1, 1]]]) {
  test(`[A:TOOL-940] convert_tiles ${colorMode}: a drawing in colours ${inks} on a transparent background keeps its glyphs`, async () => {
    const dir = tmp();
    await writeTransparentImage(path.join(dir, "t.png"), 32, 8, (x, y) => (LETTER_A[y][x % 8] === "#" ? inks[x >> 3] : -1));
    const { data } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "t", colorMode });
    assert.equal(fs.readFileSync(path.join(dir, "out", "t.chr")).toString("hex"), LETTER_A_HEX);
    const map = [...fs.readFileSync(path.join(dir, "out", "t.map"))];
    const col = fs.readFileSync(path.join(dir, "out", "t.col"));
    assert.deepEqual(map.map((tile) => col[tile]), inks);
    assert.ok(!inks.includes(data.background), `background ${data.background} is not an ink colour`);
    assert.equal(data.clashes.length, 0);
    assert.match(data.warnings.join(" "), /transparent/i);
  });
}

test("[A:TOOL-940] convert_tiles with transparent gaps between opaque two-colour tiles keeps the paper of those tiles and says so", async () => {
  const dir = tmp();
  // Three tiles white on black, one empty (transparent) tile: a free paper colour would make every drawn tile clash.
  await writeTransparentImage(path.join(dir, "t.png"), 32, 8, (x, y) => (x >= 24 ? -1 : LETTER_A[y][x % 8] === "#" ? 1 : 0));
  const { data } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "t", colorMode: "char" });
  assert.equal(data.background, 0);
  assert.equal(data.clashes.length, 0);
  assert.equal(fs.readFileSync(path.join(dir, "out", "t.chr")).toString("hex"), `${LETTER_A_HEX}${"00".repeat(8)}`);
  assert.match(data.warnings.join(" "), /transparent.*also uses/i);
});

test("convert_tiles with a transparent background and all 16 colours warns that one colour became paper", async () => {
  const dir = tmp();
  await writeTransparentImage(path.join(dir, "t.png"), 136, 8, (x, y) => (x >= 128 || LETTER_A[y][x % 8] !== "#" ? -1 : x >> 3));
  const { data } = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "t", colorMode: "char" });
  assert.match(data.warnings.join(" "), /transparent.*also uses/i);
});

test("convert_tiles and convert_font take background as a number or its digits, and only convert_font takes transparent", async () => {
  const dir = tmp();
  try {
    const sheet = path.join(dir, "sheet.png");
    await new Jimp({ width: 16, height: 8, color: rgba(6) }).write(sheet);
    const base = { inputPath: sheet, outputDir: dir, overwrite: true };
    const tiles = (background) => call({ ...base, op: "convert_tiles", name: "t", colorMode: "char", background });
    const font = (background) => call({ ...base, op: "convert_font", name: "f", background });
    for (const background of [6, "6"]) assert.deepEqual([(await tiles(background)).data.background, (await font(background)).data.background], [6, 6]);
    const message = async (run) => { try { return JSON.stringify(await run()); } catch (error) { return error.message; } };
    for (const background of ["transparent", 16, "red", true]) assert.match(await message(() => tiles(background)), /background must be a colour index 0 to 15\./);
    for (const background of [16, "red", 1.5]) assert.match(await message(() => font(background)), /background must be a colour index 0 to 15 or .{0,2}"transparent/);
    assert.equal((await font("transparent")).data.glyphs > 0, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("convert_tiles refuses more than 256 distinct characters and existing outputs", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "t.png"), 320, 200, (x, y) => (((Math.floor(x / 8) * 31 + Math.floor(y / 8) * 17 + x * y) * 2654435761) >>> 7) & 1);
  const failed = await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, "out"), name: "noise", colorMode: "char" });
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /more than 256 distinct characters/);
  await writeImage(path.join(dir, "s.png"), 8, 8, () => 0);
  assert.ok(!(await call({ op: "convert_tiles", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "o2"), name: "s", colorMode: "tile" })).result.isError);
  fs.appendFileSync(path.join(dir, "o2", "s.inc"), "; mine\n"); // A file that somebody changed is kept.
  const again = await call({ op: "convert_tiles", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "o2"), name: "s", colorMode: "tile" });
  assert.equal(again.result.isError, true);
  assert.match(again.result.content[0].text, /already exist/);
});

test("convert_tiles writes byte-identical files on a second run", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "t.png"), 320, 200, tilePixel);
  const run = async (out) => {
    await call({ op: "convert_tiles", inputPath: path.join(dir, "t.png"), outputDir: path.join(dir, out), name: "level", colorMode: "char" });
    return fs.readdirSync(path.join(dir, out)).sort().map((name) => [name, fs.readFileSync(path.join(dir, out, name)).toString("hex")]);
  };
  const a = await run("a");
  assert.equal(a.length, 6);
  assert.deepEqual(a, await run("b"));
});

/** 320x200 picture: cell (0,0) has three colours (hires clash); the rest is plain. */
const bitmapPixel = (x, y) => (x < 8 && y < 8 ? [1, 2, 3][(x + y) % 3] : (x >> 3) % 2 === 0 ? 6 : 14);

test("render_bitmap display false writes a Koala file without a backend; the file reads back into the model", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  const out = path.join(dir, "pic.koa");
  const { data, result } = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "multicolor", outputPath: out, fileFormat: "koala", display: false });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.equal(data.displayed, false);
  assert.equal(data.file.bytes, 10003);
  const file = fs.readFileSync(out);
  assert.equal(file.length, 10003);
  assert.deepEqual([...file.subarray(0, 2)], [0x00, 0x60]);
  // The server of this file has a C64 Ultimate as its backend, so it matches the colours of the Ultimate.
  const prepared = await importImageAsVicBitmap({ imagePath: path.join(dir, "p.png"), mode: "multicolor", palette: "ultimate64" });
  const back = decodeBitmapFile(file, "koala");
  assert.deepEqual([...back.bitmapData], [...prepared.bitmapData]);
  assert.deepEqual([...back.screenRam], [...prepared.screenRam]);
  assert.deepEqual([...back.colorRam], [...prepared.colorRam]);
  assert.equal(back.backgroundColor, prepared.backgroundColor);
  assert.deepEqual([...encodeBitmapFile(back, "koala")], [...file], "write, read, write gives the same bytes");
  assert.equal(bitmapToIndexed(back).pixels.length, 64000);
});

test("render_bitmap display false writes an Art Studio file that reads back, with border colour", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  const out = path.join(dir, "pic.art");
  const { data } = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", outputPath: out, fileFormat: "artstudio", display: false, borderColor: 5 });
  assert.equal(data.file.bytes, 9009);
  const file = fs.readFileSync(out);
  assert.deepEqual([...file.subarray(0, 2)], [0x00, 0x20]);
  const prepared = await importImageAsVicBitmap({ imagePath: path.join(dir, "p.png"), mode: "hires", palette: "ultimate64" });
  const back = decodeBitmapFile(file, "artstudio");
  assert.deepEqual([...back.bitmapData], [...prepared.bitmapData]);
  assert.deepEqual([...back.screenRam], [...prepared.screenRam]);
  assert.equal(back.borderColor, 5);
  assert.equal(decodeBitmapFile(file.subarray(0, 9002), "artstudio").screenRam.length, 1000, "the 9002 byte form is read too");
  // The picture the file shows equals the picture the converter chose for the cells without a clash.
  const shown = bitmapToIndexed(back);
  for (let y = 8; y < 200; y += 1) for (let x = 0; x < 320; x += 1) assert.equal(shown.pixels[y * 320 + x], bitmapPixel(x, y));
});

test("render_bitmap reports the cell that exceeds the colour limit, for hires and multicolor", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  const hires = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", outputPath: path.join(dir, "h.art"), display: false });
  assert.equal(hires.data.clashes.length, 1);
  assert.deepEqual([hires.data.clashes[0].x, hires.data.clashes[0].y, hires.data.clashes[0].width, hires.data.clashes[0].height], [0, 0, 8, 8]);
  assert.equal(hires.data.clashes[0].colors.length, 3);
  // Multicolor: rows 0..4 are full-width bands in colours 1..5, so every cell of the top row has five colours plus
  // the background; uniform rows keep the horizontal downscale from mixing colours.
  await writeImage(path.join(dir, "m.png"), 320, 200, (x, y) => (y < 5 ? y + 1 : 0));
  const mc = await call({ op: "render_bitmap", imagePath: path.join(dir, "m.png"), format: "multicolor", outputPath: path.join(dir, "m.koa"), display: false });
  assert.equal(mc.data.clashes.length, 40);
  assert.deepEqual([mc.data.clashes[0].x, mc.data.clashes[0].y, mc.data.clashes[0].width, mc.data.clashes[0].height], [0, 0, 8, 8]);
  assert.deepEqual([mc.data.clashes[1].x, mc.data.clashes[39].x], [8, 312]);
  assert.deepEqual(mc.data.clashes[0].colors.slice().sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
  assert.equal(mc.data.clashes[0].kept.length, 4, "background plus three");
});

test("render_bitmap output is byte-identical on a repeat run and refuses to overwrite a file of somebody else without overwrite: true", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  for (const dither of ["none", "ordered", "diffusion"]) {
    const args = { op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "multicolor", display: false, dither };
    const a = await call({ ...args, outputPath: path.join(dir, `a-${dither}.koa`) });
    const b = await call({ ...args, outputPath: path.join(dir, `b-${dither}.koa`) });
    assert.ok(!a.result.isError && !b.result.isError);
    assert.deepEqual(fs.readFileSync(path.join(dir, `a-${dither}.koa`)), fs.readFileSync(path.join(dir, `b-${dither}.koa`)), dither);
  }
  fs.writeFileSync(path.join(dir, "a-none.koa"), "mine");
  const again = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "multicolor", display: false, outputPath: path.join(dir, "a-none.koa") });
  assert.equal(again.result.isError, true);
  assert.match(again.result.content[0].text, /already exist/);
  const replaced = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "multicolor", display: false, outputPath: path.join(dir, "a-none.koa"), overwrite: true });
  assert.ok(!replaced.result.isError);
});

test("a picture with many colours is diffused when the mode is chosen; a named plain mode is not dithered; ordered and diffusion change a smooth gradient", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "g.png"), 320, 200, () => 0);
  const gradient = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) {
    const v = Math.floor((x / 319) * 255);
    gradient.setPixelColor(((v << 24) | (v << 16) | (v << 8) | 0xff) >>> 0, x, y);
  }
  await gradient.write(path.join(dir, "g.png"));
  const base = await importImageAsVicBitmap({ imagePath: path.join(dir, "g.png"), mode: "hires" });
  const none = await importImageAsVicBitmap({ imagePath: path.join(dir, "g.png"), mode: "hires", dither: "none" });
  assert.deepEqual([...none.bitmapData], [...base.bitmapData]);
  const chosen = await importImageAsVicBitmap({ imagePath: path.join(dir, "g.png"), modes: ["hires"] });
  assert.ok(chosen.meanError < none.meanError);
  const ordered = await importImageAsVicBitmap({ imagePath: path.join(dir, "g.png"), mode: "hires", dither: "ordered" });
  const diffusion = await importImageAsVicBitmap({ imagePath: path.join(dir, "g.png"), mode: "hires", dither: "diffusion" });
  assert.notEqual(JSON.stringify([...ordered.bitmapData]), JSON.stringify([...base.bitmapData]));
  assert.notEqual(JSON.stringify([...diffusion.bitmapData]), JSON.stringify([...base.bitmapData]));
  assert.deepEqual([...diffusion.bitmapData], [...chosen.bitmapData]);
  assert.notEqual(JSON.stringify([...diffusion.bitmapData]), JSON.stringify([...ordered.bitmapData]));
});

/** Pixels of a converted picture that differ from expected(x, y), in 320x200 display coordinates. */
function wrongPixels(prepared, expected) {
  const shown = bitmapToIndexed(prepared);
  let wrong = 0;
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) if (shown.pixels[y * 320 + x] !== expected(x, y)) wrong += 1;
  return wrong;
}

for (const [mode, factor, pixel] of [
  ["hires", 2, (x, y) => ((x >> 2) + (y >> 2)) & 1],
  ["hires", 4, (x, y) => (((x >> 1) * 3 + (y >> 1) * 5) % 16)],
  ["multicolor", 2, (x, y) => [0, 2, 5, 7][((x >> 1) + y) % 4]],
]) {
  test(`[A:TOOL-942] render_bitmap ${mode} enlarges pixel art by the factor ${factor} without new colours or clashes`, async () => {
    const dir = tmp();
    await writeImage(path.join(dir, "art.png"), 320 / factor, 200 / factor, pixel);
    const prepared = await importImageAsVicBitmap({ imagePath: path.join(dir, "art.png"), mode });
    assert.equal(prepared.clashes.length, 0);
    assert.equal(wrongPixels(prepared, (x, y) => pixel(Math.floor(x / factor), Math.floor(y / factor))), 0);
    const stretched = await importImageAsVicBitmap({ imagePath: path.join(dir, "art.png"), mode, preserveAspect: false });
    assert.deepEqual(stretched.bitmapData, prepared.bitmapData);
  });
}

test("[A:TOOL-942] a picture with many colours is still interpolated when it is enlarged", async () => {
  const dir = tmp();
  // A grey ramp over 80 columns: with nearest neighbour every block of 4 display columns would hold one grey.
  const image = new Jimp({ width: 80, height: 50, color: 0x000000ff });
  for (let y = 0; y < 50; y += 1) for (let x = 0; x < 80; x += 1) image.setPixelColor(((x * 3) * 0x1000000 + ((x * 3) << 16) + ((x * 3) << 8) + 0xff) >>> 0, x, y);
  await image.write(path.join(dir, "photo.png"));
  const shown = bitmapToIndexed(await importImageAsVicBitmap({ imagePath: path.join(dir, "photo.png"), mode: "hires" }));
  let changesInsideBlocks = 0;
  for (let x = 1; x < 320; x += 1) if (x % 4 !== 0 && shown.pixels[x] !== shown.pixels[x - 1]) changesInsideBlocks += 1;
  assert.ok(changesInsideBlocks > 0);
});

test("render_bitmap names the backgroundColor with which a multicolor picture has fewer clashes", async () => {
  const dir = tmp();
  // Every cell has colour 5 and three others: legal with background 5, one colour too many with background 0.
  await writeImage(path.join(dir, "k.png"), 320, 200, (x, y) => [5, 1, 2, 7][((x >> 1) + y) % 4]);
  const load = (options) => importImageAsVicBitmap({ imagePath: path.join(dir, "k.png"), mode: "multicolor", ...options });
  const chosen = await load({ mode: undefined, modes: ["multicolor"] });
  // Each cell has the same four colours, so any of them serves as the background.
  assert.ok([1, 2, 5, 7].includes(chosen.backgroundColor));
  assert.equal(chosen.clashes.length, 0);
  const first = await load({});
  assert.equal(first.backgroundColor, 0);
  assert.equal(first.clashes.length, 1000);
  const color = Number(/backgroundColor (\d+) 0 cell/.exec(first.warnings.join(" "))?.[1]);
  const second = await load({ backgroundColor: color });
  assert.equal(second.clashes.length, 0);
  assert.deepEqual(second.warnings, []);
});

test("render_bitmap warns when a 160x200 picture is shown at half width in multicolor mode", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "n.png"), 160, 200, (x) => x % 2);
  const load = (options) => importImageAsVicBitmap({ imagePath: path.join(dir, "n.png"), mode: "multicolor", ...options });
  assert.match((await load({})).warnings.join(" "), /preserveAspect: false/);
  const native = await load({ preserveAspect: false });
  assert.deepEqual(native.warnings, []);
  assert.equal(wrongPixels(native, (x) => (x >> 1) % 2), 0);
});

test("render_bitmap warns when transparent pixels get a colour that the drawing uses", async () => {
  const dir = tmp();
  await writeTransparentImage(path.join(dir, "a.png"), 320, 200, (x, y) => (LETTER_A[y % 8][x % 8] === "#" ? 0 : -1));
  const load = (backgroundColor) => importImageAsVicBitmap({ imagePath: path.join(dir, "a.png"), mode: "hires", backgroundColor });
  assert.match((await load(0)).warnings.join(" "), /Transparent pixels became backgroundColor 0/);
  assert.deepEqual((await load(1)).warnings, []);
});

test("render_bitmap rejects display false without outputPath and a fileFormat that does not fit the mode", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  const nothing = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", display: false });
  assert.equal(nothing.result.isError, true);
  assert.match(nothing.result.content[0].text, /needs outputPath/);
  const mismatch = await call({ op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", display: false, outputPath: path.join(dir, "x.koa"), fileFormat: "koala" });
  assert.equal(mismatch.result.isError, true);
  assert.match(mismatch.result.content[0].text, /stores a multicolor bitmap/);
  assert.ok(!fs.existsSync(path.join(dir, "x.koa")));
});

test("dither keeps a flat palette-grey background flat, also as aspect-ratio padding", async () => {
  const dir = tmp();
  // Colour 11 (dark grey) everywhere; the image is square, so preserveAspect pads the 320x200 canvas.
  await writeImage(path.join(dir, "grey.png"), 100, 100, () => 11);
  for (const dither of ["ordered", "diffusion"]) {
    const out = path.join(dir, `g-${dither}.art`);
    const { result } = await call({ op: "render_bitmap", imagePath: path.join(dir, "grey.png"), format: "hires", display: false, outputPath: out, dither, backgroundColor: 11 });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const shown = bitmapToIndexed(decodeBitmapFile(fs.readFileSync(out), "artstudio"));
    assert.ok(shown.pixels.every((value) => value === 11), `${dither}: every pixel stays colour 11`);
  }
});

test("diffusion error is clamped: a flat out-of-gamut red (250,0,0) does not accumulate error into other colours", async () => {
  const dir = tmp();
  const image = new Jimp({ width: 160, height: 200, color: 0xfa0000ff });
  await image.write(path.join(dir, "red.png"));
  const out = path.join(dir, "red.art");
  await call({ op: "render_bitmap", imagePath: path.join(dir, "red.png"), format: "hires", display: false, outputPath: out, dither: "diffusion" });
  const shown = bitmapToIndexed(decodeBitmapFile(fs.readFileSync(out), "artstudio"));
  // Every pixel inside the picture area (x 80..239 when padded) has one colour, the perceptually nearest one, light red (index 10).
  const inside = new Set();
  for (let y = 0; y < 200; y += 1) for (let x = 80; x < 240; x += 1) inside.add(shown.pixels[y * 320 + x]);
  assert.deepEqual([...inside], [10]);
});

test("render_bitmap with display writes the file only after the display succeeded", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "p.png"), 320, 200, bitmapPixel);
  const out = path.join(dir, "shown.art");
  const failing = { ...ctx, client: { displayBitmap: async () => ({ success: false, details: { reason: "test" } }) } };
  const failed = await graphicsModuleGroup.invoke("c64_graphics", { op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", outputPath: out }, failing);
  assert.equal(failed.isError, true);
  assert.ok(!fs.existsSync(out), "no file after a failed display");
  const working = { ...ctx, client: { displayBitmap: async () => ({ success: true, details: { bank: 0 } }) } };
  const ok = await graphicsModuleGroup.invoke("c64_graphics", { op: "render_bitmap", imagePath: path.join(dir, "p.png"), format: "hires", outputPath: out }, working);
  assert.ok(!ok.isError, JSON.stringify(ok.content));
  assert.equal(fs.statSync(out).size, 9009);
});

test("convert_tiles has effect write, so no-destructive mode allows it", () => {
  for (const op of ["convert_sprites", "convert_font", "convert_tiles", "render_bitmap"]) {
    assert.equal(graphicsModuleGroup.effectOf("c64_graphics", { op }), "write", op);
  }
});
