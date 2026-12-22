import test from "#test/runner";
import assert from "#test/assert";
import { interruptSources, parseChipState, pendingInterrupts } from "../src/debugger/chips.js";
import { describeTimeline, NTSC, PAL } from "../src/debugger/timeline.js";
import { activeCheckpoints, withActiveCheckpoints } from "../src/tools/debugStop.js";
import { record } from "./helpers/cpuHistory.mjs";
import { runProgram } from "./helpers/c64Model.mjs";
import { CORRECT } from "./fixtures/debugCorpus.mjs";

/** A delay routine of a known length, then a wait loop; the interrupt comes every 5000 instructions. */
const FRAME = `*=$c000
start: cli
 jsr work
wait: lda flag
 beq wait
 lda #0
 sta flag
 jmp start
work: ldy #4
outer: ldx #0
inner: dex
 bne inner
 dey
 bne outer
 rts
flag: .byte 0
irq: inc flag
 rti`;

test("a frame is split into work, waiting and interrupts, with the cycles the CPU model counts", () => {
  const run = record(FRAME, { instructions: 40_000, irqEvery: 5000, memory: { 0xfffe: [0x1d, 0xc0] } });
  assert.equal(run.names.get("irq"), 0xc01d);
  const report = describeTimeline(run.entries, run.memory, { line: 0, cycle: 0 }, PAL, run.symbols);
  assert.ok(report.frames >= 4, JSON.stringify(report));
  // 4 x (256 x 5 - 1 + 2) + 4 x 5 - 1 + 2 + 6 = 5151 cycles for one call.
  assert.match(report.routines.find((line) => line.startsWith("JSR work")), /longest 5151/);
  assert.match(report.interrupts[0], /^IRQ handler irq \(\$C01D\): .* longest 12$/);
  assert.match(report.routines.find((line) => line.startsWith("main code at wait")), /, waits$/);
  const [, waiting] = /(\d+)% waiting/.exec(report.perFrame);
  assert.ok(Number(waiting) > 40 && Number(waiting) < 90, report.perFrame);
  assert.ok(report.timeline.some((entry) => /^\d+-\d+ work$/.test(entry)) && report.timeline.some((entry) => /wait in wait/.test(entry)), report.timeline.join("; "));
});

test("a routine that calls itself does not take more than a frame, and merged pieces of a timeline do not repeat", () => {
  const [{ view, symbols }] = runProgram(CORRECT.recursion, { frames: [30], instructions: 40_000 });
  const report = describeTimeline(view.history, view.memory, view.registers, PAL, symbols);
  const [, share] = /^JSR rec .*\((\d+)%\)/.exec(report.routines[0]);
  assert.ok(Number(share) > 80 && Number(share) <= 100, report.routines[0]);
  const names = report.timeline.map((entry) => entry.replace(/^[\d-]+ /, "").replace(/ \.\.\.$/, ""));
  assert.ok(names.every((name, index) => name !== names[index - 1]), report.timeline.join("; "));
});

test("a history shorter than a frame says so, and NTSC has its own frame length", () => {
  const run = record(FRAME, { instructions: 1000 });
  assert.match(describeTimeline(run.entries, run.memory, { line: 5, cycle: 0 }, PAL, run.symbols).note, /no complete frame/);
  const long = record(FRAME, { instructions: 20_000, irqEvery: 5000, memory: { 0xfffe: [0x1d, 0xc0] } });
  assert.match(describeTimeline(long.entries, long.memory, { line: 5, cycle: 0 }, NTSC, long.symbols).perFrame, /^NTSC 17095 cycles/);
});

/** A snapshot file with the three modules that are read; layout as VICE 3.10 writes it. */
function snapshot({ cia1 = {}, vic = {}, major = 2 } = {}) {
  const module = (name, version, data) => {
    const header = Buffer.alloc(22);
    header.write(name, "latin1");
    header[16] = version;
    header.writeUInt32LE(22 + data.length, 18);
    return Buffer.concat([header, data]);
  };
  const cia = (mask, controlA, latchA, pending) => {
    const data = Buffer.alloc(77);
    data[13] = mask; data[14] = controlA; data.writeUInt16LE(latchA, 16); data[20] = pending;
    return data;
  };
  const vicData = Buffer.alloc(200);
  vicData[1 + 0x1a] = vic.mask ?? 0;
  vicData[78] = vic.pending ?? 0;
  vicData.writeUInt32LE(vic.line ?? 0, 79);
  const file = Buffer.alloc(58);
  file.write("VICE Snapshot File\x1a", "latin1");
  return Buffer.concat([file, module("MAINCPU", 1, Buffer.alloc(10)), module("CIA1", major, cia(cia1.mask ?? 1, cia1.control ?? 1, cia1.latch ?? 0x4025, cia1.pending ?? 0)), module("CIA2", 2, cia(0, 8, 0xffff, 0)), module("VIC-II", 1, vicData)]);
}

test("the interrupt sources come from the snapshot, and an unknown layout gives nothing", () => {
  assert.deepEqual(interruptSources(parseChipState(snapshot())), { irq: ["CIA1 timer A every 16422 cycles"], nmi: [] });
  const raster = parseChipState(snapshot({ cia1: { mask: 0 }, vic: { mask: 1, line: 100, pending: 1 } }));
  assert.deepEqual(interruptSources(raster), { irq: ["VIC raster at line 100"], nmi: [] });
  assert.deepEqual(pendingInterrupts(raster), ["VIC ($D019=$01)"]);
  assert.equal(parseChipState(snapshot({ major: 3 })), undefined);
  assert.equal(parseChipState(Buffer.from("no snapshot")), undefined);
});

test("the checkpoints that a program start keeps are named; without a debug session VICE is not asked", async () => {
  const checkpoint = { id: 3, start: 0xc800, end: 0xc810, enabled: true, stopOnHit: true, operations: { execute: false, load: true, store: true } };
  let lists = 0;
  const client = { session: true, async viceWaitForStop() { return { session: this.session, stopped: false }; }, async viceCheckpointList() { lists += 1; return [checkpoint, { ...checkpoint, id: 4, enabled: false }]; } };
  const ctx = { client };
  assert.deepEqual(await activeCheckpoints(ctx), ["3 load/store $C800-$C810"]);
  client.session = false;
  assert.deepEqual(await activeCheckpoints(ctx), []);
  assert.equal(lists, 1);
  const result = { content: [{ type: "text", text: "started" }], structuredContent: { type: "json", data: { ok: true } } };
  assert.equal(withActiveCheckpoints(result, []), result);
  const noted = withActiveCheckpoints(result, ["3 load/store $C800-$C810"]);
  assert.match(noted.content[1].text, /still active: 3 load\/store/);
  assert.deepEqual(noted.structuredContent.data, { ok: true, activeCheckpoints: ["3 load/store $C800-$C810"] });
});
