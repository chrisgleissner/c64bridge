// Seeded faults on a real VICE: each is found by the calls an agent makes first (VICE_TEST_TARGET=vice VICE_AVAILABLE=1).
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ViceClient } from "../src/vice/viceClient.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const STRAY = `*=$c000
start: lda #3
 sta lives
loop: jsr clear
 inc frame
wait: lda $d012
 cmp #250
 bne wait
wait2: lda $d012
 cmp #250
 beq wait2
 jmp loop
clear: ldx #8
 lda #0
fill: sta buffer,x
 dex
 bpl fill
 rts
buffer: .fill 8,0
lives: .byte 0
frame: .byte 0`;

const UNBALANCED = `*=$c000
start: ldx #0
again: jsr step
 jmp again
step: inx
 txa
 pha
 cpx #20
 beq early
 pla
early: rts`;

const SILENT = `*=$c000
start: ldx #24
l: txa
 ora #$40
 sta $d400,x
 dex
 bpl l
 lda #$21
 sta $d404
 lda #$10
 sta $d418
halt: jmp halt`;

const LATE = `*=$c000
start: ldy #0
copy: lda #<$3000
 sta $fb
 lda #>$3000
 sta $fc
fill: tya
 sta ($fb),y
 iny
 bne fill
 ldx #1
l: inx
 inx
 cpx #0
 bne l
 rts`;

test("real VICE: the SID set-up, the end of a program and its stores are read, and a variable is found by its changes", { skip: !realVice }, async () => {
  await realViceSession({ port: 6595, display: ":195" }, async (call) => {
    await call("c64_program", { op: "upload_run_asm", program: SILENT });
    await delay(800);
    const registers = await call("c64_memory", { op: "read", address: "$D400", length: 25 });
    const expected = Array.from({ length: 25 }, (_, index) => (index === 4 ? 0x21 : index === 24 ? 0x10 : index | 0x40));
    assert.ok(JSON.stringify(registers).toUpperCase().includes(Buffer.from(expected).toString("hex").toUpperCase()), `VICE returns the last value written to each SID register: ${JSON.stringify(registers)}`);
    const silent = await call("c64_debug", { op: "diagnose" });
    assert.ok(silent.faults.some((fault) => /volume in \$D418 is 0/.test(fault)), JSON.stringify(silent));
    const run = await call("c64_debug", { op: "try_run", address: "start" });
    assert.match(run.outcome, /^ended: it jumps to itself at halt/);
    assert.equal(run.cpu, "running");

    await call("c64_program", { op: "upload_run_asm", program: LATE });
    await delay(800);
    const endless = await call("c64_debug", { op: "try_run", address: "start", frames: 3 });
    assert.match(endless.writes[0], /256x to \$3000-\$30FF/, JSON.stringify(endless));
    assert.ok(endless.faults.some((fault) => /CPX #\$00 .* is never equal, so BNE l/.test(fault)), JSON.stringify(endless));

    await call("c64_program", { op: "upload_run_asm", program: STRAY });
    await delay(800);
    await call("c64_memory", { op: "find_variable", test: "start" });
    await call("c64_debug", { op: "try_run", frames: 3, keep: true });
    let round = await call("c64_memory", { op: "find_variable", test: "changed" });
    for (let count = 0; count < 3 && round.candidates > 16; count += 1) round = await call("c64_memory", { op: "find_variable", test: "changed" });
    assert.ok(round.list.some((entry) => entry.startsWith("frame ")), JSON.stringify(round));
  });
});

test("real VICE: a VICE that the server starts has a history far larger than VICE's default, and a trace keeps it", { skip: !realVice }, async () => {
  await realViceSession({ port: 6597, display: ":197" }, async (call) => {
    // The server closes its monitor connection after each operation, so the monitor is free for this one.
    const lines = async () => {
      const monitor = new ViceClient();
      try {
        await monitor.connect(6597);
        const { value } = await monitor.resourceGet("MonitorChisLines");
        await monitor.exitMonitor();
        return Number(value);
      } finally {
        monitor.close();
      }
    };
    await call("c64_memory", { op: "read", address: "$0400", length: 1 });
    assert.equal(await lines(), 200_000);
    await call("c64_program", { op: "upload_run_asm", program: STRAY });
    await delay(500);
    const traced = await call("c64_debug", { op: "trace", address: "lives", frames: 5 });
    assert.ok(traced.hits > 0, JSON.stringify(traced));
    assert.equal((await call("c64_debug", { op: "try_run", address: "clear" })).outcome, "returned");
    assert.ok((await lines()) >= 200_000);
    assert.equal((await call("c64_debug", { op: "diagnose" })).verdict, "fault_found");
  });
});

test("real VICE: a program that covers the I/O range is loaded again into RAM, not into the chips", { skip: !realVice }, async () => {
  // The byte for $D020 is 5; the program itself never writes the border colour.
  const program = `*=$c000\nstart: lda #3\n sta lives\nhalt: jmp halt\nlives: .byte 0\n .fill $d020-*,0\n .byte 5`;
  await realViceSession({ port: 6596, display: ":196" }, async (call) => {
    await call("c64_program", { op: "upload_run_asm", program });
    await call("c64_memory", { op: "write", address: "$D020", bytes: "0E" });
    const byteAt = async (bank) => parseInt(JSON.stringify(await call("c64_memory", { op: "read", address: "$D020", length: 1, bank })).match(/"\$?([0-9A-F]{2})"/i)[1], 16);
    const border = async () => (await byteAt("io")) & 15;
    assert.equal(await border(), 14);
    for (const run of [{ op: "trace", address: "lives", entry: "start", frames: 3 }, { op: "try_run", address: "start", frames: 3 }]) {
      const result = await call("c64_debug", run);
      assert.match(JSON.stringify(result), /lives/, run.op);
      assert.equal(await border(), 14, `${run.op} must not write the program into the VIC-II`);
    }
    assert.equal(await byteAt("ram"), 5);
  });
});

