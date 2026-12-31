// The start of a machine and of a program on VICE: what stops the wait, which part of the boot is left out, and what is put back.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resetAndWaitForBasic, waitForBootedPrompt } from "../src/vice/readiness.js";
import { atFullSpeed } from "../src/vice/speed.js";
import { withoutRedraw } from "../src/testing/viceRunAhead.js";
import { startViceMockServer } from "../src/vice/mockServer.js";
import { ViceBackend } from "../src/device.js";
import { ViceClient } from "../src/vice/viceClient.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const RAM_TEST = Buffer.from("e6c2b1c1aaa95591c1d1c1d00f2a91c1d1c1d0088a91c1c8d0e8f0e4", "hex");
const PROMPT = 0xe5cd;

/** A machine that stops at the checkpoints in the order of a boot: the test of the RAM, then `at`, by default the prompt. */
function bootingMachine({ page = 3, code = RAM_TEST, drivePc = 0xec12, driveType = 1541, cartridge = false, prompt = true, foreign = false, silent = false, clock = true } = {}) {
  const memory = Buffer.alloc(0x10000);
  const machine = {
    isOpen: true, memory, writes: [], checkpoints: new Map(), exits: 0, resets: 0, waits: [], running: true,
    async checkpointCreate({ start }) { const id = machine.checkpoints.size + 10; machine.checkpoints.set(id, start); return { id }; },
    async checkpointDelete(id) { machine.checkpoints.delete(id); },
    async banksAvailable() { return [{ id: 0, name: "cpu" }, { id: 1, name: "ram" }, { id: 3, name: "io" }]; },
    async cpuHistoryGet() { if (!clock) throw new Error("VICE command 0x86 failed"); return [{ cycle: 20_000n }]; },
    async registersAvailable() { return [{ id: 3, name: "PC" }]; },
    async registersGet() { return [{ id: 3, value: Array.isArray(drivePc) ? drivePc.length > 1 ? drivePc.shift() : drivePc[0] : drivePc }]; },
    async resourceGet() { return { value: driveType }; },
    async memGet(start, end) { return Buffer.from(memory.subarray(start, end + 1)); },
    async memGetBank(start, end) { return start === 0x8000 && cartridge ? Buffer.alloc(end - start + 1, 0xaa) : machine.memGet(start, end); },
    async memSet(start, bytes) { machine.writes.push([start, ...bytes]); bytes.copy(memory, start); },
    async exitMonitor() { machine.exits += 1; },
    async reset() { machine.resets += 1; code.copy(memory, 0xfd6c); memory[0xc2] = page; },
    async stopWithin(ms) {
      machine.waits.push(ms);
      const at = (address) => [...machine.checkpoints].find(([, start]) => start === address)?.[0];
      if (foreign) return [99];
      if (silent) { await new Promise((resolve) => setTimeout(resolve, 1)); if (machine.waits.length === 3) boot(); return undefined; }
      const ramTest = at(0xfd6c);
      if (ramTest !== undefined) return [ramTest];
      if (at(PROMPT) === undefined) { boot(); return undefined; }
      if (prompt) boot();
      return [at(PROMPT)];
    },
  };
  const boot = () => {
    memory[0x3ff] = 0;
    memory.set([0x01, 0x08, 0x03, 0x08, 0x03, 0x08, 0x03, 0x08], 0x2b);
    memory.set([0x12, 0x05, 0x01, 0x04, 0x19, 0x2e], 0x0400 + 200);
  };
  return machine;
}

const WAIT = { shortBoot: true, timeoutMs: 2_000, firstCheckMs: 5, initialGapMs: 1, maxGapMs: 2 };
const pages = (machine) => machine.writes.filter(([start]) => start === 0xc2).map(([, value]) => value);

