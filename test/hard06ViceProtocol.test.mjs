import test from "#test/runner";
import assert from "#test/assert";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ViceClient, describeMonitorError } from "../src/vice/viceClient.js";
import { startViceMockServer } from "../src/vice/mockServer.js";

async function withMock(body, options) {
  const server = await startViceMockServer(options);
  const client = new ViceClient();
  await client.connect(server.port);
  try {
    await body(client, server);
  } finally {
    client.close();
    await server.stop();
  }
}

test("VICE-9 monitor errors name the command and the meaning of the code", async () => {
  assert.equal(describeMonitorError(0x81, 0x01), "BM error 0x81 (invalid parameter value) in memory get 0x01");
  assert.equal(describeMonitorError(0x77), "BM error 0x77");
  await withMock(async (client) => {
    await assert.rejects(() => client.checkpointGet(999), /BM error 0x1 \(object does not exist\) in checkpoint get 0x11/);
    await assert.rejects(() => client.checkpointDelete(999), /object does not exist\) in checkpoint delete 0x13/);
    await assert.rejects(() => client.checkpointCreate({ start: 0x1000 }).then(() => client.checkpointToggle(77, true)), /in checkpoint toggle 0x15/);
  });
});

test("VICE-18 mock and client set TCP_NODELAY so the exit response is not delayed by Nagle", async () => {
  const original = net.Socket.prototype.setNoDelay;
  const sockets = new Set();
  net.Socket.prototype.setNoDelay = function setNoDelay(on = true) {
    if (on) sockets.add(this);
    return original.call(this, on);
  };
  try {
    await withMock(async (client) => {
      await client.memGet(0x0400, 0x0403);
      await client.exitMonitor();
    });
  } finally {
    net.Socket.prototype.setNoDelay = original;
  }
  assert.equal(sockets.size, 2, "one socket of the client and one of the mock");
});

test("mock follows the specification: memory set validation, checkpoint list count, vice info body", async () => {
  await withMock(async (client, server) => {
    // 10 bytes at $FFFF wrap the 16-bit end address: the specification's length check rejects it.
    await assert.rejects(() => client.memSet(0xffff, Buffer.alloc(10, 0xaa)), /in memory set 0x02/);
    assert.equal((await client.memGet(0xffff, 0xffff))[0], 0);
    await client.checkpointCreate({ start: 0x1000 });
    const frames = [];
    const original = client.onData.bind(client);
    client.onData = (chunk) => { frames.push(Buffer.from(chunk)); original(chunk); };
    await client.checkpointList();
    const last = Buffer.concat(frames).subarray(-16);
    assert.equal(last[6], 0x14);
    assert.equal(last.readUInt32LE(12), 1, "CC is the total checkpoint count");
    frames.length = 0;
    await client.info();
    assert.deepEqual([...Buffer.concat(frames).subarray(-10)], [4, 3, 11, 0, 0, 4, 0, 0, 0, 0]);
    void server;
  });
});

test("VICE-11 resource_set rejects a number that does not fit 32 bits instead of truncating it", async () => {
  await withMock(async (client) => {
    await assert.rejects(() => client.resourceSet("SoundVolume", 4294967296 + 50), /not a 32-bit integer/);
    await assert.rejects(() => client.resourceSet("SoundVolume", 1.5), /not a 32-bit integer/);
    assert.deepEqual(await client.resourceGet("SoundVolume"), { type: "int", value: 100 });
    await client.resourceSet("SoundVolume", -5);
    assert.deepEqual(await client.resourceGet("SoundVolume"), { type: "int", value: -5 });
  });
});

test("VICE-16 a step wait ends at once when the connection drops", async () => {
  await withMock(async (client, server) => {
    const started = Date.now();
    setTimeout(() => server.dropConnections(), 50);
    const stopped = await client.stepInstructions(1, { waitForStopMs: 3_000 });
    assert.equal(stopped, false);
    assert.ok(Date.now() - started < 1_500, `waited ${Date.now() - started} ms`);
  }, { stepEventDelayMs: 5_000 });
});

