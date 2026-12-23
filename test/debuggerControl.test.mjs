import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

test("a trace and a trial of a routine while the program is at a JAM count their frames from the call", async () => {
  const atJam = async () => {
    const vice = fakeVice("*=$c000\nstart: nop\nhalted: .byte $02\nsub: lda #1\n sta $0401\n rts\nslow: ldy #100\nl: dex\n bne l\n dey\n bne l\n rts");
    await vice.control.run(5);
    assert.equal(vice.cpu.jammed, true);
    vice.cpu.cycles += 50 * 19656; // the clock runs on at the JAM
    return vice;
  };
  const vice = await atJam();
  const { record } = await trace(vice, { start: 0x0401, end: 0x0401, entry: vice.names.get("sub"), frames: 3 });
  assert.deepEqual([record.hits.length, record.unreturned, record.ended, record.stop?.jammed], [1, undefined, "stopped", true]);
  const jammed = await atJam();
  assert.equal((await trial(jammed, { address: jammed.names.get("sub") })).faults, undefined, "the JAM is where the program was");
  const slow = await trial(jammed, { address: jammed.names.get("slow"), frames: 10 });
  assert.equal(slow.outcome, "returned", JSON.stringify(slow));
  assert.ok(slow.cycles > 100_000 && slow.cycles < 150_000, `${slow.cycles}`);
});

test("a trace that runs out of time before its frames says so", async () => {
  const vice = fakeVice(GAME);
  const now = Date.now;
  let clock = now();
  Date.now = () => (clock += 400);
  try {
    const { record, report } = await trace(vice, { start: vice.names.get("fill"), end: vice.names.get("fill"), access: "execute", frames: 3 });
    assert.equal(record.ended, "time");
    assert.match(report.note, /^Ended after [\d.]+ of 3 frames, because the many hits took too long/);
  } finally {
    Date.now = now;
  }
});

