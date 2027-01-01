// The picture converter of render_bitmap: how close its pictures are to their sources, and what the tool answers.
// The viewer programs run on a real x64sc in viewerPrgVice.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { buildViewerPrg } from "../src/assets/viewerPrg.js";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { displayedPixels, importImageAsVicBitmap, VIC_PALETTE } from "../src/vicBitmap.js";
import { stripColorMayChange } from "../src/vicFliStrip.js";
import { convertCells, perceptualError, targetPicture, VICE_DEFAULT_PALETTE } from "../src/vicConvert.js";
import { SYNTHETIC, writeSynthetic } from "./helpers/syntheticPictures.mjs";

// Converting a picture in all modes takes seconds, and more on a busy machine.
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-vicconvert-"));
async function synthetic(name) {
  const file = path.join(tmp(), `${name}.png`);
  await writeSynthetic(name, file);
  return file;
}

// `before` is the mean error of the converter that mapped every pixel to the nearest RGB colour and kept the most
// frequent colours of a cell (commit d43de3ad, the better of its two modes), measured with perceptualError against
// the x64sc palette. `limit` is what this converter must stay under.
const ERRORS = {
  gradient: { before: 11.54, limit: 5.0 },
  photo: { before: 11.29, limit: 4.0 },
  flat: { before: 10.43, limit: 9.9 },
  transparent: { before: 4.75, limit: 1.8 },
  tiny: { before: 12.5, limit: 5.5 },
  huge: { before: 11.33, limit: 4.0 },
};

for (const [name, { before, limit }] of Object.entries(ERRORS)) {
  test(`[A:TOOL-999d] the ${name} picture is converted with a mean error below ${limit}, before ${before}`, { timeout: 600_000 }, async () => {
    assert.ok(name in SYNTHETIC && limit < before);
    const prepared = await importImageAsVicBitmap({ imagePath: await synthetic(name) });
    assert.ok(prepared.meanError < limit, `mean error ${prepared.meanError}`);
  });
}

// Conversions of one picture in several modes, each made once.
const converted = new Map();
async function convert(name, mode) {
  const key = `${name} ${mode}`;
  if (!converted.has(key)) converted.set(key, synthetic(name).then((imagePath) => importImageAsVicBitmap({ imagePath, mode })));
  return converted.get(key);
}

for (const name of ["sunset", "plasma", "photo"]) {
  test(`[A:TOOL-999h] the FLI modes lower the error of the ${name} picture, and without a mode one of them is taken`, { timeout: 600_000 }, async () => {
    const [auto, hires, multicolor, afli, fli] = await Promise.all([undefined, "hires", "multicolor", "afli", "fli"].map((mode) => convert(name, mode)));
    const plain = Math.min(hires.meanError, multicolor.meanError);
    const best = Math.min(afli.meanError, fli.meanError);
    assert.ok(best < plain * 0.85, `FLI ${best}, plain ${plain}`);
    assert.ok(auto.mode === "afli" || auto.mode === "fli", auto.mode);
    assert.equal(auto.meanError, best);
  });
}

test("without a mode a plain bitmap is taken unless FLI is measurably better", { timeout: 600_000 }, async () => {
  const [auto, hires, multicolor] = await Promise.all([undefined, "hires", "multicolor"].map((mode) => convert("flat", mode)));
  assert.equal(auto.meanError, Math.min(hires.meanError, multicolor.meanError));
  assert.equal(auto.mode, auto.meanError === hires.meanError ? "hires" : "multicolor");
});

test("[A:TOOL-999h] in multicolour FLI the three left character columns show one colour per line", { timeout: 600_000 }, async () => {
  const pixels = displayedPixels(await convert("sunset", "fli"));
  for (let y = 0; y < 200; y += 1) assert.equal(new Set(pixels.subarray(y * 320, y * 320 + 24)).size, 1, `line ${y}`);
});

