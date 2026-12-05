// The READ_SOCKET waiting routine of data/ultimate/networking.md, assembled with the server's assembler package and run on the
// 6502-toolkit CPU emulator. uci_cmd is replaced by a model that answers with the status texts of the firmware source
// (network_target.cc, read_socket) and advances the jiffy clock like a READ that takes `readJiffies`.
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { assemblyToPrgDetailed } from "6502-toolkit/assembler";
import { blockWith } from "./gdevSupport.mjs";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { readDoc, section } from "../helpers/knowledgeDocs.mjs";

const BLOCK = blockWith(section(readDoc("data/ultimate/networking.md"), "## Waiting for socket data"), "wait_data:");
const EMPTY = "02,NO DATA: 11";

async function run(replies, { limit = 30, readJiffies = 0, source = BLOCK } = {}) {
  const built = assemblyToPrgDetailed(`cmdp = $fb\nrbuf = $c000\nsbuf = $c100\n* = $1000\n${source}\nuci_cmd:\n        sta $d7ff\n        rts\n`, { fileName: "wait.asm" });
  const prg = built.prg;
  const mem = new Uint8Array(65536);
  mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  let reads = 0;
  let jiffy = 250; // the low byte wraps during the wait
  let polls = 0;
  const cpu = new Cpu6502(mem, {
    read: (a) => {
      if (a !== 0xa2) return undefined;
      if (++polls % 8 === 0) jiffy += 1;
      return jiffy & 0xff;
    },
    write: (a) => {
      if (a !== 0xd7ff) return;
      const [status, count = 0xffff] = replies[Math.min(reads, replies.length - 1)];
      reads += 1;
      jiffy += readJiffies;
      mem.set([...status].map((c) => c.charCodeAt(0)), 0xc100);
      mem.set([count & 0xff, count >> 8], 0xc000);
    },
  });
  const start = jiffy;
  cpu.call(new Map(built.symbols).get("wait_data"), { x: limit });
  return { carry: cpu.c & 1, a: cpu.a, reads, elapsed: jiffy - start };
}

knowledgeTest(["NET-154"], "the waiting routine bounds an empty socket by jiffies, not by a number of reads", async () => {
  const fast = await run([[EMPTY]]);
  assert.deepEqual([fast.carry, fast.a], [1, 0]);
  assert.ok(fast.elapsed >= 30 && fast.elapsed <= 33, `answers at once: ${fast.elapsed} jiffies`);
  const slow = await run([[EMPTY]], { readJiffies: 3 });
  assert.deepEqual([slow.carry, slow.a], [1, 0]);
  assert.ok(slow.elapsed >= 30 && slow.elapsed <= 36, `40 ms wait: ${slow.elapsed} jiffies`);
  assert.ok(slow.reads < fast.reads, "the number of reads depends on the firmware");
});

knowledgeTest(["NET-154"], "the waiting routine reports data, a truncated datagram, a closed peer and another status", async () => {
  const late = await run([[EMPTY], [EMPTY], ["00,OK", 5]]);
  assert.deepEqual([late.carry, late.reads], [0, 3]);
  assert.equal((await run([["04,DATAGRAM TRUNCATED: 300", 253]])).carry, 0);
  const closed = await run([["01,CONNECTION CLOSED BY HOST", 0]]);
  assert.deepEqual([closed.carry, closed.a, closed.reads], [1, 1, 1]);
  const bad = await run([["82,PARAMETER(S) OUT OF RANGE"]]);
  assert.deepEqual([bad.carry, bad.a, bad.reads], [1, 2, 1]);
});

knowledgeTest(["NET-154"], "the check fails for a routine that treats 02 as closed", async () => {
  const wrong = BLOCK.replace("beq wd_closed\n        cmp #$32        ; 02,NO DATA\n        bne wd_err", "beq wd_closed\n        cmp #$32\n        beq wd_closed");
  assert.notEqual(wrong, BLOCK);
  const r = await run([[EMPTY], ["00,OK", 5]], { source: wrong });
  assert.deepEqual([r.carry, r.a], [1, 1]);
});
