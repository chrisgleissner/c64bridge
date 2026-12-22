import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { MotionAnalyzer, estimateShift, tornRows } from "../src/testing/motion.js";
import { lookupAllowlist, allowlistKey } from "../src/tasks/allowlist.js";
import { ToolValidationError } from "../src/tools/errors.js";
import { encodePng } from "../src/assets/output.js";
import { frameFileName, indexedToRgba, SEQUENCE_MANIFEST } from "../src/assets/sequence.js";

const W = 64;
const H = 40;
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const hash = (x, y) => ((x * 2654435761 + y * 40503 + 12345) >>> 7) % 13 + 1;

/** Frame showing a textured background scrolled left by `p` pixels (and up by `q`). */
const scrolled = (p, q = 0, rowShift) => {
  const pixels = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    const extra = rowShift ? rowShift(y) : 0;
    for (let x = 0; x < W; x += 1) pixels[y * W + x] = hash(x + p + extra, y + q);
  }
  return { width: W, height: H, pixels };
};

const analyze = (frames, options) => {
  const analyzer = new MotionAnalyzer(options);
  for (const frame of frames) analyzer.push(frame);
  return analyzer.finish();
};

// --- T12 a: a scroller with one deliberately skipped frame in 200 is flagged at that frame

test("analyze_motion: one skipped frame in 200 is flagged at that frame", () => {
  const positions = [];
  let p = 0;
  for (let i = 0; i < 200; i += 1) { positions.push(p); p += i === 99 ? 2 : 1; }
  const report = analyze(positions.map((q) => scrolled(q)), { scroll: true });
  assert.deepEqual(report.scroll.vector, [-1, 0]);
  assert.equal(report.scroll.judderFrames.length, 1);
  assert.equal(report.scroll.judderFrames[0].frame, 100);
  assert.equal(report.scroll.judderFrames[0].kind, "skip");
  assert.deepEqual(report.scroll.judderFrames[0].step, [-2, 0]);
  assert.deepEqual(report.duplicateFrames, []);
});

test("analyze_motion: a repeated frame is a duplicate and a stall", () => {
  const positions = [0, 1, 2, 3, 3, 4, 5];
  const report = analyze(positions.map((q) => scrolled(q)), { scroll: true });
  assert.deepEqual(report.duplicateFrames, [4]);
  assert.equal(report.scroll.judderFrames.length, 1);
  assert.equal(report.scroll.judderFrames[0].kind, "stall");
  assert.equal(report.changedPixels.perFrame[4], 0);
});

test("analyze_motion: a regular two pixel scroll and a vertical scroll are not judder", () => {
  const horizontal = analyze([0, 2, 4, 6, 8].map((q) => scrolled(q)), { scroll: true });
  assert.deepEqual(horizontal.scroll.vector, [-2, 0]);
  assert.deepEqual(horizontal.scroll.judderFrames, []);
  const vertical = analyze([0, 1, 2, 3].map((q) => scrolled(0, q)), { scroll: true });
  assert.deepEqual(vertical.scroll.vector, [0, -1]);
  assert.deepEqual(vertical.scroll.judderFrames, []);
});

test("analyze_motion: a step lost in the stream is expected, not judder", () => {
  const frames = [0, 1, 3, 4].map((q) => scrolled(q));
  const withGap = analyze(frames, { scroll: true, streamGaps: [{ afterIndex: 1, missing: 1 }] });
  assert.deepEqual(withGap.scroll.judderFrames, []);
  const without = analyze(frames, { scroll: true });
  assert.equal(without.scroll.judderFrames.length, 1);
  assert.equal(without.scroll.judderFrames[0].frame, 2);
});

test("analyze_motion: a scene change is reported as unmatched, not as judder", () => {
  const other = { width: W, height: H, pixels: Uint8Array.from({ length: W * H }, (_, i) => (i * 7) % 16) };
  const report = analyze([scrolled(0), scrolled(1), other, scrolled(2)], { scroll: true });
  assert.deepEqual(report.scroll.unmatchedFrames, [2, 3]);
});

// --- T12 b: a sprite hidden every second frame is reported with 50 percent visibility

