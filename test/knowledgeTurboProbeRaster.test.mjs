import test from "node:test";
import assert from "node:assert/strict";
import { expectedRatio, rasterTimingFailures } from "../scripts/hil/knowledge/cases/turbo-probe.mjs";

test("rasterTimingFailures: a speed that keeps the 1 MHz loop time and a wrong frame fail", () => {
  const speeds = Array.from({ length: 16 }, (_, idx) => ({ idx, ratio: expectedRatio(idx), frames: [19656, 19656, 19656] }));
  assert.deepEqual(rasterTimingFailures(speeds), []);
  assert.equal(rasterTimingFailures(speeds.map((s) => (s.idx === 5 ? { ...s, ratio: 1 } : s))).length, 1);
  assert.equal(rasterTimingFailures(speeds.map((s) => (s.idx === 15 ? { ...s, frames: [418, 418, 418] } : s))).length, 1);
});
