import { assembleSource } from "../src/tools/sourceAssembly.js";
// The drawing operations of c64_graphics with a drawing that the caller writes: pixel text and SVG.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { toolRegistry } from "../src/tools/registry/index.js";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { parsePixels, parseSheet } from "../src/assets/drawing.js";
import { findGlyphByBasicChar } from "../src/chargen.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "drawing-"));
const indexOf = new Map(VIC_PALETTE.map((rgb, i) => [rgb.join(), i]));

async function run(op, args, client = {}) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op, ...args }, {
    client, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  const wire = toCallToolResult(result);
  const image = result.content.find((entry) => entry.type === "image");
  let png;
  if (image) {
    const { bitmap } = await Jimp.fromBuffer(Buffer.from(image.data, "base64"));
    // A picture of 400 pixels was enlarged and read again by the caller, which costs a request; one token is about 750 pixels.
    assert.ok(bitmap.width <= 800 && bitmap.width * bitmap.height / 750 <= 1000, `${bitmap.width} x ${bitmap.height}`);
    png = { width: bitmap.width, height: bitmap.height, at: (x, y) => indexOf.get([...bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)].join()) };
  }
  return { result, data: result.isError ? undefined : result.structuredContent.data, text: wire.content[0].text, png };
}
const ok = (answer) => { assert.notEqual(answer.result.isError, true, answer.text); return answer; };
const refused = (answer, pattern) => { assert.equal(answer.result.isError, true, answer.text); assert.match(answer.text, pattern); };
const file = (answer, extension) => fs.readFileSync(answer.data.files.find((f) => f.path.endsWith(extension)).path);

const SHIP = ["...11.", "..111.", "..122.", ".11111", "11.11."];

test("pixel text: cells, headings, short rows, missing rows and mirror", () => {
  const [a, b] = parsePixels("one:\n12\n3\n\n\ntwo:\nf.f", { width: 4, height: 3 });
  assert.deepEqual([a.name, b.name, [...a.data], [...b.data].slice(0, 4)], ["one", "two", [1, 2, -1, -1, 3, -1, -1, -1, -1, -1, -1, -1], [15, -1, 15, -1]]);
  assert.deepEqual([...parsePixels("12\n.3", { width: 4, mirror: "x" })[0].data], [1, 2, 2, 1, -1, 3, 3, -1]);
  assert.equal(parsePixels("123\n1")[0].width, 3);
});

test("pixel text errors name the line, row and column", () => {
  assert.throws(() => parsePixels("11\n1x", {}), /line 2, column 2 \(row 2 of cell 1\): "x"/);
  assert.throws(() => parsePixels("11111", { width: 4 }), /line 1: row 1 of cell 1 has 5 characters/);
  assert.throws(() => parsePixels("111", { width: 4, mirror: "x" }), /at most 2/);
  assert.throws(() => parsePixels("1\n1\n1", { height: 2 }), /line 3: cell 1 has 3 rows; a cell has 2/);
  assert.throws(() => parsePixels(" \n\n"), /no rows/);
  assert.throws(() => parsePixels("a:\nb:\n1"), /"a:" above has no rows/);
  assert.throws(() => parsePixels("1\n\n".repeat(257)), /257 cells; the limit is 256/);
  assert.throws(() => parsePixels("1", { mirror: "y" }), /mirror/);
});

