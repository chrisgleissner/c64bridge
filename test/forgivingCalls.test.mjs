// Calls whose meaning is clear are run, not refused: each refusal costs a client one more turn with its whole context.
import test from "#test/runner";
import { withArgumentHelp } from "../src/tools/toolHelp.js";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const quiet = () => {};
const call = (tool, args) => toolRegistry.invoke(tool, args, {
  client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
}).catch((error) => unknownErrorResult(error));
const textOf = (result) => result.content[0].text;
const ok = async (tool, args) => { const result = await call(tool, args); assert.notEqual(result.isError, true, textOf(result)); return result; };
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "forgiving-"));
const SHIP = "a:\n..11..\n.1111.\nb:\n.1111.\n..11..";

test("op help returns the help of the tool, or of the operation that any argument names", async () => {
  const one = textOf(await ok("c64_graphics", { op: "help", topic: "convert_sprites" }));
  assert.match(one, /^# c64_graphics\n\nThe server has finished pictures[^\n]*\n\n## convert_sprites\n/);
  assert.doesNotMatch(one, /## render_bitmap/);
  assert.match(textOf(await ok("c64_memory", { op: "help" })), /## read_screen/);
  assert.match(textOf(await call("c64_graphics", { op: "draw" })), /does not support op "draw"/);
});

test("a batch command may have op and the arguments beside tool", async () => {
  for (const command of [
    { tool: "c64_graphics", op: "help", topic: "convert_font" },
    { tool: "c64_graphics", op: "help", args: { topic: "convert_font" } },
    { tool: "c64_graphics", op: "help", arguments: { topic: "convert_font" } },
  ]) assert.match(textOf(await ok("c64_batch", { commands: [command] })), /## convert_font/);
  assert.equal((await call("c64_batch", { commands: [{ tool: "c64_graphics" }] })).isError, true);
  assert.match(textOf(await call("c64_batch", { commands: [{ tool: "c64_graphics", args: { op: "help" }, extra: 1 }] })), /extra/);
});

test("imagePath and inputPath, mode and format are read as the one that the operation has", async () => {
  const dir = folder();
  const file = path.join(dir, "in.png");
  await new Jimp({ width: 24, height: 21, color: 0xffffffff }).write(file);
  await ok("c64_graphics", { op: "convert_sprites", imagePath: file, format: "hires", outputDir: path.join(dir, "art"), name: "x" });
  const picture = await ok("c64_graphics", { op: "render_bitmap", inputPath: file, mode: "hires", outputPath: path.join(dir, "x.prg"), display: false });
  assert.match(JSON.stringify(picture.structuredContent.data), /"hires"/);
  assert.match(textOf(await call("c64_graphics", { op: "render_bitmap", imagePath: file, inputPath: file })), /Unexpected property "inputPath"/);
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", inputPath: file, format: "fli" })), /Unexpected property "format"/);
});

test("anim plays pixels: with the names of the pictures, or all of them in their order", async () => {
  for (const [anim, name] of [["walk: a b @10fps", "walk"], ["walk @10fps", "walk"], ["@10fps", "anim1"]]) {
    const { structuredContent: { data } } = await ok("c64_graphics", { op: "convert_sprites", pixels: SHIP, anim });
    assert.deepEqual(data.animations, { [name]: 2 }, anim);
  }
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: `${SHIP}\nanim walk: a b`, anim: "run: b a" })), /once/);
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: SHIP, anim: "walk" })), /anim takes/);
});

test("anim of an animated svg takes a name without a colon", async () => {
  const svg = '<svg viewBox="0 0 24 21"><rect width="6" height="6" fill="#fff"><animate attributeName="x" values="0;18;0" dur="1s" repeatCount="indefinite"/></rect></svg>';
  const { structuredContent: { data } } = await ok("c64_graphics", { op: "convert_sprites", svg, anim: "twinkle @10fps" });
  assert.deepEqual(data.animations, { twinkle: 10 });
});

