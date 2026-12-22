// Seeded faults on a real VICE: each is found by the calls an agent makes first (VICE_TEST_TARGET=vice VICE_AVAILABLE=1).
import test from "#test/runner";
import assert from "#test/assert";
import { setTimeout as delay } from "node:timers/promises";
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
    assert.ok(!fixed.changed.some((entry) => entry.startsWith("lives")) && fixed.faults === undefined, JSON.stringify(fixed));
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
