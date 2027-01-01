import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { startViceMockServer } from "../src/vice/mockServer.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";

// These tests drive the same C64Client methods the c64_debug, c64_system and c64_memory tools
// call, against a mock server that behaves like VICE 3.10 (see src/vice/mockServer.ts).

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate, message, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail(message);
}

async function withClient(body, serverOptions = {}) {
  const names = ["C64BRIDGE_CONFIG", "C64_MODE", "VICE_TEST_TARGET", "VICE_PORT", "VICE_HOST"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const server = await startViceMockServer({ host: "127.0.0.1", port: 0, ...serverOptions });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-session-"));
  const configPath = path.join(dir, "c64bridge.json");
  fs.writeFileSync(configPath, JSON.stringify({ vice: { host: "127.0.0.1", port: server.port } }), "utf8");
  process.env.C64BRIDGE_CONFIG = configPath;
  process.env.C64_MODE = "vice";
  process.env.VICE_TEST_TARGET = "mock";
  delete process.env.VICE_PORT;
  delete process.env.VICE_HOST;
  try {
    const client = new C64Client("http://unused.local", { forceC64uFacade: false });
    await client.info();
    await waitUntil(() => server.openConnections === 0, "the start-up connections are closed");
    await body(client, server);
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

const PC_REGISTER_ID = 3; // x64sc 3.10 (and the mock): PC is register 3
const pcOf = async (client) => (await client.viceRegistersGet(0)).find((r) => r.id === PC_REGISTER_ID).value;

async function waitForState(client, args) {
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const previous = getPlatformStatus().id;
  setPlatform("vice");
  try {
    const result = await toolRegistry.invoke(
      "c64_debug",
      { op: "wait_for_state", ...args },
      { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform },
    );
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    return result.structuredContent.data;
  } finally {
    setPlatform(previous);
  }
}

test("a step leaves the CPU stopped across later calls", async () => {
  await withClient(async (client, server) => {
    await client.viceStepInstructions(1);
    assert.equal(server.running, false, "the CPU is stopped after the step");
    const opened = server.connectionsOpened;
    const first = await pcOf(client);
    await client.readMemoryRaw(0x0400, 4);
    await delay(50);
    const second = await pcOf(client);
    assert.equal(first, 3, "one step advances the mock PC by one instruction");
    assert.equal(second, first, "the PC does not move while the CPU is stopped");
    assert.equal(server.running, false, "an ordinary read leaves the stopped CPU stopped");
    assert.equal(server.connectionsOpened, opened, "no new monitor connection was opened");

    await client.viceStepInstructions(1);
    assert.equal(await pcOf(client), 6, "a second step continues from the first");

    await client.viceExitMonitor();
    assert.equal(server.running, true);
    await waitUntil(() => server.openConnections === 0, "the session closes once nothing keeps it open");
  });
});

test("after a checkpoint of a drive the report shows the CPU of the drive, which a step moves then", async () => {
  await withClient(async (client, server) => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const run = async (op, args = {}) => {
      const result = await toolRegistry.invoke("c64_debug", { op, ...args }, { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform });
      return { text: result.content[0].text, ...result.structuredContent.data };
    };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      const drive = await client.viceCheckpointCreate({ start: 0xec00, memspace: 1 });
      const computer = await client.viceCheckpointCreate({ start: 0xc000 });
      assert.ok(server.hitCheckpoint(drive.id));
      await client.viceWaitForStop(3_000);
      const stop = await run("get_monitor_state");
      assert.deepEqual([stop.steppedDrive.drive, stop.steppedDrive.pc], [8, "$EC00"]);
      assert.match(stop.reason, /^checkpoint \d+: drive 8 execute \$EC00, hit 1$/);
      const stepped = await run("step");
      assert.match(stepped.text, /CPU of drive 8 at PC=\$EC03, which is the one that steps now; the C64 is at PC=\$0000/);
      assert.deepEqual([stepped.steppedDrive.pc, stepped.pc], ["$EC03", "$0000"]);
      // It stays so until a checkpoint of the C64 stops.
      await run("continue_execution");
      assert.ok(server.hitCheckpoint(computer.id));
      await client.viceWaitForStop(3_000);
      const after = await run("step");
      assert.deepEqual([after.steppedDrive, after.pc], [undefined, "$C003"]);
    } finally {
      setPlatform(previous);
    }
  });
});

test("continue resumes the CPU and a later checkpoint hit is observed by wait_for_state", async () => {
  await withClient(async (client, server) => {
    const created = await client.viceCheckpointCreate({ start: 0xc013 });
    assert.equal(server.running, true, "creating a checkpoint leaves a running CPU running");
    assert.equal(server.openConnections, 1, "the connection that holds a stopping checkpoint stays open");

    const waiting = waitForState(client, { timeoutMs: 3_000 });
    // The CPU is only running between the tool's own monitor commands; hit it as soon as it runs.
    await waitUntil(() => server.hitCheckpoint(created.id), "the CPU runs and reaches the checkpoint");
    const first = await waiting;
    assert.equal(first.matched, true);
    assert.equal(server.running, false);

    await client.readMemoryRaw(0x0400, 4);
    assert.equal(server.running, false, "a read while stopped at the checkpoint leaves the CPU stopped");

    await client.viceExitMonitor();
    assert.equal(server.running, true);

    const again = waitForState(client, { timeoutMs: 3_000 });
    await waitUntil(() => server.hitCheckpoint(created.id), "the CPU runs and reaches the checkpoint again");
    assert.equal((await again).matched, true, "the second hit is observed too");

    const timedOut = await (async () => {
      await client.viceExitMonitor();
      return waitForState(client, { timeoutMs: 150 });
    })();
    assert.equal(timedOut.matched, false, "no hit within the timeout is reported as a timeout");
    assert.equal(timedOut.timedOut, true);
  });
});

test("wait_for_state identifies a temporary store watchpoint rather than checkpoints at the PC", async () => {
  await withClient(async (client, server) => {
    await client.viceCheckpointCreate({ start: await pcOf(client), stopOnHit: false });
    const watch = await client.viceCheckpointCreate({
      start: 0x4000, temporary: true, operations: { store: true },
    });
    assert.equal(server.hitCheckpoint(watch.id), true);

    const result = await waitForState(client, { timeoutMs: 1_000 });
    assert.equal(result.matched, true);
    assert.deepEqual(result.checkpointIds, [watch.id]);
    assert.equal((await client.viceCheckpointList()).some((cp) => cp.id === watch.id), false);

    await client.viceExitMonitor();
    await client.explicitPause();
    assert.equal((await waitForState(client, { timeoutMs: 1_000 })).checkpointIds, undefined);
  });
});

test("a reused VICE checkpoint ID does not inherit its previous label", async () => {
  await withClient(async (client, server) => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      const ctx = { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform };
      const create = async (args) => {
        const result = await toolRegistry.invoke("c64_debug", { op: "create_checkpoint", ...args }, ctx);
        assert.equal(result.isError, undefined, JSON.stringify(result.content));
        return result.structuredContent.data.checkpoint;
      };
      const first = await create({ address: "$C000", temporary: true, label: "first" });
      assert.equal(first.label, "first");
      assert.equal(server.hitCheckpoint(first.id), true);
      await waitForState(client, { timeoutMs: 1_000 });
      await client.viceExitMonitor();

      // x64sc reuses the ID when the last checkpoint disappears. The mock
      // uses a monotonic counter, so reproduce x64sc's next ID explicitly.
      server.nextCheckpointId = first.id;
      const next = await create({ address: "$C001" });
      assert.equal(next.id, first.id);
      assert.equal(next.label, undefined);
    } finally {
      setPlatform(previous);
    }
  });
});

