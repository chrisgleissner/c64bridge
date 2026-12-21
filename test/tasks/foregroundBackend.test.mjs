// A foreground call finishes on the backend it was admitted on, or a switch made by another call is refused.
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../../src/c64Client.js";
import { unknownErrorResult } from "../../src/tools/errors.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { assertBackendNotHeld, holdBackend, MAX_BACKEND_HOLD_MS, __resetLeasesForTests } from "../../src/tasks/resources.js";
import { deferred } from "./helpers.mjs";

/** In-memory backend; `onRead` can block a read so that a switch happens in the middle of a call. */
function facade(type) {
  const memory = new Uint8Array(0x10000);
  const log = [];
  const self = {
    type, memory, log, onRead: undefined, onRun: undefined,
    async readMemory(address, length) {
      const bytes = memory.slice(address, address + length);
      log.push(["read", address]);
      await self.onRead?.(address);
      return bytes;
    },
    async writeMemory(address, bytes) { log.push(["write", address, Buffer.from(bytes).toString("hex")]); memory.set(bytes, address); },
    async runPrg() { log.push(["run"]); await self.onRun?.(); return { success: true }; },
    async runPrgFile(path) { log.push(["run", path]); await self.onRun?.(); return { success: true }; },
    async pause() { return { success: true }; },
    async resume() { return { success: true }; },
  };
  return self;
}

function setup() {
  __resetLeasesForTests();
  const vice = facade("vice");
  const c64u = facade("c64u");
  const client = new C64Client("http://127.0.0.1:9");
  client.allFacades.clear();
  client.allFacades.set("vice", Promise.resolve(vice)).set("c64u", Promise.resolve(c64u));
  client.switchBackend("vice");
  const status = (id) => ({ id, features: [], limitedFeatures: [] });
  // Every call gets its own context, as each request of each MCP session does.
  const call = (name, args, extra = {}) => toolRegistry.invoke(name, args, {
    client, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} },
    platform: status(client.getSelectedBackendType()), setPlatform: status, ...extra,
  }).catch(unknownErrorResult); // the server turns a thrown tool error into a result the same way
  const select = (backend) => call("c64_select_backend", { op: "select", backend });
  return { vice, c64u, client, call, select };
}

const conflict = (result) => (result.isError ? result.metadata?.error?.code : undefined);
const writes = (backend) => backend.log.filter(([kind]) => kind === "write");
const data = (result) => result.structuredContent?.data;

/** Blocks the first read of `backend`; `entered` resolves when that read has started. */
function blockFirstRead(backend) {
  const entered = deferred();
  const gate = deferred();
  backend.onRead = () => { backend.onRead = undefined; entered.resolve(); return gate.promise; };
  return { entered: entered.promise, release: gate.resolve };
}

test("[A:TOOL-556b] copy_memory writes to the backend it read from when another call switches in between", { timeout: 30_000 }, async () => {
  const { vice, c64u, call, select } = setup();
  vice.memory.set([0xde, 0xad, 0xbe, 0xef], 0x2000);
  const block = blockFirstRead(vice);
  const copy = call("c64_memory", { op: "copy_memory", source: "$2000", dest: "$3000", length: 4 });
  await block.entered;
  assert.notEqual((await select("c64u")).isError, true);
  block.release();
  assert.notEqual((await copy).isError, true);
  assert.deepEqual(writes(c64u), []);
  assert.deepEqual([...vice.memory.slice(0x3000, 0x3004)], [0xde, 0xad, 0xbe, 0xef]);
  // A new call uses the new backend.
  await call("c64_memory", { op: "fill_memory", address: "$4000", length: 1, pattern: "55" });
  assert.equal(c64u.memory[0x4000], 0x55);
});

test("compare_memory and search_memory read one backend only", { timeout: 30_000 }, async () => {
  for (const args of [
    { op: "compare_memory", address1: "$2000", address2: "$3000", length: 4 },
    { op: "search_memory", startAddress: "$C000", endAddress: "$E100", pattern: "AA" },
  ]) {
    const { vice, c64u, call, select } = setup();
    await select("c64u"); // on hardware search_memory reads two segments, before and after the I/O area
    const block = blockFirstRead(c64u);
    const running = call("c64_memory", args);
    await block.entered;
    await select("vice");
    block.release();
    assert.notEqual((await running).isError, true, args.op);
    assert.deepEqual(vice.log.filter(([kind]) => kind === "read"), [], args.op);
  }
});

test("[A:TOOL-556c] a switch by another call is refused while a batch runs, and the batch finishes on its backend", { timeout: 30_000 }, async () => {
  const { vice, c64u, client, call, select } = setup();
  const block = blockFirstRead(vice);
  const batch = call("c64_batch", { commands: [
    { tool: "c64_memory", args: { op: "read", address: "$2000", length: 1 } },
    { tool: "c64_memory", args: { op: "write", address: "$C000", bytes: "$A9004C" } },
  ] });
  await block.entered;
  const refused = await select("c64u");
  assert.equal(conflict(refused), "resource_conflict");
  assert.match(refused.content[0].text, /c64_batch.*Wait for its result or cancel it/);
  assert.equal(client.getSelectedBackendType(), "vice");
  block.release();
  assert.equal(data(await batch).succeeded, 2);
  assert.deepEqual(writes(c64u), []);
  assert.equal(vice.memory[0xc000], 0xa9);
  // The finished batch no longer blocks.
  assert.notEqual((await select("c64u")).isError, true);
});