test("a large painted picture without fit is read as a picture of an image generator", async () => {
  const dir = folder();
  const file = path.join(dir, "painted.png");
  const image = new Jimp({ width: 800, height: 420, color: 0xffffffff });
  for (const left of [60, 460]) for (let y = 60; y < 360; y += 1) for (let x = left; x < left + 260; x += 1) image.setPixelColor(0x884422ff, x, y);
  await image.write(file);
  const { structuredContent: { data } } = await ok("c64_graphics", { op: "convert_sprites", inputPath: file, outputDir: path.join(dir, "art"), name: "x" });
  assert.equal(data.frames, 2);
});

test("an empty argument beside a drawing counts as absent, and multicolour is multicolor", async () => {
  const svg = '<svg viewBox="0 0 24 21"><rect width="9" height="9" fill="#fff"/></svg>';
  const result = await ok("c64_graphics", { op: "convert_sprites", svg, pixels: "", mode: "multicolour" });
  assert.equal(result.structuredContent.data.mode, "multicolor");
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", svg, pixels: "1" })), /not svg and pixels/);
  assert.equal((await call("c64_graphics", { op: "convert_sprites", pixels: "" })).isError, true);
});

test("a call with only op, or with the value help, that is refused returns the arguments and the examples of the operation", async () => {
  for (const args of [{ op: "render_bitmap" }, { op: "convert_sprites", mode: "help" }, { op: "convert_tiles", pixels: "" }]) {
    const result = await call("c64_graphics", args);
    assert.equal(result.isError, true);
    assert.match(textOf(result), new RegExp(`\\n## ${args.op}\\n`));
    assert.match(textOf(result), /svg/);
  }
  assert.doesNotMatch(textOf(await call("c64_graphics", { op: "render_bitmap", svg: "x" })), /## render_bitmap/);
  assert.match(textOf(await call("c64_program", { op: "run_js" })), /\n## run_js\n/);
});

test("one or two characters too many in rows of pixels are cut with a warning that names the rows", async () => {
  const wide = ".11111111111\n1111111111111\n11111111111..";
  const result = await ok("c64_graphics", { op: "convert_sprites", mode: "multicolor", pixels: wide });
  assert.match(textOf(result), /at most 12 characters; cut at the right: line 2 has 13 characters\./);
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", mode: "multicolor", pixels: "1".repeat(15) })), /has 15 characters/);
});

test("convert_tiles takes the tile size from the pixels when it is not given", async () => {
  const size = async (args) => { const { data } = (await ok("c64_graphics", { op: "convert_tiles", ...args })).structuredContent; return [data.tileWidth, data.tileHeight, data.tiles]; };
  const block = (width, height) => Array.from({ length: height }, () => "1".repeat(width)).join("\n");
  assert.deepEqual(await size({ pixels: block(16, 16) }), [16, 16, 1]);
  assert.deepEqual(await size({ pixels: block(8, 8) }), [8, 8, 1]);
  assert.deepEqual(await size({ pixels: `${block(5, 7)}\n\n${block(8, 8).replace("1", ".")}` }), [8, 8, 2]);
  assert.deepEqual(await size({ pixels: block(8, 16), mode: "multicolor" }), [16, 16, 1]);
  assert.deepEqual(await size({ pixels: block(8, 16), tileHeight: 16 }), [8, 16, 1]);
  assert.match(textOf(await call("c64_graphics", { op: "convert_tiles", pixels: block(9, 8) })), /9 characters; a row has at most 8/);
});

test("PETSCII takes the shading and triangle characters that text pictures usually have", async () => {
  const { structuredContent: { data } } = await ok("c64_graphics", { op: "render_petscii_art", chars: "░▒▓ ◢◣◤◥\n■◆★•", dryRun: true });
  assert.ok(data);
  const { screenCodeOf } = await import("../src/assets/petsciiAnimation.js");
  assert.deepEqual([..."░▓◆★•■"].map(screenCodeOf), [102, 102, 90, 42, 81, 160]);
  assert.deepEqual([..."◤◥"].map(screenCodeOf), [105, 95]);
  assert.deepEqual([..."◢◣"].map(screenCodeOf), [105 + 128, 95 + 128]);
});

test("an svg whose markup is escaped is read", async () => {
  await ok("c64_graphics", { op: "convert_sprites", svg: '&lt;svg viewBox="0 0 24 21"&gt;&lt;rect width="9" height="9" fill="#fff"/&gt;&lt;/svg&gt;' });
});

test("multicolor rows drawn with single pixels are read in pairs", async () => {
  const { structuredContent: { data } } = await ok("c64_graphics", { op: "convert_sprites", mode: "multicolor", pixels: `${"1".repeat(24)}\n${".2".repeat(12)}`, outputDir: folder(), name: "x" });
  // The two rows stand in the middle of the 21 rows.
  const bytes = fs.readFileSync(data.files.find((entry) => entry.path.endsWith(".bin")).path).subarray(9 * 3);
  assert.equal(new Set(bytes.subarray(0, 3)).size, 1);
  assert.equal(new Set(bytes.subarray(3, 6)).size, 1);
  assert.notEqual(bytes[0], 0);
  assert.notEqual(bytes[3], 0);
  const tile = Array.from({ length: 16 }, () => "1".repeat(16)).join("\n");
  for (const args of [{}, { tileWidth: 16, tileHeight: 16 }]) {
    const tiles = (await ok("c64_graphics", { op: "convert_tiles", mode: "multicolor", pixels: tile, ...args })).structuredContent.data;
    assert.deepEqual([tiles.tileWidth, tiles.tileHeight, tiles.tiles], [16, 16, 1]);
  }
});

test("true stands for the usual value of dither and anim, and a rate beside an anim line is no conflict", async () => {
  const sprite = (await ok("c64_graphics", { op: "convert_sprites", pixels: SHIP, anim: true })).structuredContent.data;
  assert.deepEqual(sprite.animations, { anim1: 2 });
  const twice = (await ok("c64_graphics", { op: "convert_sprites", pixels: `${SHIP}\nanim walk: a b @10fps`, anim: "@10fps" })).structuredContent.data;
  assert.deepEqual(twice.animations, { walk: 2 });
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: `${SHIP}\nanim walk: a b`, anim: "run: b a" })), /once/);
  const svg = '<svg viewBox="0 0 320 200"><rect width="320" height="200" fill="#888"/></svg>';
  await ok("c64_graphics", { op: "render_bitmap", svg, dither: true, display: false });
});