test("resume with a stopping checkpoint keeps the connection, deleting the last checkpoint closes it", async () => {
  await withClient(async (client, server) => {
    const created = await client.viceCheckpointCreate({ start: 0xc013 });
    server.hitCheckpoint(created.id);
    await waitForState(client, { timeoutMs: 1_000 });

    await client.viceExitMonitor();
    assert.equal(server.running, true);
    const opened = server.connectionsOpened;
    await client.readMemoryRaw(0x0400, 4);
    assert.equal(server.connectionsOpened, opened, "the next call reuses the open session connection");
    assert.equal(server.openConnections, 1);
    assert.equal(server.running, true, "the read leaves the running CPU running");

    await client.viceCheckpointDelete(created.id);
    await waitUntil(() => server.openConnections === 0, "the session closes with the last stopping checkpoint");
    assert.equal(server.running, true);
    assert.equal(server.unsafeCloses, 0, "no connection was closed while a stopping checkpoint existed");
  });
});

test("a checkpoint that does not stop the CPU does not keep a connection open", async () => {
  await withClient(async (client, server) => {
    await client.viceCheckpointCreate({ start: 0xc013, stopOnHit: false });
    await waitUntil(() => server.openConnections === 0, "the connection is closed");
    assert.equal(server.running, true);
  });
});

test("an ordinary read leaves a running CPU running and a stopped CPU stopped", async () => {
  await withClient(async (client, server) => {
    await client.readMemoryRaw(0x0400, 4);
    assert.equal(server.running, true, "a read without a session lets the CPU run again");

    const created = await client.viceCheckpointCreate({ start: 0xc013 });
    await client.readMemoryRaw(0x0400, 4);
    assert.equal(server.running, true, "a read through a session leaves a running CPU running");
    await client.writeMemoryRaw(0x1000, Uint8Array.of(1, 2));
    assert.equal(server.running, true, "a write through a session leaves a running CPU running");
    await client.viceCheckpointDelete(created.id);

    assert.equal((await client.explicitPause()).success, true);
    assert.equal(server.running, false);
    await client.readMemoryRaw(0x0400, 4);
    assert.equal(server.running, false, "a read through a session leaves a stopped CPU stopped");
    assert.equal((await client.explicitResume()).success, true);
    assert.equal(server.running, true);
  });
});

