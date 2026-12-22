import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { decodeSprite } from "../src/assets/sprites.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const ctx = { client: undefined, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const convert = async (args) => {
  const result = await graphicsModuleGroup.invoke("c64_graphics", args, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-assets-"));
const rgba = (index) => (((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);

/** Writes an image; `pixel(x, y)` returns a palette index or -1 for transparent. */
async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x00000000 });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = pixel(x, y);
      if (color >= 0) image.setPixelColor(rgba(color), x, y);
    }
  }
  await image.write(file);
}

/** Sheet of 4x4 cells (24x21): frame f draws multicolor pixels from a fixed pseudo-random pattern in colours 1, 2 and 5. */
const COLORS = [-1, 1, 2, 5];
const mcPattern = (frame, px, py) => COLORS[(frame * 7 + px * 3 + py * 5 + ((px * py) % 3)) % 4];
const sheetPixel = (x, y) => {
  const frame = Math.floor(y / 21) * 4 + Math.floor(x / 24);
  return mcPattern(frame, Math.floor((x % 24) / 2), y % 21);
};

test("convert_sprites multicolor: 16 frames become a 1024 byte .bin that decodes to the sheet", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "sheet.png"), 96, 84, sheetPixel);
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "sheet.png"), outputDir: path.join(dir, "out"), name: "hero", mode: "multicolor", sharedColors: [1, 2] });
  assert.equal(data.sprites, 16);
  assert.equal(data.frames, 16);
  assert.equal(data.clashes.length, 0);
  const bin = fs.readFileSync(path.join(dir, "out", "hero.bin"));
  assert.equal(bin.length, 16 * 64);
  assert.equal(bin[63], 0, "padding byte");
  assert.deepEqual(data.files.map((f) => path.basename(f.path)), ["hero.bin", "hero.inc", "hero.png"]);
  for (let frame = 0; frame < 16; frame += 1) {
    const sprite = { bytes: bin.subarray(frame * 64, frame * 64 + 63), multicolor: true, color: 5 };
    const decoded = decodeSprite(sprite, [1, 2]);
    for (let y = 0; y < 21; y += 1) {
      for (let x = 0; x < 24; x += 1) {
        const expected = sheetPixel((frame % 4) * 24 + x, Math.floor(frame / 4) * 21 + y);
        assert.equal(decoded[y * 24 + x], expected, `frame ${frame} pixel ${x},${y}`);
      }
    }
  }
});

test("convert_sprites bits: bit pairs 01, 10 and 11 map to $D025, the sprite colour and $D026", async () => {
  const dir = tmp();
  // One sprite, first row: pixels 0..3 are shared1 (1), own (5), shared2 (2), transparent.
  const row = [1, 5, 2, -1];
  await writeImage(path.join(dir, "s.png"), 24, 21, (x, y) => (y === 0 && x < 8 ? row[Math.floor(x / 2)] : -1));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "bits", mode: "multicolor", sharedColors: [1, 2] });
  const bin = fs.readFileSync(path.join(dir, "out", "bits.bin"));
  assert.equal(bin[0], 0b01_10_11_00);
  assert.equal(data.clashes.length, 0);
});

test("convert_sprites include assembles with the built-in assembler and holds the same bytes as the .bin", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "sheet.png"), 96, 84, (x, y) => {
    return sheetPixel(x, y);
  });
  await convert({ op: "convert_sprites", inputPath: path.join(dir, "sheet.png"), outputDir: path.join(dir, "out"), name: "hero", mode: "multicolor", sharedColors: [1, 2] });
  const bin = fs.readFileSync(path.join(dir, "out", "hero.bin"));
  const include = fs.readFileSync(path.join(dir, "out", "hero.inc"), "utf8");
  const prg = assemblyToPrgDetailed(`*=$2000\n${include}`).prg;
  assert.equal(prg[0] | (prg[1] << 8), 0x2000);
  assert.deepEqual([...prg.subarray(2, 2 + 16 * 64)], [...bin]);
  // The frame table follows the data and holds pointer values $80..$8F for sprites at $2000.
  const table = prg.subarray(2 + 16 * 64, 2 + 16 * 64 + 16);
  assert.deepEqual([...table], Array.from({ length: 16 }, (_, i) => 0x80 + i));
});

