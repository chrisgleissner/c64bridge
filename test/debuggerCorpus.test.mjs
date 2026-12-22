// The findings of c64_debug diagnose for whole programs that run in a model of the C64. A false alarm is worse than
// silence, so no correct program may have a fault, at whatever moment the machine is read.
import test from "#test/runner";
import assert from "#test/assert";
import { diagnose } from "../src/debugger/diagnosis.js";
import { CORRECT, FAULTY } from "./fixtures/debugCorpus.mjs";
import { runProgram } from "./helpers/c64Model.mjs";

const MOMENTS = [30, 33.3, 41.7, 47.45];
const describe = ({ faults = [], notes = [] }) => [...faults, ...notes].join("\n");

for (const [name, source] of Object.entries(CORRECT)) {
  test(`the correct program ${name} has no fault`, () => {
    for (const [index, input] of runProgram(source, { frames: MOMENTS }).entries()) {
      const { verdict, faults } = diagnose(input);
      assert.deepEqual([verdict, faults], ["running", undefined], `after ${MOMENTS[index]} frames`);
    }
  });
}

/** A raster handler that copies rows with two pointers of its own, and an NMI that plays samples through a third. */
const COPY = (line, rows) => `*=$c000
src = $fb
dst = $fd
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #${line}
 sta $d012
 lda #$1b
 sta $d011
 lda #1
 sta $d01a
 sta $d019
 cli
main: inc idle
 jmp main
irq: asl $d019
 lda #<$2000
 sta src
 lda #>$2000
 sta src+1
 lda #<$0400
 sta dst
 lda #>$0400
 sta dst+1
 ldx #${rows}
row: ldy #39
col: lda (src),y
 clc
 adc #1
 sta (dst),y
 dey
 bpl col
 lda src
 clc
 adc #40
 sta src
 bcc r1
 inc src+1
r1: lda dst
 clc
 adc #40
 sta dst
 bcc r2
 inc dst+1
r2: dex
 bne row
 jmp $ea81
idle: .byte 0`;
const SAMPLES = `*=$c000
ptr = $fb
start: sei
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #$c8
 sta $dd04
 lda #0
 sta $dd05
 lda #0
 sta ptr
 lda #$20
 sta ptr+1
 lda #$81
 sta $dd0d
 lda #$11
 sta $dd0e
 cli
main: inc idle
 jmp main
nmi: pha
 tya
 pha
 ldy #0
 lda (ptr),y
 sta $d418
 inc ptr
 bne n
 lda ptr+1
 clc
 adc #1
 and #$3f
 ora #$20
 sta ptr+1
n: lda $dd0d
 pla
 tay
 pla
 rti
idle: .byte 0`;

test("a handler that works with its own pointers has no fault, wherever in it the history starts", { timeout: 120_000 }, () => {
  const programs = [[30, 10], [50, 8], [100, 10], [200, 8], [251, 12]].map(([line, rows]) => [`rows copied at line ${line}`, COPY(line, rows)]);
  for (const [name, source] of [...programs, ["samples", SAMPLES]]) {
    for (const instructions of [8192, 2500]) {
      const frames = Array.from({ length: 20 }, (_, index) => 20 + index * 1.05);
      for (const [index, input] of runProgram(source, { frames, instructions }).entries()) {
        const { verdict, faults, notes } = diagnose(input);
        assert.deepEqual([verdict, faults, notes], ["running", undefined, undefined], `${name}, after ${frames[index]} frames, ${instructions} instructions`);
      }
    }
  }
});

test("a crash through an interrupt names the interrupt and not the instruction before it", () => {
  const [input] = runProgram("*=$c000\nstart: lda #$35\n sta $01\nmain: inc $0400\n jmp main", { frames: [1], instructions: 100_000 });
  assert.match(describe(diagnose(input)), /; an IRQ after (INC \$0400|JMP main) at main\S* \(\$C00\d\) led to \$0000\D.* through its vector\./);
});

for (const [name, { source, named, options }] of Object.entries(FAULTY)) {
  test(`the mistake in the program ${name} is named`, () => {
    for (const input of runProgram(source, options ?? { frames: MOMENTS.slice(0, 3) })) assert.match(describe(diagnose(input)), named);
  });
}
