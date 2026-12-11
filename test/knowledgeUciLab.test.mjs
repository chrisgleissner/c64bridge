import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { WAIT_BUSY_CLEAR, mismatch } from "../scripts/hil/knowledge/uci-lab.mjs";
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

// Runs the opcodes of the wait loop (ldx/ldy/lda immediate, lda absolute, and immediate, beq, bne, dex, dey, brk) on a
// minimal 6502 model; $DF1C returns `status(pollIndex)`. Returns the number of $DF1C reads and the final A.
async function runWait(status, countAt) {
  const { prg } = await assemble(`* = $c000\n${WAIT_BUSY_CLEAR("w", countAt)}\n brk\n`);
  const mem = new Uint8Array(65536);
  const org = prg[0] | (prg[1] << 8);
  mem.set(prg.subarray(2), org);
  let pc = org, a = 0, x = 0, y = 0, z = false, polls = 0;
  const setNZ = (v) => { z = v === 0; return v; };
  for (let steps = 0; steps < 5_000_000; steps++) {
    const op = mem[pc++];
    switch (op) {
      case 0xa2: x = setNZ(mem[pc++]); break;
      case 0xa0: y = setNZ(mem[pc++]); break;
      case 0xa9: a = setNZ(mem[pc++]); break;
      case 0xad: { const addr = mem[pc] | (mem[pc + 1] << 8); pc += 2; assert.equal(addr, 0xdf1c); a = setNZ(status(polls++)); break; }
      case 0xee: { const addr = mem[pc] | (mem[pc + 1] << 8); pc += 2; mem[addr] = setNZ((mem[addr] + 1) & 0xff); break; }
      case 0x29: a = setNZ(a & mem[pc++]); break;
      case 0xca: x = setNZ((x - 1) & 0xff); break;
      case 0x88: y = setNZ((y - 1) & 0xff); break;
      case 0xf0: { const d = (mem[pc++] << 24) >> 24; if (z) pc += d; break; }
      case 0xd0: { const d = (mem[pc++] << 24) >> 24; if (!z) pc += d; break; }
      case 0x00: return { polls, a, mem };
      default: assert.fail(`unexpected opcode ${op.toString(16)} at ${(pc - 1).toString(16)}`);
    }
  }
  return assert.fail("the wait did not end");
}

test("WAIT_BUSY_CLEAR returns as soon as CMD_BUSY is clear, ignores the other bits and reads $DF1C only", { skip: skipOnBun }, async () => {
  { const r = await runWait(() => 0xe0); assert.equal(r.polls, 1); assert.equal(r.a, 0); }
  assert.equal((await runWait((n) => (n < 5 ? 0x61 : 0xe0))).polls, 6);
  assert.equal((await runWait((n) => (n < 300 ? 0x61 : 0xe0))).polls, 301);
});

test("WAIT_BUSY_CLEAR gives up after 65536 reads when CMD_BUSY never clears", { skip: skipOnBun }, async () => {
  assert.equal((await runWait(() => 0x61)).polls, 65536);
});

test("WAIT_BUSY_CLEAR counts the polls that saw CMD_BUSY in a 16-bit counter", { skip: skipOnBun }, async () => {
  const count = (r) => r.mem[0x0200] | (r.mem[0x0201] << 8);
  assert.equal(count(await runWait(() => 0xe0, "$0200")), 0);
  assert.equal(count(await runWait((n) => (n < 5 ? 0x61 : 0xe0), "$0200")), 5);
  assert.equal(count(await runWait((n) => (n < 300 ? 0x61 : 0xe0), "$0200")), 300);
  assert.equal(count(await runWait(() => 0x61, "$0200")), 0);
});
