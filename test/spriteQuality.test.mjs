// What named pictures look like as sprites: a black line around them, the colours that people expect, a whole body for a walk, and a saved preview that can be shown.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { findPicture, parsePictureList, pictureLibrary } from "../src/assets/pictures.js";
import { withBodies } from "../src/assets/pictureSheet.js";
import { reducePictures } from "../src/assets/pictureReduce.js";

const quiet = () => {};
/** The answer, the sprites as rows of 12 colours (-1 is transparent), and the saved preview. */
async function sprites(svg, extra = {}, op = "convert_sprites") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quality-"));
  const result = await toolRegistry.invoke("c64_graphics", { op, svg, ...extra, outputDir: dir, name: "x" }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  assert.notEqual(result.isError, true, result.content[0].text);
  const { data } = result.structuredContent;
  const file = (name) => fs.readFileSync(path.join(dir, name));
  const png = (await Jimp.fromBuffer(file("x.png"))).bitmap;
  const frames = fs.existsSync(path.join(dir, "x.frames.png")) ? (await Jimp.fromBuffer(file("x.frames.png"))).bitmap : undefined;
  const bin = fs.existsSync(path.join(dir, "x.bin")) ? file("x.bin") : Buffer.alloc(0);
  const inc = file("x.inc").toString("utf8");
  fs.rmSync(dir, { recursive: true });
  const cells = Array.from({ length: bin.length / 64 }, (_, i) => Array.from({ length: 21 * 12 }, (__, p) => [-1, data.sharedColors?.[0], data.colors[i], data.sharedColors?.[1]][(bin[i * 64 + Math.floor(p / 12) * 3 + ((p % 12) >> 2)] >> (6 - 2 * (p % 4))) & 3]));
  return { data, text: result.content[0].text, cells, png, frames, bin, inc };
}
const mainColor = (cell) => {
  const counts = new Map();
  for (const color of cell) if (color > 0) counts.set(color, (counts.get(color) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
};
/** Coloured pixels that touch the background. */
const open = (cell) => cell.filter((color, p) => color > 0 && [p % 12 ? p - 1 : p, p % 12 < 11 ? p + 1 : p, p - 12, p + 12].some((q) => cell[q] === -1)).length;

test("[A:TOOL-996p] a named sprite in multicolor has a black line around it, unless the shared colours are given without black", async () => {
  const list = "bear, robot, egg, carrot, sword, tree, car, dragon, key, wizard";
  const { cells, data } = await sprites(list);
  assert.equal(data.sharedColors[0], 0);
  cells.forEach((cell, i) => assert.equal(open(cell), 0, `picture ${i + 1}`));
  assert.ok((await sprites(list, { sharedColors: [0, 8] })).cells.every((cell) => open(cell) === 0));
  assert.ok((await sprites(list, { sharedColors: [8, 15] })).cells.every((cell) => open(cell) > 10));
  // A picture of one ink is no silhouette.
  const { cells: [sword], data: one } = await sprites("double axe");
  assert.equal(one.mode, "multicolor");
  assert.equal(open(sword), 0);
  const walk = await sprites("dog", { anim: "walk @8fps" });
  assert.ok(walk.cells.length === 4 && walk.cells.every((cell) => open(cell) === 0));
});

test("[A:TOOL-996q] things have the colour that people expect, alone and in a list", async () => {
  const expected = { egg: [1], carrot: [8], cheese: [7], apple: [2], banana: [7], cherry: [2], tree: [5], "frying pan": [11, 12], "pepper mill": [8, 9], bear: [8, 9], lion: [7], pig: [10], frog: [5], ghost: [1], robot: [12, 15], coin: [7], crown: [7], heart: [2], rabbit: [1], elephant: [12, 15], "fire truck": [2], skeleton: [1] };
  const names = Object.keys(expected);
  for (const [name, colors] of Object.entries(expected)) assert.ok(colors.includes(mainColor((await sprites(name)).cells[0])), name);
  for (let i = 0; i < names.length; i += 5) {
    const list = names.slice(i, i + 5), { cells } = await sprites(list.join(", "));
    list.forEach((name, k) => assert.ok(expected[name].includes(mainColor(cells[k])), `${name} is ${mainColor(cells[k])} among ${list.join(", ")}`));
  }
});

test("[A:TOOL-996r] what walks, runs or swims has a body: a head is replaced by another version, or the answer says what fits", async () => {
  const run = { anim: "right: run @10fps; left: right flip" };
  const whole = await sprites("bear", run), face = await sprites("face bear", run);
  assert.ok(whole.bin.equals(face.bin));
  // The line between two legs, or the background, interrupts the lower rows.
  assert.ok(whole.cells.some((cell) => /[1-9a-f]0+[1-9a-f]/.test(cell.slice(18 * 12, 19 * 12).map((c) => (c < 0 ? "0" : c.toString(16))).join(""))));
  assert.ok(!(await sprites("face bear", { anim: "hop" })).bin.equals((await sprites("bear", { anim: "hop" })).bin), "a head can hop");
  const moose = await sprites("moose", { anim: "walk @8fps" });
  assert.match(moose.text, /only the head of .{1,2}moose.*hop or bob/);
  const use = (name) => `<svg viewBox="0 0 24 21"><use href="${name}" width="24" height="21"/></svg>`;
  assert.ok((await sprites(use("face bear"), run)).bin.equals((await sprites(use("bear"), run)).bin));
  const both = withBodies({ names: parsePictureList("face bear, face fox"), pictures: parsePictureList("face bear, face fox") }, "go: bear walk").drawing.names;
  assert.deepEqual(both.map(({ picture }) => picture.head === true), [false, true]);
  // The credit names the picture that is drawn.
  assert.doesNotMatch((await sprites("head bear", run)).inc, /Icons made by/);
  for (const name of ["king", "wizard", "knight", "robot", "pirate", "ninja", "witch", "goblin", "lion", "wolf", "fox", "panda", "cow", "dog", "cat", "man", "woman", "warrior", "viking", "monk", "spy", "scarecrow", "boxer"]) assert.notEqual(findPicture(name).picture.head, true, name);
});

test("pictures of a head are marked as such in the pack", () => {
  const { subjects, pictures } = pictureLibrary();
  const heads = subjects.filter(({ versions }) => pictures[versions[0].picture].head).map(({ name }) => name);
  assert.deepEqual(heads.sort(), ["baby", "moose"]);
});

test("the common things of games that the pack lacked have pictures of their own", () => {
  for (const name of ["frying pan", "pepper mill", "claw", "moth", "boxer"]) {
    const found = findPicture(name);
    assert.equal(found.unknown, undefined, name);
    assert.equal(found.subject, name);
  }
});

test("[A:TOOL-996s] the saved .png is the enlarged preview with gaps on a neutral colour", async () => {
  const { png } = await sprites("egg, carrot, frying pan, cheese, pepper mill");
  const at = (bitmap, x, y) => [...bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4)];
  assert.ok(png.width >= 5 * 24 * 4 && png.width <= 800, `${png.width}`);
  const paper = at(png, 0, 0);
  assert.ok([11, 12, 14, 15].some((color) => VIC_PALETTE[color].join() === paper.slice(0, 3).join()), paper.join());
  assert.equal(paper[3], 255);
  const row = Array.from({ length: png.width }, (_, x) => at(png, x, 0).join());
  const gap = row.find((color) => color !== paper.join());
  assert.equal(row.filter((color, x) => color === gap && row[x - 1] !== gap).length, 4);
  // An animation has every step, each sequence from the start of a row.
  const long = await sprites("dog", { anim: "right: run @30fps; left: right flip" });
  const scale = 800 / long.png.width;
  assert.ok(scale >= 1 && long.png.height > 4 * 21 * 3, `${long.png.width} x ${long.png.height}`);
  const tiles = await sprites("water, tree", { anim: "flow: water flow @6fps" }, "convert_tiles");
  assert.ok(tiles.png.width >= 2 * 16 * 8, `${tiles.png.width}`);
});

test("parts that get the same colour are parted by a black line", () => {
  const width = 24, height = 21, samples = 8, W = width * samples, data = new Uint8Array(W * height * samples * 4);
  const fill = (x0, y0, x1, y1, rgb) => { for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data.set([...rgb, 255], (y * W + x) * 4); };
  // Two reds, with colours that take the other two places.
  fill(32, 16, 160, 80, [255, 90, 90]);
  fill(32, 80, 160, 152, [150, 10, 20]);
  const options = { width, height, samples, kind: "multicolor", expected: true, shared: [0, 2], ownColors: 3 };
  const [plain] = reducePictures([{ width: W, height: height * samples, data }], options);
  const [lined] = reducePictures([{ width: W, height: height * samples, data }], { ...options, inked: () => true });
  const column = (picture) => Array.from({ length: height }, (_, y) => picture[y * width + 12]);
  assert.ok(!column(plain).slice(3, 18).includes(0));
  assert.ok(column(lined).slice(5, 15).includes(0), column(lined).join());
});

test("[A:TOOL-996t] open, strike, spin and walk move the part of a picture that moves, and the rest stands still", async () => {
  const parted = { gate: "open", chest: "open", door: "open", "carnivorous plant": "open", catapult: "strike", warrior: "strike", lever: "strike", car: "spin", train: "spin", "mine cart": "spin", helicopter: "spin", wolf: "walk", horse: "walk" };
  for (const [name, on] of Object.entries(parted)) {
    const { cells } = await sprites(name, { anim: `${on} @8fps` });
    assert.ok(cells.length >= 2 && cells.length <= 4, name);
    const changed = cells[0].map((color, p) => cells.some((cell) => cell[p] !== color));
    const drawn = cells[0].map((color, p) => cells.some((cell) => cell[p] !== -1));
    const share = changed.filter(Boolean).length / drawn.filter(Boolean).length;
    assert.ok(share > 0.02 && share < 0.75, `${name}: ${share}`);
  }
  // The grating rises: the opening is free from below, the towers beside it are the same in every step.
  const { cells } = await sprites("gate", { anim: "open @8fps" });
  const rows = (cell, from, to, left, right) => cell.filter((_, p) => p >= from * 12 && p < to * 12 && p % 12 >= left && p % 12 <= right);
  assert.ok(rows(cells[0], 15, 19, 4, 7).some((color) => color > 0));
  assert.ok(rows(cells.at(-1), 12, 19, 4, 7).every((color) => color === 0));
  for (const cell of cells) for (const [left, right] of [[0, 2], [9, 11]]) assert.deepEqual(rows(cell, 0, 21, left, right), rows(cells[0], 0, 21, left, right));
  // The body of a walking wolf stands still while its legs swing.
  const wolf = (await sprites("wolf", { anim: "walk @8fps" })).cells;
  for (const cell of wolf) assert.deepEqual(rows(cell, 0, 12, 0, 11), rows(wolf[0], 0, 12, 0, 11));
  assert.notDeepEqual(wolf[1], wolf[3]);
  // A picture without such a part is bent as a whole.
  assert.ok((await sprites("claw", { anim: "open @8fps" })).cells.length >= 2);
});

test("a four-legged animal from the side has the proportions of a grown one", () => {
  for (const name of ["wolf", "dog", "fox", "cat", "lion", "tiger", "horse", "cow", "bear", "goat", "sheep", "elephant", "pig", "deer"]) {
    const { picture } = findPicture(name);
    const legs = picture.parts.filter((part) => part.on === "walk");
    assert.equal(legs.length, 4, name);
    assert.ok(legs.every((leg) => picture.height - leg.y > picture.height * 0.25), name);
    assert.ok(picture.width > picture.height * 0.95, name);
  }
});

test("[A:TOOL-996s] a mirrored sequence keeps the rate, the walker walks and the bird flaps, and the pictures of a list have names", async () => {
  const saved = async (args) => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "names-"));
    const result = await toolRegistry.invoke("c64_graphics", { op: "convert_sprites", outputDir, name: "x", ...args }, {});
    return { data: JSON.parse(result.content[0].text), inc: fs.readFileSync(path.join(outputDir, "x.inc"), "utf8") };
  };
  const rates = ({ inc }) => /x_rate:\n\s*\.byte (.*)/.exec(inc)[1];
  assert.equal(rates(await saved({ svg: "wolf", anim: "right: walk @12fps; left: right flip" })), "12, 12");
  assert.equal(rates(await saved({ svg: "wolf", anim: "right: walk @12fps; left: right flip @6fps" })), "12, 6");
  const both = await saved({ svg: "wolf, bird", anim: "right: walk @12fps; left: right flip; flap: flap @10fps" });
  assert.deepEqual(both.data.animations, { right: 6, left: 6, flap: 5 });
  assert.equal(rates(both), "12, 12, 10");
  const list = await saved({ svg: "diver, octopus, sea turtle" });
  assert.match(list.inc, /^x_diver = 0\nx_octopus = 1\nx_turtle = 2$/m);
  assert.match(list.data.use, /x_diver = 0/);
});