test("[A:TOOL-999l] convert_sprites draws sprites from pixel text with a preview only, or writes the files", { timeout: 600_000 }, async () => {
  const pixels = [0, 1, 2, 3].map((i) => SHIP.map((r, y) => (y === i ? r.replaceAll(".", "2") : r)).join("\n")).join("\n\n");
  const preview = ok(await run("convert_sprites", { pixels, mode: "multicolor", mirror: "x" }));
  assert.deepEqual([preview.data.frames, preview.data.sprites, preview.data.files], [4, 4, undefined]);
  assert.ok(preview.png);
  assert.ok(preview.text.length < 200, preview.text);
  const out = dir();
  const written = ok(await run("convert_sprites", { pixels: "1\n11", outputDir: out, name: "hero", mode: "hires" }));
  assert.deepEqual([...file(written, ".bin").subarray(27, 33)], [0, 0x10, 0, 0, 0x18, 0]); // a smaller drawing sits in the middle
  assert.match(written.text, /hero\.\{bin,inc,png\}/);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999l] a multicolor character is one pixel of double width, and .txt and .svg files are sources", { timeout: 600_000 }, async () => {
  const out = dir();
  fs.writeFileSync(path.join(out, "a.txt"), "12\n");
  fs.writeFileSync(path.join(out, "b.svg"), `<svg viewBox="0 0 24 21"><rect width="4" height="1" fill="#ffffff"/></svg>`);
  const text = ok(await run("convert_sprites", { inputPath: path.join(out, "a.txt"), mode: "multicolor", sharedColors: [1, 2], outputDir: out, name: "a" }));
  assert.equal(file(text, ".bin")[31], 0b00011100);
  const svg = ok(await run("convert_sprites", { inputPath: path.join(out, "b.svg"), outputDir: out, name: "b" }));
  assert.deepEqual([...file(svg, ".bin").subarray(0, 2)], [0xf0, 0]);
  assert.ok(svg.png);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999l] two sources and no source are refused; a name without a folder gives a preview and says that nothing was saved", { timeout: 600_000 }, async () => {
  refused(await run("convert_sprites", { pixels: "1", svg: "<svg/>" }), /exactly one/);
  refused(await run("convert_sprites", {}), /exactly one/);
  const unsaved = await run("convert_sprites", { pixels: "1", name: "x" });
  assert.ok(!unsaved.error, unsaved.text);
  assert.match(unsaved.text, /nothing was saved; outputDir and name save it/);
  refused(await run("convert_sprites", { pixels: "1", preview: false }), /preview/);
  refused(await run("convert_sprites", { pixels: "1".repeat(27) }), /27 characters/);
});

test("[A:TOOL-999l] too many colours in a sprite are reported with row and column", { timeout: 600_000 }, async () => {
  const answer = ok(await run("convert_sprites", { pixels: "1111\n1.2", mode: "hires" }));
  assert.match(answer.text, /frame 1: colour 2 at row 11, column 13/);
});

