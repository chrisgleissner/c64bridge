import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ViceBackend } from "../src/device.js";
import { screenCodesToAscii } from "../src/petscii.js";
import { delay } from "../src/vice/process.js";
import { viceKnowledgeTest, VICE_DRIVE_ARGS, withViceLock } from "./helpers/knowledgeVice.mjs";
import { createLogger } from "./meta/helpers.mjs";

const READONLY_RESOURCE = "AttachDevice8d0Readonly";

// A fake Binary Monitor client whose machine state follows a script of autoload phases.
function createAutoloadClient(phases) {
  const memory = new Uint8Array(0x10000);
  let polls = 0;
  let readonly = 0;
  const calls = [];
  const client = {
    async resourceGet(name) { return { type: "int", value: name === READONLY_RESOURCE ? readonly : 1541 }; },
    async resourceSet(name, value) { if (name === READONLY_RESOURCE) readonly = value; },
    async exitMonitor() {
      polls += 1;
      const phase = phases[Math.min(polls - 1, phases.length - 1)];
      phase(memory);
    },
    async memSet(start, payload) { memory.set(payload, start); },
    async memGet(start, end) { return Buffer.from(memory.subarray(start, end + 1)); },
    async autostart(filename) { calls.push({ filename, readonly }); },
  };
  client.__memory = memory;
  return { client, calls, polls: () => polls };
}

const notResetYet = () => {};
// Right after the power cycle RAM holds an init pattern: the marker is gone but BASIC is not set up yet.
function ramPattern(memory) {
  for (let i = 0; i < 0x0800; i += 1) memory[i] = (i & 0x40) ? 0xff : 0x00;
  memory[0xc6] = 0; // an empty-looking keyboard buffer, as seen on VICE
}
// BASIC's cold start has set TXTTAB but not yet VARTAB.
function basicHalfInitialised(memory) {
  ramPattern(memory);
  memory.set([0x01, 0x08], 0x2b);
}
function powerCycled(memory) {
  memory.fill(0, 0x0200, 0x0400);
  memory.fill(0x20, 0x0400, 0x07e8);
  memory.set([0x01, 0x08, 0x03, 0x08], 0x2b);
}
function loadedOverScreen(memory) {
  powerCycled(memory);
  memory.fill(0x41, 0x0400, 0x07e8); // the loaded program covers screen RAM, so no LOAD text is visible
  memory.set([0xe8, 0x07], 0x2d); // BASIC's LOAD set VARTAB to the end of the file
  memory[0xc6] = 0;
}

function diskImage(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-vice-mount-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "disk.d64");
  fs.writeFileSync(file, Buffer.alloc(174848));
  return file;
}

test("VICE mount waits for the autoload reset and detects a load that covers screen RAM", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, polls } = createAutoloadClient([notResetYet, notResetYet, ramPattern, basicHalfInitialised, powerCycled, loadedOverScreen]);
  backend.withClient = async (fn) => fn(client);

  const result = await backend.driveMount("drive8", image);
  assert.equal(result.success, true);
  // It kept polling while the marker was still there, while RAM held the init pattern, while BASIC was
  // half initialised and until the loaded end pointer was seen on two consecutive polls.
  assert.equal(polls(), 7);
});

test("VICE mount keeps its record when the mount itself starts VICE, and forgets it after a restart", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client } = createAutoloadClient([loadedOverScreen]);
  let starts = 0;
  backend.withClient = async (fn) => {
    if (starts === 0) { starts += 1; backend.lastProcessStart = 1000; } // the first call starts VICE
    return fn(client);
  };

  await backend.driveMount("drive8", image);
  assert.equal((await backend.drivesList())[0].image, image);

  backend.lastProcessStart = 2000; // VICE restarted (for example power_cycle)
  assert.equal((await backend.drivesList())[0].image, null);
});