test("[A:TOOL-996s] background is the colour of the preview only, and the answer says that inexact names are drawn", async () => {
  const draw = async (args) => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "paper-"));
    const result = await toolRegistry.invoke("c64_graphics", { op: "convert_sprites", svg: "purple-spotted wolf, key", outputDir, name: "x", ...args }, {});
    return { data: JSON.parse(result.content[0].text), bin: fs.readFileSync(path.join(outputDir, "x.bin")), png: await Jimp.read(path.join(outputDir, "x.png")) };
  };
  const plain = await draw({}), blue = await draw({ background: 6 });
  assert.deepEqual(blue.bin, plain.bin);
  const [r, g, b] = VIC_PALETTE[6], { width, height, data } = blue.png.bitmap;
  let hits = 0;
  for (let i = 0; i < width * height; i += 1) if (Math.abs(data[i * 4] - r) + Math.abs(data[i * 4 + 1] - g) + Math.abs(data[i * 4 + 2] - b) < 12) hits += 1;
  assert.ok(hits > width * height * 0.3, String(hits));
  assert.match(plain.data.versions, /^All of these are drawn\. /);
});

test("a lamp post, a crow and a barred gate have pictures of their own", () => {
  for (const [id, names] of Object.entries({ "o:street-lamp": "street lantern, street lamp, lamp post", "o:crow": "raven, crow", "o:gate": "portcullis, castle gate" })) {
    for (const name of names.split(", ")) { const { picture, unknown } = findPicture(name, { tiles: true }); assert.equal(picture.id, id); assert.equal(unknown, undefined); }
  }
});