test("the glyphs of a font may be drawn with # or x, and headings keep their character", async () => {
  const drawn = async (mark) => (await ok("c64_graphics", { op: "convert_font", pixels: `#:\n.${mark}${mark}.\n${mark}..${mark}` })).content.find((entry) => entry.type === "image").data;
  const ones = await drawn("1");
  for (const mark of ["#", "x", "*"]) assert.equal(await drawn(mark), ones, mark);
});

test("[A:TOOL-998c] an svg names a C64 colour with #7, and a colour that does not exist is reported", async () => {
  const draw = async (svg) => (await ok("c64_graphics", { op: "convert_sprites", mode: "multicolor", svg: `<svg viewBox="0 0 24 21">${svg}</svg>` })).structuredContent.data;
  const colours = (data) => [...data.sharedColors, ...data.colors].sort((a, b) => a - b);
  const named = await draw('<rect width="8" height="21" fill="#7"/><rect x="8" width="8" height="21" style="fill:#14"/><rect x="16" width="8" height="21" fill="#a"/>');
  assert.deepEqual(colours(named), [7, 10, 14]);
  assert.equal(named.warnings, undefined);
  const odd = await draw('<rect width="24" height="21" fill="#12345"/>');
  assert.match(String(odd.warnings), /Not a colour.*#12345/);
  // An id of one letter is no colour.
  const used = await draw('<defs><g id="a"><rect width="8" height="21" fill="#7"/></g></defs><use href="#a"/><use href="#a" x="8"/>');
  assert.ok(colours(used).includes(7));
});

test("[A:TOOL-998b] one animated svg gives both directions", async () => {
  const svg = '<svg viewBox="0 0 24 21"><rect y="5" width="6" height="6" fill="#7"><animate attributeName="x" values="0;8;0" dur="1s" repeatCount="indefinite"/></rect></svg>';
  const dir = folder();
  const { structuredContent: { data } } = await ok("c64_graphics", { op: "convert_sprites", svg, anim: "right: @4fps; left: right flip", outputDir: dir, name: "x" });
  assert.deepEqual(data.animations, { right: 4, left: 4 });
  const include = fs.readFileSync(data.files.find((entry) => entry.path.endsWith(".inc")).path, "utf8");
  const bytes = fs.readFileSync(data.files.find((entry) => entry.path.endsWith(".bin")).path);
  assert.match(include, /x_anim_left/);
  assert.equal(bytes.length, 6 * 64, "three different pictures a direction");
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", svg, anim: "right: @4fps; left: @4fps" })), /can only mirror/);
});

test("only an error about the arguments brings help: a device fault of a call with op alone stays short", async () => {
  const operation = { inputSchema: { type: "object", "x-c64bridge-operations": [{ op: "go", required: ["path"], optional: [], inputSchema: { type: "object", properties: {} } }] }, name: "c64_x", description: "x", metadata: {} };
  const device = { content: [{ type: "text", text: "code 500: boom" }], isError: true, metadata: { error: { kind: "execution" } } };
  assert.equal((await withArgumentHelp(operation, "go", async () => device, { op: "go" })).content[0].text, "code 500: boom");
  const wrong = { content: [{ type: "text", text: "Give a path." }], isError: true, metadata: { error: { kind: "validation", path: "$.path" } } };
  assert.match((await withArgumentHelp(operation, "go", async () => wrong, { op: "go" })).content[0].text, /^Give a path\.\n\n# c64_x/);
});

test("a sequence may stand in pixels without the word anim, several in one line, or be repeated in anim", async () => {
  const sprites = async (args) => {
    const dir = folder();
    await ok("c64_graphics", { op: "convert_sprites", outputDir: dir, name: "x", ...args });
    return fs.readFileSync(path.join(dir, "x.inc"), "utf8");
  };
  const wanted = await sprites({ pixels: `${SHIP}\n\nanim fly: a b @8fps\nanim left: fly flip` });
  assert.match(wanted, /x_anim_left = /);
  assert.equal(await sprites({ pixels: `${SHIP}\n\nfly: a b @8fps\nanim left: fly flip` }), wanted);
  assert.equal(await sprites({ pixels: `${SHIP}\n\nanim fly: a b @8fps; left: fly flip` }), wanted);
  assert.equal(await sprites({ pixels: SHIP, anim: "fly: a b @8fps; left: fly flip" }), wanted);
  assert.equal(await sprites({ pixels: `${SHIP}\n\nanim fly: a b @8fps\nanim left: fly flip`, anim: "fly: a b @8fps; left: fly flip" }), wanted);
  assert.equal(await sprites({ pixels: `${SHIP}\n\nanim fly: a b @8fps`, anim: "fly: a b @8fps; left: fly flip" }), wanted);
  // Two different sequences of one name have no single meaning.
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: `${SHIP}\n\nanim fly: a b @8fps`, anim: "fly: b a @4fps" })), /Give the animation once/);
});