test("a reset ends in the moment in which the KERNAL waits for a key, without the test of the RAM", async () => {
  const machine = bootingMachine();
  const own = [];
  const result = await resetAndWaitForBasic(machine, { ...WAIT, onCheckpoint: (id) => own.push(id) });
  assert.deepEqual(result, { pointersOk: true, promptOk: true });
  assert.deepEqual(pages(machine), [0x9f], "the test goes on at the last page of RAM");
  assert.equal(machine.exits, 1, "the reset itself lets the CPU run, and only the stop at the test is left with an exit");
  assert.equal(machine.checkpoints.size, 0, "no checkpoint stays");
  assert.deepEqual(own, [10, 11], "both checkpoints are known to the caller");
});

test("a start for a check gives the RAM the pattern of a power-on, and any other reset keeps what is there", async () => {
  const filled = (machine) => machine.writes.filter(([start]) => start === 2);
  const checked = bootingMachine();
  await resetAndWaitForBasic(checked, { ...WAIT, cleanMemory: true });
  const [[, ...bytes]] = filled(checked);
  assert.equal(bytes.length, 0xfffe);
  // At $2000 and $4000, as VICE 3.10 fills them; that of a real power-on is compared below.
  assert.deepEqual(bytes.slice(0x1ffe, 0x2006), [0, 0, 0xff, 0xff, 0xff, 0xff, 0, 0]);
  assert.deepEqual(bytes.slice(0x3ffe, 0x4006), [0xff, 0xff, 0, 0, 0, 0, 0xff, 0xff]);
  assert.ok(checked.writes.findIndex(([start]) => start === 2) < checked.writes.findIndex(([start]) => start !== 2), "the marker of the boot comes after it");
  const kept = bootingMachine();
  await resetAndWaitForBasic(kept, WAIT);
  assert.deepEqual(filled(kept), []);
});

test("the RAM is tested as usual where the test may end elsewhere or a drive may need the time", async () => {
  for (const [what, options] of Object.entries({
    "another KERNAL": { code: Buffer.alloc(RAM_TEST.length, 0xea) }, "a cartridge at $8000": { cartridge: true },
    "a busy drive": { drivePc: 0xf55d }, "the last page": { page: 0x9f }, "a drive in its own reset": { drivePc: 0xeab9 },
    "a VICE that does not tell its clock": { clock: false },
  })) {
    const machine = bootingMachine(options);
    assert.equal((await resetAndWaitForBasic(machine, WAIT)).promptOk, true, what);
    assert.deepEqual(pages(machine), [], what);
  }
  const whole = bootingMachine();
  await resetAndWaitForBasic(whole, { ...WAIT, shortBoot: false });
  assert.deepEqual(pages(whole), [], "a caller that has not asked for the short boot");
});

test("every short boot leaves the test of the RAM out, so that equal programs start at the same cycle", async () => {
  const interrupted = bootingMachine({ drivePc: [0xf2be, 0xfe67, 0xec12] });
  const own = [];
  assert.equal((await resetAndWaitForBasic(interrupted, { ...WAIT, onCheckpoint: (id) => own.push(id) })).promptOk, true);
  assert.equal(interrupted.resets, 3, "an idle drive in its timer interrupt gets another look");
  assert.deepEqual(pages(interrupted), [0x9f]);
  assert.equal(interrupted.checkpoints.size, 0, "no checkpoint stays");
  assert.equal(own.length, 4, "each checkpoint is known to the caller");
  const off = bootingMachine({ drivePc: 0xf2be, driveType: 0 });
  await resetAndWaitForBasic(off, WAIT);
  assert.deepEqual([off.resets, pages(off)], [1, [0x9f]], "a drive that is switched off is not waited for");
});

