// What c64_program run_and_check says about a program that does not come to its first instruction: the cause in the program,
// and not that a clock was not reached. The machine is the model of the C64; programJudgesVice.test.mjs has the same with VICE.
import test from "#test/runner";
import assert from "#test/assert";
import { FrameClockTimeoutError, ProgramCrashError } from "../src/testing/scenario.js";
import { awaited, hasBasicLine, loadsOver, noStartText, start } from "../src/testing/review/start.js";
import { runForReview } from "../src/testing/review/runVice.js";
import { ScriptPlayer } from "../src/testing/review/script.js";
import { judge } from "../src/tools/programReview.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { namesByAddress } from "../src/tools/translation/symbolRegistry.js";
import { FROM_ZERO_PAGE, LEAVES, NO_BASIC_LINE, SYS_ELSEWHERE, UNDER_ROM } from "./fixtures/startCorpus.mjs";
import { replayProgram } from "./helpers/replayModel.mjs";
import { historyFrame, METADATA, reviewMonitor } from "./helpers/reviewMonitor.mjs";

const build = (source) => {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  return { prg, names: namesByAddress(symbols), image: { address: prg[0] | (prg[1] << 8), bytes: prg.subarray(2), entry: prg[0] | (prg[1] << 8) } };
};

/** The report on a program, as the operation makes it. */
async function check(source, steps = []) {
  const { prg, names } = build(source);
  const player = new ScriptPlayer(steps, 60);
  const run = await runForReview(reviewMonitor(source), { prg, frames: 40, player, symbols: names, bootToBasic: async () => ({ promptOk: true }) });
  return { run, report: judge(run, player, names, new Map([[0xa5, "2"]]), 40) };
}

/** A machine that stops at `pc` after the instructions at `before`; `ran` cycles go by until then. */
const machine = (pc, before, ran = 5_000_000) => {
  let cycle = 0;
  return {
    registersGet: async () => [{ id: 3, value: pc }],
    cpuHistoryFrame: async (count) => {
      const entries = before.slice(-count).map((address) => ({ pc: address, a: 0, x: 0, y: 0, sp: 0xf6, flags: 0x20, cycle: BigInt(cycle), bytes: [0xea, 0, 0] }));
      cycle = ran;
      return historyFrame(entries);
    },
  };
};

test("a program that loads over the zero page and never starts gets its load range as the cause", async () => {
  const { image, names } = build(FROM_ZERO_PAGE);
  const late = async () => { throw new FrameClockTimeoutError(0, 20_000); };
  const result = await start(machine(0x02, [0x01]), late, image, image.entry, METADATA);
  assert.deepEqual(result, { kind: "unreached", pc: 0x02 });
  const text = noStartText(result, image, names);
  assert.match(text, /^The program did not start: its PRG loads from \$00A5 to \$0C10, over the zero page, the stack, the input line and variables of BASIC and the vectors at \$0300 to \$0333, which BASIC and the KERNAL need to execute SYS165\. The first byte of the output is fx_a \(\$00A5\)\. The CPU was at \$0002 instead\.$/);

  // A BRK on the way says the same; a machine that has hardly run says nothing about the program.
  assert.deepEqual(await start(machine(0xfe66, [0xff48]), async () => { throw new ProgramCrashError(0, { notes: [] }); }, image, image.entry, METADATA), { kind: "unreached", pc: 0xfe66 });
  await assert.rejects(start(machine(0xe5cd, [0xe5cf], 90_000), late, image, image.entry, METADATA), /did not reach frame 0/);
  await assert.rejects(start(machine(0x02, [0x01]), async () => { throw new Error("read ECONNRESET"); }, image, image.entry, METADATA), /ECONNRESET/);
});

test("the cause of a start that does not come is known after one look, and a slow emulator gets its time", async () => {
  const from = (source, pc, ran) => {
    const { image, names } = build(source);
    const counted = { looks: 0, names, image };
    const wait = async () => { counted.looks += 1; throw new FrameClockTimeoutError(0, 1_000, "the CPU was at $E5CD"); };
    return { counted, result: start(machine(pc, [0xe5cf], ran), wait, image, image.entry, METADATA) };
  };
  const low = from(FROM_ZERO_PAGE, 0x02);
  assert.deepEqual(await low.result, { kind: "unreached", pc: 0x02 });
  assert.equal(low.counted.looks, 1);
  // The CPU runs neither in the program nor in the ROM.
  const away = from("*=$c000\nstart: jmp start", 0x3333);
  assert.deepEqual(await away.result, { kind: "astray", pc: 0x3333 });
  assert.equal(away.counted.looks, 1);
  assert.equal(noStartText({ kind: "astray", pc: 0x3333 }, away.counted.image, away.counted.names), "The program did not start: the CPU never came to $C000, where it begins, and was at $3333 two seconds after the start.");
  // It waits in the ROM, or has hardly run: 20 looks, then the error with the whole time.
  for (const [pc, ran] of [[0xe5cd, 5_000_000], [0x3333, 90_000]]) {
    const slow = from("*=$c000\nstart: jmp start", pc, ran);
    await assert.rejects(slow.result, /did not reach frame 0 within 20000 ms \(the CPU was at \$E5CD\)/);
    assert.equal(slow.counted.looks, 20);
  }
  // The program came to its start after the end of the wait.
  assert.equal(await from("*=$c000\nstart: jmp start", 0xc000, 90_000).result, undefined);
});

