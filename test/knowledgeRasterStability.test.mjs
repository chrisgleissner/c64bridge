import test from "node:test";
import assert from "node:assert/strict";
import { CYCLES_PER_LINE, LINES, block, blockLine, controlProgram, cyclesOf, doubleProgram, edgeSpread, padCycles, rowEdges } from "../scripts/hil/knowledge/cases/raster-stability.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";

test("padCycles gives exactly n cycles for every n of 2 or more and refuses 1", () => {
  for (let n = 2; n < 80; n++) assert.equal(cyclesOf(padCycles(n)), n, `n=${n}`);
  assert.deepEqual(padCycles(0), []);
  assert.throws(() => padCycles(1));
});

test("every raster line of the block takes 63 cycles, with the black-to-white write first and the white-to-black write 22 cycles later", () => {
  const line = blockLine();
  assert.equal(cyclesOf(line), CYCLES_PER_LINE);
  assert.equal(line[0].asm, "sty $d020");
  const stx = line.findIndex((i) => i.asm === "stx $d020");
  assert.equal(cyclesOf(line.slice(0, stx)), 22);
  assert.equal(cyclesOf(block()), CYCLES_PER_LINE * LINES);
});

test("the double IRQ and control programs assemble for the delays of the sweep", async () => {
  for (const cnt of [6, 10]) for (const pad of [2, 6]) assert.ok((await assemble(doubleProgram({ cnt, pad, lead: 12 }))).prg.length > 600);
  for (const mainLoop of ["jmp", "inc"]) assert.ok((await assemble(controlProgram({ lead: 12, mainLoop }))).prg.length > 600);
});

// A 384-pixel row of 4-bit pixels, low nibble first: black (0) up to x0, white (1) from x0 to x1, black again.
const row = (x0, x1) => {
  const out = Buffer.alloc(192 + 12);
  for (let x = 0; x < 384; x++) { const v = x >= x0 && x < x1 ? 1 : 0; out[12 + (x >> 1)] |= x & 1 ? v << 4 : v; }
  return out;
};

test("rowEdges finds the two colour changes of a row, also at an odd x, and rejects a row without two changes", () => {
  assert.deepEqual(rowEdges(row(100, 276), 12, 384), [100, 276]);
  assert.deepEqual(rowEdges(row(101, 277), 12, 384), [101, 277]);
  assert.equal(rowEdges(row(0, 0), 12, 384), null);
  assert.equal(rowEdges(row(100, 384), 12, 384), null);
});

test("edgeSpread is the span of the first edge over all rows of the frames that have every row, and ignores incomplete frames", () => {
  const full = (x0) => Array.from({ length: LINES }, (_, i) => ({ row: i, x0, x1: x0 + 176 }));
  assert.equal(edgeSpread([full(100), full(100)]).spread, 0);
  assert.equal(edgeSpread([full(100), full(108)]).spread, 8);
  assert.equal(edgeSpread([full(100), full(116).slice(1)]).spread, 0);
  assert.ok(Number.isNaN(edgeSpread([full(100).slice(2)]).spread));
});

import { parseRasterText, rasterFailures } from "../scripts/hil/knowledge/cases/raster-stability.mjs";
import fs from "node:fs";

test("rasterFailures accepts the measured pattern and rejects each deviation of any setting", () => {
  const served = { settings: 5, measurable: 4, spread: 0, others: 2, low: 8, high: 16, minFrames: 90, loop: "jmp", control: 16, controlCycles: 2 };
  const d = (spread, different, frames = 178, complete = 99) => ({ label: `s${spread}-${different}`, spread, different, frames, complete });
  const doubles = [d(0, 48), d(0, 0), d(8, 178), d(16, 126), { ...d(0, 0), spread: NaN, complete: 99 }];
  const controls = [{ mainLoop: "jmp", spread: 16 }, { mainLoop: "inc", spread: 40 }];
  assert.deepEqual(rasterFailures(doubles, controls, served), []);
  // The zero-spread setting with reads that never differ is checked as well as the partial one.
  assert.equal(rasterFailures([d(0, 48), d(8, 0), d(8, 178), d(16, 126), doubles[4]], controls, served)[0][0], "GDEV-023");
  // A setting that is not in the served spread range fails, in either direction (this was not checked for settings whose reads do not always differ).
  assert.match(rasterFailures([d(0, 48), d(0, 0), d(8, 178), d(24, 126), doubles[4]], controls, served).map((x) => x[1]).join(), /24 px/);
  assert.match(rasterFailures([d(0, 48), d(0, 0), d(4, 0), d(16, 126), doubles[4]], controls, served).map((x) => x[1]).join(), /4,16 px/);
  assert.match(rasterFailures([...doubles, d(8, 0)], controls, served).map((x) => x[1]).join(), /6 settings/);
  assert.equal(rasterFailures(doubles, [{ mainLoop: "jmp", spread: 8 }], served)[0][0], "GDEV-027");
  assert.equal(rasterFailures(doubles.map((x) => ({ ...x, complete: 20 })), controls, served).filter((x) => x[0] === "GDEV-027")[0][0], "GDEV-027");
});

test("parseRasterText reads the counts and spreads of the served GDEV-023 statement", () => {
  const served = parseRasterText(fs.readFileSync(new URL("../data/gamedev/techniques.md", import.meta.url), "utf8"));
  assert.deepEqual(served, { settings: 20, measurable: 19, minFrames: 90, spread: 0, others: 17, low: 8, high: 16, loop: "jmp", control: 16, controlCycles: 2 });
});
