// An SVG that describes a movement: the values at each picture's time, and the assets that the converters make of it.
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
import { isAnimatedSvg, pathPoints, svgMovement } from "../src/assets/svgAnimation.js";
import { assembleSource } from "../src/tools/sourceAssembly.js";

const svg = (body, box = "0 0 24 21") => `<svg viewBox="${box}">${body}</svg>`;
const rect = (inside, attributes = 'x="0"') => svg(`<rect ${attributes} width="4" height="4" fill="#ffffff">${inside}</rect>`);
/** The values of one attribute of the first <rect> over the pictures. */
const values = (inside, anim = "@4fps", name = "x", attributes) => svgMovement(rect(inside, attributes), anim).sources
  .map((source) => new RegExp(`<rect[^>]*?\\s${name}="([^"]*)"`).exec(source)?.[1]);
const move = (more) => `<animate attributeName="x" ${more}/>`;

test("[A:TOOL-999u] values, keyTimes, calcMode, from, to and by give the value of each picture", () => {
  assert.deepEqual(values(move('values="0;8" dur="1s"')), ["0", "2", "4", "6"]);
  assert.deepEqual(values(move('values="0;8;0" dur="1s" repeatCount="indefinite"')), ["0", "4", "8", "4"]);
  assert.deepEqual(values(move('values="0;8;12" keyTimes="0;0.75;1" dur="1s"')), ["0", "2.6667", "5.3333", "8"]);
  assert.deepEqual(values(move('values="1;2" calcMode="discrete" dur="1s"')), ["1", "1", "2", "2"]);
  assert.deepEqual(values(move('values="1;2;3" keyTimes="0;0.25;0.5" calcMode="discrete" dur="1s"')), ["1", "2", "3", "3"]);
  assert.deepEqual(values(move('from="4px" to="8px" dur="1s"')), ["4px", "5px", "6px", "7px"]);
  assert.deepEqual(values(move('to="8" dur="1s"'), "@4fps", "x", 'x="4"'), ["4", "5", "6", "7"]);
  assert.deepEqual(values(move('by="8" dur="1s"'), "@4fps", "x", 'x="4"'), ["4", "6", "8", "10"]);
  assert.deepEqual(values(move('from="2" by="4" dur="1s"')), ["2", "3", "4", "5"]);
  assert.deepEqual(values(move('values="0;8" additive="sum" dur="1s"'), "@4fps", "x", 'x="10"'), ["10", "12", "14", "16"]);
  const eased = values(move('values="0;8" calcMode="spline" keySplines="0.5 0 0.5 1" dur="1s"')).map(Number);
  assert.ok(eased[1] < 2 && eased[2] === 4 && eased[3] > 6, eased.join());
});

test("[A:TOOL-999u] begin, repeatCount, fill, once and pingpong", () => {
  // One second of nothing, then the movement: the drawing lasts two seconds.
  assert.deepEqual(values(move('values="4;8" begin="1s" dur="1s"'), "@2fps"), ["0", "0", "4", "6"]);
  assert.deepEqual(values(move('values="4;8" dur="0.5s" fill="freeze"') + '<animate attributeName="y" values="0;1" dur="1s"/>'), ["4", "6", "8", "8"]);
  assert.deepEqual(values(move('values="4;8" dur="500ms"') + '<animate attributeName="y" values="0;1" dur="00:01"/>'), ["4", "6", "0", "0"]);
  assert.deepEqual(values(move('values="0;4" dur="0.5s" repeatCount="2"')), ["0", "2", "0", "2"]);
  assert.deepEqual(values(move('values="0;8" dur="1s" begin="-0.5s" repeatCount="indefinite"')), ["4", "6", "0", "2"]);
  // Endless ones start where all of them run, so the loop has no seam.
  assert.deepEqual(values(move('values="0;8" dur="1s" begin="0.25s" repeatCount="indefinite"')), ["0", "2", "4", "6"]);
  assert.deepEqual(values(move('values="0;9" dur="1s"'), "@4fps once"), ["0", "3", "6", "9"]);
  assert.deepEqual(values(move('values="0;8" dur="1s"'), "up: @4fps pingpong"), ["0", "2", "4", "6", "8"]);
  assert.equal(svgMovement(rect(move('values="0;8" dur="1s"')), "anim up: @6 once").name, "up");
  assert.deepEqual(values('<set attributeName="x" to="7" begin="0.5s"/><animate attributeName="y" values="0;1" dur="1s"/>'), ["0", "0", "7", "7"]);
});

