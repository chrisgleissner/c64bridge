// Roadmap T11: frame-budget attribution from the CPU history (unit tests without VICE, and a real VICE run).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { FrameProfileError, FrameProfiler, entryJitter, resolveRoutines } from "../src/testing/frameProfile.js";
import { profileFrames } from "../src/testing/frameProfileVice.js";
import { parseCpuHistory } from "../src/vice/viceClient.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");
const recorded = JSON.parse(fs.readFileSync(path.join(fixtureDir, "cpuhistory", "vice-3.10-cpuhistory.json"), "utf8"));

function recordedRegisters() {
  const body = Buffer.from(recorded.registersAvailable, "hex").subarray(12);
  const result = [];
  for (let offset = 2; offset < body.length; offset += body[offset] + 1) {
    const nameLength = body[offset + 3];
    result.push({ id: body[offset + 1], bits: body[offset + 2], size: Math.ceil(body[offset + 2] / 8), name: body.subarray(offset + 4, offset + 4 + nameLength).toString("latin1") });
  }
  return result;
}

const item = (pc, cycle) => ({ pc, cycle: BigInt(cycle) });

test("a response recorded from VICE 3.10 is attributed to a loop that never returns: 11 cycles per pass", () => {
  // Recorded program at $C000: LDA #$05 / STA $D020 / INX / JMP $C000 (2 + 4 + 2 + 3 cycles).
  const entries = parseCpuHistory(Buffer.from(recorded.cpuHistory, "hex"), recordedRegisters());
  assert.equal(entries.length, 12);
  const symbols = new Map([["loop", 0xc000]]);
  const profiler = new FrameProfiler(resolveRoutines([{ entry: "loop" }], symbols));
  // Three stops of the same recording: the baseline, then frames of one pass each.
  profiler.addStop(entries.slice(0, 4));
  profiler.addStop(entries.slice(0, 8));
  profiler.addStop(entries.slice(0, 12));
  const report = profiler.report();
  assert.equal(report.frames, 1);
  const [{ note, ...loop }] = report.routines;
  assert.deepEqual(loop, { name: "loop", range: { start: "$C000", end: "$C009" }, cycles: { min: 11, mean: 11, max: 11 }, calls: 1 });
  assert.match(note, /does not return.*per pass/);
  assert.deepEqual(report.frameCycles, { min: 11, mean: 11, max: 11 });
});

/** Program model: one frame is [main_tick 2][work entry 2][work body 1000][work_end 3][frame_tick 5]; a slow frame has no main_tick. */
function simulate(frames, { slow = [] } = {}) {
  const items = [];
  let cycle = 1_000;
  for (let frame = 0; frame < frames; frame += 1) {
    items.push(item(0xc200, cycle)); // frame clock instruction
    cycle += 5;
    if (!slow.includes(frame)) { items.push(item(0xc000, cycle)); cycle += 2; }
    items.push(item(0xc100, cycle)); // work
    cycle += 1001;
    items.push(item(0xc110, cycle)); // work_end
    cycle += 3;
    items.push(item(0xc300, cycle)); // filler
    cycle += 17_000 + (slow.includes(frame) ? 9_000 : 0);
  }
  return items;
}
const SYMBOLS = new Map([["work", 0xc100], ["work_end", 0xc110], ["main_tick", 0xc000], ["frame_tick", 0xc200], ["filler", 0xc300]]);

/** The history at stop k: everything before the k-th frame clock instruction, at most `depth` items. */
function stopHistory(items, stop, depth) {
  const clocks = items.map((entry, index) => (entry.pc === 0xc200 ? index : -1)).filter((index) => index >= 0);
  return items.slice(Math.max(0, clocks[stop] - depth), clocks[stop]);
}

test("a routine with an exit label reports elapsed cycles per frame", () => {
  const items = simulate(8, { slow: [4] });
  const profiler = new FrameProfiler(resolveRoutines([{ entry: "work", exit: "work_end" }], SYMBOLS), SYMBOLS.get("main_tick"));
  for (let stop = 1; stop <= 7; stop += 1) profiler.addStop(stopHistory(items, stop, 100));
  const report = profiler.report();
  // Stops 1..7 give baseline + 5 frames; the history before the first clock instruction is empty, so the baseline is stop 1.
  assert.ok(report.frames >= 5, `frames ${report.frames}`);
  assert.deepEqual(report.routines[0].cycles, { min: 1001, mean: 1001, max: 1001 });
  assert.equal(report.routines[0].calls, report.frames);
});