test("VICE-13 a missing explicit VICE binary is an error when a launch is needed, not a silent other emulator", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const saved = { VICE_BINARY: process.env.VICE_BINARY, VICE_TEST_TARGET: process.env.VICE_TEST_TARGET };
  process.env.VICE_BINARY = "/nonexistent/dir/x64sc";
  delete process.env.VICE_TEST_TARGET;
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: 1 });
    await assert.rejects(() => backend.readMemory(0x400, 1), /VICE binary '\/nonexistent\/dir\/x64sc' from VICE_BINARY was not found/);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("VICE-14 poweroff of an emulator that is not running does not launch one", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-off-"));
  const marker = path.join(dir, "launched");
  const fake = path.join(dir, "x64sc");
  fs.writeFileSync(fake, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  const saved = { VICE_BINARY: process.env.VICE_BINARY, VICE_TEST_TARGET: process.env.VICE_TEST_TARGET };
  process.env.VICE_BINARY = fake;
  delete process.env.VICE_TEST_TARGET;
  try {
    const free = await startViceMockServer();
    const port = free.port;
    await free.stop();
    const backend = new ViceBackend({ host: "127.0.0.1", port });
    const result = await backend.poweroff();
    assert.equal(result.success, true);
    assert.equal(result.details.running, false);
    assert.equal(fs.existsSync(marker), false, "no emulator was launched");
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VICE-1 reset keeps stop-on-hit breakpoints and the session stays open", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const saved = process.env.VICE_TEST_TARGET;
  process.env.VICE_TEST_TARGET = "mock";
  const server = await startViceMockServer();
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    const cp = await backend.checkpointOperation((c) => c.checkpointCreate({ start: 0xc000 }));
    await backend.pause();
    const result = await backend.reset();
    assert.equal(result.success, true);
    assert.equal(server.stoppingCheckpoints, 1, "the breakpoint survived the reset");
    assert.equal(backend.sessionInfo().open, true);
    assert.equal(backend.sessionInfo().explicitPause, false);
    assert.equal(server.unsafeCloses, 0);
    const list = await backend.withMonitor((c) => c.checkpointList());
    assert.deepEqual(list.map((c) => c.id), [cp.id]);
    await backend.checkpointOperation((c) => c.checkpointDelete(cp.id));
  } finally {
    await server.stop();
    if (saved === undefined) delete process.env.VICE_TEST_TARGET; else process.env.VICE_TEST_TARGET = saved;
  }
});

test("VICE-2 an emulator that answered one probe is not probed again before every operation", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const saved = process.env.VICE_TEST_TARGET;
  delete process.env.VICE_TEST_TARGET;
  const server = await startViceMockServer();
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    await backend.readMemory(0x0400, 4);
    const opened = server.connectionsOpened;
    const commands = server.commands.length;
    for (let i = 0; i < 3; i += 1) await backend.readMemory(0x0400, 4);
    assert.equal(server.connectionsOpened - opened, 3, "one connection per call");
    assert.equal(server.commands.length - commands, 6, "memory get and exit per call, no info probe");
    assert.ok(!server.commands.slice(commands).some(([cmd]) => cmd === 0x85));
  } finally {
    await server.stop();
    if (saved === undefined) delete process.env.VICE_TEST_TARGET; else process.env.VICE_TEST_TARGET = saved;
  }
});

