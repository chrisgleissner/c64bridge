// The first line of the report of c64_program run_and_check: what became of the program. A model relies on it, so each way
// a program can go on or end has its text, and a program that hangs is told from one that waits or rests on purpose.
import test from "#test/runner";
import assert from "#test/assert";
import { reportRun } from "../src/testing/review/report.js";
import { judged, replayProgram } from "./helpers/replayModel.mjs";

/** An interrupt at line 100 of each frame, and a program with one wait per frame. */
const FRAME = (body, { irq = " inc tick", data = "", main = "w: lda tick\n beq w\n dec tick" } = {}) => `*=$c000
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
main:
${main}
${body}
 jmp main
irq: lda #1
 sta $d019
${irq}
 jmp $ea81
tick: !byte 0
${data}`;

const outcome = (source, frames = 100) => { const { summary, faults } = judged(source, frames).report; return { summary, faults: faults.join("\n") }; };

/** From pass 60 on the value is not in the table, and the loop forgets to count. */
const SEARCH = (count) => FRAME(` inc pass
 lda pass
 cmp #60
 bcc ok
 ldx #7
find: lda table,x
 cmp #9
 beq ok
${count} jmp find
ok:`, { data: "pass: !byte 0\ntable: !byte 1, 2, 3, 4, 5, 6, 7, 8" });

test("[A:TOOL-110] a main loop that hangs is a fault, also while the interrupt goes on", () => {
  const { summary, faults } = outcome(SEARCH(""), 100);
  assert.match(summary, /^99 frames \(PAL\): the program hangs since frame [56]\d, after 60 passes of its main loop at w \(\$C0[0-9A-F]{2}\); its interrupt irq \(\$C0[0-9A-F]{2}\) came 100 times, to the end\.$/);
  assert.match(faults, /^The loop from find \(\$C0[0-9A-F]{2}\) to find\+\d \(\$C0[0-9A-F]{2}\) never ends: nothing that it tests changes any more\./);
  // The same loop with its count ends, or runs on through the memory; it is no hang.
  assert.doesNotMatch(outcome(SEARCH(" dex\n bmi ok\n"), 100).summary, /hangs/);
});

test("[A:TOOL-110] a hang in the start-up and one in the interrupt handler are named as well", () => {
  const start = outcome("*=$c000\nstart: ldx #0\nfill: lda #32\n sta $0400,x\n cpx #200\n bne fill\n rts", 30);
  assert.match(start.summary, /the program hangs since frame 0\.$/);
  assert.match(start.faults, /^The loop from fill \(\$C002\) to fill\+7 \(\$C009\) never ends/);
  const handler = outcome(FRAME("", { irq: " inc tick\n inc pass\n lda pass\n cmp #60\n bcc i2\ni1: lda pass\n bne i1\ni2:", data: "pass: !byte 0" }), 100);
  assert.match(handler.summary, /the program hangs since frame \d+ in its interrupt handler irq \(\$C0[0-9A-F]{2}\), after \d+ passes of its main loop/);
  assert.match(handler.faults, /^The loop from i1 .* never ends/);
});

test("a last pass that is longer than all before is not called a loop that runs to the end", () => {
  const { summary, faults } = outcome(FRAME(" inc pass\n lda pass\n cmp #60\n bne ok\nlong: inc $c200\n bne long\n inc $c201\n jmp long\nok:", { data: "pass: !byte 0" }), 90);
  assert.match(summary, /^89 frames \(PAL\): the main loop at w .* ran 60 times, once per frame, the last time in frame [56]\d\.$/);
  assert.equal(faults, "");
});