test("missed frames carry the frame number", () => {
  const items = simulate(9, { slow: [5] });
  const profiler = new FrameProfiler([], SYMBOLS.get("main_tick"));
  profiler.addStop(stopHistory(items, 1, 100)); // baseline: ends before clock instruction 1
  for (let stop = 2; stop <= 8; stop += 1) profiler.addStop(stopHistory(items, stop, 100));
  const report = profiler.report();
  // The baseline is the history before model clock 1, so profiler frame k is model frame k; model frame 5 has no main_tick.
  assert.deepEqual(report.missedFrames, [5]);
  assert.deepEqual(report.frameCycles, { min: 18_011, mean: 19_510.67, max: 27_009 });
});

test("a history that does not reach the previous stop marks the frames and leaves them out of the statistics", () => {
  const items = simulate(8);
  const profiler = new FrameProfiler(resolveRoutines([{ entry: "work", exit: "work_end" }], SYMBOLS));
  profiler.addStop(stopHistory(items, 1, 100));
  profiler.addStop(stopHistory(items, 2, 100));
  assert.equal(profiler.reaches(stopHistory(items, 3, 2)), false);
  assert.equal(profiler.addStop(stopHistory(items, 3, 2)), false);
  profiler.addStop(stopHistory(items, 4, 100));
  profiler.addStop(stopHistory(items, 5, 100));
  const report = profiler.report();
  // The third call is stop 2: frame 1 lacks the duration of its last instruction and frame 2 lacks its start.
  assert.deepEqual(report.truncatedFrames, [1, 2]);
});

test("a truncated frame is not reported as a missed frame", () => {
  const items = simulate(9, { slow: [5] });
  const profiler = new FrameProfiler([], SYMBOLS.get("main_tick"));
  profiler.addStop(stopHistory(items, 1, 100));
  for (const stop of [2, 3, 4, 5]) profiler.addStop(stopHistory(items, stop, 100));
  // History 6 is read with depth 2: frames 4 and 5 are truncated, and frame 5 (model frame 5) has no main_tick.
  profiler.addStop(stopHistory(items, 6, 2));
  profiler.addStop(stopHistory(items, 7, 100));
  profiler.addStop(stopHistory(items, 8, 100));
  const report = profiler.report();
  assert.deepEqual(report.truncatedFrames, [4, 5]);
  assert.deepEqual(report.missedFrames, []);
});

test("a truncated frame ends a call in progress: the cycles across the gap are not attributed", () => {
  const routines = [{ name: "r", start: 0xa0, exit: 0xb0 }];
  const profiler = new FrameProfiler(routines);
  profiler.addStop([item(1, 0)]);
  profiler.addStop([item(1, 0), item(0xa0, 10), item(2, 12), item(0x50, 20)]); // the call begins
  profiler.addStop([item(3, 1000), item(0x60, 1010)]); // gap: the history starts after the previous stop
  profiler.addStop([item(0x60, 1010), item(0xb0, 1100), item(4, 1102), item(0x70, 1110)]); // the exit, 1090 cycles after the entry
  profiler.addStop([item(0x70, 1110), item(5, 1200)]);
  const report = profiler.report();
  assert.deepEqual(report.truncatedFrames, [1, 2]);
  assert.equal(report.routines[0].calls, 0);
  assert.equal(report.routines[0].cycles, null);
});

test("the entry jitter is the spread of the stop position within a constant frame period", () => {
  assert.equal(entryJitter([0n, 100n, 200n, 300n]), 0);
  assert.equal(entryJitter([0n, 100n, 203n, 299n, 400n]), 5);
  assert.equal(entryJitter([0n, 100n]), 0);
});

test("resolveRoutines takes labels and addresses, needs no label behind the routine, and names unknown labels", () => {
  assert.deepEqual(resolveRoutines([{ entry: "work" }, { entry: "$C000", exit: "0xC010" }, { entry: "$D000" }], SYMBOLS), [
    { name: "work", start: 0xc100 }, { name: "$C000", start: 0xc000, exit: 0xc010 }, { name: "$D000", start: 0xd000 },
  ]);
  assert.throws(() => resolveRoutines([{ entry: "work", exit: "$C100" }], SYMBOLS), /exit is the entry address/);
  assert.throws(() => resolveRoutines([{ entry: "nowhere" }], SYMBOLS), (error) => error instanceof FrameProfileError && /nowhere/.test(error.message));
});

