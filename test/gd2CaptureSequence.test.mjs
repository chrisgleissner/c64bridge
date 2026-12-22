import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { compareImages } from "../src/assets/frameCompare.js";
import { assembleGif, gifFrame } from "../src/assets/gif.js";
import { composeContactSheet, gifDelays, contactSheetLayout, frameFileName, indexedToRgba, streamGaps, thumbnail } from "../src/assets/sequence.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const W = 8;
const H = 4;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-seq-"));
const logger = { debug() {}, info() {}, warn() {}, error() {} };

/** Frame i has every pixel colour i % 16; `numbers` gives the stream frame number or null. */
function fakeClient(numbers, extra = {}) {
  let next = 0;
  const calls = [];
  return {
    calls,
    async captureFrames(options) {
      calls.push(options);
      const frames = [];
      for (let i = 0; i < options.count; i += 1) {
        const n = next;
        next += 1;
        frames.push({ frameNumber: numbers ? numbers[n] : null, width: W, height: H, bitsPerPixel: 8, pixels: new Uint8Array(W * H).fill(n % 16), complete: true });
      }
      return { backend: numbers ? "c64u" : "vice", frames, source: numbers ? "stream" : "emulator" };
    },
    ...extra,
  };
}
const run = async (args, client, extra = {}) => {
  const ctx = { client, logger, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "vice" }), ...extra };
  const result = await graphicsModuleGroup.invoke("c64_graphics", args, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};

const solid = (w, h, r, g, b) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set([r, g, b, 255], i * 4);
  return { width: w, height: h, data };
};
const setPixel = (img, x, y, r, g, b) => img.data.set([r, g, b, 255], (y * img.width + x) * 4);
const maskWith = (w, h, whiteAt) => {
  const mask = solid(w, h, 0, 0, 0);
  for (const [x, y] of whiteAt) setPixel(mask, x, y, 255, 255, 255);
  return mask;
};

// --- compare_frames logic (roadmap T12 c)

test("compareImages: identical images pass", () => {
  const result = compareImages(solid(6, 5, 10, 20, 30), solid(6, 5, 10, 20, 30));
  assert.equal(result.pass, true);
  assert.equal(result.changedPixels, 0);
  assert.equal(result.boundingBox, undefined);
  assert.equal(result.comparedPixels, 30);
});

test("compareImages: one changed pixel outside the mask fails, the same pixel inside the mask passes", () => {
  const golden = solid(10, 10, 0, 0, 0);
  const frame = solid(10, 10, 0, 0, 0);
  setPixel(frame, 7, 3, 255, 0, 0);
  const maskAway = maskWith(10, 10, [[0, 0], [1, 0]]);
  const outside = compareImages(golden, frame, { mask: maskAway });
  assert.equal(outside.pass, false);
  assert.equal(outside.changedPixels, 1);
  assert.deepEqual(outside.boundingBox, { x: 7, y: 3, width: 1, height: 1 });
  const maskOver = maskWith(10, 10, [[7, 3]]);
  const inside = compareImages(golden, frame, { mask: maskOver });
  assert.equal(inside.pass, true);
  assert.equal(inside.maskedPixels, 1);
  assert.equal(inside.comparedPixels, 99);
});

test("compareImages: tolerance is per channel, bounding box covers all changes", () => {
  const golden = solid(10, 10, 100, 100, 100);
  const frame = solid(10, 10, 100, 100, 100);
  setPixel(frame, 2, 2, 105, 100, 100);
  setPixel(frame, 8, 6, 100, 100, 130);
  assert.equal(compareImages(golden, frame, { tolerance: 30 }).pass, true);
  const strict = compareImages(golden, frame, { tolerance: 5 });
  assert.equal(strict.changedPixels, 1);
  assert.equal(strict.maxDelta, 30);
  const zero = compareImages(golden, frame);
  assert.equal(zero.changedPixels, 2);
  assert.deepEqual(zero.boundingBox, { x: 2, y: 2, width: 7, height: 5 });
});