test("an operation that sends exit itself does not undo an explicit pause", async () => {
  await withClient(async (client, server) => {
    await client.explicitPause();
    await client.viceExitMonitor();
    assert.equal(server.running, true, "continue_execution ends the pause");
    await client.explicitPause();
    const result = await client.runPrg(Buffer.from([0x01, 0x08, 0x00, 0x00]));
    assert.equal(result.success, true);
    await client.explicitResume();
  });
});

test("a command that times out loses the session, and the next call reports it once", async () => {
  const saved = process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS;
  process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS = "200";
  try {
    await withClient(async (client, server) => {
      await client.explicitPause();
      server.hang = true;
      await assert.rejects(() => client.readMemoryRaw(0x0400, 4), /timed out/);
      server.hang = false;

      await assert.rejects(() => client.readMemoryRaw(0x0400, 4), (error) => {
        assert.match(String(error.message), /debug session was lost/);
        assert.match(String(error.message), /explicit pause/);
        assert.match(String(error.message), /CPU state is unknown/);
        return true;
      });

      const data = await client.readMemoryRaw(0x0400, 4);
      assert.equal(data.length, 4, "the call after the report works on a fresh connection");
      assert.equal(server.running, true, "the machine runs again; the lost pause is not silently simulated");
      const resume = await client.explicitResume();
      assert.equal(resume.success, true);
      assert.equal(resume.details.warning, undefined, "the loss is reported only once");
    });
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS;
    else process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS = saved;
  }
});

test("after a disconnect, reads recover the monitor session for armed checkpoints", async () => {
  await withClient(async (client, server) => {
    const checkpoint = await client.viceCheckpointCreate({ start: 0xc000 });
    server.dropConnections();
    const deadline = Date.now() + 2_000;
    while ((await client.viceWaitForStop(0)).session) {
      assert.ok(Date.now() < deadline, "client noticed the disconnect");
      await delay(10);
    }
    await assert.rejects(() => client.viceCheckpointList(), /debug session was lost/);
    assert.equal((await client.viceCheckpointList())[0].id, checkpoint.id);
    assert.equal(server.openConnections, 1);
    assert.equal(server.hitCheckpoint(checkpoint.id), true);
    assert.deepEqual((await waitForState(client, { timeoutMs: 1_000 })).checkpointIds, [checkpoint.id]);
  });
});

test("creating a one-shot checkpoint while paused cannot implicitly resume the CPU", async () => {
  await withClient(async (client, server) => {
    await client.explicitPause();
    await assert.rejects(
      client.viceCheckpointCreate({ start: 0xc000, temporary: true }),
      /temporary checkpoint.*resume/i,
    );
    assert.equal(server.running, false);
    assert.deepEqual(await client.viceCheckpointList(), []);
  });
});

test("a temporary checkpoint in busy code gets its condition before the CPU can hit it", async () => {
  await withClient(async (client, server) => {
    server.busyAddress = 0xc008;
    const temporary = { start: 0xc008, temporary: true };
    const created = await client.viceCheckpointCreate(temporary, "A == $07");
    assert.deepEqual([created.enabled, created.hasCondition], [true, true]);
    const [listed] = await client.viceCheckpointList();
    assert.deepEqual([listed.id, listed.enabled, listed.hasCondition], [created.id, true, true]);
    assert.equal(server.running, true);
    assert.deepEqual(server.commands.map(([cmd]) => cmd).filter((cmd) => [0x12, 0x15, 0x22].includes(cmd)), [0x12, 0x22, 0x15]);
    await client.viceCheckpointDelete(created.id);

    const disabled = await client.viceCheckpointCreate({ ...temporary, enabled: false }, "A == $07");
    assert.equal(disabled.enabled, false);
    assert.equal((await client.viceCheckpointGet(disabled.id)).enabled, false);
    await client.viceCheckpointDelete(disabled.id);

    // A refused condition is the error the caller sees; the program goes on and no checkpoint stays.
    await assert.rejects(client.viceCheckpointCreate(temporary, "A =="), /condition set/);
    assert.equal(server.running, true);
    assert.deepEqual(await client.viceCheckpointList(), []);
  });
});

test("a connection closed by VICE while paused is reported by resume as a warning", async () => {
  await withClient(async (client, server) => {
    await client.explicitPause();
    server.dropConnections();
    await delay(100);
    const resume = await client.explicitResume();
    assert.equal(resume.success, true);
    assert.match(String(resume.details?.warning), /debug session was lost/);
  });
});

test("reset keeps stopping checkpoints and the connection that holds them (VICE-1)", async () => {
  await withClient(async (client, server) => {
    const { id } = await client.viceCheckpointCreate({ start: 0xc013 });
    assert.equal(server.stoppingCheckpoints, 1);
    await client.reset();
    assert.equal(server.unsafeCloses, 0, "the connection was not closed with a stopping checkpoint set");
    assert.equal(server.stoppingCheckpoints, 1, "the checkpoint survived the reset, as it does in VICE");
    assert.deepEqual((await client.viceCheckpointList()).map((entry) => entry.id), [id], "the reset removed only the checkpoints of its own wait");
  }, { wedgeOnUnsafeClose: true });
});