/** perceptualError of the left 24 columns alone, and of the others. */
async function errorsOf(name, pixels) {
  const { bitmap } = await Jimp.read(await synthetic(name));
  const target = targetPicture(320, 200, bitmap.data, VICE_DEFAULT_PALETTE, VIC_PALETTE, 0);
  return [[0, 24], [24, 320]].map(([from, to]) => {
    const width = to - from;
    const cut = (source, size) => {
      const out = new source.constructor(width * 200 * size);
      for (let y = 0; y < 200; y += 1) out.set(source.subarray((y * 320 + from) * size, (y * 320 + to) * size), y * width * size);
      return out;
    };
    return perceptualError({ width, height: 200, linear: cut(target.linear, 3), lab: cut(target.lab, 3), exact: cut(target.exact, 1) }, cut(pixels, 1), VICE_DEFAULT_PALETTE);
  });
}

for (const name of ["sunset", "plasma", "photo"]) {
  test(`[A:TOOL-999h] the left columns of the ${name} picture in hires FLI are as close to the source as the rest`, { timeout: 600_000 }, async () => {
    const picture = await convert(name, "afli");
    const pixels = displayedPixels(picture);
    const [left, rest] = await errorsOf(name, pixels);
    const single = Uint8Array.from(pixels, (color, p) => (p % 320 < 24 ? picture.fli.lineColors[Math.floor(p / 320)] : color));
    const [before] = await errorsOf(name, single);
    assert.ok(left < before * 0.5, `left ${left}, with one colour per line ${before}`);
    assert.ok(left < rest * 1.25, `left ${left}, rest ${rest}`);
  });
}

test("[A:VIC-161] the sprites over the left columns change at most one colour per line, and none where the viewer has no time", { timeout: 600_000 }, async () => {
  const { strip } = (await convert("sunset", "afli")).fli;
  for (let y = 0; y < 200; y += 1) {
    const colors = strip.colors.subarray(y * 4, y * 4 + 4);
    if (y > 0) {
      const changed = colors.filter((color, r) => color !== strip.colors[y * 4 - 4 + r]).length;
      assert.ok(changed <= (stripColorMayChange(y) ? 1 : 0), `line ${y}: ${changed} changes`);
    }
    // Two pixels share one colour of the multicolour sprite; each of them may show the hires sprite instead.
    for (let x = 0; x < 24; x += 2) {
      const pair = [...strip.pixels.subarray(y * 24 + x, y * 24 + x + 2)];
      assert.ok([15, ...colors.subarray(1)].some((behind) => pair.every((pixel) => pixel === behind || pixel === colors[0])), `line ${y}, pixel ${x}`);
    }
  }
});

test("the viewer has room for a colour change on every line that allows one", () => {
  const colors = new Uint8Array(800);
  for (let y = 1; y < 200; y += 1) for (let r = 0; r < 4; r += 1) colors[y * 4 + r] = colors[y * 4 - 4 + r] ^ (r === y % 4 && stripColorMayChange(y) ? 7 : 0);
  const pixels = Uint8Array.from({ length: 24 * 200 }, (_, p) => colors[Math.floor(p / 24) * 4]);
  const fli = { screens: new Uint8Array(8000), lineColors: new Uint8Array(200), sprite: true, strip: { pixels, colors } };
  const prg = buildViewerPrg({ mode: "afli", borderColor: 0, bitmapData: new Uint8Array(8000), colorRam: new Uint8Array(1000), fli });
  assert.equal(0x0801 + prg.length - 2, 0x7f80);
});

test("[A:TOOL-999h] left columns that are exact with one colour per line keep the single sprite; few colours are met exactly with two", { timeout: 600_000 }, async () => {
  const banded = await convert("banded", "afli");
  assert.equal(banded.fli.strip, undefined);
  const blocks = await convert("blocks", "afli");
  assert.equal(blocks.meanError, 0);
  assert.ok(blocks.fli.strip);
});

test("a cell takes the colours with the smallest error, not the most frequent ones", { timeout: 600_000 }, () => {
  // One cell: most pixels are two nearly equal greys, a few are white. Keeping the two greys by count loses the white.
  const rgba = new Uint8Array(320 * 200 * 4);
  for (let p = 0; p < 320 * 200; p += 1) rgba.set([0, 0, 0, 255], p * 4);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) rgba.set(x < 3 ? [...VICE_DEFAULT_PALETTE[11], 255] : x < 6 ? [...VICE_DEFAULT_PALETTE[12], 255] : [255, 255, 255, 255], (y * 320 + x) * 4);
  }
  const picture = targetPicture(320, 200, rgba, VICE_DEFAULT_PALETTE, VIC_PALETTE, 0);
  const { pixels } = convertCells(picture, VICE_DEFAULT_PALETTE, "none");
  assert.equal(pixels[7], 1, "the white pixels stay white");
});

