import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { viceModuleGroup } from "../src/tools/vice.js";
import { memoryModule } from "../src/tools/memory.js";
import { inputModule } from "../src/tools/input.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";

// HARD06 wave 2 P4: VICE-10 snapshot and version tools, VICE bank selection from the banks VICE
// reports (0x82), and DEVICE-4 caller side (input tools pass the request abort signal).

const logger = { debug() {}, info() {}, warn() {}, error() {} };
// Bun runs several test files in one process, so the platform is set back for the next one.
const platformBefore = getPlatformStatus().id;
test.beforeEach(() => setPlatform("vice"));
test.afterEach(() => setPlatform(platformBefore));
const BANKS = [{ id: 7, name: "cpu" }, { id: 9, name: "ram" }, { id: 3, name: "io" }];

function viceClient(monitor) {
  const backend = new ViceBackend({ host: "127.0.0.1", port: 1 });
  backend.withMonitor = async (fn) => fn(monitor);
  Object.defineProperty(backend, "type", { value: "vice" });
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  client.activeType = "vice";
  return client;
}

const tool = (group, name) => group.describeTools().find((t) => t.name === name);

test("snapshot_save, snapshot_restore and version reach the monitor", async () => {
  const calls = [];
  const client = viceClient({
    dumpSnapshot: async (p, o) => { calls.push(["dump", p, o]); },
    undumpSnapshot: async (p) => { calls.push(["undump", p]); return 0x080d; },
    versionInfo: async () => ({ version: "3.10.0.0", svnRevision: 5 }),
  });
  const ctx = { client, logger };
  const file = snapshotLike();
  const saved = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_save", path: file }, ctx);
  assert.equal(saved.isError, undefined);
  assert.deepEqual(calls[0].slice(0, 1), ["dump"]);
    const restored = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_restore", path: file }, ctx);
  assert.match(restored.content[0].text, /program counter \$080D/);
  const version = await viceModuleGroup.invoke("c64_vice", { op: "version" }, ctx);
  assert.match(version.content[0].text, /VICE 3\.10\.0\.0 \(SVN revision 5\)/);
});

test("snapshot paths outside the allowed directories are rejected", async () => {
  const client = viceClient({ dumpSnapshot: async () => { throw new Error("must not be called"); } });
  const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_save", path: "/etc/h6p4.vsf" }, { client, logger });
  assert.equal(res.isError, true);
  assert.match(JSON.stringify(res.content), /outside the allowed directories/);
});

test("bank read resolves the name against the reported banks", async () => {
  let asked;
  const client = viceClient({
    banksAvailable: async () => BANKS,
    memGetBank: async (start, end, id) => { asked = [start, end, id]; return Buffer.from([1, 2, 3, 4]); },
  });
  const res = await memoryModule.invoke("read", { address: "$D000", length: 4, bank: "RAM" }, { client, logger });
  assert.equal(res.isError, undefined, JSON.stringify(res.content));
  assert.deepEqual(asked, [0xd000, 0xd003, 9]);
  assert.equal(res.structuredContent.data.hexData, "$01020304");
  assert.equal(res.structuredContent.data.details.bank, "ram");
});

test("an unknown bank lists the reported names", async () => {
  const client = viceClient({ banksAvailable: async () => BANKS, memGetBank: async () => { throw new Error("no"); } });
  const res = await memoryModule.invoke("read", { address: "$D000", length: 4, bank: "rom" }, { client, logger });
  assert.equal(res.isError, true);
  assert.match(JSON.stringify(res.content), /Available banks: cpu, ram, io/);
});

test("bank is rejected on Ultimate hardware", async () => {
  const client = { getBackendType: async () => "c64u", readMemory: async () => { throw new Error("must not be called"); } };
  const res = await memoryModule.invoke("read", { address: "$D000", length: 4, bank: "ram" }, { client, logger });
  assert.equal(res.isError, true);
  assert.match(JSON.stringify(res.content), /only supported on the VICE backend/);
});

test("write_text hands the request abort signal to injectKeyboardQueue", async () => {
  const seen = [];
  const client = { injectKeyboardQueue: async (_b, o) => { seen.push(o?.signal); return { delivered: 1, status: "drained" }; } };
  const controller = new AbortController();
  await inputModule.invoke("c64_input", { op: "write_text", text: "A" }, { client, logger, signal: controller.signal });
  assert.equal(seen[0], controller.signal);
});

