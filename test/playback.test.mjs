import test from "#test/runner";
import assert from "#test/assert";
import { distinctPictures, durations, parseSequence, realRate, stepsOf } from "../src/assets/playback.js";

test("[A:TOOL-999t] a sequence has ranges, a rate and a play mode, and spreads video frames evenly", () => {
  assert.deepEqual(parseSequence("1-3 walk 2-1 @10fps pingpong".split(" ")), { refs: ["1", "2", "3", "walk", "2", "1"], timing: { fps: 10 }, mode: "pingpong" });
  assert.deepEqual(parseSequence(["a"]), { refs: ["a"], timing: { fps: 8 }, mode: "loop" });
  assert.deepEqual(stepsOf({ frames: [0, 1, 2, 3], mode: "pingpong" }), [0, 1, 2, 3, 2, 1]);
  assert.deepEqual(durations({ fps: 10 }, 50, 3), [5, 5, 5]);
  const uneven = durations({ fps: 12 }, 50, 12);
  assert.equal(uneven.reduce((a, b) => a + b), 50);
  assert.ok(uneven.every((n) => n === 4 || n === 5), uneven.join());
  assert.deepEqual([realRate({ fps: 10 }), realRate({ videoFrames: 6 })], [{ pal: 10, ntsc: 10 }, { pal: 8.33, ntsc: 10 }]);
  assert.deepEqual(parseSequence(["@60fps"]).timing, { fps: 60 });
  assert.throws(() => parseSequence(["@61fps"]), /1 to 60/);
  assert.equal(durations({ fps: 60 }, 60, 60).filter((n) => n === 1).length, 60);
  const skipped = durations({ fps: 60 }, 50, 60);
  assert.deepEqual([skipped.filter((n) => n === 1).length, skipped.filter((n) => n === 0).length], [50, 10], "PAL shows 50 of 60 in the same second");
  assert.throws(() => parseSequence(["1-200"]), /127/);
  assert.deepEqual(distinctPictures([[1], [2], [1]]).index, [0, 1, 0]);
});