test("an exact picture of at most 16 colours has no error, and a given background colour is used", { timeout: 600_000 }, async () => {
  const file = path.join(tmp(), "exact.png");
  const image = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let p = 0; p < 320 * 200; p += 1) image.bitmap.data.set([...VIC_PALETTE[((p % 320) >> 3) % 16], 255], p * 4);
  await image.write(file);
  const free = await importImageAsVicBitmap({ imagePath: file });
  assert.equal(free.meanError, 0);
  assert.deepEqual([...displayedPixels(free).subarray(0, 320)], Array.from({ length: 320 }, (_, x) => (x >> 3) % 16));
  const given = await importImageAsVicBitmap({ imagePath: file, mode: "multicolor", backgroundColor: 9 });
  assert.equal(given.backgroundColor, 9);
});

test("1x1 pictures and pictures without an opaque pixel are converted", { timeout: 600_000 }, async () => {
  const dir = tmp();
  await new Jimp({ width: 1, height: 1, color: 0xffffffff }).write(path.join(dir, "one.png"));
  const one = await importImageAsVicBitmap({ imagePath: path.join(dir, "one.png") });
  assert.equal(displayedPixels(one)[100 * 320 + 160], 1);
  assert.equal(displayedPixels(one)[0], 0, "the bars are black");
  await new Jimp({ width: 40, height: 30, color: 0x12345600 }).write(path.join(dir, "none.png"));
  const none = await importImageAsVicBitmap({ imagePath: path.join(dir, "none.png"), backgroundColor: 6 });
  assert.equal(none.meanError, 0);
  assert.ok(displayedPixels(none).every((color) => color === 6));
});

test("[A:TOOL-999c] the colours are matched against the palette of the named screen", { timeout: 600_000 }, async () => {
  const imagePath = await synthetic("photo");
  const vice = await importImageAsVicBitmap({ imagePath, mode: "hires" });
  const ultimate = await importImageAsVicBitmap({ imagePath, mode: "hires", palette: "ultimate64" });
  assert.notDeepEqual([...vice.bitmapData], [...ultimate.bitmapData]);
});

test("the viewer program loads below $D000 and holds screen, colours and bitmap", { timeout: 600_000 }, async () => {
  const picture = await importImageAsVicBitmap({ imagePath: await synthetic("gradient"), mode: "multicolor" });
  const prg = buildViewerPrg(picture);
  assert.deepEqual([...prg.subarray(0, 2)], [0x01, 0x08]);
  const at = (address, length) => [...prg.subarray(2 + address - 0x0801, 2 + address - 0x0801 + length)];
  assert.deepEqual(at(0x0801, 12), [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00]);
  assert.deepEqual(at(0x0c00, 1000), [...picture.screenRam]);
  assert.deepEqual(at(0x1000, 1000), [...picture.colorRam]);
  assert.deepEqual(at(0x2000, 8000), [...picture.bitmapData]);
  assert.equal(0x0801 + prg.length - 2, 0x3f40);
});

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const noBackend = new Proxy({}, { get() { throw new Error("backend must not be used"); } });
async function render(args, { client = noBackend, platform = "vice" } = {}) {
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "render_bitmap", ...args }, { client, logger, platform: { id: platform, features: [], limitedFeatures: [] } });
  return { result, text: result.content[0].text, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
}

