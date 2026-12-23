import test from "#test/runner";
import assert from "#test/assert";
import { analyzeFlow, effectText, instructionText, place, symbolAt } from "../src/debugger/flow.js";
import { findFaults, hotLoop } from "../src/debugger/findings.js";
import { summarizeWrites } from "../src/debugger/writes.js";
import { record } from "./helpers/cpuHistory.mjs";

const faults = (run) => findFaults(analyzeFlow(run.entries, run.memory), run.symbols, run.memory);
const kinds = (run) => faults(run).map((finding) => finding.kind);
const one = (run, kind) => {
  const found = faults(run).filter((finding) => finding.kind === kind);
  assert.equal(found.length, 1, `${kind}: ${JSON.stringify(faults(run), null, 1)}`);
  return found[0].text;
};

test("the effective address, the value and the cycles match the bus of an independent 6502", () => {
  const run = record(`*=$c000
start: lda #<table
 sta $fb
 lda #>table
 sta $fc
 ldy #3
 lda ($fb),y
 sta buf,y
 ldx #$f0
 lda table,x
 inc buf+3
 dec $fb
 ldy #1
 lda ($fb),y
 sty $10
 lsr buf+3
 stx $20,y
 ldx #2
 lda ($f9,x)
 jmp start
table: .byte 9,8,7,6
buf: .fill 8,0`, { instructions: 200 });
  const flow = analyzeFlow(run.entries, run.memory);
  let checked = 0;
  flow.steps.forEach((step, index) => {
    if (index === flow.steps.length - 1) return;
    assert.equal(step.cycles, Number(run.entries[index + 1].cycle - run.entries[index].cycle));
    assert.equal(step.stolen, 0, `${instructionText(step, run.symbols)} own cycles`);
    if (!step.access) return;
    const bus = run.accesses[index];
    const last = bus[bus.length - 1];
    assert.equal(step.ea, last.address, `${index} ${instructionText(step, run.symbols)}`);
    if (step.value !== undefined) assert.equal(step.value, last.data, `${index} ${instructionText(step, run.symbols)}`);
    checked += 1;
  });
  assert.ok(checked > 100, `${checked} accesses checked`);
});

test("an indexed operand keeps its label and its index", () => {
  const run = record("*=$c000\nstart: ldx #8\ncb: sta buf,x\n lda (ptr),y\n jmp (vec)\nbuf: .fill 8,0\nlives: .byte 3\nptr=$fb\nvec: .word start", { instructions: 4 });
  const { steps } = analyzeFlow(run.entries, run.memory);
  assert.deepEqual(steps.map((step) => instructionText(step, run.symbols)), ["LDX #$08", "STA buf,X", "LDA (ptr),Y", "JMP (vec)"]);
  assert.equal(effectText(steps[1], run.symbols), "to lives ($C012)=$00");
  assert.equal(place(0xd012, run.symbols), "$D012 raster");
});

const IRQ = (body, main = "main: jmp main") => `*=$c000
start: lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 cli
${main}
irq: ${body}
 rti
count: .byte 0`;