test("[A:TOOL-999m] convert_font changes single glyphs of the C64 font and styles all of it", { timeout: 600_000 }, async () => {
  const out = dir();
  const a = findGlyphByBasicChar("B");
  const answer = ok(await run("convert_font", { pixels: "A:\n11111111\n\n64:\n1", style: "bold", outputDir: out, name: "f" }));
  const bytes = file(answer, ".bin");
  assert.equal(bytes.length, 2048);
  assert.deepEqual([bytes[8], bytes[9], bytes[64 * 8], bytes[129 * 8], bytes[129 * 8 + 1]], [255, 0, 128, 0, 255]);
  assert.deepEqual([...bytes.subarray(16, 24)], [...a.bitmap].map((bits) => (bits | (bits >> 1)) & 255));
  assert.ok(answer.png);
  for (const style of ["italic", "shadow", "outline", "double"]) ok(await run("convert_font", { style }));
  const own = ok(await run("convert_font", { pixels: "1\n\n.1", outputDir: out, name: "g" }));
  assert.deepEqual([...file(own, ".bin")], [128, 0, 0, 0, 0, 0, 0, 0, 64, 0, 0, 0, 0, 0, 0, 0]);
  refused(await run("convert_font", { pixels: "ZZ:\n1" }), /heading "ZZ:"/);
  refused(await run("convert_font", { pixels: "1", style: "bold" }), /head each glyph/);
  refused(await run("convert_font", { pixels: "A:\n1\n\n1\n.\n\n1" }), /rows|Head every/);
  refused(await run("convert_font", { style: "gothic" }), /bold/);
  refused(await run("convert_font", { pixels: "1".repeat(9) }), /9 characters/);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999n] convert_tiles makes characters, tiles and a map from pixel text and SVG", { timeout: 600_000 }, async () => {
  const out = dir();
  const answer = ok(await run("convert_tiles", { pixels: "11111111\n1\n\n.\n.7", outputDir: out, name: "t" }));
  assert.deepEqual([answer.data.tiles, answer.data.background], [2, 0]);
  assert.deepEqual([...file(answer, ".chr").subarray(0, 2)], [255, 128]);
  assert.ok(answer.png);
  assert.ok(!/warnings/.test(answer.text), answer.text);
  const svg = ok(await run("convert_tiles", { svg: `<svg viewBox="0 0 16 8"><rect x="8" width="8" height="8" fill="#ffffff"/></svg>` }));
  assert.equal(svg.data.tiles, 2);
  refused(await run("convert_tiles", { pixels: "1".repeat(9) }), /9 characters/);
  refused(await run("convert_tiles", { svg: "<svg/>" }), /viewBox/);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999o] render_petscii_art turns a drawing into a 40x25 screen, a program and a preview", { timeout: 600_000 }, async () => {
  const out = dir();
  const ran = [];
  const svg = `<svg viewBox="0 0 320 200"><rect width="320" height="200" fill="#000000"/><rect x="8" y="8" width="16" height="16" fill="#ffffff"/></svg>`;
  const answer = ok(await run("render_petscii_art", { svg, outputPath: path.join(out, "p.bin") }, { async runPrg(prg) { ran.push(prg); return { success: true }; } }));
  const data = fs.readFileSync(answer.data.file.path);
  assert.equal(data.length, 2000);
  assert.deepEqual([data[0], data[41], data[1041], answer.data.backgroundColor], [32, 160, 1, 0]);
  assert.equal(ran.length, 1);
  assert.deepEqual([answer.png.width, answer.png.height, answer.png.at(8, 8), answer.png.at(0, 0)], [320, 200, 1, 0]);
  assert.ok(answer.text.length < 300, answer.text);
  const text = ok(await run("render_petscii_art", { pixels: "1111\n1..1\n1111", dryRun: true }));
  assert.ok(text.png);
  assert.equal(ran.length, 1);
  refused(await run("render_petscii_art", { svg, text: "HI" }), /exactly one|not both/);
  refused(await run("render_petscii_art", {}), /prompt/i);
  const old = ok(await run("render_petscii_art", { text: "HI", dryRun: true }));
  assert.equal(old.png, undefined);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999p] render_bitmap takes pixel text, and doubles its pixels for multicolor", { timeout: 600_000 }, async () => {
  const small = ok(await run("render_bitmap", { pixels: `${"2".repeat(160)}\n`.repeat(100) + "\n", display: false }));
  assert.deepEqual([small.png.width, small.png.at(0, 0), small.png.at(319, 199)], [320, 2, 2]);
  const wide = ok(await run("render_bitmap", { pixels: `52${"5".repeat(158)}\n`.repeat(200), format: "multicolor", display: false }));
  assert.deepEqual([wide.data.mode, wide.png.at(0, 0), wide.png.at(1, 0), wide.png.at(2, 0), wide.png.at(3, 0), wide.png.at(4, 0)], ["multicolor", 5, 5, 2, 2, 5]);
  const mirrored = ok(await run("render_bitmap", { pixels: `${"1".repeat(1)}${".".repeat(159)}\n`.repeat(200), mirror: "x", format: "hires", display: false }));
  assert.deepEqual([mirrored.png.at(0, 0), mirrored.png.at(319, 0), mirrored.png.at(1, 0)], [1, 1, 0]);
  refused(await run("render_bitmap", { pixels: "1".repeat(321), display: false }), /321|at most/);
  refused(await run("render_bitmap", { pixels: "1", svg: "<svg/>" }), /exactly one/);
});

test("pixel text tolerates code fences and spaces, ignores paper beyond the cell and can centre all cells alike", () => {
  const [a] = parsePixels("```\n   1 1\n    1\n```\n", { width: 4, height: 2 });
  assert.deepEqual([...a.data], [1, -1, 1, -1, -1, 1, -1, -1]);
  assert.deepEqual([...parsePixels("11......\n..\n..", { width: 2, height: 1 })[0].data], [1, 1]);
  const [b, c] = parsePixels("11\n\n1", { width: 4, height: 3, center: true });
  assert.deepEqual([...b.data], [-1, -1, -1, -1, -1, 1, 1, -1, -1, -1, -1, -1]);
  assert.equal(c.data[5], 1);
});