/**
 * Report of one frame of a program given as [pc, stack pointer, cycles, bytes] per instruction. The rows of `frame` run
 * between two NOPs, so that the calls lie inside frame 1.
 */
function profileRows(rows, routine, { mainLoop, clock } = {}) {
  let cycle = 100;
  const items = [[0x1000, 0xf0, 2, [0xea]], ...rows, [0x1001, 0xf0, 2, [0xea]], [0x1002, 0xf0, 2, [0xea]], [0x1003, 0xf0, 2, [0xea]]].map(([pc, sp, cycles, bytes]) => {
    const entry = { pc, sp, cycle: BigInt(cycle), bytes };
    cycle += cycles;
    return entry;
  });
  const profiler = new FrameProfiler([routine], mainLoop, clock);
  profiler.addStop(items.slice(0, 1));
  for (const end of [items.length - 2, items.length - 1, items.length]) profiler.addStop(items.slice(0, end));
  return profiler.report().routines[0];
}
const jump = (target) => [0x4c, target & 0xff, target >> 8];
const WORK = { name: "work", start: 0xc012 };

test("[A:TOOL-638b] a routine without exit is counted to its own return: callees, interrupts, loops to its entry and pushed addresses do not end it", () => {
  const report = profileRows([
    [0xc00c, 0xf0, 6, [0x20, 0x12, 0xc0]], // JSR work
    [0xc012, 0xee, 2, [0xca]], [0xc013, 0xee, 3, [0xd0, 0xfd]], // DEX, BNE work
    [0xc012, 0xee, 2, [0xca]], [0xc013, 0xee, 2, [0xd0, 0xfd]],
    [0xc015, 0xee, 6, [0x20, 0x00, 0xc1]], [0xc100, 0xec, 6, [0x60]], // JSR and RTS of a callee
    [0xc018, 0xee, 9, [0xea]], [0xea31, 0xeb, 6, [0x40]], // an interrupt of 3 pushed bytes and its RTI
    [0xc019, 0xee, 3, [0x48]], [0xc01a, 0xed, 3, [0x48]], [0xc01b, 0xec, 6, [0x60]], // PHA, PHA, RTS as a jump
    [0xc040, 0xee, 13, [0x60]], // the return; an interrupt is taken behind it
    [0xea31, 0xed, 6, [0x40]],
  ], WORK);
  assert.deepEqual(report, { name: "work", range: { start: "$C012", end: "$C041" }, cycles: { min: 61, mean: 61, max: 61 }, calls: 1 });
});

test("a routine without exit may end with a JMP to another routine, and an interrupt handler with RTI", () => {
  const tail = profileRows([[0xc012, 0xee, 2, [0xca]], [0xc013, 0xee, 3, jump(0xc200)], [0xc200, 0xee, 6, [0x60]]], WORK);
  assert.deepEqual([tail.cycles.max, tail.calls, tail.range.end, tail.note], [11, 1, "$C201", undefined]);
  const handler = profileRows([[0xc012, 0xfd, 6, [0xee, 0x20, 0xd0]], [0xc015, 0xfd, 6, [0x40]]], WORK);
  assert.deepEqual([handler.cycles.max, handler.calls, handler.range.end], [12, 1, "$C016"], "the stack pointer wraps from $FD to $00");
});

test("[A:TOOL-639b] a program part that jumps back to the main loop is counted up to that jump", () => {
  const pass = [[0xc012, 0xf0, 2, [0xca]], [0xc013, 0xf0, 3, jump(0xc003)], [0xc003, 0xf0, 50, [0xea]]];
  const below = profileRows([...pass, ...pass], WORK);
  assert.deepEqual([below.cycles.max, below.calls, below.range.end], [10, 2, "$C016"]);
  assert.match(below.note, /does not return.*per pass/);
  const behind = [[0xc012, 0xf0, 2, [0xca]], [0xc013, 0xf0, 5, [0x6c, 0x00, 0x03]], [0xc900, 0xf0, 50, [0xea]]];
  for (const outside of [{ mainLoop: 0xc900 }, { clock: 0xc900 }]) assert.deepEqual(profileRows([...behind, ...behind], WORK, outside).cycles.max, 14);
});