test("analyze_motion: a sprite hidden every second frame has 50 percent visibility", () => {
  const frames = [];
  for (let i = 0; i < 20; i += 1) {
    const f = { width: W, height: H, pixels: new Uint8Array(W * H) };
    if (i % 2 === 0) for (let y = 10; y < 13; y += 1) for (let x = 20; x < 24; x += 1) f.pixels[y * W + x] = 7;
    frames.push(f);
  }
  const report = analyze(frames, { sprites: [{ name: "ship", x: 16, y: 8, width: 12, height: 8, color: 7 }, { x: 0, y: 0, width: 4, height: 4, color: 1 }] });
  assert.equal(report.sprites[0].name, "ship");
  assert.equal(report.sprites[0].percent, 50);
  assert.equal(report.sprites[0].toggles, 19);
  assert.deepEqual(report.sprites[0].hiddenFrames, [1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
  assert.equal(report.sprites[1].name, "sprite1");
  assert.equal(report.sprites[1].percent, 0);
});

// --- tearing

test("analyze_motion: rows drawn from the older frame are reported as torn", () => {
  const a = scrolled(0);
  const b = scrolled(1);
  const torn = scrolled(2, 0, (y) => (y >= 25 ? -1 : 0)); // rows 25..39 still at position 1
  const report = analyze([a, b, torn], { scroll: true });
  assert.deepEqual(report.tearing, [{ frame: 2, rows: [[25, 39]] }]);
  assert.deepEqual(analyze([a, b, scrolled(2)], { scroll: true }).tearing, []);
});

test("estimateShift and tornRows agree with the shift definition", () => {
  assert.deepEqual(estimateShift(scrolled(0), scrolled(3), null).vector, [-3, 0]);
  assert.deepEqual(tornRows(scrolled(0), scrolled(1), [-1, 0]), []);
});

test("analyze_motion: frames of a different size are rejected", () => {
  const analyzer = new MotionAnalyzer({});
  analyzer.push(scrolled(0));
  assert.throws(() => analyzer.push({ width: 8, height: 8, pixels: new Uint8Array(64) }), /expected 64x40/);
});

// --- the operation, on a directory written like capture_sequence does

const writeSequence = (frames, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-motion-"));
  const files = frames.map((f, i) => {
    fs.writeFileSync(path.join(dir, frameFileName(i)), encodePng(W, H, indexedToRgba(f.pixels, W, H)));
    return frameFileName(i);
  });
  const manifest = { version: 1, backend: "c64u", width: W, height: H, frameCount: files.length, files, frameNumbers: files.map((_, i) => i), framesMissingInStream: 0, streamGaps: [], incompleteFrames: [], ...extra };
  fs.writeFileSync(path.join(dir, SEQUENCE_MANIFEST), JSON.stringify(manifest));
  return dir;
};
const run = async (args) => {
  const ctx = { client: {}, logger, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "vice" }) };
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "analyze_motion", ...args }, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};

