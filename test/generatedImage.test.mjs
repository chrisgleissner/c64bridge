// Pictures of an image generator as sprite sheets (assets/generatedImage.ts), with pictures of known content and four
// real ones made with Codex's image tool (test/fixtures/generated, reduced in size).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Jimp } from "jimp";
import { generatedSheet, gifPictures } from "../src/assets/generatedImage.js";
import { TRANSPARENT } from "../src/assets/model.js";
import { encodeGif } from "../src/gifEncode.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "generated");
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "generated-"));
const LILAC = [220, 200, 250];

/** An 8x9 figure: black outline, green body, a white eye with a black pupil. */
const FIGURE = [
  "..0000..",
  ".055550.",
  "05511550",
  "05510550",
  "05555550",
  "05555550",
  ".055550.",
  ".05..50.",
  ".00..00.",
];

function noise(seed) {
  let state = seed;
  return () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return ((state >>> 16) / 65536) * 2 - 1; };
}

/** A picture as an image model draws one: large pixels of a fractional size, soft edges, a varying background. */
function fake({ width, height, pitch = 12.4, figures, background = () => LILAC, soft = 1, grain = 3 }) {
  const data = new Uint8Array(width * height * 4);
  const random = noise(7);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sum = [0, 0, 0];
      let samples = 0;
      for (let dy = -soft; dy <= soft; dy += 1) {
        for (let dx = -soft; dx <= soft; dx += 1) {
          let color = background(x / width, y / height);
          for (const { left, top, rows = FIGURE } of figures) {
            const pixel = rows[Math.floor((y + dy - top) / pitch)]?.[Math.floor((x + dx - left) / pitch)];
            if (pixel !== undefined && pixel !== ".") color = VIC_PALETTE[parseInt(pixel, 16)];
          }
          color.forEach((value, c) => { sum[c] += value; });
          samples += 1;
        }
      }
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) data[at + c] = Math.max(0, Math.min(255, Math.round(sum[c] / samples + grain * random())));
      data[at + 3] = 255;
    }
  }
  return { width, height, data };
}

const ROW = (count, extra = {}) => ({ width: 40 + count * 160, height: 200, figures: Array.from({ length: count }, (_, i) => ({ left: 40 + i * 160, top: 50 })), ...extra });
/** The colours of one cell as rows of text, cut to the part that holds the figure. */
function rows(sheet, cell = 0) {
  const { image, cellWidth, cellHeight } = sheet;
  const text = Array.from({ length: cellHeight }, (_, y) => Array.from({ length: cellWidth }, (__, x) => {
    const color = image.pixels[y * image.width + cell * cellWidth + x];
    return color === TRANSPARENT ? "." : color.toString(16);
  }).join("")).filter((row) => /[^.]/.test(row));
  const left = Math.min(...text.map((row) => row.search(/[^.]/)));
  const right = Math.max(...text.map((row) => row.replace(/\.+$/, "").length));
  return text.map((row) => row.slice(left, right));
}
const figuresOf = (sheet) => sheet.image.width / sheet.cellWidth;

test("fake pixel art of a fractional pixel size comes back pixel for pixel", () => {
  const picture = fake(ROW(3));
  const sheet = generatedSheet(picture, { mode: "hires" });
  assert.ok(Math.abs(sheet.pixelSize - 12.4) < 0.3, String(sheet.pixelSize));
  assert.equal(sheet.scale, 1);
  assert.equal(figuresOf(sheet), 3);
  // One colour: a figure that is mostly outline stays solid.
  assert.deepEqual(rows(sheet, 2), FIGURE.map((row) => row.replace(/[^.]/g, "5")));
});

test("colours: an outline over multicolor keeps black, body and eye; frames agree", () => {
  const sheet = generatedSheet(fake(ROW(3)), {});
  assert.equal(sheet.overlay, true);
  assert.deepEqual([sheet.cellWidth, sheet.cellHeight], [24, 21]);
  assert.match(sheet.choice, /^1x1 outline over multicolor: figures 8 x 9 at 100 %/);
  assert.deepEqual(rows(sheet, 0), rows(sheet, 2));
  assert.deepEqual([...new Set(rows(sheet).join(""))].sort(), [".", "0", "1", "5"]);
});

