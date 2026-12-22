import test from "#test/runner";
import assert from "#test/assert";
import { basicFloat, readBasic } from "../src/debugger/basic.js";
import { diagnose } from "../src/debugger/diagnosis.js";
import { damagedCode } from "../src/debugger/findings.js";
import { callChain, foldedHistory } from "../src/debugger/inspect.js";
import { analyzeFlow } from "../src/debugger/flow.js";
import { describeTrace } from "../src/debugger/trace.js";
import { describeVic } from "../src/debugger/vic.js";
import { basicToPrg } from "../src/tools/translation/basicTokenizer.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { record } from "./helpers/cpuHistory.mjs";
import { KERNAL } from "./helpers/randomProgram.mjs";

/** I/O area as after power-on: bank 0, screen $0400, characters from ROM. */
function chips(values = {}) {
  const io = new Uint8Array(0x1000);
  Object.entries({ 0x11: 0x1b, 0x16: 0xc8, 0x18: 0x15, 0xd00: 0x97, ...values }).forEach(([offset, value]) => { io[Number(offset)] = value; });
  return io;
}

function report(run, extra = {}) {
  const { pc, a, x, y, sp } = run.cpu;
  return diagnose({
    view: { registers: { pc, a, x, y, sp, p: run.cpu.status() }, history: run.entries, memory: run.memory, checkpoints: [] },
    ram: run.memory, io: chips(), symbols: run.symbols, stopped: false, lines: 8, ...extra,
  });
}

test("a wait for a byte that nobody writes is a hang, and names the byte and the reason", () => {
  const result = report(record("*=$c000\nstart: sei\nwait: lda flag\n beq wait\n rts\nflag: .byte 0", { instructions: 1000 }));
  assert.equal(result.verdict, "fault_found");
  assert.match(result.faults[0], /waits in wait \(\$C001\) for flag \(\$C007\) to change, but interrupts are disabled/);
});

test("a handler that took longer than a frame is named with how often and how long it did", () => {
  // 20 times 256 passes of 5 cycles; with the guard only the first call does it.
  const source = (guard) => `*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nirq: ${guard}\n ldy #20\nouter: ldx #0\ninner: dex\n bne inner\n dey\n bne outer\nout: lda #1\n sta $d019\n rti`;
  const notes = (guard, instructions) => (report(record(source(guard), { instructions, irqEvery: 4000, memory: { 0xfffe: [0x07, 0xc0] } })).notes ?? []).filter((note) => /handler/.test(note)).join();
  assert.match(notes("bit $02\n bmi out\n dec $02", 24_000), /IRQ handler .* took 1\.3 frames in one of \d+ calls\. The main program stands still meanwhile/);
  assert.match(notes("nop", 40_000), /took 1\.3 frames \(more than one in \d of \d calls\)\./);
  assert.match(notes("nop", 13_500), /took 1\.\d frames so far\./);
});

test("a wait that an interrupt handler ends is no fault", () => {
  const run = record(`*=$c000
start: cli
wait: lda flag
 beq wait
 lda #0
 sta flag
 jmp wait
flag: .byte 0
irq: inc flag
 rti`, { instructions: 3000, irqEvery: 500, memory: { 0xfffe: [0x0f, 0xc0] } });
  const result = report(run);
  assert.equal(result.verdict, "running", JSON.stringify(result.faults));
});

test("a jump to itself is the end of the program; a frame counter that nothing writes is reported", () => {
  const run = record("*=$c000\nstart: sei\nhere: jmp here\ncount: .word 0", { instructions: 9000 });
  const plain = report(run, { image: { address: 0xc000, bytes: run.memory.slice(0xc000, 0xc004), entry: 0xc000 } });
  assert.equal(plain.verdict, "ended");
  assert.equal(plain.faults, undefined);
  assert.match(plain.notes[0], /has ended: it jumps to itself at here \(\$C001\)\. Interrupts are disabled, .* a trap\. try_run with address "start"/);
  const result = report(run, { frameCounter: 0xc004 });
  assert.equal(result.verdict, "fault_found");
  assert.ok(result.faults.some((fault) => /Nothing wrote the frame counter count/.test(fault)));
});