test("real VICE: faults are named by diagnose, trace and try_run, and the machine goes on as before", { skip: !realVice }, async () => {
  await realViceSession({ port: 6594, display: ":194" }, async (call) => {
    const start = async (program) => {
      await call("c64_program", { op: "upload_run_asm", program });
      await delay(800);
    };

    await start(STRAY);
    const found = await call("c64_debug", { op: "diagnose" });
    assert.equal(found.verdict, "fault_found");
    assert.match(found.faults[0], /STA buffer,X at fill .* lives .* 1 byte\(s\) too far/);
    assert.equal(found.cpu, "running");

    const writers = await call("c64_debug", { op: "trace", address: "lives", frames: 10 });
    assert.equal(writers.by.length, 1, JSON.stringify(writers));
    assert.match(writers.by[0], /^\d+x STA buffer,X at fill .*value \$00; via JSR clear at loop/);
    assert.equal(writers.cpu, "running");
    assert.deepEqual((await call("c64_debug", { op: "list_checkpoints" })).checkpoints, [], "the trace removes its checkpoint");
    const early = await call("c64_debug", { op: "trace", address: "lives", entry: "start", maxHits: 1 });
    assert.match(early.by[0], /STA lives at start\+2 .*value \$03/);
    await start(STRAY);

    const frame = await call("c64_debug", { op: "profile_frame" });
    assert.match(frame.perFrame, /^PAL 19656 cycles: 9\d% waiting/);
    assert.ok(frame.timeline.some((entry) => /^25[0-3](-25[0-4])? clear$/.test(entry)), JSON.stringify(frame));
    assert.match(found.irq, /sources: CIA1 timer A every 16422 cycles/);

    const fixed = await call("c64_debug", { op: "try_run", address: "clear", set: { clear: "LDX #7", lives: "03" } });
    assert.equal(fixed.outcome, "returned");
    assert.deepEqual([fixed.writes, fixed.faults], [["STA buffer,X at fill: 8x to buffer $C027-$C02E, value $00"], undefined], "the store no longer reaches lives");
    const code = await call("c64_memory", { op: "read", address: "clear", length: 2 });
    assert.match(JSON.stringify(code), /A208/i, "the patch is taken back");

    const hit = await call("c64_debug", { op: "create_checkpoint", address: "clear", condition: "@frame == 5 && X != 1", waitMs: 20_000 });
    assert.equal(hit.hit, true, JSON.stringify(hit));
    assert.match(hit.at, /^clear /);
    assert.match(hit.reason, /^checkpoint \d+: execute clear/);
    const stopped = await call("c64_debug", { op: "diagnose" });
    assert.equal(stopped.verdict, "stopped_at_checkpoint");
    const trial = await call("c64_debug", { op: "try_run", address: "clear" });
    assert.equal(trial.cpu, "stopped");
    const after = await call("c64_debug", { op: "get_monitor_state" });
    assert.equal(after.cpu, "stopped", "a stopped CPU stays stopped after a trial run");
    const registers = (line) => line.replace(/ line .*/, "");
    assert.equal(registers(after.regs), registers(hit.regs), "and has its registers back");
    await call("c64_debug", { op: "delete_checkpoint", id: hit.checkpoint.id });
    await call("c64_debug", { op: "continue_execution" });

    const kept = await call("c64_debug", { op: "create_checkpoint", address: "$C800", label: "never" });
    const started = await call("c64_program", { op: "upload_run_asm", program: UNBALANCED });
    assert.deepEqual(started.activeCheckpoints, [`${kept.checkpoint.id} execute $C800 "never"`]);
    await call("c64_debug", { op: "delete_checkpoint", id: kept.checkpoint.id });
    await delay(800);
    assert.equal((await call("c64_debug", { op: "diagnose" })).cpu, "running");
    const crash = await call("c64_debug", { op: "try_run", address: "start" });
    assert.match(crash.faults[0], /RTS at early .* no JSR pushed.* PHA at step\+2/, JSON.stringify(crash));

    await call("c64_program", { op: "upload_run_basic", program: '10 PRICE=5\n20 PRINT PRICE\n30 PRINT TOTAL' });
    await delay(800);
    const basic = await call("c64_debug", { op: "diagnose" });
    assert.match(basic.faults[0], /IN 30: PRINT TOTAL\. TOTAL contains the keyword TO/, JSON.stringify(basic));
  });
});