test("VICE-2 a verified emulator that went away is probed again, which launches a managed one", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, VICE_BINARY: process.env.VICE_BINARY };
  delete process.env.VICE_TEST_TARGET;
  process.env.VICE_BINARY = "/nonexistent/dir/x64sc";
  const server = await startViceMockServer();
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    await backend.readMemory(0x0400, 4);
    await server.stop();
    // The probe is repeated after the connection fails; with nothing listening it reaches the launch step.
    await assert.rejects(() => backend.readMemory(0x0400, 4), /VICE binary '\/nonexistent\/dir\/x64sc' from VICE_BINARY was not found/);
  } finally {
    await server.stop();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("VICE-3 ping on an emulator that accepts connections but does not answer fails after one attempt", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, T: process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS };
  delete process.env.VICE_TEST_TARGET;
  process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS = "200";
  const server = await startViceMockServer();
  server.hang = true;
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    const started = Date.now();
    assert.equal(await backend.ping(), false);
    assert.ok(Date.now() - started < 1_500, `ping took ${Date.now() - started} ms`);
  } finally {
    await server.stop();
    for (const [k, v] of Object.entries({ VICE_TEST_TARGET: saved.VICE_TEST_TARGET, C64BRIDGE_VICE_REQUEST_TIMEOUT_MS: saved.T })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("VICE-4 the first operation after the emulator was replaced reports it once, and the next one runs", async () => {
  const { ViceBackend, ViceSessionLostError } = await import("../src/device.js");
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, VICE_BINARY: process.env.VICE_BINARY };
  delete process.env.VICE_TEST_TARGET;
  process.env.VICE_BINARY = "/nonexistent/dir/x64sc";
  const first = await startViceMockServer();
  const port = first.port;
  let second;
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port });
    await backend.readMemory(0x0400, 4);
    await first.stop();
    await assert.rejects(() => backend.readMemory(0x0400, 4), /was not found/);
    second = await startViceMockServer({ port });
    await assert.rejects(
      () => backend.readMemory(0x0400, 4),
      (error) => error instanceof ViceSessionLostError && /VICE was started again: the machine was reset/.test(error.message),
    );
    assert.equal((await backend.readMemory(0x0400, 4)).length, 4);
  } finally {
    await first.stop();
    await second?.stop();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("a server whose own VICE does not listen starts a new one when the VICE of another server on the port has ended", async () => {
  const { ViceBackend, ViceSessionLostError } = await import("../src/device.js");
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, VICE_BINARY: process.env.VICE_BINARY };
  delete process.env.VICE_TEST_TARGET;
  process.env.VICE_BINARY = "/nonexistent/dir/x64sc";
  const other = await startViceMockServer();
  const { port } = other;
  // Both servers have found the port free, and only the emulator of the other one could take it.
  const own = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const stopOwn = async () => { if (own.exitCode === null && own.signalCode === null) { own.kill("SIGKILL"); await once(own, "exit"); } return true; };
  const key = `127.0.0.1:${port}`;
  let second;
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port });
    ViceBackend.supervisors.set(key, { host: "127.0.0.1", port, process: own, stop: stopOwn, stopSync() {} });
    assert.equal((await backend.readMemory(0x0400, 4)).length, 4);
    await other.stop();
    await assert.rejects(() => backend.readMemory(0x0400, 4), /was not found/, "a new emulator is started");
    assert.equal(own.signalCode, "SIGKILL", "the own emulator is stopped first");
    assert.equal(ViceBackend.supervisors.has(key), false);
    second = await startViceMockServer({ port });
    await assert.rejects(() => backend.readMemory(0x0400, 4), (error) => error instanceof ViceSessionLostError && /VICE was started again/.test(error.message));
    assert.equal((await backend.readMemory(0x0400, 4)).length, 4);
  } finally {
    ViceBackend.supervisors.delete(key);
    await stopOwn();
    await other.stop();
    await second?.stop();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("a VICE that ends during a call is named with what is lost, and the first result of the new one repeats it once", async () => {
  const { ViceBackend, ViceSessionLostError } = await import("../src/device.js");
  const { reportCpu } = await import("../src/tools/debugStop.js");
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, VICE_BINARY: process.env.VICE_BINARY };
  delete process.env.VICE_TEST_TARGET;
  process.env.VICE_BINARY = "/nonexistent/dir/x64sc";
  let server = await startViceMockServer();
  const { port } = server;
  /** Ends the emulator while it still owes the answer to a command. */
  const endDuring = async (call) => {
    await call(async (client) => {
      server.hang = true;
      const pending = client.info();
      pending.catch(() => {});
      await server.stop();
      return await pending;
    });
  };
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port });
    const warnings = [];
    const ctx = { logger: { warn: (text) => warnings.push(text) }, client: {
      viceWaitForStop: (ms) => backend.waitForStop(ms), viceInspect: (fn) => backend.withMonitor(fn),
      viceRegistersAvailable: () => backend.withMonitor((client) => client.registersAvailable()), viceRegistersGet: () => backend.withMonitor((client) => client.registersGet()),
    } };
    for (const [name, call] of [["one connection", (fn) => backend.withMonitor(fn)], ["the session", (fn) => backend.controlCpu(fn)]]) {
      await backend.readMemory(0x0400, 1);
      await assert.rejects(endDuring(call), (error) => error instanceof ViceSessionLostError
        && /^VICE has ended during this call \(.+\)\. Its memory, the loaded program, attached disk images and checkpoints are gone\. The next call starts a new, empty machine\.$/.test(error.message), name);
      server = await startViceMockServer({ port });
      // A report about the CPU leaves out what it cannot read, but not this.
      await assert.rejects(reportCpu(ctx), /VICE was started again: the machine was reset/, name);
      assert.equal((await backend.readMemory(0x0400, 4)).length, 4, name);
    }
    assert.deepEqual(warnings, []);
    // A broken connection to an emulator that still runs is something else.
    await assert.rejects(backend.withMonitor(async (client) => {
      server.hang = true;
      const pending = client.info();
      pending.catch(() => {});
      server.dropConnections();
      try { return await pending; } finally { server.hang = false; }
    }), (error) => !(error instanceof ViceSessionLostError));
    assert.equal((await backend.readMemory(0x0400, 4)).length, 4);
  } finally {
    await server.stop();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("VICE-7 a cold start waits for the emulator's own boot: no reset, no fixed 1 s sleep", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = path.resolve(import.meta.dirname, "..");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-cold-"));
  const log = path.join(dir, "commands.json");
  const fakeTs = path.join(dir, "fake-vice.mts");
  fs.writeFileSync(fakeTs, `
import fs from "node:fs";
import { startViceMockServer } from ${JSON.stringify(path.join(root, "src/vice/mockServer.ts"))};
const port = Number(process.argv[process.argv.indexOf("-binarymonitoraddress") + 1].split(":")[1]);
const server = await startViceMockServer({ port });
setInterval(() => { fs.writeFileSync(${JSON.stringify(log + ".tmp")}, JSON.stringify(server.commands.map((c) => c[0]))); fs.renameSync(${JSON.stringify(log + ".tmp")}, ${JSON.stringify(log)}); }, 20);
`);
  const fake = path.join(dir, "x64sc");
  fs.writeFileSync(fake, `#!/bin/sh\ncd ${root} && exec node --import tsx/esm ${fakeTs} "$@"\n`, { mode: 0o755 });
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, VICE_BINARY: process.env.VICE_BINARY, VICE_HEADLESS: process.env.VICE_HEADLESS };
  delete process.env.VICE_TEST_TARGET;
  process.env.VICE_BINARY = fake;
  process.env.VICE_HEADLESS = "1";
  const free = await startViceMockServer();
  const port = free.port;
  await free.stop();
  const backend = new ViceBackend({ host: "127.0.0.1", port });
  try {
    // The time of a start depends on the load of the computer, so the test looks at the waits themselves.
    const waits = [];
    const original = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => original((...values) => { waits.push(ms); callback(...values); }, ms, ...args);
    try {
      assert.equal(await backend.ping(), true);
    } finally {
      globalThis.setTimeout = original;
    }
    await new Promise((r) => setTimeout(r, 100));
    const commands = JSON.parse(fs.readFileSync(log, "utf8"));
    assert.ok(!commands.includes(0xcc), `no reset was sent: ${commands}`);
    assert.ok(commands.includes(0x01), "the screen was read");
    assert.ok(waits.length > 0 && Math.max(...waits) < 1000, `no fixed wait of a second: ${waits}`);
  } finally {
    await backend.poweroff().catch(() => {});
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VICE-15 the autoload wait reads the machine state with one memory read per poll", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-mount-"));
  const image = path.join(dir, "disk.d64");
  fs.writeFileSync(image, Buffer.alloc(174848));
  const saved = { VICE_TEST_TARGET: process.env.VICE_TEST_TARGET, C64BRIDGE_ALLOWED_DIRS: process.env.C64BRIDGE_ALLOWED_DIRS };
  process.env.VICE_TEST_TARGET = "mock";
  process.env.C64BRIDGE_ALLOWED_DIRS = dir;
  const server = await startViceMockServer({ autoloadDelayMs: 600 });
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    const ranges = [];
    const original = ViceClient.prototype.memGet;
    ViceClient.prototype.memGet = function (start, end) { ranges.push(`${start.toString(16)}-${end.toString(16)}`); return original.call(this, start, end); };
    let result;
    try {
      result = await backend.driveMount("8", image);
    } finally {
      ViceClient.prototype.memGet = original;
    }
    assert.equal(result.success, true);
    assert.ok(ranges.length >= 2);
    assert.deepEqual([...new Set(ranges)], ["2b-7e7"], "every poll is one read of $002B-$07E7");
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