test("compareImages: differing sizes are reported, alpha is ignored, a dark mask pixel excludes nothing", () => {
  const mismatch = compareImages(solid(4, 4, 0, 0, 0), solid(5, 4, 0, 0, 0));
  assert.equal(mismatch.pass, false);
  assert.deepEqual(mismatch.sizeMismatch, { golden: [4, 4], frame: [5, 4] });
  const a = solid(2, 2, 9, 9, 9);
  const b = solid(2, 2, 9, 9, 9);
  b.data[3] = 0;
  assert.equal(compareImages(a, b).pass, true);
  const different = solid(2, 2, 200, 9, 9);
  const dark = maskWith(2, 2, []);
  assert.equal(compareImages(a, different, { mask: dark }).changedPixels, 4);
});

// --- sequence helpers

test("streamGaps counts skipped frame numbers, also across the 16-bit wrap", () => {
  assert.deepEqual(streamGaps([1, 2, 3]), { missing: 0, gaps: [] });
  assert.deepEqual(streamGaps([1, 2, 5, 6]), { missing: 2, gaps: [{ afterIndex: 1, missing: 2 }] });
  assert.equal(streamGaps([65534, 65535, 0, 1]).missing, 0);
  assert.equal(streamGaps([65534, 1]).missing, 2);
  assert.equal(streamGaps([5, 5, 4]).missing, 0);
  assert.deepEqual(streamGaps([null, null]), { missing: null, gaps: [] });
});

test("contact sheet places thumbnails in a grid", () => {
  assert.deepEqual(contactSheetLayout(25), { columns: 10, rows: 3 });
  const thumbs = [0, 1, 2].map((c) => thumbnail({ width: 4, height: 2, data: indexedToRgba(new Uint8Array(8).fill(c + 1), 4, 2) }, 4, 2));
  const sheet = composeContactSheet(thumbs);
  assert.equal(sheet.width, 3 * 6 + 2);
  assert.equal(sheet.height, 2 + 2 + 2);
  const at = (x, y) => [...sheet.data.subarray((y * sheet.width + x) * 4, (y * sheet.width + x) * 4 + 3)];
  assert.deepEqual(at(2, 2), [...VIC_PALETTE[1]]);
  assert.deepEqual(at(8, 2), [...VIC_PALETTE[2]]);
  assert.deepEqual(at(0, 0), [0, 0, 0]);
});

test("the GIF writer produces frames that an image decoder reads back, across dictionary resets", async () => {
  const w = 64;
  const h = 64;
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed >> 8; };
  const frames = [0, 1].map(() => Uint8Array.from({ length: w * h }, () => random() & 15));
  const gif = assembleGif(w, h, frames.map((f) => gifFrame(w, h, f, 2)));
  assert.equal(gif.subarray(0, 6).toString("latin1"), "GIF89a");
  const image = await Jimp.fromBuffer(gif);
  assert.equal(image.bitmap.width, w);
  const rgba = indexedToRgba(frames[0], w, h);
  assert.deepEqual([...image.bitmap.data], [...rgba]);
});

// --- capture_sequence

test("capture_sequence takes the same area as capture_frame, the canvas by default", async () => {
  const client = fakeClient(null);
  await run({ op: "capture_sequence", frames: 1, outputDir: path.join(tmp(), "a") }, client);
  await run({ op: "capture_sequence", frames: 1, outputDir: path.join(tmp(), "b"), area: "displayed" }, client);
  assert.deepEqual(client.calls.map(({ area }) => area), ["canvas", "displayed"]);
});

test("capture_sequence writes numbered frames, manifest, contact sheet and GIF", async () => {
  const dir = path.join(tmp(), "out");
  const { data } = await run({ op: "capture_sequence", frames: 70, outputDir: dir, contactSheet: true, gif: true }, fakeClient(null));
  assert.equal(data.frames, 70);
  assert.equal(data.width, W);
  assert.deepEqual(fs.readdirSync(dir).length, 70 + 3);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "sequence.json"), "utf8"));
  assert.equal(manifest.frameCount, 70);
  assert.equal(manifest.files[69], frameFileName(69));
  assert.equal(manifest.framesMissingInStream, null);
  const frame = await Jimp.read(path.join(dir, frameFileName(17)));
  assert.deepEqual([...frame.bitmap.data.subarray(0, 3)], [...VIC_PALETTE[1]]);
  const sheet = await Jimp.read(path.join(dir, "contact_sheet.png"));
  assert.ok(sheet.bitmap.width > W);
  const gif = await Jimp.read(path.join(dir, "sequence.gif"));
  assert.equal(gif.bitmap.height, H);
});