test("a gradient background is removed; a photo-like one, no figure and a tiny image are refused", () => {
  const sheet = generatedSheet(fake(ROW(2, { background: (x, y) => [180 + 50 * x, 160 + 60 * y, 230] })), {});
  assert.equal(figuresOf(sheet), 2);
  assert.equal(rows(sheet).length, 9);
  const random = noise(3);
  assert.throws(() => generatedSheet(fake(ROW(1, { background: () => [128 + 120 * random(), 128 + 120 * random(), 128], soft: 0 })), {}), /not one plain colour.*render_bitmap/);
  assert.throws(() => generatedSheet(fake({ width: 200, height: 100, figures: [] }), {}), /No figure found/);
  assert.throws(() => generatedSheet({ width: 1, height: 1, data: new Uint8Array(4) }, {}), /1 x 1 pixels/);
});

test("transparency is used when the picture has it", () => {
  const picture = fake(ROW(1, { soft: 0, grain: 0 }));
  for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i] === LILAC[0] && picture.data[i + 2] === LILAC[2]) picture.data[i + 3] = 0;
  assert.equal(rows(generatedSheet(picture, { mode: "hires" })).length, 9);
});

test("a figure near the background colour gets a warning and no holes", () => {
  // The body differs from the background by little.
  const body = VIC_PALETTE[5];
  const near = [body[0] + 14, body[1] + 12, body[2] + 12];
  const sheet = generatedSheet(fake(ROW(1, { background: () => near, grain: 1 })), {});
  assert.match(sheet.warnings.join(" "), /nearly the background colour/);
  assert.equal(rows(sheet).join("").includes("5"), true);
});

test("white enclosed in a figure on white stays, on another colour an enclosed area is a hole", () => {
  const ring = ["000000", "0....0", "0....0", "0....0", "0....0", "000000"];
  const on = (color) => generatedSheet(fake({ width: 200, height: 200, figures: [{ left: 60, top: 60, rows: ring }], background: () => color }), { mode: "hires" });
  assert.deepEqual(rows(on(LILAC)), ring);
  assert.match(on([255, 255, 255]).warnings.join(" "), /inside a figure were kept/);
});

test("figures: a spark stays with its figure, touching figures are cut when frames says so", () => {
  const spark = fake({ width: 500, height: 200, figures: [{ left: 40, top: 50 }, { left: 145, top: 40, rows: ["7"] }, { left: 300, top: 50 }] });
  assert.equal(figuresOf(generatedSheet(spark, {})), 2);
  const touching = fake({ width: 400, height: 200, figures: [{ left: 60, top: 50 }, { left: 159, top: 50 }] });
  assert.equal(figuresOf(generatedSheet(touching, {})), 1);
  const cut = generatedSheet(touching, { frames: 2 });
  assert.equal(figuresOf(cut), 2);
  assert.match(cut.warnings.join(" "), /touching figures were cut/);
  assert.throws(() => generatedSheet(fake(ROW(2)), { frames: 65 }), /frames must be 1 to 64/);
});

test("a jump is kept in the sprite when it fits and reported as heights when it does not", () => {
  const jump = (rise) => fake({ width: 400, height: 500, figures: [{ left: 40, top: 300 }, { left: 220, top: 300 - rise * 12.4 }] });
  const kept = generatedSheet(jump(6), {});
  assert.equal(kept.lift, undefined);
  assert.equal(kept.cellHeight, 21);
  const table = generatedSheet(jump(20), { fit: "1x1" });
  assert.deepEqual(table.lift, [0, 20]);
  assert.equal(table.scale, 1);
  assert.deepEqual(rows(table, 0), rows(table, 1));
});

test("several pictures share scale and colours; count keeps figures evenly and stores equal ones once", () => {
  const large = fake(ROW(1));
  const small = fake({ width: 200, height: 200, pitch: 11, figures: [{ left: 40, top: 60 }] });
  const sheet = generatedSheet([large, small, large], {});
  assert.deepEqual(rows(sheet, 1), rows(sheet, 0));
  const few = generatedSheet(fake(ROW(8)), { count: 4, once: true });
  assert.deepEqual([few.order.length, figuresOf(few)], [4, 1]);
  assert.throws(() => generatedSheet(fake(ROW(2)), { count: 3 }), /count must be 1 to 2/);
});