test("a debugging session never closes its connection while a stopping checkpoint exists", async () => {
  await withClient(async (client, server) => {
    const created = await client.viceCheckpointCreate({ start: 0xc013 });
    const opened = server.connectionsOpened;
    for (let i = 0; i < 5; i += 1) {
      await client.readMemoryRaw(0x0400, 4);
      await client.viceStepInstructions(1);
      await client.viceExitMonitor();
    }
    await client.explicitPause();
    await client.explicitResume();
    assert.equal(server.connectionsOpened, opened, "one connection served every call");
    assert.equal(server.unsafeCloses, 0);
    await client.viceCheckpointDelete(created.id);
    assert.equal(server.unsafeCloses, 0);
  }, { wedgeOnUnsafeClose: true });
});

test("a tool call's pause does not end a debugger stop", async () => {
  await withClient(async (client, server) => {
    await client.viceStepInstructions(1);
    assert.equal(server.running, false);
    const owned = await client.acquirePause();
    assert.equal(owned.success, true);
    await client.readMemoryRaw(0x0400, 4);
    await client.releasePause();
    assert.equal(server.running, false, "releasing a tool call's pause leaves the debugger stop in place");
    await client.viceExitMonitor();
    assert.equal(server.running, true);
  });
});

async function withBackend(body, serverOptions = {}) {
  const saved = { warp: process.env.VICE_WARP, visible: process.env.VICE_VISIBLE };
  process.env.VICE_WARP = "true"; // short first boot check
  await withClient(async (_client, server) => {
    const backend = new ViceBackend({ host: "127.0.0.1", port: server.port });
    await body(backend, server);
  }, serverOptions);
  for (const [name, value] of [["VICE_WARP", saved.warp], ["VICE_VISIBLE", saved.visible]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function armBreakpointAt(backend, pc) {
  const created = await backend.checkpointOperation(async (c) => {
    await c.registersSet([{ name: "PC", value: pc }]);
    return c.checkpointCreate({ start: pc, stopOnHit: true });
  });
  return created.id;
}

async function hitWhenRunning(server, id) {
  const deadline = Date.now() + 3_000;
  while (!server.hitCheckpoint(id)) {
    if (Date.now() > deadline) assert.fail("the CPU never ran to the checkpoint");
    await delay(1);
  }
}

test("a disconnect before checkpoint recount still recovers a newly armed breakpoint", async () => {
  await withBackend(async (backend, server) => {
    let id;
    await assert.rejects(backend.checkpointOperation(async (client) => {
      ({ id } = await client.checkpointCreate({ start: 0xc000 }));
      server.dropConnections();
    }));
    await assert.rejects(backend.withMonitor((client) => client.checkpointList()), /debug session was lost/);
    await assert.rejects(backend.withExclusiveMonitor(() => assert.fail("exclusive scenario ran with an armed breakpoint")), /debug session is open/);
    assert.deepEqual((await backend.withMonitor((client) => client.checkpointList())).map((cp) => cp.id), [id]);
    assert.equal(backend.sessionInfo().open, true);
    assert.equal(backend.sessionInfo().stoppingCheckpoints, 1);
  });
});

test("feedKeyboard stops at a checkpoint hit and does not resume the CPU past it", async () => {
  await withBackend(async (backend, server) => {
    const id = await armBreakpointAt(backend, 0xc000);
    const feeding = backend.feedKeyboard(new TextEncoder().encode("SYS49152\r"));
    await waitUntil(() => server.keyboardFeeds.length === 1, "the keys were fed");
    await hitWhenRunning(server, id);
    const result = await feeding;
    assert.equal(result.status, "stopped");
    assert.equal(result.stoppedAt, 0xc000, "the real PC is reported");
    assert.equal(server.running, false, "the CPU is still stopped at the breakpoint");
    const exitsAfterFeed = server.commands.slice(server.commands.findIndex(([cmd]) => cmd === 0x72)).filter(([cmd]) => cmd === 0xaa);
    assert.equal(exitsAfterFeed.length, 1, "the monitor was exited once, before the hit, and never again");
    assert.equal(backend.sessionInfo().debugStop, true);
  });
});

test("feedKeyboard with an entry is over when the CPU executes it, whatever the program then stores in $C6", async () => {
  await withBackend(async (backend, server) => {
    server.poke(0xc6, [9]);
    const feeding = backend.feedKeyboard(new TextEncoder().encode("SYS49152\r"), { entry: 0xc000 });
    let id;
    await waitUntil(() => {
      id = server.commands.length && [...server.checkpoints.values()].find(({ start }) => start === 0xc000)?.id;
      return id !== undefined && server.hitCheckpoint(id);
    }, "the CPU reaches the entry");
    assert.deepEqual(await feeding, { delivered: 9, status: "drained", pending: 0 });
    assert.equal(server.running, true, "the checkpoint does not stop the program");
    assert.equal(server.checkpoints.size, 0);
    // Without the entry the keys count as waiting, and the checkpoint does not stay behind.
    assert.equal((await backend.feedKeyboard(new TextEncoder().encode("A"), { entry: 0xc000, drainTimeoutMs: 100 })).status, "timeout");
    assert.equal(server.checkpoints.size, 0);
  });
});

test("run_prg that meets a checkpoint during the reset leaves the CPU stopped and does not start the program", async () => {
  await withBackend(async (backend, server) => {
    const id = await armBreakpointAt(backend, 0xe000);
    const prg = Buffer.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x48, 0x49, 0x22, 0x00, 0x00, 0x00]);
    const running = backend.runPrg(prg);
    const settled = running.then(() => null, (error) => error);
    await waitUntil(() => server.commands.some(([cmd]) => cmd === 0xcc), "the reset was sent");
    await hitWhenRunning(server, id);
    const error = await settled;
    assert.match(String(error?.message), /^Checkpoint \d+ \(exec \$E000\) stopped the CPU during the reset/);
    assert.match(error.message, new RegExp(`delete_checkpoint or toggle_checkpoint, id ${id}\\)`));
    assert.doesNotMatch(error.message, /Resume/);
    assert.equal(server.running, false, "the CPU was not resumed past the checkpoint");
    assert.equal(server.keyboardFeeds.length, 0, "RUN was not typed");
    assert.equal(backend.sessionInfo().debugStop, true);
  });
});

const HELLO_PRG = Buffer.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x48, 0x49, 0x22, 0x00, 0x00, 0x00]);