test("real VICE: the picture relation of a trace names the pixel at which a colour changes", { skip: !realVice }, async () => {
  await realViceSession({ port: 6597, display: ":197" }, async (call) => {
    const program = RASTER.replace("lda #50\n", "lda #20\n").replace("main: inc $0400\n jsr sub\n", "main:\n")
      .replace(" asl $d019\n", " nop\n nop\n nop\n nop\n lda #0\n sta $d020\n asl $d019\n").replace("cli\n", "lda #0\n sta $d020\n cli\n");
    await call("c64_program", { op: "upload_run_asm", program });
    await call("c64_memory", { op: "wait_until", condition: { type: "changed", address: "$A2", length: 1 }, timeoutMs: 20_000 });
    const trace = await call("c64_debug", { op: "trace", address: "$D020", frames: 20 });
    assert.match(trace.picture, /row = line - 1, column = 8 x cycle \+ 9;.*row = line - 16, column = 8 x cycle - 95$/);
    const [, line, first, last] = /^1x line (\d+) cycle (\d+)(?:-(\d+))?: \$01/.exec(trace.perFrame.find((entry) => entry.includes("$01 by"))).map((text) => (text === undefined ? undefined : Number(text)));
    for (const [area, width, up, left] of [["canvas", 504, 1, -9], ["displayed", 384, 16, 95]]) {
      const { frames: [frame] } = await call("c64_graphics", { op: "capture_frame", area, includePixels: true });
      const pixels = Buffer.from(frame.pixels.data, "base64");
      const row = [...pixels.subarray((line - up) * width, (line - up + 1) * width)];
      // JMP * lets the interrupt begin up to 2 cycles later in one frame than in another.
      const cycle = (row.indexOf(1) + left) / 8;
      assert.ok(Number.isInteger(cycle) && cycle >= (last ?? first) - 2 && cycle <= first + 2, `${area}: cycle ${cycle}, ${trace.perFrame.join("; ")}`);
      assert.equal(pixels.subarray(0, (line - up) * width).includes(1), false, "no earlier row has the colour");
    }
  });
});

const RASTER = `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #50
 sta $d012
 lda #$1b
 sta $d011
 lda #1
 sta $d01a
 cli
main: inc $0400
 jsr sub
 jmp main
sub: ldx #3
 dex
 rts
irq: lda #1
 sta $d020
 asl $d019
 jmp $ea81
setup: lda #$7f
 sta $dc0d
 lda #$c6
 sta $dd00
 lda #0
 sta $d01a
 rts
jam: .byte $02`;