test("[A:TOOL-638c] an exit that is not reached is named, and the cycles up to the return are given instead", () => {
  const call = [[0xc012, 0xee, 2, [0xca]], [0xc013, 0xee, 6, [0x60]]];
  const report = profileRows([...call, ...call], { ...WORK, exit: 0xc014 });
  assert.deepEqual([report.cycles.max, report.calls, report.range.end], [16, 2, "$C014"]);
  assert.match(report.note, /exit \$C014 was not reached after the entry.*omit exit.*up to the return/);

  // One call returns early, the next one reaches the exit: the first is not counted into the second.
  const early = profileRows([...call, [0xc012, 0xee, 2, [0xca]], [0xc013, 0xee, 3, [0xd0, 0x02]], [0xc017, 0xee, 6, [0x60]]], { ...WORK, exit: 0xc017 });
  assert.deepEqual([early.cycles.max, early.calls], [5, 1]);
  assert.match(early.note, /1 more call\(s\) ended before the exit \$C017/);

  // An exit behind the call in the caller is reached after the return.
  const caller = profileRows([...call, [0xc00f, 0xf0, 2, [0xea]]], { ...WORK, exit: 0xc00f });
  assert.deepEqual([caller.cycles.max, caller.calls, caller.note], [8, 1, undefined]);
});

test("a routine that did not run or did not end says so", () => {
  const absent = profileRows([], WORK);
  assert.deepEqual([absent.cycles, absent.calls], [null, 0]);
  assert.match(absent.note, /\$C012 was not executed/);
  const open = profileRows([[0xc012, 0xee, 2, [0xca]]], WORK);
  assert.deepEqual([open.cycles, open.range], [null, { start: "$C012" }]);
  assert.match(open.note, /did not return.*give the address of its last instruction as exit/);
  assert.match(profileRows([[0xc012, 0xee, 2, [0xca]]], { ...WORK, exit: 0xc020 }).note, /exit \$C020 was not reached.*did not return/);
});

/** A monitor that replays the simulated program: every exitMonitor runs to the next frame clock instruction. */
function fakeMonitor(items, { depth = 16384, resources = { MonitorChisLines: 8192 }, history = true } = {}) {
  let handler = () => {};
  let stop = -1;
  let checkpoint = 0;
  const calls = [];
  return {
    calls,
    cpuRunning: false,
    setUnsolicitedHandler: (next) => { handler = next; },
    decodeCheckpoint: () => ({ id: checkpoint, hit: true }),
    async checkpointCreate() { checkpoint = 7; return { id: 7 }; },
    async checkpointDelete(id) { calls.push(`delete ${id}`); },
    async checkpointSetCondition() {},
    async exitMonitor() { stop += 1; setImmediate(() => { handler(0x11, Buffer.alloc(0)); handler(0x62, Buffer.alloc(0)); }); },
    async resourceGet(name) { return { type: "int", value: resources[name] }; },
    async resourceSet(name, value) { calls.push(`set ${name} ${value}`); resources[name] = value; },
    async registersAvailable() { return []; },
    async cpuHistoryGet(count) {
      if (!history) throw new Error("BM error 0x83 (unknown command)");
      return stopHistory(items, stop + 1, Math.min(count, depth)).map((entry) => ({ ...entry, a: 0, x: 0, y: 0, sp: 0, flags: 0, bytes: [] }));
    },
  };
}

test("profileFrames stops at the clock N + 2 times, raises the history depth for the run and restores it", async () => {
  const items = simulate(14, { slow: [6] });
  const monitor = fakeMonitor(items);
  const report = await profileFrames(monitor, {
    clock: { kind: "address", address: 0xc200, label: "frame_tick" },
    frames: 10,
    routines: resolveRoutines([{ entry: "work", exit: "work_end" }], SYMBOLS),
    mainLoop: 0xc000,
  });
  assert.equal(report.frames, 10);
  assert.deepEqual(report.routines[0].range, { start: "$C100", end: "$C110" });
  assert.deepEqual(report.routines[0].cycles, { min: 1001, mean: 1001, max: 1001 });
  assert.equal(report.missedFrames.length, 1);
  assert.deepEqual(report.truncatedFrames, []);
  assert.deepEqual(monitor.calls.filter((call) => call.startsWith("set")), ["set MonitorChisLines 200000", "set MonitorChisLines 8192"]);
});

