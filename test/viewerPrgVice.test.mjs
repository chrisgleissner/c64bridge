// The viewer programs of render_bitmap and the colours that they show, on a real x64sc.
import test from "#test/runner";
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { buildViewerPrg } from "../src/assets/viewerPrg.js";
import { displayedPixels, importImageAsVicBitmap, VIC_PALETTE } from "../src/vicBitmap.js";
import { VICE_DEFAULT_PALETTE } from "../src/vicConvert.js";
import { gateVice, VICE_DRIVE_ARGS, viceCommand } from "./helpers/knowledgeVice.mjs";
import { writeSynthetic } from "./helpers/syntheticPictures.mjs";

// Converting a picture in all modes takes seconds, and more on a busy machine.
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-viewer-"));
async function synthetic(name) {
  const file = path.join(tmp(), `${name}.png`);
  await writeSynthetic(name, file);
  return file;
}

/** The screen that x64sc shows 6 seconds after it autostarted the program, as colour indices of its text window. */
async function screenAfterRun(vice, prg, video, extra = []) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "view.prg"), prg);
  const shot = path.join(dir, "shot.png");
  const launch = viceCommand(vice, ["-default", "-console", "-warp", "+sound", ...VICE_DRIVE_ARGS, `-${video}`, "-autostartprgmode", "1", "-limitcycles", "8000000", ...extra,
    "-exitscreenshot", shot, "-autostart", path.join(dir, "view.prg")], { timeoutSec: 600 });
  const run = spawnSync(launch.command, launch.args, { env: launch.env, cwd: dir, stdio: "ignore", timeout: 700_000 });
  if (run.error) throw run.error;
  const { bitmap } = await Jimp.read(shot);
  // The text window of the screenshot: PAL 384 x 272, NTSC 384 x 247.
  const top = video === "pal" ? 35 : 23;
  return Array.from({ length: 320 * 200 }, (_, p) => {
    const at = ((top + Math.floor(p / 320)) * bitmap.width + 32 + (p % 320)) * 4;
    return (bitmap.data[at] << 16) | (bitmap.data[at + 1] << 8) | bitmap.data[at + 2];
  });
}

for (const [video, mode] of [["pal", "hires"], ["pal", "multicolor"], ["ntsc", "multicolor"]]) {
  test(`[A:TOOL-999e] real VICE (${video}): the ${mode} viewer program shows the predicted picture, pixel by pixel`, { timeout: 600_000 }, async (t) => {
    const vice = gateVice(t, { display: true });
    if (!vice) return;
    const picture = await importImageAsVicBitmap({ imagePath: await synthetic("photo"), mode });
    const seen = await screenAfterRun(vice, buildViewerPrg(picture), video);
    const expected = displayedPixels(picture);
    // On PAL the screenshot has the RGB values of VICE_DEFAULT_PALETTE. An NTSC screen has other colours, so there
    // each colour index has to appear as one colour of its own.
    const colorOf = new Map(VICE_DEFAULT_PALETTE.map(([r, g, b], i) => [i, (r << 16) | (g << 8) | b]));
    if (video === "ntsc") {
      colorOf.clear();
      for (let p = 0; p < expected.length; p += 1) if (!colorOf.has(expected[p])) colorOf.set(expected[p], seen[p]);
      assert.equal(new Set(colorOf.values()).size, colorOf.size);
    }
    assert.equal(expected.reduce((wrong, color, p) => wrong + (seen[p] !== colorOf.get(color) ? 1 : 0), 0), 0);
  });
}

// The raster position at which RUN happens depends on the autostart delay, so two delays are two start moments.
const START_MOMENTS = [3, 4].map((seconds) => ["+autostart-delay-random", "-autostart-delay", String(seconds)]);

// The left columns of "sunset" need two sprites in afli; those of "banded" are exact with one.
for (const [mode, name] of [["afli", "sunset"], ["afli", "banded"], ["fli", "sunset"]]) {
  for (const video of ["pal", "ntsc", "ntscold"]) {
    test(`[A:TOOL-999g] [A:VIC-161] real VICE (${video}): the ${mode} viewer program of the ${name} picture shows the predicted picture, pixel by pixel, from two start moments`, { timeout: 600_000 }, async (t) => {
      const vice = gateVice(t, { display: true });
      if (!vice) return;
      const picture = await importImageAsVicBitmap({ imagePath: await synthetic(name), mode });
      assert.equal(Boolean(picture.fli.strip), mode === "afli" && name === "sunset");
      const expected = displayedPixels(picture);
      const prg = buildViewerPrg(picture);
      for (const moment of START_MOMENTS) {
        const seen = await screenAfterRun(vice, prg, video, moment);
        const colorOf = new Map(VICE_DEFAULT_PALETTE.map(([r, g, b], i) => [i, (r << 16) | (g << 8) | b]));
        if (video !== "pal") {
          colorOf.clear();
          for (let p = 0; p < expected.length; p += 1) if (!colorOf.has(expected[p])) colorOf.set(expected[p], seen[p]);
          assert.equal(new Set(colorOf.values()).size, colorOf.size);
        }
        assert.equal(expected.reduce((wrong, color, p) => wrong + (seen[p] !== colorOf.get(color) ? 1 : 0), 0), 0);
      }
    });
  }
}

test("[A:VICE-028] x64sc shows the 16 colours of the palette that is documented and used", { timeout: 600_000 }, async (t) => {
  const spec = fs.readFileSync(new URL("../data/graphics/vic-spec.md", import.meta.url), "utf8");
  const documented = spec.split("\n").find((line) => line.includes("A:VICE-028")).match(/#[0-9A-F]{6}/g).map((value) => parseInt(value.slice(1), 16));
  assert.deepEqual(documented, VICE_DEFAULT_PALETTE.map(([r, g, b]) => (r << 16) | (g << 8) | b));
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const file = path.join(tmp(), "bars.png");
  const image = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let p = 0; p < 320 * 200; p += 1) image.bitmap.data.set([...VIC_PALETTE[((p % 320) >> 3) % 16], 255], p * 4);
  await image.write(file);
  const seen = await screenAfterRun(vice, buildViewerPrg(await importImageAsVicBitmap({ imagePath: file })), "pal");
  assert.deepEqual(Array.from({ length: 16 }, (_, i) => seen[i * 8]), documented);
});