test("capture_sequence captures the whole sequence in one continuous capture and reports progress", async () => {
  const client = fakeClient(null);
  const progress = [];
  await run({ op: "capture_sequence", frames: 70, outputDir: path.join(tmp(), "o") }, client, { reportProgress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(client.calls.map((c) => [c.count, c.sequence]), [[70, true]]);
  assert.deepEqual(progress.at(-1), [70, 70]);
});

test("gifDelays keep real time across frames lost in the stream", () => {
  assert.deepEqual(gifDelays([10, 11, 14, 15]), [2, 6, 2, 2]);
  assert.deepEqual(gifDelays([65535, 0]), [2, 2]);
  assert.deepEqual(gifDelays([null, null]), [2, 2]);
});

test("overwrite removes stale frame files of an earlier longer capture and nothing else", async () => {
  const dir = path.join(tmp(), "o");
  await run({ op: "capture_sequence", frames: 5, outputDir: dir }, fakeClient(null));
  fs.writeFileSync(path.join(dir, "notes.txt"), "keep");
  const { data } = await run({ op: "capture_sequence", frames: 2, outputDir: dir, overwrite: true }, fakeClient(null));
  assert.equal(data.removedStaleFrames, 3);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["frame_0000.png", "frame_0001.png", "notes.txt", "sequence.json"]);
});

test("capture_sequence reports frame numbers skipped in the stream and the manifest keeps them", async () => {
  const numbers = [10, 11, 12, 16, 17];
  const dir = path.join(tmp(), "o");
  const { data } = await run({ op: "capture_sequence", frames: 5, outputDir: dir }, fakeClient(numbers), { platform: { id: "c64u", features: [], limitedFeatures: [] } });
  assert.equal(data.framesMissingInStream, 3);
  assert.ok(data.warnings.some((w) => /3 video frame number/.test(w)));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "sequence.json"), "utf8"));
  assert.deepEqual(manifest.frameNumbers, numbers);
  assert.deepEqual(manifest.streamGaps, [{ afterIndex: 2, missing: 3 }]);
});

test("capture_sequence on hardware prepares and releases the reusable capture session", async () => {
  const events = [];
  const client = fakeClient([1, 2, 3], {
    prepareVideoCapture: async () => { events.push("prepare"); },
    releaseVideoCapture: async () => { events.push("release"); },
  });
  await run({ op: "capture_sequence", frames: 3, outputDir: path.join(tmp(), "o") }, client, { platform: { id: "c64u", features: [], limitedFeatures: [] } });
  assert.deepEqual(events, ["prepare", "release"]);
  assert.equal(client.calls[0].reuseSession, true);
});

test("capture_sequence refuses existing files before capturing, unless overwrite is set", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "sequence.json"), "old");
  const client = fakeClient(null);
  const { result } = await run({ op: "capture_sequence", frames: 2, outputDir: dir }, client);
  assert.equal(result.isError, true);
  assert.equal(client.calls.length, 0);
  const again = await run({ op: "capture_sequence", frames: 2, outputDir: dir, overwrite: true }, fakeClient(null));
  assert.equal(again.data.frames, 2);
  assert.notEqual(fs.readFileSync(path.join(dir, "sequence.json"), "utf8"), "old");
});

test("capture_sequence rejects frame counts outside 1 to 2000 and paths outside the allowed roots", async () => {
  assert.equal((await run({ op: "capture_sequence", frames: 0, outputDir: tmp() }, fakeClient(null))).result.isError, true);
  assert.equal((await run({ op: "capture_sequence", frames: 2001, outputDir: tmp() }, fakeClient(null))).result.isError, true);
  assert.equal((await run({ op: "capture_sequence", frames: 1, outputDir: "/etc/c64bridge-seq" }, fakeClient(null))).result.isError, true);
});

test("a cancelled capture_sequence writes no file", async () => {
  const dir = path.join(tmp(), "o");
  const controller = new AbortController();
  const client = fakeClient(null, {});
  const original = client.captureFrames;
  client.captureFrames = async (options) => { const r = await original(options); controller.abort(); return r; };
  const { result } = await run({ op: "capture_sequence", frames: 70, outputDir: dir }, client, { signal: controller.signal });
  assert.equal(result.isError, true);
  assert.equal(fs.existsSync(dir), false);
});

// --- compare_frames operation

async function savePng(file, image) {
  const jimp = new Jimp({ width: image.width, height: image.height, data: Buffer.from(image.data) });
  await jimp.write(file);
}

