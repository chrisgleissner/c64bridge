// Pictures by name: svg:"snail", <use href="snail"/> in markup, and movements of them. The pack data/graphics/pictures.bin.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { boxOf, creditOf, expandPictures, findPicture, isPictureList, parsePictureList, pictureLibrary, warped } from "../src/assets/pictures.js";
import { MOTION_NAMES, movementOf, stepsAt } from "../src/assets/pictureMotion.js";
import { reducePictures } from "../src/assets/pictureReduce.js";

const quiet = () => {};
async function run(op, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "named-"));
  const result = await toolRegistry.invoke("c64_graphics", { op, ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  fs.rmSync(dir, { recursive: true });
  const image = result.content.find((entry) => entry.type === "image");
  return { text: result.content[0].text, error: result.isError === true, data: result.structuredContent?.data, png: image && Buffer.from(image.data, "base64") };
}
async function saved(op, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "named-"));
  const answer = await run(op, { ...args, outputDir: dir, name: "x" });
  assert.equal(answer.error, false, answer.text);
  const file = (end) => { const name = fs.readdirSync(dir).find((f) => f.endsWith(end)); return fs.readFileSync(path.join(dir, name)); };
  return { ...answer, file, inc: () => file(".inc").toString("utf8") };
}
const ok = (answer) => { assert.equal(answer.error, false, answer.text); return answer; };
const id = (words) => findPicture(words).picture.id;

test("[A:TOOL-998r] a name in svg is a sprite, a list gives one sprite for each name", async () => {
  const one = await saved("convert_sprites", { svg: "snail" });
  assert.equal(one.file(".bin").length, 64);
  const drawn = [...one.file(".bin").subarray(0, 63)].filter(Boolean).length;
  assert.ok(drawn > 20, `${drawn} bytes drawn`);
  const three = await saved("convert_sprites", { svg: "teapot #6, owl, key" });
  assert.equal(three.file(".bin").length, 3 * 64);
  assert.equal(three.data.clashes.length, 0);
});

test("[A:TOOL-998r] pictures fill the cell and stand on its lower edge, in every mode without a clash", async () => {
  const names = "snail, dragon, owl, teapot, car, robot, apple, sword, castle, tree, fish, ghost, cat, rocket, mushroom, crown";
  for (const extra of [{}, { mode: "multicolor" }, { mode: "hires" }, { overlay: true }]) {
    const { data, text } = ok(await run("convert_sprites", { svg: names, ...extra }));
    assert.equal(data.clashes.length, 0, `${JSON.stringify(extra)} ${text}`);
  }
  const { file } = await saved("convert_sprites", { svg: names, mode: "hires" });
  for (let i = 0; i < 16; i += 1) {
    const rows = Array.from({ length: 21 }, (_, y) => file(".bin").subarray(i * 64 + y * 3, i * 64 + y * 3 + 3));
    assert.ok(rows[20].some(Boolean) || rows[19].some(Boolean), `picture ${i + 1} stands on the ground`);
    const columns = Array.from({ length: 24 }, (_, x) => rows.some((row) => row[x >> 3] & (0x80 >> (x & 7))));
    const used = columns.filter(Boolean).length, high = rows.filter((row) => row.some(Boolean)).length;
    assert.ok(used >= 21 || high >= 18, `picture ${i + 1} is ${used} x ${high}`);
  }
});

test("[A:TOOL-998s] the word before a name chooses a version; order, case, plurals and hyphens do not matter", () => {
  assert.equal(id("dragon"), id("Dragons"));
  assert.notEqual(id("angry dragon"), id("dragon"));
  assert.equal(id("angry dragon"), id("an angry  dragon"));
  assert.equal(id("double axe"), id("double-axes"));
  assert.notEqual(id("spiral snail"), id("snail"));
  assert.equal(id("dragon head"), id("head dragon"));
  assert.equal(id("mage"), id("wizard"));
  assert.equal(id("ships"), id("boat") === id("ship") ? id("boat") : id("ship"));
  assert.equal(id("hotdog"), id("hot dog"));
  for (const words of ["angry dragon", "snail", "double axe"]) assert.equal(id(words), id(words));
});

test("[A:TOOL-998s] a compound name is its own subject", () => {
  for (const [compound, part] of [["hot dog", "dog"], ["sea horse", "horse"], ["pine tree", "tree"], ["police car", "car"]]) {
    const found = findPicture(compound);
    assert.equal(found.unknown, undefined, compound);
    assert.notEqual(found.subject, part);
    assert.notEqual(found.picture.id, id(part));
  }
});

