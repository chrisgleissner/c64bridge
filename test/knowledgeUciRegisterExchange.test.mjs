import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { evaluateFreeze, evaluateIrq, evaluateRegisters, evaluateSlow, evaluateTable, programA, programB, programC, programD, programE } from "../scripts/hil/knowledge/cases/uci-register-exchange.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("the five programs of uci-register-exchange assemble below $4000 and leave the result area free", { skip: skipOnBun }, async () => {
  for (const make of [programA, programB, programC, programD, programE]) {
    const { prg } = await assemble(make());
    assert.ok(prg.length > 100 && prg.length < 0x3000, `${make.name}: ${prg.length} bytes`);
  }
});

const slot = (o) => ({ afterBusy: 0x20, end: 0, timeout: false, blocks: 1, respCount: 0, statCount: 0, resp: "", status: "00,OK", ...o });
const goodTable = () => ({
  "dos.identify": slot({ resp: "ULTIMATE-II DOS V1.2", respCount: 20 }),
  "dos.read_dir": slot({ blocks: 5 }),
  "noreply.dos": slot({ afterBusy: 0, status: "" }), "noreply.control": slot({ afterBusy: 0, status: "" }),
  "mask.0x11": slot({ resp: "ULTIMATE-II DOS V1.2" }), "mask.0x23": slot({ resp: "ULTIMATE-II NETWORK INTERFACE V1.0" }),
  "mask.0x44": slot({ resp: "CONTROL TARGET V1.1" }), "mask.0x76": slot({ resp: "ULTIMATE HTTP TARGET V1.0" }),
  echo895: slot({ respCount: 895, resp: "\u0001ðAAAA" }), echo600: slot({ respCount: 600 }),
  "tcp.localhost": slot({ respCount: 1, status: "00,OK" }),
  "file.create": slot({}), "stat.ascii": slot({}), "stat.petscii": slot({ status: "82,FILE NOT FOUND" }), "file.delete": slot({}),
});
const failing = (checks) => checks.filter(([, ok]) => !ok).map(([k]) => k);

test("evaluateTable passes the documented replies and fails each statement when its reply changes", { skip: skipOnBun }, () => {
  assert.deepEqual(failing(evaluateTable(goodTable())), []);
  const bad = (edit) => { const t = goodTable(); edit(t); return failing(evaluateTable(t)); };
  assert.equal(bad((t) => { t["noreply.dos"].afterBusy = 0x20; }).length, 1);
  assert.equal(bad((t) => { t["mask.0x23"].resp = "ULTIMATE-II DOS V1.2"; }).length, 1);
  assert.equal(bad((t) => { t.echo895.respCount = 896; }).length, 1);
  assert.equal(bad((t) => { t["tcp.localhost"] = slot({ status: "84,UNRESOLVED HOST" }); }).length, 1);
  assert.equal(bad((t) => { t["stat.petscii"].status = "00,OK"; }).length, 1);
  assert.equal(bad((t) => { t["dos.read_dir"].blocks = 1; }).length, 1);
});

test("evaluateIrq requires $49 until acknowledged, one IRQ entry, no NMI and no IRQ without $20 in the push", { skip: skipOnBun }, () => {
  const m = Buffer.alloc(0x100);
  for (let i = 0; i < 3; i++) m.set([0x49, 0x49, 1, 0xc9, 0x20, 0x20], 8 * i);
  m.set([0xc9, 0xc9, 0xc9], 0xe0);
  assert.deepEqual(failing(evaluateIrq(m)), []);
  const edit = (f) => { const x = Buffer.from(m); f(x); return failing(evaluateIrq(x)); };
  assert.equal(edit((x) => { x[0xf0] = 1; }).length, 1);
  assert.equal(edit((x) => { x[11] = 0x49; }).length, 1);
  assert.equal(edit((x) => { x[0xe1] = 0x49; }).length, 1);
  assert.equal(edit((x) => { x[8] = 0xc9; }).length, 1);
});

