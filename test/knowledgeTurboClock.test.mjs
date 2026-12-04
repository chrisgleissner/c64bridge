import assert from "node:assert/strict";
import test from "node:test";
import { badTurboClockPoints } from "../scripts/hil/knowledge/cases/turbo-clock.mjs";

const speeds = [1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48];
const points = speeds.map((mhz, idx) => ({ idx, mhz, multiple: mhz - Number(idx >= 14), status: 1, interference: 0 }));

test("turbo clock verification expects all 16 speed indices and the two top speed deficits", () => {
  assert.deepEqual(badTurboClockPoints(points, "u64"), []);
  assert.notDeepEqual(badTurboClockPoints(points.slice(1), "u64"), []);
  assert.notDeepEqual(badTurboClockPoints(points.map((p) => ({ ...p, multiple: p.mhz })), "u64"), []);
  assert.notDeepEqual(badTurboClockPoints(points, "c64u"), []);
});

test("turbo clock verification rejects interference and speeds that never took effect", () => {
  assert.notDeepEqual(badTurboClockPoints([{ ...points[0], interference: 1 }, ...points.slice(1)], "u64"), []);
  assert.notDeepEqual(badTurboClockPoints([{ ...points[0], status: 255 }, ...points.slice(1)], "u64"), []);
});
