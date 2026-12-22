import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { MotionAnalyzer } from "../src/testing/motion.js";
import { encodePng } from "../src/assets/output.js";
import { frameFileName, indexedToRgba, SEQUENCE_MANIFEST } from "../src/assets/sequence.js";

const W = 160;
const H = 100;
const hash = (x, y) => ((Math.imul(x + 1, 2654435761) ^ Math.imul(y + 7, 40503)) >>> 9) % 13 + 1;
const picture = (pixel) => {
  const pixels = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) pixels[y * W + x] = pixel(x, y);
  return { width: W, height: H, pixels };
};
const analyze = (frames, options) => {
  const analyzer = new MotionAnalyzer(options);
  for (const frame of frames) analyzer.push(frame);
  return analyzer.finish();
};
/** Two bands: rows 0 to 59 move left 1 pixel per frame, rows 60 to 99 2 pixels. `late` rows of one frame show the frame before. */
const parallax = (n, late = () => false) => picture((x, y) => hash(x + (late(y) ? n - 1 : n) * (y < 60 ? 1 : 2), y));
const frames = (count, make) => Array.from({ length: count }, (_, n) => make(n));

test("[A:TOOL-988] analyze_motion: a parallax split is reported as a band with its own speed, not as tearing", () => {
  const report = analyze(frames(12, (n) => parallax(n)), { scroll: true });
  assert.deepEqual(report.scroll.judderFrames, []);
  assert.deepEqual([report.scroll.vector, ...report.bands.map((band) => band.vector)].map((v) => v[0]).sort(), [-1, -2]);
  assert.equal(report.bands.length, 1);
  assert.deepEqual(report.bands[0].rows, report.scroll.vector[0] === -1 ? [60, 99] : [0, 59]);
  assert.deepEqual(report.tearing, []);
});

test("[A:TOOL-988] analyze_motion: rows of a band that show the older frame once are still torn, in both bands", () => {
  const late = (n) => (y) => (n === 6 && y >= 20 && y < 25) || (n === 8 && y >= 70 && y < 75);
  const report = analyze(frames(14, (n) => parallax(n, late(n))), { scroll: true });
  assert.equal(report.bands.length, 1);
  const torn = new Map(report.tearing.map((entry) => [entry.frame, entry.rows]));
  assert.deepEqual(torn.get(6), [[20, 24]]);
  assert.deepEqual(torn.get(8), [[70, 74]]);
  // The late rows catch up in the next frame; no other frame is torn.
  assert.deepEqual([...torn.keys()].filter((frame) => ![6, 7, 8, 9].includes(frame)), []);
});

test("[A:TOOL-988] analyze_motion: a band with a repeating pattern gets the speed that all its rows share", () => {
  const tile = (x, y) => (y % 9 === 8 ? 0 : y % 3 === 0 ? (x % 3 === 0 ? 1 : 0) : hash(x % 16, y));
  const report = analyze(frames(10, (n) => picture((x, y) => (y < 60 ? hash(x + n, y) : tile(x + 2 * n, y)))), { scroll: true });
  assert.deepEqual(report.scroll.vector, [-1, 0]);
  assert.deepEqual(report.bands.map((band) => band.vector), [[-2, 0]]);
  assert.deepEqual(report.tearing, []);
});

/** Rows of 8x8 characters of which `fill` percent of the cells hold one, sliding left by `speed` pixels per frame inside a still border. */
const sparse = (seed, fill) => (layers, position = (_layer, _y, n) => n) => (n) => picture((x, y) => {
  if (x < 16 || x >= 144) return 14;
  const index = layers.findIndex(({ rows: [first, last] }) => y >= first && y <= last);
  if (index < 0) return 6;
  const column = x + Math.floor(position(index, y, n) * layers[index].speed);
  const cell = Math.imul((column >> 3) * 31 + (y >> 3) * 1009 + seed * 7919, 2654435761) >>> 12;
  return cell % 100 < fill && (Math.imul(cell + (y & 7) * 131 + (column & 7) * 17, 40503) >>> 7) % 5 < 3 ? 1 : 6;
});
const LAYERS = [{ rows: [8, 23], speed: 1 }, { rows: [40, 55], speed: 2 }, { rows: [72, 95], speed: 3 }];

test("[A:TOOL-988b] analyze_motion: steady layers of sparse art have neither judder nor tearing", () => {
  for (const fill of [15, 30, 50]) {
    for (const seed of [1, 2, 3]) {
      const report = analyze(frames(30, sparse(seed, fill)(LAYERS)), { scroll: true });
      assert.deepEqual([report.scroll.judderFrames, report.tearing, report.scroll.unmatchedFrames], [[], [], []], `${fill} percent, picture ${seed}`);
      assert.deepEqual([report.scroll.vector[0], ...report.bands.map((band) => band.vector[0])].sort(), [-1, -2, -3], `${fill} percent, picture ${seed}`);
    }
  }
});

