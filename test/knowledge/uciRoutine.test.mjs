// The minimal UCI routine of data/ultimate/uci.md as the server serves it: it assembles with the built-in assembler and 64tass, also
// together with the socket routine of data/ultimate/networking.md that calls it, and it exchanges a command with a model of the
// registers $DF1C-$DF1F (protocol section of the same document). VICE has no UCI, so this is not an emulator or hardware run.
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { servedBlocks } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const find = (uri, start) => { const found = servedBlocks(uri).filter((b) => b.text.includes(start)); assert.equal(found.length, 1, start); return found[0].text; };
const routine = () => find("c64://ultimate/uci", "uci_cmd:");
const wait = () => find("c64://ultimate/networking", "wait_data:");
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

function exchange(source, command, { blocks, status }) {
  const built = assemblyToPrgDetailed(`* = $1000\n${source}\ncommand: .byte ${command.join(",")}\n`);
  const symbols = new Map(built.symbols);
  const mem = new Uint8Array(65536);
  mem.set(built.prg.subarray(2), 0x1000);
  const at = symbols.get("command");
  mem.set([at & 255, at >> 8], 0xfb);
  const dev = { state: 0x00, sent: [], data: [], status: [], blocks: blocks.map((b) => [...b]), busy: 0 };
  const next = () => { dev.data = dev.blocks.shift() ?? []; dev.state = dev.blocks.length ? 0x30 : 0x20; dev.status = ascii(status); };
  const cpu = new Cpu6502(mem, {
    read: (a) => {
      if (a === 0xdf1c) { if (dev.state === 0x10 && --dev.busy <= 0) next(); return dev.state | (dev.data.length ? 0x80 : 0) | (dev.status.length ? 0x40 : 0); }
      if (a === 0xdf1e) return dev.data.shift() ?? 0;
      if (a === 0xdf1f) return dev.status.shift() ?? 0;
      return undefined;
    },
    write: (a, v) => {
      if (a === 0xdf1d) { assert.equal(dev.state, 0, "command bytes only while idle"); dev.sent.push(v); }
      if (a === 0xdf1c && v === 0x01) { dev.state = 0x10; dev.busy = 5; }
      if (a === 0xdf1c && v === 0x02) { assert.ok(dev.state & 0x20, "accept only in a data state"); if (dev.state === 0x30) next(); else dev.state = 0; }
    },
  });
  cpu.call(symbols.get("uci_cmd"), { x: command.length });
  return { a: cpu.a, x: cpu.x, y: cpu.y, sent: dev.sent, state: dev.state, data: mem.slice(0xc000, 0xc100), status: Buffer.from(mem.slice(0xc100, 0xc100 + cpu.x)).toString("latin1") };
}

knowledgeTest(["UCI-236"], "the served UCI routine, alone and with the socket routine, assembles to the same bytes with the built-in assembler and 64tass", (t) => {
  for (const source of [routine(), `${routine()}\n${wait()}`]) {
    const text = `* = $1000\n${source}`;
    const built = assemblyToPrgDetailed(text).prg;
    if (!have64tass) return skipOrFail64tass(t, "64tass is required");
    assert.deepEqual([...assemble64tass(text).prg], [...built]);
  }
});

knowledgeTest(["UCI-236"], "the served UCI routine sends the command, returns data, status and the final state, and accepts the reply", () => {
  const one = exchange(routine(), [1, 1], { blocks: [ascii("ULTIMATE-II DOS V1.2")], status: "00,OK" });
  assert.deepEqual([one.sent, one.a, one.y, one.status, one.state], [[1, 1], 0x20, 20, "00,OK", 0]);
  assert.equal(Buffer.from(one.data.slice(0, 20)).toString("latin1"), "ULTIMATE-II DOS V1.2");
  const more = exchange(routine(), [1, 4], { blocks: [Array(256).fill(7), [1, 2]], status: "00,OK" });
  assert.deepEqual([more.a, more.y, more.state], [0x30, 0, 0x20], "a full block: Y wraps to 0, the next block is ready");
  const none = exchange(routine(), [1, 9], { blocks: [[]], status: "02,NO DATA" });
  assert.deepEqual([none.a, none.y, none.status], [0x20, 0, "02,NO DATA"]);
});
