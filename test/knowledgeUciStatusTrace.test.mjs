import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { REPEAT, evaluate, outside, program, readTrace } from "../scripts/hil/knowledge/cases/uci-status-trace.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const mem = (entries) => { const m = Buffer.alloc(0x400); for (const [at, v, n] of entries) m[at + v] = n; return m; };

test("the trace program assembles", { skip: skipOnBun }, async () => { await assemble(program()); });

test("a clean trace passes in both styles", { skip: skipOnBun }, () => {
  const m = mem([[0, 0x11, 50], [0, 0xe0, 20], [0x100, 0xe0, REPEAT], [0x200, 0x11, 50], [0x200, 0xe0, 20], [0x300, 0xe0, REPEAT]]);
  const r = evaluate(readTrace(m));
  assert.deepEqual(r.sta.outside, []);
  assert.equal(r.sta.torn.length + r.inc.torn.length, 0);
  assert.ok(r.sta.reached && r.inc.reached);
});

test("a first data read of $61 is torn and is outside the public order", { skip: skipOnBun }, () => {
  const m = mem([[0x100, 0xe0, REPEAT - 1], [0x100, 0x61, 1], [0, 0x61, 1], [0x300, 0xe0, REPEAT], [0x200, 0xe0, 3]]);
  const r = evaluate(readTrace(m));
  assert.deepEqual(r.sta.torn, ["$61"]);
  assert.deepEqual(r.sta.outside, ["$61"]);
  assert.deepEqual(r.inc.torn, []);
});

test("a trace that never reaches a data state is reported", { skip: skipOnBun }, () => {
  const r = evaluate(readTrace(Buffer.alloc(0x400)));
  assert.equal(r.sta.reached, false);
  assert.deepEqual(outside({ 0x00: 1, 0x7f: 2 }), [0x7f]);
});

test("traceOk fails on a value outside the public order, a torn read or an unreached push", { skip: skipOnBun }, async () => {
  const { traceOk } = await import("../scripts/hil/knowledge/cases/uci-status-trace.mjs");
  const good = { reached: true, torn: [], outside: [] };
  assert.equal(traceOk(good), true);
  assert.equal(traceOk({ ...good, outside: ["$44"] }), false);
  assert.equal(traceOk({ ...good, torn: ["$61"] }), false);
  assert.equal(traceOk({ ...good, reached: false }), false);
});