test("[A:TOOL-556b] a switch made by the batch itself is allowed and moves the following commands", { timeout: 30_000 }, async () => {
  const { vice, c64u, client, call } = setup();
  const result = await call("c64_batch", { commands: [
    { tool: "c64_memory", args: { op: "write", address: "$C000", bytes: "$01" } },
    { tool: "c64_select_backend", args: { op: "select", backend: "c64u" } },
    { tool: "c64_memory", args: { op: "write", address: "$C000", bytes: "$02" } },
    { tool: "c64_select_backend", args: { op: "select", backend: "vice" } },
    { tool: "c64_memory", args: { op: "write", address: "$C001", bytes: "$03" } },
  ] });
  assert.equal(data(result).succeeded, 5, JSON.stringify(data(result)));
  assert.equal(vice.memory[0xc000], 0x01);
  assert.equal(c64u.memory[0xc000], 0x02);
  assert.equal(vice.memory[0xc001], 0x03);
  assert.equal(client.getSelectedBackendType(), "vice");
});

test("a direct batch_run refuses a switch by another call and runs every program on its backend", { timeout: 30_000 }, async () => {
  const { vice, c64u, call, select } = setup();
  const entered = deferred();
  const gate = deferred();
  vice.onRun = () => { vice.onRun = undefined; entered.resolve(); return gate.promise; };
  const run = call("c64_program", { op: "batch_run", programs: [{ path: "/a.prg" }, { path: "/b.prg" }], durationMs: 1 });
  await Promise.race([entered.promise, run.then((result) => assert.fail(JSON.stringify(result.content)))]);
  assert.equal(conflict(await select("c64u")), "resource_conflict");
  gate.resolve();
  await run;
  assert.equal(vice.log.filter(([kind]) => kind === "run").length, 2);
  assert.deepEqual(c64u.log.filter(([kind]) => kind === "run"), []);
});

test("[A:TOOL-556c] a cancelled batch releases its hold at once and still does not follow the switch", { timeout: 30_000 }, async () => {
  const { vice, c64u, call, select } = setup();
  const block = blockFirstRead(vice); // a device call that hangs
  const controller = new AbortController();
  const batch = call("c64_batch", { commands: [
    { tool: "c64_memory", args: { op: "copy_memory", source: "$2000", dest: "$3000", length: 1 } },
    { tool: "c64_memory", args: { op: "write", address: "$C000", bytes: "$01" } },
  ] }, { signal: controller.signal });
  await block.entered;
  assert.equal(conflict(await select("c64u")), "resource_conflict");
  controller.abort();
  assert.notEqual((await select("c64u")).isError, true);
  block.release();
  assert.equal((await batch).isError, true);
  assert.deepEqual(writes(c64u), [], "the write of the first command stays on the backend it was admitted on");
  assert.equal(vice.memory[0xc000], 0, "the second command never starts");
});

test("[A:TOOL-556c] a failed call releases its hold, and an overdue call no longer blocks", { timeout: 30_000 }, async () => {
  const { vice, call, select } = setup();
  vice.onRun = () => { throw new Error("no answer"); };
  await call("c64_program", { op: "run_prg", path: "/a.prg" });
  assert.notEqual((await select("c64u")).isError, true);

  holdBackend({ startedAt: performance.now() - MAX_BACKEND_HOLD_MS - 1 }, { tool: "c64_batch" });
  assert.doesNotThrow(() => assertBackendNotHeld(undefined));
  const release = holdBackend({ startedAt: performance.now() }, { tool: "c64_batch" });
  assert.throws(() => assertBackendNotHeld(undefined), /cannot be switched/);
  release();
  assert.doesNotThrow(() => assertBackendNotHeld(undefined));
  assert.equal(holdBackend({ startedAt: 0 }, { tool: "c64_memory", op: "read", effect: "read", backendId: "vice" }), undefined);
  __resetLeasesForTests();
});

test("a batch command that selects the backend another call already selected moves the batch there", { timeout: 30_000 }, async () => {
  const { vice, c64u, client, call } = setup();
  const block = blockFirstRead(vice);
  const outer = client.runOnSelectedBackend(async () => {
    await call("c64_memory", { op: "read", address: "$2000", length: 1 }, { foregroundCall: { startedAt: 0 } });
    assert.equal(await client.getActiveBackendType(), "vice");
    const selected = await call("c64_select_backend", { op: "select", backend: "c64u" }, { foregroundCall: { startedAt: 0 } });
    assert.equal(data(selected).alreadyActive, true);
    assert.equal(await client.getActiveBackendType(), "c64u");
    await client.writeMemoryRaw(0xc000, Uint8Array.of(7));
  });
  await block.entered;
  client.switchBackend("c64u");
  block.release();
  await outer;
  assert.equal(c64u.memory[0xc000], 7);
  assert.deepEqual(writes(vice), []);
});