test("a program start after a breakpoint stop or a pause leaves the CPU running and keeps the checkpoints", async () => {
  for (const stop of ["breakpoint", "pause"]) {
    for (const start of ["runPrg", "loadPrg"]) {
      await withBackend(async (backend, server) => {
        const id = await armBreakpointAt(backend, 0xc000);
        if (stop === "breakpoint") {
          await hitWhenRunning(server, id);
          await waitUntil(() => backend.isCpuStopped(), "the debugger stop is seen");
        } else {
          await backend.pause();
        }
        assert.equal(server.running, false);
        await backend[start](HELLO_PRG);
        assert.equal(server.running, true, `${start} after a ${stop}: the CPU runs`);
        assert.equal(backend.isCpuStopped(), false);
        assert.equal(server.stoppingCheckpoints, 1, "the checkpoint stays set");
        // The kept checkpoint stops the new program, so a breakpoint before its first instruction works.
        await hitWhenRunning(server, id);
        await waitUntil(() => backend.isCpuStopped(), "the new program stops at the checkpoint");
      });
    }
  }
});

test("run_prg reports a checkpoint that stops the new program and names the call that resumes it", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vice-run-")), "hello.prg");
  fs.writeFileSync(file, HELLO_PRG);
  await withClient(async (client, server) => {
    const id = (await client.viceCheckpointCreate({ start: 0xc000 })).id;
    const run = client.runPrgFile.bind(client);
    client.runPrgFile = async (...args) => {
      const result = await run(...args);
      await hitWhenRunning(server, id);
      assert.equal((await client.viceWaitForStop(2_000)).stopped, true);
      return result;
    };
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      for (const verify of [false, true]) {
        const result = await toolRegistry.invoke("c64_program", { op: "run_prg", path: file, verify }, { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform });
        assert.equal(result.isError, undefined, result.content[0].text);
        assert.match(result.content[0].text, /checkpoint \d+ stopped the CPU.*continue_execution/);
        assert.equal(result.structuredContent.data.stopped, true);
        assert.notEqual(result.structuredContent.data.verified, true);
      }
    } finally {
      setPlatform(previous);
    }
  });
});

test("run_prg fails when the reset before the load does not reach BASIC", async (t) => {
  process.env.C64BRIDGE_VICE_RESET_TIMEOUT_MS = "300";
  t.after(() => { delete process.env.C64BRIDGE_VICE_RESET_TIMEOUT_MS; });
  await withBackend(async (backend, server) => {
    await assert.rejects(backend.runPrg(HELLO_PRG), /did not reach the BASIC prompt.*power_cycle/);
    assert.equal(server.keyboardFeeds.length, 0, "RUN was not typed");
    assert.equal(server.running, true);
  }, { bootMs: 60_000 });
});

test("a cartridge signature left in RAM is removed before the reset of a program start", async () => {
  await withBackend(async (backend) => {
    await backend.writeMemory(0x8004, Buffer.from([0xc3, 0xc2, 0xcd, 0x38, 0x30]));
    await backend.runPrg(HELLO_PRG);
    assert.equal((await backend.readMemory(0x8004, 1))[0], 0);
    await backend.writeMemory(0x8004, Buffer.from([1, 2, 3, 4, 5]));
    await backend.runPrg(HELLO_PRG);
    assert.deepEqual([...await backend.readMemory(0x8004, 5)], [1, 2, 3, 4, 5], "other data stays");
  });
});