const regs = () => {
  const m = Buffer.alloc(0x200);
  m.set([0x00, 0, 0, 0x11, 0xe0, 20, 0x60, 5, 0x20, 0x00, 0x04, 0, 0x00, 0x55, 0x12, 0x30, 0x55, 0, 0x55, 0x55], 0);
  m[0x13] = 0x55; m[0x12] = 0x4c; m[0x16] = 0xf0; m[0x14] = 0x19; m[0x15] = 0x11; m[0xfe] = 0;
  m.write("ULTIMATE-II DOS V1.2", 0x100, "latin1"); m.write("00,OK", 0x180, "latin1");
  return m;
};
test("evaluateRegisters passes the register trace and fails when a bit or a byte is wrong", { skip: skipOnBun }, () => {
  assert.deepEqual(failing(evaluateRegisters(regs())), []);
  const edit = (f) => { const x = regs(); f(x); return failing(evaluateRegisters(x)); };
  assert.equal(edit((x) => { x[3] = 0x10; }).length, 1);
  assert.equal(edit((x) => { x[0xa] = 0xc4; }).length, 1);
  assert.equal(edit((x) => { x[0xe] = 0x10; }).length, 1);
  assert.equal(edit((x) => { x[0x16] = 0xe0; }).length, 1);
  assert.equal(edit((x) => { x[0x12] = 0x55; }).length, 1);
  assert.equal(edit((x) => { x[0x10] = 0; }).length, 1);
  assert.equal(edit((x) => { x[0x15] = 0x19; }).length, 1);
});

// A sample is TA lo, TA hi, TB lo, TB hi of a down counter; elapsed cycles = difference of 32-bit counts.
const smp = (cycles) => { const c = 0xffffffff - cycles; return [c & 255, (c >> 8) & 255, (c >> 16) & 255, (c >>> 24) & 255]; };
test("evaluateFreeze separates a stalled CPU from a running one", { skip: skipOnBun }, () => {
  const m = Buffer.alloc(0x100);
  const put = (at, c) => m.set(smp(c), at);
  const ref = 18_000_000;
  // variant 0 and 3: no stall; 1: stalled; 2: runs to the write, stalls there.
  for (const [i, push, rest] of [[0, 20, ref], [1, ref, 10], [2, 20, 10], [3, 20, ref]]) { put(16 * i, 1000); put(16 * i + 4, 1000 + push); put(16 * i + 8, 1000 + push + rest); }
  put(48 + 4, 1000 + 30);
  put(16 * 2 + 12, 1000 + 40); put(0x80, 1000 + 40 + ref);
  assert.deepEqual(failing(evaluateFreeze(m).checks), []);
  put(16 + 4, 1000 + 20); put(16 + 8, 1000 + 20 + ref);
  assert.equal(failing(evaluateFreeze(m).checks).length, 1);
});

test("evaluateSlow requires seconds of busy, an advancing jiffy clock, ERROR on a second push and the connect status", { skip: skipOnBun }, () => {
  const m = Buffer.alloc(0x200);
  m.set([...smp(0), 100, 0x10, 112, 0x19, 0x11], 0);
  m.set(smp(18_000_000), 0x10);
  m[0xb] = 29; m.write("11,ERROR ON CONNECT: 113", 0x100, "latin1");
  assert.deepEqual(failing(evaluateSlow(m).checks), []);
  const edit = (f) => { const x = Buffer.from(m); f(x); return failing(evaluateSlow(x).checks); };
  assert.equal(edit((x) => { x[5] = 0x20; }).length, 1);
  assert.equal(edit((x) => { x[6] = 100; }).length, 1);
  assert.equal(edit((x) => { x[7] = 0x11; }).length, 1);
});

test("program C waits for CMD_BUSY to clear before it samples the data-last status that evaluateRegisters checks", { skip: skipOnBun }, async () => {
  const { WAIT_BUSY_CLEAR } = await import("../scripts/hil/knowledge/uci-lab.mjs");
  const without = (await assemble(programC())).prg.length;
  assert.ok(programC().includes(WAIT_BUSY_CLEAR("c1b", "$c817")));
  assert.ok(without > 0);
});

test("the wait in data-last must end before its bound; the count is read from $C817/$C818", { skip: skipOnBun }, async () => {
  const { busyPolls } = await import("../scripts/hil/knowledge/cases/uci-register-exchange.mjs");
  const m = new Uint8Array(0x200); m[0x17] = 0x2c; m[0x18] = 1;
  assert.equal(busyPolls(m), 300);
  m[0x17] = 0xff; m[0x18] = 0xff;
  assert.equal(busyPolls(m), 0xffff);
});
