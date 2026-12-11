import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { KNOWN, SCANNED, drvinfo, evaluateDrives, evaluateScan, freezeOk, powerOk, powerRestored, rebootOk, scanProgram, tableChecks } from "../scripts/hil/knowledge/cases/uci-control.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("the scan program assembles and skips exactly the defined command codes", { skip: skipOnBun }, async () => {
  const { prg } = await assemble(scanProgram());
  assert.ok(prg.length < 0x2000);
  assert.equal(SCANNED.length, 256 - KNOWN.size);
  assert.ok(!SCANNED.includes(0x05) && SCANNED.includes(0x04) && SCANNED.includes(0x0a));
});

test("evaluateScan lists every code whose status is not 21", { skip: skipOnBun }, () => {
  const mem = Buffer.alloc(512);
  for (const c of SCANNED) { mem[c] = 0x32; mem[0x100 + c] = 0x31; }
  assert.deepEqual(evaluateScan(mem).bad, []);
  mem[0x0a] = 0x30; mem[0x10a] = 0x30;
  assert.deepEqual(evaluateScan(mem).bad, ["$a:$30$30"]);
  // The second status byte alone decides: "2x" with another second byte is not "21".
  mem[0x0a] = 0x32; mem[0x10a] = 0x30;
  assert.deepEqual(evaluateScan(mem).bad, ["$a:$32$30"]);
  mem[0x0a] = 0x31; mem[0x10a] = 0x31;
  assert.deepEqual(evaluateScan(mem).bad, ["$a:$31$31"]);
});

test("evaluateDrives compares type, address and power with REST", { skip: skipOnBun }, () => {
  const rest = { drives: [{ a: { type: "1541", bus_id: 8, enabled: true } }, { b: { type: "1571", bus_id: 9, enabled: false } }, { "IEC Drive": { bus_id: 11 } }] };
  const info = drvinfo(String.fromCharCode(3, 0, 8, 1, 1, 9, 0, 0x0f, 11, 1));
  assert.equal(info.length, 3);
  assert.ok(evaluateDrives(info, rest)[0][1]);
  rest.drives[1].b.enabled = true;
  assert.ok(!evaluateDrives(info, rest)[0][1]);
});

test("evaluateDrives requires the SoftwareIEC drive entry and the drive order", { skip: skipOnBun }, () => {
  const rest = { drives: [{ a: { type: "1541", bus_id: 8, enabled: true } }, { b: { type: "1571", bus_id: 9, enabled: false } }] };
  const full = drvinfo(String.fromCharCode(3, 0, 8, 1, 1, 9, 0, 0x0f, 11, 1));
  assert.ok(evaluateDrives(full, rest)[0][1]);
  const noSoft = drvinfo(String.fromCharCode(2, 0, 8, 1, 1, 9, 0));
  assert.ok(!evaluateDrives(noSoft, rest)[0][1]);
  const swapped = drvinfo(String.fromCharCode(3, 1, 9, 0, 0, 8, 1, 0x0f, 11, 1));
  assert.ok(!evaluateDrives(swapped, rest)[0][1]);
  const wrongAddress = drvinfo(String.fromCharCode(3, 0, 10, 1, 1, 9, 0, 0x0f, 11, 1));
  assert.ok(!evaluateDrives(wrongAddress, rest)[0][1]);
});

const b2 = (...v) => Buffer.from(v);
test("freezeOk needs the menu open, a standing counter, the menu closed and a running counter", { skip: skipOnBun }, () => {
  const good = { opened: 200, a: b2(1, 2), b: b2(1, 2), closed: 404, c1: b2(1, 2), c2: b2(5, 2) };
  assert.equal(freezeOk(good), true);
  assert.equal(freezeOk({ ...good, opened: 404 }), false);
  assert.equal(freezeOk({ ...good, b: b2(2, 2) }), false);
  assert.equal(freezeOk({ ...good, closed: 200 }), false);
  assert.equal(freezeOk({ ...good, c2: b2(1, 2) }), false);
});

test("rebootOk needs a standing counter and the IRQ vector $EA31", { skip: skipOnBun }, () => {
  const good = { r1: b2(7, 1), r2: b2(7, 1), vec: b2(0x31, 0xea) };
  assert.equal(rebootOk(good), true);
  assert.equal(rebootOk({ ...good, r2: b2(8, 1) }), false);
  assert.equal(rebootOk({ ...good, vec: b2(0x34, 0x12) }), false);
  assert.equal(rebootOk({ ...good, vec: b2(0x31, 0x12) }), false);
  assert.equal(rebootOk({ ...good, vec: b2(0x34, 0xea) }), false);
});

test("tableChecks reports each failing label and leaves DECODE_TRACK out on the C64U", { skip: skipOnBun }, () => {
  const slots = { drvinfo: { resp: "x" }, "drvinfo.effective": { resp: "x" } };
  const verdict = (bad, sl = slots, target = "u64") => Object.fromEntries(tableChecks(bad, sl, target).map(([n, ok]) => [n.split(" ")[0], ok]));
  assert.deepEqual(Object.values(verdict({})), [true, true, true, true, true]);
  assert.equal(tableChecks({}, slots, "c64u").length, 4);
  assert.equal(verdict({ finish_capture: ["x"] }).FINISH_CAPTURE, false);
  assert.equal(verdict({ "decode_track.short": ["x"] }).DECODE_TRACK, false);
  assert.equal(verdict({ ramdisk: ["x"] }).GET_RAMDISKINFO, false);
  assert.equal(verdict({ read_rtc: ["x"] }).READ_RTC, false);
  assert.equal(verdict({ drvinfo: ["x"] }).GET_DRVINFO, false);
  assert.equal(verdict({ "drvinfo.configured": ["x"] }).GET_DRVINFO, false);
  assert.equal(verdict({}, { drvinfo: { resp: "x" }, "drvinfo.effective": { resp: "y" } }).GET_DRVINFO, false);
});

const drives = (a, b) => ({ drives: [{ a: { enabled: a } }, { b: { enabled: b } }] });
test("powerOk and powerRestored compare switch status, read-back and REST with the state before", { skip: skipOnBun }, () => {
  const state = { a: true, b: false }, keys = ["a", "b"];
  const sw = { "a.flip": { status: "00,OK" }, "a.read": { resp: "off" }, "b.flip": { status: "00,OK" }, "b.read": { resp: "on " } };
  assert.equal(powerOk(keys, state, sw, drives(false, true)), true);
  assert.equal(powerOk(keys, state, { ...sw, "a.flip": { status: "21,UNKNOWN COMMAND" } }, drives(false, true)), false);
  assert.equal(powerOk(keys, state, { ...sw, "b.read": { resp: "off" } }, drives(false, true)), false);
  assert.equal(powerOk(keys, state, sw, drives(true, true)), false);
  assert.equal(powerOk(keys, state, sw, drives(false, false)), false);
  assert.equal(powerRestored(drives(true, false), state), true);
  assert.equal(powerRestored(drives(false, false), state), false);
  assert.equal(powerRestored(drives(true, true), state), false);
});