test("profile_frame resolves entry, exit and mainLoop as the other debug operations do: label+offset works", async () => {
  setViceSymbols([...SYMBOLS]);
  try {
    const ctx = { client: { viceExclusiveMonitor: (run) => run(fakeMonitor(simulate(14))) }, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
    const profile = (extra) => toolRegistry.invoke("c64_debug", { op: "profile_frame", frameClock: { label: "frame_tick" }, frames: 10, ...extra }, ctx);
    const result = await profile({ routines: [{ entry: "work", exit: "work+$10" }], mainLoop: "main_tick+0" });
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.deepEqual(result.structuredContent.data.routines[0].range, { start: "$C100", end: "$C110" });
    const unknown = await profile({ routines: [{ entry: "wrok" }] });
    assert.equal(unknown.metadata.error.path, "$.routines[0].entry");
  } finally { clearViceSymbols(); }
});

test("profileFrames names the VICE version requirement when command 0x86 is unknown", async () => {
  const monitor = fakeMonitor(simulate(6), { history: false });
  await assert.rejects(
    profileFrames(monitor, { clock: { kind: "address", address: 0xc200, label: "frame_tick" }, frames: 2, routines: [] }),
    /VICE 3\.10/,
  );
  assert.ok(monitor.calls.includes("set MonitorChisLines 8192"), "the history depth is restored after the failure");
});

test("profileFrames runs the cleanup of the driver when restoring the history depth fails", async () => {
  const monitor = fakeMonitor(simulate(8));
  const set = monitor.resourceSet;
  monitor.resourceSet = async (name, value) => { if (value === 8192) throw new Error("restore failed"); return set(name, value); };
  await assert.rejects(
    profileFrames(monitor, { clock: { kind: "address", address: 0xc200, label: "frame_tick" }, frames: 2, routines: [] }),
    /restore failed/,
  );
  assert.ok(monitor.calls.includes("delete 7"), "the frame clock checkpoint is deleted");
});

test("the frame profile fixture assembles with the built-in assembler: work spans 1001 cycles", () => {
  const source = fs.readFileSync(path.join(fixtureDir, "frameprofile", "frameprofile.asm"), "utf8");
  const { prg, symbols } = assemblyToPrgDetailed(source);
  assert.equal(prg[0] | (prg[1] << 8), 0xc000);
  assert.ok(symbols.has("frame_tick") && symbols.has("main_tick") && symbols.has("work_end"));
  // LDX #imm (2 bytes) + DEX + BNE (2 bytes): the range from work to work_end is 5 bytes.
  assert.equal(symbols.get("work_end") - symbols.get("work"), 5);
});

test("real VICE: work is reported within 2 cycles of 1001 and the slow frames are flagged", { skip: !realVice }, async () => {
  const source = fs.readFileSync(path.join(fixtureDir, "frameprofile", "frameprofile.asm"), "utf8");
  await realViceSession({ port: 6522, display: ":122" }, async (call) => {
    await call("c64_program", { op: "upload_run_asm", program: source });
    const profile = await call("c64_debug", {
      op: "profile_frame", frameClock: { label: "frame_tick" }, frames: 140, mainLoop: "main_tick",
      routines: [{ entry: "work", exit: "work_end" }],
    });
    console.log("profile_frame:", JSON.stringify(profile));
    assert.equal(profile.source, "cpu-history");
    assert.equal(profile.frames, 140);
    const work = profile.routines[0];
    assert.ok(Math.abs(work.cycles.min - 1001) <= 2, `min ${work.cycles.min}`);
    // `work` runs once in every frame but the missed ones; two or three of these fall into 140 frames.
    assert.ok(Math.abs(work.calls + profile.missedFrames.length - 140) <= 1, `calls ${work.calls}, missed ${profile.missedFrames}`);
    // Every 64th pass runs `slow` and the main loop misses one frame tick.
    assert.ok(profile.missedFrames.length >= 2, JSON.stringify(profile.missedFrames));
    for (let i = 1; i < profile.missedFrames.length; i += 1) assert.equal(profile.missedFrames[i] - profile.missedFrames[i - 1], 65, "slow every 64 passes plus the missed tick");
    assert.deepEqual(profile.truncatedFrames, []);
  });
});
