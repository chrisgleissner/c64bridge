import test from "#test/runner";
import assert from "#test/assert";
import { recordTrace, describeTrace } from "../src/debugger/trace.js";
import { runTrial } from "../src/debugger/trial.js";
import { debugModuleGroup } from "../src/tools/debug.js";
import { clearViceSymbols, setProgramImage, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { fakeVice, REGISTERS } from "./helpers/fakeViceCpu.mjs";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const GAME = `*=$c000
start: lda #3
 sta lives
loop: jsr clear
 lda lives
 jmp loop
clear: ldx #8
 lda #0
fill: sta buffer,x
 dex
 bpl fill
 rts
buffer: .fill 8,1
lives: .byte 0`;

const trace = async (vice, options) => {
  const full = { access: "store", frames: 2, maxHits: 200, ...options };
  const record = await recordTrace(vice.client, vice.control, REGISTERS, vice.symbols, full);
  return { record, report: describeTrace(record, full, vice.symbols) };
};
const trial = (vice, options = {}) => runTrial(vice.client, vice.control, REGISTERS, vice.symbols, { registers: new Map(), writes: [], frames: 5, keep: false, ...options });

test("a trace and a trial never read the history while its newest entry is in the last slot, where VICE hangs", async () => {
  for (let ahead = 1; ahead <= 120; ahead += 7) {
    const traced = fakeVice(GAME);
    traced.ring.stored = 50_700 - ahead;
    const lives = traced.names.get("lives");
    const { record } = await trace(traced, { start: lives - 8, end: lives, frames: 3 });
    assert.equal(record.ended, "hits", `the last slot is ${ahead} instructions ahead`);
    assert.equal(traced.ring.lines, 8192, "the history depth is put back");
  }
  // A long trace with few hits passes the end of a buffer of the default size several times.
  const long = fakeVice(GAME);
  await trace(long, { start: 0x4000, end: 0x4000, frames: 120 });
  const sizes = long.client.calls.filter((call) => call.startsWith("MonitorChisLines="));
  assert.deepEqual([sizes[0], sizes.at(-1)], ["MonitorChisLines=200000", "MonitorChisLines=8192"]);
  assert.ok(sizes.includes("MonitorChisLines=200001"), "the history is emptied again during a long trace");
  const tried = fakeVice(GAME, { idle: true });
  tried.ring.stored = 50_699;
  assert.equal((await trial(tried, { address: tried.names.get("clear") })).outcome, "returned");
  assert.equal(tried.ring.lines, 8192);
});

test("a trace names every writer with value and caller, removes its checkpoint and stops at maxHits", async () => {
  const vice = fakeVice(GAME);
  const lives = vice.names.get("lives");
  const { record, report } = await trace(vice, { start: lives, end: lives, maxHits: 5 });
  assert.equal(record.hits.length, 5);
  assert.match(report.by[0], /^4x STA buffer,X at fill .*; value \$00; via JSR clear at loop/);
  assert.match(report.by[1], /^1x STA lives at start\+2 .*; value \$03;/);
  assert.match(report.first, /^STA lives at start\+2=\$03, STA buffer,X at fill=\$00/);
  assert.match(report.note, /Ended at maxHits=5/);
  assert.equal(vice.checkpoints.size, 0);
  assert.equal(vice.kept, undefined, "the CPU goes on");
});

test("loads, executions and pointer accesses are described as well", async () => {
  const vice = fakeVice(GAME);
  const lives = vice.names.get("lives");
  assert.match((await trace(vice, { start: lives, end: lives, access: "load", maxHits: 2 })).report.by[0], /^2x LDA lives at loop\+3 .*; value \$00;/);
  const clear = vice.names.get("clear");
  assert.match((await trace(vice, { start: clear, end: clear, access: "execute", maxHits: 3 })).report.by[0], /^3x LDX #\$08 at clear .*; via JSR clear at loop/);
  const pointer = fakeVice("*=$c000\nstart: lda #0\n sta $fb\n lda #4\n sta $fc\n ldy #5\nl: lda ($fb),y\n sta ($fb),y\n inc $0405\n jmp l");
  const { report } = await trace(pointer, { start: 0x0400, end: 0x04ff, access: "access", maxHits: 6 });
  assert.ok(report.by.some((line) => /STA \(\$FB\),Y at l\+2 .*; to \$0405; value/.test(line)), report.by.join("\n"));
  assert.ok(report.by.some((line) => /INC \$0405 at l\+4 .*; value \$01 \$02/.test(line)), report.by.join("\n"));
});

test("a trace from the program's entry loads the program again, so it sees the start", async () => {
  const vice = fakeVice(GAME, { idle: true });
  vice.mem[vice.names.get("start")] = 0;
  const lives = vice.names.get("lives");
  const { report } = await trace(vice, { start: lives, end: lives, entry: 0xc000, image: vice.image, maxHits: 1 });
  assert.match(report.by[0], /STA lives at start\+2/);
});

test("a stop that the trace did not cause ends it and leaves the CPU stopped; a bad condition removes the checkpoint", async () => {
  const jam = fakeVice("*=$c000\nstart: nop\n .byte $02");
  const { record, report } = await trace(jam, { start: 0x0400, end: 0x0400 });
  assert.equal(record.ended, "stopped");
  assert.equal(jam.kept.jammed, true);
  assert.match(report.note, /Ended early.* No stores to \$0400/);
  const vice = fakeVice(GAME);
  await assert.rejects(trace(vice, { start: 0x0400, end: 0x0400, condition: "bad" }), /0x22 failed/);
  assert.equal(vice.checkpoints.size, 0);
});

test("a routine is called, its result and changes are reported, and everything is restored", async () => {
  const vice = fakeVice(GAME, { idle: true });
  const before = Uint8Array.from(vice.mem);
  const lives = vice.names.get("lives");
  const report = await trial(vice, { address: vice.names.get("clear"), registers: new Map([["A", 7], ["P", 0x21]]), writes: [{ address: lives, bytes: Uint8Array.of(9) }] });
  assert.equal(report.outcome, "returned");
  assert.equal(report.returned, true);
  // LDX, LDA; 9 x STA abs,X (5) + DEX (2) + BPL (3), the last BPL 2; RTS 6.
  assert.equal(report.cycles, 2 + 2 + 9 * 10 - 1 + 6);
  assert.deepEqual(report.writes, ["STA buffer,X at fill: 9x to buffer $C019-$C021, value $00"]);
  assert.equal(report.changed, undefined, "the stores already say it");
  assert.ok(report.faults.some((fault) => /writes up to buffer\+8, but lives/.test(fault)));
  assert.deepEqual(vice.mem.subarray(0x200), before.subarray(0x200));
  assert.equal(vice.cpu.pc, 0x0810);
  assert.equal(vice.cpu.sp, 0xf6);
  assert.equal(vice.checkpoints.size, 0);
});

test("keep leaves the changes; a trial of the entry starts from the loaded bytes", async () => {
  const vice = fakeVice("*=$c000\nstart: inc count\n lda #6\n sta $d020\n sta $01\n sta $d850\n rts\ncount: .byte 4", { idle: true });
  vice.mem[vice.names.get("count")] = 99;
  const restored = await trial(vice, { address: 0xc000, image: vice.image });
  assert.equal(restored.returned, true);
  assert.equal(vice.mem[0xd020], 0, "VIC register restored");
  assert.equal(vice.mem[0xd850], 0, "colour RAM restored");
  assert.equal(vice.mem[1], 0x37);
  assert.equal(vice.mem[vice.names.get("count")], 99);
  const kept = await trial(vice, { address: 0xc000, image: vice.image, keep: true });
  assert.equal(kept.state, "The changes stay.");
  assert.equal(vice.mem[vice.names.get("count")], 5);
  assert.equal(vice.mem[0xd020], 6);
});

test("a crash is reported with its cause: BRK after a missing RTS, and a JAM", async () => {
  const vice = fakeVice("*=$c000\nstart: jsr draw\n rts\ndraw: inc $0400\n lda #5\n sta $d020\ntable: .byte 0", { idle: true });
  const crash = await trial(vice, { address: 0xc000 });
  assert.equal(crash.outcome, "crashed: BRK executed");
  assert.match(crash.faults[0], /ran straight on from STA \$D020 at draw\+5 .*an RTS or JMP is missing/);
  assert.match(crash.last[crash.last.length - 1], /^table .*BRK/);
  const jam = await trial(fakeVice("*=$c000\nstart: nop\n .byte $02", { idle: true }), { address: 0xc000 });
  assert.equal(jam.outcome, "crashed: JAM opcode executed");
});

test("[A:TOOL-970] a trial ends where the program ends, so its idle time does not hide its work", async () => {
  const work = "*=$c000\nstart: ldx #0\nl: lda #7\n sta $3000,x\n inx\n bne l\n";
  const halted = fakeVice(`${work}halt: jmp halt`, { idle: true });
  const lines = halted.client.calls;
  const report = await trial(halted, { address: 0xc000, frames: 50 });
  assert.match(report.outcome, /^ended: it jumps to itself at halt/);
  assert.deepEqual(report.writes, ["STA $3000,X at l+2: 256x to $3000-$30FF, value $07"]);
  assert.equal(report.loop, undefined);
  assert.ok(halted.cpu.cycles < 30_000, "one frame, not fifty");
  assert.deepEqual(lines.filter((call) => call.includes("=")), ["MonitorChisLines=200000", "MonitorChisLines=8192"], "the history depth is put back");
  assert.equal(halted.checkpoints.size, 0);

  const waiting = await trial(fakeVice(`${work}w: lda flag\n beq w\nflag: .byte 0`, { idle: true }), { address: 0xc000, frames: 50 });
  assert.match(waiting.outcome, /^ended: it waits at w .* for flag .*, which nothing changes/);
  assert.match(waiting.writes[0], /256x to \$3000-\$30FF/);
  const key = fakeVice(`${work}w: lda $dc01\n cmp #$ff\n beq w`, { idle: true, memory: { 0xdc01: [0xff] } });
  assert.match((await trial(key, { address: 0xc000, frames: 50 })).outcome, /^ended: it waits at w .* for \$DC01/);
  assert.ok(key.cpu.cycles < 140_000);

  const raster = fakeVice("*=$c000\nstart: cmp $d012\n bne start\n inc $0400\n ldx #40\nd: dex\n bne d\n jmp start", { idle: true });
  // The raster line changes with the time, so the wait ends once per frame.
  raster.live(0xd012, () => Math.floor(raster.cpu.cycles / 63) % 256);
  assert.match((await trial(raster, { address: 0xc000, frames: 8 })).outcome, /^still running/, "it works between two waits");
});

test("a trial longer than the history says that its beginning is missing", async () => {
  const source = "*=$c000\nstart: lda #1\n sta $3000\nl: inx\n iny\n jmp l";
  const long = await trial(fakeVice(source, { idle: true }), { address: 0xc000, frames: 12 });
  assert.match(long.notes.join(" "), /holds only the last \d+\.\d frames of the trial; fewer frames show/);
  const short = await trial(fakeVice(source, { idle: true }), { address: 0xc000, frames: 1 });
  assert.equal(short.notes, undefined);
  assert.match(short.writes[0], /\$3000=/);
});

test("[A:TOOL-970] a main loop of JMP * goes on when the program has an interrupt handler of its own", async () => {
  const vice = fakeVice("*=$c000\nstart: lda #0\n sta $0314\n cli\nhalt: jmp halt", { idle: true });
  assert.match((await trial(vice, { address: 0xc000, frames: 4 })).outcome, /^still running after [4-6]/);
  assert.equal(vice.checkpoints.size, 0);
});

test("without an address the program runs on for the frames; many changes are cut", async () => {
  const vice = fakeVice("*=$c000\nstart: ldx #0\nl: inc $3000,x\n inx\n inx\n jmp l");
  const report = await trial(vice, { frames: 2, registers: new Map([["X", 4]]) });
  assert.match(report.outcome, /^still running after [2-4]\.\d frames$/);
  assert.equal(report.returned, undefined);
  assert.match(report.writes[0], /^INC \$3000,X at l: \d+x to 128 addresses in \$3000-\$30FE, about \d+x each/);
  assert.match(report.loop, /INC \$3000,X/);
  assert.equal(vice.mem[0x3000], 0);
});

/** c64_debug against a client whose CPU is the fake one. */
function toolContext(vice) {
  return { ...context({
    async viceControlCpu(fn) { return fn(vice.client, vice.control); },
    async viceWaitForStop() { return { session: false, stopped: false }; },
  }, "vice") };
}
const invoke = async (vice, args) => {
  const result = await debugModuleGroup.invoke("c64_debug", args, toolContext(vice));
  return { error: result.isError ? result.content[0].text : undefined, data: result.structuredContent?.data };
};

test("the trace and try_run operations take labels, conditions, register text, bytes and instructions", async () => {
  const vice = fakeVice(GAME, { idle: true });
  setViceSymbols(vice.names.entries());
  setProgramImage(vice.image);
  try {
    const traced = await invoke(vice, { op: "trace", address: "buffer", length: 9, entry: "start", condition: "X > 1", maxHits: 3 });
    assert.equal(traced.data?.hits, 3, traced.error);
    assert.equal(traced.data.cpu, "running");
    vice.cpu.pc = 0x0810;
    vice.cpu.sp = 0xf6;
    const tried = await invoke(vice, { op: "try_run", address: "clear", regs: "a=$05, Y=3", set: { clear: "LDX #7", lives: "09", "fill+0": "STA buffer,X" } });
    assert.equal(tried.data.outcome, "returned");
    assert.equal(tried.data.faults, undefined, JSON.stringify(tried.data));
    assert.match(tried.data.regs, /Y=03/);
    assert.deepEqual(tried.data.patched, ["clear ($C00E): LDX #$08 (A2 08) -> A2 07", "lives ($C021): 00 -> 09", "fill ($C012): STA buffer,X (9D 19 C0) -> 9D 19 C0"]);
    // Two bytes over a three-byte instruction leave its last byte behind as an opcode.
    const short = await invoke(vice, { op: "try_run", address: "clear", set: { fill: "STA $FB,X" } });
    assert.match(short.data.patched[0], /^fill \(\$C012\): STA buffer,X \(9D 19 C0\) -> 95 FB; leaves 1 byte of the old instruction \(C0\) in place: fill it with NOP$/);
    assert.match((await invoke(vice, { op: "try_run", regs: "Q=1" })).error, /"Q=1" is not a register value/);
    assert.match((await invoke(vice, { op: "try_run", regs: "A=300" })).error, /must be a byte/);
    assert.match((await invoke(vice, { op: "try_run", set: { lives: true } })).error, /A patch is hex bytes/);
    assert.equal((await invoke(vice, { op: "try_run", address: "clear", set: { lives: 7 } })).data.returned, true);
    assert.match((await invoke(vice, { op: "trace", address: "$FFFF", length: 2 })).error, /beyond \$FFFF/);
    const frame = await invoke(vice, { op: "profile_frame", frames: 1 });
    assert.match(frame.data.perFrame, /^PAL 19656 cycles/);
    assert.ok(vice.client.calls.includes("MonitorChisLines=200000") && vice.client.calls.includes("MonitorChisLines=8192"), "the history depth is put back");
    assert.match((await invoke(vice, { op: "profile_frame", mainLoop: "loop" })).error, /need a frameClock/);
  } finally {
    clearViceSymbols();
  }
});

test("controlCpu runs to a checkpoint, times out, and keeps a foreign stop as a debugger stop (monitor protocol)", async () => {
  await withMocks("vice", async (client, vice) => {
    const seen = await client.viceControlCpu(async (monitor, cpu) => {
      const checkpoint = await monitor.checkpointCreate({ start: 0xc000, end: 0xc000, stopOnHit: true, enabled: true, temporary: false, operations: { execute: true, load: false, store: false } });
      const waiting = cpu.run(5_000);
      while (!vice.hitCheckpoint(checkpoint.id)) await new Promise((resolve) => setTimeout(resolve, 5));
      const hit = await waiting;
      const timeout = await cpu.run(20);
      await monitor.checkpointDelete(checkpoint.id);
      return { hit, timeout, id: checkpoint.id, wasStopped: cpu.wasStopped };
    });
    assert.deepEqual(seen.hit, { stopped: true, checkpointIds: [seen.id], jammed: false });
    assert.deepEqual(seen.timeout, { stopped: false, checkpointIds: [], jammed: false });
    assert.equal(seen.wasStopped, false);
    assert.equal(vice.running, true, "the CPU runs again");
    assert.equal((await client.viceWaitForStop(0)).stopped, false, "a hit inside is no debugger stop");

    await client.viceControlCpu(async (_monitor, cpu) => cpu.leaveStopped({ stopped: true, checkpointIds: [9], jammed: false }));
    assert.deepEqual((await client.viceWaitForStop(0)).checkpointIds, [9]);
    assert.equal(vice.running, false);
    assert.equal(await client.viceRunsHere(), true, "127.0.0.1 is this machine");
    await client.viceExitMonitor();
  });
});
