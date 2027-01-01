// PETSCII drawings by their characters, and PETSCII animation: first screen, the cells that change per step, and the
// routine that writes them. The expected screens are composed here, not read from the implementation.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { parseCharSheet } from "../src/assets/petsciiAnimation.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "petanim-"));

async function run(args) {
  const quiet = () => {};
  const result = await toolRegistry.invoke("c64_graphics", { op: "render_petscii_art", dryRun: true, ...args }, {
    client: {}, rag: {}, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  }).catch((error) => unknownErrorResult(error));
  const text = toCallToolResult(result).content[0].text;
  return { result, text, data: result.isError ? undefined : result.structuredContent.data, image: result.content.find((e) => e.type === "image") };
}
const ok = (answer) => { assert.notEqual(answer.result.isError, true, answer.text); return answer; };
const refused = (answer, pattern) => { assert.equal(answer.result.isError, true, answer.text); assert.match(answer.text, pattern); };

const cell = (screen, x, y) => [screen.codes[y * 40 + x], screen.colors[y * 40 + x]];

test("characters are the C64's own: letters, blocks, lines and card suits, with colours for a row, a column or a character", () => {
  const { screens } = parseCharSheet("color 5\ncolor ♥=2\nat 0,0\nab │♥█▌▀▗ |7\n/\\_ ♥x |12...3\n", { });
  const [screen] = screens;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((x) => screen.codes[x]), [1, 2, 32, 93, 83, 160, 97, 98 + 128, 108]);
  assert.deepEqual(cell(screen, 0, 0), [1, 7]);
  assert.deepEqual([0, 1, 2, 4, 5].map((x) => cell(screen, x, 1)), [[47, 1], [77, 2], [100, 5], [83, 2], [24, 3]]);
  assert.deepEqual(cell(parseCharSheet("A", {}).screens[0], 19, 12), [1, 1]);
});

test("a later frame names only its changed rows or cells, and an object can move", () => {
  const sheet = parseCharSheet("at 10,5\na:\nAB\nCD\nb = a:\n2: XY |2\nc = b:\n1,2: Z\nanim w: a b c @6\nanim go: a right 2 x3 once", {});
  const [a, b, c, ...moved] = sheet.screens;
  const row = (screen, y) => [10, 11].map((x) => screen.codes[y * 40 + x]);
  assert.deepEqual([row(a, 5), row(a, 6), row(b, 6), row(c, 5), row(c, 6)], [[1, 2], [3, 4], [24, 25], [1, 26], [24, 25]]);
  assert.deepEqual(sheet.animations.map((x) => [x.name, x.mode, x.frames.length]), [["w", "loop", 3], ["go", "once", 3]]);
  assert.equal(sheet.animations[1].frames.length, 3);
  assert.equal(moved.length, 2);
  assert.deepEqual([moved[0].codes[5 * 40 + 12], moved[1].codes[5 * 40 + 14], moved[1].codes[5 * 40 + 10]], [1, 1, 32]);
});

test("a line of text in capitals that ends with a colon is text, unless an animation or a copy names it", () => {
  const { screens } = parseCharSheet("at 0,0\na:\nSCORE:\n12\nb:\nSCORE:\n13\nanim w: a b", {});
  assert.equal(screens.length, 2);
  assert.deepEqual([...screens[1].codes.slice(0, 6)], [19, 3, 15, 18, 5, 58]);
  assert.deepEqual([...screens[1].codes.slice(40, 42)], [49, 51]);
  assert.equal(parseCharSheet("A:\nX\nB:\nY\nanim w: A B", {}).screens.length, 2);
  assert.equal(parseCharSheet("A:\nX\nB = A:\n1: Y\nanim w: B", {}).screens.length, 2);
});

test("text that is no PETSCII is refused with its line and column", () => {
  assert.throws(() => parseCharSheet("ab\nc€", {}), /line 2, column 2.*€/);
  assert.throws(() => parseCharSheet("a".repeat(41), {}), /40 columns/);
  assert.throws(() => parseCharSheet("a:\nx\nb = q:\nanim w: a b", {}), /no frame "q"/);
  assert.throws(() => parseCharSheet("a:\nx\nanim w: a q", {}), /no frame "q"/);
});