test("analyze_motion op: separates frames lost in the stream from frames the program dropped", async () => {
  const frames = [0, 1, 2, 4, 5, 5, 6].map((q) => scrolled(q));
  // Stream numbers: frame 3 shows position 4 because frame number 3 was lost; frame 5 repeats position 5.
  const dir = writeSequence(frames, { frameNumbers: [0, 1, 2, 4, 5, 6, 7], framesMissingInStream: 1, streamGaps: [{ afterIndex: 2, missing: 1 }] });
  try {
    const { data } = await run({ sequenceDir: dir, scroll: true });
    assert.equal(data.lostInStream.framesMissingInStream, 1);
    assert.deepEqual(data.lostInStream.gaps, [{ afterIndex: 2, missing: 1 }]);
    assert.deepEqual(data.programDuplicateFrames, [5]);
    assert.deepEqual(data.scroll.judderFrames.map((j) => j.frame), [5]);
    assert.equal(data.changedPixels.perFrame, undefined);
    const detailed = (await run({ sequenceDir: dir, scroll: true, detail: true })).data;
    assert.equal(detailed.changedPixels.perFrame.length, 7);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("analyze_motion: a scroller of one text row is found inside a still border and a still screen", () => {
  const row = Array.from({ length: 64 }, (_, x) => ((x * x * 5 + x * 3) % 17 < 8 ? 1 : 0));
  const picture = (position) => {
    const width = 160, height = 120, pixels = new Uint8Array(width * height).fill(14);
    for (let y = 20; y < 100; y += 1) pixels.fill(6, y * width + 20, y * width + 140); // screen inside the border
    for (let y = 80; y < 88; y += 1) for (let x = 30; x < 120; x += 1) if ((x >> 2) % 3 === 0) pixels[y * width + x] = 1; // still text
    for (let y = 40; y < 48; y += 1) for (let x = 20; x < 140; x += 1) if (row[(x + position + y * y * 3) & 63]) pixels[y * width + x] = 7;
    return { width, height, pixels };
  };
  const analyzer = new MotionAnalyzer({ scroll: true });
  for (const position of [0, 1, 2, 3, 5, 6]) analyzer.push(picture(position));
  const report = analyzer.finish();
  assert.deepEqual(report.scroll.vector, [-1, 0]);
  assert.deepEqual(report.scroll.judderFrames, [{ frame: 4, step: [-2, 0], expected: [-1, 0], kind: "skip" }]);
  assert.deepEqual([report.scroll.unmatchedFrames, report.tearing], [[], []]);
});

test("[A:TOOL-699b] analyze_motion op: sprite visibility, VICE warning and missing manifest", async () => {
  const frames = [];
  for (let i = 0; i < 4; i += 1) {
    const f = { width: W, height: H, pixels: new Uint8Array(W * H) };
    if (i % 2 === 0) f.pixels[5 * W + 5] = 2;
    frames.push(f);
  }
  const dir = writeSequence(frames, { backend: "vice", frameNumbers: [null, null, null, null], framesMissingInStream: null });
  try {
    const { data } = await run({ sequenceDir: dir, sprites: [[0, 0, 10, 10, 2]], scroll: true });
    assert.equal(data.sprites[0].percent, 50);
    assert.equal(data.lostInStream.framesMissingInStream, null);
    assert.match(data.warnings[0], /not known to be consecutive video frames/);
    // Between pictures that are not one frame apart, a step is not the speed of a scroll.
    assert.deepEqual([data.scroll, data.tearing], [undefined, undefined]);
    assert.match(data.warnings[1], /Scroll and tearing were not measured/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-motion-"));
  try {
    const { result } = await run({ sequenceDir: empty });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /capture_sequence/);
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
});

test("analyze_motion op: a malformed sprite is refused", async () => {
  const dir = writeSequence([scrolled(0)]);
  try {
    const { result } = await run({ sequenceDir: dir, sprites: [[0, 0, 0, 4, 1]] });
    assert.equal(result.isError, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("analyze_motion is allowlisted as a host-only read that honours cancellation", () => {
  const entry = lookupAllowlist(allowlistKey("c64_graphics", "analyze_motion"));
  assert.ok(entry);
  assert.equal(entry.resourceClass, "host-only");
  assert.equal(entry.effect, "read");
  assert.equal(entry.cancellation, "honoured");
});

// --- review findings

/** Flat frame with a textured band of `rows` rows at row `y0`, scrolled left by `p` pixels. */
const flatWithBand = (w, h, y0, rows, p) => {
  const pixels = new Uint8Array(w * h);
  for (let y = y0; y < y0 + rows; y += 1) for (let x = 0; x < w; x += 1) pixels[y * w + x] = hash(x + p, y);
  return { width: w, height: h, pixels };
};

test("analyze_motion: a small band on a flat 384x272 frame still shows a skipped step", () => {
  const positions = [];
  let p = 0;
  for (let i = 0; i < 12; i += 1) { positions.push(p); p += i === 6 ? 2 : 1; }
  const report = analyze(positions.map((q) => flatWithBand(384, 272, 100, 4, q)), { scroll: true });
  assert.deepEqual(report.scroll.vector, [-1, 0]);
  assert.deepEqual(report.scroll.judderFrames.map((j) => [j.frame, j.kind, j.step]), [[7, "skip", [-2, 0]]]);
});

test("estimateShift: the previous step is used when a thin row only the full resolution check sees moved by it", () => {
  // The only content is one odd row. The coarse search samples even rows, sees two flat frames and answers no
  // shift; the previous step matches the row exactly and scores better than no shift and than its neighbours.
  const prev = flatWithBand(64, 40, 21, 1, 0);
  const cur = flatWithBand(64, 40, 21, 1, 3);
  assert.deepEqual(estimateShift(prev, cur, [-3, 0]).vector, [-3, 0]);
  assert.deepEqual(estimateShift(prev, cur, null).vector, [0, 0]);
  // A previous step that matches no better than another candidate is not kept: here no shift matches equally well.
  const flat = { width: 64, height: 40, pixels: new Uint8Array(64 * 40) };
  assert.deepEqual(estimateShift(flat, flat, [-3, 0]).vector, [0, 0]);
});

test("analyze_motion: rows with new content are not reported as torn", () => {
  const a = scrolled(0);
  const b = scrolled(1);
  const c = scrolled(2);
  // Rows 25..39 hold a new two-colour pattern that matches no shift of the older frame.
  for (let y = 25; y < H; y += 1) for (let x = 0; x < W; x += 1) c.pixels[y * W + x] = ((x * 7 + y * 3) % 5 < 2 ? 1 : 2);
  const report = analyze([a, b, c], { scroll: true });
  assert.deepEqual(report.tearing, []);
  assert.deepEqual(tornRows(b, c, [-1, 0]), []);
});

test("analyze_motion: a single frame and no frames give an empty report", () => {
  const one = analyze([scrolled(0)], { scroll: true, sprites: [{ x: 0, y: 0, width: 4, height: 4, color: 1 }] });
  assert.equal(one.frames, 1);
  assert.equal(one.scroll.vector, null);
  assert.deepEqual(one.scroll.judderFrames, []);
  assert.deepEqual(one.duplicateFrames, []);
  const none = analyze([], { scroll: true });
  assert.equal(none.frames, 0);
  assert.equal(none.scroll.vector, null);
  assert.deepEqual(none.changedPixels, { min: 0, max: 0, mean: 0, perFrame: [] });
});

test("analyze_motion: a frame of another size is a validation error", () => {
  const analyzer = new MotionAnalyzer({});
  analyzer.push(scrolled(0));
  assert.throws(() => analyzer.push({ width: 8, height: 8, pixels: new Uint8Array(64) }), (error) => error instanceof ToolValidationError);
});

test("analyze_motion op: limits, size agreement with the manifest and cancellation", async () => {
  const dir = writeSequence([scrolled(0), scrolled(1)]);
  try {
    const manifestPath = path.join(dir, SEQUENCE_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const rewrite = (patch) => fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...patch }));
    rewrite({ width: W + 1 });
    let outcome = await run({ sequenceDir: dir });
    assert.equal(outcome.result.isError, true);
    assert.match(outcome.result.content[0].text, /says 65x40/);
    rewrite({ width: 2000, height: 2000 });
    outcome = await run({ sequenceDir: dir });
    assert.match(outcome.result.content[0].text, /at most 1024x1024/);
    rewrite({ files: Array.from({ length: 2001 }, (_, i) => frameFileName(i)), frameCount: 2001 });
    outcome = await run({ sequenceDir: dir });
    assert.match(outcome.result.content[0].text, /1 to 2000 files/);
    rewrite({ files: [] });
    outcome = await run({ sequenceDir: dir });
    assert.equal(outcome.result.isError, true);
    rewrite({});
    const controller = new AbortController();
    controller.abort();
    const ctx = { client: {}, logger, signal: controller.signal, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "vice" }) };
    const cancelled = await graphicsModuleGroup.invoke("c64_graphics", { op: "analyze_motion", sequenceDir: dir }, ctx);
    assert.equal(cancelled.metadata.cancelled, true);
    assert.equal((await run({ sequenceDir: dir })).result.isError, undefined);
    outcome = await run({ sequenceDir: dir, sprites: Array.from({ length: 33 }, () => [0, 0, 1, 1, 1]) });
    assert.match(outcome.result.content[0].text, /At most 32 sprites/);
    outcome = await run({ sequenceDir: dir, sprites: [[0, 0, 4, 4, 16]] });
    assert.equal(outcome.result.isError, true);
    outcome = await run({ sequenceDir: dir, sprites: [[0, 0, 4.5, 4, 1]] });
    assert.equal(outcome.result.isError, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