test("a program that waits or rests on purpose does not hang", () => {
  const calm = (source, summary, frames = 80) => { const result = outcome(source, frames); assert.match(result.summary, summary); assert.equal(result.faults, ""); };
  calm(FRAME("", { main: "r: jmp r" }), /the main program rests at r \(\$C0[0-9A-F]{2}\) since frame 0; its interrupt irq/);
  for (const main of ["r: clc\n bcc r", "r: lda #0\n beq r", "r: nop\n jmp r"]) calm(FRAME("", { main }), /the main program only repeats the same loop, r .* to r.*, since frame 0/);
  calm(FRAME("", { main: "r: bne r" }), /the main program rests at r .* since frame 0/);
  // A variable that the interrupt handler can change, although it never did.
  calm(FRAME("", { main: "r: lda go\n beq r", irq: " lda $dc00\n and #16\n bne i\n inc go\ni:", data: "go: !byte 0" }), /the program waits at r \(\$C0[0-9A-F]{2}\) and looks at go \(\$C0[0-9A-F]{2}\) since frame 0/);
  // Nor is it known where a store through a pointer goes.
  calm(FRAME("", { main: "r: lda go\n beq r", irq: " lda $dc00\n and #16\n bne i\n sta ($fb),y\ni:", data: "go: !byte 0" }), /the program waits at r /);
  calm("*=$c000\nr: lda $dc00\n and #16\n bne r\n rts", /the program waits at r \(\$C000\) for the joystick or a key since frame 0\.$/);
  // Without an interrupt nothing can change it.
  assert.match(outcome("*=$c000\n sei\nr: lda $c100\n beq r\n rts", 80).faults, /^The loop from r \(\$C001\) to r\+3 \(\$C004\) never ends/);
  // A long computation comes back to no state that it had.
  calm("*=$c000\n sei\nc: inc $c100\n bne c\n inc $c101\n jmp c", /the main program never waited, and ran between c \(\$C001\) and c\+8 \(\$C009\) at the end\.$/);
});

test("a jump into the reset of the KERNAL is told with its place, and is a fault out of a running loop", () => {
  const reset = (passes) => outcome(FRAME(` inc pass\n lda pass\n cmp #${passes}\n bne ok\ngone: jmp $fce2\nok:`, { data: "pass: !byte 0" }), 90);
  const { summary, faults } = reset(30);
  assert.match(summary, /^The program reset the machine in frame \d+ \(PAL\): gone \(\$C0[0-9A-F]{2}\) went to \$FCE2\.$/);
  assert.equal(faults, "");
  assert.match(reset(70).faults, /^The main loop at w .* ended after 70 passes without an input: gone \(\$C0[0-9A-F]{2}\) went to \$FCE2\.$/);
});

test("an unwanted end of a running loop is a fault, one after an input or of a short program is none", () => {
  const { replay, input } = replayProgram(FRAME(""), 120);
  const report = (more) => reportRun({ replay, diagnoses: [], pictures: [], symbols: input.symbols, ...more });
  replay.returned = { cycle: replay.last, from: 0xc030 };
  const { summary, faults } = report({});
  assert.match(summary, /^The program returned to BASIC in frame 1\d\d \(PAL\), from .*\$C030\); its interrupt irq .* goes on\.$/);
  assert.match(faults.join(), /^The main loop at w \(\$C0[0-9A-F]{2}\) ended after 1\d\d passes without an input: .*\$C030\) returned to BASIC\.$/);
  assert.deepEqual(report({ played: replay.completed - 10 }).faults, []);
  assert.deepEqual(report({ played: Number.POSITIVE_INFINITY }).faults, []);
  const short = replayProgram(FRAME(""), 30);
  short.replay.returned = { cycle: short.replay.last, from: 0xc030 };
  assert.deepEqual(reportRun({ replay: short.replay, diagnoses: [], pictures: [], symbols: short.input.symbols }).faults, []);
});

test("pushes that go over the end of the stack are a fault, a stack that only grows is none", () => {
  const leak = (count) => FRAME(Array.from({ length: count }, () => " pha").join("\n"));
  assert.match(outcome(leak(4), 100).faults, /^The stack is full in frame \d+: the push at .* goes over its end and overwrites the oldest entries\.$/m);
  const { report } = judged(leak(1), 100);
  assert.deepEqual(report.faults, []);
  assert.match(report.seen.join("\n"), /^The stack grows/m);
});

/** A text is erased and drawn again while the beam is on it. */
const FLICKER = (place, port) => `*=$8000
start: sei
 lda #${port}
 sta $01
 jmp begin
 *=${place}
begin:
 lda #$1b
 sta $d011
main: lda #40
w: cmp $d012
 bne w
 ldx #39
 lda #$20
c: sta $0400,x
 dex
 bpl c
 ldx #0
d2: ldy #40
d1: dey
 bne d1
 inx
 cpx #12
 bne d2
 ldx #39
d: lda text,x
 sta $0400,x
 dex
 bpl d
 jmp main
text: !fill 40, 1`;

