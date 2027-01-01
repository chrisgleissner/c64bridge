// Sprites that are drawn in C64 pixels: svg:"cow" in multicolor at 24x21 takes them, every other size and mode the usual picture.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { allSprites, readSprites } from "../scripts/pictures/sprites.mjs";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { MOTION_NAMES } from "../src/assets/pictureMotion.js";
import { findPicture, parsePictureList, pictureLibrary } from "../src/assets/pictures.js";
import { movingPixels, paintedPixels, pixelSprites, withPixelSprites } from "../src/assets/pixelSprites.js";

const quiet = () => {};
/** The sprites of a call as rows of 12 colours, -1 transparent. */
async function sprites(svg, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixels-"));
  try {
    const result = await toolRegistry.invoke("c64_graphics", { op: "convert_sprites", svg, ...extra, outputDir: dir, name: "x" }, {
      client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
    }).catch((error) => unknownErrorResult(error));
    assert.notEqual(result.isError, true, result.content[0].text);
    const { data } = result.structuredContent, bin = fs.readFileSync(path.join(dir, "x.bin"));
    const cells = Array.from({ length: bin.length / 64 }, (_, i) => Array.from({ length: 252 }, (__, p) => [-1, data.sharedColors?.[0], data.colors[i], data.sharedColors?.[1]][(bin[i * 64 + Math.floor(p / 12) * 3 + ((p % 12) >> 2)] >> (6 - 2 * (p % 4))) & 3]));
    return { data, bin, cells, inc: fs.readFileSync(path.join(dir, "x.inc"), "utf8") };
  } finally { fs.rmSync(dir, { recursive: true }); }
}
const source = new Map(allSprites().map(([name, color, still, moves, also = []]) => [name, { color, still, moves, also }]));
/** A drawing of the source in C64 colours. */
const colored = (text, own, [black, white] = [0, 1]) => [...text].map((one) => ({ ".": -1, 0: black, 1: white, c: own })[one]);
const MORE = "traffic cone, tiger, monkey, mouse, rat, squirrel, deer, goat, donkey, camel, crocodile, turtle, duck, goose, penguin, owl, raven, parrot, flamingo, whale, dolphin, octopus, jellyfish, seahorse, starfish, snail, ladybug, ant, scorpion, worm, dinosaur, unicorn, gorilla, kangaroo, hedgehog, king, queen, princess, ninja, samurai, viking, cowboy, astronaut, diver, mummy, vampire, werewolf, troll, orc, demon, angel, mermaid, snowman, scarecrow, clown, chef, farmer, policeman, boxer, guard, slime, dwarf, elf, pilot, climber, bus, van, racing car, bicycle, fire engine, ambulance, boat, pirate ship, balloon, fighter jet, biplane, spaceship, satellite, minecart, excavator, crane, cannon, catapult, axe, bow, arrow, hammer, gun, dagger, staff, helmet, ring, gem, money bag, scroll, book, lantern, candle, campfire, clock, bell, magnet, telescope, flag, cactus, flower, mushroom, pumpkin, apple, banana, cherry, carrot, bread, cheese, meat, cake, egg, cup, bucket, milk can, wheel, gear, anchor, treasure map, explosion, smoke, cloud, star, moon, sun, castle, tent, windmill, lighthouse, well, bridge, tombstone, mine, rock, button, lever, kite, umbrella".split(", ");
const SUBJECTS = [..."cow horse pig sheep chicken rooster dog cat lion bear elephant wolf fox rabbit snake frog spider bat bird eagle fish shark crab bee butterfly dragon hero man woman soldier knight wizard witch archer pirate robot skeleton zombie ghost goblin alien car truck tractor tank motorcycle airplane helicopter ufo rocket ship submarine train tree house gate door chest key sword shield bomb heart coin crown potion barrel torch".split(" "), ...MORE];

test("[A:TOOL-996u] the drawn sprites are packed as the sources say, in a small file", () => {
  const packed = fs.readFileSync(new URL("../data/graphics/sprites.bin", import.meta.url));
  assert.ok(packed.length < 15_000, `${packed.length} bytes`);
  assert.deepEqual(JSON.parse(brotliDecompressSync(packed).toString("utf8")), JSON.parse(JSON.stringify(allSprites())));
  assert.deepEqual([...source.keys()].sort(), [...SUBJECTS].sort());
  assert.equal(pixelSprites().size, SUBJECTS.length, "two drawings stand for one picture");
  for (const name of SUBJECTS) assert.equal(pixelSprites().get(findPicture(name).picture.id)?.name, name);
});