test("[A:TOOL-999u] the drawing gives the length and anim the number of pictures; periods that differ combine", () => {
  const spin = rect(move('values="0;8" dur="1s" repeatCount="indefinite"'));
  for (const count of [1, 10, 50]) assert.equal(svgMovement(spin, `@${count}fps`).sources.length, count);
  assert.equal(svgMovement(spin).sources.length, 8);
  assert.equal(svgMovement(spin, "@10").sources.length, 5);
  const two = rect(move('values="0;8" dur="1s" repeatCount="indefinite"') + '<animate attributeName="y" values="0;1" dur="0.75s" repeatCount="indefinite"/>');
  assert.equal(svgMovement(two, "@8fps").sources.length, 24);
  assert.match(svgMovement(spin.replace('dur="1s"', 'dur="1.3s"'), "@1fps").warnings.join(), /1 pictures at 1 per second last 1 s; the drawing lasts 1.3 s/);
});

test("[A:TOOL-999u] transforms of nested groups, motion paths, colours and paths move", () => {
  const nested = svg(`<g transform="translate(2 3)"><animateTransform attributeName="transform" type="translate" values="0 0;8 4" dur="1s" additive="sum"/>
    <g><animateTransform attributeName="transform" type="rotate" from="0 4 4" to="360 4 4" dur="1s"/><animateTransform attributeName="transform" type="scale" values="1;3" dur="1s" additive="sum"/><rect width="2" height="2"/></g></g>`);
  const half = svgMovement(nested, "@2fps").sources[1];
  assert.match(half, /<g transform="translate\(2 3\) translate\(4 2\)">/);
  assert.match(half, /<g transform="rotate\(180 4 4\) scale\(2 2\)">/);
  assert.doesNotMatch(half, /animate/);
  const replaced = svgMovement(svg('<g transform="translate(9 9)"><animateTransform attributeName="transform" type="rotate" values="0;90" dur="1s"/></g>'), "@2fps");
  assert.match(replaced.sources[1], /<g transform="rotate\(45 0 0\)">/);
  assert.match(replaced.warnings.join(), /replaces transform="translate\(9 9\)" of <g>.*additive="sum"/);

  const motion = (more) => svgMovement(svg(`<g id="m"/><animateMotion href="#m" dur="1s" ${more}/>`), "@4fps").sources.map((s) => /<g[^>]*transform="([^"]*)"/.exec(s)[1]);
  assert.deepEqual(motion('path="M0 0 L8 0 v8" rotate="auto"'), ["translate(0 0)", "translate(4 0)", "translate(8 0) rotate(90)", "translate(8 4) rotate(90)"]);
  assert.deepEqual(motion('path="M4 0 A4 4 0 1 1 -4 0 A4 4 0 1 1 4 0"').map((t) => t.replace(/-?\d+\.?\d*/g, (n) => String(Math.round(n)))), ["translate(4 0)", "translate(0 4)", "translate(-4 0)", "translate(0 -4)"]);
  // The second M jumps without taking time.
  assert.deepEqual(motion('path="M0 0H2M10 0H12"'), ["translate(0 0)", "translate(1 0)", "translate(10 0)", "translate(11 0)"]);
  const curve = pathPoints("M0 0 C0 10 10 10 10 0 S20 -10 20 0 Q25 5 30 0 T40 0 Z");
  assert.deepEqual([...curve.at(-1)], [0, 0]);
  assert.ok(Math.max(...curve.map((p) => p[1])) > 7 && Math.min(...curve.map((p) => p[1])) < -7);

  assert.deepEqual(values('<animate attributeName="fill" values="#000000;white" dur="1s"/>', "@2fps", "fill"), ["#000000", "#808080"]);
  const morph = svgMovement(svg('<path d="M0 0L8 0"><animate attributeName="d" values="M0 0L8 0;M0,0 L8,8" dur="1s"/></path>'), "@2fps");
  assert.match(morph.sources[1], /d="M0 0L8 4"/);
  assert.match(svgMovement(svg('<rect style="fill:red;x:1"><animate attributeName="fill" values="blue;lime" calcMode="discrete" dur="1s"/></rect>'), "@2fps").sources[1], /style="x:1" fill="lime"/);
});