test("a program over the vectors starts from the ROM, and one that the CPU slides into has not started", async () => {
  const { image } = build("*=$0326\n !word start\n !fill 12, 0\nstart: jmp start");
  assert.deepEqual(awaited(image, image.entry), { address: 0x0326, end: 0x0336 });
  const reached = (pc, before) => start(machine(pc, before), async () => {}, image, image.entry, METADATA);
  assert.equal(await reached(0x0334, [0xffd2]), undefined);
  assert.deepEqual(await reached(0x0326, [0x0324, 0x0325]), { kind: "unreached", pc: 0x0325 });
  // CHRGET runs in the zero page before every program, so only the start address tells anything there.
  assert.deepEqual(awaited(build("*=$02\n !fill 200, 0").image, 0x02), { address: 0x02 });
  assert.deepEqual(awaited(build(NO_BASIC_LINE).image, 0xa7ae), { address: 0xa7ae });
});

test("the load range alone is a fact and no fault", () => {
  assert.equal(loadsOver(build("*=$0326\n !fill 100, 0").image), "loads from $0326 to $0389, over the vectors at $0300 to $0333");
  assert.equal(loadsOver(build("*=$0400\n !fill 100, 0").image), undefined);
  assert.equal(loadsOver(build("*=$c000\n nop").image), undefined);
});

test("a BASIC line at $0801 is told from code", () => {
  assert.equal(hasBasicLine(build(SYS_ELSEWHERE).image), true);
  assert.equal(hasBasicLine(build(NO_BASIC_LINE).image), false);
  assert.equal(hasBasicLine(build("*=$c000\n nop").image), false);
});

test("a program whose start address holds none of its code did not start, and the report still has a picture", async () => {
  const rom = await check(UNDER_ROM, [{ after: 5, label: "x", expect: [] }]);
  assert.equal(rom.report.summary, "The program did not start (PAL); 1 script step did not run.");
  assert.match(rom.report.faults[0], /^The program did not start: it loads from \$A000 to \$A00A into the RAM below the ROM, and SYS40960 executes what lies in front of it\. /);
  assert.equal(rom.run.pictures.length, 1);

  const { image, names } = build(SYS_ELSEWHERE);
  const other = await start(machine(0xc000, [0xe144]), async () => {}, image, 0xc000, METADATA);
  assert.deepEqual(other, { kind: "unloaded", pc: 0xc000 });
  assert.match(noStartText(other, { ...image, entry: 0xc000 }, names), /^The program did not start: its BASIC line calls SYS49152 \(\$C000\), but the PRG loads only from \$0801 to \$08[0-9A-F]{2}\.$/);
});

test("machine code at $0801 without a BASIC line never ran, whatever BASIC made of it", () => {
  // Another program ran instead, as BASIC does.
  const { replay } = replayProgram("*=$c000\nmain: inc $0400\n jmp main", 10);
  const report = (source) => {
    const { image, names } = build(source);
    return judge({ replay, image, diagnoses: [{ frame: 9, found: { faults: [{ kind: "basic_program_damaged", text: "Corrupt BASIC link at $0801." }], remarks: [] } }], pictures: [], inputs: [], late: false, faults: [], missed: [] }, new ScriptPlayer([], 60), names, new Map([[0x0801, "2"]]), 10);
  };
  assert.deepEqual(report(NO_BASIC_LINE).faults, ["The program did not start: RUN looks for a BASIC line at $0801, but the output begins there with start ($0801, line 2). Put a line such as 10 SYS2061 in front of the code."]);
  // A BASIC program is not executed by the CPU either.
  const basic = report("*=$0801\n !byte $07, $08, $0a, $00, $80, $00, $00, $00");
  assert.deepEqual([basic.faults, basic.seen], [[], ["Corrupt BASIC link at $0801."]]);
});

test("a program that leaves its own memory is named with the instruction that did so, and a constant is no place in the code", async () => {
  const { report } = await check(LEAVES);
  assert.match(report.summary, /^The program crashed with BRK in frame 0 \(PAL\)\.$/);
  assert.match(report.faults[0], /^The CPU executed BRK at \$0002; the program left its memory at off \(\$C004\), which went to \$0002\.$/);

  // A BRK in the program itself is no way out of it.
  assert.equal((await check("*=$c000\nstart: ldx #1\nbad: brk")).report.faults[0], "The CPU executed BRK at bad ($C002).");

  // The RAM behind the program holds what an earlier program left there: a loop. Nothing crashes.
  const { prg, names } = build("*=$c000\nstart: ldx #1\naway: jmp $8000");
  const monitor = reviewMonitor("*=$c000\nstart: ldx #1\naway: jmp $8000");
  monitor.machine.poke(0x8000, [0x4c, 0x00, 0x80]);
  const player = new ScriptPlayer([], 60);
  const run = await runForReview(monitor, { prg, frames: 60, player, symbols: names, bootToBasic: async () => ({ promptOk: true }) });
  const away = judge(run, player, names, new Map(), 60);
  assert.equal(away.summary, "60 frames (PAL): the program left its memory in frame 0 and never came back.");
  assert.equal(away.faults[0], "away ($C002) went to $8000, where nothing was loaded or written.");
});