async function withBackend(body) {
  const { ViceBackend } = await import("../src/device.js");
  const saved = process.env.VICE_TEST_TARGET;
  process.env.VICE_TEST_TARGET = "mock";
  const server = await startViceMockServer();
  try {
    await body(new ViceBackend({ host: "127.0.0.1", port: server.port }), server);
  } finally {
    await server.stop();
    if (saved === undefined) delete process.env.VICE_TEST_TARGET; else process.env.VICE_TEST_TARGET = saved;
  }
}

const word = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);

test("PROGMEM-4 load_prg at $0801 moves VARTAB, ARYTAB and STREND behind the program and says it reset the machine", async () => {
  await withBackend(async (backend) => {
    const prg = Buffer.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x41, 0x22, 0x00, 0x00, 0x00]); // 10 PRINT"A"
    const result = await backend.loadPrg(prg);
    assert.equal(result.success, true);
    assert.equal(result.details.reset, true);
    assert.equal(result.details.loadAddress, "$0801");
    assert.equal(result.details.endAddress, "$080C");
    const ptrs = await backend.readMemory(0x2b, 8);
    assert.equal(word(ptrs, 0), 0x0801);
    assert.equal(word(ptrs, 2), 0x080c, "VARTAB");
    assert.equal(word(ptrs, 4), 0x080c, "ARYTAB");
    assert.equal(word(ptrs, 6), 0x080c, "STREND");
  });
});