test("[A:TOOL-999u] what is not evaluated is refused by name", () => {
  const refused = (body, pattern, anim) => assert.throws(() => svgMovement(svg(body), anim), pattern);
  const a = (more) => `<rect><animate attributeName="x" values="0;1" dur="1s" ${more}/></rect>`;
  refused('<rect width="1"/>', /no animation element/, "@10fps");
  refused("<style>@keyframes a { to { x: 1 } }</style><rect/>", /CSS animation.*write SMIL.*animateTransform/s);
  refused('<rect style="animation: a 1s infinite"/>', /CSS animation/);
  refused(a('end="2s"'), /end= is not supported/);
  refused(a('repeatDur="2s"'), /repeatDur= is not supported/);
  refused(a('accumulate="sum"'), /accumulate="sum"/);
  refused(a('calcMode="paced"'), /calcMode="paced"/);
  refused(a('begin="click"'), /begin="click" is not supported/);
  refused(a('begin="0s;2s"'), /not supported/);
  refused('<rect><animate attributeName="x" values="0;1"/></rect>', /needs dur/);
  refused('<rect><animate attributeName="x" values="0;1" dur="0s"/></rect>', /dur="0s" must be above 0/);
  refused(a('repeatCount="0"'), /repeatCount="0"/);
  refused(a('keyTimes="0;0.5"'), /keyTimes needs 2 rising times from 0 to 1/);
  refused('<path><animate attributeName="d" values="M0 0L1 1;M0 0Q1 1 2 2" dur="1s"/></path>', /different structure.*same path commands/);
  refused('<rect><animate attributeName="x" to="1" href="#none" dur="1s"/></rect>', /href="#none" names no element/);
  refused('<rect><animateTransform attributeName="transform" type="matrix" values="1;2" dur="1s"/></rect>', /type="matrix"/);
  refused('<g><animateMotion dur="1s"><mpath href="#p"/></animateMotion></g>', /<mpath>/);
  refused("<discard/>", /<discard>/);
  refused(a(""), /anim: @0fps: 1 to 60/, "@0fps");
  refused(a(""), /@61fps: 1 to 60/, "@61fps");
  refused(a(""), /pictures of an animated svg are computed/, "walk: 1-8 @10fps");
  refused('<rect><animate attributeName="x" values="0;1" dur="3s"/></rect>', /150 steps; the limit is 127/, "@50fps");
  refused('<rect><animate attributeName="x" values="0;1" dur="1s" begin="-5s"/></rect>', /Nothing moves/);
  assert.match(svgMovement(svg(`${a('repeatCount="indefinite"')}<set attributeName="x" to="3" begin="9s"/>`)).warnings.join(), /<set attributeName="x"> begins at 9 s, after the end at 1 s/);
  assert.equal(isAnimatedSvg('<svg><!-- <animate/> --><rect/></svg>'), false);
});

const indexed = async (answer) => (await Jimp.fromBuffer(Buffer.from(answer.content.find((part) => part.type === "image").data, "base64"))).bitmap;

async function run(op, args) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op, ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  return { result, data: result.isError ? undefined : result.structuredContent.data, text: toCallToolResult(result).content[0].text };
}
const ok = (answer) => { assert.notEqual(answer.result.isError, true, answer.text); return answer; };
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), "svganim-"));

const BAR = svg('<rect x="0" y="0" width="4" height="21" fill="#ffffff"><animate attributeName="x" values="0;20;0" dur="1s" repeatCount="indefinite"/></rect>');

test("[A:TOOL-999y] convert_sprites makes the pictures, stores equal ones once and plays them with its routine", { timeout: 600_000 }, async () => {
  const dir = out();
  const answer = ok(await run("convert_sprites", { svg: BAR, anim: "slide: @10fps", outputDir: dir, name: "bar" }));
  // Out and back: pictures 2 to 5 come again.
  assert.deepEqual([answer.data.animations, answer.data.frames], [{ slide: 10 }, 6]);
  const include = fs.readFileSync(path.join(dir, "bar.inc"), "utf8");
  assert.match(include, /bar_anim_slide = 0/);
  assert.match(include, /bar_len:\n {4}\.byte 10/);
  assert.equal(fs.statSync(path.join(dir, "bar.bin")).size, 6 * 64);
  assembleSource(`*=$3000\n${include}`);
  // Pictures 1 and 3 of the sheet: the bar at x 0 and at x 8.
  const sheet = await indexed(answer.result);
  // The saved sheet: 8 pictures in a row, each with 2 pixels around it and a line, three times enlarged.
  const red = (picture, x) => sheet.data[((2 + 5) * 3 * sheet.width + (picture * (24 + 5) + 2 + x) * 3) * 4];
  assert.deepEqual([red(0, 1), red(1, 1) === 255, red(2, 9)], [255, false, 255]);
});