test("[A:TOOL-999v] render_petscii_art takes the characters themselves for a still screen", { timeout: 600_000 }, async () => {
  const out = dir();
  const answer = ok(await run({ chars: "color 7\nSCORE: 100", outputPath: path.join(out, "s.bin") }));
  const bytes = fs.readFileSync(path.join(out, "s.bin"));
  assert.equal(bytes.length, 2000);
  assert.ok([...bytes.subarray(0, 1000)].join().includes("19,3,15,18,5,58,32,49,48,48"));
  assert.ok(answer.image);
  refused(await run({ chars: "a", pixels: "1" }), /exactly one/);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999v] a PETSCII animation gives the first screen, the changed cells per step and a routine, as .prg, include and data", { timeout: 600_000 }, async () => {
  const out = dir();
  const chars = "at 3,2\na:\n●\n╱│╲ |2\nb = a:\n2: ╱│ |2\nanim w: a b @6";
  const answer = ok(await run({ chars, outputPath: path.join(out, "man.prg") }));
  assert.deepEqual([answer.data.steps, answer.data.pictures, answer.data.cellsPerStep], [2, 2, [1, 1]]);
  assert.deepEqual([answer.data.largestStep.cells, answer.data.fitsBlank, answer.data.tearFree], [1, { pal: true, ntsc: true }, { pal: true, ntsc: true }]);
  assert.ok(answer.data.largestStep.cycles < 300, answer.text);
  assert.ok(answer.image);
  assert.equal(fs.readFileSync(path.join(out, "man.bin")).length, 4000);
  assert.deepEqual([...fs.readFileSync(path.join(out, "man.prg")).subarray(0, 2)], [1, 8]);
  const include = fs.readFileSync(path.join(out, "man.inc"), "utf8");
  for (const label of ["man_init", "man_animate", "man_reset", "man_anim_w = 0"]) assert.ok(include.includes(label), label);
  fs.rmSync(out, { recursive: true, force: true });
});

test("[A:TOOL-999v] a step that does not fit into the blank is reported with what the program can do", { timeout: 600_000 }, async () => {
  const rows = (c) => Array.from({ length: 25 }, () => c.repeat(40)).join("\n");
  const answer = ok(await run({ chars: `a:\n${rows("A")} \nb:\n${rows("B")}\nanim w: a b` }));
  assert.equal(answer.data.largestStep.cells, 1000);
  assert.deepEqual(answer.data.fitsBlank, { pal: true, ntsc: false });
  assert.match(answer.data.note ?? "", /NTSC/);
});

test("[A:TOOL-999v] drawn frames keep a cell's character between similar frames", { timeout: 600_000 }, async () => {
  // Grey on dark grey: five pixels differ, which on its own would pick another character (a still of it does), and the
  // gain is too small to be worth a change on a moving screen.
  const [a, b] = ["bbbbbbbb\nbbbbbbbb\nbbbbcbbb\nbbbbbcbb\nbbccccbc\nbcbbbcbb\nbbcbcbcc\nbcbbcbbc", "bbbbbbbb\nbbbcbbbb\nbbcbcbbb\nbbbbbcbb\nbbcccccc\nbcbbbcbb\nbccbcbbc\nbcbbcbbc"];
  const still = async (pixels) => ok(await run({ pixels: `a:\n${pixels}\n\nanim w: a`, backgroundColor: 11, outputPath: path.join(out, "s.prg"), overwrite: true })) && fs.readFileSync(path.join(out, "s.bin"))[12 * 40 + 19];
  const out = dir();
  assert.notEqual(await still(a), await still(b));
  const answer = ok(await run({ pixels: `a:\n${a}\n\nb:\n${b}\n\nanim w: a b @6`, backgroundColor: 11 }));
  assert.deepEqual(answer.data.cellsPerStep, [0, 0]);
  fs.rmSync(out, { recursive: true, force: true });
});