test("VICE-5 a PRG that does not load at $0801 leaves BASIC's pointers alone and is started with SYS", async () => {
  await withBackend(async (backend, server) => {
    const before = await backend.readMemory(0x2b, 8);
    const result = await backend.runPrg(Buffer.from([0x00, 0xc0, 0xa9, 0x01, 0x8d, 0x20, 0xd0, 0x60]));
    assert.deepEqual([...await backend.readMemory(0x2b, 8)], [...before]);
    assert.deepEqual(server.keyboardFeeds.map((b) => b.toString("latin1")), ["SYS49152\r"]);
    assert.equal(result.details.started, "SYS 49152");
    assert.equal(result.details.loadAddress, "$C000");
    const loaded = await backend.loadPrg(Buffer.from([0x00, 0xc0, 0x60]));
    assert.equal(loaded.details.basicPointersSet, false);
    assert.deepEqual([...await backend.readMemory(0x2b, 8)], [...before]);
  });
});

test("a PRG that runs past $FFFF is refused before the machine is reset", async () => {
  await withBackend(async (backend, server) => {
    await assert.rejects(() => backend.loadPrg(Buffer.concat([Buffer.from([0xf0, 0xff]), Buffer.alloc(0x20)])), /runs past \$FFFF/);
    assert.ok(!server.commands.some(([cmd]) => cmd === 0xcc));
  });
});