test("shutdown deletes stopping checkpoints even while a monitor operation is in flight", async () => {
  await withBackend(async (backend, server) => {
    await armBreakpointAt(backend, 0xc000);
    assert.equal(server.stoppingCheckpoints, 1);
    const prg = Buffer.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x48, 0x49, 0x22, 0x00, 0x00, 0x00]);
    const inflight = backend.runPrg(prg).then(() => null, (error) => error); // waits for the 4 s boot
    await waitUntil(() => server.commands.some(([cmd]) => cmd === 0xcc), "the reset is in flight");
    const started = Date.now();
    await ViceBackend.endAllSessions();
    assert.ok(Date.now() - started < 1_500, `shutdown did not wait for the operation (${Date.now() - started} ms)`);
    assert.equal(server.stoppingCheckpoints, 0, "the stopping checkpoint was deleted");
    assert.equal(server.unsafeCloses, 0, "the connection was closed only after the delete");
    await inflight;
  }, { bootMs: 4_000, wedgeOnUnsafeClose: true });
});

test("shutdown with a checkpoint creation queued behind it leaves no stopping checkpoint and closes safely", async () => {
  await withBackend(async (backend, server) => {
    await armBreakpointAt(backend, 0xc000);
    assert.equal(server.stoppingCheckpoints, 1);
    // The creation is queued first, then shutdown starts before its command has gone out.
    const queued = backend.checkpointOperation((c) => c.checkpointCreate({ start: 0xc100, stopOnHit: true })).then(() => null, (error) => error);
    await ViceBackend.endAllSessions();
    await queued;
    assert.equal(server.stoppingCheckpoints, 0, "no stopping checkpoint survives the shutdown");
    assert.equal(server.unsafeCloses, 0, "the connection was closed only after every stopping checkpoint was deleted");
  }, { wedgeOnUnsafeClose: true });
});

test("step and step_return wait for the stop that follows the command when VICE acknowledges first", async () => {
  await withClient(async (client, server) => {
    // The acknowledgement arrives 60 ms before the resumed and stopped events.
    const started = Date.now();
    await client.viceStepReturn();
    assert.ok(Date.now() - started >= 50, "the call waited for the stopped event that followed the command");
    assert.equal(await pcOf(client), 0x10, "the PC is the one after the execution, not the one before it");
    assert.equal(server.running, false, "the CPU is stopped, as the session state says");

    await client.viceStepInstructions(1);
    assert.equal(await pcOf(client), 0x13, "a step is waited for in the same way");
    assert.equal(server.running, false);
    await client.viceExitMonitor();
    assert.equal(server.running, true);
  }, { stepEventDelayMs: 60 });
});

test("step rejects a count too large for the VICE monitor before executing it", async () => {
  await withClient(async (client, server) => {
    const previous = getPlatformStatus().id;
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    setPlatform("vice");
    try {
      const ctx = { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform };
      const before = await pcOf(client);
      const result = await toolRegistry.invoke("c64_debug", { op: "step", count: 65536 }, ctx);
      assert.equal(result.isError, true);
      assert.match(result.content.map((item) => item.text).join("\n"), /65535/);
      assert.equal(await pcOf(client), before);
      assert.equal(server.running, true);
    } finally {
      setPlatform(previous);
    }
  });
});

test("HARD03-018 step and step_return do not report success when the CPU did not stop within the wait", async () => {
  await withClient(async (client, server) => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      const ctx = { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform };
      for (const args of [{ op: "step" }, { op: "step_return" }]) {
        const result = await toolRegistry.invoke("c64_debug", args, ctx);
        const text = result.content.map((c) => c.text ?? "").join("\n");
        assert.ok(!/^Stepped|^Continued execution until/.test(text), text);
        assert.equal(result.structuredContent.data.stopped, false);
        assert.equal(result.structuredContent.data.success, false);
        assert.match(text, /did not finish/);
        assert.match(String(result.structuredContent.data.pc ?? text), /\$[0-9A-Fa-f]{4}/);
        assert.equal(server.running, false, "the tool stopped the CPU");
        await client.viceExitMonitor();
      }
    } finally {
      setPlatform(previous);
    }
  }, { stepEventDelayMs: 2_600 });
});

test("a step over or step_return that does not finish leaves no step armed in VICE", async () => {
  await withClient(async (client, server) => {
    for (const execute of [() => client.viceStepInstructions(1, { stepOver: true }), () => client.viceStepReturn()]) {
      const outcome = await execute();
      assert.equal(outcome.stopped, false);
      // An armed step stops the CPU when the routine returns; without a monitor client VICE 3.10 then hangs.
      assert.equal(server.stepArmed, false, "the unfinished step was cancelled");
      assert.equal(server.running, false, "the CPU stays stopped");
      await client.viceExitMonitor();
      assert.equal(server.running, true);
    }
  }, { routineMs: 30_000 });
});

