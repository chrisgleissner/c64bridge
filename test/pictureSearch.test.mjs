// The search that follows error diffusion in render_bitmap (src/vicRefine.ts): how much closer it brings a picture, how
// calm the dithering is, and what the tool says about it.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { displayedPixels, importImageAsVicBitmap } from "../src/vicBitmap.js";
import { VICE_DEFAULT_PALETTE } from "../src/vicConvert.js";
import { blurredLabError } from "./helpers/blurredLabError.mjs";
import { writeSynthetic } from "./helpers/syntheticPictures.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-search-"));
async function synthetic(name) {
  const file = path.join(tmp(), `${name}.png`);
  await writeSynthetic(name, file);
  return file;
}

// `before` is the mean CIELAB error after a blur (blurredLabError) of the converter of commit 74ae17aa, which searched
// only the FLI modes, and those with another weight; `share` is what may be left of it.
const SEARCHED = {
  sunset: { hires: [15.62, 0.65], multicolor: [15.49, 0.6], afli: [7.16, 0.8], fli: [9.16, 0.85] },
  plasma: { hires: [10.63, 0.75], multicolor: [11.45, 0.6], afli: [5.87, 0.85], fli: [7.45, 0.9] },
};
for (const [name, modes] of Object.entries(SEARCHED)) {
  for (const [mode, [before, share]] of Object.entries(modes)) {
    test(`[A:TOOL-997a] a dithered ${mode} picture of ${name} has at most ${share} of the CIELAB error ${before} of the earlier converter`, { timeout: 600_000 }, async () => {
      const imagePath = await synthetic(name);
      const picture = await importImageAsVicBitmap({ imagePath, mode, dither: "diffusion" });
      const { bitmap } = await Jimp.read(imagePath);
      const error = blurredLabError(bitmap.data, displayedPixels(picture), VICE_DEFAULT_PALETTE);
      assert.ok(error < before * share, `error ${error}, before ${before}`);
    });
  }
}

test("[A:TOOL-997b] a grey between two palette greys is dithered with its neighbours, not with black and white", { timeout: 600_000 }, async () => {
  const file = path.join(tmp(), "grey.png");
  const image = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let p = 0; p < 320 * 200; p += 1) { const v = 158 + Math.floor((p % 320) / 16); image.bitmap.data.set([v, v, v, 255], p * 4); }
  await image.write(file);
  for (const mode of ["multicolor", "afli"]) {
    const pixels = displayedPixels(await importImageAsVicBitmap({ imagePath: file, mode, dither: "diffusion" }));
    const harsh = pixels.filter((color) => color === 0 || color === 1).length;
    assert.ok(harsh < 320 * 200 * 0.001, `${mode}: ${harsh} black or white pixels`);
  }
});

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const noBackend = new Proxy({}, { get() { throw new Error("backend must not be used"); } });
async function render(args) {
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "render_bitmap", ...args }, { client: noBackend, logger, platform: { id: "vice", features: [], limitedFeatures: [] } });
  return { result, text: result.content[0].text, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
}

test("[A:TOOL-997c] quality says in one line whether another call can get closer", { timeout: 600_000 }, async () => {
  const dir = tmp();
  const sunset = await synthetic("sunset");
  const quality = async (args) => {
    const { data, text } = await render({ imagePath: sunset, display: false, preview: true, ...args });
    assert.ok(data.quality.length < 90 && !data.quality.includes("\n"), text);
    return data.quality;
  };
  assert.match(await quality({ outputPath: path.join(dir, "a.prg") }), /^closest mode; further calls do not get closer$/);
  assert.match(await quality({}), /^closest plain bitmap; /);
  assert.match(await quality({ format: "multicolor", dither: "diffusion" }), /format auto takes the closest mode/);
  assert.match(await quality({ format: "multicolor" }), /dither "diffusion" is closer/);
  assert.equal(await quality({ imagePath: await synthetic("blocks"), outputPath: path.join(dir, "b.prg") }), "exact");
});

test("[A:TOOL-997d] an even area whose colour is out of reach is shown in one colour in every mode", { timeout: 600_000 }, async () => {
  const file = path.join(tmp(), "red.png");
  await new Jimp({ width: 320, height: 200, color: 0xfa0000ff }).write(file);
  for (const mode of ["hires", "multicolor", "afli", "fli"]) {
    const pixels = displayedPixels(await importImageAsVicBitmap({ imagePath: file, mode, dither: "diffusion" }));
    assert.equal(new Set(pixels.filter((_, p) => p % 320 >= 24)).size, 1, mode);
  }
});
