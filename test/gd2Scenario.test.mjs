import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FrameClockTimeoutError,
  joystickByte,
  parseTimeline,
  planScenario,
  runScenario,
  ScenarioValidationError,
} from "../src/testing/scenario.js";
import { decodeBcd, evaluateAssert, resolveAddress } from "../src/testing/assertions.js";
import { rasterCondition, resolveFrameClock } from "../src/testing/frameClock.js";
import { directionsOfByte, recordScenario } from "../src/testing/recordReplay.js";
import { buildInputTape } from "../src/testing/inputTape.js";
import { runFuzz } from "../src/testing/fuzz.js";
import { pictureHash, prgEntry, ViceScenarioDriver, VICE_JOYPORT_IO_SIMULATION } from "../src/testing/scenarioRunnerVice.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

// ------------------------------------------------------------------------------- timeline validation

function rejects(value, pathText, maxFrames = 100) {
  assert.throws(() => parseTimeline(value, maxFrames), (error) => error instanceof ScenarioValidationError && error.path === pathText, `expected an error at ${pathText}`);
}

test("parseTimeline reads one byte when a memory assertion names no type", () => {
  assert.equal(parseTimeline([{ frame: 0, assert: [{ memory: { at: "$0400", equals: 1 } }] }], 10)[0].assert[0].memory.type, "u8");
});

test("parseTimeline takes a doubly escaped newline in key as RETURN", () => {
  assert.equal(parseTimeline([{ frame: 0, input: { key: "RUN\\n" } }], 10)[0].input.key, "RUN\r");
});

test("parseTimeline accepts every step kind and keeps the given order", () => {
  const steps = parseTimeline([
    { frame: 5, input: { joy2: ["fire", "up", "fire"], key: "Y" } },
    { frame: 1, assert: [{ memory: { at: "score", type: "bcd", bytes: 3, equals: 12345 } }, { screenText: { text: "GO" } }, { sprite: { index: 7, x: 300 } }, { frameHash: "ABCDEF01", windowFrames: 2 }] },
    { frame: 9, capture: { name: "end-1" } },
  ], 10);
  assert.deepEqual(steps[0].input.joy2, ["up", "fire"]);
  assert.equal(steps[1].assert[1].screenText.present, true);
  assert.equal(steps[1].assert[3].frameHash, "abcdef01");
  assert.equal(steps[2].capture.name, "end-1");
});