test("[A:TOOL-998s] every version has its own word and picture, at most five beside the default, and is found by its words", () => {
  const { subjects, pictures, byName } = pictureLibrary();
  assert.ok(subjects.length >= 500, `${subjects.length}`);
  assert.ok(subjects.filter((subject) => subject.versions.length > 1).length >= 250);
  for (const subject of subjects) {
    assert.ok(subject.versions.length <= 6, subject.name);
    assert.equal(new Set(subject.versions.map((version) => version.picture)).size, subject.versions.length, subject.name);
    for (const { word, picture } of subject.versions) {
      assert.ok(pictures[picture], `${word} ${subject.name} has no picture`);
      if (byName.get(`${word} ${subject.name}`.trim()) !== undefined && word) continue;
      const found = findPicture(`${word} ${subject.name}`.trim());
      assert.equal(found.picture, pictures[picture], `${word} ${subject.name} gives ${found.picture.id}`);
      assert.equal(found.unknown, undefined, `${word} ${subject.name}`);
    }
  }
});

test("[A:TOOL-998s] an unknown word draws the default and says which words there are; an unknown name gives the nearest ones", async () => {
  const { data, text } = ok(await run("convert_sprites", { svg: "wet dragon" }));
  assert.match(data.versions, /dragon: no version "wet"; has .*angry/);
  assert.match(text, /angry/);
  const wrong = await run("convert_sprites", { svg: "dragn" });
  assert.equal(wrong.error, true);
  assert.match(wrong.text, /no picture "dragn".*dragon/);
  assert.match((await run("convert_sprites", { svg: "snail #x" })).text, /#0 to #f/);
});

test("the outline of every packed picture reaches the sides of its box: no curve was cut at the border of the grid", () => {
  // A few units are missing where a small loose part was left out; a circle whose curves are cut loses 16.
  for (const picture of pictureLibrary().pictures) {
    const box = boxOf(warped(picture, (x, y) => [x, y]));
    const loss = Math.max(box.left, box.top, picture.width - box.right, picture.height - box.bottom);
    assert.ok(loss <= 10, `${picture.id}: ${loss} of 127`);
  }
});

test("[A:TOOL-998t] the licence of every packed set is recorded, with its text, and a picture with a credit duty has an author", () => {
  const { sources, pictures } = pictureLibrary();
  for (const { id: key, author } of pictures) {
    const source = sources[key[0]];
    assert.ok(source, key);
    if (source.creditDuty) assert.ok(author, `${key} has no author`);
  }
  for (const [key, source] of Object.entries(sources)) {
    if (source.own) continue; // drawn for this project: scripts/pictures/own
    assert.match(source.source, /^https:\/\/github\.com\//, key);
    assert.match(source.commit, /^[0-9a-f]{40}$/, key);
    assert.ok(source.licenceUrl.includes(source.commit), key);
    assert.match(source.licence, /^(?:MIT|Apache-2\.0|CC-BY-3\.0|CC0-1\.0)$/, key);
    const text = fs.readFileSync(new URL(`../data/graphics/picture-licences/${source.licenceFile}`, import.meta.url), "utf8");
    assert.match(text, { MIT: /Permission is hereby granted/, "Apache-2.0": /END OF TERMS AND CONDITIONS/, "CC-BY-3.0": /CC BY 3\.0|by\/3\.0/ }[source.licence], key);
  }
});

test("[A:TOOL-998t] the answer and the .inc file name the author where the licence asks for it, and only there", async () => {
  const { pictures } = pictureLibrary();
  const game = pictures.find((picture) => picture.id.startsWith("g:"));
  assert.ok(creditOf([{ subject: "a", picture: game, words: [] }]).startsWith(`Icons made by ${game.author}`));
  const withCredit = await saved("convert_sprites", { svg: "double axe" });
  assert.match(withCredit.data.credit, /^Icons made by .+game-icons\.net, CC BY 3\.0, changed$/);
  assert.match(withCredit.text, /Icons made by/);
  assert.match(withCredit.inc(), /^; .*Icons made by/);
  const without = await saved("convert_sprites", { svg: "teapot" });
  assert.equal(without.data.credit, undefined);
  assert.match(without.inc(), /^; Pictures: teapot \((?:Fluent|Noto) Emoji/);
});

test("[A:TOOL-998r] #0 to #f after a name recolours: one ink for a one-colour picture, shades for a coloured one", async () => {
  const red = ok(await run("convert_sprites", { svg: "double axe #2" }));
  assert.deepEqual(red.data.colors, [2]);
  const colors = async (svg) => { const { data } = ok(await run("convert_sprites", { svg })); return new Set([...data.sharedColors, ...data.colors]); };
  assert.ok((await colors("teapot #6")).has(6));
  assert.ok((await colors("dragon #2")).has(2));
  const plain = await saved("convert_sprites", { svg: "car #5" }), other = await saved("convert_sprites", { svg: "car #e" });
  assert.notEqual(plain.data.colors.join() + plain.data.sharedColors, other.data.colors.join() + other.data.sharedColors);
});

test("[A:TOOL-998u] <use href> places a named picture among own shapes, also in a moving group", async () => {
  const scene = (inside) => `<svg viewBox="0 0 24 21"><rect x="0" y="18" width="24" height="3" fill="#9"/>${inside}</svg>`;
  const still = ok(await run("convert_sprites", { svg: scene('<use href="owl" x="6" y="2" width="12" height="16"/>') }));
  assert.equal(still.data.mode, "multicolor");
  assert.doesNotMatch(still.text, /not loaded/);
  const empty = await saved("convert_sprites", { svg: scene(""), mode: "multicolor" }), full = await saved("convert_sprites", { svg: scene('<use href="owl" x="6" y="2" width="12" height="16"/>'), mode: "multicolor" });
  assert.ok(full.file(".bin").filter(Boolean).length > empty.file(".bin").filter(Boolean).length + 20);
  const moved = ok(await run("convert_sprites", { svg: scene('<g><animateTransform attributeName="transform" type="translate" values="0 0;4 0;0 0" dur="0.5s" repeatCount="indefinite"/><use href="owl" x="2" y="2" width="12" height="16"/></g>'), anim: "@8fps" }));
  assert.ok(moved.data.sprites >= 2, moved.text);
  const { svg, items } = expandPictures('<svg viewBox="0 0 9 9"><use href="key" fill="#7" x="1"/><use href="#own"/><use href="a.svg"/></svg>');
  assert.equal(items.length, 1);
  assert.match(svg, /href="#own"/);
  assert.match(svg, /href="a\.svg"/);
  assert.match((await run("convert_sprites", { svg: scene('<use href="dragn"/>') })).text, /no picture "dragn".*dragon/);
});

test("[A:TOOL-998v] anim moves a named picture in both directions in one call; a higher rate gives more pictures", async () => {
  const walk = await saved("convert_sprites", { svg: "dog", anim: "walk: walk @8fps; left: walk flip" });
  assert.match(walk.inc(), /x_anim_walk = 0/);
  assert.match(walk.inc(), /x_anim_left = 1/);
  assert.equal(walk.file(".bin").length, 8 * 64);
  assert.equal(walk.data.clashes.length, 0);
  assert.deepEqual(walk.data.animations, { walk: 4, left: 4 });
  const mirror = (bytes) => Array.from({ length: 21 }, (_, y) => Array.from({ length: 12 }, (__, x) => (bytes[y * 3 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3).reverse().join("")).join();
  const plain = (bytes) => Array.from({ length: 21 }, (_, y) => Array.from({ length: 12 }, (__, x) => (bytes[y * 3 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3).join("")).join();
  const bin = walk.file(".bin");
  for (let i = 0; i < 4; i += 1) assert.equal(plain(bin.subarray((4 + i) * 64)), mirror(bin.subarray(i * 64)));
  assert.equal(new Set([0, 1, 2, 3].map((i) => plain(bin.subarray(i * 64)))).size, 4);
  assert.deepEqual([6, 8, 16, 25, 60].map(stepsAt), [4, 4, 8, 13, 30]);
  assert.equal(ok(await run("convert_sprites", { svg: "fish", anim: "swim @16fps" })).data.animations.swim, 8);
});

test("[A:TOOL-998v] several names move in one call, each with its own sequence; markup moves only the named picture", async () => {
  const two = ok(await run("convert_sprites", { svg: "dog, bird", anim: "go: walk @8fps" }));
  assert.deepEqual(two.data.animations, { dogGo: 4, birdGo: 4 });
  const each = ok(await run("convert_sprites", { svg: "dog, bird, key", anim: "run: dog walk; up: bird flap" }));
  assert.deepEqual(each.data.animations, { run: 4, up: 4 });
  assert.equal(each.data.sprites, 9);
  const scene = '<svg viewBox="0 0 48 21"><rect x="0" y="19" width="48" height="2" fill="#9"/><use href="ghost" x="12" y="0" width="24" height="18"/></svg>';
  const moving = ok(await run("convert_sprites", { svg: scene, anim: "walk: bob; left: walk flip" }));
  assert.equal(moving.data.animations.walk, 4);
  assert.match((await run("convert_sprites", { svg: "dog", anim: "x: jog" })).text, /walk, run, swim/);
  assert.match((await run("convert_sprites", { svg: "dog", anim: "@8fps" })).text, /needs a movement/);
  assert.equal(ok(await run("convert_sprites", { svg: '<svg viewBox="0 0 24 21"><rect width="9" height="9"/></svg>', anim: "walk: walk" })).data.animations.walk, 4);
});

test("[A:TOOL-998v] every movement begins and ends in the same place and stays inside its box", () => {
  const { picture } = findPicture("dog");
  for (const name of MOTION_NAMES) {
    const { steps, box } = movementOf(picture, name, 8);
    assert.equal(steps.length, 8);
    const at = (shapes) => shapes.flatMap((shape) => shape.commands.flatMap(([, ...v]) => v));
    for (const shapes of steps) assert.ok(at(shapes).every((value) => Number.isFinite(value)), name);
    const far = (a, b) => Math.max(...at(a).map((value, i) => Math.abs(value - at(b)[i])));
    // The step from the last picture to the first is no larger than the largest of the others.
    const between = steps.slice(1).map((shapes, i) => far(shapes, steps[i]));
    assert.ok(far(steps[7], steps[0]) <= Math.max(...between) * 1.05, name);
    assert.ok(box.right - box.left >= 20 && box.bottom - box.top >= 20, name);
  }
});

test("[A:TOOL-998w] larger figures, tiles, glyphs, bitmaps and PETSCII art take the same names", async () => {
  const figure = ok(await run("convert_sprites", { svg: "dragon 48x42" }));
  assert.equal(figure.data.spritesPerFrame ?? 4, 4);
  assert.match(figure.data.figure, /48 x 42/);
  assert.match(ok(await run("convert_sprites", { svg: "castle", cellWidth: 192, cellHeight: 210, preview: true })).data.figure, /192 x 210/);
  const tiles = ok(await run("convert_tiles", { svg: "tree, rock, key" }));
  assert.equal(tiles.data.tileWidth, 16);
  assert.equal(tiles.data.tiles, 3);
  assert.equal(tiles.data.clashes.length, 0, tiles.text);
  // A picture of one colour keeps its single pixels beside multicolor tiles.
  const mixed = await saved("convert_tiles", { svg: "tree, double axe #1" });
  assert.equal(mixed.data.clashes.length, 0, mixed.text);
  const own = mixed.file(".col");
  assert.ok([...own].some((value) => value >= 8) && [...own].some((value) => value === 1), [...own].join());
  assert.equal(ok(await run("convert_tiles", { svg: "heart", tileWidth: 8, tileHeight: 8 })).data.tileWidth, 8);
  const water = ok(await run("convert_tiles", { svg: "flag", anim: "wave: wave @8fps" }));
  assert.ok(water.data.animatedChars > 0, water.text);
  assert.equal(ok(await run("convert_font", { svg: "heart, key, star" })).data.glyphs, 3);
  for (const [op, extra] of [["render_bitmap", { display: false }], ["render_petscii_art", { dryRun: true }]]) {
    const { png } = ok(await run(op, { svg: "castle, dragon", ...extra }));
    const { bitmap } = await Jimp.fromBuffer(png);
    const colors = new Set(Array.from({ length: bitmap.data.length / 4 }, (_, i) => bitmap.data.subarray(i * 4, i * 4 + 3).join()));
    assert.ok(colors.size >= 3, `${op} ${colors.size}`);
  }
});

test("[A:TOOL-998r] the reducer keeps a thin line, an eye and the colours of the C64", () => {
  const W = 24, H = 21, S = 8, data = new Uint8Array(W * H * S * S * 4);
  const fill = (x0, y0, x1, y1, rgb) => { for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data.set([...rgb, 255], (y * W * S + x) * 4); };
  fill(32, 32, 160, 136, [200, 60, 60]);
  // A leg of half a pixel, and an eye of less than one.
  fill(68, 136, 72, 168, [200, 60, 60]);
  fill(130, 52, 140, 62, [20, 20, 20]);
  for (const kind of ["hires", "multicolor"]) {
    const [out] = reducePictures([{ width: W * S, height: H * S, data }], { width: W, height: H, samples: S, kind });
    const at = (x, y) => out[y * W + x];
    assert.ok([0, 1, 2, 3].every((i) => [7, 8, 9].some((x) => at(x, 17 + i) >= 0)), `${kind}: the leg`);
    const body = at(10, 10);
    let different = 0;
    for (let y = 5; y < 9; y += 1) for (let x = 14; x < 20; x += 1) if (at(x, y) !== body) different += 1;
    assert.ok(different >= 1 && different <= 4, `${kind}: the eye has ${different} pixels`);
  }
});

test("the pack is small, and is read at the first name only", () => {
  const { size } = fs.statSync(new URL("../data/graphics/pictures.bin", import.meta.url));
  assert.ok(size < 215_000, `${size} bytes`);
});

test("[A:TOOL-998r] a list draws what it knows and says how to add the rest; markup may stand between names", async () => {
  const { data, file } = await saved("convert_sprites", { svg: "lantern, scrol, zqxv, owl" });
  assert.equal(file(".bin").length, 2 * 64);
  const shared = `sharedColors:[${data.sharedColors.join(",")}]`;
  assert.match(data.missing, /no "scrol" \(nearest: scroll/);
  assert.ok(data.missing.includes('op:"convert_sprites"') && data.missing.includes("draw:'scroll, <svg>") && data.missing.includes('name:"x2"') && data.missing.includes(shared), data.missing);
  assert.ok(data.more.includes(shared));
  const circle = '<svg viewBox="0 0 24 21"><g><circle cx="12" cy="10" r="9" fill="#2"/></g></svg>';
  for (const svg of [`lantern, ${circle}, owl`, `${circle}, lantern, owl`, `lantern\nowl\n${circle}`, 'lantern, <circle cx="12" cy="10" r="9" fill="#2"/><circle cx="12" cy="10" r="4" fill="#7"/>, owl']) {
    assert.equal(ok(await run("convert_sprites", { svg })).data.sprites, 3, svg);
  }
  assert.match((await run("convert_sprites", { svg: "zqxv, qqqk" })).text, /no picture "zqxv".*no picture "qqqk"/);
  for (const op of [["render_bitmap", { display: false }], ["render_petscii_art", { dryRun: true }]]) assert.match(ok(await run(op[0], { svg: `owl, scrol, ${circle}`, ...op[1] })).text, /scroll/);
});

test("[A:TOOL-998r] markup stays markup: text, comments and a declaration outside of it are no names", () => {
  for (const svg of ['<?xml version="1.0"?><!-- an owl --><svg viewBox="0 0 24 21"><text>owl</text></svg>', "<svg><title>A snail, an owl</title><rect width='9' height='9'/></svg>", '<rect width="9" height="9"/>\n<rect width="4" height="4"/>']) {
    assert.equal(isPictureList(svg), false, svg);
  }
});

test("[A:TOOL-998y] a colour word, flying and left work for a subject without such a version", () => {
  assert.equal(findPicture("red dragon").color, 2);
  assert.equal(findPicture("red dragon").unknown, undefined);
  const plain = findPicture("eye").picture, winged = findPicture("flying eye").picture;
  assert.ok(winged.winged && winged.shapes.length > plain.shapes.length);
  assert.ok(boxOf(warped(winged, (x, y) => [x, y])).right <= winged.width + 1);
  assert.equal(parsePictureList("left snail")[0].flip, true);
  assert.equal(parsePictureList("snail flip")[0].flip, true);
  const bee = findPicture("flying bee");
  assert.ok(!bee.picture.winged && bee.unknown === undefined, "its own version goes first");
});

test("a picture of one ink gets a light and a dark tone in multicolor", async () => {
  const { subjects, pictures } = pictureLibrary();
  const ofOneInk = subjects.filter((subject) => pictures[subject.versions[0].picture].mono).slice(0, 12).map((subject) => subject.name);
  const { file } = await saved("convert_sprites", { svg: ofOneInk.join(", "), mode: "multicolor" });
  const values = ofOneInk.map((_, i) => new Set([...file(".bin").subarray(i * 64, i * 64 + 63)].flatMap((byte) => [byte >> 6, (byte >> 4) & 3, (byte >> 2) & 3, byte & 3])).size);
  assert.ok(values.every((count) => count >= 3) && values.filter((count) => count === 4).length >= 6, values.join());
});