test("VICE mount leaves BASIC ready for a LOAD after machine code above BASIC, and keeps the pointers of a BASIC program", async (t) => {
  const image = diskImage(t);
  const mountWith = async (vartab, basicLink) => {
    const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
    const { client } = createAutoloadClient([(memory) => {
      loadedOverScreen(memory);
      memory.set([0x00, 0xa0], 0x37); // MEMSIZ
      memory.set(basicLink, 0x0801);
      memory.set([vartab & 0xff, vartab >> 8, vartab & 0xff, vartab >> 8, vartab & 0xff, vartab >> 8], 0x2d);
    }]);
    backend.withClient = async (fn) => fn(client);
    await backend.driveMount("drive8", image);
    return Buffer.from(client.__memory.subarray(0x2d, 0x33)).toString("hex");
  };
  assert.equal(await mountWith(0xc014, [0, 0]), "030803080308", "code at $C000 would give ?OUT OF MEMORY");
  assert.equal(await mountWith(0x07e8, [0, 0]), "030803080308");
  assert.equal(await mountWith(0x0900, [0x20, 0x08]), "000900090009");
  assert.equal(await mountWith(0xc014, [0x0b, 0x08]), "14c014c014c0", "a BASIC stub with code behind it is kept");
});

test("VICE mount of an empty disk succeeds and says there was nothing to load", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const fileNotFound = (memory) => {
    powerCycled(memory);
    const line = [0x0c, 0x0f, 0x01, 0x04, 0x22, 0x2a, 0x22]; // LOAD"*"
    memory.set(line, 0x0400);
    memory.set([0x3f, 0x06, 0x09, 0x0c, 0x05, 0x20, 0x0e, 0x0f, 0x14, 0x20, 0x06, 0x0f, 0x15, 0x0e, 0x04], 0x0400 + 80); // ?FILE NOT FOUND
  };
  const { client } = createAutoloadClient([fileNotFound]);
  backend.withClient = async (fn) => fn(client);
  const result = await backend.driveMount("drive8", image);
  assert.equal(result.success, true);
  assert.equal(result.details.loadedFirstProgram, false);
  assert.match(result.details.note, /no program to load/);
});

test("[A:TOOL-898b] VICE mounts read-only and never reopens the old image for writes on a later mount", async (t) => {
  const first = diskImage(t);
  const next = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  backend.withClient = async (fn) => fn(client);

  const result = await backend.driveMount("drive8", first, { mode: "readonly" });
  assert.equal(result.details.mode, "readonly");
  assert.deepEqual(calls[0], { filename: first, readonly: 1 });
  assert.equal((await client.resourceGet(READONLY_RESOURCE)).value, 1);
  await backend.driveMount("drive8", next);
  assert.deepEqual(calls[1], { filename: next, readonly: 1 });
  assert.equal((await client.resourceGet(READONLY_RESOURCE)).value, 1);
});

test("[A:TOOL-898b] a failed read-only resource set that leaves the flag at 1 still mounts read-only", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  // VICE re-attaches the drive 8 image when the resource changes; for a deleted file that fails after the flag is set.
  client.resourceSet = async (name, value) => {
    if (name !== READONLY_RESOURCE) return;
    client.flag = value;
    throw new Error("BM error 0x8f resource set 0x52");
  };
  client.resourceGet = async (name) => ({ type: "int", value: name === READONLY_RESOURCE ? (client.flag ?? 0) : 1541 });
  client.autostart = async (filename) => { calls.push({ filename, readonly: client.flag }); };
  backend.withClient = async (fn) => fn(client);
  const result = await backend.driveMount("drive8", image, { mode: "readonly" });
  assert.equal(result.details.mode, "readonly");
  assert.deepEqual(calls, [{ filename: image, readonly: 1 }]);
});

test("[A:TOOL-898b] a failed read-only resource set that leaves the flag at 0 fails the mount", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  client.resourceSet = async () => { throw new Error("BM error 0x8f"); };
  backend.withClient = async (fn) => fn(client);
  await assert.rejects(() => backend.driveMount("drive8", image, { mode: "readonly" }), /BM error/);
  assert.equal(calls.length, 0);
});

test("[A:TOOL-898b] a mount succeeds without a mode field when the resource cannot be read back", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  client.resourceGet = async (name) => { if (name === READONLY_RESOURCE) throw new Error("resource get failed"); return { type: "int", value: 1541 }; };
  backend.withClient = async (fn) => fn(client);
  const result = await backend.driveMount("drive8", image);
  assert.equal(calls.length, 1);
  assert.equal(result.success, true);
  assert.equal(result.details.mode, undefined);
});

