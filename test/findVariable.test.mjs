import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function machine(id = "vice") {
  const memory = new Uint8Array(0x10000);
  const reads = [];
  const client = { async readMemoryRaw(address, length) { reads.push([address, length]); return memory.slice(address, address + length); } };
  const ctx = { client, logger, platform: { id, features: [], limitedFeatures: [] } };
  const find = async (args, context = ctx) => {
    const result = await toolRegistry.invoke("c64_memory", { op: "find_variable", ...args }, context);
    return result.isError ? { error: result.content[0].text } : result.structuredContent?.data ?? JSON.parse(result.content[0].text);
  };
  return { memory, reads, ctx, find };
}

test("[A:TOOL-969] a variable is found by how it changes over several rounds", async () => {
  const { memory, reads, find } = machine();
  memory.set([9, 9, 9, 9], 0x4000); // lives, a timer, a constant, a counter that rises
  assert.equal((await find({ test: "start" })).candidates, 0xcffe);
  assert.deepEqual(reads[0], [2, 0xcffe], "RAM without the I/O area and the CPU port");
  memory.set([8, 7, 9, 10], 0x4000);
  const lower = await find({ test: "lower" });
  assert.deepEqual([lower.candidates, lower.rounds, lower.list], [2, 1, ["$4000=$09->$08", "$4001=$09->$07"]]);
  memory[0x4001] = 5;
  const equal = await find({ test: "equal" });
  assert.deepEqual(equal.list, ["$4000=$08"]);
  assert.match(equal.next, /c64_debug trace/);
  memory[0x4000] = 7;
  assert.equal((await find({ test: "$07" })).candidates, 1);
  assert.equal((await find({ test: "changed" })).candidates, 0, "compared with the last round, not with the first");
  assert.match((await find({ test: "higher" })).next, /No byte fits/);
});

test("a search can begin with the known value, and labels come first", async () => {
  const { memory, find } = machine();
  memory.set([3, 3, 3], 0x5000);
  setViceSymbols([["lives", 0x5002]]);
  try {
    const first = await find({ test: "3", startAddress: "$4F00", endAddress: "$50FF" });
    assert.deepEqual(first.list, ["lives $5002=$03", "$5000=$03", "$5001=$03"]);
    memory.set([4, 2, 4], 0x5000);
    assert.deepEqual((await find({ test: "higher" })).list, ["lives $5002=$03->$04", "$5000=$03->$04"]);
  } finally {
    clearViceSymbols();
  }
});

test("[A:TOOL-971] many candidates are counted, not listed", async () => {
  const { memory, find } = machine();
  const all = await find({ test: "start" });
  assert.equal(all.list, undefined);
  assert.match(all.next, /change/);
  memory.fill(1, 0x3000, 0x3064);
  const some = await find({ test: "changed" });
  assert.equal(some.candidates, 100);
  assert.equal(some.list.length, 16);
});

test("[A:TOOL-971] wrong input is refused with the correct form", async () => {
  const { ctx, find } = machine();
  assert.match((await find({ test: "lower" })).error, /No search is running/);
  assert.match((await find({ test: "smaller" })).error, /start, equal, changed, higher, lower or a byte value/);
  assert.match((await find({ test: "256" })).error, /byte value/);
  assert.match((await find({ test: "toString" })).error, /byte value/);
  assert.match((await find({ test: "start", startAddress: "$C000", endAddress: "$DFFF" })).error, /I\/O area/);
  assert.match((await find({ test: "start", startAddress: "$C000", endAddress: "$B000" })).error, /endAddress must be/);
  await find({ test: "start" });
  assert.match((await find({ test: "equal", startAddress: "$C000" })).error, /range is fixed/);
  assert.match((await find({ test: "equal" }, { ...ctx, platform: { id: "u2", features: [], limitedFeatures: [] } })).error, /No search is running/, "another machine has another memory");
  const broken = { ...ctx, client: { readMemoryRaw: async () => { throw new Error("connection lost"); } } };
  assert.match((await find({ test: "start" }, broken)).error, /connection lost/);
});