test("real VICE: a trial leaves the machine as it was, a JAM is no dead end, and a trace gives raster cycles", { skip: !realVice }, async () => {
  await realViceSession({ port: 6598, display: ":198" }, async (call) => {
    const debug = (op, args = {}) => call("c64_debug", { op, ...args });
    const byte = async (address) => JSON.stringify(await call("c64_memory", { op: "read", address, length: 1 }));
    await call("c64_program", { op: "upload_run_asm", program: RASTER });
    await delay(500);
    const bank = await byte("$DD00");
    const raster = await debug("trace", { address: "irq, sub", access: "execute", frames: 5, maxHits: 100 });
    assert.match(raster.perFrame.find((line) => line.includes("irq")), /^1x line 50 cycle \d+(-\d+)?: irq /, JSON.stringify(raster));
    const border = await debug("trace", { address: "$D020", frames: 5 });
    const [, stored] = /^1x line 50 cycle (\d+).*: \$01 by STA \$D020 at irq\+2/.exec(border.perFrame[0]) ?? [];
    assert.ok(Number(stored) > 30 && Number(stored) < 60, JSON.stringify(border));

    // The trial switches the interrupts of the program off and selects another VIC bank.
    assert.equal((await debug("try_run", { address: "setup" })).outcome, "returned");
    assert.equal(await byte("$DD00"), bank);
    const after = await debug("trace", { address: "irq", access: "execute", frames: 5 });
    assert.ok(after.hits >= 4, `the raster interrupt still comes: ${JSON.stringify(after)}`);

    // A temporary checkpoint that the running program meets at once, and a step that a checkpoint interrupts.
    const hit = await debug("create_checkpoint", { address: "sub", temporary: true, waitMs: 3000 });
    assert.deepEqual([hit.hit, hit.cpu, hit.pc], [true, "stopped", "$C02C"]);
    const { checkpoint } = await debug("create_checkpoint", { address: "irq" });
    assert.equal((await debug("step", { count: 60_000 })).stoppedEarly, true);
    await debug("delete_checkpoint", { id: checkpoint.id });
    await debug("continue_execution");
    await delay(700);
    assert.equal((await debug("get_monitor_state")).cpu, "running", "the rest of the step does not stop the CPU again");

    assert.match((await debug("try_run", { address: "jam" })).outcome, /JAM/);
    assert.equal((await debug("try_run", { address: "setup" })).outcome, "returned", "the machine runs on after a trial that ended in a JAM");
    await debug("step");
    await call("c64_debug", { op: "set_registers", writes: [{ name: "PC", value: "jam" }] });
    await debug("continue_execution");
    await delay(300);
    assert.match((await debug("try_run", { address: "setup" })).outcome, /returned/, "a halted CPU is woken for a trial");
    assert.match(JSON.stringify(await debug("diagnose")), /JAM/);
  });
});

/** Starts the program and returns when it has reached `label`. No fixed time: the computer may be busy. */
async function startUntil(call, program, label) {
  await call("c64_program", { op: "upload_run_asm", program });
  const { hit } = await call("c64_debug", { op: "create_checkpoint", address: label, temporary: true, waitMs: 60_000 });
  assert.equal(hit, true, `the program reaches ${label}`);
  await call("c64_debug", { op: "continue_execution" });
}

const COUNTER = `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #100
 sta $d012
 lda #$1b
 sta $d011
 lda #1
 sta $d01a
 cli
main: jmp main
irq: asl $d019
 inc frames
 jmp $ea81
clear: lda #0
 sta $fb
 lda #$20
 sta $fc
 ldx #$60
 ldy #0
 lda #$55
c1: sta ($fb),y
 iny
 bne c1
 inc $fc
 dex
 bne c1
 rts
restart: ldx #$ff
 txs
 sei
 cld
 lda #0
 sta frames
 cli
 jmp main
frames: .byte 0`;

test("real VICE: a trial counts every store of its frames, names only used addresses, and a restart does not return", { skip: !realVice }, async () => {
  await realViceSession({ port: 6593, display: ":193" }, async (call) => {
    const tryRun = (args) => call("c64_debug", { op: "try_run", ...args });
    await startUntil(call, COUNTER, "irq");
    for (const frames of [3, 8, 10, 25]) {
      const { outcome, writes, notes } = await tryRun({ frames });
      const text = writes.join("\n");
      const [, old, now, count] = /frames=\$(..)->\$(..) \((\d+)x\)/.exec(text) ?? [];
      assert.equal((parseInt(now, 16) - parseInt(old, 16)) & 0xff, Number(count), text);
      assert.ok(Math.abs(Number(count) - frames) <= 1, `${frames} frames: ${text}`);
      assert.equal(notes, undefined);
      assert.match(outcome, new RegExp(`^still running after ${frames}\\.[01] frames$`));
    }
    const { returned, writes } = await tryRun({ address: "clear", frames: 50 });
    assert.equal(returned, true);
    assert.match(writes[0], /^STA \(\$FB\),Y at c1: 24576x to \$2000-\$7FFF, value \$55$/, writes.join("\n"));
    const restart = await tryRun({ address: "restart", frames: 5 });
    assert.deepEqual([restart.returned, restart.cycles], [false, undefined], JSON.stringify(restart));
    assert.match(restart.outcome, /^still running after 5\.[01] frames$/);
    // A stopped CPU gives the same.
    await call("c64_system", { op: "pause" });
    assert.match((await tryRun({ frames: 6 })).writes.join(), /frames=\S+ \([567]x\)/);
    assert.equal((await tryRun({ address: "restart", frames: 3 })).returned, false);
  });
});

