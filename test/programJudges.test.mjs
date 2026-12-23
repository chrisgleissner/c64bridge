// The report on a checked run (c64_program run_and_check) against programs that are easy to misjudge: correct ones that
// look unusual, and faulty ones whose fault leaves few traces. The planted faults of each kind are in programReview.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import { diagnose } from "../src/debugger/diagnosis.js";
import { cyclesPerFrame, NTSC, PAL } from "../src/debugger/timeline.js";
import { reportRun, reportText } from "../src/testing/review/report.js";
import { otherStandard } from "../src/tools/programReview.js";
import { ERASED, NO_CLOCK, RIGHT, START_UP, WRONG } from "./fixtures/judgeCorpus.mjs";
import { judged, replayProgram } from "./helpers/replayModel.mjs";

/** Words that say more than a run can show. */
const VERDICT = /no fault|no other|in tune|no frame missed|no flicker|no tearing|\bjitter|\btorn\b/i;
/** What stands out in some of the correct programs, and is wanted there. */
const WANTED = {
  "a loader that polls the drive": /^Main loop(?: .*)?: \d passes took longer than a frame/,
  "another screen now and then": /^Main loop(?: .*)?: \d passes took longer than a frame/,
  "a figure that rests after each character": /^Sprite 0: moves 2 pixels per frame sideways, but not at all in \d+ single frames/,
  "a figure that rests in every sixteenth frame": /^Sprite 0: moves 2 pixels per frame sideways, but not at all in \d+ single frames/,
};

for (const [name, source] of Object.entries(RIGHT)) {
  test(`[A:TOOL-110] run_and_check finds no fault in ${name}`, () => {
    const { report } = judged(source, 260);
    assert.deepEqual(report.faults, []);
    assert.match(report.summary, /^259 frames \(PAL\): (?:the main loop at .* ran \d+ times, (?:mostly )?once per frame|the program waits at .* since frame \d+.*; its interrupt irq .* came \d+ times|the main program .* since frame \d+.*), to the end\.$/);
    assert.equal(report.seen.length, WANTED[name] ? 1 : 0, report.seen.join("\n"));
    if (WANTED[name]) assert.match(report.seen[0], WANTED[name]);
    assert.doesNotMatch(reportText(report), VERDICT);
  });
}

for (const [name, { source, first, fault, seen, frames = 200 }] of Object.entries(WRONG)) {
  test(`[A:TOOL-110] run_and_check names ${name}`, () => {
    const { report } = judged(source, frames);
    if (fault) assert.match(report.faults.join("\n"), fault); else assert.deepEqual(report.faults, []);
    if (seen) assert.match(report.seen.join("\n"), seen);
    if (first) assert.match(report.summary, first);
  });
}

test("a report names what was looked at, and nothing else", () => {
  const { report } = judged(NO_CLOCK, 260);
  assert.deepEqual(report.faults, []);
  assert.match(report.seen.join("\n"), /^The main program starts notes [\d.]+ to [\d.]+ frames apart \(\d+ notes, at play\+\d+ \(\$C0[0-9A-F]{2}\)\) and looks at no raster line, interrupt or timer/m);
  assert.match(judged(RIGHT["a tune with an effect on its own voice"], 260).report.measured, /tuning of voice 1 to 2\./);

  const off = "*=$c000\nstart: lda #$0b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\nw2: cmp $d012\n beq w2\n jmp main";
  assert.doesNotMatch(judged(off, 80).report.measured, /splits|text/);
  assert.match(judged(off, 80).report.seen.join("\n"), /^The display is off \(bit 4 of \$D011 is 0\)/m);
  assert.match(judged(off.replace("$0b", "$1b"), 80).report.measured, /splits/);
  assert.doesNotMatch(judged(off.replace("$0b", "$1b"), 30).report.measured, /splits/);

  // Characters of a row that change at random are no scroller.
  const noise = `*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n ldx #39\nl: lda seed\n asl\n bcc s\n eor #$1d\ns: sta seed\n sta $0540,x\n dex\n bpl l\nw2: lda $d012\n cmp #251\n beq w2\n jmp main\nseed: !byte 7`;
  assert.doesNotMatch(judged(noise, 90).report.measured, /scrolling/);
});