test("two runs with the same input write byte-identical files", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "sheet.png"), 96, 84, sheetPixel);
  const run = async (out) => {
    for (const args of [
      { op: "convert_sprites", mode: "multicolor", name: "hero" },
      { op: "convert_sprites", mode: "hires", name: "hi" },
      { op: "convert_font", name: "font" },
    ]) {
      const { result } = await convert({ ...args, inputPath: path.join(dir, "sheet.png"), outputDir: path.join(dir, out) });
      assert.ok(!result.isError, JSON.stringify(result.content));
    }
    return fs.readdirSync(path.join(dir, out)).sort().map((name) => [name, fs.readFileSync(path.join(dir, out, name)).toString("hex")]);
  };
  // convert_font cannot take a 96x84 sheet with fewer than 256 glyphs wrongly: 12x10 glyphs = 120, which is allowed.
  assert.deepEqual(await run("a"), await run("b"));
});

test("a multicolor sprite with five colours is reported with its position in the sheet", async () => {
  const dir = tmp();
  // Second cell of a 2-cell sheet uses colours 1, 2, 3, 4 and 5; the first cell uses colour 1 only.
  const colors = [1, 2, 3, 4, 5];
  await writeImage(path.join(dir, "s.png"), 48, 21, (x, y) => (x < 24 ? (y === 0 ? 1 : -1) : (y === 0 && x < 34 ? colors[Math.floor((x - 24) / 2)] : -1)));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "five", mode: "multicolor" });
  assert.equal(data.clashes.length, 1);
  const [clash] = data.clashes;
  assert.equal(clash.x, 24);
  assert.equal(clash.y, 0);
  assert.equal(clash.frame, 1);
  assert.equal(clash.index, 1);
  assert.deepEqual([...clash.colors].sort(), [1, 2, 3, 4, 5]);
  // Three colours stay: two shared (auto) and one own; the other two are replaced.
  assert.equal(clash.kept.length, 3);
  assert.ok(clash.replacedPixels >= 1);
});

test("[A:TOOL-949] the default shared colours are a pair that changes no pixel when there is one", async () => {
  const dir = tmp();
  // Five one-colour sprites (5) and one with the colours 1, 2 and 3: only a pair from 1, 2, 3 keeps every pixel.
  await writeImage(path.join(dir, "s.png"), 144, 21, (x) => (x < 120 ? 5 : 1 + Math.floor((x - 120) / 8)));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "s", mode: "multicolor" });
  assert.equal(data.clashes.length, 0, JSON.stringify(data.clashes));
  assert.deepEqual(data.sharedColors, [1, 2]);
});

test("a hires sprite with two colours is reported as a clash", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, (x, y) => (y === 0 && x < 4 ? (x < 2 ? 1 : 2) : -1));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "two", mode: "hires" });
  assert.equal(data.clashes.length, 1);
  assert.deepEqual([...data.clashes[0].colors].sort(), [1, 2]);
});

test("overlay splits each cell into a hires outline sprite and a multicolor fill sprite", async () => {
  const dir = tmp();
  // Outline colour 0 (darkest) around a fill of colours 2 and 5.
  await writeImage(path.join(dir, "s.png"), 24, 21, (x, y) => {
    if (x < 4 || x >= 20 || y < 2 || y >= 19) return -1;
    if (x < 6 || x >= 18 || y < 4 || y >= 17) return 0;
    return x < 12 ? 2 : 5;
  });
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "ov", mode: "multicolor", overlay: true, sharedColors: [2, 5] });
  assert.equal(data.sprites, 2);
  assert.equal(data.spritesPerFrame, 2);
  assert.equal(data.outlineColor, 0);
  assert.equal(data.clashes.length, 0);
  const bin = fs.readFileSync(path.join(dir, "out", "ov.bin"));
  const [outline, fill] = [bin.subarray(0, 63), bin.subarray(64, 127)];
  const source = (x, y) => {
    if (x < 4 || x >= 20 || y < 2 || y >= 19) return -1;
    if (x < 6 || x >= 18 || y < 4 || y >= 17) return 0;
    return x < 12 ? 2 : 5;
  };
  const front = decodeSprite({ bytes: outline, multicolor: false, color: 0 }, [2, 5]);
  const back = decodeSprite({ bytes: fill, multicolor: true, color: 1 }, [2, 5]);
  let outlinePixels = 0;
  for (let y = 0; y < 21; y += 1) {
    for (let x = 0; x < 24; x += 1) {
      const composite = front[y * 24 + x] !== -1 ? front[y * 24 + x] : back[y * 24 + x];
      assert.equal(composite, source(x, y), `pixel ${x},${y}`);
      if (front[y * 24 + x] !== -1) outlinePixels += 1;
      if (source(x, y) === 0) assert.equal(back[y * 24 + x], -1, "outline pixels are open in the fill sprite");
    }
  }
  assert.ok(outlinePixels > 0);
});