test("[A:TOOL-988b] analyze_motion: a layer that is held for one frame, skips or tears is still reported, with its rows", () => {
  const make = sparse(4, 40);
  const held = analyze(frames(30, make(LAYERS, (layer, _y, n) => (layer === 1 && n >= 12 ? n - 1 : n))), { scroll: true });
  const [stall] = held.scroll.judderFrames;
  assert.deepEqual([held.scroll.judderFrames.length, stall.frame, stall.step, stall.expected, stall.kind], [1, 12, [0, 0], [-2, 0], "stall"]);
  assert.ok(stall.rows[0] >= 40 && stall.rows[1] <= 55, JSON.stringify(stall));
  assert.deepEqual(held.tearing, []);
  const skipped = analyze(frames(30, make(LAYERS, (layer, _y, n) => (layer === 0 && n >= 9 ? n + 1 : n))), { scroll: true });
  assert.deepEqual(skipped.scroll.judderFrames.map(({ frame, step, kind }) => [frame, step, kind]), [[9, [-2, 0], "skip"]]);
  const back = analyze(frames(30, make(LAYERS, (layer, _y, n) => (layer === 0 && n >= 9 ? n - 2 : n))), { scroll: true });
  assert.deepEqual(back.scroll.judderFrames.map(({ frame, step, kind }) => [frame, step, kind]), [[9, [1, 0], "irregular"]]);
  const torn = analyze(frames(30, make(LAYERS, (_layer, y, n) => (n === 15 && y >= 80 && y < 88 ? n - 1 : n))), { scroll: true });
  assert.deepEqual([torn.scroll.judderFrames, torn.tearing.map(({ frame }) => frame)], [[], [15, 16]]);
  assert.ok(torn.tearing.every(({ rows }) => rows[0][0] >= 80 && rows.at(-1)[1] < 88), JSON.stringify(torn.tearing));
});

test("[A:TOOL-988b] analyze_motion: a layer that moves every second frame is steady, and lost frames count", () => {
  const slow = [{ rows: [8, 31], speed: 0.5 }, { rows: [40, 63], speed: 1 }];
  const all = frames(40, sparse(5, 40)(slow));
  const report = analyze(all, { scroll: true });
  assert.deepEqual([report.scroll.vector, report.scroll.judderFrames, report.tearing], [[-1, 0], [], []]);
  assert.deepEqual(report.bands.map(({ vector, every }) => [vector, every]), [[[-1, 0], 2]]);
  const gap = { scroll: true, streamGaps: [{ afterIndex: 9, missing: 2 }] };
  assert.deepEqual(analyze(all.filter((_, n) => n !== 10 && n !== 11), gap).scroll.judderFrames, []);
  const cut = analyze(all.map((frame, n) => (n === 20 ? picture((x, y) => hash(x * 3, y * 5)) : frame)), { scroll: true });
  assert.deepEqual(cut.scroll.unmatchedFrames, [20, 21]);
});

/** Still screen with a scroller (rows 70 to 77), a colour line that flickers (row 40), a two-frame blink and one odd frame. */
const FLICKER = [0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0];
const screen = (n) => picture((x, y) => {
  if (y >= 70 && y < 78 && y !== 73) return hash(x + n, y);
  if (y === 40 && x >= 30 && x < 38) return FLICKER[n] ? 2 : 6;
  if (y >= 10 && y < 12 && x < 20) return Math.floor(n / 4) % 2 ? 7 : 6;
  if (y === 90 && x === 5) return n === 9 ? 1 : 6;
  return 6;
});

test("[A:TOOL-989] analyze_motion: still rows, and the rhythm of the rows that change", () => {
  const { areas } = analyze(frames(16, screen), {});
  assert.deepEqual(areas.still, [[0, 9], [12, 39], [41, 69], [78, 89], [91, 99]]);
  const [blink, line, scroller, odd] = areas.changing;
  assert.equal(areas.changing.length, 4);
  assert.deepEqual(blink, { rows: [10, 11], columns: [0, 19], every: 4, changes: 3, pictures: 2 });
  assert.deepEqual(line, { rows: [40, 40], columns: [30, 37], every: "irregular", changes: FLICKER.filter((v, i) => i > 0 && v !== FLICKER[i - 1]).length, pictures: 2 });
  assert.deepEqual(scroller, { rows: [70, 77], columns: [0, 159], every: 1, changes: 15, moves: -1 });
  assert.deepEqual(odd, { rows: [90, 90], columns: [5, 5], every: "once", changes: 2, frame: 9, pictures: 2 });
});

