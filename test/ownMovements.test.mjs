// Movements of the caller's own markup, and three calls that were refused: "walk@8fps", a name without outputDir, outputPath.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import * as motions from "../src/assets/pictureMotion.js";

const { MOTION_NAMES } = motions;
const quiet = () => {};
async function run(op, args) {
  const result = await toolRegistry.invoke("c64_graphics", { op, ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  return { text: result.isError ? result.content[0].text : toCallToolResult(result).content[0].text, error: result.isError === true, data: result.structuredContent?.data, png: result.content.find((entry) => entry.type === "image") };
}
const ok = (answer) => { assert.equal(answer.error, false, answer.text); return answer; };
async function inDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-"));
  try { return await body(dir); } finally { fs.rmSync(dir, { recursive: true }); }
}
/** The sprites of a call, each as 21 rows of 24 or 12 pixels. */
const sprites = (args) => inDir(async (dir) => {
  const { data } = ok(await run("convert_sprites", { ...args, outputDir: dir, name: "x" }));
  const bytes = fs.readFileSync(path.join(dir, "x.bin")), step = data.mode === "multicolor" ? 2 : 1;
  const pictures = Array.from({ length: bytes.length / 64 }, (_, n) => Array.from({ length: 21 }, (__, y) =>
    Array.from({ length: 24 / step }, (___, x) => (bytes[n * 64 + y * 3 + ((x * step) >> 3)] >> (8 - step - ((x * step) & 7))) & (step === 2 ? 3 : 1))));
  return { data, pictures, inc: fs.readFileSync(path.join(dir, "x.inc"), "utf8") };
});
const box = (rows) => {
  const ys = rows.flatMap((row, y) => (row.some(Boolean) ? [y] : [])), xs = rows.flatMap((row) => row.flatMap((value, x) => (value ? [x] : [])));
  return [Math.min(...xs), ys[0], Math.max(...xs), ys.at(-1)];
};
/** Pieces of a picture that hang together, also by a corner. */
function pieces(rows) {
  const left = new Set(rows.flatMap((row, y) => row.flatMap((value, x) => (value ? [`${x},${y}`] : []))));
  let count = 0;
  while (left.size) {
    count += 1;
    const queue = [left.values().next().value];
    left.delete(queue[0]);
    while (queue.length) {
      const [x, y] = queue.pop().split(",").map(Number);
      for (let j = -1; j <= 1; j += 1) for (let i = -1; i <= 1; i += 1) if (left.delete(`${x + i},${y + j}`)) queue.push(`${x + i},${y + j}`);
    }
  }
  return count;
}

const svg = (body, view = "0 0 24 21", root = "") => `<svg viewBox="${view}"${root}>${body}</svg>`;
const MAN = '<circle cx="12" cy="4" r="3" fill="#a"/><path d="M12 7v7M12 14l-3 7M12 14l3 7M8 10h8" stroke="#1" stroke-width="2" fill="none"/>';
const HORSE = '<g fill="#8"><rect x="5" y="7" width="13" height="6"/><rect x="16" y="2" width="5" height="6"/><rect x="5" y="12" width="2" height="8"/><rect x="8" y="12" width="2" height="8"/><rect x="13" y="12" width="2" height="8"/><rect x="16" y="12" width="2" height="8"/></g>';

test("[A:TOOL-997e] own markup walks in both directions in one call, in one set of colours, and no limb tears off", async () => {
  for (const figure of [MAN, HORSE]) {
    const { data, pictures, inc } = await sprites({ svg: svg(figure), anim: "walk: walk @8fps; left: walk flip" });
    assert.deepEqual(data.animations, { walk: 4, left: 4 });
    assert.match(inc, /x_anim_left = 1/);
    assert.equal(new Set(data.colors).size, 1);
    assert.equal(new Set(pictures.slice(0, 4).map(String)).size, 4, "four different steps");
    for (let i = 0; i < 4; i += 1) {
      assert.equal(pieces(pictures[i]), 1, `step ${i + 1}`);
      // The mirrored steps of a figure that is its own mirror image are stored once.
      if (figure === HORSE) assert.deepEqual(pictures[4 + i], pictures[i].map((row) => [...row].reverse()));
    }
  }
});

test("[A:TOOL-997e] thin legs stay whole between two columns, and a gap between legs does not cut them off", async () => {
  const spider = '<circle cx="12" cy="9" r="5" fill="#2"/><path d="M8 9L3 6 2 20M9 12L7 20M16 9l5-3 1 14M15 12l2 8" stroke="#a" stroke-width="1.6" fill="none"/>';
  const front = '<circle cx="12" cy="4" r="3" fill="#a"/><path d="M12 7v7M8 10h8" stroke="#6" stroke-width="4"/><path d="M11 13l-2 8M13 13l2 8" stroke="#1" stroke-width="2"/>';
  for (const figure of [spider, front]) {
    const { pictures } = await sprites({ svg: svg(figure), anim: "walk @16fps" });
    assert.deepEqual(pictures.map(pieces), pictures.map(() => 1));
  }
});

test("[A:TOOL-997e] every movement moves own markup; a higher rate gives more steps", async () => {
  for (const name of MOTION_NAMES) {
    const { data } = ok(await run("convert_sprites", { svg: svg(HORSE), anim: `go: ${name} @8fps` }));
    assert.equal(data.animations.go, 4, name);
  }
  assert.equal(ok(await run("convert_sprites", { svg: svg(HORSE), anim: "run @16fps" })).data.animations.run, 8);
});

test("[A:TOOL-997e] a figure keeps the size and place that the caller drew unless a step would be cut off", async () => {
  const still = await sprites({ svg: svg('<rect x="8" y="9" width="6" height="6" fill="#7"/>') });
  const { pictures } = await sprites({ svg: svg('<rect x="8" y="9" width="6" height="6" fill="#7"/>'), anim: "bob" });
  assert.deepEqual(box(pictures[0]), box(still.pictures[0]));
  // A square of the whole height, turned by an eighth: smaller, and with all four corners.
  const samples = (size) => { const data = new Uint8Array(size * size * 4); data.fill(255); return { width: size, height: size, data }; };
  const [, turned] = motions.movedSamples(samples(128), "spin", 2, { width: 64, height: 64, samples: 8 });
  const at = (x, y) => turned.data[(y * 64 + x) * 4 + 3];
  assert.ok(at(32, 32) && !at(0, 0));
  for (const motion of MOTION_NAMES) {
    const steps = motions.movedSamples(samples(128), motion, 8, { width: 64, height: 64, samples: 8 });
    for (const { data } of steps) {
      // No holes: every empty sample is connected with the border, here of a frame of one sample around the cell.
      const rows = Array.from({ length: 66 }, (_, y) => Array.from({ length: 66 }, (__, x) => (x && y && x < 65 && y < 65 && data[((y - 1) * 64 + x - 1) * 4 + 3] ? 0 : 1)));
      assert.equal(pieces(rows), 1, motion);
    }
    // A turn that cuts nothing off keeps the area.
    const areas = steps.map(({ data }) => data.filter((value, i) => i % 4 === 3 && value).length);
    if (motion === "spin") assert.ok(Math.min(...areas) > 0.97 * Math.max(...areas), areas.join());
  }
});

test("[A:TOOL-997f] own markup moves in a list beside names, and each cell of a sheet moves by itself", async () => {
  const list = ok(await run("convert_sprites", { svg: `camel, ${svg(HORSE)}`, anim: "walk: walk @8fps; left: walk flip" }));
  assert.deepEqual(list.data.animations, { camelWalk: 4, drawingWalk: 4, camelLeft: 4, drawingLeft: 4 });
  const two = '<rect x="6" y="6" width="9" height="9" fill="#7"/><circle cx="36" cy="10" r="6" fill="#2"/>';
  const sheet = await sprites({ svg: svg(two, "0 0 48 21"), anim: "hop: hop" });
  assert.deepEqual(sheet.data.animations, { cell1Hop: 4, cell2Hop: 4 });
  assert.ok(sheet.pictures.every((picture) => pieces(picture) === 1));
  // The attributes and the origin of the root element hold in every cell.
  const moved = await sprites({ svg: svg('<rect x="106" y="6" width="9" height="9"/><circle cx="136" cy="10" r="6"/>', "100 0 48 21", ' fill="#7"'), anim: "hop: hop", mode: "hires" });
  assert.ok(moved.pictures.length >= 6 && moved.pictures.every((picture) => pieces(picture) === 1));
  const scene = svg('<rect x="0" y="19" width="24" height="2" fill="#9"/><use href="ghost" x="4" y="0" width="16" height="18"/>');
  const ghost = await sprites({ svg: scene, anim: "bob", mode: "hires" });
  assert.equal(ghost.data.animations.bob, 4);
  for (const picture of ghost.pictures) assert.ok(picture[20].every(Boolean), "own shapes beside a named picture stand still");
});

test("[A:TOOL-997f] own markup moves as a tile of its viewBox size", async () => {
  const { data } = ok(await run("convert_tiles", { svg: svg('<rect x="1" y="1" width="2" height="15" fill="#9"/><rect x="3" y="3" width="11" height="6" fill="#2"/>', "0 0 16 16"), anim: "wave@8fps" }));
  assert.deepEqual([data.tiles, data.tileWidth, data.tileHeight], [1, 16, 16]);
  assert.ok(data.animatedChars > 0 && data.sharedColors);
});

test("walk@8fps needs no space, and a lone name says what to write", async () => {
  for (const args of [{ svg: "dog" }, { svg: svg(HORSE) }]) {
    assert.equal(ok(await run("convert_sprites", { ...args, anim: "go: walk@16fps" })).data.animations.go, 8);
    const { error, text } = await run("convert_sprites", { ...args, anim: "go" });
    assert.ok(error && text.includes('"go: walk @8fps"'), text);
  }
  assert.equal(ok(await run("convert_sprites", { svg: svg('<rect width="9" height="9"/><rect x="24" width="5" height="9"/>', "0 0 48 21"), anim: "x: 1 2@8fps" })).data.animations.x, 2);
});

test("[A:TOOL-997h] a name without outputDir draws the preview and says that nothing was saved", async () => {
  for (const [op, args] of [["convert_sprites", { svg: "owl" }], ["convert_tiles", { svg: "owl" }], ["convert_font", { svg: "key" }], ["render_sprite", { svg: "owl" }]]) {
    const { text, png } = ok(await run(op, { ...args, name: "pic" }));
    assert.match(text, /nothing was saved; outputDir/, op);
    assert.ok(png, op);
  }
  assert.ok((await run("convert_sprites", { svg: "owl", name: "pic", preview: false })).error);
});

test("[A:TOOL-997h] outputPath gives the folder and the name of the files", () => inDir(async (dir) => {
  const art = path.join(dir, "art");
  for (const [op, end] of [["convert_sprites", "png"], ["convert_tiles", "inc"], ["convert_font", "bin"], ["render_sprite", "asm"]]) {
    ok(await run(op, { svg: "key", outputPath: path.join(art, `${op}1.${end}`) }));
    assert.ok(fs.existsSync(path.join(art, `${op}1.inc`)), op);
  }
  const at = (more) => run("convert_sprites", { svg: "key", outputPath: path.join(art, "key.png"), ...more });
  ok(await at({ outputDir: `${art}/`, name: "key" }));
  assert.match((await at({ name: "lock" })).text, /outputPath/);
  assert.match((await at({ outputDir: dir })).text, /outputPath/);
  assert.match((await at({ outputPath: path.join(art, "key.txt") })).text, /outputPath/);
  assert.deepEqual(fs.readdirSync(dir), ["art"]);
}));
