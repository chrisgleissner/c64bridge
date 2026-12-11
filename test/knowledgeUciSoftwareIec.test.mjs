import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { CONTROL, GROUP_A, GROUP_B, groupBVerdicts, problems } from "../scripts/hil/knowledge/cases/uci-software-iec.mjs";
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
