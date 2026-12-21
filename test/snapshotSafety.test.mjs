// A configuration change that c64bridge cannot undo is not made, and a restore names what it did not restore.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { context } from "./helpers/gd2Mocks.mjs";
import { withFaultProxy } from "./helpers/faultProxy.mjs";
import { withMachineProfile, parseMachineProfile } from "../src/machineProfile.js";
import { configModuleGroup } from "../src/tools/registry/config.js";
import { metaModule } from "../src/tools/meta/index.js";

const CARTRIDGE = "C64 and Cartridge Settings";
const U64 = "U64 Specific Settings";
const machine = { reu: { sizeMb: 16 }, commandInterface: true, videoStandard: "NTSC" };
const config = (client, args) => configModuleGroup.invoke("c64_config", args, context(client, "c64u"));
const data = (result) => result.structuredContent.data;
const clone = (value) => JSON.parse(JSON.stringify(value));
const isWrite = (line) => /^(POST|PUT) \/v1\/configs/.test(line);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-snapshot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const failures = {
  "HTTP 503": { status: 503, body: { errors: ["busy"] } },
  "an answer with errors and no category": { status: 200, body: { errors: ["Internal Error"] } },
  "an answer without the changed items": { status: 200, body: { [CARTRIDGE]: { "Cartridge Preference": "Auto" }, errors: [] } },
};

for (const [name, fault] of Object.entries(failures)) {
  test(`apply_profile changes nothing when a category read gives ${name}`, async () => {
    await withFaultProxy(async ({ client, mock, control }) => {
      const before = clone(mock.state.configs);
      control.fault = (method, url) => (method === "GET" && url === `/v1/configs/${CARTRIDGE}` ? fault : undefined);
      await assert.rejects(config(client, { op: "apply_profile", machine }), /not applied.*C64 and Cartridge Settings/);
      assert.deepEqual(control.log.filter(isWrite), []);
      assert.deepEqual(mock.state.configs, before);
    });
  });
}

test("a run with a machine profile does not start when the snapshot is incomplete", async () => {
  await withFaultProxy(async ({ client, control }) => {
    control.fault = (method, url) => (method === "GET" && url === `/v1/configs/${CARTRIDGE}` ? failures["HTTP 503"] : undefined);
    let started = false;
    await assert.rejects(
      withMachineProfile(parseMachineProfile(machine), context(client, "c64u"), async () => { started = true; return { content: [] }; }),
      /not applied/,
    );
    assert.equal(started, false);
    assert.deepEqual(control.log.filter(isWrite), []);
  });
});

test("restore names a category that the snapshot could not read and does not report restored: true", async (t) => {
  const file = path.join(tempDir(t), "partial.json");
  await withFaultProxy(async ({ client, mock, control }) => {
    control.fault = (method, url) => (method === "GET" && url === `/v1/configs/${CARTRIDGE}` ? failures["HTTP 503"] : undefined);
    assert.equal(data(await config(client, { op: "snapshot", path: file })).partial, true);
    control.fault = undefined;
    const original = mock.state.configs[U64]["System Mode"];
    mock.state.configs[U64]["System Mode"] = "NTSC";
    const result = await config(client, { op: "restore", path: file });
    assert.equal(mock.state.configs[U64]["System Mode"], original, "the readable categories are restored");
    assert.equal(data(result).restored, false);
    assert.equal(data(result).partial, true);
    assert.deepEqual(data(result).notRestored.map(({ category }) => category), [CARTRIDGE]);
    // The same answer when nothing differs.
    const again = data(await config(client, { op: "restore", path: file }));
    assert.equal(again.changedItems, 0);
    assert.equal(again.restored, false);
    assert.equal(again.notRestored.length, 1);
  });
});

test("restore reports the credentials that a snapshot holds only as ***", async (t) => {
  const file = path.join(tempDir(t), "full.json");
  await withFaultProxy(async ({ client, mock }) => {
    mock.state.configs["Network Settings"] = { "Host Name": "u64", "Network Password": "example" };
    await config(client, { op: "snapshot", path: file });
    const result = data(await config(client, { op: "restore", path: file }));
    assert.equal(result.restored, true);
    assert.deepEqual(result.credentialsNotRestored, ["Network Settings/Network Password"]);
  });
});

test("an item whose read failed is never written and is named by restore and diff", async (t) => {
  const file = path.join(tempDir(t), "items.json");
  const values = { REU: 0, REUsize: 512 };
  const writes = [];
  let broken = true;
  const client = {
    async version() { return {}; },
    async info() { return {}; },
    async configsList() { return { categories: [{ name: "VICE", items: Object.keys(values) }] }; },
    async configGet(category, item) {
      if (item === "REUsize" && broken) throw new Error("monitor busy");
      return { category, item, value: values[item], type: "int" };
    },
    async configBatchUpdate(payload) { writes.push(payload); return { success: true }; },
  };
  const ctx = context(client, "vice");
  const invoke = async (action) => data(await metaModule.invoke("config_snapshot_and_restore", { action, path: file }, ctx));
  await invoke("snapshot");
  broken = false;
  values.REU = 1;
  const diff = await invoke("diff");
  assert.deepEqual(diff.diff, { VICE: { REU: { expected: 0, actual: 1 } } });
  assert.deepEqual(diff.unreadableCategories, ["VICE/REUsize"]);
  const restored = await invoke("restore");
  assert.deepEqual(writes, [{ VICE: { REU: 0 } }]);
  assert.equal(restored.restored, false);
  assert.deepEqual(restored.notRestored, [{ category: "VICE", item: "REUsize", reason: "monitor busy" }]);
});

test("a second snapshot to the same path is refused, unless overwrite is true", async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "orig.json");
  await withFaultProxy(async ({ client, mock, control }) => {
    assert.equal((await config(client, { op: "snapshot", path: file })).isError, undefined);
    const saved = fs.readFileSync(file, "utf8");
    const original = mock.state.configs[U64]["System Mode"];
    mock.state.configs[U64]["System Mode"] = "NTSC";
    control.log.length = 0;
    const refused = await config(client, { op: "snapshot", path: file });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /overwrite: true/);
    assert.deepEqual(control.log, [], "the device is not read for a snapshot that cannot be stored");
    assert.equal(fs.readFileSync(file, "utf8"), saved);
    await config(client, { op: "restore", path: file });
    assert.equal(mock.state.configs[U64]["System Mode"], original);

    const prg = path.join(dir, "game.prg");
    fs.writeFileSync(prg, "program");
    assert.equal((await config(client, { op: "snapshot", path: prg })).isError, true);
    assert.equal(fs.readFileSync(prg, "utf8"), "program");

    assert.equal((await config(client, { op: "snapshot", path: file, overwrite: true })).isError, undefined);
    assert.notEqual(fs.readFileSync(file, "utf8"), saved);
  });
});
