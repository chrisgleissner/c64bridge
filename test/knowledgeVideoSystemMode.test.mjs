import test from "node:test";
import assert from "node:assert/strict";
import { MODES, modeFailures } from "../scripts/hil/knowledge/cases/video-system-mode.mjs";

test("modeFailures accepts the table values and rejects a wrong line count or cycle count", () => {
  for (const m of MODES) assert.deepEqual(modeFailures(m, { cyclesPerFrame: m.cyclesPerLine * m.lines, highestRasterLine: m.lines - 1 }), []);
  const ntsc = MODES[0];
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 19656, highestRasterLine: 311 }).length, 2);
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 17095.4, highestRasterLine: 262 }).length, 0);
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 17096, highestRasterLine: 262 }).length, 1);
});

test("the modes follow the served table: 65 x 263 for the 60 Hz modes, 63 x 312 for the 50 Hz modes", () => {
  for (const m of MODES) assert.deepEqual([m.cyclesPerLine, m.lines], /50/.test(m.mode) ? [63, 312] : [65, 263]);
});

test("startOutcome tells a program that never started from one that did not finish", async () => {
  const { startOutcome, startSentinel } = await import("../scripts/hil/knowledge/cases/video-system-mode.mjs");
  assert.match(startOutcome(startSentinel), /did not start/);
  assert.match(startOutcome(0), /started and did not finish/);
});
