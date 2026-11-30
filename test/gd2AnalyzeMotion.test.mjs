import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { MotionAnalyzer, estimateShift, tornRows } from "../src/testing/motion.js";
import { lookupAllowlist, allowlistKey } from "../src/tasks/allowlist.js";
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

test("analyze_motion op: sprite visibility, VICE warning and missing manifest", async () => {
  const frames = [];
  for (let i = 0; i < 4; i += 1) {
    const f = { width: W, height: H, pixels: new Uint8Array(W * H) };
    if (i % 2 === 0) f.pixels[5 * W + 5] = 2;
    frames.push(f);
  }
  const dir = writeSequence(frames, { backend: "vice", frameNumbers: [null, null, null, null], framesMissingInStream: null });
  try {
    const { data } = await run({ sequenceDir: dir, sprites: [[0, 0, 10, 10, 2]] });
    assert.equal(data.sprites[0].percent, 50);
    assert.equal(data.lostInStream.framesMissingInStream, null);
    assert.match(data.warnings[0], /VICE frames carry no frame number/);
    assert.equal(data.scroll, undefined);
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