test("a handler that changes a register is named with the instruction and the interrupted code", () => {
  const text = one(record(IRQ("pha\n ldy #5\n sty $d020\n sta $d019\n pla", "main: ldy #0\nfill: iny\n cpy #200\n bne fill\n jmp main"), { irqEvery: 50 }), "irq_changes_register");
  assert.match(text, /IRQ handler irq .* returns with Y changed .*LDY #\$05 at irq\+1/);
  assert.match(text, /\(\d+ of \d+ interrupts\)/);
  assert.deepEqual(kinds(record(IRQ("pha\n tya\n pha\n ldy #5\n sta $d019\n pla\n tay\n pla"), { irqEvery: 50 })), []);
});

test("a second interrupt that ends the first one returns to the main program, not into the first one", () => {
  const vector = (label) => `lda #<${label}\n sta $fffe\n lda #>${label}\n sta $ffff\n`;
  // The main program uses the stack, so that the pointer of one interrupt is that of another moment.
  const stable = IRQ(`pha\n txa\n pha\n tya\n pha\n ${vector("irq2")} tsx\n cli\nrest: jmp rest\nirq2: txs\n ${vector("irq")} ldx #9\n ldy #9\n pla\n tay\n pla\n tax\n pla`, "main: jsr sub\n iny\n jmp main\nsub: pha\n iny\n pla\n rts");
  assert.deepEqual(kinds(record(stable, { irqEvery: 50, instructions: 2000 })), []);
});

test("an interrupt that is not acknowledged is reported, one that is acknowledged is not", () => {
  const text = one(record(IRQ("inc $d020"), { irqEvery: 50, irqHeld: true }), "irq_not_acknowledged");
  assert.match(text, /neither writes \$D019 \(VIC\) nor reads \$DC0D/);
  assert.deepEqual(kinds(record(IRQ("inc $d020\n asl $d019"), { irqEvery: 50, irqHeld: true })), []);
});

test("an interrupt right after the wrong return does not hide it, at any moment it can arrive", () => {
  const handler = { 0xfffe: [0x00, 0x20], 0x2000: [0x48, 0xee, 0x20, 0xd0, 0x68, 0x40] }; // PHA, INC $D020, PLA, RTI
  const source = (last) => `*=$c000
start: ldx #0
 cli
again: jsr sub
 jmp again
sub: inx
 txa
 pha
 cpx #5
 beq early
 pla
 rts
early: ${last}`;
  let directly = 0;
  for (let irqEvery = 7; irqEvery < 60; irqEvery += 1) {
    const run = record(source("rts"), { instructions: 400, irqEvery, memory: handler });
    const early = run.names.get("early");
    const wrong = run.entries.findIndex((entry) => entry.pc === early);
    if (run.entries[wrong + 1].pc === 0x2000) directly += 1;
    // The program is lost after the return, so the history ends when it goes on there.
    const { entries } = run;
    entries.length = wrong + 6;
    assert.match(one(run, "return_to_wrong_address"), /RTS at early .*returns to \$0506.*PHA at sub\+2/, `interrupt every ${irqEvery}`);
    const correct = record(source("pla\n rts"), { instructions: 200, irqEvery, memory: handler });
    assert.deepEqual(faults(correct).filter(({ kind }) => kind === "return_to_wrong_address"), [], `correct program, interrupt every ${irqEvery}`);
  }
  assert.ok(directly > 0, "at least one interrupt arrived directly after the RTS");
});

test("a push without a pull is named as the cause of the wrong return address", () => {
  const run = record(`*=$c000
start: ldx #0
again: jsr sub
 jmp again
sub: inx
 txa
 pha
 cpx #40
 bne skip
 jmp out
skip: pla
 rts
out: lda #1
 sta $d020
 rts`, { instructions: 365 });
  assert.match(one(run, "return_to_wrong_address"), /RTS at out\+5 .*PHA at sub\+2/);
});

test("a jump through a table of pushed addresses is not a fault", () => {
  assert.deepEqual(kinds(record("*=$c000\nstart: jsr go\n jmp start\ngo: lda #>(there-1)\n pha\n lda #<(there-1)\n pha\n rts\nthere: rts", { instructions: 100 })), []);
});

test("a loop that leaves bytes on the stack is reported with the bytes per pass and the push", () => {
  const text = one(record("*=$c000\nstart: lda #1\nloop: pha\n inc $d020\n jmp loop", { instructions: 90 }), "stack_drift");
  assert.match(text, /grows by 1 byte\(s\) each time the program passes loop/);
  assert.match(text, /PHA at loop/);
});

test("an index that runs into the next variable is reported for stores", () => {
  const text = one(record("*=$c000\nstart: ldx #0\n txa\ncb: sta buf,x\n inx\n cpx #9\n bne cb\n jmp start\nbuf: .fill 8,0\nlives: .byte 3", { instructions: 100 }), "writes_past_label");
  assert.match(text, /STA buf,X at cb .* writes up to buf\+8, but lives \(\$C016\) starts at buf\+8: the index goes 1 byte/);
});

test("a loop that copies or clears several tables at once is no overrun, and one that may be too long is only possible", () => {
  const tables = "\nlow: .fill 4,0\nhigh: .fill 4,0\nstep: .fill 4,0";
  const copy = (count, rest) => record(`*=$c000\nstart: ldx #${count - 1}\ncopy: lda pal,x\n sta low,x\n dex\n bpl copy\n jmp start\npal: .fill 12,1\nntsc: .fill 12,2${tables}${rest}`, { instructions: 100 });
  assert.deepEqual(kinds(copy(12, "\nlives: .byte 3")), []);
  assert.deepEqual(kinds(copy(12, "")), [], "the tables are the last thing of the program");
  assert.deepEqual(kinds(copy(11, "\nlives: .byte 3")), ["possible_overrun"], "it ends in the middle of a table");
  assert.deepEqual(kinds(copy(8, "")), ["possible_overrun"], "one table more than named could be a mistake");
  const clear = (count) => record(`*=$c000\nstart: ldx #${count - 1}\n lda #0\nclear: sta low,x\n dex\n bpl clear\n jmp start${tables}`, { instructions: 100 });
  assert.deepEqual(kinds(clear(12)), ["possible_overrun"]);
  assert.deepEqual(kinds(clear(5)), ["writes_past_label"]);
});

test("the name of a number ends no table, only a place that the program has or uses", () => {
  const found = (use) => {
    const run = record(`SHARK = $0346\nbuf = $0340\n*=$c000\nstart: ldx #7\nclear: sta buf,x\n dex\n bpl clear\n ${use}\n jmp start`, { instructions: 100 });
    const image = { address: 0xc000, bytes: new Uint8Array(0x20), entry: 0xc000 };
    return findFaults(analyzeFlow(run.entries, run.memory), run.symbols, run.memory, { image }).map(({ kind }) => kind);
  };
  assert.deepEqual(found("lda #<SHARK"), []);
  assert.deepEqual(found("lda SHARK"), ["writes_past_label"]);
});

test("decimal mode left on by a subroutine or inherited by a handler is reported; SED ... CLD is not", () => {
  const add = " clc\n lda #9\n adc #1\n";
  assert.match(one(record(`*=$c000\nstart: jsr score\n${add} jmp start\nscore: sed\n rts`, { instructions: 60 }), "decimal_mode"), /ADC #\$01 at start\+6 .*SED at score .*returned without CLD/);
  assert.deepEqual(kinds(record(`*=$c000\nstart: sed\n${add} cld\n jmp start`, { instructions: 60 })), []);
  const inherited = one(record(IRQ("pha\n lda count\n clc\n adc #1\n sta count\n sta $d019\n pla", "main: sed\n nop\n nop\n cld\n jmp main"), { irqEvery: 7 }), "decimal_mode");
  assert.match(inherited, /interrupt does not clear it/);
});

const CONVERT = "lda #0\n sta bcd\n lda #200\n sta work\n ldx #8\n sed\nbit: asl work\n lda bcd\n adc bcd\n sta bcd\n dex\n bne bit\n cld\n jmp main";
const VARIABLES = "\nwork: .byte 0\nbcd: .byte 0";

test("a program that calculates in decimal mode on purpose is no fault, wherever its history begins", () => {
  const { entries, ...run } = record(`*=$c000\nmain: ${CONVERT}${VARIABLES}`, { instructions: 300 });
  for (let from = 0; from < 100; from += 1) assert.deepEqual(faults({ ...run, entries: entries.slice(from) }), [], `from ${from}`);
  // A routine that sets D for its caller, which clears it.
  const helper = record(`*=$c000\nstart: jsr on\n lda n\n clc\n adc #1\n sta n\n cld\n jmp start\non: sed\n rts\nn: .byte 0`, { instructions: 100 });
  for (let from = 0; from < 12; from += 1) for (const to of [30, 31, 32, 33, 34, 35, 36, 37]) {
    assert.deepEqual(faults({ ...helper, entries: helper.entries.slice(from, to) }), [], `from ${from} to ${to}`);
  }
});

test("an interrupt in a decimal calculation is a fault only for a handler of the program that calculates without CLD", () => {
  const program = (handler) => `*=$c000\n cli\nmain: ${CONVERT}\nirq: ${handler}\n rti${VARIABLES}`;
  const run = (handler, memory = {}) => {
    const plain = record(program(handler), { instructions: 1 });
    const irq = plain.names.get("irq");
    return record(program(handler), { instructions: 1500, irqEvery: 37, memory: { 0xfffe: [irq & 0xff, irq >> 8], ...memory } });
  };
  // The KERNAL clock compares with SBC and uses only the carry: $F6AA.
  assert.deepEqual(kinds(run("pha\n jsr $f6aa\n pla", { 0xf6aa: [0x38, 0xe9, 0x01, 0x60] })), []);
  assert.deepEqual(kinds(run("pha\n cld\n lda work\n clc\n adc #1\n pla")), []);
  assert.deepEqual(kinds(run("pha\n sed\n lda #1\n clc\n adc #1\n cld\n pla")), []);
  const wrong = run("pha\n lda work\n clc\n adc #1\n pla");
  assert.match(one(wrong, "decimal_mode"), /ADC #\$01 at irq\+5 .*SED at main\+12 .*the handler needs CLD/);
  // Cut in the handler: whether the program or the handler set D, does not show.
  const inside = wrong.entries.findIndex(({ pc, flags }) => pc === wrong.names.get("irq") + 4 && flags & 8);
  assert.deepEqual(faults({ ...wrong, entries: wrong.entries.slice(inside, inside + 3) }), []);
});

test("I/O and KERNAL accesses with the wrong $01 are reported with the instruction that set it", () => {
  const io = one(record("*=$c000\nstart: lda #$34\n sta $01\nloop: inc $d020\n jmp loop", { instructions: 20 }), "io_not_visible");
  assert.match(io, /INC \$D020 at loop .*\(border\): \$01 is \$34, set by STA \$01 at start\+2/);
  assert.match(one(record("*=$c000\nstart: lda #$35\n sta $01\n jsr $ffd2", { instructions: 3 }), "kernal_not_visible"), /JSR \$FFD2 .*\$35/);
});

test("a run into a zero byte names the jump and the instruction that modified it", () => {
  const run = record(`*=$c000
start: lda #$40
 sta jump+2
jump: jmp there
there: rts`, { instructions: 4 });
  const text = one(run, "ran_into_non_code");
  assert.match(text, /\$00 byte \(BRK\) at .*from JMP .* at jump .*modified by STA jump\+2|modified by STA .* at start\+2/);
});

test("an interrupt that saves a variable, uses it and puts it back is no race; one that leaves another value is", () => {
  const main = "main: lda count\n clc\n adc #1\n sta count\n jmp main";
  const saved = record(IRQ("pha\n lda count\n sta kept\n lda #9\n sta count\n lda kept\n sta count\n sta $d019\n pla", `kept: .byte 0\n${main}`), { irqEvery: 11 });
  assert.deepEqual(faults(saved).filter(({ kind }) => /lost_update|race/.test(kind)), []);
  const changed = record(IRQ("pha\n lda count\n sta kept\n lda #9\n sta count\n sta $d019\n pla", `kept: .byte 0\n${main}`), { irqEvery: 11 });
  assert.match(one(changed, "lost_update"), /count .*STA count at irq/);
});

test("an update that an interrupt overwrites is found, and a protected one is not", () => {
  const handler = "pha\n inc count\n sta $d019\n pla";
  const main = "main: lda count\n clc\n adc #1\n sta count\n jmp main";
  assert.match(one(record(IRQ(handler, main), { irqEvery: 11 }), "lost_update"), /count .*INC count at irq\+1/);
  assert.deepEqual(kinds(record(IRQ(handler, `main: sei\n lda count\n clc\n adc #1\n sta count\n cli\n jmp main`), { irqEvery: 11 })), []);
});

test("the hot loop says what the program waits for", () => {
  const run = record("*=$c000\nstart: sei\nwait: lda flag\n beq wait\n rts\nflag: .byte 0", { instructions: 300 });
  const loop = hotLoop(analyzeFlow(run.entries, run.memory), run.symbols);
  assert.match(loop.text, /wait .*LDA flag \/ BEQ wait .*reads flag .*=\$00; nothing in the recorded history writes it and interrupts are disabled/);
});

test("the hot loop names a register once that it reads twice", () => {
  const run = record("*=$c000\nwait: lda $dd00\n cmp $dd00\n jmp wait", { instructions: 300 });
  assert.match(hotLoop(analyzeFlow(run.entries, run.memory), run.symbols).text, /It reads \$DD00[^,$]*\.$/);
});

test("a label in the zero page names no place outside of it", () => {
  const symbols = new Map([[0x07, "score"], [0x0801, "start"]]);
  assert.equal(symbolAt(0x0401, symbols), undefined);
  assert.equal(symbolAt(0x0100, symbols), undefined);
  assert.equal(symbolAt(0x08, symbols), "score+1");
  assert.equal(symbolAt(0x07, symbols), "score");
  assert.equal(symbolAt(0x0810, symbols), "start+15");
  assert.equal(place(0x0401, symbols), "$0401");
});

/** The decoded instruction at a label. */
const stepAt = (run, label, options = {}) => {
  const { from = 0, initial } = options;
  const flow = analyzeFlow(run.entries.slice(from), run.memory, initial);
  return flow.steps.find((step) => step.pc === run.names.get(label));
};

test("a byte of the stack that a push changes later is not taken from the memory at the end", () => {
  // $01F6 holds 1 at the INC, and 7 at the end.
  const run = record("*=$c000\nstart: lda #1\n pha\nadd: inc $01f6\n pla\n lda #7\n pha\nend: jmp end", { instructions: 9 });
  assert.equal(stepAt(run, "add").value, 2);
  assert.equal(stepAt(run, "add", { from: 2 }).value, undefined);
});

test("a byte that an indirect store changes later is not taken from the memory at the end", () => {
  const run = record("*=$c000\nstart: inc count\n ldy #0\n lda #9\n sta ($fb),y\nend: jmp end\ncount: .byte 4", { instructions: 6, memory: { 0xfb: [0x0c, 0xc0] } });
  assert.equal(run.memory[0xc00c], 9);
  assert.equal(stepAt(run, "start").value, undefined);
  assert.equal(stepAt(run, "start", { initial: Uint8Array.from(run.memory).fill(4, 0xc00c, 0xc00d) }).value, 5);
});

test("the byte below a ROM or a chip is known only while the CPU port shows the RAM", () => {
  const source = (port) => `*=$c000\nstart: lda #${port}\n sta $01\n lda #3\n sta $a000\n sta $d020\nrom: inc $a000\nio: inc $d020\nend: jmp end`;
  const [visible, hidden] = ["$37", "$34"].map((port) => record(source(port), { instructions: 8 }));
  assert.deepEqual(["rom", "io"].map((label) => stepAt(visible, label).value), [undefined, undefined]);
  assert.deepEqual(["rom", "io"].map((label) => stepAt(hidden, label).value), [4, 4]);
  const lines = (run) => summarizeWrites(analyzeFlow(run.entries, run.memory), run.symbols, { loops: 4, chips: 4, single: 4 }).lines.join(" ");
  assert.match(lines(visible), /chips: \$D020=\? \(2x\)/);
  assert.match(lines(hidden), /^single: .*\$D020 border=\$04 \(2x\)/);
});

test("the port of the moment decides what a store reached, and not the port at the end", () => {
  const run = record("*=$c000\nstart: lda #5\n sta $d020\n lda #$34\n sta $01\n lda #6\n sta $d021\nend: jmp end", { instructions: 7 });
  const { lines } = summarizeWrites(analyzeFlow(run.entries, run.memory, Uint8Array.from(run.memory).fill(0x37, 1, 2)), new Map(), { loops: 4, chips: 4, single: 4 });
  assert.equal(lines[0], "chips: $D020=$05");
  assert.match(lines[1], /\$D021 background=\$06/);
});

test("a handler with a stack of its own is still the handler, and a restart from a handler ends it", () => {
  const handler = (body) => record(`*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nirq: pha\n txa\n pha\n ${body}`, { instructions: 90, irqEvery: 40, memory: { 0xfffe: [0x07, 0xc0] } });
  const contexts = (run, label) => {
    const flow = analyzeFlow(run.entries, run.memory);
    return [...new Set(flow.steps.filter((step) => step.pc === run.names.get(label)).map((step) => flow.frames[step.frame].kind))];
  };
  const own = handler("tsx\n stx $02\n ldx #$40\n txs\nwork: inc $0401\n ldx $02\n txs\nafter: pla\n tax\n pla\n rti");
  assert.deepEqual([contexts(own, "work"), contexts(own, "after"), contexts(own, "main")], [["irq"], ["irq"], ["main"]]);
  const restart = handler("ldx #$ff\n txs\nstill: lda #1\n jmp start");
  assert.deepEqual([contexts(restart, "still"), contexts(restart, "main")], [["irq"], ["main"]]);
});

test("a history that begins on the second stack of a handler still shows where the handler ends", () => {
  const source = "*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nirq: pha\n txa\n pha\n tsx\n stx $02\n ldx #$40\n txs\nwork: inc $0401\n ldx $02\n txs\n pla\n tax\n pla\n rti";
  const run = record(source, { instructions: 200, irqEvery: 40, memory: { 0xfffe: [0x07, 0xc0] } });
  const flow = analyzeFlow(run.entries.slice(run.entries.findIndex(({ pc }) => pc === run.names.get("work"))), run.memory);
  const kinds = (label) => [...new Set(flow.steps.filter((step) => step.pc === run.names.get(label)).map((step) => flow.frames[step.frame].kind))];
  assert.deepEqual([kinds("work"), kinds("main")], [["irq"], ["main"]]);
});

test("a routine that runs on two stacks in turn does not make the stack grow", () => {
  // The stacks are 128 bytes apart, so each change of SP can be read as 128 bytes more.
  const run = record("*=$c000\nstart: ldx #$fd\n txs\nmain: jsr sub\n tsx\n stx $02\n ldx #$7d\n txs\n jsr sub\n ldx $02\n txs\n jmp main\nsub: inc $0400\n rts", { instructions: 400 });
  assert.deepEqual(kinds(run), []);
});

test("a handler that acknowledges its source is not blamed when the next interrupt comes at once", () => {
  const run = (body) => {
    const handler = `*=$c000\nstart: cli\nmain: inc $0400\n jmp main\nirq: pha\n ${body}\n pla\n rti`;
    return record(handler, { instructions: 200, irqEvery: 3, memory: { 0xfffe: [0x07, 0xc0] } });
  };
  const found = (body, vicMask, ciaMask) => {
    const { entries, memory, symbols } = run(body);
    const chips = vicMask === undefined ? {} : { chips: { vicMask, cia1: { mask: ciaMask } } };
    return findFaults(analyzeFlow(entries, memory), symbols, memory, chips).filter(({ kind }) => kind === "irq_not_acknowledged").map(({ text }) => text.replace(/.*not acknowledged: /, ""));
  };
  assert.deepEqual(found("lda #1\n sta $d019", 1, 0), []);
  assert.deepEqual(found("asl $d019", 1, 0), []);
  assert.deepEqual(found("lda #1\n sta $d019"), []);
  assert.deepEqual(found("lda #1\n sta $d019", 1, 1), ["it never reads $DC0D (CIA 1)."]);
  assert.deepEqual(found("lda #0\n sta $d019", 1, 0), ["check the value written to $D019: only bits written as 1 are cleared."]);
  assert.deepEqual(found("nop"), ["it neither writes $D019 (VIC) nor reads $DC0D (CIA 1)."]);
});
