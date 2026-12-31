// What the server remembers about a VICE machine when the machine is replaced or stopped: program labels and joystick taps.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";
import { startViceMockServer } from "../src/vice/mockServer.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, getViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";

const originalPlatform = getPlatformStatus().id;
test.before(() => setPlatform("vice"));
test.after(() => setPlatform(originalPlatform));
const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function withVice(t, fn) {
  const mock = await startViceMockServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-replaced-"));
  const backend = new ViceBackend({ host: "127.0.0.1", port: mock.port });
  backend.manageProcess = false;
  t.after(async () => {
    clearViceSymbols();
    await ViceBackend.endAllSessions();
    await mock.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  client.activeType = "vice";
  const call = (name, args) => toolRegistry.invoke(name, args, { client, logger, platform: getPlatformStatus() });
  await fn({ mock, dir, call });
}

test("snapshot_restore and mount drop the labels of the program they replace", async (t) => {
  await withVice(t, async ({ dir, call }) => {
    const snapshot = path.join(dir, "game.vsf");
    const image = path.join(dir, "work.d64");
    fs.writeFileSync(image, Buffer.alloc(174848));
    assert.ok(!(await call("c64_vice", { op: "snapshot_save", path: snapshot })).isError);
    fs.writeFileSync(snapshot, "VICE Snapshot File\x1a (the mock keeps the content in memory)");
    for (const args of [["c64_vice", { op: "snapshot_restore", path: snapshot }], ["c64_disk", { op: "mount", drive: "drive8", image }], ["c64_disk", { op: "mount", drive: "drive8", image, verify: true }]]) {
      setViceSymbols([["start", 0xc000]]);
      assert.equal(getViceSymbols().size, 1);
      const result = await call(...args);
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.equal(getViceSymbols().size, 0, `${args[1].op} kept the labels`);
      const read = await call("c64_memory", { op: "read", address: "start" });
      assert.match(JSON.stringify(read), /no such symbol is loaded/);
    }
  });
});

test("a joystick tap on a stopped CPU is refused; press and release still work", async (t) => {
  await withVice(t, async ({ mock, call }) => {
    const joystick = (action) => call("c64_input", { op: "joystick", port: 2, controls: ["fire"], action, ...(action === "tap" ? { durationMs: 20 } : {}) });
    assert.ok(!(await joystick("tap")).isError);
    assert.ok(!(await call("c64_system", { op: "pause" })).isError);
    const sent = mock.commands.length;
    const tap = await joystick("tap");
    assert.equal(tap.isError, true);
    assert.match(tap.content[0].text, /CPU is stopped.*action press, resume.*action release/);
    assert.ok(!mock.commands.slice(sent).some(([command]) => command === 0xa2), "no joyport command is sent");
    assert.ok(!(await joystick("press")).isError);
    assert.equal(mock.joyportLines(2), 0xef);
    assert.ok(!(await joystick("release")).isError);
    assert.ok(!(await call("c64_system", { op: "resume" })).isError);
    assert.ok(!(await joystick("tap")).isError);
  });
});
