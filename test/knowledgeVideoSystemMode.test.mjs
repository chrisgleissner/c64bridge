import test from "node:test";
import assert from "node:assert/strict";
import * as P from "./helpers/viceVicCiaPrograms.mjs";
import { MODES, modeFailures } from "../scripts/hil/knowledge/cases/video-system-mode.mjs";

test("modeFailures accepts the table values and rejects a wrong line count or cycle count", () => {
  for (const m of MODES) assert.deepEqual(modeFailures(m, { cyclesPerFrame: m.cyclesPerLine * m.lines, highestRasterLine: m.lines - 1 }), []);
  const ntsc = MODES[0];
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 19656, highestRasterLine: 311 }).length, 2);
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 17095.18, highestRasterLine: 262 }).length, 0);
  assert.equal(modeFailures(ntsc, { cyclesPerFrame: 17095.86, highestRasterLine: 262 }).length, 1, "one bad line on a sync point");
});

test("the modes follow the served table: 65 x 263 for the 60 Hz modes, 63 x 312 for the 50 Hz modes", () => {
  for (const m of MODES) assert.deepEqual([m.cyclesPerLine, m.lines], /50/.test(m.mode) ? [63, 312] : [65, 263]);
});

test("startOutcome tells a program that never started from one that did not finish", async () => {
  const { startOutcome, startSentinel } = await import("../scripts/hil/knowledge/cases/video-system-mode.mjs");
  assert.match(startOutcome(startSentinel), /did not start/);
  assert.match(startOutcome(0), /started and did not finish/);
});

test("screenOffProgram clears DEN before the frame program and still assembles", async () => {
  const { screenOffProgram } = await import("../scripts/hil/knowledge/cases/video-system-mode.mjs");
  const { assemble } = await import("../scripts/hil/knowledge/device.mjs");
  const src = screenOffProgram(P.frameProgram);
  assert.ok(src.includes("and #$ef"), "DEN cleared");
  assert.ok(src.indexOf("and #$ef") > src.indexOf("no KERNAL IRQ"));
  assert.ok((await assemble(src + "\nfinish lda #$a5\n sta $cfff\nhang jmp hang\n")).prg.length > 0);
});