test("[A:TOOL-996x] a name that only the drawn sprites have, and their synonyms, are names like all others", async () => {
  const { byName, pictures } = pictureLibrary();
  for (const [name, { also }] of source) for (const word of also) assert.equal(findPicture(word).picture, findPicture(name).picture, word);
  assert.equal(findPicture("train engine").picture.id, findPicture("train").picture.id);
  assert.equal(findPicture("bag of gold").picture, findPicture("money bag").picture);
  for (const name of ["chef", "cook", "van", "pirate ship", "biplane", "milk can", "smoke", "button"]) {
    const { picture, unknown } = findPicture(name);
    assert.ok(byName.has(name) && pictures.includes(picture) && unknown === undefined && picture.shapes.length >= 2, name);
  }
  // Every other size and mode draws such a name from its pixels.
  for (const extra of [{ mode: "hires" }, { overlay: true }, { cellWidth: 48, cellHeight: 42 }]) {
    const { bin, data } = await sprites("milk can", extra);
    assert.ok(bin.filter(Boolean).length > 40 && data.clashes.length === 0, JSON.stringify(extra));
  }
  // A synonym never takes a name from another picture.
  const two = (also) => `= cow a | ${also}\n${"............\n".repeat(21)}`;
  assert.deepEqual(readSprites(two("ox, milk cow"))[0][4], ["ox", "milk cow"]);
  assert.throws(() => readSprites(two("ox,, cow")), /understood/);
});

test("a source with a wrong row or an unknown line is refused", () => {
  const rows = (count) => `= cow a\n${"............\n".repeat(count)}`;
  assert.equal(readSprites(rows(21)).length, 1);
  for (const text of [rows(20), rows(22), `${rows(21)}+ walk\n- 20\n............\n............\n`, `${rows(21)}+ walk\n- f1\n`, `${rows(21)}...\n`]) assert.throws(() => readSprites(text, "a.txt"), /a\.txt:\d+/);
});

test("[A:TOOL-996u] every drawing fills the sprite, has three tones and a closed black line, and its movements differ", () => {
  for (const { name, still, moves } of pixelSprites().values()) {
    const pictures = [["still", still], ...[...moves].flatMap(([move, keys]) => keys.map((key, i) => [`${move} ${i + 1}`, key]))];
    for (const [which, pixels] of pictures) {
      const open = [...pixels].filter((role, p) => role > 0 && [p % 12 ? p - 1 : p, p % 12 < 11 ? p + 1 : p, p - 12, p + 12].some((q) => pixels[q] === -1)).length;
      assert.equal(open, 0, `${name} ${which}`);
    }
    for (const role of [0, 1, 2]) assert.ok(still.includes(role), `${name} has no ${role}`);
    const columns = new Set([...still].flatMap((role, p) => (role >= 0 ? [p % 12] : []))).size, rows = new Set([...still].flatMap((role, p) => (role >= 0 ? [Math.floor(p / 12)] : []))).size;
    assert.ok(columns >= 11 || rows >= 18, `${name}: ${columns} x ${rows}`);
    for (const [move, keys] of moves) {
      assert.ok(MOTION_NAMES.includes(move), `${name} ${move}`);
      assert.ok(keys.length >= 2 && keys.length <= 6 && new Set(keys.map(String)).size >= 2, `${name} ${move}`);
    }
  }
});

test("[A:TOOL-996u] convert_sprites draws them in multicolor at the size of a sprite, for every synonym, without a clash", async () => {
  const names = SUBJECTS.filter((_, i) => i % 3 === 0);
  const { data, cells } = await sprites(names.join(", "));
  assert.deepEqual(data.sharedColors, [0, 1]);
  assert.deepEqual(data.clashes, []);
  names.forEach((name, i) => assert.deepEqual(cells[i], colored(source.get(name).still, source.get(name).color), name));
  assert.deepEqual((await sprites("hen")).bin, (await sprites("chicken")).bin);
  // Beside a picture that is not drawn so.
  const mixed = await sprites("cow, teapot, key");
  assert.deepEqual([mixed.cells[0], mixed.cells[2]], ["cow", "key"].map((name) => colored(source.get(name).still, source.get(name).color)));
  assert.deepEqual([mixed.data.sharedColors, mixed.data.clashes], [[0, 1], []]);
  // The mirrored picture.
  const back = (await sprites("cow flip")).cells[0];
  assert.deepEqual(back, cells[0].map((_, p) => cells[0][p - 2 * (p % 12) + 11]));
});