test("[A:TOOL-999y] an animated figure has one colour per sprite in all pictures, also over several sprites and in multicolor", { timeout: 600_000 }, async () => {
  const blink = svg('<rect width="48" height="42" fill="#ffffff"><animate attributeName="fill" values="#ffffff;#ffffff;#68372b" calcMode="discrete" dur="1s"/></rect>', "0 0 48 42");
  const big = ok(await run("convert_sprites", { svg: blink, anim: "@3fps", cellWidth: 48, cellHeight: 42 }));
  assert.equal(big.data.spritesPerFrame, 4);
  assert.deepEqual([...new Set(big.data.colors)], [1]);
  const multi = ok(await run("convert_sprites", { svg: svg('<circle cx="12" cy="10" r="3" fill="#ffffff"><animate attributeName="r" values="3;9;3" dur="1s"/></circle>'), mode: "multicolor", anim: "@4fps" }));
  assert.deepEqual([multi.data.frames, multi.data.warnings], [3, undefined]);
});

test("[A:TOOL-999y] 50 pictures cost one call of the same size and little processor time", { timeout: 600_000 }, async () => {
  const spin = svg('<path d="M12 1L19 18L12 14L5 18Z" fill="#ffffff"><animateTransform attributeName="transform" type="rotate" from="0 12 10.5" to="360 12 10.5" dur="1s" repeatCount="indefinite"/></path>');
  ok(await run("convert_sprites", { svg: spin }));
  const before = process.cpuUsage();
  const answer = ok(await run("convert_sprites", { svg: spin, anim: "@50fps" }));
  const used = process.cpuUsage(before);
  assert.equal(answer.data.animations.move, 50);
  assert.ok((used.user + used.system) / 1000 < 8000, `${(used.user + used.system) / 1000} ms`);
});

test("[A:TOOL-999y] convert_tiles animates characters, also when a picture leaves one empty", { timeout: 600_000 }, async () => {
  const dir = out();
  // The dot moves from the left character to the right one, so each is empty in one picture.
  const dot = svg('<rect x="2" y="2" width="4" height="4" fill="#ffffff"><animate attributeName="x" values="2;10" calcMode="discrete" dur="1s"/></rect>', "0 0 16 8");
  const answer = ok(await run("convert_tiles", { svg: dot, anim: "@2fps", tileWidth: 16, outputDir: dir, name: "dot" }));
  assert.deepEqual([answer.data.tiles, answer.data.animatedChars, answer.data.warnings], [1, 2, undefined]);
  assert.deepEqual([...fs.readFileSync(path.join(dir, "dot.col"))], [1, 1]);
  assembleSource(`*=$2000\n${fs.readFileSync(path.join(dir, "dot.inc"), "utf8")}`);
});

test("[A:TOOL-999y] anim needs an animated svg or named pictures, and a still picture says that it does not play one", { timeout: 600_000 }, async () => {
  for (const [args, pattern] of [
    [{ pixels: "1", anim: "@5fps" }, /anim takes "walk: a b c @10fps" with the names of pictures/],
    [{ svg: svg('<rect width="1" height="1"/>'), anim: "@5fps" }, /no animation element/],
    [{ svg: '<svg><rect><animate attributeName="x" to="1" dur="1s"/></rect></svg>' }, /needs viewBox/],
  ]) {
    const answer = await run("convert_sprites", args);
    assert.equal(answer.result.isError, true);
    assert.match(answer.text, pattern);
  }
  const still = ok(await run("render_bitmap", { svg: svg('<rect width="9" height="9"><animate attributeName="x" to="9" dur="1s"/></rect>'), display: false }));
  assert.match(JSON.stringify(still.result), /<animate> \(a still picture; convert_sprites and convert_tiles play it\)/);
});

test("[A:TOOL-999y] the call of the drawing reference makes ten pictures of a bouncing ball", { timeout: 600_000 }, async () => {
  const skill = fs.readFileSync("data/graphics/drawing.md", "utf8");
  const call = /anim:"bounce: @10fps", svg:"(<svg[^"]*<\/svg>)"/.exec(skill)[1];
  const answer = ok(await run("convert_sprites", { svg: call, anim: "bounce: @10fps" }));
  assert.deepEqual([answer.data.animations, answer.data.warnings], [{ bounce: 10 }, undefined]);
});
