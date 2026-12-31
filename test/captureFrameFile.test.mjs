// capture_frame with outputPath: the PNG on the host, and area screen.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const requests = [];
const client = {
  async captureFrames(options) {
    requests.push(options);
    const pixels = new Uint8Array(320 * 200).fill(6);
    pixels[0] = 2;
    return { backend: "vice", frames: [{ frameNumber: 1, width: 320, height: 200, bitsPerPixel: 8, pixels, complete: true }] };
  },
};
async function capture(args, platform = "vice") {
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "capture_frame", ...args }, { client, logger, platform: { id: platform, features: [], limitedFeatures: [] } });
  return { result, text: result.content[0].text, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-capture-"));

test("[A:TOOL-999f] outputPath writes the frame as a PNG and returns path and size; an existing file needs overwrite", async () => {
  const outputPath = path.join(tmp(), "shot.png");
  const { data, result } = await capture({ outputPath, area: "screen" });
  assert.equal(requests.at(-1).area, "inner");
  assert.equal(result.content.length, 1, "no image block without format png");
  assert.deepEqual(data.file, { path: fs.realpathSync(outputPath), bytes: fs.statSync(outputPath).size });
  const { bitmap } = await Jimp.read(outputPath);
  assert.deepEqual([bitmap.width, bitmap.height], [320, 200]);
  assert.deepEqual([...bitmap.data.subarray(0, 3)], [...VIC_PALETTE[2]]);
  const before = requests.length;
  assert.match((await capture({ outputPath })).text, /exists; pass overwrite/);
  assert.equal(requests.length, before, "refused before the capture");
  assert.ok(!(await capture({ outputPath, overwrite: true })).result.isError);
});

test("outputPath takes one frame, and area screen is for VICE only", async () => {
  assert.match((await capture({ outputPath: path.join(tmp(), "a.png"), count: 2 })).text, /one frame/);
  assert.match((await capture({ area: "screen" }, "c64u")).text, /only available on VICE/);
});

test("capture_frame that writes a file has the effect write", () => {
  assert.equal(graphicsModuleGroup.effectOf("c64_graphics", { op: "capture_frame" }), "read");
  assert.equal(graphicsModuleGroup.effectOf("c64_graphics", { op: "capture_frame", outputPath: "a.png" }), "write");
});
