// render_bitmap with SVG source: what reaches the screen data, what the answer holds, and what hostile drawings cannot do.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModule } from "../src/tools/graphics.js";
import { displayedPixels, VIC_PALETTE } from "../src/vicBitmap.js";
import { rasteriseSvg } from "../src/svgPicture.js";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const hex = (index) => `#${VIC_PALETTE[index].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const drawing = (body, root = 'viewBox="0 0 320 200"') => `<svg ${NS} ${root}>${body}</svg>`;
const box = (index, x, y, w, h, more = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${hex(index)}" ${more}/>`;

async function render(args) {
  const shown = [];
  const quiet = () => {};
  const result = await graphicsModule.invoke("render_bitmap", { display: false, ...args }, {
    client: { async displayBitmap(prepared) { shown.push(prepared); return { success: true, details: {} }; } },
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    platform: { id: "vice" },
  });
  const image = result.content.find((entry) => entry.type === "image");
  let screen;
  if (image) {
    assert.equal(image.mimeType, "image/png");
    const png = await Jimp.fromBuffer(Buffer.from(image.data, "base64"));
    assert.deepEqual([png.bitmap.width, png.bitmap.height], [320, 200]);
    const indexOf = new Map(VIC_PALETTE.map((rgb, i) => [rgb.join(), i]));
    screen = Uint8Array.from({ length: 64000 }, (_, p) => indexOf.get([...png.bitmap.data.subarray(p * 4, p * 4 + 3)].join()));
  }
  const data = result.isError ? undefined : result.structuredContent.data;
  return { result, data, screen, image, shown, at: (x, y) => screen[y * 320 + x], text: result.content[0].text };
}
const warned = (data, pattern) => assert.ok((data.warnings ?? []).some((w) => pattern.test(w)), JSON.stringify(data.warnings));
const refused = (run, pattern) => { assert.equal(run.result.isError, true, run.text); assert.match(run.text, pattern); };
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "svg-picture-"));

test("[A:TOOL-999i] render_bitmap draws inline SVG and returns a preview of the converted data", async () => {
  const run = await render({ svg: drawing(box(2, 16, 16, 32, 24) + box(5, 200, 100, 64, 64)), display: true, format: "hires" });
  assert.equal(run.shown.length, 1);
  assert.deepEqual(run.screen, displayedPixels(run.shown[0]));
  assert.deepEqual([run.at(16, 16), run.at(47, 39), run.at(48, 16), run.at(231, 131), run.at(0, 0)], [2, 2, 0, 5, 0]);
  assert.equal(run.data.meanError, 0);
  assert.equal(run.data.warnings, undefined, run.text);
});

