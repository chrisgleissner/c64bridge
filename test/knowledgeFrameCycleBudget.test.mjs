import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { BLOCK_CYCLES, elapsedCycles, freePerFrame, program, workCycles } from "../scripts/hil/knowledge/cases/frame-cycle-budget.mjs";

test("workCycles follows the block structure of the loop", () => {
  assert.equal(workCycles(1, 0), BLOCK_CYCLES - 1);
  assert.equal(workCycles(0, 1), 256 * BLOCK_CYCLES + 3);
});

test("elapsedCycles adds the time since the last timer A underflow to the whole frames", () => {
  assert.equal(elapsedCycles(19656, 19655), 250 * 19656);
  assert.equal(elapsedCycles(19656, 19655 - 100), 250 * 19656 + 100);
});

test("freePerFrame is the whole frame when the loop got every cycle", () => {
  const frame = 19656, total = 250 * frame + 500;
  const blocks = Math.floor(total / BLOCK_CYCLES);
  const work = workCycles(blocks & 255, blocks >> 8);
  const r = [0, blocks & 255, blocks >> 8, (frame - 1 - 500) & 255, (frame - 1 - 500) >> 8];
  const free = freePerFrame(frame, r);
  assert.ok(Math.abs(free - (work / (total)) * frame) < 50, String(free));
  assert.ok(free < frame && free > frame - 2064 / 250 * 2 - 40, String(free));
});

test("the programs assemble", async () => {
  for (const v of ["off", "text", "sprites", "spread"]) assert.ok((await assemble(program(19656, v))).prg.length > 0);
});

test("budgetFailures compares the sprite figures with the document and requires the whole frame without a screen", async () => {
  const { budgetFailures } = await import("../scripts/hil/knowledge/cases/frame-cycle-budget.mjs");
  const ok = { off: 19656, text: 18589, sprites: 17795, spread: 17527 };
  assert.deepEqual(budgetFailures("PAL", 19656, ok), []);
  assert.equal(budgetFailures("PAL", 19656, { ...ok, sprites: 17783 }).length, 1);
  assert.equal(budgetFailures("PAL", 19656, { ...ok, spread: 17500 }).length, 1);
  assert.equal(budgetFailures("PAL", 19656, { ...ok, off: 19600 }).length, 1);
});