test("parseTimeline names the JSON path of each defect", () => {
  rejects([], "$.timeline");
  rejects([{ frame: 100, capture: { name: "a" } }], "$.timeline[0].frame");
  rejects([{ frame: 1 }], "$.timeline[0]");
  rejects([{ frame: 1, input: { joy2: ["jump"] } }], "$.timeline[0].input.joy2[0]");
  rejects([{ frame: 1, assert: [{ memory: { at: "$0400", type: "u32", equals: 1 } }] }], "$.timeline[0].assert[0].memory.type");
  rejects([{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8", equals: 256 } }] }], "$.timeline[0].assert[0].memory.equals");
  rejects([{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8" } }] }], "$.timeline[0].assert[0].memory");
  rejects([{ frame: 1, assert: [{ sprite: { index: 8, x: 1 } }] }], "$.timeline[0].assert[0].sprite.index");
  rejects([{ frame: 1, assert: [{ sprite: { index: 0 }, frameHash: "abcdabcd" }] }], "$.timeline[0].assert[0]");
  rejects([{ frame: 1, assert: [{ frameHash: "xyz" }] }], "$.timeline[0].assert[0].frameHash");
  rejects([{ frame: 1, capture: { name: "a" } }, { frame: 2, capture: { name: "a" } }], "$.timeline[1].capture.name");
  rejects([{ frame: 1, capture: { name: "../x" } }], "$.timeline[0].capture.name");
  rejects([{ frame: 1, capture: { name: "a" }, extra: 1 }], "$.timeline[0].extra");
});

test("joystickByte is active low in the $DC00 bit layout", () => {
  assert.equal(joystickByte([]), 0xff);
  assert.equal(joystickByte(["fire"]), 0xef);
  assert.equal(joystickByte(["up", "down", "left", "right", "fire"]), 0xe0);
});

test("planScenario visits action frames and every frame of a tolerance window", () => {
  const steps = parseTimeline([
    { frame: 3, input: { joy1: ["left"] } },
    { frame: 10, assert: [{ sprite: { index: 0, x: 1 }, windowFrames: 2 }] },
  ], 100);
  assert.deepEqual(planScenario(steps, "exact", 100).frames, [3, 10]);
  const tolerant = planScenario(steps, "tolerance", 100);
  assert.deepEqual(tolerant.frames, [3, 8, 9, 10, 11, 12]);
  assert.equal(tolerant.lastFrame, 12);
});

// ------------------------------------------------------------------------------- assertions

function observer({ memory = new Uint8Array(0x10000), io = new Uint8Array(0x10000), screen = "", hash = "0".repeat(64) } = {}) {
  return {
    readMemory: async (address, length) => memory.slice(address, address + length),
    readIo: async (address, length) => io.slice(address, address + length),
    readScreenText: async () => screen,
    frameHash: async () => hash,
  };
}

test("memory assertions read u8, u16 little-endian and packed BCD", async () => {
  const memory = new Uint8Array(0x10000);
  memory.set([0x34, 0x12], 0x1000);
  memory.set([0x01, 0x23, 0x45], 0x2000);
  const obs = observer({ memory });
  const symbols = new Map([["score", 0x2000]]);
  assert.equal((await evaluateAssert({ memory: { at: "$1000", type: "u16", equals: 0x1234 } }, obs, symbols)).passed, true);
  assert.equal((await evaluateAssert({ memory: { at: "4096", type: "u8", min: 0x35 } }, obs, symbols)).passed, false);
  const bcd = await evaluateAssert({ memory: { at: "score", type: "bcd", bytes: 3, equals: 12345 } }, obs, symbols);
  assert.deepEqual([bcd.passed, bcd.observed], [true, 12345]);
  assert.equal(decodeBcd(Uint8Array.from([0x1a])), null);
  assert.throws(() => resolveAddress("missing", symbols), /not in the program's label file/);
});

test("sprite assertions combine the X low byte with bit 8 from $D010", async () => {
  const io = new Uint8Array(0x10000);
  io[0xd000 + 6] = 0x25; // sprite 3 X low
  io[0xd000 + 7] = 0x80; // sprite 3 Y
  io[0xd010] = 0x08;
  io[0xd015] = 0x08;
  const outcome = await evaluateAssert({ sprite: { index: 3, x: 0x125, y: 0x80, enabled: true } }, observer({ io }), new Map());
  assert.equal(outcome.passed, true);
  assert.deepEqual(outcome.observed, { x: 0x125, y: 0x80, enabled: true });
});

test("screen text and frame hash assertions", async () => {
  const obs = observer({ screen: "LINE ONE\nREADY.\n", hash: `abcdef01${"2".repeat(56)}` });
  assert.equal((await evaluateAssert({ screenText: { text: "READY.", present: true } }, obs, new Map())).passed, true);
  assert.equal((await evaluateAssert({ screenText: { text: "ONEREADY", present: false } }, obs, new Map())).passed, true);
  assert.equal((await evaluateAssert({ frameHash: "abcdef01" }, obs, new Map())).passed, true);
  assert.equal((await evaluateAssert({ frameHash: "abcdef02" }, obs, new Map())).passed, false);
});

// ------------------------------------------------------------------------------- run loop with a fake driver

/** A machine whose counter at $1000 rises by one per frame while port 2 holds fire, read after each frame's stop. */
function fakeDriver({ timeoutAt, finishError, failAt } = {}) {
  const calls = [];
  let frame = -1;
  let joy2 = 0xff;
  let counter = 0;
  const memory = new Uint8Array(0x10000);
  return {
    calls,
    backend: "fake",
    modes: ["exact", "tolerance"],
    observer: {
      readMemory: async (address, length) => { memory[0x1000] = counter; return memory.slice(address, address + length); },
      readIo: async () => new Uint8Array(0x16),
      readScreenText: async () => "",
      frameHash: async () => "0".repeat(64),
    },
    async start() { calls.push("start"); },
    async waitForFrame(target) {
      while (frame < target) {
        if (frame >= 0 && (joy2 & 0x10) === 0) counter += 1; // the program ran the frame after the stop
        frame += 1;
        if (timeoutAt !== undefined && frame === timeoutAt) throw new FrameClockTimeoutError(frame, 5);
        if (failAt !== undefined && frame === failAt) throw new Error("monitor connection lost");
      }
      calls.push(`frame ${target}`);
    },
    async applyJoystick(port, value) { calls.push(`joy${port}=${value.toString(16)}`); if (port === 2) joy2 = value; },
    async typeKeys(text) { calls.push(`keys ${text}`); },
    async capture(name, at) { calls.push(`capture ${name}`); return `/captures/${at}-${name}.png`; },
    async finish() { calls.push("finish"); if (finishError) throw finishError; },
  };
}

const counterAt = (frame, equals, extra = {}) => ({ frame, assert: [{ memory: { at: "$1000", type: "u8", equals }, ...extra }] });

test("A:GDEV-626b a memory assertion compares only the bits of mask", async () => {
  // Bits 4-7 of $D020 read as 1.
  const obs = { readMemory: async (_address, length) => Uint8Array.of(0xf5, 0x12).subarray(0, length) };
  const run = (memory) => evaluateAssert(parseTimeline([{ frame: 0, assert: [{ memory: { at: "$D020", ...memory } }] }], 1)[0].assert[0], obs, new Map());
  assert.equal((await run({ type: "u8", equals: 5 })).passed, false);
  assert.equal((await run({ type: "u8", equals: 5, mask: 0x0f })).passed, true);
  const failed = await run({ type: "u16", equals: 0x0100, mask: 0x0f00 });
  assert.deepEqual([failed.passed, failed.expected, failed.observed], [false, { equals: 0x0100, mask: 0x0f00 }, 0x0200]);
  for (const [memory, message] of [
    [{ type: "u8", equals: 0x15, mask: 0x0f }, /has a bit that mask clears/], [{ type: "bcd", equals: 1, mask: 1 }, /mask is only allowed with type u8 or u16|mask.*only allowed/], [{ type: "u8", equals: 0, mask: 256 }, /mask/],
  ]) await assert.rejects(async () => run(memory), message);
});

test("A:GDEV-626b screenText ignores the case and names the closest row on a failure", async () => {
  const obs = { readScreenText: async () => ["", "      GAME OVER", "SCORE 0100", ""].join("\n") };
  const run = (text, present) => evaluateAssert({ screenText: { text, present } }, obs, new Map());
  // A screen holds screen codes: whether "Game Over" shows as GAME OVER depends on the character set only.
  const absent = await run("Game Over", false);
  assert.equal(absent.passed, false);
  assert.deepEqual(absent.observed, { present: true, row: 1, text: "GAME OVER" });
  assert.equal((await run("Score", true)).passed, true);
  assert.deepEqual((await run("Score 0200", true)).observed, { present: false, closestRow: 2, text: "SCORE 0100" });
  assert.deepEqual((await run("zz", true)).observed, { present: false });
  assert.equal((await run("zz", false)).passed, true);
});

test("input of a frame is applied before its assertions, which see the frames before it", async () => {
  const driver = fakeDriver();
  const steps = parseTimeline([{ frame: 2, input: { joy2: ["fire"] } }, counterAt(2, 0), counterAt(5, 3), { frame: 6, capture: { name: "x" } }], 10);
  const result = await runScenario(steps, driver, { maxFrames: 10 });
  assert.equal(result.passed, true, JSON.stringify(result.failed));
  assert.deepEqual(driver.calls, ["start", "frame 2", "joy2=ef", "frame 5", "frame 6", "capture x", "finish"]);
  assert.equal(result.framesRun, 7);
  assert.deepEqual(result.captures, ["/captures/6-x.png"]);
});

test("shifting the input by one frame fails the assertion with frame, kind, expected and observed", async () => {
  const steps = parseTimeline([{ frame: 3, input: { joy2: ["fire"] } }, counterAt(5, 3)], 10);
  const result = await runScenario(steps, fakeDriver(), { maxFrames: 10 });
  assert.equal(result.passed, false);
  assert.deepEqual(result.failed, [{ frame: 5, kind: "memory", step: 1, at: "$1000", expected: { equals: 3 }, observed: 2 }]);
});

test("tolerance mode passes an assertion that holds within its window; exact mode ignores the window", async () => {
  const timeline = [{ frame: 0, input: { joy2: ["fire"] } }, counterAt(5, 7, { windowFrames: 2 })];
  const tolerant = await runScenario(parseTimeline(timeline, 20), fakeDriver(), { maxFrames: 20, mode: "tolerance" });
  assert.equal(tolerant.passed, true);
  assert.equal(tolerant.steps[1].asserts[0].frame, 7);
  const exact = await runScenario(parseTimeline(timeline, 20), fakeDriver(), { maxFrames: 20, mode: "exact" });
  assert.deepEqual(exact.failed.map((entry) => [entry.frame, entry.observed]), [[5, 5]]);
});

test("a frame clock that stops is a frameClock failure, and later assertions are not reached", async () => {
  const driver = fakeDriver({ timeoutAt: 4 });
  const result = await runScenario(parseTimeline([counterAt(2, 0), counterAt(8, 0)], 10), driver, { maxFrames: 10 });
  assert.equal(result.framesRun, 4);
  assert.deepEqual(result.failed.map((entry) => [entry.frame, entry.kind]), [[4, "frameClock"], [8, "memory"]]);
  assert.equal(result.failed[1].observed, "not reached");
  assert.equal(driver.calls.at(-1), "finish");
});

test("finish runs after a driver error, and its own error does not hide the first", async () => {
  const driver = fakeDriver({ failAt: 3, finishError: new Error("cleanup failed") });
  await assert.rejects(() => runScenario(parseTimeline([counterAt(5, 0)], 10), driver, { maxFrames: 10 }), /monitor connection lost/);
  assert.equal(driver.calls.at(-1), "finish");
  const clean = fakeDriver({ finishError: new Error("cleanup failed") });
  await assert.rejects(() => runScenario(parseTimeline([counterAt(1, 0)], 10), clean, { maxFrames: 10 }), /cleanup failed/);
});

test("an unknown label and an unsupported mode are rejected before the machine is touched", async () => {
  const driver = fakeDriver();
  await assert.rejects(
    () => runScenario(parseTimeline([{ frame: 1, assert: [{ memory: { at: "lives", type: "u8", equals: 3 } }] }], 10), driver, { maxFrames: 10 }),
    (error) => error instanceof ScenarioValidationError && error.path === "$.timeline[0].assert[0].memory.at",
  );
  const exactOnly = { ...fakeDriver(), modes: ["exact"] };
  await assert.rejects(() => runScenario(parseTimeline([counterAt(1, 0)], 10), exactOnly, { maxFrames: 10, mode: "tolerance" }), /\$\.mode/);
  assert.deepEqual(driver.calls, []);
});

// ------------------------------------------------------------------------------- frame clock and PRG entry

test("frame clocks resolve a label or a raster line", () => {
  assert.deepEqual(resolveFrameClock({ label: "frame_tick" }, new Map([["frame_tick", 0x0883]])), { kind: "address", address: 0x0883, label: "frame_tick" });
  assert.throws(() => resolveFrameClock({ label: "nope" }, new Map()), (error) => error.path === "$.frameClock.label");
  assert.deepEqual(resolveFrameClock({ rasterLine: 251 }, new Map()), { kind: "raster", line: 251 });
  assert.equal(rasterCondition(251, "on-line"), "RL >= $00FB");
  assert.equal(rasterCondition(251, "off-line"), "RL < $00FB");
  assert.deepEqual([rasterCondition(0, "on-line"), rasterCondition(0, "off-line")], ["RL < $0001", "RL >= $0001"], "no line is above line 0");
});

test("prgEntry reads the SYS target of a BASIC stub and the load address otherwise", () => {
  const stub = Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x32, 0x00, 0x00, 0x00]);
  assert.deepEqual(prgEntry(stub), { load: 0x0801, entry: 2062 });
  // 10 SYS 4096*12: the number is not the address.
  assert.deepEqual(prgEntry(Uint8Array.from([0x01, 0x08, 0x0e, 0x08, 0x0a, 0x00, 0x9e, 0x20, ...Buffer.from("4096"), 0xac, 0x31, 0x32, 0x00, 0x00, 0x00])), { load: 0x0801 });
  assert.deepEqual(prgEntry(Uint8Array.from([0x00, 0xc0, 0x60])), { load: 0xc000, entry: 0xc000 });
  assert.deepEqual(prgEntry(Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x00])), { load: 0x0801 });
  assert.equal(pictureHash({ width: 2, height: 1, pixels: Uint8Array.from([1, 2]) }).length, 64);
});

// ------------------------------------------------------------------------------- VICE driver with a fake monitor

/**
 * A Binary Monitor fake: exit lets the CPU run to the next enabled stop-on-hit checkpoint (the
 * clock), which reports the hit and a stopped event like VICE does.
 */
function fakeMonitor({ silent = false, hitOnDelete = false, exitError, pc = 0x0900, opcode = 0x00, history, sp = 0xf0, stopPc, brkAtExit } = {}) {
  /** The stopped event of VICE: 12 header bytes and the PC; `stopPc` gives the PC of the n-th stop. */
  let stops = 0;
  let exits = 0;
  const stopped = () => {
    if (!stopPc) return Buffer.alloc(2);
    const frame = Buffer.alloc(14);
    frame.writeUInt16LE(pc = stopPc(stops++), 12);
    return frame;
  };
  const log = [];
  const checkpoints = new Map();
  const resources = new Map([["JoyPort2Device", 1], ["JoyPort1Device", 1]]);
  let handler = () => {};
  let nextId = 1;
  // RAM that survives a soft reset and is cleared by a hard reset; the "program" increments $C000 once per start.
  const ram = new Map();
  let started = false;
  const monitor = {
    ram,
    log,
    checkpoints,
    resources,
    cpuRunning: false,
    setUnsolicitedHandler(fn) { handler = fn; },
    decodeCheckpoint(frame) { return { id: frame[0], hit: true }; },
    async memGet(start, end) {
      const bytes = Buffer.alloc(end - start + 1);
      if (start <= pc && pc <= end) bytes[pc - start] = opcode;
      for (const [address, value] of ram) if (start <= address && address <= end) bytes[address - start] = value;
      return bytes;
    },
    async reset(type = 0) { log.push(`reset ${type}`); if (type === 1) ram.clear(); },
    async cpuHistoryGet(count) { return (history ?? [0x0810, 0x0812]).slice(-count).map((address) => ({ pc: address })); },
    async registersAvailable() { return [{ id: 3, name: "PC" }, { id: 4, name: "SP" }]; },
    async registersGet() { return [{ id: 3, value: pc }, { id: 4, value: sp }]; },
    async memGetBank(start, end) { return Buffer.alloc(end - start + 1); },
    async memSet(start, payload, bank = 0) { log.push(`memSet ${start.toString(16)} ${payload.length}`); monitor.writeBanks.push(bank); },
    writeBanks: [],
    async banksAvailable() { return [{ id: 1, name: "ram" }, { id: 3, name: "io" }]; },
    async checkpointCreate(options) { const id = nextId++; checkpoints.set(id, options); log.push(`create ${id} ${options.start.toString(16)}-${options.end.toString(16)}`); return { id }; },
    async checkpointDelete(id) {
      // VICE enters the monitor for the command; a hit that lands first stops the CPU before the delete runs.
      if (hitOnDelete && monitor.cpuRunning) { monitor.cpuRunning = false; log.push(`hit ${id}`); handler(0x11, Buffer.from([id])); handler(0x62, Buffer.alloc(2)); }
      monitor.cpuRunning = false;
      checkpoints.delete(id);
      log.push(`delete ${id}`);
    },
    async checkpointSetCondition(id, expression) { log.push(`cond ${id} ${expression}`); },
    async exitMonitor() {
      if (exitError) throw exitError;
      monitor.cpuRunning = true;
      if (started) { started = false; ram.set(0xc000, ((ram.get(0xc000) ?? 0) + 1) & 0xff); }
      log.push("exit");
      exits += 1;
      // The checkpoint at the KERNAL's BRK handler is hit only by the exit that `brkAtExit` names; $FE66 is then the PC.
      const atBrk = exits === brkAtExit;
      const id = [...checkpoints].find(([, options]) => (options.start === 0xfe66) === atBrk)?.[0];
      if (id !== undefined && (!silent || atBrk)) {
        setImmediate(() => { monitor.cpuRunning = false; handler(0x11, Buffer.from([id])); handler(0x62, stopped()); if (atBrk) pc = 0xfe66; });
      }
    },
    async joyportSet(port, value) { log.push(`joy ${port} ${value.toString(16)}`); },
    async keyboardFeed(text) { log.push(`keys ${JSON.stringify(text)}`); if (text.startsWith("RUN")) { started = true; } },
    async resourceGet(name) { if (!resources.has(name)) throw new Error("BM error 0x1"); return { type: "int", value: resources.get(name) }; },
    async resourceSet(name, value) { resources.set(name, value); log.push(`set ${name}=${value}`); },
    async displayGet() { return { debugWidth: 504, debugHeight: 312, offsetX: 0, offsetY: 0, innerWidth: 320, innerHeight: 200, bitsPerPixel: 8, pixels: Buffer.alloc(504 * 312, 6) }; },
    async undumpSnapshot(file) { log.push(`undump ${file}`); return 0; },
  };
  return monitor;
}

const stubPrg = Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00, 0x60]);

test("VICE driver: label clock stops once per frame, attaches the joyport on first use and cleans up", async () => {
  const monitor = fakeMonitor();
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "address", address: 0x080d, label: "frame_tick" },
    bootToBasic: async () => { monitor.log.push("boot"); return { promptOk: true }; },
    captureDirectory: async () => os.tmpdir(),
  });
  const steps = parseTimeline([{ frame: 1, input: { joy2: ["fire"] } }, { frame: 3, assert: [{ sprite: { index: 0, x: 0 } }] }], 10);
  const result = await runScenario(steps, driver, { maxFrames: 10 });
  assert.equal(result.passed, true, JSON.stringify(result.failed));
  const beforeCleanup = monitor.log.slice(0, monitor.log.indexOf("delete 1"));
  assert.equal(beforeCleanup.filter((entry) => entry === "exit").length, 4, "frames 0 to 3 each need one stop");
  assert.deepEqual(monitor.log.slice(0, 6), ["boot", "memSet 801 13", "memSet 2b 8", "create 1 80d-80d", "create 2 fe66-fe66", 'keys "RUN\\r"']);
  assert.equal(monitor.writeBanks[0], 1, "the program goes to the ram bank, so bytes under I/O do not reach the chips");
  const joy = monitor.log.indexOf(`set JoyPort2Device=${VICE_JOYPORT_IO_SIMULATION}`);
  assert.ok(joy > 0 && monitor.log[joy + 1] === "joy 2 ef");
  assert.deepEqual(monitor.log.slice(-5), ["delete 1", "delete 2", "joy 2 ff", "set JoyPort2Device=1", "exit"]);
  assert.equal(monitor.checkpoints.size, 0);
});

