// The judges of a checked run (c64_program run_and_check) against programs that are easy to misjudge: correct ones that
// look unusual, and faulty ones whose fault leaves few traces. The planted faults of each kind are in programReview.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import { diagnose } from "../src/debugger/diagnosis.js";
import { cyclesPerFrame, NTSC, PAL } from "../src/debugger/timeline.js";
import { reportRun } from "../src/testing/review/report.js";
import { otherStandard } from "../src/tools/programReview.js";
import { ERASED, NO_CLOCK, RIGHT, START_UP, WRONG } from "./fixtures/judgeCorpus.mjs";
import { CHECKED } from "./fixtures/reviewCorpus.mjs";
import { judged, replayProgram } from "./helpers/replayModel.mjs";

for (const [name, source] of Object.entries(RIGHT)) {
  test(`[A:TOOL-960r] run_and_check finds no fault in ${name}`, () => {
    const { report } = judged(source, 260);
    assert.deepEqual(report.faults, []);
    assert.match(report.summary, /: no fault\.$/);
  });
}

for (const [name, { source, named, summary, frames = 200 }] of Object.entries(WRONG)) {
  test(`[A:TOOL-960r] run_and_check names ${name}`, () => {
    const { report } = judged(source, frames);
    assert.match(report.faults.join("\n"), named);
    if (summary) assert.match(report.summary, summary);
  });
}

test("a run says what it did not judge", () => {
  const { report } = judged(NO_CLOCK, 260);
  assert.deepEqual(report.faults, []);
  assert.match(report.notes.join("\n"), /^Tempo not judged: the main program starts notes [\d.]+ to [\d.]+ frames apart \(\d+ notes, at play\+\d+ \(\$C0[0-9A-F]{2}\)\) and looks at no raster line, interrupt or timer\./m);
  assert.match(judged(RIGHT["a tune with an effect on its own voice"], 260).report.measured, /tuning of voice 3 not judged/);
  assert.match(judged(RIGHT["another screen now and then"], 60).report.measured, /no flicker, tearing or uneven motion/);

  const off = "*=$c000\nstart: lda #$0b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\nw2: cmp $d012\n beq w2\n jmp main";
  assert.match(judged(off, 80).report.measured, /display off, picture not judged/);
  assert.doesNotMatch(judged(off, 80).report.measured, /no flicker/);
  assert.match(judged(off.replace("$0b", "$1b"), 30).report.measured, /too few frames to judge the picture/);

  // Characters of a row that change at random are no scroller.
  const noise = `*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n ldx #39\nl: lda seed\n asl\n bcc s\n eor #$1d\ns: sta seed\n sta $0540,x\n dex\n bpl l\nw2: lda $d012\n cmp #251\n beq w2\n jmp main\nseed: !byte 7`;
  assert.match(judged(noise, 90).report.measured, /not judged: the characters of row 8, which change but do not scroll/);
});

test("a start-up that does not end is no run without a fault", () => {
  const { report } = judged(START_UP(0), 200);
  assert.equal(report.summary, "Checked 199 frames (PAL): not judged, because no main loop ran.");
  assert.equal(report.incomplete, true);
  assert.deepEqual(report.faults, []);
  assert.match(report.notes[0], /^No main loop ran: in 199 frames the program never waited for a frame, a key or an interrupt, and its display stayed off\. At the end it was at b(\+\d+)? \(\$C0[0-9A-F]{2}\)\. The start-up takes longer than this run, or never ends\.$/);
  // The other standard says so as well.
  const fine = judged(START_UP(1), 200).report;
  assert.match(fine.summary, /: no fault\.$/);
  assert.match(otherStandard(fine, report, "NTSC")[0], /^NTSC: Checked 199 frames \(PAL\): not judged, because no main loop ran\./);
  // What the border, the sound or an expectation shows is a result.
  assert.match(judged(START_UP(0, { body: " inc $d020" }), 200).report.summary, /: no fault\.$/);
  assert.match(judged(START_UP(0, { body: " sty $d401" }), 200).report.summary, /: no fault\.$/);
  const { replay, input } = replayProgram(START_UP(0), 200);
  assert.match(reportRun({ replay, diagnoses: [], pictures: [], symbols: input.symbols, expectations: 1 }).summary, /: no fault\.$/);
});

