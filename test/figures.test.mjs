// Figures of several sprites, sprite overlays and figures of characters with sprite parts, each from one call.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { composite, compositePicture } from "../src/assets/composite.js";
import { busiestLine, planFigure } from "../src/assets/figure.js";
import { assembleSource } from "../src/tools/sourceAssembly.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";

async function run(op, args) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op, ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  return { result, data: result.structuredContent?.data, text: result.content[0].text };
}
const ok = (answer) => { assert.notEqual(answer.result.isError, true, answer.text); return answer; };
const refused = (answer, pattern) => { assert.equal(answer.result.isError, true, answer.text); assert.match(answer.text, pattern); };
async function inDir(job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "figures-"));
  try { return await job(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const indexOf = new Map(VIC_PALETTE.map((rgb, i) => [rgb.join(), i]));
async function png(file) {
  const { bitmap } = await Jimp.fromBuffer(fs.readFileSync(file));
  return { width: bitmap.width, height: bitmap.height, at: (x, y) => (bitmap.data[(y * bitmap.width + x) * 4 + 3] ? indexOf.get([...bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 3)].join()) : -1) };
}
async function assembles(file, routine, origin = "$4000") {
  const main = path.join(path.dirname(file), "main.asm");
  fs.writeFileSync(main, `*=$0801\n.word next, 10\n.byte $9e, "2061", 0\nnext: .word 0\n    jsr ${routine}\n    rts\n*=${origin}\n.include "${path.basename(file)}"\n`);
  return assembleSource(fs.readFileSync(main, "utf8"), { fileName: main });
}

const RING = (extra = "") => `<svg viewBox="0 0 48 42"><g>${extra}<circle cx="24" cy="21" r="17" fill="#7" stroke="#0" stroke-width="1.4"/><circle cx="24" cy="21" r="8" fill="#a"/></g></svg>`;

test("[A:TOOL-998e] a drawing larger than a sprite becomes a figure with routines for all its sprites", async () => {
  await inDir(async (dir) => {
    const { data } = ok(await run("convert_sprites", { svg: RING('<animateTransform attributeName="transform" type="rotate" values="0 24 21;360 24 21" dur="1s" repeatCount="indefinite"/>'), outputDir: dir, name: "orb" }));
    assert.match(data.figure, /48 x 42 pixels, 4 sprites, 2 on the busiest line/);
    assert.match(data.use, /orb_init.*orb_animate.*orb_x/);
    await assembles(path.join(dir, "orb.inc"), "orb_init");
  });
  const wide = await run("convert_sprites", { svg: '<svg viewBox="0 0 192 42"><path d="M0 0h192v42H0z" fill="#7" stroke="#0" stroke-width="4"/></svg>', overlay: true });
  refused(wide, /needs 16 sprites.*8 on a line/s);
});

test("[A:TOOL-998f] overlay: the outline keeps single pixels, and the fill goes on under it without a gap", async () => {
  const row = "..........0777777777770.";
  const pixels = ["a:", ...Array.from({ length: 21 }, (_, y) => (y === 0 || y === 20 ? "...........000000000000." : y % 2 ? row : ".........077777777777770")), "anim go: a @10"].join("\n");
  const drawings = [
    { svg: RING() },
    { svg: RING('<animateTransform attributeName="transform" type="rotate" values="0 24 21;20 24 21;0 24 21" dur="1s" repeatCount="indefinite"/>') },
    { pixels },
  ];
  for (const drawing of drawings) await inDir(async (dir) => {
    const { data } = ok(await run("convert_sprites", { ...drawing, overlay: true, outputDir: dir, name: "o" }));
    assert.equal(data.outlineColor, 0);
    assert.equal(data.mode, "multicolor");
    const big = drawing.pixels ? 1 : 2;
    const bytes = fs.readFileSync(path.join(dir, "o.bin"));
    const picture = (sprite, multicolor) => (x, y) => { const byte = bytes[sprite * 64 + y * 3 + (x >> 3)]; return multicolor ? (byte >> (6 - (x & 6))) & 3 : (byte >> (7 - (x & 7))) & 1; };
    let odd = 0, filled = 0;
    for (let sprite = 0; sprite < data.sprites; sprite += 2) {
      const outline = picture(sprite, false), fill = picture(sprite + 1, true);
      for (let y = 0; y < 21; y += 1) {
        for (let x = 0; x < 24; x += 1) {
          if (outline(x, y) && !outline(x ^ 1, y)) odd += 1;
          if (fill(x, y)) filled += 1;
          // Between the outline and the fill of a row there is no transparent pixel.
          if (x > 0 && x < 23 && !outline(x, y) && !fill(x, y)) assert.ok(!(fill(x - 1, y) && outline(x + 1, y)) && !(outline(x - 1, y) && fill(x + 1, y)), `gap at ${x}, ${y} of sprite ${sprite}`);
        }
      }
    }
    assert.ok(odd > 8 * big && filled > 100 * big, `${odd} single outline pixels, ${filled} filled`);
    assert.ok(!(data.warnings ?? []).some((text) => /pixel pair/.test(text)), String(data.warnings));
  });
});

const ROBOT = `<svg viewBox="0 0 64 48"><path d="M8 8h48v40h-48z" fill="#b"/>
<g class="sprite" id="eye"><animateTransform attributeName="transform" type="translate" values="0 0;20 0;0 0" dur="1s" repeatCount="indefinite"/><path d="M16 16h8v6h-8z" fill="#7"/></g>
<g class="sprite" id="mouth"><path d="M20 32h24v6h-24z" fill="#2"/><path d="M24 34h4v2h-4z" fill="#1"/></g></svg>`;

test("[A:TOOL-998g] svg: groups of class sprite become sprites on a body of characters", async () => {
  await inDir(async (dir) => {
    const { data, result } = ok(await run("convert_tiles", { svg: ROBOT, outputDir: dir, name: "robot" }));
    assert.match(data.body, /^8 x 6 characters/);
    assert.match(data.sprites, /^2, 2 on the busiest line/);
    assert.equal(data.parts.eye, "1 sprite(s), 13 pictures");
    assert.equal(data.parts.mouth, "1 sprite(s)");
    assert.match(data.use, /robot_init.*robot_draw.*robot_animate/);
    assert.ok(result.content.some((entry) => entry.type === "image"));
    const shown = await png(path.join(dir, "robot.png"));
    assert.deepEqual([shown.width, shown.height], [64, 48]);
    assert.deepEqual([shown.at(10, 10), shown.at(18, 18), shown.at(22, 33), shown.at(25, 34), shown.at(2, 2)], [11, 7, 2, 1, 0]);
    await assembles(path.join(dir, "robot.inc"), "robot_init");
  });
  refused(await run("convert_tiles", { svg: ROBOT.replace('<path d="M8', '<path><animate attributeName="d" values="M0 0h8v8;M0 0h16v8" dur="1s" repeatCount="indefinite"/></path><path d="M8') }), /stands still.*class="sprite"/s);
  refused(await run("convert_tiles", { svg: ROBOT.replace('"mouth"', '"eye"') }), /Two sprite parts are named "eye"/);
  refused(await run("convert_tiles", { svg: ROBOT.replace('"mouth"', '"draw"') }), /cannot name a sprite part/);
});

test("a part that only moves needs one picture and is the same at each place", async () => {
  const figure = await composite({ svg: ROBOT });
  const eye = figure.parts.find((part) => part.name === "eye");
  assert.equal(new Set(eye.pieces[0].bytes.map((bytes) => bytes.join())).size, 1);
  assert.deepEqual(eye.animations[0].timing, { fps: 25 });
  assert.equal(eye.animations[0].frames.length, 25);
  const slow = await composite({ svg: ROBOT.replace('dur="1s"', 'dur="10s"') });
  assert.ok(slow.parts.some((part) => part.name === "eye" && part.animations[0].frames.length === 80));
  assert.equal((await composite({ svg: ROBOT, anim: "eye: @4fps" })).parts.find((part) => part.name === "eye").animations[0].frames.length, 4);
  const lefts = eye.places.map(({ x }) => x);
  assert.deepEqual([Math.min(...lefts), Math.max(...lefts)].map((x) => Math.abs(x - 26) <= 10), [true, true]);
});

test("[A:TOOL-998i] pixels: a heading with a place puts a sprite on the body", async () => {
  const body = Array.from({ length: 24 }, () => "5".repeat(32)).join("\n");
  const pixels = `body:\n${body}\n\neye at 10,6:\n.11.\n1221\n.11.\n\nshut = eye:\n2: ....\n\nanim blink: eye shut @8`;
  await inDir(async (dir) => {
    const { data } = ok(await run("convert_tiles", { pixels, outputDir: dir, name: "blob" }));
    // Several colours: every digit is a double-width pixel.
    assert.match(data.body, /^8 x 3 characters/);
    assert.deepEqual(data.parts, { eye: "1 sprite(s), 2 pictures" });
    const shown = await png(path.join(dir, "blob.png"));
    assert.deepEqual([shown.at(0, 0), shown.at(22, 6), shown.at(20, 6), shown.at(22, 7)], [5, 1, 5, 2]);
  });
  refused(await run("convert_tiles", { pixels: pixels.replace("anim blink: eye shut @8", "") }), /one cell for its body; 2 cells have no place: body, shut/);
});

test("[A:TOOL-998j] a picture file: parts names the areas that become sprites", async () => {
  await inDir(async (dir) => {
    const image = new Jimp({ width: 80, height: 32, color: 0x00000000 });
    const fill = (x, y, w, h, color) => { const [r, g, b] = VIC_PALETTE[color]; for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) image.setPixelColor(((r << 24) | (g << 16) | (b << 8) | 255) >>> 0, i, j); };
    fill(0, 0, 32, 32, 6); fill(32, 0, 8, 8, 7); fill(58, 2, 8, 8, 7);
    const file = path.join(dir, "sheet.png");
    fs.writeFileSync(file, Buffer.from(await image.getBuffer("image/png")));
    const { data } = ok(await run("convert_tiles", { imagePath: file, parts: "body 0,0 32x32; arm 32,0 24x21 x2 at 8,4 @8fps", outputDir: dir, name: "crab" }));
    assert.match(data.body, /^4 x 4 characters/);
    assert.deepEqual(data.parts, { arm: "1 sprite(s), 2 pictures" });
    const shown = await png(path.join(dir, "crab.png"));
    assert.deepEqual([shown.width, shown.at(0, 0), shown.at(8, 4), shown.at(20, 20)], [32, 6, 7, 6]);
    // Without a body the part is cut out of the picture, in its place.
    const cut = ok(await run("convert_tiles", { imagePath: file, parts: "eye 32,0 8x8", outputDir: dir, name: "cut" }));
    assert.match(cut.data.body, /^10 x 4 characters/);
    refused(await run("convert_tiles", { imagePath: file, parts: "arm 70,0 24x21" }), /not inside the picture/);
    refused(await run("convert_tiles", { imagePath: file, parts: "arm somewhere" }), /parts is "body 0,0/);
  });
  refused(await run("convert_tiles", { svg: ROBOT, parts: "eye 0,0 8x8" }), /parts goes with a picture file/);
});

test("the preview stacks the sprites as the C64 does: the later group of the drawing is in front", async () => {
  const figure = await composite({ svg: '<svg viewBox="0 0 32 32"><path d="M0 0h32v32h-32z" fill="#5"/><g class="sprite" id="back"><path d="M4 4h16v16h-16z" fill="#2"/></g><g class="sprite" id="front"><path d="M10 10h16v16h-16z" fill="#7"/></g></svg>' });
  const { pixels, width } = compositePicture(figure, () => 0);
  assert.deepEqual([pixels[12 * width + 12], pixels[6 * width + 6], pixels[width + 1]], [7, 2, 5]);
  assert.equal(figure.plan.busiest, 2);
});

test("the busiest line counts the sprites of a part as they stand together", () => {
  const spans = [0, 21].map((y) => ({ part: "arm", x: 0, top: y, bottom: y + 40, tops: [y, y + 10, y + 20] }));
  assert.equal(busiestLine(spans).sprites, 1);
  assert.equal(busiestLine(spans.map(({ tops, ...span }) => span)).sprites, 2);
  assert.throws(() => planFigure(Array.from({ length: 9 }, (_, i) => ({ part: i ? "arm" : "eye", x: 24 * i, top: 0, bottom: 20 }))), /Line 1 of the figure needs 9 sprites \(eye 1, arm 8\)/);
});