test("[A:TOOL-999i] render_bitmap takes an .svg file, and preview false or a pixel image gives no picture in the answer", async () => {
  const dir = folder();
  try {
    const file = path.join(dir, "a.svg");
    fs.writeFileSync(file, `<?xml version="1.0"?>\n<!-- a comment -->\n${drawing(box(7, 0, 0, 160, 200))}`);
    const fromFile = await render({ imagePath: file });
    assert.deepEqual([fromFile.at(159, 100), fromFile.at(160, 100)], [7, 0]);
    assert.equal((await render({ imagePath: file, preview: false, outputPath: path.join(dir, "a.prg") })).image, undefined);
    const png = path.join(dir, "a.png");
    await new Jimp({ width: 320, height: 200, color: 0xffffffff }).write(png);
    const pixels = await render({ imagePath: png, outputPath: path.join(dir, "b.prg") });
    assert.equal(pixels.image, undefined, pixels.text);
    assert.equal(pixels.result.content.length, 1);
    assert.equal((await render({ imagePath: png, preview: true })).at(100, 100), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("render_bitmap needs exactly one of svg and imagePath", async () => {
  refused(await render({}), /imagePath.*svg|svg.*imagePath/);
  refused(await render({ imagePath: "a.png", svg: drawing("") }), /exactly one|only one/i);
});

test("malformed XML and another root element are refused with the reason", async () => {
  refused(await render({ svg: `<svg ${NS}><rect</svg>` }), /SVG.*1:\d+/s);
  refused(await render({ svg: "<html><body/></html>" }), /root element.*html/i);
  refused(await render({ svg: "a red circle" }), /SVG/);
});

test("SVG without a size is taken as 320x200, and a missing xmlns does not matter", async () => {
  const run = await render({ svg: `<svg>${box(2, 0, 0, 160, 100)}</svg>` });
  assert.deepEqual([run.at(159, 99), run.at(160, 99), run.at(159, 100)], [2, 0, 0]);
  warned(run.data, /no viewBox.*320x200/i);
});

test("[A:TOOL-999i] the drawing keeps its aspect ratio unless preserveAspect is false", async () => {
  for (const root of ['viewBox="0 0 100 100"', 'width="100" height="100"', 'width="2in" height="2in" viewBox="0 0 100 100"']) {
    const svg = drawing(box(5, 0, 0, 100, 100), root);
    const root2in = root.startsWith('width="100"');
    const kept = await render({ svg });
    assert.deepEqual([kept.at(59, 100), kept.at(60, 100), kept.at(259, 100), kept.at(260, 100)], [0, 5, 5, 0], `${root} ${root2in}`);
    assert.equal((await render({ svg, preserveAspect: false })).at(0, 100), 5, root);
  }
});

test("sizes that are zero, negative or not numbers are refused; huge ones cost no memory", async () => {
  for (const root of ['width="0" height="10"', 'width="10" height="-1"', 'width="abc" height="10"', 'viewBox="0 0 0 0"', 'viewBox="0 0 a 1"']) {
    refused(await render({ svg: drawing(box(2, 0, 0, 1, 1), root) }), /width|height|viewBox/);
  }
  const huge = await render({ svg: drawing(box(2, 0, 0, "100%", "100%"), 'width="1e30" height="1e30"') });
  assert.equal(huge.at(160, 100), 2, huge.text);
  refused(await render({ svg: drawing("", 'viewBox="0 0 100000000 1"') }), /viewBox|aspect/i);
});

test("a source that is too large, declares entities or expands without end is refused", async () => {
  refused(await render({ svg: drawing(`<desc>${"x".repeat(1024 * 1024)}</desc>`) }), /1048576 bytes|1 MiB/);
  refused(await render({ svg: `<!DOCTYPE svg [<!ENTITY a "aaaa">]>${drawing("<desc>&a;</desc>")}` }), /ENTITY/);
  let uses = '<g id="a0"><rect width="1" height="1"/></g>';
  for (let i = 1; i < 9; i += 1) uses += `<g id="a${i}">${`<use href="#a${i - 1}"/>`.repeat(10)}</g>`;
  refused(await render({ svg: drawing(`<defs>${uses}</defs><use href="#a8"/>`) }), /nodes limit/);
  await assert.rejects(rasteriseSvg(drawing(box(2, 0, 0, 10, 10)), { background: [0, 0, 0], preserveAspect: true, timeoutMs: 1 }), /longer than 1 ms/);
});

test("[A:TOOL-999j] text is drawn in the C64 font", async () => {
  const run = await render({ svg: drawing(`<text x="8" y="16" font-size="8" fill="${hex(1)}">I&amp;</text><text x="160" y="80" font-size="16" text-anchor="middle" fill="${hex(7)}">ii</text>`), format: "hires" });
  const cell = (x0, y0, size) => Array.from({ length: 8 }, (_, y) => Array.from({ length: 8 }, (__, x) => (run.at(x0 + x * size, y0 + y * size) ? "#" : ".")).join(""));
  // The character ROM's I, whose last row is empty: the baseline is at the bottom of the 8x8 cell.
  assert.deepEqual(cell(8, 8, 1), ["..####..", "...##...", "...##...", "...##...", "...##...", "...##...", "..####..", "........"]);
  assert.ok(cell(16, 8, 1).join("").includes("#"), "the & of &amp; is drawn");
  assert.deepEqual(cell(144, 64, 2), cell(8, 8, 1));
  assert.deepEqual(cell(160, 64, 2), cell(8, 8, 1));
});

test("text that the font cannot draw is reported", async () => {
  const run = await render({ svg: drawing('<text x="1" y="20"><tspan>a</tspan></text><text x="1" y="40">\u00e9</text>') });
  warned(run.data, /tspan/);
  warned(run.data, /\u00e9/);
});

test("[A:TOOL-999j] external references are neither read nor fetched, and are reported", async () => {
  const dir = folder();
  const requests = [];
  const server = http.createServer((request, response) => { requests.push(request.url); response.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const white = path.join(dir, "white.png");
    await new Jimp({ width: 320, height: 200, color: 0xffffffff }).write(white);
    const url = `http://127.0.0.1:${server.address().port}`;
    const image = (href) => `<image ${href} width="320" height="200"/>`;
    const run = await render({ svg: drawing(image(`href="file://${white}"`) + image(`xlink:href="${white}" xmlns:xlink="http://www.w3.org/1999/xlink"`)
      + image(`href="&#104;${url.slice(1)}/a.png"`) + `<style>@import url(${url}/b.css); rect { fill: url(${url}/c.svg#p) }</style>`) });
    assert.ok(run.screen.every((value) => value === 0), "nothing from outside is drawn");
    warned(run.data, /external.*not loaded/i);
    warned(run.data, /white\.png/);
    assert.deepEqual(requests, []);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an embedded data image is drawn; one that declares a huge size is not decoded", async () => {
  const png = (await new Jimp({ width: 4, height: 4, color: 0xffffffff }).getBuffer("image/png"));
  const href = (buffer) => `<image href="data:image/png;base64,${buffer.toString("base64")}" width="320" height="200" preserveAspectRatio="none"/>`;
  assert.equal((await render({ svg: drawing(href(png)) })).at(160, 100), 1);
  const bomb = Buffer.from(png);
  bomb.writeUInt32BE(60000, 16);
  bomb.writeUInt32BE(60000, 20);
  refused(await render({ svg: drawing(href(bomb)) }), /60000/);
});

test("an empty or fully transparent drawing is shown as background, with a warning", async () => {
  for (const body of ["", box(2, 0, 0, 320, 200, 'opacity="0"')]) {
    const run = await render({ svg: drawing(body), backgroundColor: 6 });
    assert.ok(run.screen.every((value) => value === 6), run.text);
    warned(run.data, /nothing was drawn|empty/i);
  }
});

test("what the drawing leaves transparent gets backgroundColor, and half transparency blends with it", async () => {
  const run = await render({ svg: drawing(box(1, 0, 0, 160, 200, 'fill-opacity="0.5"')), backgroundColor: 0, dither: "none" });
  assert.equal(run.at(300, 100), 0);
  assert.ok([11, 12].includes(run.at(80, 100)), `half white on black is a grey, got ${run.at(80, 100)}`);
});

test("scripts do not run and are reported", async () => {
  const run = await render({ svg: drawing(`<script>throw new Error("ran")</script>${box(2, 0, 0, 320, 200)}`) });
  assert.equal(run.at(100, 100), 2, run.text);
  warned(run.data, /script/);
});
