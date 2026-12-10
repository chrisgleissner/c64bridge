import test from "#test/runner";
import assert from "#test/assert";
import { freeCycles, freeCyclesProgram } from "../scripts/hil/knowledge/cases/upic-free-cycles.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("freeCycles multiplies the loop counts by 12 and reports median and relative spread", { skip: skipOnBun }, () => {
  const counts = Array.from({ length: 50 }, (_, i) => 17066 + (i === 0 ? -2 : i === 49 ? 2 : 0));
  const r = freeCycles(counts);
  assert.equal(r.median, 12 * 17066);
  assert.equal(r.min, 12 * 17064);
  assert.equal(r.max, 12 * 17068);
  assert.ok(Math.abs(r.spread - 48 / (12 * 17066)) < 1e-12);
});

test("the free-cycles program assembles and starts at the BASIC stub", { skip: skipOnBun }, async () => {
  const { prg } = await assemble(freeCyclesProgram());
  assert.equal(prg[0], 0x01);
  assert.equal(prg[1], 0x08);
  assert.ok(prg.length > 150 && prg.length < 600, `${prg.length} bytes`);
});