test("a stop at the key wait without the prompt does not end the wait, and polling finds the prompt", async () => {
  const machine = bootingMachine({ prompt: false });
  assert.deepEqual(await resetAndWaitForBasic(machine, WAIT), { pointersOk: true, promptOk: true });
  assert.equal(machine.checkpoints.size, 0);
  const booted = bootingMachine({ prompt: false });
  assert.equal((await waitForBootedPrompt(booted, { timeoutMs: 2_000, gapMs: 1 })).promptOk, true);
  assert.ok(booted.waits.length <= 3, `the machine does not stop there again and again: ${booted.waits.length} waits`);
  const silent = bootingMachine({ silent: true });
  assert.equal((await waitForBootedPrompt(silent, { timeoutMs: 2_000, gapMs: 1 })).promptOk, true, "a KERNAL that never comes to the address");
  assert.equal(silent.checkpoints.size, 0);
});

test("a stop at a checkpoint of the user ends the wait of a reset", async () => {
  const machine = bootingMachine({ foreign: true });
  assert.equal((await resetAndWaitForBasic(machine, WAIT)).stopped, true);
  assert.equal(machine.checkpoints.size, 0);
});

test("a VICE that plays sound is not run so fast that reSID gives up", async () => {
  const run = async (settings) => {
    const resources = new Map([["Speed", 100], ...Object.entries(settings)]);
    let speed;
    await atFullSpeed({
      isOpen: true,
      async resourceGet(name) { return { value: resources.get(name) }; },
      async resourceSet(name, value) { resources.set(name, value); },
    }, async () => { speed = resources.get("Speed"); });
    return speed;
  };
  // reSID (resid/sid.cc) needs 125 * clock / samples < 16384, that is at least 7,803 samples a second on NTSC.
  for (const rate of [48_000, 44_100, 22_050]) {
    const speed = await run({ SoundDeviceName: "pulse", SoundSampleRate: rate });
    assert.ok((125 * 1_022_730) / ((rate * 100) / speed) < 16_384, `${rate} Hz at ${speed} %`);
    assert.ok(speed > 200, `${speed} % is still faster than the C64`);
  }
  assert.ok(await run({ SoundDeviceName: "dummy", SoundSampleRate: 48_000 }) > 10_000);
});

test("the speed and the redraw of VICE are put back, also after a failure", async () => {
  const resources = new Map([["Speed", 50], ["RefreshOnBreak", 1]]);
  const client = {
    isOpen: true,
    async resourceGet(name) { if (!resources.has(name)) throw new Error("unknown resource"); return { value: resources.get(name) }; },
    async resourceSet(name, value) { resources.set(name, value); },
  };
  await atFullSpeed(client, async () => assert.ok(resources.get("Speed") > 10_000));
  assert.equal(resources.get("Speed"), 50, "a speed that the user has chosen comes back");
  await assert.rejects(() => atFullSpeed(client, async () => { throw new Error("broken"); }), /broken/);
  assert.equal(resources.get("Speed"), 50);
  const restore = await withoutRedraw(client);
  assert.equal(resources.get("RefreshOnBreak"), 0);
  await restore();
  assert.equal(resources.get("RefreshOnBreak"), 1);
  resources.set("RefreshOnBreak", 0);
  await (await withoutRedraw(client))();
  assert.equal(resources.get("RefreshOnBreak"), 0, "a VICE that does not redraw is left alone");
  resources.clear();
  assert.equal(await atFullSpeed(client, async () => 7), 7, "a VICE without the resource keeps its speed");
  await (await withoutRedraw(client))();
});

test("the client waits for the stop and for a checkpoint that is passed", async (t) => {
  const server = await startViceMockServer({ host: "127.0.0.1", port: 0 });
  const client = new ViceClient();
  t.after(async () => { client.close(); await server.stop(); });
  await client.connect(server.port, "127.0.0.1");
  const passing = await client.checkpointCreate({ start: 0xc000, stopOnHit: false, operations: { execute: true } });
  const stopping = await client.checkpointCreate({ start: 0xc010, stopOnHit: true, operations: { execute: true } });
  await client.exitMonitor();
  assert.equal(await client.stopWithin(5), undefined, "the CPU still runs");
  assert.equal(await client.hitWithin(passing.id, 5), false);
  setTimeout(() => server.hitCheckpoint(passing.id), 5);
  assert.equal(await client.hitWithin(passing.id, 5_000), true);
  assert.equal(client.cpuRunning, true);
  setTimeout(() => server.hitCheckpoint(stopping.id), 5);
  assert.deepEqual(await client.stopWithin(5_000), [stopping.id]);
  await client.checkpointDelete(stopping.id);
  await client.reset();
  assert.equal(client.cpuRunning, true, "a reset lets the CPU run without an exit command");
});

