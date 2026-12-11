import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { GROUP_A, GROUP_B, evaluateHalt, haltProgram, problems } from "../scripts/hil/knowledge/cases/uci-software-iec.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const smp = (cycles) => { const c = 0xffffffff - cycles; return [c & 255, (c >> 8) & 255, (c >> 16) & 255, (c >>> 24) & 255]; };
const entry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1] } : e);

test("the groups fit one program each and the halt program assembles with and without U64_SAVEMEM", { skip: skipOnBun }, async () => {
  for (const g of [GROUP_A, GROUP_B]) { assert.ok(g.length <= 24); await assemble(uciProgram(g.map((e) => entry(e).bytes), { stub: "* = $0801\n" })); }
  for (const save of [true, false]) assert.ok((await assemble(haltProgram({ save }))).prg.length < 0x2000);
});

test("evaluateHalt needs spans of at least ten times the IDENTIFY span", { skip: skipOnBun }, () => {
  const m = Buffer.alloc(64);
  const put = (i, span) => { m.set(smp(1000), 16 * i); m.set(smp(1000 + span), 16 * i + 4); };
  put(0, 300); put(1, 90000); put(2, 40000);
  assert.ok(evaluateHalt(m, true).checks.every(([, ok]) => ok));
  put(2, 2000);
  assert.ok(!evaluateHalt(m, true).checks[0][1]);
  assert.ok(evaluateHalt(m, false).checks[0][1]);
});

test("problems lists every command whose status differs from the expectation", { skip: skipOnBun }, () => {
  const slots = Object.fromEntries(GROUP_A.map((e) => [entry(e).label, { timeout: false, status: "00,OK", statusHex: Buffer.from("00,OK").toString("hex"), resp: "", respCount: 0, afterBusy: 0x20 }]));
  assert.ok(Object.keys(problems(slots, GROUP_A)).length > 5);
  slots["part.add"].statusHex = "06";
  assert.equal(problems(slots, GROUP_A)["part.add"], undefined);
});