// VICE 3.10 writes a snapshot with a 1581 drive but rejects it on undump with BM error 0x8f
// (reproduced with plain x64sc, binary monitor commands 0x41 and 0x42, outside c64bridge).
const driveTypes = (types) => async (name) => {
  const unit = /^Drive(\d+)Type$/.exec(name);
  if (!unit || !(unit[1] in types)) throw new Error(`unknown resource ${name}`);
  return { type: "int", value: types[unit[1]] };
};

test("snapshot_save refuses while a drive is in 1581 mode and names the drive, the mode and the way out", async () => {
  const calls = [];
  const client = viceClient({
    resourceGet: driveTypes({ 8: 1581, 9: 1541 }),
    dumpSnapshot: async (p) => { calls.push(p); },
  });
  const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_save", path: path.join(os.tmpdir(), "h6p5.vsf") }, { client, logger });
  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
  const text = res.content[0].text;
  assert.match(text, /drive 8 is in mode 1581/);
  assert.ok(!/drive 9/.test(text), text);
  assert.match(text, /1541 or 1571/);
  assert.match(text, /c64_drive set_mode/);
  assert.deepEqual(calls, [], "no snapshot was written");
});

test("snapshot_save works with 1541 and 1571 drives", async () => {
  for (const type of [1541, 1571]) {
    const calls = [];
    const client = viceClient({ resourceGet: driveTypes({ 8: type, 9: 0 }), dumpSnapshot: async (p) => { calls.push(p); } });
    const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_save", path: path.join(os.tmpdir(), "h6p5.vsf") }, { client, logger });
    assert.equal(res.isError, undefined, JSON.stringify(res));
    assert.equal(calls.length, 1);
  }
});

/** A file that begins as every VICE snapshot does. */
const snapshotLike = () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "h6p4-")), "state.vsf");
  fs.writeFileSync(file, "VICE Snapshot File\x1a and the rest", "latin1");
  return file;
};

test("snapshot_restore of a missing or foreign file says so and does not blame a 1581 drive", async () => {
  const client = viceClient({ undumpSnapshot: async () => { throw new Error("BM error 0x8f in undump 0x42"); } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h6p4-"));
  fs.writeFileSync(path.join(dir, "junk.txt"), "hello");
  for (const [name, expected] of [["missing.vsf", /No snapshot file at .*missing\.vsf/], ["junk.txt", /junk\.txt is not a VICE snapshot/]]) {
    const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_restore", path: path.join(dir, name) }, { client, logger });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, expected);
    assert.doesNotMatch(res.content[0].text, /1581/);
  }
});

test("snapshot_save into a missing folder or a file as folder names the folder", async () => {
  const client = viceClient({ dumpSnapshot: async () => { throw new Error("must not be called"); } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h6p4-"));
  fs.writeFileSync(path.join(dir, "file"), "");
  for (const folder of ["no/such", "file"]) {
    const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_save", path: path.join(dir, folder, "x.vsf") }, { client, logger });
    assert.equal(res.isError, true);
    assert.ok(res.content[0].text.includes(`${path.join(folder)} is missing or not writable`), res.content[0].text);
  }
});

test("snapshot_restore turns BM error 0x8f in undump into a message about 1581 drives", async () => {
  const client = viceClient({
    resourceGet: driveTypes({ 8: 1581 }),
    undumpSnapshot: async () => { throw new Error("BM error 0x8f (general failure after basic validation) in undump 0x42"); },
  });
  const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_restore", path: snapshotLike() }, { client, logger });
  assert.equal(res.isError, true);
  const text = res.content[0].text;
  assert.match(text, /1581 drive/);
  assert.match(text, /drive 8/);
  assert.match(text, /1541 or 1571/);
  assert.match(text, /0x8f/);
});

test("snapshot_restore leaves other errors unchanged", async () => {
  const client = viceClient({ undumpSnapshot: async () => { throw new Error("BM error 0x01 (object does not exist) in undump 0x42"); } });
  const res = await viceModuleGroup.invoke("c64_vice", { op: "snapshot_restore", path: snapshotLike() }, { client, logger });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /0x01/);
  assert.ok(!/1581/.test(res.content[0].text), res.content[0].text);
});
