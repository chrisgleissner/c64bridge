// Calls whose meaning is clear are run, not refused: each refusal costs a client one more turn with its whole context.
import test from "#test/runner";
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
  assert.match(one, /^# c64_graphics\n\n## convert_sprites/);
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
  assert.match(textOf(await call("c64_graphics", { op: "convert_sprites", pixels: `${SHIP}\nanim walk: a b`, anim: "@10fps" })), /once/);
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
