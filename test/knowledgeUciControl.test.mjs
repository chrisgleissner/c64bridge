import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { KNOWN, SCANNED, drvinfo, evaluateDrives, evaluateScan, scanProgram } from "../scripts/hil/knowledge/cases/uci-control.mjs";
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