test("[A:TOOL-996u] hires, an overlay, another size and another version keep the usual picture", () => {
  const list = (svg) => withPixelSprites({ names: parsePictureList(svg) }).names.map(({ sprite }) => sprite?.name);
  assert.deepEqual(list("cow, cute cow, flying pig, teapot, sand, <rect width='9' height='9'/>"), ["cow", undefined, undefined, undefined, undefined, undefined]);
});

test("[A:TOOL-996u] no other size or mode of the tool takes them", async () => {
  for (const extra of [{ mode: "hires" }, { overlay: true }, { cellWidth: 48, cellHeight: 42 }]) {
    const { inc } = await sprites("chicken", extra);
    assert.match(inc, /Pictures: chicken \(/, JSON.stringify(extra));
  }
  // The drawings are the project's own and need no origin.
  assert.doesNotMatch((await sprites("chicken")).inc, /Pictures:/);
});

test("[A:TOOL-996v] sharedColors and a colour take the places of black, white and the own colour", async () => {
  const still = (name, color, shared) => colored(source.get(name).still, color, shared);
  assert.deepEqual((await sprites("dog #6")).cells[0], still("dog", 6));
  assert.deepEqual((await sprites("red cow")).cells[0], colored(source.get("cow").still, 1, [0, 2]), "a white thing takes the colour");
  assert.deepEqual((await sprites("white cow")).cells[0], still("cow", source.get("cow").color));
  // The lighter shared colour stands for white, unless the own colour is shared: then white is the third one.
  assert.deepEqual((await sprites("dog #6", { sharedColors: [0, 15] })).cells[0], still("dog", 6, [0, 15]));
  assert.deepEqual((await sprites("coin", { sharedColors: [7, 0] })).cells[0], still("coin", 7));
  assert.deepEqual((await sprites("white cat")).cells[0], still("cat", 1, [0, 15]));
  const { cells: [bare] } = await sprites("key", { sharedColors: [8, 15] });
  assert.ok(!bare.includes(0) && bare.filter((color) => color === 7).length === [...source.get("key").still].filter((one) => one === "c").length);
  const sprite = pixelSprites().get(findPicture("key").picture.id);
  assert.ok(paintedPixels(sprite, sprite.still, [1, 0]).every((color) => [-1, 0, 1, 7].includes(color)));
});

test("[A:TOOL-996w] a movement takes its own key pictures, longer at a higher rate, and every other one bends the same pixels", async () => {
  const walk = await sprites("cow", { anim: "walk: walk @8fps; left: walk flip" });
  const keys = pixelSprites().get(findPicture("cow").picture.id).moves.get("walk");
  assert.deepEqual(walk.data.animations, { walk: 4, left: 4 });
  const roles = (cell) => cell.map((color) => ({ [-1]: -1, 0: 0, 1: 1 })[color] ?? 2);
  assert.deepEqual(walk.cells.slice(0, 4).map(roles), keys.map((key) => [...key]));
  const fast = await sprites("cow", { anim: "walk @16fps" });
  assert.deepEqual([fast.data.animations.walk, fast.cells.length], [8, 4]);
  for (const { name, moves } of pixelSprites().values()) {
    const sprite = pixelSprites().get(findPicture(name).picture.id);
    for (const motion of ["hop", "bob", "turn", "sway"]) {
      const steps = movingPixels(sprite, motion, 4, false);
      assert.equal(steps.length, 4);
      assert.ok(new Set(steps.map(String)).size >= 2, `${name} ${motion}`);
      if (!moves.has(motion)) for (const step of steps) assert.equal([...step].filter((role, p) => role > 0 && [p % 12 ? p - 1 : p, p % 12 < 11 ? p + 1 : p, p - 12, p + 12].some((q) => step[q] === -1)).length, 0, `${name} ${motion}`);
    }
    if (moves.has("walk") && !moves.has("run")) assert.deepEqual(movingPixels(sprite, "run", 4, false), movingPixels(sprite, "walk", 4, false), name);
  }
  // A door opens and is closed again at the end of the round.
  const door = movingPixels(pixelSprites().get(findPicture("door").picture.id), "open", 6, false);
  assert.deepEqual(door[1], door[5]);
  assert.notDeepEqual(door[0], door[3]);
});
