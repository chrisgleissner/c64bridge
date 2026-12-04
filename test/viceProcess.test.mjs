import test from "#test/runner";
import assert from "#test/assert";
import net from "node:net";
import { startViceProcess } from "../src/vice/process.js";

async function closedLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("HARD03-013 startViceProcess rejects when Xvfb is not installed instead of crashing the process", async (t) => {
  const saved = { PATH: process.env.PATH, FORCE_XVFB: process.env.FORCE_XVFB, VICE_HEADLESS: process.env.VICE_HEADLESS };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.FORCE_XVFB = "1";
  delete process.env.VICE_HEADLESS;
  process.env.PATH = "/nonexistent-bin-dir";
  const port = await closedLoopbackPort();
  await assert.rejects(
    () => startViceProcess({ binary: "/nonexistent/x64sc", host: "127.0.0.1", port, visible: false }),
    /Xvfb.*(not installed|not found)|DISPLAY/,
  );
});

test("VICE-17 the emulator child gets a prepared state directory and no bridge credentials", { skip: process.platform === "win32" }, async (t) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-env-"));
  const out = path.join(dir, "env.json");
  const fake = path.join(dir, "fake-vice.mjs");
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env));
const port = Number(process.argv[process.argv.indexOf("-binarymonitoraddress") + 1].split(":")[1]);
net.createServer((s) => s.on("data", () => {})).listen(port, "127.0.0.1");
`, { mode: 0o755 });
  const names = ["C64BRIDGE_HTTP_TOKEN", "C64U_PASSWORD", "C64BRIDGE_ACCESS", "SOME_KEEP_ME", "VICE_HEADLESS", "XDG_STATE_HOME"];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  process.env.C64BRIDGE_HTTP_TOKEN = "t0ken";
  process.env.C64U_PASSWORD = "pw";
  process.env.C64BRIDGE_ACCESS = "full";
  process.env.SOME_KEEP_ME = "kept";
  const stateHome = path.join(dir, "fresh-state");
  process.env.XDG_STATE_HOME = stateHome;
  const port = await closedLoopbackPort();
  const handle = await startViceProcess({ binary: fake, host: "127.0.0.1", port, headless: true, warp: false });
  t.after(async () => {
    await handle.stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(env.SOME_KEEP_ME, "kept");
  assert.equal(env.XDG_STATE_HOME, stateHome);
  assert.ok(fs.statSync(path.join(stateHome, "vice")).isDirectory());
  assert.equal(env.C64BRIDGE_HTTP_TOKEN, undefined);
  assert.equal(env.C64U_PASSWORD, undefined);
  assert.equal(env.C64BRIDGE_ACCESS, undefined);
});

// Oracle: VICE 3.10 registers no -headless command-line option (src/cmdline.c:231 rejects an unknown option), so a
// headless start must not pass one; it only skips Xvfb.
test("TOOL-899 a headless start passes no -headless argument and tolerates an unavailable VICE state directory", async (t) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-headless-"));
  const out = path.join(dir, "argv.json");
  const fake = path.join(dir, "fake-vice.mjs");
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));
const port = Number(process.argv[process.argv.indexOf("-binarymonitoraddress") + 1].split(":")[1]);
net.createServer((s) => s.on("data", () => {})).listen(port, "127.0.0.1");
`, { mode: 0o755 });
  const stateVariable = process.platform === "win32" ? "APPDATA" : "XDG_STATE_HOME";
  const previous = process.env[stateVariable];
  process.env[stateVariable] = fake; // An existing file prevents creating the vice directory.
  t.after(() => {
    if (previous === undefined) delete process.env[stateVariable];
    else process.env[stateVariable] = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = await closedLoopbackPort();
  const handle = await startViceProcess({ binary: fake, host: "127.0.0.1", port, headless: true, warp: false });
  t.after(() => handle.stop());
  const argv = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.ok(argv.includes("-binarymonitoraddress"), `argv recorded: ${argv.join(" ")}`);
  assert.ok(!argv.includes("-headless"), `argv: ${argv.join(" ")}`);
});

async function launchRecordingEnv(t, env) {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-state-"));
  const out = path.join(dir, "env.json");
  const fake = path.join(dir, "fake-vice.mjs");
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env));
const port = Number(process.argv[process.argv.indexOf("-binarymonitoraddress") + 1].split(":")[1]);
net.createServer((s) => s.on("data", () => {})).listen(port, "127.0.0.1");
`, { mode: 0o755 });
  const names = ["HOME", "XDG_STATE_HOME", "VICE_HEADLESS"];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of names) delete process.env[n];
  const resolved = typeof env === "function" ? env(dir) : env;
  for (const [k, v] of Object.entries(resolved)) process.env[k] = v;
  const port = await closedLoopbackPort();
  const handle = await startViceProcess({ binary: fake, host: "127.0.0.1", port, headless: true, warp: false });
  t.after(async () => {
    await handle.stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, recorded: JSON.parse(fs.readFileSync(out, "utf8")) };
}

test("TOOL-899 creates the VICE state directory under HOME when only HOME is set", { skip: process.platform === "win32" }, async (t) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { dir, recorded } = await launchRecordingEnv(t, (d) => ({ HOME: path.join(d, "home") }));
  assert.ok(fs.statSync(path.join(dir, "home", ".local", "state", "vice")).isDirectory());
  assert.equal(recorded.XDG_STATE_HOME ?? path.join(dir, "home", ".local", "state"), path.join(dir, "home", ".local", "state"));
});

test("TOOL-899 passes an absolute XDG_STATE_HOME to VICE", { skip: process.platform === "win32" }, async (t) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const relative = `vice-rel-state-${process.pid}`;
  t.after(() => fs.rmSync(path.resolve(relative), { recursive: true, force: true }));
  const { recorded } = await launchRecordingEnv(t, { XDG_STATE_HOME: relative });
  assert.equal(recorded.XDG_STATE_HOME, path.resolve(relative));
  assert.ok(fs.statSync(path.join(path.resolve(relative), "vice")).isDirectory());
});

test("TOOL-899 gives VICE a private writable state directory when the configured one cannot be created", { skip: process.platform === "win32" }, async (t) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  let blocker;
  const { recorded } = await launchRecordingEnv(t, (d) => {
    blocker = path.join(d, "blocker");
    fs.writeFileSync(blocker, "x");
    return { XDG_STATE_HOME: blocker };
  });
  assert.notEqual(recorded.XDG_STATE_HOME, blocker);
  assert.ok(fs.statSync(path.join(recorded.XDG_STATE_HOME, "vice")).isDirectory());
  t.after(() => fs.rmSync(recorded.XDG_STATE_HOME, { recursive: true, force: true }));
});