test("the place of a program is that of its main part also while an interrupt runs", () => {
  const seen = new Set();
  replayProgram(START_UP(0), 6, (replay) => {
    const { step } = replay;
    replay.step = (...entry) => { step.apply(replay, entry); if (replay.instructions > 200) seen.add(replay.at >= 0xc000 && replay.at < 0xc040); };
  });
  assert.deepEqual([...seen], [true]);
});

test("a sprite that rests in a fixed rhythm is a remark, one without a rhythm a fault", () => {
  const { report } = judged(RIGHT["a figure that rests after each character"], 260);
  assert.match(report.notes.join("\n"), /^Sprite 0 moves 2 pixels per frame sideways and rests once in 9 frames: a wanted rhythm, or an uneven motion\.$/m);
  const uneven = judged(CHECKED.uneven_sprite.bad, 110).report;
  assert.match(uneven.faults.join("\n"), /the motion is uneven/);
  assert.doesNotMatch(uneven.notes.join("\n"), /rhythm/);
});

test("a row that is erased and drawn again flickers, and is no scroller that is torn", () => {
  const { report } = judged(ERASED, 200);
  assert.match(report.faults.join("\n"), /^The text flickers or is missing: /m);
  assert.doesNotMatch([...report.faults, ...report.notes].join("\n"), /scroller/);
});

test("a run whose script did not end is no run without a fault", () => {
  const { replay, input } = replayProgram(RIGHT["another screen now and then"], 60);
  const report = (remaining) => reportRun({ replay, diagnoses: [], pictures: [], symbols: input.symbols, remaining });
  assert.match(report(0).summary, /: no fault\.$/);
  assert.match(report(4).summary, /4 script steps did not run: not checked to the end\.$/);
  assert.equal(report(4).incomplete, true);
});