test("VICE driver: a raster clock arms after the entry point and leaves the line between frames", async () => {
  const monitor = fakeMonitor();
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "raster", line: 251 },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
  });
  await runScenario(parseTimeline([{ frame: 2, assert: [{ frameHash: "00000000" }] }], 10), driver, { maxFrames: 10 });
  const flow = monitor.log.filter((entry) => !entry.startsWith("memSet"));
  assert.deepEqual(flow, [
    "create 1 80d-80d", "create 2 fe66-fe66", 'keys "RUN\\r"', "exit", "delete 1", "create 3 0-ffff",
    ...[0, 1, 2].flatMap(() => ["cond 3 RL < $00FB", "exit", "cond 3 RL >= $00FB", "exit"]), // frames 0, 1 and 2
    "delete 2", "delete 3", "exit",
  ]);
});

test("VICE driver: a run starts with released joystick ports, also from a snapshot; a running program keeps its input", async () => {
  const run = async (source) => {
    const monitor = fakeMonitor();
    monitor.resources.set("JoyPort2Device", VICE_JOYPORT_IO_SIMULATION); // c64_input press left it, with its lines low
    const driver = new ViceScenarioDriver(monitor, {
      source, hardReset: true,
      clock: { kind: "address", address: 0x080d, label: "frame_tick" },
      bootToBasic: async () => { monitor.log.push("boot"); return { promptOk: true }; },
      captureDirectory: async () => os.tmpdir(),
    });
    await runScenario(parseTimeline([{ frame: 1, assert: [{ frameHash: "00000000" }] }], 5), driver, { maxFrames: 5 });
    return monitor;
  };
  const released = ["joy 2 ff", "set JoyPort2Device=1"];
  const prg = await run({ kind: "prg", bytes: stubPrg });
  assert.deepEqual(prg.log.slice(0, 4), [...released, "reset 1", "boot"]);
  assert.equal(prg.resources.get("JoyPort2Device"), 1);
  const snapshot = await run({ kind: "snapshot", path: "/tmp/game.vsf" });
  assert.deepEqual(snapshot.log.slice(0, 3), ["undump /tmp/game.vsf", ...released]);
  const running = await run({ kind: "running" });
  assert.equal(running.resources.get("JoyPort2Device"), VICE_JOYPORT_IO_SIMULATION);
  assert.ok(!running.log.some((entry) => entry.startsWith("joy")));
});