test("DEVICE-4 a keyboard feed that nothing consumes stops waiting after the buffer count stalls, and can be aborted", async () => {
  await withBackend(async (backend, server) => {
    server.memory[0xc6] = 5; // a program that never reads the keyboard leaves the KERNAL buffer count as it is
    const started = Date.now();
    const result = await backend.feedKeyboard(new Uint8Array(512).fill(0x41), { drainTimeoutMs: 60_000 });
    const ms = Date.now() - started;
    assert.equal(result.status, "timeout");
    assert.equal(result.pending, 5);
    assert.ok(ms >= 1_900 && ms < 4_000, `waited ${ms} ms (limit was 60 s)`);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const abortStarted = Date.now();
    await assert.rejects(() => backend.feedKeyboard(new Uint8Array([0x41]), { drainTimeoutMs: 60_000, signal: controller.signal }), /abort/i);
    assert.ok(Date.now() - abortStarted < 1_000);
    // The monitor is free again for the next operation.
    assert.equal((await backend.readMemory(0x0400, 2)).length, 2);
  });
});

test("VICE-10 client methods: version, banks, bank read, snapshot dump and undump against the mock", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-client-snapshot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snapshotPath = path.join(dir, "level1.vsf");
  const snapshotName = Buffer.from(snapshotPath, "utf8");

  await withMock(async (client) => {
    assert.deepEqual(await client.versionInfo(), { version: "3.11.0.0", svnRevision: 0 });
    // The bank list of x64sc 3.11 (test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.11.json); "default" and "cpu" share ID 0.
    assert.deepEqual(await client.banksAvailable(), [{ id: 0, name: "default" }, { id: 0, name: "cpu" }, { id: 1, name: "ram" }, { id: 2, name: "rom" }, { id: 3, name: "io" }, { id: 4, name: "cart" }]);
    await client.memSet(0xa000, Buffer.from([1, 2, 3]));
    const sent = [];
    const send = client.send.bind(client);
    client.send = (cmd, body, options) => { sent.push([cmd, body ? Buffer.from(body) : undefined]); return send(cmd, body, options); };
    assert.deepEqual([...await client.memGetBank(0xa000, 0xa002, 1)], [1, 2, 3]);
    // The specification's memory get layout: FX | SA:u16 | EA:u16 | MS | BI:u16, with the bank id at offset 6.
    assert.deepEqual(sent.at(-1), [0x01, Buffer.from([0x00, 0x00, 0xa0, 0x02, 0xa0, 0x00, 0x01, 0x00])]);
    await client.registersSet([{ name: "PC", value: 0x1234 }]);
    await client.dumpSnapshot(snapshotPath, { saveRoms: true });
    assert.deepEqual(sent.at(-1), [0x41, Buffer.concat([Buffer.from([1, 0, snapshotName.length]), snapshotName])]);
    assert.equal(fs.existsSync(snapshotPath), false, "mock Dump must not create a host file");
    await client.memSet(0xa000, Buffer.from([9, 9, 9]));
    await client.registersSet([{ name: "PC", value: 0x4321 }]);
    assert.equal(await client.undumpSnapshot(snapshotPath), 0x1234, "undump returns the restored program counter");
    assert.deepEqual([...await client.memGet(0xa000, 0xa002)], [1, 2, 3]);
    await assert.rejects(() => client.undumpSnapshot(path.join(dir, "missing.vsf")), /BM error 0x8f .* in undump 0x42/);
    await assert.rejects(() => client.dumpSnapshot(""), /1-255 bytes/);
  });
});

test("VICE-14 poweroff after a verified external emulator went away does not launch one", async () => {
  const { ViceBackend } = await import("../src/device.js");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-off-gone-"));
  const marker = path.join(dir, "launched");
  const fake = path.join(dir, "x64sc");
  fs.writeFileSync(fake, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  const saved = { VICE_BINARY: process.env.VICE_BINARY, VICE_TEST_TARGET: process.env.VICE_TEST_TARGET };
  process.env.VICE_BINARY = fake;
  delete process.env.VICE_TEST_TARGET;
  const server = await startViceMockServer();
  try {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    await backend.readMemory(0x0400, 4); // the probe succeeds: the emulator counts as verified
    await server.stop();
    const result = await backend.poweroff();
    assert.equal(result.success, true);
    assert.equal(result.details?.running, false);
    assert.equal(fs.existsSync(marker), false, "no emulator was launched");
  } finally {
    await server.stop();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
