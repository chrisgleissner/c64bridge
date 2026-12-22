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

test("a crash through an interrupt names the interrupt and not the instruction before it", () => {
  const [input] = runProgram("*=$c000\nstart: lda #$35\n sta $01\nmain: inc $0400\n jmp main", { frames: [1], instructions: 100_000 });
  assert.match(describe(diagnose(input)), /; an IRQ after (INC \$0400|JMP main) at main\S* \(\$C00\d\) led to \$0000\D.* through its vector\./);
});

for (const [name, { source, named, options }] of Object.entries(FAULTY)) {
  test(`the mistake in the program ${name} is named`, () => {
    for (const input of runProgram(source, options ?? { frames: MOMENTS.slice(0, 3) })) assert.match(describe(diagnose(input)), named);
  });
}