async function withBackend(fn) {
  const server = await startViceMockServer({ host: "127.0.0.1", port: 0 });
  const names = ["VICE_TEST_TARGET", "VICE_HOST", "VICE_PORT"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, { VICE_TEST_TARGET: "mock", VICE_HOST: "127.0.0.1", VICE_PORT: String(server.port) });
  try {
    await fn(new ViceBackend({}), server);
  } finally {
    await server.stop();
    for (const name of names) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
  }
}

test("keys go straight into the KERNAL's buffer while VICE does not type yet", async () => {
  await withBackend(async (backend, server) => {
    const written = [];
    const poke = server.poke.bind(server);
    server.poke = (address, value, bank) => { if (address >= 0x277 && address < 0x281) written.push(value); poke(address, value, bank); };
    const at = (cycle) => { server.cpuHistory = [{ pc: 0xe5cd, cycle, bytes: [0xa5, 0xc6] }]; };
    at(150_000);
    assert.equal((await backend.feedKeyboard(Buffer.from("SYS49152\r"))).status, "drained");
    assert.equal(Buffer.from(written).toString(), "SYS49152\r");
    assert.equal(server.keyboardFeeds.length, 0);
    // More than the buffer holds waits until VICE types.
    setTimeout(() => at(1_100_000), 60);
    const long = "PRINT PEEK(49152)\r";
    assert.equal((await backend.feedKeyboard(Buffer.from(long))).delivered, long.length);
    assert.equal(Buffer.concat(server.keyboardFeeds).toString(), long);
    assert.equal(written.length, 9);
  });
});

test("a checkpoint that stops the CPU before VICE types leaves the keys out", async () => {
  await withBackend(async (backend, server) => {
    server.cpuHistory = [{ pc: 0xe5cd, cycle: 150_000, bytes: [0xa5, 0xc6] }];
    const { id } = await backend.checkpointOperation((client) => client.checkpointCreate({ start: 0xc000, stopOnHit: true, operations: { execute: true } }));
    const hit = setInterval(() => server.hitCheckpoint(id), 5);
    const fed = await backend.feedKeyboard(Buffer.from("PRINT PEEK(49152)\r"));
    clearInterval(hit);
    assert.deepEqual([fed.status, fed.delivered, fed.stoppedAt], ["stopped", 0, 0xc000]);
    assert.equal(server.keyboardFeeds.length, 0);
  });
});

test("the program start that has started VICE uses the machine as it has booted", async () => {
  await withBackend(async (backend, server) => {
    // As ensureProcess does it when it has started VICE within the operation.
    const started = (inside) => { backend.mockMode = false; backend.ensureProcess = async () => { if (inside) backend.startedIn = backend.operation; }; };
    started(true);
    const program = Buffer.from([0x00, 0xc0, 0x60]);
    assert.equal((await backend.runPrg(program)).success, true);
    assert.deepEqual(server.resetTypes, [], "no second boot");
    assert.equal(server.keyboardFeeds.at(-1).toString(), "SYS49152\r");
    started(false);
    await backend.runPrg(program);
    assert.deepEqual(server.resetTypes, [0], "every later start resets the machine");
  });
});

