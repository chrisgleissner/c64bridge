import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { check, groupA, groupB, groupC, groupD, groupE, groupF, groupF2, groupG, groupH } from "../scripts/hil/knowledge/cases/uci-http.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("every group of uci-http has at most 24 commands and assembles", { skip: skipOnBun }, async () => {
  const url = (p) => `http://192.168.1.185:8080${p}`;
  for (const g of [groupA, groupB, groupC, groupD, groupE, groupF, groupF2, (u) => groupG(u, "http://192.168.1.185:9/"), groupH]) {
    const entries = g(url);
    assert.ok(entries.length <= 24, `${entries.length} commands`);
    await assemble(uciProgram(entries.map((x) => ({ bytes: x.bytes, after: x.after })), { stub: "* = $0801\n" }));
  }
});

test("the two verb groups cover all nine verbs once", { skip: skipOnBun }, () => {
  const url = (p) => p;
  const names = [...groupF(url), ...groupF2(url)].filter((x) => x.label.startsWith("create.")).map((x) => x.label);
  assert.equal(names.length, 9);
  assert.equal(new Set(names).size, 9);
});

test("check reports a wrong status and a wrong response", { skip: skipOnBun }, () => {
  const slot = { timeout: false, status: "000 OK", resp: "\0", respCount: 1, statTotal: 6 };
  assert.deepEqual(check(slot, { status: "000 OK", resp: "\0" }), []);
  assert.ok(check({ ...slot, status: "500 X" }, { status: "000 OK" }).length >= 1);
  assert.ok(check({ ...slot, resp: "\u0001" }, { status: "000 OK", resp: "\0" }).length >= 1);
  assert.ok(check(slot, { status: "000 OK", statusCount: 7 }).length >= 1);
});
