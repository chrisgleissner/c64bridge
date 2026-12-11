import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { GROUP_A, GROUP_B, problems } from "../scripts/hil/knowledge/cases/uci-software-iec.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const entry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1] } : e);

test("the groups fit one program each", { skip: skipOnBun }, async () => {
  for (const g of [GROUP_A, GROUP_B]) { assert.ok(g.length <= 24); await assemble(uciProgram(g.map((e) => entry(e).bytes), { stub: "* = $0801\n" })); }
});

test("problems lists every command whose status differs from the expectation", { skip: skipOnBun }, () => {
  const slots = Object.fromEntries(GROUP_A.map((e) => [entry(e).label, { timeout: false, status: "00,OK", statusHex: Buffer.from("00,OK").toString("hex"), resp: "", respCount: 0, afterBusy: 0x20 }]));
  assert.ok(Object.keys(problems(slots, GROUP_A)).length > 3);
  slots.unknown.statusHex = "04";
  assert.equal(problems(slots, GROUP_A).unknown, undefined);
});