async function freePort() {
  return await new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

/** A program in place of x64sc that writes down its arguments and DISPLAY, and Xvfb in place of the real one. */
function fakeEmulator(t, { crashInConsole = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-console-"));
  const log = path.join(dir, "starts.jsonl");
  const binary = path.join(dir, "x64sc");
  fs.writeFileSync(binary, `#!${process.execPath}
import fs from "node:fs";
import net from "node:net";
// The exit of a process that crashes is reported only after its memory image has been written. For the runtime of this fake
// that takes 9 s and more, for VICE much less. Without memory in the image the crash is reported at once.
try { fs.writeFileSync("/proc/self/coredump_filter", "0"); } catch { /* no Linux */ }
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, display: process.env.DISPLAY ?? null }) + "\\n");
if (${crashInConsole} && args.includes("-console")) process.kill(process.pid, "SIGABRT");
const binaryMonitor = () => net.createServer((s) => s.on("data", () => {})).listen(Number(args[args.indexOf("-binarymonitoraddress") + 1].split(":")[1]), "127.0.0.1");
// The text monitor notes its lines and answers a print. It opens first, because an open binary monitor means that VICE is ready.
const text = args.indexOf("-remotemonitoraddress");
if (text < 0) binaryMonitor();
else net.createServer((s) => s.on("data", (data) => {
  for (const line of data.toString().split("\\n").filter(Boolean)) {
    if (line.startsWith("print $")) s.write("\\t" + parseInt(line.slice(7), 16) + "\\n(C:$e5cf) ");
    else fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ line }) + "\\n");
  }
})).listen(Number(args[text + 1].split(":").at(-1)), "127.0.0.1", binaryMonitor);
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "package.json"), "{\"type\":\"module\"}");
  const names = ["FORCE_XVFB", "DISABLE_XVFB", "VICE_HEADLESS", "DISPLAY", "WAYLAND_DISPLAY"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => {
    for (const name of names) if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { binary, starts: () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
}

const linux = { skip: process.platform !== "linux" };

test("a VICE that nobody sees starts without a window, and a visible one with it", linux, async (t) => {
  const { usesConsole, startViceProcess } = await import("../src/vice/process.js");
  const { binary, starts } = fakeEmulator(t);
  process.env.DISPLAY = ":0";
  assert.equal(usesConsole(true), false);
  assert.equal(usesConsole(false), true);
  process.env.FORCE_XVFB = "1";
  assert.equal(usesConsole(false), false, "FORCE_XVFB=1 asks for the window");
  delete process.env.FORCE_XVFB;
  for (const visible of [false, true]) {
    const handle = await startViceProcess({ binary, host: "127.0.0.1", port: await freePort(), visible, warp: false });
    await handle.stop();
  }
  const [hidden, shown] = starts();
  assert.deepEqual(hidden.args.slice(0, 2), ["-console", "-default"], "VICE reads both only in front of the others");
  assert.ok(hidden.args.includes("+refreshonbreak"));
  assert.equal(hidden.display, null);
  assert.equal(shown.args[0], "-default");
  assert.ok(!shown.args.includes("-console") && !shown.args.includes("+refreshonbreak"));
  assert.equal(shown.display, ":0");
});

test("a VICE that a signal ends after the monitor was asked to end it does not change the next start", linux, async (t) => {
  const { startViceProcess } = await import("../src/vice/process.js");
  const { binary, starts } = fakeEmulator(t);
  const start = async () => await startViceProcess({ binary, host: "127.0.0.1", port: await freePort(), warp: false });
  const first = await start();
  first.expectExit();
  first.process.kill("SIGSEGV");
  await new Promise((resolve) => first.process.once("exit", resolve));
  await (await start()).stop();
  assert.deepEqual(starts().map(({ args }) => args[0]), ["-console", "-console"]);
});

test("the boot without the test of the RAM leaves the same memory as the whole boot (real VICE)", { skip: !realVice }, async () => {
  const { startViceProcess } = await import("../src/vice/process.js");
  const port = await freePort();
  const handle = await startViceProcess({ binary: process.env.VICE_BINARY || "x64sc", host: "127.0.0.1", port, visible: false });
  const client = new ViceClient();
  try {
    await client.connect(port, "127.0.0.1");
    await waitForBootedPrompt(client, { timeoutMs: 20_000 });
    // The clock starts again at a reset.
    const clock = async () => Number((await client.cpuHistoryGet(1)).at(-1).cycle);
    const { ram } = Object.fromEntries((await client.banksAvailable()).map(({ id, name }) => [name, id]));
    const noise = Buffer.from(Array.from({ length: 0x9000 }, (_, index) => (index * 37 + (index >> 8) * 11) & 0xff));
    const boot = async (whole) => {
      await client.memSet(0x0800, noise);
      assert.equal((await resetAndWaitForBasic(client, { shortBoot: !whole, timeoutMs: 20_000, firstCheckMs: 5_000 })).promptOk, true);
      return { cycles: await clock(), memory: await client.memGetBank(0, 0xffff, ram), colours: await client.memGet(0xd800, 0xdbe7), vic: await client.memGet(0xd015, 0xd02e) };
    };
    await client.memSet(0x0800, noise);
    assert.equal((await resetAndWaitForBasic(client, { cleanMemory: true, timeoutMs: 20_000, firstCheckMs: 5_000 })).promptOk, true);
    const fresh = await client.memGetBank(0x0800, 0x9fff, ram);
    await client.reset(1); // VICE flips a few random bits
    await waitForBootedPrompt(client, { timeoutMs: 20_000 });
    const powered = await client.memGetBank(0x0800, 0x9fff, ram);
    const same = [...fresh.keys()].filter((address) => fresh[address] === powered[address]).length;
    assert.ok(same > fresh.length * 0.98, `${same} of ${fresh.length} bytes are those of a power-on`);
    await boot(true); // the first reset after the start also resets the drive
    const whole = await boot(true);
    const short = await boot(false);
    assert.ok(whole.cycles > 2_000_000 && short.cycles < 250_000, `${whole.cycles} and ${short.cycles} cycles`);
    // $00/$01 are the port of the CPU, and $0100-$01F2 the free part of the stack.
    const differences = [...whole.memory.keys()].filter((address) => whole.memory[address] !== short.memory[address] && address > 1 && !(address >= 0x100 && address < 0x1f3));
    assert.deepEqual(differences.map((address) => address.toString(16)), []);
    assert.deepEqual(short.colours, whole.colours);
    assert.deepEqual(short.vic, whole.vic);
  } finally {
    client.close();
    await handle.stop();
  }
});

test("a program starts and a trace reports it on a VICE without a window (real VICE)", { skip: !realVice }, async () => {
  const port = await freePort();
  await realViceSession({ port, display: ":147", env: { VICE_WARP: "false" } }, async (call) => {
    await call("c64_program", { op: "upload_run_asm", program: "*=$c000\nstart: lda $d012\n cmp #100\n bne start\nchange: inc $d020\n jmp start" });
    // More than the KERNAL's buffer holds, right after the start: VICE types it when its clock has run far enough.
    await call("c64_system", { op: "reset" });
    await call("c64_input", { op: "write_text", text: "POKE 49300,123:POKE 49301,45\r" });
    await delay(500);
    assert.match(JSON.stringify(await call("c64_memory", { op: "read", address: "$C094", length: 2 })), /7B ?2D/i);
    await call("c64_input", { op: "write_text", text: "SYS49152\r" });
    const trace = await call("c64_debug", { op: "trace", address: "$D020", frames: 20 });
    assert.ok(trace.hits > 0, JSON.stringify(trace));
    const client = new ViceClient();
    await client.connect(port, "127.0.0.1");
    assert.equal((await client.resourceGet("Speed")).value, 100, "the speed is that of a C64 again");
    await client.exitMonitor();
    client.close();
  });
});

// Last, because the process remembers the crash.
test("a VICE that crashes without a window is started with one", linux, async (t) => {
  const { startViceProcess } = await import("../src/vice/process.js");
  const { binary, starts } = fakeEmulator(t, { crashInConsole: true });
  process.env.PATH = `${path.dirname(binary)}:${process.env.PATH}`;
  fs.writeFileSync(path.join(path.dirname(binary), "Xvfb"), `#!${process.execPath}
import fs from "node:fs";
fs.mkdirSync("/tmp/.X11-unix", { recursive: true });
const socket = "/tmp/.X11-unix/X" + process.argv[2].slice(1);
fs.writeFileSync(socket, "");
process.on("SIGTERM", () => { fs.rmSync(socket, { force: true }); process.exit(0); });
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  process.env.VICE_XVFB_DISPLAY = ":7431";
  try {
    for (let start = 0; start < 2; start += 1) {
      const handle = await startViceProcess({ binary, host: "127.0.0.1", port: await freePort(), visible: false, warp: false });
      await handle.stop();
    }
  } finally {
    delete process.env.VICE_XVFB_DISPLAY;
    process.env.PATH = process.env.PATH.slice(path.dirname(binary).length + 1);
  }
  const consoles = starts().map(({ args }) => args.includes("-console"));
  assert.deepEqual(consoles, [true, false, false], "the second start does not try the console again");
});

test("a second VICE runs beside the first with its settings and ends after the call", linux, async (t) => {
  const { binary, starts } = fakeEmulator(t);
  const names = ["VICE_TEST_TARGET", "VICE_BINARY", "VICE_HOST", "VICE_PORT", "VICE_ARGS"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => { for (const name of names) if (saved[name] !== undefined) process.env[name] = saved[name]; });
  const backend = new ViceBackend({ exe: binary, host: "127.0.0.1", port: await freePort() });
  const processes = () => [...ViceBackend.supervisors.keys()];
  const before = processes();
  // The fake answers no command, so nothing waits for its boot.
  const waitForBootedMachine = ViceBackend.prototype.waitForBootedMachine;
  const withNewClient = ViceBackend.prototype.withNewClient;
  t.after(() => { Object.assign(ViceBackend.prototype, { waitForBootedMachine, withNewClient }); });
  ViceBackend.prototype.waitForBootedMachine = async () => {};
  ViceBackend.prototype.withNewClient = async function (fn) { await this.ensureProcess(); return fn({ port: this.port, info: async () => {} }); };
  const inside = await backend.withSecondEmulator({ args: ["-ntsc"] }, async (client) => ({ port: client.port, processes: processes() }));
  assert.notEqual(inside.port, backend.port);
  assert.deepEqual(inside.processes.filter((key) => !before.includes(key)), [`127.0.0.1:${inside.port}`]);
  assert.deepEqual(processes(), before);
  assert.ok(starts()[0].args.includes("-ntsc"));
  await assert.rejects(() => backend.withSecondEmulator({}, async () => { throw new Error("no"); }), /no/);
  assert.equal(await backend.withSecondEmulator({}, async (_client, tools) => tools.attachDisk), undefined);
  // One that changes disks has a text monitor on a port of its own.
  const attached = await backend.withSecondEmulator({ changesDisks: true }, async (_client, tools) => { await tools.attachDisk("/tmp/a.d64"); await tools.attachDisk(""); return "done"; });
  assert.equal(attached, "done");
  assert.deepEqual(starts().flatMap(({ line }) => line ?? []), ['attach "/tmp/a.d64" 8', "detach 8"]);
  assert.match(starts().filter(({ args }) => args).at(-1).args.join(" "), /-remotemonitor -remotemonitoraddress ip4:\/\/127\.0\.0\.1:\d+/);
  assert.deepEqual(processes(), before);
  process.env.VICE_TEST_TARGET = "mock";
  await assert.rejects(() => new ViceBackend({ host: "127.0.0.1", port: 6502 }).withSecondEmulator({}, async () => {}), /only be started where this server starts VICE/);
  delete process.env.VICE_TEST_TARGET;
});