test("real VICE: after a checkpoint in the drive, step moves the drive and says so", { skip: !realVice }, async () => {
  await realViceSession({ port: 6592, display: ":192", viceArgs: "-drive8type 1541 -drive8truedrive" }, async (call) => {
    const debug = (op, args = {}) => call("c64_debug", { op, ...args });
    await startUntil(call, "*=$c000\nstart: inx\n iny\n nop\n inc $0400\n jmp start", "start");
    // The main loop of the 1541 passes $EC00 in each turn.
    const { hit, checkpoint } = await debug("create_checkpoint", { address: "$EC00", memspace: 1, waitMs: 60_000 });
    assert.equal(hit, true);
    const before = await debug("get_monitor_state");
    // The drive runs on for some instructions before the machine stops.
    assert.equal(before.steppedDrive.drive, 8);
    assert.match(before.steppedDrive.pc, /^\$E[BC]/, JSON.stringify(before));
    const stepped = await debug("step");
    assert.equal(stepped.steppedDrive.drive, 8);
    assert.notEqual(stepped.steppedDrive.pc, before.steppedDrive.pc);
    assert.equal(stepped.steppedDrive.pc, (await debug("get_monitor_state")).steppedDrive.pc);
    await debug("delete_checkpoint", { id: checkpoint?.id ?? 2 });
    await debug("create_checkpoint", { address: "start", waitMs: 60_000 });
    const computer = await debug("step");
    assert.deepEqual([computer.steppedDrive, computer.at], [undefined, "start+1 ($C001)"], JSON.stringify(computer));
  });
});

test("real VICE: a LOAD of a file that is not on the disk is named by try_run, also when the program then crashes", { skip: !realVice }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "debugger-disk-"));
  const image = path.join(directory, "empty.d64");
  execFileSync("c1541", ["-format", "test,id", "d64", image]);
  // The display is off: a drive that does not find the file answers TALK with a short pulse of the clock line only. When a bad line
  // stops the CPU just then, the KERNAL misses it and waits at $EDD6 for ever (5 of 146 loads with the display on, 0 of 177 without).
  const program = (rest) => `*=$c000
main: jmp main
start: lda #$0b
 sta $d011
off: lda $d011
 bpl off
 lda #name_end-name
 ldx #<name
 ldy #>name
 jsr $ffbd
 lda #1
 ldx #8
 ldy #0
 jsr $ffba
 lda #0
 ldx #0
 ldy #$20
load: jsr $ffd5
${rest}
name: .byte "MISSING"
name_end: .byte 0`;
  try {
    await realViceSession({ port: 6591, display: ":191", viceArgs: "-drive8type 1541 -drive8truedrive" }, async (call) => {
      await call("c64_disk", { op: "mount", drive: "drive8", image });
      for (const rest of [" ldx #0\nq: lda $2000,x\n sta $0400,x\n inx\n bne q\nend: jmp end", " jmp $2000"]) {
        await call("c64_program", { op: "upload_run_asm", program: program(rest) });
        // The program start resets the drive as well. Until its own start is over it answers as a device that is not present;
        // after that it goes round in its idle loop at $EC00.
        const { hit, checkpoint } = await call("c64_debug", { op: "create_checkpoint", address: "$EC00", memspace: 1, waitMs: 60_000 });
        assert.ok(hit, "the drive is ready");
        await call("c64_debug", { op: "delete_checkpoint", id: checkpoint.id });
        await call("c64_system", { op: "resume" });
        const result = await call("c64_debug", { op: "try_run", address: "start", frames: 600 });
        assert.match(JSON.stringify(result), /LOAD at load .* failed with error 4 \(file not found\)/, JSON.stringify(result));
      }
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
