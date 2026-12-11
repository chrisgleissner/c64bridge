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

import { disabledOk, missingOk, pastOk, savememOk, shortOk } from "../scripts/hil/knowledge/cases/uci-control-reu.mjs";
const le2 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b.toString("latin1"); };
const rs = (status, n) => ({ status, timeout: false, respCount: n === null ? 0 : 4, resp: n === null ? "" : le2(n), afterBusy: 0x20 });
test("the REU verdicts fail when a status or a count is reverted", { skip: skipOnBun }, () => {
  assert.equal(pastOk(rs("00,OK", 0), rs("86,x", -3)), true);
  assert.equal(pastOk(rs("00,OK", 0), rs("86,x", -2)), false);
  assert.equal(pastOk(rs("00,OK", 0), rs("85,x", -3)), false);
  assert.equal(pastOk(rs("00,OK", 5), rs("86,x", -3)), false);
  assert.equal(missingOk(rs("85,x", -1)), true);
  assert.equal(missingOk(rs("85,x", -2)), false);
  assert.equal(missingOk(rs("84,x", -1)), false);
  assert.equal(disabledOk(rs("84,x", -2)), true);
  assert.equal(disabledOk(rs("84,x", -1)), false);
  assert.equal(disabledOk(rs("85,x", -2)), false);
  assert.equal(shortOk("81,INVALID PARAMS"), true);
  assert.equal(shortOk("00,OK"), false);
});
test("savememOk needs 00,OK, 65536 bytes with the running program at $801 and 87 for the bad path", { skip: skipOnBun }, () => {
  const prog = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const file = Buffer.alloc(65536); prog.copy(file, 0x801);
  const ok = { status: "00,OK" }, bad = { status: "87,DISK ERR" };
  assert.equal(savememOk(ok, bad, file, prog), true);
  assert.equal(savememOk({ status: "87,DISK ERR" }, bad, file, prog), false);
  assert.equal(savememOk(ok, bad, file.subarray(0, 65535), prog), false);
  assert.equal(savememOk(ok, bad, Buffer.alloc(65536), prog), false);
  assert.equal(savememOk(ok, { status: "00,OK" }, file, prog), false);
  assert.equal(savememOk(ok, bad, null, prog), false);
});