test("VICE driver: a snapshot replaces boot and load, and a silent clock times out cleanly", async () => {
  const monitor = fakeMonitor({ silent: true });
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "snapshot", path: "/tmp/game.vsf" },
    clock: { kind: "address", address: 0x0900, label: "tick" },
    bootToBasic: async () => { throw new Error("must not boot"); },
    captureDirectory: async () => os.tmpdir(),
    firstFrameTimeoutMs: 20,
  });
  const result = await runScenario(parseTimeline([{ frame: 0, capture: { name: "a" } }], 5), driver, { maxFrames: 5 });
  assert.deepEqual(result.failed.map((entry) => entry.kind), ["frameClock"]);
  assert.equal(result.framesRun, 0);
  assert.equal(monitor.log[0], "undump /tmp/game.vsf");
  assert.ok(!monitor.log.some((entry) => entry.startsWith("keys")));
  assert.equal(monitor.checkpoints.size, 0);
});

test("VICE driver: a raster clock whose entry point is never reached is a frame-0 clock failure", async () => {
  const monitor = fakeMonitor({ silent: true });
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "raster", line: 300 },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
    firstFrameTimeoutMs: 20,
  });
  const result = await runScenario(parseTimeline([{ frame: 1, capture: { name: "a" } }], 5), driver, { maxFrames: 5 });
  assert.deepEqual(result.failed.map((entry) => [entry.frame, entry.kind]), [[0, "frameClock"]]);
  assert.match(result.failed[0].observed, /entry point was not reached/);
  assert.equal(monitor.checkpoints.size, 0);
});

test("VICE driver: a raster line above 262 names NTSC in the timeout message", async () => {
  const monitor = fakeMonitor({ silent: true });
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "snapshot", path: "/tmp/ntsc.vsf" },
    clock: { kind: "raster", line: 300 },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
    firstFrameTimeoutMs: 20,
  });
  const result = await runScenario(parseTimeline([{ frame: 0, capture: { name: "a" } }], 5), driver, { maxFrames: 5 });
  assert.match(result.failed[0].observed, /line 300 exists only on PAL \(NTSC frames end at line 262\)/);
});

test("VICE driver: a BASIC program without SYS counts from its first statement, with a raster line or a KERNAL address", async () => {
  const basic = Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x41, 0x22, 0x00, 0x00, 0x00]);
  const flow = async (bytes, clock) => {
    const monitor = fakeMonitor();
    const driver = new ViceScenarioDriver(monitor, { source: { kind: "prg", bytes }, clock, bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => os.tmpdir() });
    const result = await runScenario(parseTimeline([{ frame: 1, assert: [{ frameHash: "00000000" }] }], 5), driver, { maxFrames: 5 });
    assert.deepEqual(result.failed.map((entry) => entry.kind), ["frameHash"]);
    return monitor.log.filter((entry) => entry.startsWith("create"));
  };
  const irq = { kind: "address", address: 0xea31, label: "$EA31" };
  assert.deepEqual(await flow(basic, { kind: "raster", line: 251 }), ["create 1 a7ae-a7ae", "create 2 fe66-fe66", "create 3 0-ffff"]);
  assert.deepEqual(await flow(basic, irq), ["create 1 a7ae-a7ae", "create 2 fe66-fe66", "create 3 ea31-ea31"]);
  // The KERNAL interrupt also runs before a program with SYS or another load address starts; a label of the program does not.
  assert.deepEqual(await flow(stubPrg, irq), ["create 1 a7ae-a7ae", "create 2 fe66-fe66", "create 3 ea31-ea31"]);
  assert.deepEqual(await flow(Uint8Array.from([0, 0xc0, 0x60, 0x60]), irq), ["create 1 c000-c000", "create 2 fe66-fe66", "create 3 ea31-ea31"]);
  assert.deepEqual(await flow(Uint8Array.from([0, 0xc0, 0x60, 0x60]), { kind: "address", address: 0xc001, label: "tick" }), ["create 1 c001-c001", "create 2 fe66-fe66"]);
});

test("VICE driver: with a frame counter the machine stops only at the frames of the timeline", async () => {
  const counter = { address: 0x02fe, label: "th_frame" };
  const run = async ({ start = 0x01ff, setup, frames = [3, 40] } = {}) => {
    const monitor = fakeMonitor();
    const count = () => monitor.ram.get(0x02fe) + 256 * monitor.ram.get(0x02ff);
    const store = (value) => { monitor.ram.set(0x02fe, value & 255); monitor.ram.set(0x02ff, (value >> 8) & 255); };
    store(start);
    // The condition is met when the program has counted to its value.
    const setCondition = monitor.checkpointSetCondition;
    monitor.checkpointSetCondition = async (id, expression) => {
      await setCondition(id, expression);
      const [, low, high] = /== \$(..) \) && .* == \$(..) \)$/.exec(expression);
      store(parseInt(high + low, 16));
    };
    setup?.(monitor, store, count);
    const driver = new ViceScenarioDriver(monitor, {
      source: { kind: "prg", bytes: stubPrg }, clock: { kind: "address", address: 0x080d, label: "frame_tick", counter },
      bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => os.tmpdir(), firstFrameTimeoutMs: 60, frameTimeoutMs: 1,
    });
    const steps = parseTimeline(frames.map((frame) => ({ frame, assert: [{ memory: { at: "$02fe", type: "u16", equals: (start + frame) & 0xffff } }] })), 50);
    return { monitor, result: await runScenario(steps, driver, { maxFrames: 50 }) };
  };
  const { monitor, result } = await run();
  assert.equal(result.passed, true, JSON.stringify(result.failed));
  assert.equal(result.framesRun, 41);
  const flow = monitor.log.slice(monitor.log.indexOf('keys "RUN\\r"') + 1);
  assert.deepEqual(flow, [
    "exit", "cond 1 ( @cpu:$02FE == $02 ) && ( @cpu:$02FF == $02 )", "exit", "cond 1 ( @cpu:$02FE == $27 ) && ( @cpu:$02FF == $02 )", "exit",
    "delete 1", "delete 2", "exit",
  ]);
  assert.equal((await run({ start: 0xfffe })).result.passed, true, "the counter may wrap");

  // The clock does not come: the counter tells how many frames passed.
  const stall = (reached) => (m, store) => {
    const exit = m.exitMonitor;
    let exits = 0;
    m.exitMonitor = async () => { if (++exits < 3) return exit(); store(0x01ff + reached); m.cpuRunning = true; };
  };
  const stopped = (await run({ setup: stall(20) })).result;
  assert.deepEqual([stopped.failed[0].kind, stopped.failed[0].frame, stopped.framesRun], ["frameClock", 20, 20]);
  assert.match(stopped.failed[0].observed, /did not reach frame 20 .*th_frame did not reach 551; it must increase by one/);
  // A counter that stands still or was set back says nothing about later frames.
  assert.equal((await run({ setup: stall(3) })).result.failed[0].frame, 4);
  assert.equal((await run({ setup: stall(-100) })).result.failed[0].frame, 40);
});