test("a routine that leaves decimal mode set is found although the SED ran long ago", () => {
  const run = record("*=$c000\nstart: jsr score\nloop: lda pos\n clc\n adc #9\n sta pos\n jmp loop\nscore: sed\n rts\npos: .byte 0", { instructions: 2000 });
  const result = report({ ...run, entries: run.entries.slice(500) });
  assert.match(result.faults[0], /ADC #\$09 at loop\+4 .* decimal mode .*SED at score .* returns at score\+1 .* without CLD/);
});

test("self-modifying code alone is a remark and no fault", () => {
  const result = report(record("*=$c000\nstart: inc loop+1\nloop: lda #0\n sta $0400\n jmp start", { instructions: 1000 }));
  assert.equal(result.verdict, "running");
  assert.match(result.notes[0], /changes the operand of the instruction at loop/);
});

test("a program of any other kind keeps its report below 1.5 KB", () => {
  const result = report(record("*=$c000\nstart: ldx #0\nloop: lda table,x\n sta $0400,x\n inx\n bne loop\n jmp start\ntable: .fill 256,1", { instructions: 8192 }));
  assert.equal(result.verdict, "running", JSON.stringify(result.faults));
  assert.ok(JSON.stringify(result).length < 1500, `${JSON.stringify(result).length} bytes`);
});

test("repeated loops are folded, and a loop longer than the limit shows its end", () => {
  const run = record("*=$c000\nstart: ldx #5\nloop: dex\n bne loop\n nop\nlong: inc $10\n inc $11\n inc $12\n inc $13\n inc $14\n jmp long", { instructions: 60 });
  const { steps } = analyzeFlow(run.entries, run.memory);
  assert.match(foldedHistory(steps.slice(0, 11), run.symbols, 8)[1], /a loop of 2 instruction\(s\), 5 passes/);
  const long = foldedHistory(steps, run.symbols, 4);
  assert.match(long[0], /a loop of 6 instruction\(s\), \d+ passes; the end of the last pass/);
  assert.equal(long.length, 5);
});

test("the KERNAL's interrupt entry takes one line, unless the CPU is in it", () => {
  const run = record("*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nirq: lda #1\n sta $d019\n jmp $ea81", { instructions: 60, irqEvery: 40, memory: { ...KERNAL, 0x0314: [0x07, 0xc0] } });
  const { steps } = analyzeFlow(run.entries, run.memory);
  const first = steps.findIndex((step) => step.pc === 0xff48);
  const inside = steps.findIndex((step) => step.pc === 0xff58);
  assert.ok(first > 0 && inside > first);
  const after = foldedHistory(steps.slice(0, inside + 3), run.symbols, 4);
  assert.match(after[0], new RegExp(`^-- the KERNAL's interrupt entry, ${inside - first + 1} instructions at \\$FF48-\\$FF58$`));
  assert.match(after[1], /irq .*LDA #\$01/);
  assert.doesNotMatch(foldedHistory(steps.slice(0, inside + 1), run.symbols, 4).join(), /entry/);
});

test("the call chain lists real JSRs only and leaves the ROM callers of SYS out", () => {
  const memory = new Uint8Array(0x10000);
  memory.set([0x20, 0x00, 0xc1], 0xc000);
  memory.set([0x20, 0x00, 0xc0], 0xa7e7);
  memory.set([0x02, 0xc0, 0x34, 0x12, 0xe9, 0xa7], 0x1f0);
  assert.deepEqual(callChain(memory, 0xef, new Map([[0xc000, "main"], [0xc100, "sub"]]), 8, 0xc100), ["JSR sub at main ($C000)"]);
});

test("the call stack leaves out data that points into the screen and names the interrupt that the CPU is in", () => {
  const symbols = new Map([[0xc000, "main"], [0xc100, "outer"], [0xc200, "sub"], [0xc300, "irq"]]);
  const memory = new Uint8Array(0x10000);
  memory[1] = 0x37;
  memory.fill(0x20, 0x0400, 0x07e8);
  memory.set([0x20, 0x00, 0xc1], 0xc000); // main: JSR outer
  memory.set([0x20, 0x00, 0xc2], 0xc300); // irq: JSR sub
  // From the top: return to main, two pushed data bytes $05 $1E, then P and the interrupted place, then the call in irq.
  memory.set([0x02, 0xc3, 0x20, 0x10, 0xc1, 0x20, 0x05, 0x02, 0xc0], 0x01f0);
  assert.deepEqual(callChain(memory, 0xf4, symbols, 8, 0xc110), ["JSR outer at main ($C000)"]);
  assert.deepEqual(callChain(memory, 0xef, symbols, 8, 0xc200, new Map([[0xf1, "IRQ"]])), ["JSR sub at irq ($C300)", "IRQ from outer+16 ($C110)", "JSR outer at main ($C000)"]);
  // The screen that the VIC shows counts too, and code at $0400 is only found when it is no screen text.
  memory.set([0x97], 0xdd00);
  memory.set([0x35], 0xd018);
  memory.fill(0x20, 0x0c00, 0x0fe8);
  memory.set([0x20, 0x0d, 0x02, 0xc0], 0x01f5);
  assert.deepEqual(callChain(memory, 0xf4, symbols, 8, 0xc110), ["JSR outer at main ($C000)"]);
});

/** Memory with a BASIC program at $0801, its variables and a message on the screen. */
function basicMemory(source, { message, line = 0, variables = [] } = {}) {
  const memory = new Uint8Array(0x10000);
  const prg = basicToPrg(source);
  memory.set(prg.subarray(2), 0x0801);
  const end = 0x0801 + prg.length - 2;
  memory.set([0x01, 0x08, end & 0xff, end >> 8], 0x2b);
  memory.set(variables, end);
  const after = end + variables.length;
  memory.set([after & 0xff, after >> 8], 0x2f);
  memory.set([line & 0xff, line >> 8], 0x39);
  memory[0x0288] = 4;
  memory.fill(0x20, 0x0400, 0x07e8);
  if (message) memory.set([...message].map((c) => (c >= "A" && c <= "Z" ? c.charCodeAt(0) - 64 : c.charCodeAt(0))), 0x0428);
  return memory;
}

test("BASIC names with the same first two characters are reported with their lines", () => {
  const result = readBasic(basicMemory('10 PLAYER=1\n20 PLANET$="X"\n30 PLOT=2\n40 REM PLUS\n50 PRINT "PLAN"', { line: 30 }), false);
  assert.equal(result.state, "running line 30");
  assert.deepEqual(result.findings.map((finding) => finding.text), ["PLAYER (first in line 10) and PLOT (first in line 30) are the same variable: BASIC uses only the first two characters, PL. Rename one."]);
});

test("a syntax error names the keyword inside the variable name", () => {
  const result = readBasic(basicMemory("10 SCORE=5", { message: "?SYNTAX  ERROR IN 10" }), true);
  assert.equal(result.state, "stopped with ?SYNTAX ERROR IN 10");
  assert.match(result.findings[0].text, /^\?SYNTAX ERROR IN 10: SCORE=5\. SCORE contains the keyword OR/);
  const crunched = readBasic(basicMemory("10 FORI=1TO5:PRINTI:NEXTJ=", { message: "?SYNTAX  ERROR IN 10" }), true);
  assert.equal(crunched.findings[0].text, "?SYNTAX ERROR IN 10: FORI=1TO5:PRINTI:NEXTJ=.");
});

test("BASIC variables are decoded: float, integer and string", () => {
  assert.equal(basicFloat(Uint8Array.of(0x82, 0x49, 0x0f, 0xda, 0xa1)), 3.14159265);
  assert.equal(basicFloat(Uint8Array.of(0x81, 0x80, 0, 0, 0)), -1);
  const text = [0x48, 0x49];
  const variables = [0x41, 0, 0x84, 0x20, 0, 0, 0, 0xc2, 0x80, 0xff, 0xfe, 0, 0, 0, 0x43, 0x80, 2, 0x00, 0x90, 0, 0];
  const memory = basicMemory("10 A=1", { variables });
  memory.set(text, 0x9000);
  assert.equal(readBasic(memory, true).variables, 'A=10 B%=-2 C$="HI"');
});

test("the VIC report names an empty character set, an empty sprite and a sprite in character ROM", () => {
  const ram = new Uint8Array(0x10000);
  const at = { 0: 100, 1: 100, 2: 100, 3: 100 };
  const texts = (io) => describeVic(io, ram).findings.map((finding) => finding.kind);
  assert.deepEqual(texts(chips()), []);
  // Blank characters behind an empty screen are a background for sprites; behind a text they are a mistake.
  assert.deepEqual(texts(chips({ 0xd00: 0x96 })), []);
  ram[0x4400] = 1;
  assert.deepEqual(texts(chips({ 0xd00: 0x96 })), ["vic_empty_charset"]);
  assert.deepEqual(texts(chips({ 0xd00: 0x96, 0x11: 0x0b })), [], "the display is off");
  ram[0x07f8] = 0x40;
  ram[0x07f9] = 0x0d;
  assert.deepEqual(texts(chips({ ...at, 0x15: 3 })), ["vic_empty_sprite", "vic_sprite_in_rom"]);
  assert.deepEqual(texts(chips({ ...at, 1: 255, 0x15: 1 })), [], "a sprite outside the picture");
  ram[0x0340] = 1;
  assert.deepEqual(texts(chips({ 0x15: 2 })), []);
  // The pattern of RAM after power-on is no picture, also with a flipped bit; a hollow box of $FF and $00 is one.
  for (let n = 0; n < 63; n += 1) ram[0x2000 + n] = (n + 2) & 4 ? 0xff : 0;
  ram[0x2007] = 0x80;
  ram[0x07f8] = 0x80;
  assert.deepEqual(texts(chips({ ...at, 0x15: 1 })), ["vic_empty_sprite"]);
  for (let n = 0; n < 63; n += 1) ram[0x2000 + n] = n < 3 || n >= 60 || n % 3 !== 1 ? 0xff : 0;
  assert.deepEqual(texts(chips({ ...at, 0x15: 1 })), []);
});

test("an empty screen is a fault only for a program that writes its text to another one", () => {
  const boot = { 0x0400: new Array(1000).fill(0x20), 0x5008: new Array(64).fill(0x3c) };
  const faults = (source, io, options = {}) => report(record(source, { instructions: 3000, memory: { ...boot, ...options.memory } }), { io: chips(io), ...options.input }).faults;
  const clear = (page) => `*=$c000\nstart: ldx #0\n txa\nl: sta ${page},x\n inx\n bne l\nm: jsr sub\n jmp m\nsub: inc $d000\n rts`;
  // An own character set with an empty character 0, and a screen that is cleared with it.
  assert.equal(faults(clear("$4800"), { 0xd00: 0x96, 0x18: 0x25 }), undefined);
  // A multicolour bitmap with black colours.
  assert.equal(faults(clear("$4400"), { 0xd00: 0x96, 0x18: 0x18, 0x11: 0x3b, 0x16: 0xd8 }), undefined);
  // The screen was moved, and the text still goes to $0400: by an own store, by a store below it with an index, and with CHROUT.
  for (const source of [clear("$0400"), clear("$03f0")]) assert.match(faults(source, { 0xd00: 0x96, 0x18: 0x25 })[0], /shows the screen at \$4800 .* holds no text; \$0400 does/);
  const print = "*=$c000\nstart: lda #65\n jsr $ffd2\n jmp start";
  const kernal = { 0xffd2: [0x60], 0x0288: [4] };
  assert.match(faults(print, { 0xd00: 0x96, 0x18: 0x25 }, { memory: kernal })[0], /holds no text/);
  assert.equal(faults(print, { 0xd00: 0x96, 0x18: 0x25 }, { memory: { ...kernal, 0x0288: [0x48] } }), undefined);
});

test("a trace groups its hits by instruction and caller, with values and raster lines", () => {
  const hit = (who, value, line, from) => ({ who, value, address: 0xc042, from, cycle: 0, registers: { pc: 0, a: value, x: 0, y: 0, sp: 0xf5, p: 0x20, line, cycle: 1 } });
  const options = { start: 0xc042, end: 0xc042, access: "store", frames: 50, maxHits: 200 };
  const symbols = new Map([[0xc042, "lives"]]);
  const result = describeTrace({ hits: [hit("STA lives at a", 3, 10), hit("DEC lives at b", 2, 20, "JSR b at c"), hit("DEC lives at b", 1, 24, "JSR b at c")], cycles: 19656 * 50, frameCycles: 19656, before: 3, after: 1, ended: "frames" }, options, symbols);
  assert.equal(result.watched, "stores to lives ($C042), $03 -> $01");
  assert.equal(result.by[0], "2x DEC lives at b; value $02 $01; via JSR b at c; raster line 20-24; last A=01 X=00 Y=00 SP=F5 nvbdizc");
  assert.equal(result.first, "STA lives at a=$03, DEC lives at b=$02, DEC lives at b=$01");
  const none = describeTrace({ hits: [], cycles: 19656 * 50, frameCycles: 19656, before: 3, after: 3, ended: "frames" }, options, symbols);
  assert.match(none.note, /No stores to lives \(\$C042\) in 50 frames/);
});

test("[A:TOOL-961b] a trace of a raster effect gives the line and the cycles of each hit in a frame, so that jitter shows", () => {
  const symbols = new Map([[0xc100, "irq"], [0xc150, "bar"], [0xc200, "never"]]);
  const at = (frame, line, cycle, hit) => ({ cycle: 1000 + frame * 19656 + line * 63 + cycle, from: undefined, ...hit, registers: { pc: hit.pc ?? 0, a: 0, x: 0, y: 0, sp: 0xf5, p: 0x20, line, cycle } });
  const frames = [0, 1, 2, 3, 4, 5];
  const record = (hits) => ({ hits, cycles: 19656 * 5, frameCycles: 19656, cyclesPerLine: 63, before: 0, after: 0, ended: "frames" });
  const executed = frames.flatMap((frame) => [at(frame, 50, 3 + frame, { who: "INC", pc: 0xc100 }), at(frame, 52, 20, { who: "NOP", pc: 0xc150 }), at(frame, 150, 62 + frame % 2, { who: "NOP", pc: 0xc150 })]);
  const options = { start: 0xc100, end: 0xc100, starts: [0xc100, 0xc150, 0xc200], access: "execute", frames: 5, maxHits: 200 };
  const result = describeTrace(record(executed), options, symbols);
  assert.equal(result.watched, "execution of irq ($C100), bar ($C150), never ($C200)");
  assert.deepEqual(result.perFrame, ["1x line 50 cycle 4-7: irq ($C100)", "1x line 52 cycle 20: bar ($C150)", "1x line 150 cycle 62 to line 151 cycle 0: bar ($C150)"]);
  assert.equal(result.by, undefined);
  assert.equal(result.note, "Without a hit: never ($C200).");

  const stores = frames.flatMap((frame) => [
    at(frame, 50, 11, { who: "STA $D020 at irq", address: 0xd020, value: 2 }), at(frame, 50, 15, { who: "STA $D021 at irq+3", address: 0xd021, value: frame }),
    ...(frame % 2 ? [at(frame, 200, 1, { who: "STA $D020 at bar", address: 0xd020, value: 0 })] : []),
  ]);
  const written = describeTrace(record([at(0, 1, 1, { who: "STX $D020 at init", address: 0xd020, value: 7 }), ...stores]), { start: 0xd020, end: 0xd021, access: "store", frames: 5, maxHits: 200 }, symbols);
  assert.deepEqual(written.perFrame, [
    "in all 1x line 1 cycle 0: $07 by STX $D020 at init", "1x line 50 cycle 10: $02 by STA $D020 at irq",
    "1x line 50 cycle 14: $01 $02 $03 $04 by STA $D021 at irq+3", "0-1x line 200 cycle 0: $00 by STA $D020 at bar",
  ]);
  const short = describeTrace(record([at(0, 200, 5, { who: "NOP", pc: 0xc150 }), at(1, 50, 5, { who: "INC", pc: 0xc100 })]), options, symbols);
  assert.deepEqual(short.perFrame, ["1x line 50 cycle 5: irq ($C100)", "1x line 200 cycle 5: bar ($C150)"], "parts of two frames count as one");
  // A place that both parts of the two frames hold runs once per frame; one more hit in one of the parts stays a second one.
  const irq = { who: "INC", pc: 0xc100 };
  const bar = { who: "NOP", pc: 0xc150 };
  const twice = describeTrace(record([at(0, 50, 5, irq), at(0, 200, 5, bar), at(1, 50, 9, irq)]), options, symbols);
  assert.deepEqual(twice.perFrame, ["1x line 50 cycle 5-9: irq ($C100)", "1x line 200 cycle 5: bar ($C150)"]);
  const late = describeTrace(record([at(0, 200, 5, irq), at(1, 50, 5, irq), at(1, 200, 5, irq)]), options, symbols);
  assert.deepEqual(late.perFrame, ["1x line 50 cycle 5: irq ($C100)", "1x line 200 cycle 5: irq ($C100)"]);
  const loop = describeTrace(record([0, 1].flatMap((frame) => [10, 40, 70, 100, 130].map((line) => at(frame, line, 5, irq)))), options, symbols);
  assert.deepEqual(loop.perFrame, ["5x line 10 cycle 5 to line 130 cycle 5: irq ($C100)"]);
});

test("code that no longer holds its opcodes is found by following the program from its entry; data and operands do not count", () => {
  const { prg, symbols } = assemblyToPrgDetailed(`*=$c000
start: jsr init
loop: lda count
 bne skip
 inc value
skip: jmp loop
data: .byte 1,2,3
init: lda #0
 rts
count: .byte 0
value: .byte 0`);
  const names = new Map([...symbols].map(([name, address]) => [address, name]));
  const image = { address: 0xc000, bytes: prg.subarray(2), entry: 0xc000 };
  const memory = new Uint8Array(0x10000);
  memory.set(image.bytes, 0xc000);
  memory[symbols.get("data")] = 99;
  memory[symbols.get("init") + 1] = 7; // a self-modified operand
  memory[symbols.get("value")] = 5;
  assert.deepEqual(damagedCode(image, memory, names), []);
  memory[symbols.get("skip")] = 0;
  memory[symbols.get("init") + 2] = 0;
  const [finding] = damagedCode(image, memory, names);
  assert.equal(finding.kind, "code_overwritten");
  assert.match(finding.text, /2 of its instructions .* first at skip \(\$C00B\) \(\$4C -> \$00\), the last at init\+2/);
});

test("overwritten opcodes are a fault of a program that fails, and a remark about one that runs on", () => {
  const source = "*=$c000\nstart: cli\n inc $0400\npatch: nop\n jmp start";
  const run = record(source, { instructions: 400 });
  const image = { address: 0xc000, bytes: run.memory.slice(0xc000, 0xc010), entry: 0xc000 };
  run.memory[run.names.get("patch")] = 0xe8;
  const running = report(run, { image });
  assert.equal(running.verdict, "running");
  assert.ok(running.notes.some((note) => /code was overwritten: 1 of its instructions/.test(note)));
  const dead = record("*=$c000\nstart: lda flag\n beq start\nflag: .byte 0", { instructions: 400 });
  const loaded = { address: 0xc000, bytes: dead.memory.slice(0xc000, 0xc005), entry: 0xc000 };
  loaded.bytes[3] = 0xd0;
  const failed = report(dead, { image: loaded });
  assert.equal(failed.verdict, "fault_found");
  assert.match(failed.faults[0], /code was overwritten/);
});

test("an NMI that the handler never acknowledged is named, because no further one comes", () => {
  const run = record("*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nnmi: inc $0401\n rti", { instructions: 3000, memory: { 0x0318: [0x07, 0xc0] } });
  const cia = (extra) => ({ mask: 0, pending: 0, controlA: 0, controlB: 0, latchA: 0, latchB: 0, ...extra });
  const state = (cia2) => ({ vicMask: 0, vicPending: 0, rasterLine: 0, cia1: cia({}), cia2: cia(cia2) });
  const stuck = report(run, { chips: state({ mask: 1, pending: 1, controlA: 1, latchA: 1024 }) });
  assert.match(stuck.faults[0], /NMI of CIA2 .* nmi \(\$C007\) .*read \$DD0D/);
  assert.equal(report(run, { chips: state({ mask: 1, controlA: 1, latchA: 1024 }) }).verdict, "running");
  // A handler of RTI alone never acknowledges, so that RESTORE has no effect: a common technique and no fault.
  const locked = record("*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nnmi: rti", { instructions: 3000, memory: { 0x0318: [0x07, 0xc0] } });
  const result = report(locked, { chips: state({ mask: 1, pending: 1, controlA: 1, latchA: 1024 }) });
  assert.equal(result.verdict, "running", JSON.stringify(result.faults));
  assert.match(result.notes[0], /handler is only RTI: RESTORE has no effect/);
});

test("a program that left its own code while the ROM goes on running is named", () => {
  const run = record("*=$c000\nstart: jmp $e100", { instructions: 3000, memory: { 0xe100: [0xee, 0, 4, 0x4c, 0, 0xe1] } });
  const image = { address: 0xc000, bytes: run.memory.slice(0xc000, 0xc003), entry: 0xc000 };
  const gone = { ...run, entries: run.entries.slice(500) };
  const result = report(gone, { image });
  assert.equal(result.verdict, "fault_found");
  assert.match(result.faults[0], /None of the last 2500 instructions belongs to the program \(\$C000-\$C002\)/);
  assert.equal(report(run, { image }).verdict, "running");
});

test("code in the RAM below the switched-off KERNAL is the program's own and is checked like any other", () => {
  const source = "*=$e000\nstart: sei\n ldx #0\nmain: pha\n inc $0400\n jmp main";
  const run = record(source, { instructions: 300 });
  run.memory[1] = 0x35;
  const names = () => report(run).faults?.some((fault) => /The stack grows by 1 byte.* PHA at main/.test(fault));
  assert.ok(names(), report(run).faults.join("\n"));
  const image = { address: 0xe000, bytes: run.memory.slice(0xe000, 0xe00a), entry: 0xe000 };
  assert.ok(!report(run, { image }).faults.some((fault) => /None of the last/.test(fault)));
  run.memory[1] = 0x37;
  assert.ok(!names(), "with the KERNAL switched on it would be ROM code");
});

test("the instructions are left out where the loop repeats them, unless the caller asks for them", () => {
  const run = record("*=$c000\nstart: jmp start", { instructions: 3000 });
  assert.equal(report(run).last, undefined);
  assert.ok(report(run, { showLast: true }).last.length > 0);
});

test("the writers of one changed instruction share a note", () => {
  const run = record("*=$c000\nstart: ldx #0\n stx src+1\n lda #$30\n sta src+2\nsrc: lda $3000\n jmp start", { instructions: 60 });
  const { notes } = report(run);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /\(and 1 more\) changes the operand of the instruction at src .*Self-modifying code/);
});

test("BASIC calls its functions through $0054, which is no crash", () => {
  const run = record("*=$c000\nstart: jsr $0054\n jmp start", { instructions: 100, memory: { 0x54: [0x4c, 0x00, 0x20], 0x2000: [0x60] } });
  assert.equal(report(run).faults, undefined);
});

test("a leak that runs around the whole stack page is still a leak", () => {
  const result = report(record("*=$c000\nstart: sei\nmain: pha\n inc $0400\n jmp main", { instructions: 1500 }));
  assert.ok(result.faults.some((fault) => /The stack grows by 1 byte.* 500 passes, around the whole stack page/.test(fault)), result.faults.join("\n"));
});

test("a main loop that jumps to itself is no fault when the program's interrupt does the work; a dark display is mentioned", () => {
  const source = "*=$c000\nstart: cli\nmain: jmp main\nirq: inc $0400\n rti";
  const run = record(source, { instructions: 2000, irqEvery: 500, memory: { 0xfffe: [0x04, 0xc0] } });
  const driven = report(run, { io: chips({ 0x11: 0x0b }) });
  assert.equal(driven.verdict, "running");
  assert.equal(driven.faults, undefined);
  assert.match(driven.notes[0], /display is switched off/);
  assert.equal(report(record(source, { instructions: 2000 })).verdict, "ended");
});

test("a KERNAL file call that failed is named also when its beginning is no longer in the history", () => {
  // A LOAD of 3,000 instructions that ends with error 4.
  const kernal = { 0xffd5: [0xa2, 0, 0xa0, 10, 0xca, 0xd0, 0xfd, 0x88, 0xd0, 0xfa, 0x38, 0xa9, 4, 0x60], 0xffc6: [0x18, 0x60] };
  const text = (rest, { keep = 60, instructions = 8000, crash = false } = {}) => {
    const run = record(`*=$c000\nstart: jsr $ffd5\n${rest}`, { instructions, memory: kernal });
    const back = run.entries.findIndex(({ pc }) => pc === 0xc003);
    const entries = run.entries.slice(back - 20, back + keep);
    if (crash) entries.length = entries.findIndex(({ pc }) => pc === 0x2000) + 1;
    return (report({ ...run, entries, cpu: { ...run.cpu, pc: entries.at(-1).pc, sp: entries.at(-1).sp, status: () => 0x21 } }).notes ?? []).filter((note) => /without a test of the carry/.test(note));
  };
  const copy = "copy: ldx #0\nq: lda $2000,x\n sta $0400,x\n inx\n bne q\nend: jmp end";
  const named = /^LOAD at start \(\$C000\) failed with error 4 \(file not found\), and the program goes on without a test of the carry/;
  assert.match(text(copy, { keep: 400 })[0], named);
  assert.match(text(" jmp $2000", { crash: true })[0], named);
  // Not decided yet, tested at once, tested later, tested by number, and tested in the status.
  assert.deepEqual(text(copy, { keep: 20 }), []);
  assert.deepEqual(text(" bcs start\nend: jmp end"), []);
  assert.deepEqual(text(" sta $fb\n stx $fc\n sty $fd\n lda #0\n sta $d020\n lda #1\n sta $d021\n nop\n nop\n bcs start\nend: jmp end"), []);
  assert.deepEqual(text(" cmp #4\nend: jmp end"), []);
  assert.deepEqual(text(" clc\n lda $90\nend: jmp end"), []);
});