test("a step that a checkpoint interrupts is over when the CPU goes on", async () => {
  await withClient(async (client, server) => {
    const { id } = await client.viceCheckpointCreate({ start: 0xc010, end: 0xc010, stopOnHit: true, enabled: true, temporary: false, operations: { execute: true, load: false, store: false } });
    for (const execute of [() => client.viceStepInstructions(1, { stepOver: true }), () => client.viceStepReturn()]) {
      const stepping = execute();
      await waitUntil(() => server.stepArmed && server.running, "the routine runs");
      server.hitCheckpoint(id);
      assert.deepEqual((await stepping).checkpointIds, [id]);
      // VICE keeps the step armed at the checkpoint; it would stop the CPU when the routine returns.
      assert.equal(server.stepArmed, true);
      const commands = server.commands.length;
      await client.viceExitMonitor();
      assert.equal(server.stepArmed, false, "the step is cancelled");
      assert.equal(server.running, true, "without another stop");
      assert.equal(server.commands.slice(commands).filter(([command]) => command === 0xaa).length, 0);
      assert.equal((await client.viceWaitForStop(100)).stopped, false);
    }
    // A reset and a program start leave no armed step either.
    const stepping = client.viceStepReturn();
    await waitUntil(() => server.stepArmed && server.running, "the routine runs");
    server.hitCheckpoint(id);
    await stepping;
    await client.reset();
    assert.equal(server.stepArmed, false);
  }, { routineMs: 30_000 });
});

test("create_checkpoint rejects an end address below the start address", async () => {
  await withClient(async (client) => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      const ctx = { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform };
      const result = await toolRegistry.invoke("c64_debug", { op: "create_checkpoint", address: "$C010", endAddress: "$C000" }, ctx);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /\$C000 is below address \$C010/);
      assert.deepEqual(await client.viceCheckpointList(), []);
    } finally {
      setPlatform(previous);
    }
  });
});

test("HARD03-020 mounting a disk stops waiting at a checkpoint hit during the autoload and leaves the CPU stopped", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-mount-stop-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const image = path.join(dir, "disk.d64");
  fs.writeFileSync(image, Buffer.alloc(174848));
  await withBackend(async (backend, server) => {
    const id = await armBreakpointAt(backend, 0xc000);
    const mounting = backend.driveMount("drive8", image);
    await waitUntil(() => server.autostarts.length === 1, "the autostart was sent");
    await delay(100);
    await hitWhenRunning(server, id);
    const result = await mounting;
    assert.equal(server.running, false, "the CPU is still stopped at the checkpoint");
    assert.equal(result.details.stopped, true);
    assert.equal(result.details.pc, "$C000");
    assert.equal(backend.sessionInfo().debugStop, true);
    await delay(900);
    assert.equal(server.running, false, "nothing resumed the CPU afterwards");
  }, { autoloadDelayMs: 800 });
});

test("HARD03-029 injectKeyboardQueue surfaces a checkpoint hit during the feed and a feed queued behind a pause", async () => {
  await withClient(async (client, server) => {
    const created = await client.viceCheckpointCreate({ start: 0xc000 });
    const feeding = client.injectKeyboardQueue(new TextEncoder().encode("SYS49152\r"));
    await waitUntil(() => server.keyboardFeeds.length === 1, "the keys were fed");
    await hitWhenRunning(server, created.id);
    const stopped = await feeding;
    assert.equal(stopped.status, "stopped");
    assert.equal(typeof stopped.stoppedAt, "number");
    assert.equal(typeof stopped.pending, "number");
    assert.equal(stopped.delivered, 9);
    assert.equal(server.running, false);

    // The CPU is stopped, so a further feed only queues; the result says so.
    const queued = await client.injectKeyboardQueue(new TextEncoder().encode("A"));
    assert.equal(queued.status, "queued");
    assert.equal(queued.pending, 1);

    // VICE drops a whole feed silently when more than 16384 bytes are pending: refuse it instead.
    await assert.rejects(() => client.injectKeyboardQueue(new Uint8Array(16_384).fill(0x41)), /16384|16 384/);
  });
});

test("HARD03-029 the queued-key counter restarts when the CPU is resumed", async () => {
  await withBackend(async (backend) => {
    const keys = new Uint8Array(10_000).fill(0x41);
    await backend.pause();
    assert.equal((await backend.feedKeyboard(keys)).status, "queued");
    await backend.resume();
    await backend.pause();
    const second = await backend.feedKeyboard(keys);
    assert.equal(second.status, "queued");
    assert.equal(second.pending, 10_000);
    // Without a resume the total still counts.
    await assert.rejects(() => backend.feedKeyboard(keys), /16384/);
  });
});

test("a tool call's pause that was queued behind a keyboard feed does not resume past a checkpoint hit during the feed", async () => {
  await withClient(async (client, server) => {
    const created = await client.viceCheckpointCreate({ start: 0xc000 });
    const feeding = client.injectKeyboardQueue(new TextEncoder().encode("SYS49152\r")).then(() => null, (error) => error);
    await waitUntil(() => server.keyboardFeeds.length === 1, "the keys were fed and the feed holds the monitor queue");
    const acquiring = client.acquirePause(); // queued behind the feed
    await hitWhenRunning(server, created.id);
    await feeding;
    assert.equal((await acquiring).success, true);
    assert.equal(server.running, false, "the CPU is stopped at the checkpoint");
    await client.readMemoryRaw(0x0400, 4);
    await client.releasePause();
    assert.equal(server.running, false, "releasing the tool call's pause did not resume past the breakpoint");
    await client.viceExitMonitor();
    assert.equal(server.running, true);
  });
});