test("the place of a program is that of its main part also while an interrupt runs", () => {
  const seen = new Set();
  replayProgram(START_UP(0), 6, (replay) => {
    const { step } = replay;
    replay.step = (...entry) => { step.apply(replay, entry); if (replay.instructions > 200) seen.add(replay.at >= 0xc000 && replay.at < 0xc040); };
  });
  assert.deepEqual([...seen], [true]);
});

test("a row that is erased and drawn again is no scroller", () => {
  const { report } = judged(ERASED, 200);
  assert.match(report.seen.join("\n"), /^Text: .* erases \d+ characters, which are drawn again only after the beam has passed them, in \d+ frames/m);
  assert.doesNotMatch([...report.seen, report.measured].join("\n"), /writes the characters|scrolling/);
});

test("the first line says that the script did not end, and that the call took too long", () => {
  const { replay, input } = replayProgram(RIGHT["another screen now and then"], 60);
  const report = (more) => reportRun({ replay, diagnoses: [], pictures: [], symbols: input.symbols, ...more }).summary;
  assert.match(report({}), /, to the end\.$/);
  assert.match(report({ remaining: 4 }), /, to the end; 4 script steps did not run\.$/);
  assert.match(report({ cut: "not 5,000, because the call took 300 s" }), /, to the end, not 5,000, because the call took 300 s\.$/);
});

test("one thing that two moments word differently is named once, without advice", () => {
  const { replay, input } = replayProgram(RIGHT["a scroller of four pixels per frame"], 60);
  const moment = (frame, ...remarks) => ({ frame, found: { faults: [], remarks: remarks.map(([kind, text]) => ({ kind, text })) } });
  const report = (...diagnoses) => reportRun({ replay, diagnoses, pictures: [], symbols: input.symbols });
  const twice = report(
    moment(20, ["irq_changes_register", "A changed from $05 to $60 across the interrupt handler irq ($C030). It was entered 12 times."]),
    moment(replay.completed, ["irq_changes_register", "A changed from $00 to $61 across the interrupt handler irq ($C030). Save A first."]),
  );
  assert.deepEqual(twice.seen, ["A changed from $00 to $61 across the interrupt handler irq ($C030)."]);
  assert.deepEqual(twice.faults, []);
  // The same words about another place are another observation; the earlier one says when it was.
  const two = report(moment(20, ["logic", "X is lost at one ($C030)."]), moment(replay.completed, ["logic", "X is lost at two ($C040)."])).seen;
  assert.deepEqual(two, ["X is lost at two ($C040).", "Frame 20: X is lost at one ($C030)."]);
});

test("what the machine did after a BRK that an interrupt handler took is not in the report", () => {
  const { replay, input } = replayProgram(WRONG["a BRK that the interrupt handler takes for an interrupt"].source, 200);
  const moment = (frame, text) => ({ frame, found: { faults: [], remarks: [{ kind: "logic", text }] } });
  const picture = { frame: replay.completed, label: "end", picture: { width: 2, height: 1, pixels: Uint8Array.of(0, 0) } };
  const report = reportRun({ replay, diagnoses: [moment(1, "X is lost at one ($C030)."), moment(replay.completed, "X is lost at two ($C040).")], pictures: [picture], symbols: input.symbols });
  assert.deepEqual(report.seen, ["Frame 1: X is lost at one ($C030)."]);
});

