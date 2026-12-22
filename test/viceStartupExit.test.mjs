// A server that ends while VICE is still starting must not leave the emulator or its Xvfb behind.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stopManagedViceProcessesSync } from "../src/device.js";
import { startViceProcess } from "../src/vice/process.js";
import { createConnectedClient } from "./helpers/mcpTestClient.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * True while the process runs. A process that has ended stays as a zombie until its parent collects it, and signal 0 still
 * reaches it. The server has ended by then, so PID 1 is the parent, and PID 1 of a container without an init collects nothing.
 */
const alive = (pid) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z /s.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return !fs.existsSync("/proc/self/stat"); }
};

async function until(what, probe, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting until ${what}`);
    await delay(20);
  }
}

/** Starts the server with a fake `name` executable that never becomes ready, ends the server, and returns the child's PID. */
async function endServerDuringStart(t, name, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-start-exit-"));
  const pidFile = path.join(dir, `${name}.pid`);
  for (const command of ["Xvfb", "x64sc"]) {
    fs.writeFileSync(path.join(dir, command), `#!/bin/sh\necho $$ > "${path.join(dir, `${command}.pid`)}"\nexec sleep 120\n`, { mode: 0o755 });
  }
  const config = path.join(dir, "config.json");
  fs.writeFileSync(config, JSON.stringify({ vice: { host: "127.0.0.1", port: 1 } }));
  const connection = await createConnectedClient({
    env: {
      PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, XDG_STATE_HOME: path.join(dir, "state"),
      C64_MODE: "vice", C64BRIDGE_CONFIG: config, VICE_BINARY: path.join(dir, "x64sc"), VICE_HOST: "127.0.0.1", VICE_PORT: "1",
      VICE_TEST_TARGET: "", VICE_VISIBLE: "false", VICE_ARGS: "", ...env,
    },
  });
  let pid;
  t.after(() => {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  connection.client.callTool({ name: "c64_vice", arguments: { op: "version" } }).catch(() => {});
  pid = Number(await until(`${name} was started`, () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim()));
  assert.equal(alive(pid), true);
  await connection.close();
  return pid;
}

test("a server that ends while Xvfb is starting stops it", { skip: process.platform === "win32" }, async (t) => {
  // No X server creates this display's socket, so the start stays in its first phase.
  const pid = await endServerDuringStart(t, "Xvfb", { FORCE_XVFB: "1", VICE_XVFB_DISPLAY: ":59873", VICE_HEADLESS: "" });
  await until("Xvfb has gone", () => !alive(pid), 3_000);
});

test("a server that ends before the VICE monitor is ready stops the emulator", { skip: process.platform === "win32" }, async (t) => {
  const pid = await endServerDuringStart(t, "x64sc", { VICE_HEADLESS: "1", FORCE_XVFB: "" });
  await until("x64sc has gone", () => !alive(pid), 3_000);
});

test("the exit handler stops an emulator whose start has not finished", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-start-exit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "x64sc");
  const pidFile = path.join(dir, "pid");
  fs.writeFileSync(binary, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 120\n`, { mode: 0o755 });
  const starting = startViceProcess({ binary, host: "127.0.0.1", port: 1, headless: true, extraArgs: [] });
  const ended = starting.then(() => "started", () => "failed");
  const pid = Number(await until("the emulator was started", () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim()));
  stopManagedViceProcessesSync();
  await until("the emulator has gone", () => !alive(pid), 3_000);
  assert.equal(await ended, "failed");
});
