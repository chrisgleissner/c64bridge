// P-01: a managed VICE that ends between two calls is reported, and its program labels are dropped.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend, ViceSessionLostError } from "../src/device.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";
import { startViceMockServer } from "../src/vice/mockServer.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, getViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";

const root = path.resolve(import.meta.dirname, "..");
const originalPlatform = getPlatformStatus().id;
test.before(() => setPlatform("vice"));
test.after(() => setPlatform(originalPlatform));
const logger = { debug() {}, info() {}, warn() {}, error() {} };

/** A backend that starts and owns its emulator: a script that serves the mock monitor on the port it is given. */
async function withOwnVice(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-died-"));
  const script = path.join(dir, "fake-vice.mts");
  fs.writeFileSync(script, `
import { startViceMockServer } from ${JSON.stringify(path.join(root, "src/vice/mockServer.ts"))};
await startViceMockServer({ port: Number(process.argv[process.argv.indexOf("-binarymonitoraddress") + 1].split(":")[1]) });
`);
  const binary = path.join(dir, "x64sc");
  fs.writeFileSync(binary, `#!/bin/sh\ncd ${root} && exec node --import tsx/esm ${script} "$@"\n`, { mode: 0o755 });
  const names = ["VICE_TEST_TARGET", "VICE_BINARY", "VICE_HEADLESS", "VICE_PORT", "VICE_HOST"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { VICE_BINARY: binary, VICE_HEADLESS: "1" });
  const free = await startViceMockServer();
  const { port } = free;
  await free.stop();
  const backend = new ViceBackend({ host: "127.0.0.1", port });
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  client.activeType = "vice";
  const call = (name, args) => toolRegistry.invoke(name, args, { client, logger, platform: getPlatformStatus() });
  /** Ends the emulator from outside, as a crash or a closed window does, and waits for its exit. */
  const kill = async () => {
    const handle = ViceBackend.supervisors.get(`127.0.0.1:${port}`);
    const exited = new Promise((resolve) => handle.process.once("exit", resolve));
    handle.process.kill("SIGKILL");
    await exited;
  };
  try {
    await fn({ backend, call, kill });
  } finally {
    clearViceSymbols();
    await ViceBackend.endAllSessions();
    await backend.poweroff().catch(() => {});
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const restarted = (error) => error instanceof ViceSessionLostError && /VICE was started again.*not run; repeat it/.test(error.message);

test("the first call after VICE ended while idle fails once and drops the labels", async () => {
  await withOwnVice(async ({ backend, call, kill }) => {
    await backend.readMemory(0x0400, 1);
    setViceSymbols([["count", 0xc006]]);
    await kill();
    await assert.rejects(backend.readMemory(0xc006, 1), restarted);
    assert.equal(getViceSymbols().size, 0);
    assert.equal((await backend.readMemory(0xc006, 1)).length, 1);
    assert.match(JSON.stringify(await call("c64_memory", { op: "read", address: "count" })), /no such symbol is loaded/);
  });
});

test("a VICE that ended with a pause held reports it once, also to resume and wait_for_state", async () => {
  await withOwnVice(async ({ backend, kill }) => {
    for (const next of [() => backend.readMemory(0x0400, 1), () => backend.resume(), () => backend.waitForStop(10)]) {
      await backend.pause();
      await kill();
      await assert.rejects(next(), restarted);
      await backend.readMemory(0x0400, 1);
    }
  });
});

test("an end that the server caused is no crash", async () => {
  await withOwnVice(async ({ backend }) => {
    await backend.readMemory(0x0400, 1);
    assert.equal((await backend.poweroff()).success, true);
    assert.equal(await backend.takeRestartNotice(), undefined);
    assert.equal((await backend.readMemory(0x0400, 1)).length, 1);
  });
});

test("a call that starts its own program goes on after the crash and says so once", async () => {
  await withOwnVice(async ({ backend, call, kill }) => {
    await backend.readMemory(0x0400, 1);
    setViceSymbols([["count", 0xc006]]);
    await kill();
    const prg = path.join(os.tmpdir(), `vice-died-${process.pid}.prg`);
    fs.writeFileSync(prg, Buffer.from([0x00, 0xc0, 0x60]));
    try {
      const first = await call("c64_program", { op: "run_prg", path: prg, location: "host" });
      assert.ok(!first.isError, JSON.stringify(first.content));
      assert.match(first.content.at(-1).text, /VICE had ended and was started again/);
      assert.equal(getViceSymbols().size, 0);
      const second = await call("c64_program", { op: "run_prg", path: prg, location: "host" });
      assert.doesNotMatch(JSON.stringify(second.content), /had ended/);
    } finally {
      fs.rmSync(prg, { force: true });
    }
  });
});

test("a command after VICE ended within the call reports the end, not the closed socket", async () => {
  const saved = process.env.VICE_TEST_TARGET;
  process.env.VICE_TEST_TARGET = "mock";
  const server = await startViceMockServer();
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    await assert.rejects(backend.withMonitor(async (client) => {
      await server.stop();
      while (client.isOpen) await new Promise((resolve) => setTimeout(resolve, 5));
      await client.info();
    }), (error) => error instanceof ViceSessionLostError && /VICE has ended during this call/.test(error.message));
  } finally {
    await server.stop().catch(() => {});
    if (saved === undefined) delete process.env.VICE_TEST_TARGET; else process.env.VICE_TEST_TARGET = saved;
  }
});