test("compare_frames: golden, frame and mask files; one changed pixel fails outside the mask and passes inside", async () => {
  const dir = tmp();
  const golden = solid(12, 8, 0, 0, 170);
  const frame = solid(12, 8, 0, 0, 170);
  setPixel(frame, 5, 5, 255, 255, 255);
  await savePng(path.join(dir, "golden.png"), golden);
  await savePng(path.join(dir, "frame.png"), frame);
  await savePng(path.join(dir, "mask-other.png"), maskWith(12, 8, [[0, 0]]));
  await savePng(path.join(dir, "mask-over.png"), maskWith(12, 8, [[5, 5]]));
  const base = { op: "compare_frames", goldenPath: path.join(dir, "golden.png"), framePath: path.join(dir, "frame.png") };
  const fail = await run({ ...base, maskPath: path.join(dir, "mask-other.png") }, undefined);
  assert.equal(fail.data.pass, false);
  assert.equal(fail.data.changedPixels, 1);
  assert.deepEqual(fail.data.boundingBox, { x: 5, y: 5, width: 1, height: 1 });
  const pass = await run({ ...base, maskPath: path.join(dir, "mask-over.png") }, undefined);
  assert.equal(pass.data.pass, true);
});

test("compare_frames with capture compares a captured frame with the golden image", async () => {
  const dir = tmp();
  await savePng(path.join(dir, "golden.png"), { width: W, height: H, data: indexedToRgba(new Uint8Array(W * H).fill(0), W, H) });
  const same = await run({ op: "compare_frames", goldenPath: path.join(dir, "golden.png"), capture: true }, fakeClient(null));
  assert.equal(same.data.pass, true);
  assert.equal(same.data.captured.backend, "vice");
  const client = fakeClient(null);
  client.captureFrames({ count: 1 });
  const other = await run({ op: "compare_frames", goldenPath: path.join(dir, "golden.png"), capture: true }, client);
  assert.equal(other.data.pass, false);
  assert.equal(other.data.changedPixels, W * H);
});

test("compare_frames needs exactly one of framePath and capture, and reports a size mismatch", async () => {
  const dir = tmp();
  await savePng(path.join(dir, "g.png"), solid(4, 4, 0, 0, 0));
  await savePng(path.join(dir, "f.png"), solid(5, 4, 0, 0, 0));
  assert.equal((await run({ op: "compare_frames", goldenPath: path.join(dir, "g.png") }, undefined)).result.isError, true);
  assert.equal((await run({ op: "compare_frames", goldenPath: path.join(dir, "g.png"), framePath: path.join(dir, "f.png"), capture: true }, undefined)).result.isError, true);
  const { data } = await run({ op: "compare_frames", goldenPath: path.join(dir, "g.png"), framePath: path.join(dir, "f.png") }, undefined);
  assert.equal(data.pass, false);
  assert.deepEqual(data.sizeMismatch.frame, [5, 4]);
  await savePng(path.join(dir, "m.png"), solid(3, 4, 0, 0, 0));
  await savePng(path.join(dir, "g2.png"), solid(5, 4, 0, 0, 0));
  const mask = await run({ op: "compare_frames", goldenPath: path.join(dir, "g2.png"), framePath: path.join(dir, "f.png"), maskPath: path.join(dir, "m.png") }, undefined);
  assert.equal(mask.data.pass, false);
  assert.equal(mask.data.sizeMismatch, undefined);
  assert.deepEqual(mask.data.maskSizeMismatch, { golden: [5, 4], mask: [3, 4] });
});

// --- real VICE

test("real VICE: capture_sequence of the running emulator writes decodable frames", { skip: !realVice }, async () => {
  await realViceSession({ port: 6530, display: ":130" }, async (call) => {
    const dir = path.join(tmp(), "vice");
    const data = await call("c64_graphics", { op: "capture_sequence", frames: 5, outputDir: dir, contactSheet: true });
    assert.equal(data.frames, 5);
    const first = await Jimp.read(path.join(dir, frameFileName(0)));
    assert.equal(first.bitmap.width, data.width);
    const compare = await call("c64_graphics", { op: "compare_frames", goldenPath: path.join(dir, frameFileName(0)), capture: true });
    assert.equal(typeof compare.changedPixels, "number");
  });
});
