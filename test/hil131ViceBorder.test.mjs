import test from "#test/runner";
import assert from "#test/assert";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const platform = (id) => ({ id, features: [], limitedFeatures: [] });

knowledgeTest(["MON-137"], "capture_frame on VICE passes area canvas (the whole picture with border) to the client by default", async () => {
  let options;
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "capture_frame" }, {
    client: { async captureFrames(value) { options = value; return { backend: "vice", frames: [{ frameNumber: 1, width: 384, height: 272, bitsPerPixel: 8, pixels: new Uint8Array(384 * 272), complete: true }] }; } },
    logger, platform: platform("vice"),
  });
  assert.equal(result.isError, undefined);
  assert.equal(options.area, "canvas", "the default is the whole canvas, which keeps the border");
});

knowledgeTest(["MON-137"], "capture_frame area displayed is passed on to the client", async () => {
  let options;
  await graphicsModuleGroup.invoke("c64_graphics", { op: "capture_frame", area: "displayed" }, {
    client: { async captureFrames(value) { options = value; return { backend: "vice", frames: [{ frameNumber: 1, width: 384, height: 272, bitsPerPixel: 8, pixels: new Uint8Array(384 * 272), complete: true }] }; } },
    logger, platform: platform("vice"),
  });
  assert.equal(options.area, "displayed");
});