test("reset after a pause is sent on the held connection before the CPU is let go", async () => {
  await withClient(async (client, server) => {
    const { id } = await client.viceCheckpointCreate({ start: 0xc013 });
    await client.explicitPause();
    const from = server.commands.length;
    const held = server.commands[from - 1][1];
    await client.reset();
    const sent = server.commands.slice(from);
    const firstReset = sent.findIndex(([cmd]) => cmd === 0xcc);
    const firstExit = sent.findIndex(([cmd]) => cmd === 0xaa);
    assert.ok(firstReset >= 0, "a reset was sent");
    assert.equal(sent[firstReset][1], held, "the first reset went out on the connection that held the pause");
    assert.ok(firstReset < firstExit, "the reset was sent before the CPU was let go (exit)");
    assert.deepEqual((await client.viceCheckpointList()).map((entry) => entry.id), [id], "the stopping checkpoint was kept (VICE-1)");
    assert.equal(server.unsafeCloses, 0);
  }, { wedgeOnUnsafeClose: true });
});

test("wait_for_state with expectedPC does not match a running CPU whose sampled PC equals it", async () => {
  await withClient(async (client, server) => {
    await client.viceCheckpointCreate({ start: 0xc013, enabled: false });
    assert.equal(server.openConnections, 1, "the disabled stopping checkpoint keeps a session open");
    assert.equal(server.running, true);
    const setPc = (value) => client.viceRegistersSet([{ name: "PC", value }]);
    await setPc(0x2001);
    // Every sample of the PC reads the expected address, but the CPU is never stopped.
    const actualWaitForStop = client.viceWaitForStop.bind(client);
    client.viceWaitForStop = async (timeoutMs) => {
      await setPc(0x2001);
      return actualWaitForStop(timeoutMs);
    };
    const result = await waitForState(client, { expectedPC: "$2001", timeoutMs: 300, pollMs: 10 });
    assert.equal(result.matched, false, "a running CPU is not at the PC");
    assert.equal(result.timedOut, true);
    assert.equal(result.cpu, "running");
  });
});

test("wait_for_state with expectedPC matches once the CPU is stopped at that PC", async () => {
  await withClient(async (client) => {
    await client.viceStepInstructions(1);
    await client.viceRegistersSet([{ name: "PC", value: 0x2001 }]);
    const result = await waitForState(client, { expectedPC: "$2001", timeoutMs: 1_000, pollMs: 10 });
    assert.equal(result.matched, true);
    assert.equal(result.timedOut, false);
    assert.equal(result.cpu, "stopped");
    assert.equal(result.pc, "$2001");
  });
});

test("I8 running keyboard feeds enforce VICE's pending limit before sending any bytes", async () => {
  await withBackend(async (backend, server) => {
    assert.equal(server.running, true);
    const before = server.keyboardFeeds.length;
    await assert.rejects(() => backend.feedKeyboard(new Uint8Array(16_385).fill(0x41), { drainTimeoutMs: 50 }), /16384/);
    assert.equal(server.keyboardFeeds.length, before, "no prefix of an oversized feed was sent");
    await backend.pause();
    const exact = await backend.feedKeyboard(new Uint8Array(16_384).fill(0x41));
    assert.equal(exact.pending, 16_384);
    assert.equal((await backend.feedKeyboard(new Uint8Array([0]))).delivered, 0, "NUL bytes never enter VICE's queue");
    await assert.rejects(() => backend.feedKeyboard(new Uint8Array([0x42])), /16384/);
    await backend.resume();
  });
});

test("I9 cancelling a VICE stop wait removes its underlying waiter immediately", async () => {
  await withBackend(async (backend, server) => {
    await backend.checkpointOperation((client) => client.checkpointCreate({ start: 0xc000, stopOnHit: true, enabled: false }));
    assert.equal(server.running, true);
    const controller = new AbortController();
    const waiting = backend.waitForStop(60_000, controller.signal);
    const session = backend.session;
    assert.equal(session.waiters.size, 1);
    controller.abort();
    const result = await Promise.race([
      waiting.then(() => "resolved", (error) => error.name),
      delay(100).then(() => "still waiting"),
    ]);
    assert.equal(result, "AbortError");
    assert.equal(session.waiters.size, 0);
    assert.equal(server.running, true, "cancellation must not stop the CPU");
  });
});

test("a cancelled create_checkpoint with waitMs removes the checkpoint the caller has no id of", async () => {
  await withClient(async (client, server) => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const previous = getPlatformStatus().id;
    setPlatform("vice");
    try {
      const abort = new AbortController();
      const running = toolRegistry.invoke("c64_debug", { op: "create_checkpoint", address: "$C000", waitMs: 30_000 },
        { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform, signal: abort.signal });
      await waitUntil(() => server.checkpoints.size === 1, "the checkpoint is set");
      await delay(50);
      abort.abort();
      assert.equal((await running).isError, true);
      assert.equal(server.checkpoints.size, 0);
    } finally {
      setPlatform(previous);
    }
  });
});
