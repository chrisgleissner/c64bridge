import test from "#test/runner";
import assert from "#test/assert";
import { count, judgeLoad } from "../scripts/hil/knowledge/cases/uci-control-reu.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const le = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b.toString("latin1"); };
const slot = (n, status, text = "LOADED") => ({ timeout: false, status, resp: le(n) + text, respCount: 4 + text.length, afterBusy: 0x20 });

test("count reads a signed little-endian count and judgeLoad compares status and count", { skip: skipOnBun }, () => {
  assert.equal(count(le(-3)), -3);
  assert.deepEqual(judgeLoad(slot(32, "00,OK"), { status: "00,OK", count: 32 }), []);
  assert.equal(judgeLoad(slot(31, "00,OK"), { status: "00,OK", count: 32 }).length, 1);
  assert.equal(judgeLoad(slot(32, "85,X"), { status: "00,OK", count: 32 }).length, 1);
  assert.equal(judgeLoad({ ...slot(32, "00,OK"), respCount: 2 }, { status: "00,OK", count: 32 }).length, 1);
});