test("one fault that two moments word differently counts once, and faults that are cut are counted", () => {
  const { replay, input } = replayProgram(RIGHT["another screen now and then"], 60);
  const moment = (frame, ...faults) => ({ frame, diagnosis: { faults } });
  const report = (...diagnoses) => reportRun({ replay, diagnoses, pictures: [], symbols: input.symbols });
  const twice = report(
    moment(20, "A changed from $05 to $60 across the interrupt handler irq ($C030). It was entered 12 times."),
    moment(60, "A changed from $00 to $61 across the interrupt handler irq ($C030). Save A first."),
  );
  assert.deepEqual(twice.faults, ["A changed from $00 to $61 across the interrupt handler irq ($C030). Save A first."]);
  // The same words about another place are another fault.
  assert.equal(report(moment(20, "X is lost at one ($C030)."), moment(60, "X is lost at two ($C040).")).faults.length, 2);

  // What followed from a store that goes too far comes behind it.
  const far = "STA buffer,X at c1 ($C014) writes up to buffer+8, but work ($C032) starts at buffer+8: the index goes 1 byte(s) too far, unless work is part of buffer.";
  assert.equal(report(moment(60, "The program's code was overwritten: 1 of its instructions no longer have their opcode, the first at work ($C032).", far)).faults[0], far);

  // Four buffers of two bytes, each filled with a byte too many, which replaces the first instruction behind it.
  const buffers = [1, 2, 3, 4];
  const { report: many } = judged(`*=$c000
start:
${buffers.map((n) => ` jsr r${n}`).join("\n")}
 ldx #0
 lda #$ea
${buffers.map((n) => `l${n}: sta b${n},x\n inx\n cpx #3\n bne l${n}\n ldx #0`).join("\n")}
m: ${buffers.map((n) => ` jsr r${n}`).join("\n")}
 jmp m
${buffers.map((n) => `b${n}: !byte 0, 0\nr${n}: iny\n rts`).join("\n")}`, 40);
  assert.match(many.summary, /: 2 faults and 2 more like them\.$/);
  assert.match(many.faults[0], /^The store at l1 .*runs over its data into code/);
});

test("a program that reads a line in direct mode has not returned to BASIC", () => {
  // SYS from direct mode: $3A is $FF. The KERNAL waits for a key in CHRIN, called by the program or by nobody.
  const waiting = (called) => {
    const { replay } = replayProgram("*=$c000\nstart: jsr read\n jmp start\nread: rts", 10);
    replay.ram[0x3a] = 0xff;
    const [low, high] = called ? [0x02, 0xc0] : [0x4a, 0xa8];
    replay.ram[0x1f8] = low; replay.ram[0x1f9] = high;
    replay.ram.fill(0, 0x1fa, 0x200);
    let cycle = replay.last;
    for (let turn = 0; turn < 40; turn += 1) for (const [pc, ...bytes] of [[0xe5cd, 0xa5, 0xc6, 0], [0xe5cf, 0x85, 0xcc, 0], [0xe5d1, 0x8d, 0x92, 2], [0xe5d4, 0xf0, 0xf7, 0]]) replay.step(pc, 0, 0, 0, 0xf7, 0x22, cycle += 4, ...bytes);
    return replay.returned;
  };
  assert.equal(waiting(true), undefined);
  assert.notEqual(waiting(false), undefined);
});

test("what hardly ran on the other standard is named with the wait that keeps it", () => {
  const report = (standard, activity, ...faults) => ({ summary: `Checked 200 frames (${standard}): no fault.`, faults, notes: [], measured: "", activity: { frames: 200, ...activity } });
  const loop = (passes) => ({ loop: { place: "main ($C010, line 6)", passes } });
  const waits = { waits: { place: "main ($C010, line 6)", since: 3 } };
  assert.deepEqual(otherStandard(report("PAL", loop(199)), report("NTSC", loop(198)), "NTSC"), ["NTSC: no other fault."]);
  assert.deepEqual(otherStandard(report("PAL", loop(199)), report("NTSC", { ...loop(1), ...waits }), "NTSC"), [
    "NTSC: The main loop, which waits at main ($C010, line 6), came round 1 time on NTSC, but 199 times on PAL. There the main program waits at main ($C010, line 6) since frame 3.",
  ]);
  const irq = (passes) => ({ handler: { place: "irq ($C040, line 30)", passes } });
  assert.match(otherStandard(report("PAL", irq(0)), report("NTSC", irq(200)), "NTSC")[0], /^NTSC: The interrupt handler irq \(\$C040, line 30\), came round 0 times on PAL, but 200 times on NTSC\.$/);
  // The fault that names the wait says it already.
  const still = "The program stands still: since frame 3 its main program waits at main ($C010, line 6) for the raster beam, and no line lets it go on. NTSC has lines 0 to 262.";
  assert.deepEqual(otherStandard(report("PAL", loop(199)), report("NTSC", { ...loop(1), ...waits }, still), "NTSC"), [`Only on NTSC: ${still}`]);
  // Too few passes on both say nothing.
  assert.deepEqual(otherStandard(report("PAL", loop(9)), report("NTSC", loop(1)), "NTSC"), ["NTSC: no other fault."]);
  // Faults that do not fit are counted, and a long one keeps its place.
  const long = `${"A sprite is torn in many frames and ".repeat(8)}so on at mv ($C040, line 30).`;
  const [text] = otherStandard(report("PAL"), { ...report("NTSC", {}, long, "Two.", "Three."), more: 2 }, "NTSC");
  assert.match(text, /\(\$C040, line 30\)/);
  assert.match(text, / And 3 more faults\.$/);
});

test("a raster interrupt on a line that only PAL has is unreachable on NTSC", () => {
  const { input } = replayProgram("*=$c000\nstart: sei\n lda #$9b\n sta $d011\n lda #44\n sta $d012\n lda #1\n sta $d01a\nmain: jmp main", 20);
  const faults = (timing) => diagnose({ ...input, frameCycles: cyclesPerFrame(timing) }).faults ?? [];
  assert.match(faults(NTSC).join("\n"), /The raster interrupt waits for line 300, which does not exist on NTSC/);
  assert.doesNotMatch(faults(PAL).join("\n"), /waits for line 300/);
});

test("a wait for a line that an interrupt covers in every frame names the interrupt", () => {
  const { report } = judged(`*=$c000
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
main: lda #103
w: cmp $d012
 bne w
 inc $0400
 jmp main
irq: lda #1
 sta $d019
 ldx #120
d: dex
 bne d
 jmp $ea81`, 80);
  assert.match(report.faults[0], /^The program stands still: since frame \d its main program waits at w \(\$C0[0-9A-F]{2}\) for the raster beam, but the interrupt handler irq \(\$C0[0-9A-F]{2}\) runs in every frame while line 10\d goes by\.$/);
});