test("a program that reads a line in direct mode has not returned to BASIC", () => {
  // SYS from direct mode: $3A is $FF. The KERNAL waits for a key in CHRIN, called by the program or by nobody.
  const waiting = (called) => {
    const { replay } = replayProgram("*=$c000\nstart: jsr read\n jmp start\nread: rts", 10);
    replay.ram[0x3a] = 0xff;
    replay.ram.fill(0, 0x1f8, 0x200);
    replay.ram.set(called ? [0x02, 0xc0, 0x73, 0xa4] : [0x64, 0xa5, 0x85, 0xa4], 0x1f8);
    let cycle = replay.last;
    for (let turn = 0; turn < 40; turn += 1) for (const [pc, ...bytes] of [[0xe5cd, 0xa5, 0xc6, 0], [0xe5cf, 0x85, 0xcc, 0], [0xe5d1, 0x8d, 0x92, 2], [0xe5d4, 0xf0, 0xf7, 0]]) replay.step(pc, 0, 0, 0, 0xf7, 0x22, cycle += 4, ...bytes);
    return replay.returned;
  };
  assert.equal(waiting(true), undefined);
  assert.notEqual(waiting(false), undefined);
});

test("the other standard has its own first line, and what was measured differently", () => {
  const report = (standard, activity, { faults = [], seen = [] } = {}) => ({ summary: `200 frames (${standard}): the main loop came round.`, faults, seen, measured: "", activity: { frames: 200, frameCycles: standard === "PAL" ? 19_656 : 17_095, ...activity } });
  const loop = (passes, work = 19_279) => ({ loop: { place: "main ($C010, line 6)", passes, work } });
  const other = (first, second) => otherStandard(first, second, "NTSC");
  assert.deepEqual(other(report("PAL", loop(199)), report("NTSC", loop(198))), ["200 frames (NTSC): the main loop came round."]);
  // Work that fits into a frame of PAL only: every second frame on NTSC.
  assert.deepEqual(other(report("PAL", loop(199)), report("NTSC", loop(100))), [
    "200 frames (NTSC): the main loop came round.",
    "Main loop main ($C010, line 6), passes per frame: 1.0 on PAL, 0.5 on NTSC. Its usual pass takes 19,279 cycles; a frame has 19,656 and 17,095.",
  ]);
  const irq = (passes) => ({ handler: { place: "irq ($C040, line 30)", passes } });
  assert.equal(other(report("PAL", irq(0)), report("NTSC", irq(200)))[1], "Interrupt irq ($C040, line 30), passes per frame: 0.0 on PAL, 1.0 on NTSC.");
  assert.match(other(report("PAL", loop(199)), report("NTSC", loop(3)))[1], /: 1\.0 on PAL, 3 times in all on NTSC\./);
  // Too few passes on both say nothing.
  assert.equal(other(report("PAL", loop(9)), report("NTSC", loop(1))).length, 1);
  // The same observation with other numbers is no difference; what does not fit is counted.
  const seen = ["Sprite 0: in 90 frames mv ($C029) moves it.", "One.", "Two.", "Three."];
  assert.deepEqual(other(report("PAL", {}, { seen: ["Sprite 0: in 80 frames mv ($C029) moves it."] }), report("NTSC", {}, { faults: ["The loop never ends."], seen })).slice(1), ["Fault on NTSC: The loop never ends.", "Only on NTSC, may be wanted: One.", "Only on NTSC, may be wanted: Two.", "And 1 more only on NTSC."]);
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
  assert.match(report.summary, /the program hangs since frame \d/);
  assert.match(report.faults[0], /^The wait at w \(\$C0[0-9A-F]{2}\) for the raster beam never ends: the interrupt handler irq \(\$C0[0-9A-F]{2}\) runs in every frame while line 10\d goes by\.$/);
});

test("a voice whose envelope is all zeros clicks and is gone, one without a waveform is silent", () => {
  const voice = (control) => judged(`*=$c000\nstart: lda #15\n sta $d418\n lda #$20\n sta $d401\n lda #${control}\n sta $d404\nmain: lda #251\nw: cmp $d012\n bne w\nv: cmp $d012\n beq v\n jmp main`, 60).report.seen.join("\n");
  assert.match(voice(0x21), /^Voice 1 is started 1 time, but fades within 8 ms: attack, decay, sustain and release are all 0 \(\$D405\/\$D406\)\.$/m);
  assert.match(voice(0x01), /^Voice 1 is started 1 time, but cannot be heard: no waveform is chosen in \$D404\.$/m);
});
