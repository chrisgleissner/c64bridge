// A model that draws what the server has finished spends far more than one that names it: each place that it reads leads to the names.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const quiet = () => {};
const context = { client: {}, rag: { retrieve: async () => [] }, logger: { debug: quiet, info: quiet, warn: quiet, error: quiet }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
const call = async (tool, args) => (await toolRegistry.invoke(tool, args, context).catch((error) => unknownErrorResult(error))).content[0].text.replaceAll('\\"', '"');
const files = () => ({ outputDir: fs.mkdtempSync(path.join(os.tmpdir(), "names-")), name: "x" });
const busy = (name) => `${name}:\n${Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (_, x) => ((x * 5 + y * 3) % 16).toString(16)).join("")).join("\n")}\n`;

test("[A:TOOL-997g] the first question about making sprites or tiles is answered with the calls by name, the next one with a search", async () => {
  const first = await call("c64_rag", { op: "docs", q: "C64 Bridge graphics convert_sprites svg output 64tass include PNG multicolor sprite animation" });
  assert.match(first, /draw:"snail, angry dragon/);
  assert.ok(first.length < 1900, `${first.length} characters`);
  assert.match(await call("c64_rag", { op: "docs", q: "draw a sprite with convert_sprites" }), /Nothing found/);
  assert.match(await call("c64_rag", { op: "docs", q: "sprite multiplexer raster" }), /Nothing found/);
});

test("[A:TOOL-997g] a drawing that lost colours, of things that the server has, is answered with the call by name", async () => {
  const text = await call("c64_graphics", { op: "convert_tiles", mode: "multicolor", tileWidth: 16, tileHeight: 16, pixels: `${busy("grass")}\n${busy("gravel_path")}\n${busy("zorblax")}`, ...files() });
  assert.match(text, /finished": ?".*draw:"grass, gravel path"/);
  assert.doesNotMatch(text, /zorblax"/);
  const sprites = await call("c64_graphics", { op: "convert_sprites", mode: "multicolor", ...files(),
    svg: "<svg viewBox='0 0 24 21'><!-- carrot --><g id='egg'><rect width='8' height='21' fill='#2'/><rect x='8' width='4' height='21' fill='#5'/><rect x='12' width='4' height='21' fill='#6'/><rect x='16' width='4' height='21' fill='#7'/><rect x='20' width='4' height='21' fill='#8'/></g></svg>" });
  assert.match(sprites, /finished": ?".*draw:"carrot, egg"/);
  const clean = await call("c64_graphics", { op: "convert_tiles", tileWidth: 8, tileHeight: 8, pixels: "grass:\n55555555\n", ...files() });
  assert.doesNotMatch(clean, /finished"/);
});

test("[A:TOOL-997g] the words of a request are names, and a picture that may be another thing is reported", async () => {
  const tiles = await call("c64_graphics", { op: "convert_tiles", svg: "grass, a gravel path, hedge, pond with moving water, wooden fence, sunflower, brick wall", ...files() });
  assert.match(tiles, /"?tiles"?:\s*7/);
  assert.match(tiles, /animatedChars/);
  assert.match(await call("c64_graphics", { op: "convert_sprites", svg: "carrot, water mill", ...files() }), /"water mill" is drawn as a plain mill/);
  assert.match(await call("c64_graphics", { op: "convert_sprites", svg: "wheel", anim: "go: roll @8fps", ...files() }), /go_|anim_go/);
});

test("[A:TOOL-997g] a claw opens and closes by name, and a name with a hyphen names the files with an underscore", async () => {
  const out = files();
  const text = await call("c64_graphics", { op: "convert_sprites", svg: "claw", anim: "go: grab @8fps", ...out, name: "crane-claw 2" });
  assert.match(text, /crane_claw_2\.inc/);
  assert.match(text, /"go":4/);
  assert.match(await call("c64_graphics", { op: "convert_sprites", svg: "claw", ...out, name: "../claw" }), /name must start with a letter/);
});

test("[A:TOOL-997g] a phrase is read by its subject, words about the format name nothing, and several drawings make one list", async () => {
  const phrase = await call("c64_graphics", { op: "convert_sprites", svg: "catapult with throwing arm, multicolor sprite 24x21, gate that opens" });
  assert.match(phrase, /"sprites":2/);
  assert.match(phrase, /catapult is drawn without \\?"with throwing arm/);
  assert.doesNotMatch(phrase, /"missing"/);
  const stream = await call("c64_graphics", { op: "convert_tiles", svg: "grass, stream with moving water" });
  assert.match(stream, /"animatedChars":[1-9]/);
  const square = (color) => `<svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#${color}"/></svg>`;
  assert.match(await call("c64_graphics", { op: "convert_tiles", svg: `${square(2)}, ${square(5)}, grass`, sharedColors: [2, 5] }), /"tiles":3/);
});

test("[A:TOOL-997g] a movement may stand as the name, without a colon after a direction, and an arm throws", async () => {
  for (const anim of ["throw @8fps", "throw: 1-4 @8fps", "right throw @8fps"]) assert.match(await call("c64_graphics", { op: "convert_sprites", svg: "catapult", anim }), /"animations":\{"(?:throw|strike|right)":4\}/, anim);
});

test("[A:TOOL-997g] the name of a sequence may name its picture, and a word for its movement is no version", async () => {
  const text = await call("c64_graphics", { op: "convert_sprites", svg: "running wolf, flapping raven", anim: "wolf right: run @10fps; wolf left: right flip; raven: flap @10fps", ...files() });
  assert.match(text, /wolfRight/);
  assert.match(text, /wolfLeft/);
  assert.match(text, /raven/);
  assert.doesNotMatch(text, /no version|ravenWolf|wolfRaven|wolfWolf/);
  const wolf = await call("c64_graphics", { op: "convert_sprites", svg: "wolf", anim: "right: run @10fps; left: right flip", ...files() });
  const raven = await call("c64_graphics", { op: "convert_sprites", svg: "raven", anim: "flap @10fps", ...files() });
  const count = (answer) => Number(/"?sprites"?:\s*(\d+)/.exec(answer)[1]);
  assert.equal(count(text), count(wolf) + count(raven));
});

test("[A:TOOL-997g] render_sprite with a name leads to the call that draws it", async () => {
  assert.match(await call("c64_graphics", { op: "render_sprite", name: "cow", outputPath: "/tmp/cow.png" }), /convert_sprites.*svg/);
});

test("[A:TOOL-997g] draw takes the names, also with shapes of svg behind them, and words after the subject name nothing", async () => {
  const text = await call("c64_graphics", { op: "convert_sprites", draw: "multicolor viking walking, explosion animation", anim: "viking: walk @8fps; explosion: pulse @10fps", ...files() });
  assert.match(text, /viking/);
  assert.match(text, /explosion/);
  assert.doesNotMatch(text, /missing/);
  const both = await call("c64_graphics", { op: "convert_sprites", draw: "cow, owl", svg: "<svg viewBox='0 0 24 21'><rect width='24' height='21' fill='#2'/></svg>", ...files() });
  assert.match(both, /"?sprites"?:\s*3/);
  assert.match(await call("c64_graphics", { op: "convert_tiles", draw: "grass, brick wall", ...files() }), /"?tiles"?:\s*2/);
});

test("[A:TOOL-997g] a sprite that the caller drew under the name of a finished one is answered with the call for it", async () => {
  const svg = "<svg viewBox='0 0 24 21'><rect width='20' height='15' fill='#2'/></svg>";
  assert.match(await call("c64_graphics", { op: "convert_sprites", svg, ...files(), name: "elephant" }), /finished"?: ?"?.*draw:"elephant"/);
  assert.doesNotMatch(await call("c64_graphics", { op: "convert_sprites", svg, ...files(), name: "zorblax" }), /finished/);
});

test("[A:TOOL-997g] a movement for one picture of a list leaves the others alone, and unlike names are no typing errors", async () => {
  const text = await call("c64_graphics", { op: "convert_sprites", draw: "viking, campfire", anim: "right: walk @8fps; left: right flip; campfire: flicker @12fps", ...files() });
  assert.match(text, /"animations":\{"right":4,"left":4,"campfire":\d\}/);
  assert.match(text, /x_step_object, Y = object 0-7/);
  const unlike = await call("c64_graphics", { op: "convert_sprites", draw: "elephant, unicycle", ...files() });
  assert.match(unlike, /draw:'<svg>\.\.\.unicycle/);
  assert.doesNotMatch(await call("c64_graphics", { op: "convert_sprites", draw: "explosion", anim: "explode: @10fps once", ...files() }), /needs a movement/);
});

test("[A:TOOL-997g] the answer says that the written include file assembles to the written bytes", async () => {
  const text = await call("c64_graphics", { op: "convert_sprites", draw: "viking, campfire", anim: "viking: walk; campfire: flicker", ...files() });
  assert.match(text, /x\.inc was assembled and gives the bytes of x\.bin/);
  assert.match(await call("c64_graphics", { op: "convert_tiles", draw: "grass, animated water, brick wall", ...files() }), /x\.inc was assembled and gives the bytes of x\.chr/);
});

test("[A:TOOL-997g] the sentences around the names of a request are not taken for pictures", async () => {
  const sprites = await call("c64_graphics", { op: "convert_sprites", ...files(),
    draw: "Draw a matching set of four C64 multicolor sprites: snail, owl, flag waving, traffic cone. Each sprite 24x21 pixels, transparent background, crisp pixel art, high contrast, no text. Save the data as an include file." });
  assert.match(sprites, /"?sprites"?:\s*4/);
  assert.doesNotMatch(sprites, /missing"?:/);
  const tiles = await call("c64_graphics", { op: "convert_tiles", ...files(), draw: "Create three tiles: grass, rock, and a brick wall. Arrange them in one row. Limited palette." });
  assert.match(tiles, /"?tiles"?:\s*3/);
  assert.doesNotMatch(tiles, /missing"?:/);
  // What was not read as a name is said, and a single unknown word counts as a name.
  for (const text of ["Draw a matching set", "transparent background", "no text", "Save the data as an include file"]) assert.match(sprites, new RegExp(`ignored.*${text}`), text);
  assert.match(await call("c64_graphics", { op: "convert_sprites", ...files(), draw: "snail, zorblax" }), /no "zorblax"/);
  assert.match(await call("c64_graphics", { op: "convert_sprites", ...files(), draw: "cat, background" }), /no "background"/);
});

test("[A:TOOL-997h] a direction beside a movement, and a picture with only a rate, are understood", async () => {
  const both = await call("c64_graphics", { op: "convert_sprites", ...files(), draw: "skeleton, bat", anim: "skeleton: walk right @8fps; left: right flip; bat: flap @12fps" });
  assert.match(both, /left"?[=:]/);
  assert.doesNotMatch(both, /with a movement of/);
  const flag = await call("c64_graphics", { op: "convert_sprites", ...files(), draw: "trophy, flag", anim: "flag @8fps" });
  assert.match(flag, /"flag":4\b/);
});

test("[A:TOOL-997h] the answer shows the saved sheet in its full size, with the pictures that stand still", async () => {
  const to = files();
  const shown = async (args) => (await toolRegistry.invoke("c64_graphics", { ...args, ...to, overwrite: true }, context)).content.find(({ type }) => type === "image").data;
  const width = (data) => Buffer.from(data, "base64").readUInt32BE(16), height = (data) => Buffer.from(data, "base64").readUInt32BE(20);
  const still = await shown({ op: "convert_sprites", draw: "trophy, snail, flag" });
  assert.ok(width(still) >= 400, `${width(still)}`);
  const moving = await shown({ op: "convert_sprites", draw: "trophy, snail, flag", anim: "flag: wave @8fps" });
  assert.equal(moving, fs.readFileSync(path.join(to.outputDir, "x.png")).toString("base64"));
  assert.ok(height(moving) / width(moving) > 0.4, "a row of the two that stand still, and one of the flag");
  assert.ok(width(await shown({ op: "convert_tiles", draw: "grass, animated water, brick wall" })) >= 400);
});

test("[A:TOOL-997g] help without an operation is a short list that begins with the call by name", async () => {
  const help = await call("c64_graphics", { op: "help" });
  assert.ok(help.length < 3000, `${help.length}`);
  assert.match(help.slice(0, 400), /draw:"snail, angry dragon/);
  assert.match(help, /convert_tiles/);
  assert.match((await call("c64_graphics", { op: "help", name: "convert_sprites" })).slice(0, 400), /draw:"snail, angry dragon/);
});

test("[A:TOOL-999r] sequences whose steps do not fit the table of one byte together are refused", async () => {
  const { sequenceInclude } = await import("../src/assets/playback.ts");
  const long = (name, steps) => ({ name, frames: Array.from({ length: steps }, (_, i) => i), timing: { fps: 10 }, mode: "loop" });
  assert.throws(() => sequenceInclude("x_", [long("a", 100), long("b", 100), long("c", 100)], String), /300 steps together; the limit is 256/);
  assert.ok(sequenceInclude("x_", [long("a", 100), long("b", 100), long("c", 56)], String).length > 0);
});

test("[A:TOOL-999r] the answer says that the step routine returns the sprite pointer, which the include file writes in its table", async () => {
  const to = files();
  assert.match(await call("c64_graphics", { op: "convert_sprites", ...to, draw: "flag", anim: "wave @8fps" }), /jsr x_step gives A = the sprite pointer, for sta \$07f8/);
  assert.match(fs.readFileSync(path.join(to.outputDir, "x.inc"), "utf8"), /x_seq:\n\s+\.byte \(x_sprite\d+ & \$3fff\) \/ 64/);
  assert.match(await call("c64_graphics", { op: "convert_sprites", ...files(), draw: "cat, multicolor sprite 24x21" }), /ignored.*multicolor sprite 24x21/);
});

test("[A:TOOL-999s] charsets of tracks that play once end on the last picture of each track", async () => {
  const tile = (name, n) => `${name}:\n${Array.from({ length: 8 }, (_, y) => (y < n ? "55555555" : "........")).join("\n")}\n`;
  const to = files();
  const text = await call("c64_graphics", { op: "convert_tiles", ...to, tileWidth: 8, tileHeight: 8, animation: "sets", background: "0",
    pixels: [tile("a", 1), tile("b", 2), tile("c", 3), tile("d", 4), tile("e", 5), tile("f", 6)].join("\n") + "\nanim short: a b @8fps once\nanim long: c d e f @8fps once\n" });
  const sets = fs.readFileSync(path.join(to.outputDir, "x.sets"));
  assert.equal(sets.length, 4 * 2048, text);
  const lit = (step) => Array.from({ length: 256 }, (_, char) => sets.subarray(step * 2048 + char * 8, step * 2048 + char * 8 + 8).filter((row) => row !== 0).length);
  assert.ok([1, 2, 3].every((step) => lit(step).includes(2) && !lit(step).includes(1)), "the short track stays on its second picture");
});