test("[A:TOOL-898b] a failed resource set reports its own error when the read-back also fails", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  client.resourceSet = async () => { throw new Error("original set error"); };
  client.resourceGet = async (name) => { if (name === READONLY_RESOURCE) throw new Error("read-back error"); return { type: "int", value: 1541 }; };
  backend.withClient = async (fn) => fn(client);
  await assert.rejects(() => backend.driveMount("drive8", image, { mode: "readonly" }), /original set error/);
  assert.equal(calls.length, 0);
});

test("[A:TOOL-898b] a plain mount reports read-only mode while drive 8 is write-protected", async (t) => {
  const first = diskImage(t);
  const next = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client } = createAutoloadClient([loadedOverScreen]);
  backend.withClient = async (fn) => fn(client);
  await backend.driveMount("drive8", first, { mode: "readonly" });
  const result = await backend.driveMount("drive8", next);
  assert.equal(result.details.mode, "readonly");
  assert.match(result.details.note, /managed VICE restart/);
});

test("[A:TOOL-898c] readwrite clears write protection before the new image is attached", async (t) => {
  const first = diskImage(t);
  const next = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const { client, calls } = createAutoloadClient([loadedOverScreen]);
  backend.withClient = async (fn) => fn(client);
  await backend.driveMount("drive8", first, { mode: "readonly" });
  const result = await backend.driveMount("drive8", next, { mode: "readwrite" });
  assert.deepEqual(calls[1], { filename: next, readonly: 0 });
  assert.equal(result.details.mode, undefined);
  assert.equal((await client.resourceGet(READONLY_RESOURCE)).value, 0);
});

viceKnowledgeTest("TOOL-898b", "BASIC SAVE on a read-only VICE mount leaves the host image intact", { display: true, tools: ["c1541"] }, async (t) => {
  const host = "127.0.0.1";
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer().once("error", reject);
    socket.listen(0, host, () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
  const protectedImage = diskImage(t);
  const writableImage = diskImage(t);
  for (const image of [protectedImage, writableImage]) {
    execFileSync("c1541", ["-format", "test,id", "d64", image]);
  }

  await withViceLock(async () => {
    const { toolRegistry } = await import("../src/tools/registry/index.js");
    // The regular backend gives environment settings precedence over its config.
    // Keep this destructive test on the private loopback emulator it starts.
    const overridden = ["VICE_HOST", "VICE_PORT", "VICE_ARGS", "VICE_TEST_TARGET"];
    const previous = Object.fromEntries(overridden.map((key) => [key, process.env[key]]));
    process.env.VICE_HOST = host;
    process.env.VICE_PORT = String(port);
    delete process.env.VICE_ARGS;
    delete process.env.VICE_TEST_TARGET;
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const backend = new ViceBackend({ host, port, args: [...VICE_DRIVE_ARGS] });
    assert.equal(backend.host, host);
    assert.equal(backend.port, port);
    assert.deepEqual(backend.extraArgs, VICE_DRIVE_ARGS);
    const ctx = { client: backend, platform: { id: "vice" }, rag: {}, logger: createLogger() };
    const save = async () => {
      await backend.feedKeyboard(Buffer.from('10 OPEN15,8,15:INPUT#15,E:PRINT"STATUS";E:CLOSE15\rSAVE"PROBE",8\rRUN\r'));
      const deadline = Date.now() + 60_000; // only for a hang: how long SAVE takes depends on the speed of the host
      let screen;
      do {
        screen = screenCodesToAscii((await backend.readScreenState()).bytes);
        const status = /STATUS\s+(\d+)/.exec(screen)?.[1];
        if (status !== undefined) return Number(status);
        await delay(50);
      } while (Date.now() < deadline);
      assert.fail(`BASIC did not print the drive status after SAVE: ${screen}`);
    };
    try {
      await backend.driveMount("drive8", writableImage);
      assert.equal(await save(), 0);

      const original = fs.readFileSync(protectedImage);
      // Replacing the image flushes the emulated drive's buffered track writes.
      const mounted = await toolRegistry.invoke("c64_disk", {
        op: "mount", drive: "drive8", image: protectedImage, attachmentMode: "readonly",
      }, ctx);
      assert.equal(mounted.isError, undefined);
      assert.equal(mounted.structuredContent.data.mode, "readonly");
      assert.equal(await save(), 26); // WRITE PROTECT ON
      assert.deepEqual(fs.readFileSync(protectedImage), original);
      assert.match(execFileSync("c1541", [writableImage, "-list"], { encoding: "utf8" }), /"probe"\s+\*?prg/i);

      const replacement = diskImage(t);
      execFileSync("c1541", ["-format", "test,id", "d64", replacement]);
      await backend.driveMount("drive8", replacement);
      assert.equal(await save(), 26);
      assert.deepEqual(fs.readFileSync(protectedImage), original);

      // A readwrite mount through the tool clears the protection for the new image.
      const writable = diskImage(t);
      execFileSync("c1541", ["-format", "test,id", "d64", writable]);
      const cleared = await toolRegistry.invoke("c64_disk", {
        op: "mount", drive: "drive8", image: writable, attachmentMode: "readwrite",
      }, ctx);
      assert.equal(cleared.isError, undefined);
      assert.notEqual(cleared.structuredContent.data.mode, "readonly");
      assert.equal(await save(), 0);
      assert.match(execFileSync("c1541", [writable, "-list"], { encoding: "utf8" }), /"probe"\s+\*?prg/i);
      assert.deepEqual(fs.readFileSync(protectedImage), original);
    } finally {
      await backend.poweroff();
    }
  });
});

// VICE 3.10 sometimes leaves the autoload's LOAD at SEARCHING FOR for good (about 1 mount in 100 on x64sc 3.10).
// The fake machine below shows that screen after the first autostart and a finished load after the second.
function searchingForScreen(memory) {
  powerCycled(memory);
  const text = 'LOAD"*",8,1 SEARCHING FOR *';
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    memory[0x0400 + 80 + i] = c >= 0x41 && c <= 0x5a ? c - 0x40 : c;
  }
}