test("overlay needs multicolor mode, and cell sizes of a multicolor sheet must be even", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, () => 1);
  const base = { op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "x" };
  assert.equal((await convert({ ...base, mode: "hires", overlay: true })).result.isError, true);
  assert.equal((await convert({ ...base, mode: "multicolor", cellWidth: 23 })).result.isError, true);
  assert.equal((await convert({ ...base, mode: "hires", name: "1bad" })).result.isError, true);
});

test("differing pixel pairs in a multicolor sheet are counted in a warning", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, (x, y) => (y === 0 && x < 2 ? (x === 0 ? 1 : 2) : -1));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "p", mode: "multicolor" });
  assert.match(data.warnings[0], /1 multicolor pixel pair/);
});

test("a cell larger than one sprite becomes several sprites in row-major order", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 48, 42, (x, y) => (x === 0 && y === 0 ? 1 : x === 24 && y === 21 ? 1 : -1));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "big", mode: "hires", cellWidth: 48, cellHeight: 42 });
  assert.equal(data.frames, 1);
  assert.equal(data.sprites, 4);
  const bin = fs.readFileSync(path.join(dir, "out", "big.bin"));
  assert.equal(bin[0], 0x80, "top left sprite");
  assert.equal(bin[3 * 64], 0x80, "bottom right sprite is number 3");
  assert.equal(bin[64], 0);
});

test("convert_font writes glyphs in screen-code order: glyph n is at row n/16, column n%16", async () => {
  const dir = tmp();
  // 16x16 glyphs. Glyph n has bit k of n drawn as ink in row 0 at pixel k, and ink in row 7 at pixel 7 so that no glyph is empty.
  await writeImage(path.join(dir, "font.png"), 128, 128, (x, y) => {
    const glyph = Math.floor(y / 8) * 16 + Math.floor(x / 8);
    const gx = x % 8;
    const gy = y % 8;
    if (gy === 0) return (glyph >> (7 - gx)) & 1 ? 1 : 0;
    return gy === 7 && gx === 7 ? 1 : 0;
  });
  const { data } = await convert({ op: "convert_font", inputPath: path.join(dir, "font.png"), outputDir: path.join(dir, "out"), name: "f" });
  assert.equal(data.glyphs, 256);
  assert.equal(data.background, 0);
  const bin = fs.readFileSync(path.join(dir, "out", "f.bin"));
  assert.equal(bin.length, 2048);
  for (const n of [0, 1, 15, 16, 17, 65, 128, 255]) {
    assert.equal(bin[n * 8], n, `row 0 of glyph ${n}`);
    assert.equal(bin[n * 8 + 7], 0x01, `row 7 of glyph ${n}`);
  }
  const include = fs.readFileSync(path.join(dir, "out", "f.inc"), "utf8");
  const prg = assemblyToPrgDetailed(`*=$3000\n${include}`).prg;
  assert.deepEqual([...prg.subarray(2, 2 + 2048)], [...bin]);
});

test("convert_font reports a glyph with two ink colours and rejects more than 256 glyphs", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "f.png"), 16, 8, (x, y) => (y === 0 && x === 9 ? 2 : y === 0 && x === 10 ? 2 : y === 0 && x === 11 ? 3 : 0));
  const { data } = await convert({ op: "convert_font", inputPath: path.join(dir, "f.png"), outputDir: path.join(dir, "out"), name: "f" });
  assert.equal(data.clashes.length, 1);
  assert.equal(data.clashes[0].index, 1);
  assert.equal(data.clashes[0].x, 8);
  await writeImage(path.join(dir, "big.png"), 136, 128, () => 0);
  assert.equal((await convert({ op: "convert_font", inputPath: path.join(dir, "big.png"), outputDir: path.join(dir, "out"), name: "f" })).result.isError, true);
});

test("output paths outside the allowed directories are rejected", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, () => 1);
  const { result } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: "/proc/c64bridge-denied", name: "x", mode: "hires" });
  assert.equal(result.isError, true);
});