test("VICE driver: a failed exit leaves no timer, abort listener or waiter behind", async () => {
  const controller = new AbortController();
  const monitor = fakeMonitor({ exitError: new Error("monitor closed") });
  let listeners = 0;
  const signal = controller.signal;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (...args) => { listeners += 1; add(...args); };
  signal.removeEventListener = (...args) => { listeners -= 1; remove(...args); };
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "address", address: 0x080d, label: "tick" },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
    signal,
    firstFrameTimeoutMs: 60_000,
  });
  await assert.rejects(() => runScenario(parseTimeline([{ frame: 0, capture: { name: "a" } }], 5), driver, { maxFrames: 5, signal }), /monitor closed/);
  assert.equal(listeners, 0, "the abort listener is removed");
  assert.equal(driver.wake, null, "no waiter is left");
  // A live 60 s timer would keep this test process alive; node --test reports that as a hang.
});

test("VICE driver: a checkpoint hit that lands while finish deletes it leaves no checkpoint and a running CPU", async () => {
  const monitor = fakeMonitor({ silent: true, hitOnDelete: true });
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "address", address: 0x080d, label: "tick" },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
    firstFrameTimeoutMs: 20,
  });
  const result = await runScenario(parseTimeline([{ frame: 0, capture: { name: "a" } }], 5), driver, { maxFrames: 5 });
  assert.deepEqual(result.failed.map((entry) => entry.kind), ["frameClock"]);
  assert.deepEqual(monitor.log.slice(-4), ["hit 1", "delete 1", "delete 2", "exit"]);
  assert.equal(monitor.checkpoints.size, 0);
  assert.equal(monitor.cpuRunning, true, "the CPU stopped by the late hit runs again");
});

/** Runs a timeline of `frames` frames on the fake monitor with a raster or label clock and labels. */
async function runOnFake(options, { clock = { kind: "raster", line: 251 }, frames = 5, ram = [], symbols } = {}) {
  const monitor = fakeMonitor(options);
  // Only a clock that never comes needs a short time; a busy computer can keep the others waiting.
  const timeoutMs = options.silent ? 60 : 10_000;
  for (const [address, value] of ram) monitor.ram.set(address, value);
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg }, clock, bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => os.tmpdir(),
    firstFrameTimeoutMs: timeoutMs, frameTimeoutMs: timeoutMs, ...(symbols ? { addressSymbols: symbols } : {}),
  });
  const result = await runScenario(parseTimeline([{ frame: frames - 1, assert: [{ memory: { at: "$0002", type: "u8", equals: 0 } }] }], frames), driver, { maxFrames: frames });
  assert.equal(monitor.checkpoints.size, 0);
  return result;
}
const LABELS = new Map([[0x0840, "main"]]);
/** A machine that executed BRK at $0850: KERNAL code at $FE66 and the frame that $FF48 pushed (Y, X, A, status, address + 2). */
const BRK_RAM = [[0xfe66, 0x20], [0xfe67, 0x15], [0xfe68, 0xfd], [0x01f1, 3], [0x01f2, 2], [0x01f3, 1], [0x01f4, 0x30], [0x01f5, 0x52], [0x01f6, 0x08]];

test("VICE driver: with a raster clock a program that stays at a JAM opcode fails with kind crash and the PC", async () => {
  // Stops: the entry point, then two per frame. The program jams after frame 1.
  const jammed = await runOnFake({ opcode: 0x02, stopPc: (stop) => (stop < 5 ? 0x0a00 + stop : 0x0843) }, { symbols: LABELS });
  assert.equal(jammed.passed, false);
  assert.equal(jammed.framesRun, 2);
  const [crash] = jammed.failed;
  assert.deepEqual([crash.kind, crash.frame], ["crash", 2]);
  assert.deepEqual(crash.observed, { verdict: "jam", pc: "$0843", symbol: "main+3", note: "JAM opcode $02 at main+3 ($0843): the CPU is halted until a reset." });
  // A JAM between the two stops of the last frame is read there, because no later stop shows it.
  const last = await runOnFake({ opcode: 0x02, stopPc: (stop) => (stop < 10 ? 0x0a00 + stop : 0x0843) });
  assert.deepEqual(last.failed.map((entry) => [entry.kind, entry.frame]), [["crash", 4], ["memory", 4]]);
});

test("VICE driver: a program that waits at one address, or returned to BASIC, passes with a raster clock", async () => {
  for (const [name, pc, opcode] of [["jmp *", 0x0843, 0x4c], ["the BASIC prompt", 0xe5cd, 0xa5], ["the BASIC prompt", 0xe5d4, 0xf0]]) {
    const result = await runOnFake({ opcode, stopPc: () => pc });
    assert.equal(result.passed, true, `${name}: ${JSON.stringify(result.failed)}`);
  }
});

test("VICE driver: a BRK that the KERNAL handles fails with kind crash and its address, with both clocks", async () => {
  for (const clock of [{ kind: "raster", line: 251 }, { kind: "address", address: 0x0840, label: "main" }]) {
    const result = await runOnFake({ brkAtExit: 4 }, { clock, ram: BRK_RAM, symbols: LABELS });
    const [crash] = result.failed;
    assert.equal(crash.kind, "crash", clock.kind);
    assert.deepEqual(crash.observed, { verdict: "brk", pc: "$0850", symbol: "main+16", note: "BRK at main+16 ($0850): the KERNAL cleared the screen and returned to BASIC." });
  }
  // A jump to $FE66 leaves no BRK frame on the stack, and RAM of the program's own below the ROM holds other code.
  for (const ram of [BRK_RAM.filter(([address]) => address !== 0x01f4), BRK_RAM.filter(([address]) => address < 0xfe00)]) {
    const result = await runOnFake({ brkAtExit: 4 }, { ram });
    assert.equal(result.passed, true, JSON.stringify(result.failed));
  }
});

test("VICE driver: a label clock that stops names the JAM or where the CPU was", async () => {
  const clock = { kind: "address", address: 0x080d, label: "main" };
  const jam = await runOnFake({ silent: true, pc: 0x0843, opcode: 0x02 }, { clock, symbols: LABELS });
  assert.deepEqual(jam.failed.map((entry) => entry.kind), ["crash", "memory"]);
  assert.equal(jam.failed[0].observed.pc, "$0843");
  const returned = await runOnFake({ silent: true, pc: 0xe5cd, opcode: 0xa5 }, { clock });
  assert.equal(returned.failed[0].kind, "frameClock");
  assert.match(returned.failed[0].observed, /main must execute once per frame; the CPU was at \$E5CD, where the KERNAL waits for a key/);
  const elsewhere = await runOnFake({ silent: true, pc: 0x0850, opcode: 0x4c }, { clock, symbols: LABELS });
  assert.match(elsewhere.failed[0].observed, /the CPU was at main\+16 \(\$0850\)\)\.$/);
});

// ------------------------------------------------------------------------------- tool