test("[A:TOOL-989] analyze_motion: an unstable colour line above a scroller is an area of its own", () => {
  // The colour change on row 65 comes 0 to 7 cycles late, 8 pixels each, without a pattern.
  const delay = [3, 0, 5, 1, 6, 2, 0, 4, 7, 1, 3, 5, 0, 2, 6, 1];
  const split = (n) => picture((x, y) => {
    if (y >= 70 && y < 78) {
      // A black border beside the scroller, and a last row with one dot of two pixels.
      if (x < 8 || x >= 152) return 0;
      return y < 77 ? hash(x + n, y) : [100, 101].includes(x + n) ? 1 : 6;
    }
    return y === 65 ? (x >= 40 + 8 * delay[n] && x < 80 + 8 * delay[n] ? 2 : 6) : 6;
  });
  const { areas } = analyze(frames(16, split), {});
  assert.deepEqual(areas.changing, [
    { rows: [65, 65], columns: [40, 135], every: 1, changes: 15, pictures: 8 },
    { rows: [70, 77], columns: [8, 151], every: 1, changes: 15, moves: -1 },
  ]);
});

test("[A:TOOL-989] analyze_motion: the rhythm counts the frames that the stream lost", () => {
  const all = frames(17, screen);
  const kept = all.filter((_, n) => n !== 5);
  const { areas } = analyze(kept, { streamGaps: [{ afterIndex: 4, missing: 1 }] });
  assert.equal(areas.changing[0].every, 4);
  assert.equal(areas.changing[2].every, "irregular", "a frame without a picture may hide a change");
});

const writeSequence = (list, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-motion-areas-"));
  const files = list.map((frame, i) => {
    fs.writeFileSync(path.join(dir, frameFileName(i)), encodePng(frame.width, frame.height, indexedToRgba(frame.pixels, frame.width, frame.height)));
    return frameFileName(i);
  });
  fs.writeFileSync(path.join(dir, SEQUENCE_MANIFEST), JSON.stringify({ version: 1, backend: "vice", width: list[0].width, height: list[0].height, frameCount: files.length, files, frameNumbers: files.map((_, i) => i), framesMissingInStream: 0, streamGaps: [], incompleteFrames: [], ...extra }));
  return dir;
};
const run = async (args) => {
  const ctx = { client: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "vice" }) };
  const result = await graphicsModuleGroup.invoke("c64_graphics", { op: "analyze_motion", ...args }, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};

test("[A:TOOL-990] analyze_motion op: region limits the analysis and keeps the coordinates of the frame", async () => {
  // Bars move up through the upper half; the scroller below moves left.
  const mixed = (n) => picture((x, y) => (y < 60 ? hash(1, y + 2 * n) : y >= 70 && y < 78 ? hash(x + n, y) : 6));
  const sequenceDir = writeSequence(frames(10, mixed));
  const whole = (await run({ sequenceDir, scroll: true })).data;
  assert.equal(whole.scroll.vector[1], -2, "the bars outweigh the scroller");
  const { data } = await run({ sequenceDir, scroll: true, region: [10, 65, 100, 20], sprites: [[0, 0, 5, 5, 6]] });
  assert.deepEqual(data.scroll, { vector: [-1, 0], judderFrames: [], unmatchedFrames: [] });
  assert.deepEqual([data.bands, data.tearing], [undefined, []]);
  assert.deepEqual(data.still, [[65, 69], [78, 84]]);
  assert.deepEqual(data.changing, [{ rows: [70, 77], columns: [10, 109], every: 1, changes: 9, moves: -1 }]);
  assert.equal(data.sprites[0].visible, undefined);
  assert.equal(data.width, W, "the size is that of the frames");
  for (const region of [[0, 0, 161, 10], [0, 95, 10, 6]]) assert.match((await run({ sequenceDir, region })).result.content[0].text, /region reaches outside the 160x100 frame/);
  for (const region of [[0, 0, 0, 10], [0, 0, 10], [0, -1, 10, 10], "x"]) assert.equal((await run({ sequenceDir, region })).result.isError, true);
});

test("[A:TOOL-989] analyze_motion op: pictures that are not consecutive frames have no rhythm, and long lists are cut", async () => {
  const rows = (n) => picture((x, y) => (y % 2 === 0 && x === 0 ? n % 2 : 6));
  const { data } = await run({ sequenceDir: writeSequence(frames(6, rows), { framesMissingInStream: null }) });
  assert.equal(data.changing.total, 50);
  assert.equal(data.changing.first.length, 20);
  assert.deepEqual(data.changing.first[0], { rows: [0, 0], columns: [0, 0], changes: 5 });
  assert.equal(data.still.total, 50);
  assert.equal(data.rasterLineOfRow0, undefined);
});

test("analyze_motion op: the first row of a PAL VICE canvas is raster line 1", async () => {
  const canvas = { width: 504, height: 312, pixels: new Uint8Array(504 * 312) };
  assert.equal((await run({ sequenceDir: writeSequence([canvas]) })).data.rasterLineOfRow0, 1);
  assert.equal((await run({ sequenceDir: writeSequence([canvas], { backend: "c64u" }) })).data.rasterLineOfRow0, undefined);
});