test("[A:TOOL-999q] frames derive from frames, and animations order, roll and mirror them", () => {
  const sheet = parseSheet("a:\n12.\n...\n\nb = a flip:\n\nc=a swap 1 2:\n2: 3\n\nanim go: a b c 2 @4\nanim back: go flip\nanim roll: a left 1", { width: 3, height: 2 });
  const row = (i) => [...sheet.blocks[i].data].join();
  assert.equal(row(1), "-1,2,1,-1,-1,-1");
  assert.equal(row(2), "2,1,-1,3,-1,-1");
  const [go, back, roll] = sheet.animations;
  assert.deepEqual([go.name, go.frames, go.timing], ["go", [0, 1, 2, 1], { videoFrames: 4 }]);
  assert.deepEqual(back.frames.slice(0, 2), [1, 0]);
  assert.deepEqual([roll.frames.length, roll.timing], [3, { fps: 8 }]);
  assert.equal(row(roll.frames[1]), "2,-1,1,-1,-1,-1");
  assert.throws(() => parseSheet("a:\n1\n\nanim x: a q"), /no cell "q"/);
  assert.throws(() => parseSheet("a:\n1\n\nb = a spin:\n"), /"spin" is not a change/);
  assert.throws(() => parseSheet("a:\n111\n\nanim x: a left 2"), /divides 3/);
});

test("[A:TOOL-999r] sprite animations give frames, sequence tables and a step routine that assemble, and name likely faults", { timeout: 600_000 }, async () => {
  const out = dir();
  const pixels = "a:\n..11\n1111\n\nb = a:\n2: 11\n\nanim walk: a b a @4\nanim left: walk flip";
  const answer = ok(await run("convert_sprites", { pixels, outputDir: out }));
  assert.deepEqual([answer.data.mode, answer.data.frames, answer.data.animations], ["multicolor", 4, { walk: 3, left: 3 }]);
  const include = file(answer, ".inc").toString();
  assert.match(include, /sprites_anim_left = 1/);
  assert.match(include, /sprites_step:/);
  const source = `*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text "2061"\n    .byte 0, 0, 0\n    ldx #sprites_anim_walk\n    jsr sprites_step\n    rts\n*=$3000\n.include "sprites.inc"\n`;
  fs.writeFileSync(path.join(out, "main.asm"), source);
  const built = await assembleSource(source, { fileName: path.join(out, "main.asm") });
  assert.equal(built.ok, true, JSON.stringify(built.diagnostics?.slice(0, 3)));
  assert.ok(answer.png);
  const faults = ok(await run("convert_sprites", { pixels: "a:\n11..........\n\nb = a right 2:\n\nc = a right 4:\n\nd = a right 6:\n\nanim x: a a b c d" }));
  assert.match(faults.text, /step 2 looks like step 1/);
  assert.match(faults.text, /jumps/);
  fs.rmSync(out, { recursive: true, force: true });
});

const LAND = "wall:\n11111111\n1...1...\n11111111\n..1...1.\n11111111\n1...1...\n11111111\n..1...1.\n\nwater:\n..66....\n.6..6...\n\nfire:\n...2....\n..272...\n.27772..\n\nflame = fire flip:\n\nanim flow: water left 2 @4\nanim burn: fire flame @4";

test("[A:TOOL-999s] animated tiles keep their own characters, with frame data and a routine that assembles", { timeout: 600_000 }, async () => {
  const out = dir();
  const answer = ok(await run("convert_tiles", { pixels: LAND, outputDir: out, name: "land" }));
  assert.deepEqual([answer.data.tiles, answer.data.animatedChars, answer.data.charsUsed], [3, 2, 3]);
  assert.equal(file(answer, ".anim").length, (4 + 2) * 8);
  assert.deepEqual([...file(answer, ".map")], [0, 1, 2]);
  fs.writeFileSync(path.join(out, "main.asm"), `*=$0801\n    .word $080b, 10\n    .byte $9e\n    .text "2061"\n    .byte 0, 0, 0\n    jsr land_animate\n    rts\n*=$3000\n.include "land.inc"\n`);
  const built = await assembleSource(fs.readFileSync(path.join(out, "main.asm"), "utf8"), { fileName: path.join(out, "main.asm") });
  assert.equal(built.ok, true, JSON.stringify(built.diagnostics?.slice(0, 3)));
  const sets = ok(await run("convert_tiles", { pixels: LAND, animation: "sets", outputDir: out, name: "sets" }));
  assert.deepEqual([sets.data.charsets, file(sets, ".sets").length], [4, 8192]);
  fs.writeFileSync(path.join(out, "sets.asm"), `*=$0801\n    jsr sets_animate\n    rts\n*=$3000\n.include "sets.inc"\n`);
  const other = await assembleSource(fs.readFileSync(path.join(out, "sets.asm"), "utf8"), { fileName: path.join(out, "sets.asm") });
  assert.equal(other.ok, true, JSON.stringify(other.diagnostics?.slice(0, 3)));
  refused(await run("convert_tiles", { pixels: "a:\n1\n\nb:\n2\n\nanim x: a b" }), /different colours/);
  refused(await run("convert_tiles", { pixels: "1", animation: "sets" }), /anim name/);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999w] frames that were drawn twice are stored once, and a colour change between frames is named", { timeout: 600_000 }, async () => {
  const equal = ok(await run("convert_sprites", { pixels: "a:\n11\n\nb:\n.11\n\nc:\n11\n\nanim w: a b c b", mode: "hires" }));
  assert.deepEqual([equal.data.frames, equal.data.sprites], [2, 2]);
  assert.ok(!/colour/.test(equal.text), equal.text);
  const recoloured = ok(await run("convert_sprites", { pixels: "a:\n1111\n\nb:\n.5555\n\nanim w: a b", mode: "hires" }));
  assert.match(recoloured.text, /anim w: .*colour.*\$D027/);
});

