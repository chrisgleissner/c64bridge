// capture_frame `area` (TOOL-895): the statements in doc/hardening-behavior.md and the graphics skill are compared with
// the registry schema, the capture_frame handler and the VICE crop in src/c64Client.ts. The geometry oracle is the
// recorded x64sc 3.10 PAL Display Get (canvas 504 x 312, displayed area 384 x 272 at (104, 15)), not the constants of src.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { C64Client } from "../../src/c64Client.js";
import { ViceBackend } from "../../src/device.js";
import { toolRegistry } from "../../src/tools/registry/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const doc = read("doc/hardening-behavior.md");
const skill = read(".github/skills/graphics-demo/SKILL.md");
const recorded = JSON.parse(read("test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.11.json")).display;

function viceClient(snapshot) {
  const backend = Object.create(ViceBackend.prototype);
  backend.withMonitor = async (fn) => fn({ displayGet: async () => snapshot });
  Object.defineProperty(backend, "type", { value: "vice" });
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  return client;
}

/** Canvas of the recorded size; every pixel holds its column modulo 251 so a crop origin shows in the data. */
function canvas(width, height) {
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) pixels[y * width + x] = (x + 3 * y) % 251;
  return { debugWidth: width, debugHeight: height, offsetX: recorded.XO, offsetY: recorded.YO, innerWidth: recorded.IW, innerHeight: recorded.IH, bitsPerPixel: 8, pixels };
}

knowledgeTest(["TOOL-895"], "capture_frame area: the statements match the schema, the handler default and the VICE crop", async () => {
  const bullet = /^- `capture_frame` takes `area`.*$/m.exec(doc)?.[0];
  assert.ok(bullet, "bullet in doc/hardening-behavior.md");
  const { w, h } = recorded.displayedArea;
  assert.match(bullet, new RegExp(`${recorded.DW} x ${recorded.DH} canvas`));
  assert.match(bullet, new RegExp(`${w} x ${h} displayed area at \\(${recorded.displayedArea.x}, ${recorded.displayedArea.y}\\)`));
  assert.match(skill, new RegExp(`${recorded.DW}x${recorded.DH} canvas`));
  assert.match(skill, new RegExp(`${w}x${h} displayed area at \\(${recorded.displayedArea.x},${recorded.displayedArea.y}\\)`));
  // No NTSC VICE geometry is registered or implemented: the skill must not state one.
  assert.ok(!/520x263|384x247|\(104,8\)/.test(skill), "NTSC VICE geometry stated without evidence");
  // Schema: enum and default as documented.
  const tool = toolRegistry.list().find((t) => t.name === "c64_graphics");
  const variant = JSON.stringify(tool.inputSchema);
  assert.match(variant, /"area":\{[^}]*"enum":\["canvas","displayed","screen"\][^}]*"default":"canvas"|"area":\{[^}]*"default":"canvas"[^}]*"enum":\["canvas","displayed","screen"\]/);
  // Handler: without `area` the client is asked for the canvas; with it, for what was given.
  const requests = [];
  const ctx = {
    client: { async captureFrames(o) { requests.push(o.area); return { backend: "vice", frames: [{ frameNumber: null, width: 1, height: 1, bitsPerPixel: 8, pixels: new Uint8Array(1), complete: true }] }; } },
    rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {},
  };
  await toolRegistry.invoke("c64_graphics", { op: "capture_frame" }, ctx);
  await toolRegistry.invoke("c64_graphics", { op: "capture_frame", area: "displayed" }, ctx);
  assert.deepEqual(requests, ["canvas", "displayed"]);
  // Client: canvas is the whole 504 x 312 frame, displayed is the 384 x 272 crop starting at (104, 15).
  const snap = canvas(recorded.DW, recorded.DH);
  const whole = (await viceClient(snap).captureFrames({ count: 1, area: "canvas" })).frames[0];
  assert.deepEqual([whole.width, whole.height], [recorded.DW, recorded.DH]);
  const crop = (await viceClient(snap).captureFrames({ count: 1, area: "displayed" })).frames[0];
  assert.deepEqual([crop.width, crop.height], [w, h]);
  const { x, y } = recorded.displayedArea;
  assert.equal(crop.pixels[0], snap.pixels[y * recorded.DW + x], "first pixel is canvas pixel (104, 15)");
  assert.equal(crop.pixels[w * h - 1], snap.pixels[(y + h - 1) * recorded.DW + x + w - 1]);
  // screen is the text window: 32 and 35 pixels inside the displayed area of the recorded geometry.
  const text = (await viceClient(snap).captureFrames({ count: 1, area: "inner" })).frames[0];
  assert.deepEqual([text.width, text.height], [320, 200]);
  assert.equal(text.pixels[0], snap.pixels[(y + 35) * recorded.DW + x + 32]);
  assert.match(bullet, new RegExp(`320 x 200 text window at \\(${x + 32}, ${y + 35}\\)`));
  await toolRegistry.invoke("c64_graphics", { op: "capture_frame", area: "screen" }, ctx);
  assert.equal(requests.at(-1), "inner");
  // Another canvas size: the whole canvas with a warning, as documented.
  const other = await viceClient(canvas(400, 300)).captureFrames({ count: 1, area: "displayed" });
  assert.deepEqual([other.frames[0].width, other.frames[0].height], [400, 300]);
  assert.ok(other.warnings?.length > 0 || other.frames[0].warning, "warning on a non-PAL canvas");
  assert.match(bullet, /another size, `displayed` returns the whole canvas with a warning/);
});