test("a trace watches several places in one call and removes all of its checkpoints", async () => {
  const vice = fakeVice(GAME);
  const [clear, fill, loop] = ["clear", "fill", "loop"].map((name) => vice.names.get(name));
  const { record, report } = await trace(vice, { start: clear, end: clear, starts: [clear, loop, 0x4000], access: "execute", maxHits: 18 });
  assert.equal(record.hits.length, 12, "6 of 18 for each place");
  assert.equal(report.perFrame.length, 2);
  assert.match(report.perFrame.join("\n"), /clear \(/);
  assert.match(report.note, /Without a hit: \$4000\./);
  assert.equal(vice.checkpoints.size, 0);
  assert.equal(record.ended, "frames");
  assert.match(report.note, /Watched only for the first 6 hits: clear \(\$C00E\), loop/);
  const ranges = await trace(vice, { start: fill, end: fill + 1, starts: [fill, 0x4000], access: "store", maxHits: 3 });
  assert.match(ranges.report.watched, /^stores to fill \(\$....\)-\$...., \$4000-\$4001$/);
});

test("the hits per frame count only the frames in which a place was watched", async () => {
  const vice = fakeVice("*=$c000\nmain: lda $d012\n cmp #100\n bne main\n ldx #30\nmany: sta $3000\n dex\n bne many\nfew: sta $3100\n nop\n nop\nnext: lda $d012\n cmp #100\n beq next\n jmp main");
  vice.live(0xd012, () => Math.floor(vice.cpu.cycles / 63) % 312 & 0xff);
  const { report } = await trace(vice, { start: 0x3000, end: 0x3000, starts: [0x3000, 0x3100], frames: 12, maxHits: 14 });
  assert.equal(report.hits, 14);
  assert.match(report.perFrame.find((line) => line.includes("few")), /^1x line 10\d cycle/);
  assert.match(report.perFrame.find((line) => line.includes("many")), /^in all 7x /, "its share was used up in the first frame");
  assert.doesNotMatch(report.perFrame.join(), /0-/);
  // Two hits come in each frame, so the seven are used up in the fourth, while the other place is watched for seven.
  const twice = fakeVice("*=$c000\nmain: lda $d012\n cmp #100\n bne main\n sta $3000\nw: lda $d012\n cmp #150\n bne w\nagain: sta $3000\nfew: sta $3100\nnext: lda $d012\n cmp #150\n beq next\n jmp main");
  twice.live(0xd012, () => Math.floor(twice.cpu.cycles / 63) % 312 & 0xff);
  const pair = await trace(twice, { start: 0x3000, end: 0x3000, starts: [0x3000, 0x3100], frames: 12, maxHits: 14 });
  assert.deepEqual(pair.report.perFrame.map((line) => /^(\S+) line 1/.exec(line)?.[1]), ["1x", "1x", "1x"], pair.report.perFrame.join("\n"));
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

test("[A:TOOL-962d A:TOOL-962e] a trial runs between a save and a load of the whole machine, also when it is cancelled or fails", async () => {
  const vice = fakeVice(GAME, { idle: true });
  const clear = vice.names.get("clear");
  const before = Uint8Array.from(vice.mem);
  const { state } = await trial(vice, { address: clear });
  assert.deepEqual(vice.control.calls, ["save", "wake", "restore"]);
  assert.equal(state, "Restored: memory, registers, chips and drives.");
  assert.deepEqual(vice.mem, before, "every byte, with the stack, the port and the chips");
  assert.equal(vice.history.length, 0, "the history of the trial would be taken for the program's");

  const cancel = new AbortController();
  const endless = fakeVice("*=$c000\nstart: inc $0400\n jmp start", { idle: true });
  const { run } = endless.control;
  endless.control.run = async (ms) => { cancel.abort(new Error("cancelled")); return run(ms); };
  await assert.rejects(trial(endless, { address: 0xc000, signal: cancel.signal }), /cancelled/);
  assert.deepEqual([endless.mem[0x0400], endless.cpu.pc, endless.checkpoints.size, endless.control.calls.at(-1)], [0, 0x0810, 0, "restore"]);

  const failing = fakeVice(GAME, { idle: true });
  failing.control.run = async () => { failing.mem[0x4000] = 1; throw new Error("connection lost"); };
  await assert.rejects(trial(failing, { address: clear }), /connection lost/);
  assert.equal(failing.mem[0x4000], 0);
});

test("[A:TOOL-962e] a trial that cannot save the machine does not start, and one that cannot load it says that VICE has reset", async () => {
  const unsaved = fakeVice(GAME, { idle: true });
  unsaved.control.save = async () => { throw new Error("no space"); };
  await assert.rejects(trial(unsaved, { address: 0xc000 }), /could not save the machine.*\(no space\)\. With keep: true it runs without that/);
  assert.equal(unsaved.cpu.cycles, 1000, "nothing ran");
  assert.equal((await trial(unsaved, { address: unsaved.names.get("clear"), keep: true })).outcome, "returned");
  const unloaded = fakeVice(GAME, { idle: true });
  unloaded.control.restore = async () => { throw new Error("0x8f"); };
  await assert.rejects(trial(unloaded, { address: unloaded.names.get("clear") }), /has reset the machine \(0x8f\)\. Start the program again/);
});

test("a trace that calls a routine gives the interrupted program its registers back when the routine returns", async () => {
  const source = `*=$c000
main: ldx #$11
 ldy #$22
loop: cpx #$11
 bne bad
 cpy #$22
 bne bad
 jmp loop
bad: inc $0400
 jmp bad
sub: ldx #0
 ldy #0
 lda #7
 sta $3000
 sta $3001
 rts`;
  for (const maxHits of [200, 1]) {
    const vice = fakeVice(source);
    await vice.control.run(1);
    const { record } = await trace(vice, { start: 0x3000, end: 0x3001, entry: vice.names.get("sub"), maxHits, frames: 3 });
    assert.equal(record.hits.length, Math.min(2, maxHits));
    assert.equal(record.unreturned, undefined);
    await vice.control.run(20);
    assert.deepEqual([vice.mem[0x0400], vice.mem[0x3001], vice.cpu.sp, vice.checkpoints.size], [0, 7, 0xf6, 0], `maxHits ${maxHits}`);
  }
  // A routine that does not return in the frames given goes on, and the report says so.
  const vice = fakeVice("*=$c000\nmain: jmp main\nsub: inc $3000\n jmp sub");
  const { report } = await trace(vice, { start: 0x3000, end: 0x3000, entry: vice.names.get("sub"), maxHits: 1, frames: 1 });
  assert.match(report.note, /The called routine had not returned; the program goes on/);
  assert.equal(vice.checkpoints.size, 0);
});

test("the frames of a trial and a trace are those of the machine's video standard", async () => {
  const source = "*=$c000\nstart: inc $3000\n jmp start";
  for (const [standard, cycles] of [[1, 19_656], [2, 17_095], [3, 16_768], [4, 20_280]]) {
    const vice = fakeVice(source, { idle: true, standard });
    assert.match((await trial(vice, { address: 0xc000, frames: 3, keep: true })).outcome, /^still running after 3\.[01] frames/);
    assert.ok(Math.abs(vice.cpu.cycles - 1000 - 3 * cycles) < 1100, `${standard}: ${vice.cpu.cycles}`);
    const traced = fakeVice(source, { standard });
    const { record, report } = await trace(traced, { start: 0x4000, end: 0x4000, frames: 3 });
    assert.equal(record.frameCycles, cycles);
    assert.ok(report.frames >= 3 && report.frames <= 3.1, `${report.frames}`);
  }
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

test("[A:TOOL-962d] a trial and a trace of the entry start as after RUN, whatever state the program left", async () => {
  // The start with SYS has I=0, D=0 and all ROMs; the interrupt then finds no handler at $FFFE.
  const source = "*=$c000\nstart: php\n pla\n sta $3000\n lda $01\n sta $3001\n tsx\n stx $3002\n rts";
  const wreck = () => {
    const vice = fakeVice(source, { idle: true });
    vice.cpu.setStatus(0x0c);
    vice.cpu.sp = 0x20;
    vice.mem[1] = 0x35;
    return vice;
  };
  const tried = wreck();
  assert.equal((await trial(tried, { address: 0xc000, image: tried.image, keep: true })).outcome, "returned");
  assert.deepEqual([tried.mem[0x3000] & 0x0c, tried.mem[0x3001], tried.mem[0x3002]], [0, 0x37, 0xf6]);
  const traced = wreck();
  assert.equal((await trace(traced, { start: 0x3000, end: 0x3002, entry: 0xc000, image: traced.image })).record.hits.length, 3);
  assert.deepEqual([traced.mem[0x3000] & 0x0c, traced.mem[0x3001], traced.mem[0x3002]], [0, 0x37, 0xf6]);
  // Another routine is called from the state that the program is in, and given flags win.
  const routine = wreck();
  await trial(routine, { address: 0xc000, keep: true });
  assert.deepEqual([routine.mem[0x3000] & 0x0c, routine.mem[0x3001], routine.mem[0x3002]], [4, 0x35, 0x1e]);
  const given = wreck();
  await trial(given, { address: 0xc000, image: given.image, registers: new Map([["P", 0x24]]), keep: true });
  assert.equal(given.mem[0x3000] & 4, 4);
});

test("a trial of the BASIC line at the start of a program names the address of its SYS", async () => {
  const vice = fakeVice("*=$0801\nstartup: .byte $0c,$08,$0a,$00,$9e,$20,$32,$30,$36,$32,$00,$00,$00\nmain: lda #1\n sta $0400\n rts\n");
  const main = vice.names.get("main");
  const report = await trial(vice, { address: 0x0801 });
  assert.match(report.outcome, /^crashed/);
  assert.equal(main, 2062);
  assert.match(report.notes[0], /^startup \(\$0801\) holds a BASIC line, not machine code\. Its SYS starts the program at main \(\$080E\): call that address\.$/);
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

test("[A:TOOL-970c] a trial ends where the program ends, so its idle time does not hide its work", async () => {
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

test("[A:TOOL-970c] a wait for a disk drive, a timer or the clock goes on until the frames are over", async () => {
  const wait = async (source, chip, value) => {
    const vice = fakeVice(`*=$c000\nstart: ${source}\n rts`, { idle: true });
    vice.live(chip, () => value(vice.cpu.cycles - 1000));
    return trial(vice, { address: 0xc000, frames: 80 });
  };
  // The drive answers after 10 frames, the timer after 17, the clock after a second.
  assert.equal((await wait("bit $dd00\n bvc start", 0xdd00, (cycles) => (cycles > 196_560 ? 0x40 : 0))).outcome, "returned");
  assert.equal((await wait("lda $dd0d\n and #2\n beq start", 0xdd0d, (cycles) => (cycles > 334_152 ? 0x82 : 0))).outcome, "returned");
  assert.equal((await wait("lda $dc09\n cmp #1\n bne start", 0xdc09, (cycles) => (cycles > 985_248 ? 1 : 0))).outcome, "returned");
  assert.match((await wait("lda $dc09\n cmp #1\n bne start", 0xdc09, () => 0)).outcome, /^still running after 80\.\d frames/);
  // Mirrors of the keyboard port are the keyboard.
  assert.match((await wait("lda $dc11\n cmp #$ff\n beq start", 0xdc11, () => 0xff)).outcome, /^ended: it waits at start .* for \$DC11/);
});

test("a trial that ends during a KERNAL transfer names the call and the file", async () => {
  const during = async (returnTo, options = {}, pc = 0xed5a) => {
    const vice = fakeVice("*=$c000\nstart: jmp start", { memory: {
      0xed5a: [0xad, 0x00, 0xdd, 0x4c, 0x5a, 0xed], 0x01f7: [0x5a, 0xf5].map((byte, index) => (returnTo === undefined ? 0 : index ? returnTo >> 8 : returnTo & 0xff)),
      0xf4c2: [0x20], 0xf669: [0x20], 0xb7: [3], 0xba: [8], 0xbb: [0, 0x40], 0x4000: [0x41, 0x42, 0x31], ...options,
    } });
    vice.cpu.pc = pc;
    return (await trial(vice, { frames: 2 })).notes?.join(" ") ?? "";
  };
  assert.match(await during(0xf66b), /^The trial ended in the KERNAL during SAVE "AB1",8\. A disk drive needs about a second/);
  assert.match(await during(0xf4c4), /during LOAD "AB1",8\./);
  // Data on the stack that looks like an address in the serial routines.
  const busy = { 0x4000: [0xe6, 0x02, 0x4c, 0x00, 0x40] };
  assert.doesNotMatch(await during(0xed40, busy, 0x4000), /serial/);
  assert.match(await during(0xed40, { ...busy, 0xed3e: [0x20] }, 0x4000), /during a serial transfer\. /);
  assert.match(await during(undefined, { 0x4000: [1, 2, 3] }), /during a serial transfer\. /, "$BA is not the device of a program that calls LISTEN itself");
  assert.match(await during(undefined, { 0x4000: [0xa9, 9, 0x20, 0x0c, 0xed, 0x4c, 0x5a, 0xed], 0xed0c: [0x60] }, 0x4000), /during a serial transfer with device 9\./);
  assert.doesNotMatch(await during(0xf66b, { 0x01: [0x35] }), /KERNAL during/, "the program has RAM there");
});

test("a KERNAL that waits for an answer the drive has not given is no slow transfer", async () => {
  // $EDD6 after TALK: the KERNAL waits for the clock line without a limit. A drive that has something to send answers at once.
  const waiting = async (frames) => {
    const vice = fakeVice("*=$c000\nstart: jmp start", { memory: {
      0xedd6: [0x20, 0xa9, 0xee, 0x30, 0xfb], 0xeea9: [0xad, 0x00, 0xdd, 0xcd, 0x00, 0xdd, 0xd0, 0xf8, 0x0a, 0x60], 0xdd00: [0xc7],
      0x01f7: [0xc4, 0xf4], 0xf4c2: [0x20], 0xb7: [3], 0xba: [8], 0xbb: [0, 0x40], 0x4000: [0x41, 0x42, 0x31],
    } });
    Object.assign(vice.cpu, { pc: 0xedd6, sp: 0xf6 });
    return (await trial(vice, { frames })).notes?.join(" ") ?? "";
  };
  assert.match(await waiting(5), /^The trial ended in the KERNAL during LOAD "AB1",8\. It has waited at \$EDD6 for [45]\.\d frames or longer for a drive that does not answer, .*file/);
  assert.doesNotMatch(await waiting(5), /give more frames/);
  assert.match(await waiting(1), /give more frames/, "too short to tell");
});

test("a checkpoint on a JAM opcode stops before it, so nothing is halted", async () => {
  const vice = fakeVice("*=$c000\nstart: nop\njam: .byte $02", { idle: true });
  await vice.client.checkpointCreate({ start: 0xc001, end: 0xc001, stopOnHit: true, enabled: true, operations: { execute: true } });
  const report = await trial(vice, { address: 0xc000 });
  assert.equal(report.outcome, "stopped at checkpoint 1");
  assert.deepEqual([report.faults, report.notes], [undefined, ["The next instruction is a JAM opcode ($02 at jam ($C001)): the CPU halts when it executes it."]]);
  assert.doesNotMatch(JSON.stringify(report), /halted/);
});

test("profile_frame looks at as many frames as were asked for, also when the emulator is slow or fast", async () => {
  for (const standard of [1, 2]) for (const speed of [0.3, 1, 20]) for (const frames of [1, 4]) {
    const vice = fakeVice(GAME, { speed, standard });
    vice.cpu.cycles += 7_000;
    const { data } = await invoke(vice, { op: "profile_frame", frames });
    assert.equal(data.frames, frames, `standard ${standard}, speed ${speed}`);
    assert.equal(vice.checkpoints.size, 0);
  }
});

test("each trial and each trace of a stopped CPU gives the same result, although a trial leaves no history", async () => {
  const vice = fakeVice("*=$c000\nstart: inc count\n ldx #0\n ldy #15\nd: dex\n bne d\n dey\n bne d\n jmp start\ncount: .byte 0");
  vice.cpu.cycles = 5_800_000;
  const count = vice.names.get("count");
  const frames = [];
  for (let round = 0; round < 3; round += 1) {
    frames.push((await trial(vice, { frames: 10 })).outcome);
    assert.equal(vice.history.length, 0);
    const { record } = await trace(vice, { start: count, end: count, frames: 10 });
    frames.push(`${Math.round(record.cycles / record.frameCycles)} frames, ${record.hits.length} hits`);
    vice.history.length = 0;
  }
  assert.match(frames[0], /^still running after 10\.\d frames/);
  assert.match(frames[1], /^10 frames, 1[01] hits/);
  for (const index of [2, 3, 4, 5]) assert.equal(frames[index].replace(/\.\d|1[01] hits/, ""), frames[index % 2].replace(/\.\d|1[01] hits/, ""));
});

test("a trial ends after its frames, although a busy host stops VICE 20 frames too late", async () => {
  for (const history of [true, false]) {
    const vice = fakeVice("*=$c000\nstart: lda #1\n sta $3000\nl: inx\n iny\n jmp l", { idle: true });
    if (!history) vice.history.length = 0;
    vice.cpu.cycles = 5_800_000;
    const { run } = vice.control;
    vice.control.run = (ms) => run(ms + 20 * 20);
    const report = await trial(vice, { address: 0xc000, frames: 3 });
    assert.match(report.writes[0], /\$3000=/);
    assert.equal(report.notes, undefined);
    assert.match(report.outcome, /^still running after 3\.0 frames/);
  }
});

/** The interrupt counter and the fill routine whose counts and addresses were wrong beyond 65,535 instructions. */
const COUNTED = "*=$c000\nmain: ldx #250\nd: nop\n nop\n dex\n bne d\n inc fr\n bne main\n inc fr+1\n jmp main\nclear: lda #$20\n sta $fc\n lda #0\n sta $fb\n ldx #$60\n ldy #0\n lda #$55\nc1: sta ($fb),y\n iny\n bne c1\n inc $fc\n dex\n bne c1\n rts\nfr: .word 0";

test("a trial of more than 65,535 instructions counts every store and names only addresses that were used", async () => {
  for (const frames of [3, 10, 20]) {
    const vice = fakeVice(COUNTED);
    const fr = vice.names.get("fr");
    const { writes, notes, outcome } = await trial(vice, { frames, keep: true });
    const counted = vice.mem[fr] | (vice.mem[fr + 1] << 8);
    assert.ok(counted > frames * 5);
    assert.match(writes.join("\n"), new RegExp(`fr=\\S+ \\(${counted}x\\)`), `${frames} frames: ${counted}`);
    assert.equal(notes, undefined);
    assert.match(outcome, new RegExp(`^still running after ${frames}\\.0 frames`));
  }
  const vice = fakeVice(COUNTED, { idle: true, memory: { 0xfb: [0x00, 0x04] } });
  const { returned, writes } = await trial(vice, { address: vice.names.get("clear"), frames: 50 });
  assert.equal(returned, true);
  assert.match(writes[0], /^STA \(\$FB\),Y at c1: 24576x to \$2000-\$7FFF, value \$55$/);
});

test("the KERNAL's own variables that a trial changed share one line, and labelled ones are named", async () => {
  // A ROM routine that changes $94, $A3, $A5, $C9 and $D3.
  const rom = [0x94, 0xa3, 0xa5, 0xc9, 0xd3].flatMap((address) => [0xe6, address]);
  const options = { idle: true, memory: { 0xf000: [...rom, 0x60] } };
  const vice = fakeVice("*=$c000\nstart: jsr $f000\n rts", options);
  const { changed } = await trial(vice, { address: 0xc000 });
  assert.deepEqual(changed, ["KERNAL variables: $94 00->01, $A3 00->01, $A5 00->01, $C9 00->01, $D3 00->01"]);
  const named = fakeVice("*=$c000\nmine=$a3\nstart: jsr $f000\n lda mine\n rts", options);
  const report = await trial(named, { address: 0xc000 });
  assert.match(report.changed[0], /^mine .*: 00 -> 01$/);
  assert.match(report.changed[1], /^KERNAL variables: \$94 00->01, \$A5 /);
});

test("[A:TOOL-970c] a trial beyond the instructions that are kept says that its beginning is missing, and gives no older values", async () => {
  const source = "*=$c000\nstart: inc lives\n lda #1\n sta $3000\nagain: ldy #0\n lda #$55\n sta ($fb),y\n inc $fb\n ldx #0\nd: nop\n nop\n nop\n dex\n bne d\n inc lives\n jmp again\nlives: .byte $88";
  for (const address of [undefined, 0xc000]) {
    const vice = fakeVice(source, { idle: address !== undefined, memory: { 0xfb: [0x10, 0x20] } });
    const long = await trial(vice, { ...(address === undefined ? {} : { address }), frames: 34, keep: true });
    const [now, pointer] = [vice.mem[vice.names.get("lives")], vice.mem[0xfb]];
    const values = long.writes.join("\n");
    assert.match(values, new RegExp(`lives=\\$${now.toString(16).toUpperCase().padStart(2, "0")} `), "the last value is the one in memory");
    assert.doesNotMatch(values, /->|\$3000/, "nothing about the time before the recorded part");
    const stored = /STA \(\$FB\),Y .*?(\d+)x to \$20([0-9A-F]{2})-\$20([0-9A-F]{2})/.exec(values) ?? [values];
    assert.equal(parseInt(stored[3], 16), pointer - 1, values);
    assert.equal(Number(stored[1]), pointer - parseInt(stored[2], 16), values);
    assert.match(long.notes.join(" "), /holds only the last \d+\.\d frames of the trial, so writes and faults are from these; .* Fewer frames show/);
    assert.ok(long.changed.some((line) => /88 -> /.test(line)), long.changed.join("\n"));
  }
  const quiet = await trial(fakeVice("*=$c000\nstart: lda #1\n sta $3000\nl: inx\n iny\n jmp l", { idle: true }), { address: 0xc000, frames: 34 });
  assert.match(quiet.writes.join(), /^none in the last \d+\.\d frames, which is all that the history still holds$/);
});

test("a stop at the interrupted place is a return only when the pushed address was taken by an RTS", async () => {
  const source = "*=$c000\ngame: inc score\n ldy #0\ng1: iny\n bne g1\n jmp game\nrestart: ldx #$f6\n txs\n lda #0\n sta score\n jmp game\nsub: lda #1\n sta $3000\n rts\nscore: .byte 0";
  // At every place of the loop: the restart passes the interrupted instruction again with the same stack pointer.
  for (const steps of [1, 2, 3, 6, 700]) {
    const vice = fakeVice(source);
    for (let count = 0; count < steps; count += 1) vice.cpu.step();
    const restart = await trial(vice, { address: vice.names.get("restart"), frames: 5 });
    assert.deepEqual([restart.returned, restart.cycles], [false, undefined], `after ${steps} instructions`);
    assert.match(restart.outcome, /^still running after 5\.0 frames/);
    assert.match(restart.writes.join(), /score=.*\(\d{2,}x\)/, "the frames after that place are examined");
    const sub = await trial(vice, { address: vice.names.get("sub"), frames: 5 });
    assert.deepEqual([sub.returned, sub.cycles], [true, 12]);
    const start = vice.names.get("score");
    const { record, report } = await trace(vice, { start, end: start, entry: vice.names.get("restart"), frames: 3, maxHits: 2000 });
    assert.equal(record.unreturned, true);
    assert.ok(record.cycles > 3 * 19656 - 100, "the trace goes on");
    assert.match(report.note, /had not returned/);
    assert.equal(vice.checkpoints.size, 0);
  }
});

test("an interrupt right after the return does not hide it", async () => {
  const vice = fakeVice("*=$c000\nmain: jmp main\nsub: lda #1\n sta $3000\n rts\nirq: inc $3001\n rti", { memory: { 0x01: [0x35] } });
  vice.mem.set([vice.names.get("irq") & 0xff, vice.names.get("irq") >> 8], 0xfffe);
  const { step } = vice.cpu;
  vice.cpu.i = 0;
  let armed = true;
  vice.cpu.step = () => {
    const op = vice.mem[vice.cpu.pc];
    step.call(vice.cpu);
    if (op === 0x60 && armed) { armed = false; vice.cpu.irq(); }
  };
  const { returned, cycles, writes } = await trial(vice, { address: vice.names.get("sub") });
  assert.deepEqual([returned, cycles], [true, 12], "the time of the interrupt is not the routine's");
  assert.match(writes.join(), /\$3001=\$00->\$01/);
});

test("a program that has its own code where the ROM's end of a program is does not end there", async () => {
  // $FE66 in the RAM below the KERNAL.
  const vice = fakeVice("*=$c000\nstart: lda #$35\n sta $01\n jmp $fe66", { idle: true, memory: { 0xfe66: [0xee, 0x00, 0x30, 0x4c, 0x66, 0xfe] } });
  assert.match((await trial(vice, { address: 0xc000, frames: 2 })).outcome, /^still running after 2\.0 frames/);
  const warm = await trial(fakeVice("*=$c000\nstart: jmp $fe66", { idle: true }), { address: 0xc000, frames: 2 });
  assert.equal(warm.outcome, "ended: the KERNAL restarts BASIC ($FE66)");
});

test("the CPU history is asked for 65,535 instructions at most, because VICE counts in 16 bits", async () => {
  await withMocks("vice", async (client, vice) => {
    vice.cpuHistory = Array.from({ length: 70_000 }, (_, index) => ({ pc: 0xc000 + (index & 0xff), cycle: 1000 + index * 2, bytes: [0xea] }));
    const entries = await client.viceCpuHistoryGet(400_000);
    assert.deepEqual([entries.length, Number(entries[0].cycle)], [65_535, 1000 + 2 * (70_000 - 65_535)]);
  });
});

test("[A:TOOL-970c] a main loop of JMP * goes on when the program has an interrupt handler of its own", async () => {
  const vice = fakeVice("*=$c000\nstart: lda #0\n sta $0314\n cli\nhalt: jmp halt", { idle: true });
  assert.match((await trial(vice, { address: 0xc000, frames: 4 })).outcome, /^still running after 4\.0 frames/);
  assert.equal(vice.checkpoints.size, 0);
});

test("without an address the program runs on for the frames; many changes are cut", async () => {
  const vice = fakeVice("*=$c000\nstart: ldx #0\nl: inc $3000,x\n inx\n inx\n jmp l");
  const report = await trial(vice, { frames: 2, registers: new Map([["X", 4]]) });
  assert.match(report.outcome, /^still running after 2\.0 frames$/);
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

test("[A:TOOL-961c] the trace and try_run operations take labels, conditions, register text, bytes and instructions", async () => {
  const vice = fakeVice(GAME, { idle: true });
  setViceSymbols(vice.names.entries());
  setProgramImage(vice.image);
  try {
    const traced = await invoke(vice, { op: "trace", address: "buffer", length: 9, entry: "start", condition: "X > 1", maxHits: 3 });
    assert.equal(traced.data?.hits, 3, traced.error);
    assert.equal(traced.data.cpu, "running");
    for (const address of ["clear, fill", ["clear", "fill"]]) {
      const both = await invoke(vice, { op: "trace", address, access: "execute", maxHits: 9 });
      assert.match(both.data?.watched, /^execution of clear \(\$C00E\), fill \(\$C012\)$/, both.error);
    }
    assert.match((await invoke(vice, { op: "trace", address: Array.from({ length: 17 }, (_, index) => index).join() })).error, /at most 16 addresses/);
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

test("a CPU that has moved on from a stop no longer has its reason; a restored one has", async (t) => {
  // Other test files run at the same time and keep their snapshots in the shared temporary directory.
  const [own, shared] = [fs.mkdtempSync(path.join(os.tmpdir(), "debugger-control-")), process.env.TMPDIR];
  process.env.TMPDIR = own;
  t.after(() => {
    if (shared === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = shared;
    fs.rmSync(own, { recursive: true, force: true });
  });
  await withMocks("vice", async (client, vice) => {
    const stop = async () => {
      const { id } = await client.viceCheckpointCreate({ start: 0xc000, end: 0xc000, stopOnHit: true, enabled: true, temporary: false, operations: { execute: true, load: false, store: false } });
      while (!vice.hitCheckpoint(id)) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.deepEqual((await client.viceWaitForStop(500)).checkpointIds, [id]);
      return id;
    };
    const id = await stop();
    await client.viceControlCpu(async (_monitor, cpu) => { await cpu.save(); await cpu.run(5); await cpu.restore(); });
    assert.deepEqual((await client.viceWaitForStop(0)).checkpointIds, [id], "restored");
    await client.viceControlCpu(async (_monitor, cpu) => { await cpu.run(5); });
    const state = await client.viceWaitForStop(0);
    assert.equal(state.stopped, true);
    assert.deepEqual(state.checkpointIds ?? [], []);
    assert.equal(os.tmpdir(), own);
    assert.deepEqual(fs.readdirSync(own).filter((name) => name.startsWith("c64bridge-machine-")), [], "no snapshot is left");
    await client.viceCheckpointDelete(id);
    await client.viceExitMonitor();
  });
});

test("a JAM is recognised with VICE's default JAMAction, and the CPU can be woken", async () => {
  await withMocks("vice", async (client, vice) => {
    await client.writeMemory("$C000", "$02EA");
    await client.viceControlCpu(async (monitor, cpu) => {
      const metadata = await monitor.registersAvailable(0);
      await monitor.registersSet([{ name: "PC", value: 0xc001 }], { metadata });
      assert.equal((await cpu.run(5)).jammed, false);
      await cpu.wake();
      assert.deepEqual(vice.resetTypes, [], "a CPU that runs is left alone");
      await cpu.save();
      await monitor.registersSet([{ name: "PC", value: 0xc000 }], { metadata });
      assert.deepEqual(await cpu.run(5), { stopped: true, checkpointIds: [], jammed: true });
      await cpu.restore();
      // VICE records no history after a JAM until a reset, which the snapshot replaces before the CPU sees it.
      assert.deepEqual(vice.resetTypes, [0]);
      await monitor.registersSet([{ name: "PC", value: 0xc000 }], { metadata });
      await cpu.wake();
      assert.deepEqual(vice.resetTypes, [0, 0]);
    });
  });
});

test("create_checkpoint with waitMs reports a hit that comes before the wait begins, and does not run past it", async () => {
  for (const temporary of [true, false]) {
    const calls = [];
    let stop = { session: false, stopped: false };
    const client = {
      async viceWaitForStop() { return stop; },
      async viceCheckpointCreate(options) {
        stop = { session: true, stopped: true, checkpointIds: [7] }; // the running CPU passes the address at once
        return { id: 7, hit: false, hitCount: 0, ignoreCount: 0, hasCondition: false, ...options };
      },
      async viceExitMonitor() { calls.push("resume"); stop = { session: false, stopped: false }; },
    };
    const result = await debugModuleGroup.invoke("c64_debug", { op: "create_checkpoint", address: "$c000", temporary, waitMs: 3000 }, context(client, "vice"));
    const { hit, cpu, note } = result.structuredContent.data;
    assert.deepEqual([hit, cpu, note, calls], [true, "stopped", undefined, []]);
  }
});

test("a step and a continue at a JAM instruction say that the CPU goes no further", async () => {
  const vice = fakeVice("*=$c000\nstart: nop\nhere: .byte $02");
  vice.cpu.pc = vice.names.get("here");
  const client = {
    async viceWaitForStop() { return { session: true, stopped: true }; },
    async viceStepInstructions() { return { stopped: true, pc: vice.cpu.pc }; },
    async viceExitMonitor() { return { resumed: true }; },
    async viceInspect(fn) { return fn(vice.client, async () => { throw new Error("no snapshot"); }); },
  };
  const invokeAt = async (op) => debugModuleGroup.invoke("c64_debug", { op }, context(client, "vice"));
  const stepped = await invokeAt("step");
  assert.match(stepped.content[0].text, /^Step ended at a JAM instruction at PC=\$C001: it halts the CPU until a reset/);
  assert.match((await invokeAt("continue_execution")).content[0].text, /^Resumed, but the CPU is at a JAM instruction at PC=\$C001/);
  vice.cpu.pc = vice.names.get("start");
  assert.match((await invokeAt("step")).content[0].text, /^Stepped 1 instruction; CPU stopped at PC=\$C000/);
  assert.equal((await invokeAt("continue_execution")).content[0].text, "Execution resumed.");
});

test("a checkpoint that counts without stopping warns that VICE reports every hit", async () => {
  await withMocks("vice", async (client) => {
    const create = async (args) => (await debugModuleGroup.invoke("c64_debug", { op: "create_checkpoint", address: "$c000", ...args }, context(client, "vice"))).structuredContent.data;
    assert.match((await create({ stopOnHit: false })).warning, /reports each hit.*slows every later call.*Delete it soon.*trace/);
    assert.equal((await create({})).warning, undefined);
    assert.equal((await create({ stopOnHit: false, enabled: false })).warning, undefined);
  });
});
