import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { CONTROL, GROUP_A, GROUP_B, disabledOk, groupAChecks, groupBVerdicts, problems, PAYLOAD } from "../scripts/hil/knowledge/cases/uci-software-iec.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const entry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1] } : e);

test("the groups fit one program each", { skip: skipOnBun }, async () => {
  for (const g of [GROUP_A, GROUP_B]) { assert.ok(g.length <= 24); await assemble(uciProgram(g.map((e) => { const x = entry(e); return { bytes: x.bytes, after: x.after }; }), { stub: "* = $0801\n" })); }
});

test("problems lists every command whose status differs from the expectation", { skip: skipOnBun }, () => {
  const slots = Object.fromEntries(GROUP_A.map((e) => [entry(e).label, { timeout: false, status: "00,OK", statusHex: Buffer.from("00,OK").toString("hex"), resp: "", respCount: 0, afterBusy: 0x20 }]));
  assert.ok(Object.keys(problems(slots, GROUP_A)).length > 3);
  slots.unknown.statusHex = "04";
  assert.equal(problems(slots, GROUP_A).unknown, undefined);
});

test("group B verdicts need the positive control and both loads", { skip: skipOnBun }, () => {
  const want = Buffer.alloc(16, 7), seen = Buffer.concat([Buffer.alloc(16), want]), control = Buffer.from(CONTROL);
  assert.deepEqual(groupBVerdicts({}, seen, control, want), { control: true, loads: true });
  assert.equal(groupBVerdicts({}, seen, Buffer.alloc(16), want).control, false);
  assert.equal(groupBVerdicts({}, Buffer.alloc(32), control, want).loads, false);
  assert.equal(groupBVerdicts({ "ex.top": ["x"] }, seen, control, want).loads, false);
});

const prgOf = (addr, bytes) => Buffer.from([addr & 255, addr >> 8, ...bytes]);
test("groupAChecks passes on the expected state and each check fails when its evidence is reverted", { skip: skipOnBun }, () => {
  const pay = Buffer.from(PAYLOAD), saved = prgOf(0x4000, PAYLOAD), wrote = Buffer.from("HELLO");
  const names = groupAChecks({}, pay, pay, saved, wrote).map(([n]) => n);
  assert.equal(names.length, 5);
  const verdicts = (...args) => groupAChecks(...args).map(([, ok]) => ok);
  assert.deepEqual(verdicts({}, pay, pay, saved, wrote), [true, true, true, true, true]);
  const wrong = Buffer.from(pay); wrong[3] ^= 1;
  assert.deepEqual(verdicts({}, wrong, pay, saved, wrote), [false, true, true, true, true]);
  assert.deepEqual(verdicts({}, pay, wrong, saved, wrote), [false, true, true, true, true]);
  assert.deepEqual(verdicts({ "ex.load": ["x"] }, pay, pay, saved, wrote), [false, true, true, true, true]);
  assert.deepEqual(verdicts({ "su.verify_bad": ["x"] }, pay, pay, saved, wrote), [true, false, true, true, true]);
  assert.deepEqual(verdicts({ save: ["x"] }, pay, pay, saved, wrote), [true, true, false, true, true]);
  assert.deepEqual(verdicts({}, pay, pay, undefined, wrote), [true, true, false, true, true]);
  assert.deepEqual(verdicts({}, pay, pay, prgOf(0x4001, PAYLOAD), wrote), [true, true, false, true, true]);
  assert.deepEqual(verdicts({ chkout: ["x"] }, pay, pay, saved, wrote), [true, true, true, false, true]);
  assert.deepEqual(verdicts({}, pay, pay, saved, Buffer.from("HELL")), [true, true, true, false, true]);
  assert.deepEqual(verdicts({}, pay, pay, saved, undefined), [true, true, true, false, true]);
  assert.deepEqual(verdicts({ unknown: ["x"] }, pay, pay, saved, wrote), [true, true, true, true, false]);
});

test("disabledOk needs status 05 from both commands", { skip: skipOnBun }, () => {
  assert.equal(disabledOk({ identify: { statusHex: "05" }, load: { statusHex: "05" } }), true);
  assert.equal(disabledOk({ identify: { statusHex: "00" }, load: { statusHex: "05" } }), false);
  assert.equal(disabledOk({ identify: { statusHex: "05" }, load: { statusHex: "04" } }), false);
});