test("[A:TOOL-999w] a long animation shows 12 of its frames, and a file has all of them", { timeout: 600_000 }, async () => {
  const out = dir();
  // 24 pictures: one dot that walks a row.
  const sprite = ok(await run("convert_sprites", { pixels: `a:\n1${".".repeat(23)}\n\nanim w: a right 1`, mode: "hires", outputDir: out, name: "dot" }));
  assert.equal(sprite.data.frames, 24);
  // One row of 12 frames of 24 x 21 with a line between them.
  assert.equal(sprite.png.width / sprite.png.height, (12 * 25 - 1) / 21);
  assert.equal((await Jimp.read(sprite.data.files.find((f) => f.path.endsWith(".png")).path)).bitmap.width >= 24 * 8, true);
  const tiles = ok(await run("convert_tiles", { pixels: `a:\n1...............\n1111111111111111\n\nanim w: a right 1`, tileWidth: 16, outputDir: out, name: "land", animation: "chars" }));
  const strip = await Jimp.read(path.join(out, "land.frames.png"));
  assert.ok(tiles.png.width < 400 && strip.bitmap.height >= 8);
  assert.ok(tiles.data.files.some((f) => f.path.endsWith("land.frames.png")));
  fs.rmSync(out, { recursive: true, force: true });
});

test("convert_sprites without mode makes a drawing of several colours multicolor and keeps one of one colour in hires", { timeout: 600_000 }, async () => {
  const draw = (inner) => run("convert_sprites", { svg: `<svg viewBox="0 0 24 21">${inner}</svg>` });
  const two = await draw('<rect width="24" height="10" fill="#fff"/><rect y="10" width="24" height="11" fill="#000"/>');
  assert.match(two.text, /mode: multicolor/);
  assert.doesNotMatch(two.text, /clashes: [^n]/);
  assert.match((await draw('<rect width="20" height="10" fill="#fff"/>')).text, /mode: hires/);
});

test("[A:TOOL-999x] the tool list alone says that graphics are drawn with svg, glyphs with pixels, and animated", { timeout: 600_000 }, async () => {
  const { createConnectedClient } = await import("./helpers/mcpTestClient.mjs");
  const connection = await createConnectedClient({ env: { C64_MODE: "vice" } });
  try {
    const { tools } = await connection.client.listTools();
    const { description } = tools.find((tool) => tool.name === "c64_graphics");
    assert.match(description.split("\n")[0], /^Draws by name, or svg: .*PETSCII, animations.*Convert pictures/);
    const line = (op) => description.split("\n").find((text) => text.startsWith(`- ${op}(`) || text.startsWith(`- ${op}, `));
    assert.match(line("render_petscii_art"), /: chars or svg/);
    assert.match(line("render_bitmap"), /svg, imagePath/);
    assert.match(line("convert_sprites"), /\(draw\?, inputPath\?, svg\?, outputDir\?, name\?, anim\?, \.\.\.\)/);
    // Rows of pixels are only offered for glyphs: sprites drawn with them were dearer and worse than without the server.
    assert.match(line("convert_font"), /glyphs as pixels .*; tiles.*as convert_sprites/);
  } finally {
    await connection.close();
  }
});