function toolContext(platform, monitor, extra = {}) {
  return {
    client: {
      async viceExclusiveMonitor(fn) { return fn(monitor, { bootToBasic: async () => ({ promptOk: true }) }); },
      getAvailableBackends: () => [platform],
    },
    platform: { id: platform, features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
    ...extra,
  };
}

function withFiles(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-"));
  const prg = path.join(dir, "game.prg");
  const lbl = path.join(dir, "game.lbl");
  fs.writeFileSync(prg, stubPrg);
  fs.writeFileSync(lbl, "al C:080d .frame_tick\nal C:1000 .lives\n");
  return Promise.resolve(fn({ dir, prg, lbl })).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test("c64_test run_scenario takes a frame counter with a label clock only, and reports an unknown one", async () => {
  await withFiles(async ({ prg, lbl }) => {
    const run = (frameClock) => toolRegistry.invoke("c64_test", {
      op: "run_scenario", program: { prgPath: prg, symbolsFile: lbl }, frameClock, maxFrames: 9, timeline: [{ frame: 4, assert: [{ memory: { at: "$02", type: "u8", equals: 0 } }] }],
    }, toolContext("vice", fakeMonitor()));
    assert.equal((await run({ label: "$080d", counter: "lives" })).structuredContent.data.passed, true);
    assert.match((await run({ rasterLine: 1, counter: "lives" })).content[0].text, /counter needs a label clock/);
    assert.match((await run({ label: "frame_tick", counter: "nope" })).content[0].text, /frameClock\.counter: "nope" is not in the program's label file/);
  });
});

test("c64_test run_scenario returns passed, mode, framesRun, failed and captures; steps only with verbose", async () => {
  await withFiles(async ({ prg, lbl }) => {
    const args = {
      op: "run_scenario",
      program: { prgPath: prg, symbolsFile: lbl },
      frameClock: { label: "frame_tick" },
      maxFrames: 50,
      timeline: [{ frame: 4, assert: [{ memory: { at: "lives", type: "u8", equals: 3 } }] }],
    };
    const result = await toolRegistry.invoke("c64_test", args, toolContext("vice", fakeMonitor()));
    assert.equal(result.isError, undefined);
    const data = result.structuredContent.data;
    assert.deepEqual(Object.keys(data).sort(), ["captures", "failed", "framesRun", "mode", "passed"]);
    assert.deepEqual(data.failed, [{ frame: 4, kind: "memory", step: 0, at: "lives ($1000)", expected: { equals: 3 }, observed: 0 }]);
    assert.equal(data.mode, "exact");
    assert.equal(data.framesRun, 5);
    const verbose = await toolRegistry.invoke("c64_test", { ...args, verbose: true }, toolContext("vice", fakeMonitor()));
    assert.equal(verbose.structuredContent.data.steps.length, 1);
  });
});

test("c64_test run_scenario reads a scenario file and reports its defects with their path", async () => {
  await withFiles(async ({ dir, prg, lbl }) => {
    const file = path.join(dir, "scenario.json");
    fs.writeFileSync(file, JSON.stringify([{ frame: 1, assert: [{ sprite: { index: 9 } }] }]));
    const base = { op: "run_scenario", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick" }, maxFrames: 10 };
    const bad = await toolRegistry.invoke("c64_test", { ...base, timelinePath: file }, toolContext("vice", fakeMonitor()));
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /timelinePath:\$\[0\]\.assert\[0\]\.sprite\.index/);
    const both = await toolRegistry.invoke("c64_test", { ...base, timelinePath: file, timeline: [] }, toolContext("vice", fakeMonitor()));
    assert.match(both.content[0].text, /exactly one of timeline and timelinePath/);
    const noLabel = await toolRegistry.invoke("c64_test", { ...base, frameClock: { label: "nmi" }, timeline: [{ frame: 1, capture: { name: "a" } }] }, toolContext("vice", fakeMonitor()));
    assert.match(noLabel.content[0].text, /"nmi" is not in the program's label file and not an address/);
  });
});

test("c64_test rejects u2 for every operation and c64u for record, before any device access", async () => {
  for (const [platform, op] of [["u2", "run_scenario"], ["u2", "replay"], ["u2", "record"], ["c64u", "record"]]) {
    const client = new Proxy({}, { get(_target, key) { if (key === "getAvailableBackends") return () => [platform]; throw new Error("unexpected client access"); } });
    await assert.rejects(
      () => toolRegistry.invoke("c64_test", { op }, { ...toolContext(platform, null), client }),
      (error) => new RegExp(`${op} runs on the vice`).test(error.message),
      `${platform} ${op}`,
    );
  }
});

// ------------------------------------------------------------------------------- test-hook resource and fixture

test("c64://gamedev/test-hook serves the fixture include unchanged, and the include fits the contract", async () => {
  const { readKnowledgeResource } = await import("../src/rag/knowledgeIndex.js");
  const { assemblyToPrgDetailed } = await import("../src/tools/translation/assembler.js");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const include = fs.readFileSync(path.join(root, "test/fixtures/gd2/testhook/testhook.asm"), "utf8");
  const resource = readKnowledgeResource("c64://gamedev/test-hook", root);
  assert.ok(resource.text.includes(`\`\`\`asm\n${include}\`\`\``), "the resource embeds the fixture byte for byte");
  assert.ok(include.trimEnd().split("\n").length <= 100, "at most 100 lines");
  const { symbols } = assemblyToPrgDetailed(`* = $c000\n${include}`);
  for (const label of ["th_frame", "th_mode", "th_tape", "th_halt", "th_joy", "th_poll"]) assert.ok(symbols.has(label), `${label} is exported`);
  assert.equal(symbols.get("th_mode") - symbols.get("th_frame"), 2);
  assert.equal(symbols.get("th_halt") - symbols.get("th_tape"), 2);
  assert.equal(symbols.get("th_joy") - symbols.get("th_halt"), 2);
});

// ------------------------------------------------------------------------------- input tape and recording

test("buildInputTape holds each state until the next change, splits runs above 255 frames and ends with a zero run", () => {
  const actions = new Map([[3, { joy2: 0xef, keys: [], captures: [] }], [300, { joy2: 0xff, joy1: 0xfe, keys: [], captures: [] }]]);
  const tape = [...buildInputTape(actions, 600)];
  assert.deepEqual(tape, [
    3, 0xff, 0xff,
    255, 0xef, 0xff, 42, 0xef, 0xff, // frames 3 to 299: 297 frames
    255, 0xff, 0xfe, 46, 0xff, 0xfe, // frames 300 to 600: 301 frames
    0, 0xff, 0xff,
  ]);
  assert.deepEqual([...buildInputTape(new Map(), 0)], [1, 0xff, 0xff, 0, 0xff, 0xff]);
});

test("directionsOfByte lists the lines pulled low", () => {
  assert.deepEqual(directionsOfByte(0xff), []);
  assert.deepEqual(directionsOfByte(0xee), ["up", "fire"]);
  assert.deepEqual(directionsOfByte(0xe0), ["up", "down", "left", "right", "fire"]);
});

/** A driver whose machine shows the port bytes in `ports[frame]` at the stop of that frame (the last entry holds on). */
function samplingDriver(ports, { hook = false } = {}) {
  const calls = [];
  let frame = -1;
  const at = () => ports[Math.min(frame, ports.length - 1)];
  return {
    calls,
    backend: "vice",
    modes: ["exact"],
    observer: {
      async readMemory(address) { calls.push(`mem ${address.toString(16)}`); return address === 0x10 ? Uint8Array.from(at()) : Uint8Array.from([frame & 0xff, frame >> 8]); },
      async readIo(address) { calls.push(`io ${address.toString(16)}`); return Uint8Array.from(at()); },
      async readScreenText() { return ""; },
      async frameHash() { return "ab".repeat(32); },
    },
    async start() {},
    async waitForFrame(next) { frame = next; },
    async applyJoystick(port, byte) { calls.push(`joy ${port} ${byte.toString(16)}`); },
    async typeKeys() {},
    async capture() { return ""; },
    async finish() { calls.push("finish"); },
  };
}

test("recordScenario records a change seen at stop N at frame N - 1, merges stops 0 and 1, and ends with the final state", async () => {
  // Port 2 shows fire from the stop of frame 4 until the stop of frame 7; port 1 shows up at the stop of frame 1.
  const ports = [[0xff, 0xff], [0xff, 0xfe], [0xff, 0xfe], [0xff, 0xfe], [0xef, 0xfe], [0xef, 0xfe], [0xef, 0xfe], [0xff, 0xfe], [0xff, 0xfe]];
  const driver = samplingDriver(ports);
  const result = await recordScenario(driver, { frames: 9 });
  assert.deepEqual(result.timeline, [
    { frame: 0, input: { joy1: ["up"] } },
    { frame: 3, input: { joy2: ["fire"] } },
    { frame: 6, input: { joy2: [] } },
    { frame: 8, assert: [{ frameHash: "ab".repeat(32) }] },
  ]);
  assert.equal(result.finalFrame, 8);
  assert.ok(driver.calls.every((call) => call.startsWith("io dc00") || call === "finish"), "without th_joy the CIA ports are read");
  assert.equal(driver.calls.at(-1), "finish");
  parseTimeline(result.timeline, 9);
});

test("recordScenario samples th_joy when the program has the hook, adds th_frame to the final state, and applies the stimulus after sampling", async () => {
  const driver = samplingDriver([[0xff, 0xff], [0xef, 0xff]]);
  const symbols = new Map([["th_joy", 0x10], ["th_frame", 0x20]]);
  const stimulus = parseTimeline([{ frame: 0, input: { joy2: ["fire"] } }, { frame: 5, input: { joy2: [] } }], 10);
  const result = await recordScenario(driver, { frames: 3, symbols, stimulus });
  assert.deepEqual(result.timeline[0], { frame: 0, input: { joy2: ["fire"] } });
  assert.deepEqual(result.timeline.at(-1), { frame: 2, assert: [{ memory: { at: "th_frame", type: "u16", equals: 2 } }, { frameHash: "ab".repeat(32) }] });
  assert.deepEqual(driver.calls.filter((call) => call.startsWith("joy")), ["joy 2 ef"], "only the stimulus before the last stop is applied");
  await assert.rejects(
    () => recordScenario(driver, { frames: 3, stimulus: parseTimeline([{ frame: 1, assert: [{ frameHash: "abcdabcd" }] }], 10) }),
    (error) => error instanceof ScenarioValidationError && error.path === "$.timeline[0]",
  );
});

test("recordScenario keeps the keys that the stimulus types", async () => {
  const typed = [];
  const driver = { ...samplingDriver([[0xff, 0xff], [0xff, 0xff], [0xff, 0xff], [0xef, 0xff]]), typeKeys: async (text) => { typed.push(text); } };
  const stimulus = parseTimeline([{ frame: 0, input: { key: "Y" } }, { frame: 2, input: { key: "A" } }, { frame: 2, input: { key: "B" } }], 10);
  const { timeline } = await recordScenario(driver, { frames: 5, stimulus });
  assert.deepEqual(typed, ["Y", "A", "B"]);
  assert.deepEqual(timeline.slice(0, -1), [
    { frame: 0, input: { key: "Y" } },
    { frame: 2, input: { key: "A", joy2: ["fire"] } },
    { frame: 2, input: { key: "B" } },
  ]);
  parseTimeline(timeline, 5);
});

test("c64_test record writes a timeline file that replay accepts", async () => {
  await withFiles(async ({ dir, prg, lbl }) => {
    const monitor = fakeMonitor();
    // The CIA port registers read fire pulled low from the third stop on (both ports in this fake).
    let stops = 0;
    const exit = monitor.exitMonitor;
    monitor.exitMonitor = async () => { await exit(); stops += 1; };
    monitor.memGetBank = async (start, end) => Buffer.alloc(end - start + 1, stops >= 3 ? 0xef : 0xff);
    const outputPath = path.join(dir, "out", "recorded.json");
    const args = { op: "record", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick", counter: "frame_tick" }, frames: 6, outputPath };
    const result = await toolRegistry.invoke("c64_test", args, toolContext("vice", monitor));
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const data = result.structuredContent.data;
    assert.deepEqual(Object.keys(data).sort(), ["finalFrame", "finalHash", "frames", "outputPath", "steps"]);
    const timeline = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.deepEqual(timeline[0], { frame: 1, input: { joy1: ["fire"], joy2: ["fire"] } });
    assert.equal(timeline.at(-1).frame, 5);
    const replay = await toolRegistry.invoke(
      "c64_test",
      { op: "replay", program: args.program, frameClock: args.frameClock, timelinePath: outputPath, maxFrames: 6 },
      toolContext("vice", fakeMonitor()),
    );
    assert.equal(replay.isError, undefined, JSON.stringify(replay.content));
    // The fake picture is one constant colour in both runs, so the recorded final hash matches.
    assert.equal(replay.structuredContent.data.passed, true, JSON.stringify(replay.structuredContent.data.failed));
    assert.equal(replay.structuredContent.data.mode, "exact");
    const again = await toolRegistry.invoke("c64_test", args, toolContext("vice", fakeMonitor()));
    assert.equal(again.isError, true);
    assert.match(again.content[0].text, /exists; pass overwrite: true/);
    assert.deepEqual(JSON.parse(fs.readFileSync(outputPath, "utf8")), timeline, "the existing file is untouched");
    const replaced = await toolRegistry.invoke("c64_test", { ...args, overwrite: true }, toolContext("vice", fakeMonitor()));
    assert.equal(replaced.isError, undefined, JSON.stringify(replaced.content));
    assert.deepEqual(fs.readdirSync(path.dirname(outputPath)), ["recorded.json"], "no temporary file is left");
    const bothSources = await toolRegistry.invoke("c64_test", { ...args, overwrite: true, timeline: [{ frame: 1, capture: { name: "x" } }] }, toolContext("vice", fakeMonitor()));
    assert.equal(bothSources.isError, true);
    assert.match(bothSources.content[0].text, /stimulus holds input steps only/);
  });
});

test("[A:TOOL-594f] c64_test record and fuzz accept the frame counter of run_scenario and still stop at every frame", async () => {
  await withFiles(async ({ dir, prg, lbl }) => {
    const program = { prgPath: prg, symbolsFile: lbl };
    const run = async (args) => {
      const monitor = fakeMonitor();
      const conditions = [];
      const set = monitor.checkpointSetCondition;
      monitor.checkpointSetCondition = async (...call) => { conditions.push(call[1]); return set?.(...call); };
      const result = await toolRegistry.invoke("c64_test", args, toolContext("vice", monitor));
      return { result, conditions, data: result.structuredContent?.data };
    };
    const counted = { label: "frame_tick", counter: "lives" };
    const record = (frameClock, name) => run({ op: "record", program, frameClock, frames: 6, outputPath: path.join(dir, name) });
    const [plain, same] = [await record({ label: "frame_tick" }, "a.json"), await record(counted, "b.json")];
    assert.equal(same.result.isError, undefined, JSON.stringify(same.result.content));
    assert.equal(fs.readFileSync(path.join(dir, "b.json"), "utf8"), fs.readFileSync(path.join(dir, "a.json"), "utf8"));
    assert.deepEqual([same.data.frames, same.conditions], [plain.data.frames, plain.conditions]);
    const fuzz = { op: "fuzz", program, seed: 5, runs: 2, framesPerRun: 6, stateHash: [{ at: "$C000", length: 1 }], softlockFrames: 5, outputDir: path.join(dir, "fuzz") };
    const [first, second] = [await run({ ...fuzz, frameClock: { label: "frame_tick" } }), await run({ ...fuzz, frameClock: counted })];
    assert.equal(second.result.isError, undefined, JSON.stringify(second.result.content));
    assert.deepEqual([second.data, second.conditions], [first.data, first.conditions]);
    for (const args of [{ ...fuzz }, { op: "record", program, frames: 6, outputPath: path.join(dir, "c.json") }]) {
      assert.match((await run({ ...args, frameClock: { label: "frame_tick", counter: "nope" } })).result.content[0].text, /"nope" is not in the program's label file/);
      assert.match((await run({ ...args, frameClock: { rasterLine: 1, counter: "lives" } })).result.content[0].text, /counter needs a label clock/);
    }
  });
});

// ------------------------------------------------------------------------------- fuzz on the VICE driver

const fuzzDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzzfake-"));
const fuzzBase = (outputDir, extra = {}) => ({
  seed: 3, runs: 1, framesPerRun: 4, policy: "random", stateHash: [{ at: "$C000", length: 1 }], softlockFrames: 40, outputDir, ...extra,
});
const fuzzDriverOptions = (monitor, extra = {}) => ({
  source: { kind: "prg", bytes: stubPrg },
  clock: { kind: "address", address: 0x080d, label: "frame_tick" },
  bootToBasic: async () => { monitor.log.push("boot"); return { promptOk: true }; },
  captureDirectory: async () => os.tmpdir(),
  ...extra,
});

test("fuzz on the VICE driver: coverage comes from the CPU history, grouped by label", async () => {
  const dir = fuzzDir();
  try {
    const monitor = fakeMonitor({ history: [0x0810, 0x0812, 0x0830] });
    const result = await runFuzz(fuzzBase(dir, {
      framesPerRun: 9, coverageEvery: 4, coverageSamples: 3,
      createDriver: () => new ViceScenarioDriver(monitor, fuzzDriverOptions(monitor)),
      symbols: new Map([["main", 0x0810], ["edge", 0x0830], ["never", 0x0850]]), codeRange: { start: 0x0801, end: 0x08ff },
    }));
    assert.equal(result.survived, 1);
    assert.equal(result.coverage.sampledInstructions, 9);
    assert.deepEqual(result.coverage.covered, [{ symbol: "main", addresses: 2 }, { symbol: "edge", addresses: 1 }]);
    assert.deepEqual(result.coverage.uncovered, ["never"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("fuzz on the VICE driver: a frame clock that is not reached is a crash that names no cause unless the opcode is a JAM", async () => {
  const cases = [
    { opcode: 0x02, verdict: "jam", note: /JAM opcode \$02/ },
    { opcode: 0xea, verdict: "running", note: /^frame clock not reached at PC=\$0900; cause unknown\.$/ },
  ];
  for (const { opcode, verdict, note } of cases) {
    const dir = fuzzDir();
    try {
      const monitor = fakeMonitor({ silent: true, opcode });
      const result = await runFuzz(fuzzBase(dir, {
        createDriver: () => new ViceScenarioDriver(monitor, fuzzDriverOptions(monitor, { firstFrameTimeoutMs: 20 })),
      }));
      assert.equal(result.crashed, 1);
      const [crash] = result.crashes;
      assert.equal(crash.frame, 0);
      assert.equal(crash.verdict, verdict);
      assert.equal(crash.pc, "$0900");
      assert.match(crash.notes[0], note);
      assert.ok(!crash.notes.some((entry) => /already stopped/.test(entry)));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("fuzz on the VICE driver: a hard reset before every run gives every run the same RAM outside the program", async () => {
  const seen = { hard: [], soft: [] };
  for (const hardReset of [true, false]) {
    const dir = fuzzDir();
    try {
      const monitor = fakeMonitor();
      await runFuzz(fuzzBase(dir, {
        runs: 3,
        createDriver: () => {
          const driver = new ViceScenarioDriver(monitor, fuzzDriverOptions(monitor, { hardReset }));
          const read = driver.observer.readMemory;
          driver.observer.readMemory = async (address, length) => { const bytes = await read(address, length); if (address === 0xc000) seen[hardReset ? "hard" : "soft"].push(bytes[0]); return bytes; };
          return driver;
        },
      }));
      if (hardReset) assert.ok(monitor.log.indexOf("reset 1") >= 0 && monitor.log.indexOf("reset 1") < monitor.log.indexOf("boot"), "reset 1 comes before the boot");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  assert.deepEqual([...new Set(seen.hard)], [1], "hard reset: every run starts from a cleared RAM");
  assert.ok(new Set(seen.soft).size > 1 || !seen.soft.includes(1), "without it the count of earlier runs shows");
});

test("c64_test fuzz through the tool: a clean run, a cancelled call and a rejected policy", async () => {
  const dir = fuzzDir();
  try {
    const prg = path.join(dir, "g.prg");
    const lbl = path.join(dir, "g.lbl");
    fs.writeFileSync(prg, stubPrg);
    fs.writeFileSync(lbl, "al C:080d .frame_tick\nal C:1000 .lives\n");
    const args = {
      op: "fuzz", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick", counter: "frame_tick" }, seed: 5, runs: 2, framesPerRun: 6,
      stateHash: [{ at: "lives", length: 1 }], softlockFrames: 6, outputDir: path.join(dir, "out"),
    };
    const fuzzMonitor = fakeMonitor();
    const ok = await toolRegistry.invoke("c64_test", args, toolContext("vice", fuzzMonitor));
    assert.equal(ok.isError, undefined, JSON.stringify(ok.content));
    assert.equal(fuzzMonitor.log.filter((entry) => entry === "reset 1").length, 2, "the tool starts each of the 2 runs from a hard reset");
    assert.equal(ok.structuredContent.data.crashes.length, 0);
    const data = ok.structuredContent.data;
    assert.equal(data.runsCompleted, 2);
    assert.equal(data.cancelled, false);
    assert.equal(data.survived, 2);
    assert.equal(data.coverage.sampled, true);
    assert.equal(data.inputDigest.length, 16);

    // program.project runs the PRG and the labels of the last build.
    const project = path.join(dir, "project");
    fs.mkdirSync(path.join(project, "build"), { recursive: true });
    fs.writeFileSync(path.join(project, "c64project.json"), JSON.stringify({ name: "g", toolchain: { kind: "builtin" }, sources: ["g.asm"], entry: "g.asm", segments: [] }));
    fs.copyFileSync(prg, path.join(project, "build", "g.prg"));
    fs.copyFileSync(lbl, path.join(project, "build", "g.labels"));
    const projectMonitor = fakeMonitor();
    const built = await toolRegistry.invoke("c64_test", { ...args, program: { project } }, toolContext("vice", projectMonitor));
    assert.equal(built.isError, undefined, JSON.stringify(built.content));
    assert.deepEqual(projectMonitor.log, fuzzMonitor.log, "the same PRG and clock as with prgPath");
    const nothing = await toolRegistry.invoke("c64_test", { ...args, program: {} }, toolContext("vice", fakeMonitor()));
    assert.match(nothing.content[0].text, /program needs prgPath/);

    const controller = new AbortController();
    controller.abort();
    const cancelled = await toolRegistry.invoke("c64_test", args, toolContext("vice", fakeMonitor(), { signal: controller.signal }));
    assert.equal(cancelled.isError, undefined);
    assert.equal(cancelled.structuredContent.data.cancelled, true);
    assert.equal(cancelled.structuredContent.data.runsCompleted, 0);

    const script = await toolRegistry.invoke("c64_test", { ...args, policy: { script: [{ frames: 3, joy2: ["fire"] }] } }, toolContext("vice", fakeMonitor()));
    assert.equal(script.isError, true);
    assert.match(script.content[0].text, /script policy/);
    const big = await toolRegistry.invoke("c64_test", { ...args, runs: 1000, framesPerRun: 3000 }, toolContext("vice", fakeMonitor()));
    assert.match(big.content[0].text, /2000000/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("run_scenario hard-resets only when asked to, as the replay of a fuzz failure does", async () => {
  const dir = fuzzDir();
  try {
    const prg = path.join(dir, "g.prg");
    const lbl = path.join(dir, "g.lbl");
    fs.writeFileSync(prg, stubPrg);
    fs.writeFileSync(lbl, "al C:080d .frame_tick\n");
    const args = { op: "run_scenario", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick" }, maxFrames: 5, timeline: [{ frame: 1, capture: { name: "a" } }] };
    const soft = fakeMonitor();
    await toolRegistry.invoke("c64_test", args, toolContext("vice", soft));
    assert.ok(!soft.log.includes("reset 1"));
    const hard = fakeMonitor();
    await toolRegistry.invoke("c64_test", { ...args, hardReset: true }, toolContext("vice", hard));
    assert.ok(hard.log.indexOf("reset 1") >= 0 && hard.log.indexOf("reset 1") < hard.log.indexOf("memSet 801 13"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("VICE driver: clicksMax is rejected before the machine is touched, with the path of the field", async () => {
  const monitor = fakeMonitor();
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "prg", bytes: stubPrg },
    clock: { kind: "address", address: 0x080d, label: "frame_tick" },
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => os.tmpdir(),
  });
  const steps = parseTimeline([{ frame: 1, assert: [{ audio: { active: true } }, { audio: { clicksMax: 0 } }] }], 10);
  await assert.rejects(() => runScenario(steps, driver, { maxFrames: 10 }), (error) => error.path === "$.timeline[0].assert[1].audio.clicksMax");
  assert.equal(monitor.log.includes("boot"), false);
});