test("empty rows below the last row of a copied cell do no harm", async () => {
  const pixels = "a:\n..11\n\nb = a:\n2: .11.\n22: ";
  await ok("c64_graphics", { op: "convert_sprites", pixels: `${pixels}......` });
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: `${pixels}..1` })), /no row 22/);
});

test("render_sprite with a drawing draws it, and with bytes it still shows them", async () => {
  const svg = "<svg viewBox='0 0 24 21'><circle cx='12' cy='10' r='8' fill='#5'/></svg>";
  await ok("c64_graphics", { op: "render_sprite", svg, mode: "hires", x: 100, y: 100, color: 1 });
  assert.match(textOf(await call("c64_graphics", { op: "render_sprite", svg, sprite: "AAAA" })), /svg/);
});

test("help with the operation in op is the help of the operation", async () => {
  for (const op of ["help convert_sprites", "help:convert_sprites"]) assert.match(textOf(await call("c64_graphics", { op })), /^# c64_graphics\n\nThe server has finished pictures[^\n]*\n\n## convert_sprites\n/);
});

test("a preview that was not saved says how to save it", async () => {
  const svg = "<svg viewBox='0 0 24 21'><circle cx='12' cy='10' r='8' fill='#5'/></svg>";
  assert.match((await call("c64_graphics", { op: "convert_sprites", svg })).wire.shown.saved, /outputDir/);
});