function stallingClient(stallsBeforeSuccess) {
  const base = createAutoloadClient([loadedOverScreen]);
  const { client } = base;
  let autostarts = 0;
  const exitMonitor = client.exitMonitor;
  client.autostart = async (filename) => { autostarts += 1; base.calls.push({ filename }); };
  client.exitMonitor = async () => {
    await exitMonitor();
    if (autostarts <= stallsBeforeSuccess) searchingForScreen(client.__memory);
  };
  return { ...base, autostarts: () => autostarts };
}

test("VICE mount starts the autoload again when the drive never answers the LOAD", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  backend.autoloadStallMs = 300;
  const { client, autostarts } = stallingClient(1);
  backend.withClient = async (fn) => fn(client);
  const result = await backend.driveMount("drive8", image);
  assert.equal(result.success, true);
  assert.equal(result.details.loadedFirstProgram, true);
  assert.equal(autostarts(), 2);
});

test("VICE mount reports an autoload that stalls on every attempt", async (t) => {
  const image = diskImage(t);
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  backend.autoloadStallMs = 100;
  const { client, autostarts } = stallingClient(99);
  backend.withClient = async (fn) => fn(client);
  await assert.rejects(backend.driveMount("drive8", image), /stalled/);
  assert.equal(autostarts(), 3);
  assert.equal(backend.attachedImages.get(8), image, "the image is attached although its LOAD failed");
});

/** A LOAD that is running: the KERNAL counts the address at $AE/$AF up. */
function loadingScreen(memory, address) {
  searchingForScreen(memory);
  memory.set([0x0c, 0x0f, 0x01, 0x04, 0x09, 0x0e, 0x07], 0x0400 + 120); // LOADING
  memory.set([address & 0xff, address >> 8], 0xae);
}

function mountBackend(phases, { timeoutMs, limitMs }) {
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  Object.assign(backend, { autoloadTimeoutMs: timeoutMs, autoloadLimitMs: limitMs });
  const { client, polls } = createAutoloadClient(phases);
  backend.withClient = async (fn) => fn(client);
  return { backend, polls };
}