test("the pictures of an animated GIF are read in order", async () => {
  const frames = [0, 1].map((shift) => {
    const pixels = new Uint8Array(64 * 64).fill(3);
    for (let y = 20; y < 40; y += 1) pixels.fill(2, y * 64 + 20 + shift * 4, y * 64 + 40 + shift * 4);
    return { pixels, durationMs: 100 };
  });
  const gif = encodeGif(frames, 64, 64);
  const pictures = await gifPictures(gif);
  assert.equal(pictures.length, 2);
  assert.deepEqual([...pictures[1].data.subarray((20 * 64 + 41) * 4, (20 * 64 + 41) * 4 + 3)], [...VIC_PALETTE[2]]);
});

async function load(name) {
  return (await Jimp.read(path.join(FIXTURES, `${name}.png`))).bitmap;
}

test("pictures made by an image model: pixel size, figures and colours", async () => {
  const frog = generatedSheet(await load("frog-jump"), { frames: 4 });
  assert.ok(Math.abs(frog.pixelSize - 6.45) < 0.2, String(frog.pixelSize));
  assert.equal(frog.scale, 1);
  assert.deepEqual([frog.cellWidth, frog.cellHeight], [48, 42]);
  assert.equal(frog.lift, undefined);
  const knight = generatedSheet(await load("knight-walk"), {});
  assert.equal(figuresOf(knight), 4);
  assert.equal(knight.warnings.some((warning) => /nearly the background/.test(warning)), false);
  assert.ok(new Set(knight.image.pixels).has(2), "the red plume");
  assert.equal(figuresOf(generatedSheet(await load("explosion"), {})), 8);
  const monster = generatedSheet(await load("monster-smooth"), {});
  assert.equal(monster.pixelSize, undefined);
  assert.equal(figuresOf(monster), 3);
  assert.ok(new Set(monster.image.pixels).has(1), "the white of the eye");
});

async function run(args) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op: "convert_sprites", ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  return { result, data: result.structuredContent?.data, text: result.content[0].text, image: result.content.find((entry) => entry.type === "image") };
}

test("[A:TOOL-999z] convert_sprites: one call gives the sprite files, the tables and a preview", { timeout: 120_000 }, async () => {
  const out = dir();
  const answer = await run({ inputPath: path.join(FIXTURES, "monster-smooth.png"), fit: "1x1", anim: "1-3 2 @10fps", movement: "table", outputDir: out, name: "monster" });
  assert.notEqual(answer.result.isError, true, answer.text);
  assert.ok(answer.image, "preview");
  assert.equal(answer.data.frames, 3);
  assert.equal(answer.data.lift.length, 3);
  const include = fs.readFileSync(path.join(out, "monster.inc"), "utf8");
  assert.match(include, /monster_anim_all = 0/);
  assert.match(include, /monster_lift:\n {4}\.byte/);
  assert.match(include, /monster_path_len = 20/);
  assert.match(include, /monster_step:/);
  assert.equal(fs.statSync(path.join(out, "monster.bin")).size, answer.data.sprites * 64);
});

test("convert_sprites: a folder or a list of pictures is one animation; errors say what to do", { timeout: 120_000 }, async () => {
  const folder = dir();
  const write = async (name, picture) => {
    const image = new Jimp({ width: picture.width, height: picture.height });
    image.bitmap.data.set(picture.data);
    await image.write(path.join(folder, name));
    return path.join(folder, name);
  };
  const files = [await write("walk2.png", fake(ROW(1))), await write("walk10.png", fake(ROW(2)))];
  const fromFolder = await run({ inputPath: folder });
  assert.equal(fromFolder.data.frames, 3, fromFolder.text);
  assert.equal((await run({ inputPaths: files, count: 2 })).data.frames, 1);
  for (const [args, pattern] of [
    [{ inputPaths: files, anim: "1-4" }, /"4" is not a picture number from 1 to 3/],
    [{ inputPaths: files, anim: "@99fps" }, /anim: @99fps/],
    [{ inputPaths: files, cellWidth: 24 }, /use fit instead/],
    [{ fit: "auto", pixels: "11" }, /inputPath \(a file or a folder\)/],
    [{ inputPath: path.join(FIXTURES, "explosion.png"), cellWidth: 24 }, /pass fit "auto"/],
    [{ inputPath: path.join(path.parse(FIXTURES).root, "etc", "sheet.png"), fit: "auto" }, /Copy the file into the working directory/],
  ]) {
    const answer = await run(args);
    assert.equal(answer.result.isError, true, answer.text);
    assert.match(answer.text, pattern);
  }
});