test("outputPath ending in .prg writes the viewer program without a backend and reports the picture briefly", { timeout: 600_000 }, async () => {
  const dir = tmp();
  const imagePath = await synthetic("tiny");
  const { data } = await render({ imagePath, outputPath: path.join(dir, "show.PRG"), display: false });
  assert.equal(data.file.fileFormat, "prg");
  const prepared = await importImageAsVicBitmap({ imagePath, mode: data.mode });
  assert.deepEqual([...fs.readFileSync(data.file.path)], [...buildViewerPrg(prepared)]);
  assert.equal(data.meanError, prepared.meanError);
  assert.equal(data.clashCells, prepared.clashes.length);
  assert.ok(data.clashes.length <= 48);
  assert.equal(data.palette, "vice");
  assert.equal(data.screenMatches, undefined);
  // The own file is replaced; one that somebody changed is not.
  assert.ok(!(await render({ imagePath, outputPath: data.file.path, display: false })).result.isError);
  fs.appendFileSync(data.file.path, "x");
  const again = await render({ imagePath, outputPath: data.file.path, display: false });
  assert.match(again.text, /already exist/);
  assert.ok(!(await render({ imagePath, outputPath: data.file.path, display: false, overwrite: true })).result.isError);
});

test("with format auto a .koa or .art name decides the mode; another name keeps the file format of the mode", { timeout: 600_000 }, async () => {
  const dir = tmp();
  const imagePath = await synthetic("tiny");
  const write = async (name) => (await render({ imagePath, outputPath: path.join(dir, name), display: false })).data;
  assert.deepEqual([(await write("a.koa")).mode, (await write("b.art")).mode], ["multicolor", "hires"]);
  for (const name of ["plain", "other.bin"]) {
    const data = await write(name);
    assert.equal(data.file.fileFormat, data.mode === "multicolor" ? "koala" : "artstudio");
  }
});

test("on a C64 Ultimate the colours of the Ultimate are matched unless palette says otherwise", { timeout: 600_000 }, async () => {
  const args = { imagePath: await synthetic("tiny"), display: false };
  const out = () => path.join(tmp(), "a.prg");
  assert.equal((await render({ ...args, outputPath: out() }, { platform: "c64u" })).data.palette, "ultimate64");
  assert.equal((await render({ ...args, outputPath: out(), palette: "vice" }, { platform: "c64u" })).data.palette, "vice");
});

test("after display on VICE the answer says whether the screen shows the converted picture", { timeout: 600_000 }, async () => {
  const imagePath = await synthetic("tiny");
  const expected = displayedPixels(await importImageAsVicBitmap({ imagePath, mode: "hires" }));
  const client = (pixels, width = 320) => ({
    displayBitmap: async () => ({ success: true, details: {} }),
    captureFrames: async () => ({ frames: [{ width, height: 200, pixels }] }),
  });
  const shown = async (value) => (await render({ imagePath, format: "hires" }, { client: value })).data.screenMatches;
  assert.equal(await shown(client(expected)), true);
  assert.equal(await shown(client(new Uint8Array(64000).fill(3))), false);
  assert.equal(await shown(client(expected, 384)), undefined);
  assert.equal(await shown({ displayBitmap: async () => ({ success: true }), captureFrames: async () => { throw new Error("no frame"); } }), undefined);
});

test("[A:TOOL-999h] render_bitmap writes an FLI viewer for the best mode and says what it costs; own addresses keep a plain bitmap", { timeout: 600_000 }, async () => {
  const imagePath = await synthetic("sunset");
  const dir = tmp();
  const best = await render({ imagePath, display: false, outputPath: path.join(dir, "best.prg") });
  assert.ok(best.data.mode === "afli" || best.data.mode === "fli", best.text);
  assert.match(best.data.cpu, /CPU/);
  assert.equal(0x0801 + fs.statSync(best.data.file.path).size - 2, 0x7f80);
  const own = await render({ imagePath, display: false, outputPath: path.join(dir, "own.koa"), bitmapAddress: "$6000" });
  assert.equal(own.data.mode, "multicolor");
  // Without a .prg the running program keeps the machine.
  const given = [];
  const shown = await render({ imagePath }, { client: { displayBitmap: async (picture) => { given.push(picture.mode); return { success: true, details: {} }; } } });
  assert.ok(given.length === 1 && ["hires", "multicolor"].includes(given[0]), `${given} ${shown.text}`);
  const refused = await render({ imagePath, display: false, outputPath: path.join(dir, "no.prg"), format: "fli", screenAddress: "$0c00" });
  assert.equal(refused.result.isError, true);
});
