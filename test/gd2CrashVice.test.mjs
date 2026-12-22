// Crashes in c64_test on a real x64sc: a JAM or a BRK fails a scenario and counts in fuzz with both frame clocks, and a
// program that returns to BASIC or waits passes. Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";

/** Counts frames in $C100 and branches to `ending` at frame 40. */
const source = (ending) => `* = $0801
 .word next, 10
 .byte $9e, "2061", 0
next: .word 0
start: lda #0
 sta $c100
loop: lda #251
on: cmp $d012
 bne on
off: cmp $d012
 beq off
frame: inc $c100
 lda $c100
 cmp #40
 bne loop
finish: ${ending}
`;
const reached = [{ frame: 80, assert: [{ memory: { at: "$c100", type: "u8", equals: 40 } }] }];

test("real VICE: a JAM and a BRK are crashes with both clocks; a return to BASIC and a wait are not", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crash-vice-"));
  const build = (name, ending) => {
    const { prg, symbols } = assemblyToPrgDetailed(source(ending));
    const files = { prgPath: path.join(dir, `${name}.prg`), symbolsFile: path.join(dir, `${name}.lbl`) };
    fs.writeFileSync(files.prgPath, prg);
    fs.writeFileSync(files.symbolsFile, [...symbols].map(([label, address]) => `al C:${address.toString(16).padStart(4, "0")} .${label}`).join("\n"));
    return files;
  };
  await withViceLock(() => realViceSession({ port: 6644, display: ":156", vice }, async (call) => {
    const scenario = (program, frameClock) => call("c64_test", { op: "run_scenario", program, frameClock, maxFrames: 100, timeline: reached });
    for (const [verdict, opcode] of [["jam", ".byte 2"], ["brk", "brk"]]) {
      const program = build(verdict, opcode);
      for (const frameClock of [{ rasterLine: 251 }, { label: "frame" }]) {
        const result = await scenario(program, frameClock);
        assert.equal(result.passed, false, `${verdict} ${JSON.stringify(frameClock)}`);
        const [crash] = result.failed;
        assert.deepEqual([crash.kind, crash.observed.verdict, crash.observed.symbol], ["crash", verdict, "finish"], JSON.stringify(crash));
        assert.ok(crash.frame >= 39 && crash.frame <= 42, `frame ${crash.frame}`);
        const fuzz = await call("c64_test", {
          op: "fuzz", program, frameClock, seed: 1, runs: 1, framesPerRun: 100, stateHash: [{ at: "$00a2", length: 1 }], softlockFrames: 90, outputDir: path.join(dir, "out"),
        });
        assert.deepEqual([fuzz.crashed, fuzz.crashes[0].verdict, fuzz.crashes[0].symbol], [1, verdict, "finish"]);
      }
    }
    for (const [name, ending] of [["rts", "rts"], ["wait", "jmp finish"], ["warm", "jmp ($a002)"], ["brkexit", "ldx #$f0\n txs\n jmp $fe66"], ["cli", "lda #2\n rts"]]) {
      const result = await scenario(build(name, ending), { rasterLine: 251 });
      assert.equal(result.passed, true, `${name}: ${JSON.stringify(result.failed)}`);
    }
    // A label clock cannot go on after the return, and the failure says where the CPU is.
    const returned = await scenario(build("rts2", "rts"), { label: "frame" });
    assert.equal(returned.failed[0].kind, "frameClock");
    assert.match(returned.failed[0].observed, /as at the BASIC prompt after a program has returned/);
  }));
  fs.rmSync(dir, { recursive: true, force: true });
});
