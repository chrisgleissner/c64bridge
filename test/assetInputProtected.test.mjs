import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { soundConvertOperations } from "../src/tools/soundConvert.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { importEditorFile } from "../src/assets/editorImport.js";

// The converters are offline; a client that throws proves it.
const ctx = { client: new Proxy({}, { get() { throw new Error("backend must not be used"); } }), logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const graphics = (args) => graphicsModuleGroup.invoke("c64_graphics", args, ctx);
const sound = (args) => soundConvertOperations.find((entry) => entry.op === args.op).handler(args, ctx);
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-input-protected-")));
const rgba = (index) => (((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);

async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.setPixelColor(rgba(pixel(x, y)), x, y);
  await image.write(file);
}

function wavFile() {
  const data = Buffer.alloc(64, 0x80);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(8000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const TMX = `<map version="1.10" orientation="orthogonal" width="2" height="1" tilewidth="8" tileheight="8">
 <tileset firstgid="1" name="t" tilewidth="8" tileheight="8" columns="2"><image source="tiles.png" width="16" height="8"/></tileset>
 <layer id="1" name="l" width="2" height="1"><data encoding="csv">1,2</data></layer></map>`;

/** A refused call names the parameter with the output name and leaves the directory as it was. */
async function refused(call, dir, argument = "$.name") {
  const before = fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name)).toString("hex")]);
  for (const overwrite of [undefined, true]) {
    const result = await call(overwrite === undefined ? {} : { overwrite });
    assert.equal(result.isError, true, `overwrite ${overwrite} must be refused`);
    assert.match(result.content[0].text, /would replace the input file/);
    assert.equal(result.metadata.error.path, argument);
    assert.deepEqual(fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name)).toString("hex")]), before);
  }
}

const drawing = (x, y) => ((x + y) % 5 === 0 ? 1 : x % 8 === 3 ? 2 : 0);

for (const [op, extra] of [
  ["convert_tiles", { colorMode: "char" }],
  ["convert_sprites", { mode: "multicolor" }],
  ["convert_font", {}],
  ["convert_upic", {}],
]) {
  test(`[A:TOOL-985] ${op} never writes over the picture it reads, with or without overwrite`, async () => {
    const dir = tmp();
    const inputPath = path.join(dir, "a.png");
    await writeImage(inputPath, 48, 42, drawing);
    await refused((more) => graphics({ op, inputPath, outputDir: dir, name: "a", ...extra, ...more }), dir);
    const other = await graphics({ op, inputPath, outputDir: dir, name: "b", ...extra });
    assert.ok(!other.isError, JSON.stringify(other.content));
  });
}

test("[A:TOOL-985] import never writes over the editor file or the tileset image of a map", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "tiles.png"), 16, 8, drawing);
  fs.writeFileSync(path.join(dir, "level.tmx"), TMX);
  await refused((more) => graphics({ op: "import", inputPath: path.join(dir, "level.tmx"), outputDir: dir, name: "tiles", ...more }), dir);
  const spd = Buffer.concat([Buffer.from("SPD\x01\x00\x00\x00\x01\x02", "latin1"), Buffer.alloc(64)]);
  fs.writeFileSync(path.join(dir, "hero.bin"), spd);
  await refused((more) => graphics({ op: "import", inputPath: path.join(dir, "hero.bin"), outputDir: dir, name: "hero", ...more }), dir);
});

test("a map below ~ finds its tileset image", async () => {
  const home = process.env.HOME;
  const dir = tmp();
  fs.mkdirSync(path.join(dir, ".c64bridge"));
  await writeImage(path.join(dir, ".c64bridge", "tiles.png"), 16, 8, drawing);
  fs.writeFileSync(path.join(dir, ".c64bridge", "level.tmx"), TMX);
  process.env.HOME = dir;
  try {
    const asset = await importEditorFile("~/.c64bridge/level.tmx");
    assert.equal(asset.image.width, 16);
  } finally {
    process.env.HOME = home;
  }
});

test("[A:TOOL-985] render_bitmap never writes over the picture it reads, and accepts ~ in outputPath", async () => {
  const home = process.env.HOME;
  const dir = tmp();
  const inputPath = path.join(dir, "a.png");
  await writeImage(inputPath, 32, 20, drawing);
  await refused((more) => graphics({ op: "render_bitmap", imagePath: inputPath, format: "hires", display: false, outputPath: inputPath, ...more }), dir, "$.outputPath");
  fs.mkdirSync(path.join(dir, ".c64bridge"));
  process.env.HOME = dir;
  try {
    const result = await graphics({ op: "render_bitmap", imagePath: inputPath, format: "hires", display: false, outputPath: "~/.c64bridge/a.art" });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.equal(fs.statSync(path.join(dir, ".c64bridge", "a.art")).size, 9009);
  } finally {
    process.env.HOME = home;
  }
});

test("[A:TOOL-985] convert_sample never writes over the file it reads", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "kick.pcm"), wavFile());
  await refused((more) => sound({ op: "convert_sample", inputPath: path.join(dir, "kick.pcm"), outputDir: dir, name: "kick", ...more }), dir);
});
