import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../scripts/hil/knowledge/cases/cpu-interrupts.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";

test("every program assembles and the branch loops stay in one page", async () => {
  for (const src of [C.flagsProgram(), C.costProgram(), C.branchProgram("taken"), C.branchProgram("notTaken"), C.undocProgram()]) {
    const { prg, symbols } = await assemble(src);
    assert.ok(prg.length > 100);
    if (symbols.get("loop")) assert.equal(symbols.get("loop") >> 8, symbols.get("t") >> 8);
  }
});

test("bFlagFailures: B in the pushed status of an IRQ or NMI, or missing in BRK, fails", () => {
  const ok = { irq: { pushed: 0x20 }, nmi: { pushed: 0x28 }, brk: { pushed: 0x38 } };
  assert.deepEqual(C.bFlagFailures(ok), []);
  assert.equal(C.bFlagFailures({ ...ok, irq: { pushed: 0x30 } }).length, 1);
  assert.equal(C.bFlagFailures({ ...ok, nmi: { pushed: 0x30 } }).length, 1);
  assert.equal(C.bFlagFailures({ ...ok, brk: { pushed: 0x28 } }).length, 1);
});

test("decimalFailures: a cleared D flag or a binary ADC result in a handler fails", () => {
  const row = { inHandler: 0x2c, pushed: 0x28, adc: 0x10 };
  const ok = { irq: row, nmi: row, brk: row };
  assert.deepEqual(C.decimalFailures(ok), []);
  assert.equal(C.decimalFailures({ ...ok, irq: { ...row, inHandler: 0x24 } }).length, 1);
  assert.equal(C.decimalFailures({ ...ok, nmi: { ...row, adc: 0x0a } }).length, 1);
});

test("costFailures: 7 cycles of interrupt sequence over the 15-cycle handler", () => {
  const t = (extra, irqs = 1) => ({ extra, irqs });
  assert.deepEqual(C.costFailures([t(22), t(22)]), []);
  assert.equal(C.costFailures([t(21)]).length, 1);
  assert.equal(C.costFailures([t(22, 2)]).length, 1);
});

test("branchExpected sums to the IRQ count; the taken branch gives one cycle of the loop to the next instruction", () => {
  for (const v of ["taken", "notTaken"]) assert.equal(Object.values(C.branchExpected(v)).reduce((a, b) => a + b, 0), C.BRANCH_LOOP[v].irqs);
  assert.equal(C.branchExpected("taken")[0x04], 40);
  assert.equal(C.branchExpected("taken")[0x05], 60);
  assert.equal(C.branchExpected("notTaken")[0x04], 44);
});

test("branchFailures: the expected histogram passes; a poll after the taken branch fails", () => {
  const hist = (o) => { const h = new Array(256).fill(0); for (const [k, v] of Object.entries(o)) h[Number(k)] = v; return h; };
  const taken = hist(C.branchExpected("taken"));
  assert.deepEqual(C.branchFailures("taken", taken), []);
  const normal = hist({ 0x02: 40, 0x04: 60, 0x05: 40, 0x06: 40, 0x00: 60 }); // polled like any 3-cycle instruction
  assert.ok(C.branchFailures("taken", normal).some((x) => /\$04/.test(x)));
  assert.equal(C.branchFailures("notTaken", hist(C.branchExpected("notTaken"))).length, 0);
  assert.ok(C.branchFailures("notTaken", hist(C.branchExpected("taken"))).length > 0);
});

test("model: results of known undocumented opcode cases", () => {
  // SLO $C1 << 1 = $82 carry 1, A = $35 | $82 = $B7
  assert.deepEqual(C.model("SLO", { a: 0x35, x: 0, m: 0xc1, p: 0 }), { A: 0xb7, X: 0, M: 0x82, P: 0x81 });
  // DCP: M = $40, A = $40: Z and C set
  assert.deepEqual(C.model("DCP", { a: 0x40, x: 0, m: 0x41, p: 0 }), { A: 0x40, X: 0, M: 0x40, P: 0x03 });
  // AXS: (A & X) - 5 = $0F - 5 = $0A, C set
  assert.deepEqual(C.model("AXS", { a: 0xff, x: 0x0f, m: 5, p: 0 }), { A: 0xff, X: 0x0a, M: 5, P: 0x01 });
  // ISC: M = $10, A = $10 - $10 - 0 with C = 1 -> $00, Z and C set
  assert.deepEqual(C.model("ISC", { a: 0x10, x: 0, m: 0x0f, p: 0x01 }), { A: 0x00, X: 0, M: 0x10, P: 0x03 });
});

test("undocFailures compares every vector with the model", () => {
  const m = Buffer.alloc(0x210);
  C.UNDOC.forEach(([name, , v], i) => { const r = C.model(name, v); m[i * 4] = r.A; m[i * 4 + 1] = r.X; m[i * 4 + 2] = r.P | 0x30; m[i * 4 + 3] = r.M; });
  assert.deepEqual(C.undocFailures(m), []);
  m[3 * 4] ^= 1;
  assert.equal(C.undocFailures(m).length, 1);
});