test("a multicolor pair with one transparent pixel uses the opaque pixel and is counted as a mismatch", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, (x, y) => (y === 0 && x === 1 ? 5 : -1));
  const { data } = await convert({ op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "t", mode: "multicolor", sharedColors: [1, 2] });
  assert.match(data.warnings[0], /1 multicolor pixel pair/);
  assert.equal(fs.readFileSync(path.join(dir, "out", "t.bin"))[0], 0b10_000000);
});

test("existing output files are refused unless overwrite is true, and nothing is written when any target exists", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "s.png"), 24, 21, () => 1);
  const args = { op: "convert_sprites", inputPath: path.join(dir, "s.png"), outputDir: path.join(dir, "out"), name: "o", mode: "hires" };
  assert.ok(!(await convert(args)).result.isError);
  fs.rmSync(path.join(dir, "out", "o.bin"));
  fs.writeFileSync(path.join(dir, "out", "o.inc"), "keep");
  const refused = await convert(args);
  assert.equal(refused.result.isError, true);
  assert.equal(fs.existsSync(path.join(dir, "out", "o.bin")), false, "no file of the set was written");
  assert.equal(fs.readFileSync(path.join(dir, "out", "o.inc"), "utf8"), "keep");
  assert.ok(!(await convert({ ...args, overwrite: true })).result.isError);
  assert.notEqual(fs.readFileSync(path.join(dir, "out", "o.inc"), "utf8"), "keep");
  assert.deepEqual(fs.readdirSync(path.join(dir, "out")).sort(), ["o.bin", "o.inc", "o.png"], "no temporary files remain");
});

test("convert_font warns when the background is a guess, and background overrides it", async () => {
  const dir = tmp();
  // Transparent pixels and opaque colour 1: the guess is transparent paper.
  await writeImage(path.join(dir, "f.png"), 8, 8, (x) => (x < 6 ? 1 : -1));
  const base = { op: "convert_font", inputPath: path.join(dir, "f.png"), outputDir: path.join(dir, "out"), name: "f", overwrite: true };
  const guessed = (await convert(base)).data;
  assert.match(guessed.warnings[0], /guessed as transparent/);
  const chosen = (await convert({ ...base, background: "transparent" })).data;
  assert.equal(chosen.warnings, undefined);
  assert.equal(chosen.background, "transparent");
  assert.equal(fs.readFileSync(path.join(dir, "out", "f.bin"))[0], 0b11111100);
  assert.equal((await convert({ ...base, background: "red" })).result.isError, true);
});

test("a file that is not a readable image is rejected before decoding", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "x.png"), "not an image at all, just text");
  const { result } = await convert({ op: "convert_font", inputPath: path.join(dir, "x.png"), outputDir: path.join(dir, "out"), name: "f" });
  assert.equal(result.isError, true);
});

test("real VICE: the .bin loaded at $2000 reads back identically through c64_extract sprites", { skip: !realVice }, async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "sheet.png"), 96, 84, sheetPixel);
  await realViceSession({ port: 6526, display: ":126" }, async (call) => {
    const converted = await call("c64_graphics", { op: "convert_sprites", inputPath: path.join(dir, "sheet.png"), outputDir: path.join(dir, "out"), name: "hero", mode: "multicolor", sharedColors: [1, 2] });
    assert.equal(converted.sprites, 16);
    const bin = fs.readFileSync(path.join(dir, "out", "hero.bin"));
    await call("c64_memory", { op: "write", address: "$2000", bytes: bin.toString("hex") });
    const readBack = await call("c64_memory", { op: "read", address: "$2000", length: 1024 });
    assert.equal(String(readBack.hexData).replace(/[^0-9a-fA-F]/g, "").toLowerCase(), bin.toString("hex"));
    const extracted = await call("c64_extract", { op: "sprites", address: "$2000", length: 1024, stride: 64, maxSprites: 16, minNonZeroRows: 1, minSetBits: 1, includeBase64: true, pauseDuringRead: false });
    assert.equal(extracted.sprites.length, 16);
    extracted.sprites.forEach((sprite, index) => {
      const bytes = Buffer.from(sprite.base64, "base64");
      assert.deepEqual([...bytes.subarray(0, 63)], [...bin.subarray(index * 64, index * 64 + 63)], `sprite ${index}`);
    });
  });
});