test("VICE mount waits as long as the LOAD of the first program makes progress", async (t) => {
  const image = diskImage(t);
  const steps = Array.from({ length: 6 }, (_, i) => (memory) => loadingScreen(memory, 0x0900 + i * 256));
  const { backend } = mountBackend([...steps, loadedOverScreen], { timeoutMs: 700, limitMs: 60_000 });
  const result = await backend.driveMount("drive8", image); // the LOAD takes more than twice the limit without progress
  assert.equal(result.details.loadedFirstProgram, true);
});

test("VICE mount says that the image is attached when the LOAD stops, never starts or takes too long", async (t) => {
  const image = diskImage(t);
  const attempt = async (phases, limits, message) => {
    const { backend } = mountBackend(phases, limits);
    await assert.rejects(backend.driveMount("drive8", image), message);
    assert.equal(backend.attachedImages.get(8), image);
  };
  await attempt([(memory) => loadingScreen(memory, 0x0a00)], { timeoutMs: 600, limitMs: 60_000 }, /The image is attached, but the LOAD of its first program stopped at \$0A00 and made no progress for 0\.6 s/);
  let address = 0x0801;
  await attempt([(memory) => loadingScreen(memory, address += 100)], { timeoutMs: 600, limitMs: 1_200 }, /did not finish within 1\.2 s\. It is still running and has reached \$0[0-9A-F]{3}: wait for READY\./);
  await attempt([powerCycled], { timeoutMs: 600, limitMs: 60_000 }, /The image is attached, but the LOAD of its first program did not start/);
});

test("[A:TOOL-898h] VICE mount with waitForLoad false returns while the first program is still loading", async (t) => {
  const image = diskImage(t);
  const { backend, polls } = mountBackend([notResetYet, powerCycled, searchingForScreen, (memory) => loadingScreen(memory, 0x0900)], { timeoutMs: 5_000, limitMs: 60_000 });
  const result = await backend.driveMount("drive8", image, { waitForLoad: false });
  assert.equal(polls(), 4);
  assert.deepEqual([result.details.loadedFirstProgram, result.details.loading], [false, true]);
  assert.match(result.details.note, /still loading the first program\. Starting another program or a reset ends that LOAD/);
  // A disk without a program has nothing to wait for.
  const short = mountBackend([loadedOverScreen], { timeoutMs: 5_000, limitMs: 60_000 });
  assert.equal((await short.backend.driveMount("drive8", image, { waitForLoad: false })).details.loadedFirstProgram, true);
});

test("VICE mount refuses a file that is not a disk image, without an autostart", async (t) => {
  const directory = path.dirname(diskImage(t));
  const mount = async (name, bytes) => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, bytes);
    const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
    const { client, calls } = createAutoloadClient([loadedOverScreen]);
    backend.withClient = async (fn) => fn(client);
    const outcome = await backend.driveMount("drive8", file).then((result) => result, (error) => error);
    return { outcome, autostarts: calls.length };
  };
  const refused = [
    ["text.d64", Buffer.from("this is a text and not a disk image....")],
    ["half.d64", Buffer.alloc(100_000)],
    ["empty.d81", Buffer.alloc(0)],
    ["zeros.g64", Buffer.alloc(300_000)],
  ];
  for (const [name, bytes] of refused) {
    const { outcome, autostarts } = await mount(name, bytes);
    assert.ok(outcome instanceof Error, name);
    assert.ok(outcome.message.includes(`${name} has ${bytes.length} bytes`), outcome.message);
    assert.match(outcome.message, name.endsWith("g64") ? /does not start with GCR-1541/ : /a D64 has 174848 bytes, a D71 349696 and a D81 819200/);
    assert.equal(autostarts, 0, name);
  }
  const accepted = [
    ["errors.d64", Buffer.alloc(175_531)], ["tracks40.d64", Buffer.alloc(196_608)], ["tracks41.d64", Buffer.alloc(200_960)],
    ["disk.d71", Buffer.alloc(349_696)], ["named-d71.d64", Buffer.alloc(351_062)], ["tracks83.d81", Buffer.alloc(849_920)],
    ["disk.g64", Buffer.from("GCR-1541\0\x54")], ["disk.d80", Buffer.alloc(10)],
  ];
  for (const [name, bytes] of accepted) assert.equal((await mount(name, bytes)).outcome.success, true, name);
});
