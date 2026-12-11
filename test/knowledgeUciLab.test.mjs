import test from "#test/runner";
import assert from "#test/assert";
import { mismatch } from "../scripts/hil/knowledge/uci-lab.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const slot = (o = {}) => ({ timeout: false, status: "00,OK", resp: "", respCount: 0, statusHex: "", afterBusy: 0x20, ...o });

test("mismatch reports a timeout, a wrong status, response, count, status bytes and state", { skip: skipOnBun }, () => {
  assert.deepEqual(mismatch(slot(), { status: "00,OK", respCount: 0 }), []);
  assert.equal(mismatch(slot({ timeout: true }), {}).length, 1);
  assert.equal(mismatch(slot({ status: "21,UNKNOWN COMMAND" }), { status: "00,OK" }).length, 1);
  assert.equal(mismatch(slot({ resp: "x" }), { resp: "y" }).length, 1);
  assert.equal(mismatch(slot({ resp: "abc" }), { resp: /^a/ }).length, 0);
  assert.equal(mismatch(slot({ respCount: 5 }), { respCount: 4 }).length, 1);
  assert.equal(mismatch(slot({ statusHex: "04" }), { statusHex: "05" }).length, 1);
  assert.equal(mismatch(slot({ afterBusy: 0x30 }), { state: 0x20 }).length, 1);
});