test("code in the RAM below a ROM that is switched off is code of the program", () => {
  const seen = (...how) => judged(FLICKER(...how), 60).report.seen.map((text) => text.replace(/\$[0-9A-F]{4}/g, "#"));
  const [text] = seen("$9000", "$37");
  assert.match(text, /^Text: c .* erases 40 characters, which are drawn again only after the beam has passed them/);
  assert.deepEqual(seen("$a000", "$36"), seen("$9000", "$37"));
});

test("a BRK is found although a second interrupt for a stable raster sets the stack pointer", () => {
  const source = `*=$c000
start: sei
 lda #$35
 sta $01
 lda #<irq1
 sta $fffe
 lda #>irq1
 sta $ffff
 lda #100
 sta $d012
 lda #$1b
 sta $d011
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #1
 sta $d01a
 sta $d019
 cli
main: inc $02
 bne main
 inc $03
 lda $03
 cmp #40
 bne main
 jsr gone
 jmp main
gone: inc $04
bad: !byte 0
 nop
 rts
irq1: pha
 txa
 pha
 lda #<irq2
 sta $fffe
 inc $d012
 asl $d019
 tsx
 cli
${" nop\n".repeat(24)}
irq2: txs
 lda #<irq1
 sta $fffe
 lda #100
 sta $d012
 asl $d019
 pla
 tax
 pla
 rti
 !align 255, 0`;
  const { summary, faults } = outcome(source, 80);
  assert.match(summary, /^The program crashed with BRK in frame \d+ \(PAL\)\.$/);
  assert.match(faults, /BRK at bad \(\$C0[0-9A-F]{2}\).* took it for an interrupt, because it does not test the B flag/);
  assert.equal(outcome(source.replace("bad: !byte 0", "bad: nop"), 80).faults, "");
  // With less time for the second interrupt the handler of the BRK runs into the code of that one, with the pointer as it is.
  assert.match(outcome(source.replace(/(?: nop\n){24}/, " nop\n".repeat(14)), 80).faults, /BRK at bad /);
});

test("a main loop that runs more than once in the awaited line is counted with every pass", () => {
  const { report } = judged("*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n inc $c100\n jmp main", 60);
  const passes = Number(/ ran (\d+) times, to the end\.$/.exec(report.summary)?.[1]);
  assert.ok(passes > 100, report.summary);
  assert.match(report.seen.join("\n"), /^The main loop runs more than once in \d+ frames, first in frame 25: it is back at its wait w \(\$C007\) while the awaited line still goes by\.$/m);
  // The second pass comes back in the same line, the third one later: two passes in each frame.
  const twice = judged("*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n inc $c100\n bit $ea\n bit $ea\n bit $ea\n jmp main", 60).report;
  assert.ok(Number(/ ran (\d+) times, to the end\.$/.exec(twice.summary)?.[1]) > 110, twice.summary);
  // A pass that is shorter than a raster line, and waits then.
  assert.match(outcome(FRAME(""), 60).summary, /the main loop at w \(\$C0[0-9A-F]{2}\) ran (?:59|60) times, once per frame, to the end\.$/);
});

test("[A:TOOL-110] an interrupt that nobody acknowledges leaves the main program no time, and that is a fault", () => {
  const program = (ack) => FRAME(" inc $0400", { main: "" }).replace(" lda #1\n sta $d019\n", ack).replace("irq: lda #1\n sta $d019\n", `irq: ${ack}`);
  const { summary, faults } = outcome(program(""), 200);
  assert.match(summary, /^199 frames \(PAL\): the main program stands still since frame [01], because its interrupt irq \(\$C0[0-9A-F]{2}\) takes all the time\.$/);
  assert.match(faults, /^The IRQ handler irq \(\$C0[0-9A-F]{2}\) is entered again right after its RTI .* The interrupt is not acknowledged: it never writes \$D019 \(VIC\)\.$/);
  assert.equal(outcome(program("lda #1\n sta $d019\n"), 200).faults, "");
});
