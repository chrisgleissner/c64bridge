import test from "#test/runner";
import assert from "#test/assert";
import { hasOwnHandler, programCode, selfJumps, walkCode } from "../src/debugger/code.js";
import { analyzeFlow } from "../src/debugger/flow.js";
import { idleLoop } from "../src/debugger/idle.js";
import { nextInstructions } from "../src/debugger/inspect.js";
import { findLogicFaults } from "../src/debugger/logic.js";
import { findSetupFaults } from "../src/debugger/setup.js";
import { summarizeWrites } from "../src/debugger/writes.js";
import { record } from "./helpers/cpuHistory.mjs";

function logic(source, options = {}) {
  const { complete = true, ...rest } = options;
  const run = record(source, { instructions: 3000, ...rest });
  const flow = analyzeFlow(run.entries, run.memory);
  const { faults, remarks } = findLogicFaults(flow, programCode(flow, run.memory), run.symbols, complete);
  return { faults: faults.map((fault) => fault.text), remarks: remarks.map((note) => note.text), run, flow };
}

test("a counted loop whose limit is stepped over is named with the values it took", () => {
  const { faults } = logic("*=$c000\nstart: ldy #1\nl: iny\n iny\n iny\n iny\n cpy #$40\n bne l\n rts");
  assert.match(faults[0], /^CPY #\$40 at l\+4 .* is never equal, so BNE l at l\+6 .* never leaves the loop: Y took 64 values, \$01-\$FD, all odd, in \d+ passes\.$/);
  assert.match(logic("*=$c000\nstart: ldx #1\nl: dex\n dex\n bne l\n rts").faults[0], /^DEX at l\+1 .* never gives 0, .*X took 128 values, \$01-\$FF, all odd/);
  assert.match(logic("*=$c000\nstart: ldx #0\nl: inx\n cpx #0\n bcs l\n rts").faults[0], /is never below, .*X took 256 values/);
});

test("loops that end, that wait, or that run for ever on purpose are no endless loops", () => {
  assert.deepEqual(logic("*=$c000\nstart: ldx #0\nl: inx\n cpx #200\n bne l\nd: jmp d").faults, []);
  assert.deepEqual(logic("*=$c000\nstart: ldy #0\no: ldx #0\nl: dex\n bne l\n dey\n bne o\nd: jmp d").faults, [], "a long delay loop is not finished yet");
  assert.deepEqual(logic("*=$c000\nstart: lda $d012\n cmp #$ff\n bne start\n rts").faults, []);
  assert.deepEqual(logic("*=$c000\nstart: inc pos\n lda pos\n and #63\n cmp #64\n beq over\n jmp start\nover: rts\npos: .byte 0").faults, []);
  const shared = logic("*=$c000\nstart: cli\n ldx #0\nl: inx\n inx\n cpx limit\n bne l\n rts\nlimit: .byte 1\nirq: inc limit\n rti", { irqEvery: 700, memory: { 0xfffe: [0x0c, 0xc0] } });
  assert.deepEqual(shared.faults, [], "an interrupt changes the limit");
});

test("a loop that ends through another exit is no endless loop, however often it runs", () => {
  const print = `*=$c000
start: jsr hello
 jsr hello
 jsr hello
d: jmp d
hello: lda #<text
 ldy #>text
 sta $fb
 sty $fc
 ldy #0
shown: lda ($fb),y
 beq printed
 jsr out
 iny
 bne shown
printed: rts
out: sta $0400,y
 rts
text: .text "SCORE: "
 .byte 0`;
  assert.deepEqual(logic(print, { instructions: 400 }).faults, []);
  assert.deepEqual(logic(print, { instructions: 60 }).faults, [], "in the middle of the first run");
  assert.deepEqual(logic("*=$c000\nmain: ldx #0\nl: lda text,x\n beq done\n sta $0400,x\n inx\n bne l\ndone: lda #1\n sta $d800\n jmp main\ntext: .text \"HELLO\"\n .byte 0").faults, []);
});

test("a loop whose counter is set again in every pass is named with the instruction that sets it", () => {
  const label = logic("*=$c000\nmain: lda #32\nclr: ldx #0\n sta $0400,x\n inx\n cpx #40\n bne clr\n inc $0800\n jmp main").faults;
  assert.match(label[0], /^CPX #\$28 at clr\+6 .* is never equal, so BNE clr .* X was always \$01, in \d+ passes\. LDX #\$00 at clr .* sets X again in every pass\.$/);
  assert.match(logic("*=$c000\nmain: lda #32\nclr: ldx #40\n sta $0400,x\n dex\n bne clr\n jmp main").faults[0], /^DEX at clr\+5 .* never gives 0, .* X was always \$27, .* LDX #\$28 at clr/);
  const lax = "*=$c000\nmain: ldx #0\ncl: ldy idx\n lax table,y\n sta $0400,x\n inx\n cpx #40\n bne cl\n jmp main\nidx: .byte 3\ntable: .byte 1,2,3,4,5";
  assert.match(logic(lax).faults[0], /X was always \$05, .* LAX table,Y at cl\+3 .* sets X again/);
  // Another value may come: from an interrupt, a chip, a called routine or through another exit.
  for (const body of ["w: ldx slot\n lda $0400,x\n cpx #1\n bne w", "w: ldx $d012\n lda $0400,x\n cpx #1\n bne w", "w: ldx #0\n jsr s\n lda $0400,x\n inx\n bne w", "w: ldx #0\n lda $0400,x\n beq o\n inx\n bne w\no: rts", "w: ldx slot\n cpx #1\n bne w"]) {
    const source = `*=$c000\nmain: lda #1\n sta $0400\n sta $0402\n cli\n${body}\n jmp main\ns: rts\nslot: .byte 2\nirq: inc $0500\n lda $0500\n cmp #200\n bcc i\n inc slot\ni: rti`;
    const names = logic(source, { instructions: 1 }).run.names;
    const irq = names.get("irq");
    assert.deepEqual(logic(source, { irqEvery: 700, memory: { 0xfffe: [irq & 255, irq >> 8] } }).faults, [], body);
  }
});

test("a compare whose flags are set again before the branch has no effect", () => {
  assert.match(logic("*=$c000\nstart: ldx #0\nl: lda text,x\n cmp #13\n inx\n bne l\n rts\ntext: .byte 1,2,13").faults[0], /^CMP #\$0D at l\+3 .* has no effect: INX at l\+5 .* before BNE l .* tests them/);
  assert.match(logic("*=$c000\nstart: ldy #3\nl: cpy limit\n lda #0\n beq l\nlimit: .byte 3").faults.join("\n"), /CPY limit at l .* has no effect: LDA #\$00/);
});

test("compares that count: the carry is used, nothing sets the flag, or the compare is a delay", () => {
  for (const source of [
    "start: ldx #9\nl: cpx #5\n dex\n bcs l\n rts",
    "start: ldx #9\nl: cpx #5\n dex\n beq d\n bcs l\nd: rts",
    "start: ldx #9\nl: cpx #5\n txa\n bne n\nn: adc #0\n jmp l",
    "start: ldx #9\nl: cmp $ea\n dex\n bne l\n rts",
    "start: ldx #9\nl: dex\n bne l\n rts",
    "start: ldx #9\nl: cpx #5\n sta $0400\n beq d\n dex\n jmp l\nd: rts",
    "start: ldx #9\nl: cpx #5\n php\n dex\n bne l\n rts",
  ]) assert.deepEqual(logic(`*=$c000\n${source}`, { instructions: 200 }).faults, [], source);
});

test("JMP ($xxFF) says where its high byte came from", () => {
  const { faults } = logic("*=$c000\nstart: lda #0\n sta $30ff\n lda #$c1\n sta $3100\n lda #$c2\n sta $3000\n jmp ($30ff)", { instructions: 8 });
  assert.match(faults[0], /^JMP \(\$30FF\) at start\+15 .* reads the high byte of its target from \$3000, not from \$3100: .* It went to start\+512/);
  assert.deepEqual(logic("*=$c000\nstart: lda #0\n sta $30fe\n lda #$c1\n sta $30ff\n jmp ($30fe)", { instructions: 6 }).faults, []);
});

const HANDLER = (body, main = " lda ($fb),y") => `*=$c000
start: lda #0
 sta $fb
 lda #4
 sta $fc
 ldy #0
 lda #7
 sta $02
 cli
main:${main}
 lda $02
 iny
 jmp main
irq: pha
 tya
 pha
${body}
 pla
 tay
 pla
 rti`;
const clash = (body, main, options = {}) => {
  const probe = record(HANDLER(body, main), { instructions: 1 });
  const irq = probe.names.get("irq");
  const { faults, remarks } = logic(HANDLER(body, main), { irqEvery: 400, memory: { 0xfffe: [irq & 255, irq >> 8] }, ...options });
  return { faults, remarks: remarks.filter((text) => /handler/.test(text)) };
};
const interrupts = (body, main) => clash(body, main).faults;

test("an interrupt handler that overwrites the main program's pointer or temporary is named", () => {
  const [pointer, ...rest] = interrupts(" lda #0\n sta $fb\n lda #$d8\n sta $fc\n ldy #1\n sta ($fb),y");
  assert.match(pointer, /^The IRQ handler irq .* overwrites \$00FC \(STA \$FC at irq\+9 .*\), which the main program sets with STA \$FC at start\+6 .* uses as a pointer in LDA \(\$FB\),Y at main.* went on with the handler's value\. Use another address than \$FB/);
  assert.equal(rest.length, 0, "both bytes of a pointer are one finding");
});

test("a byte that a handler may only pass on, and a clash that did not happen yet, are remarks and no faults", () => {
  const temporary = clash(" lda #3\n sta $02\n ldy $02", " lda ($fb),y\n lda #7\n sta $02\n nop\n nop\n nop\n nop\n nop");
  assert.deepEqual(temporary.faults, []);
  assert.match(temporary.remarks[0], /overwrites \$0002 .* reads again with LDA \$02 .* If that is not meant as a message to the main program/);
  // The handler reads the joystick into a byte that the main program has cleared once.
  assert.deepEqual(clash(" lda $dc00\n eor #$1f\n sta $02\n lda $02").remarks, []);
  // A counter that the main program has cleared once.
  assert.deepEqual(clash(" lda $02\n clc\n adc #1\n sta $02\n ldy $02"), { faults: [], remarks: [] });
  // The main program sets the pointer in every pass; whether the interrupt hits it is a matter of luck.
  const work = `${" nop\n".repeat(60)} lda #0\n sta $fb\n lda #4\n sta $fc\n lda ($fb),y`;
  const rare = clash(" lda #0\n sta $fb\n lda #$d8\n sta $fc\n ldy #1\n sta ($fb),y", ` ${work.trim()}`, { irqEvery: 401 });
  const possible = [...rare.faults, ...rare.remarks];
  assert.equal(possible.length, 1);
  if (rare.faults.length === 0) assert.match(possible[0], /No interrupt came between the two in the history, but it can/);
  // Protected with SEI it cannot.
  assert.deepEqual(clash(" lda #0\n sta $fb\n lda #$d8\n sta $fc\n ldy #1\n sta ($fb),y", ` sei\n lda #0\n sta $fb\n lda #4\n sta $fc\n lda ($fb),y\n cli\n${" nop\n".repeat(20)}`).faults, []);
});

test("a history that starts in a handler counts these instructions as the handler's", () => {
  const source = HANDLER(" lda #0\n sta $fd\n lda #$d8\n sta $fe\n ldy #1\n sta ($fd),y\n lda $fd\n clc\n adc #40\n sta $fd");
  const probe = record(source, { instructions: 1 });
  const irq = probe.names.get("irq");
  const run = record(source, { instructions: 3000, irqEvery: 400, memory: { 0xfffe: [irq & 255, irq >> 8] } });
  const inHandler = (pc) => pc >= irq;
  let begun = 0;
  for (let from = 380; from < 860; from += 1) {
    const flow = analyzeFlow(run.entries.slice(from), run.memory);
    const code = programCode(flow, run.memory);
    assert.deepEqual([...code.main.keys()].filter(inHandler), [], `history from instruction ${from}`);
    assert.deepEqual(findLogicFaults(flow, code, run.symbols, false), { faults: [], remarks: [] });
    if (!inHandler(run.entries[from].pc)) continue;
    begun += 1;
    const frame = flow.frames[flow.steps[0].frame];
    assert.deepEqual([frame.kind, frame.entry, frame.exit !== undefined], ["irq", -1, true]);
  }
  assert.ok(begun > 20);
});

test("a history that starts in an NMI within an IRQ gives each its own frame", () => {
  // The IRQ handler is interrupted by an NMI, played by hand: pc, sp, opcode bytes.
  const step = (pc, sp, bytes, flags = 0x24) => ({ pc, a: 0, x: 0, y: 0, sp, flags, bytes, cycle: 0n });
  const entries = [
    step(0xc200, 0xf0, [0xad, 0x0d, 0xdd]), step(0xc203, 0xf0, [0x40]),
    step(0xc100, 0xf3, [0xee, 0x19, 0xd0]), step(0xc103, 0xf3, [0x40]),
    step(0xc000, 0xf6, [0xea], 0x20), step(0xc001, 0xf6, [0xea], 0x20),
  ].map((entry, index) => ({ ...entry, cycle: BigInt(index * 10) }));
  const memory = new Uint8Array(0x10000);
  memory.set([0x00, 0xc2, 0x00, 0x00, 0x00, 0xc1], 0xfffa);
  const { frames, steps } = analyzeFlow(entries, memory);
  assert.deepEqual(frames.map(({ kind, target, from }) => [kind, target, from]).slice(1), [["irq", 0xc100, 0xc000], ["nmi", 0xc200, 0xc100]]);
  assert.deepEqual(steps.map(({ frame }) => frame), [2, 2, 1, 1, 0, 0]);
});

test("a handler that restores what it uses, or only sends a value, is no clash", () => {
  assert.deepEqual(interrupts(" lda $fb\n pha\n lda #0\n sta $fb\n ldy #1\n lda ($fb),y\n pla\n sta $fb"), []);
  assert.deepEqual(interrupts(" lda #1\n sta $02"), [], "a flag for the main program");
  assert.deepEqual(interrupts(" lda #1\n sta $fd\n ldy $fd"), [], "an address that only the handler uses");
});

test("a sum without CLC is a remark, with the origin of the carry", () => {
  assert.match(logic("*=$c000\nstart: lda #5\n adc #6\nd: jmp d").remarks[0], /^ADC #\$06 at start\+2 .* as it was before the program started: there is no CLC/);
  assert.match(logic("*=$c000\nstart: ldx #4\n cpx #4\n lda #5\n adc #6\nd: jmp d").remarks[0], /uses the carry that CPX #\$04 at start\+2 .* left \(C=1\)/);
  for (const source of ["start: clc\n lda #5\n adc #6\nd: jmp d", "start: ldx #4\n cpx #4\n bcc d\n lda #5\n adc #6\nd: jmp d", "start: sec\n lda #5\n sbc #6\nd: jmp d"]) {
    assert.deepEqual(logic(`*=$c000\n${source}`).remarks, [], source);
  }
  assert.deepEqual(logic("*=$c000\nstart: lda #5\n adc #6\nd: jmp d", { complete: false }).remarks, [], "the history may start later than the program");
});

test("a pointer whose high byte is never incremented is a remark; a correct increment is not", () => {
  const program = (step) => `*=$c000\nstart: lda #$f0\n sta $fb\n lda #$30\n sta $fc\n ldy #0\n ldx #40\nl: sta ($fb),y\n${step}\nn: dex\n bne l\nd: jmp d`;
  assert.match(logic(program(" inc $fb"), { instructions: 200 }).remarks[0], /^INC \$FB at l\+2 .* went from \$FF to \$00, but \$00FC did not change before STA \(\$FB\),Y at l .* add BNE and INC \$FC/);
  assert.deepEqual(logic(program(" inc $fb\n bne n\n inc $fc"), { instructions: 200 }).remarks, []);
  assert.deepEqual(logic(program(" inc $fb\n lda $fb\n sta $fb"), { instructions: 200 }).remarks, [], "the low byte was set again");
});

/** Set-up faults of a program; `io` holds register values by offset from $D000. */
function setup(source, io = {}, complete = true) {
  const run = record(`*=$c000\n${source}`, { instructions: 400 });
  const flow = analyzeFlow(run.entries, run.memory);
  const chips = new Uint8Array(0x1000);
  Object.entries({ 0x18: 0x15, 0xd00: 3, 0xc02: 0xff, ...io }).forEach(([offset, value]) => { chips[Number(offset)] = value; });
  return findSetupFaults(chips, flow, programCode(flow, run.memory), run.symbols, complete).map((fault) => fault.text);
}

test("a keyboard scan with wrong data directions is named; a joystick read is not", () => {
  const scan = "start: lda #$fe\n sta $dc00\nl: lda $dc01\n jmp l";
  assert.match(setup(scan, { 0xc02: 0 })[0], /^LDA \$DC01 at l .* \$DC02=\$00 makes port A an input/);
  assert.match(setup(scan, { 0xc03: 0xff })[0], /\$DC03=\$FF makes port B an output/);
  assert.deepEqual(setup(scan), []);
  assert.deepEqual(setup("start: lda $dc01\n jmp start", { 0xc02: 0 }), []);
});

test("a voice that cannot be heard is named with the register that is wrong", () => {
  const idle = "start: jmp start";
  const voice = { 0x401: 0x20, 0x404: 0x11, 0x405: 0x09, 0x418: 15 };
  assert.deepEqual(setup(idle, voice), []);
  assert.match(setup(idle, { ...voice, 0x418: 0x10 })[0], /^Voice 1 plays, but the volume in \$D418 is 0 and the program never sets it/);
  assert.match(setup(idle, { ...voice, 0x404: 1 })[0], /no waveform is selected \(\$D404=\$01\)/);
  assert.match(setup(idle, { ...voice, 0x404: 0x19 })[0], /test bit/);
  assert.deepEqual(setup(idle, { ...voice, 0x404: 0x49, 0x406: 0xff }), [], "a constant level for samples through $D418");
  assert.match(setup(idle, { ...voice, 0x404: 0x49, 0x406: 0x0f })[0], /test bit/);
  assert.match(setup(idle, { ...voice, 0x404: 0x19, 0x406: 0xff })[0], /test bit/);
  // A hard restart: the test bit is set for a frame before each note, so the value is one step of a sequence.
  assert.deepEqual(setup("start: lda #$09\n sta $d404\nd: jmp d", { ...voice, 0x404: 0x09 }), []);
  assert.match(setup(idle, { ...voice, 0x404: 9 })[0], /no waveform is selected/);
  assert.match(setup(idle, { ...voice, 0x401: 0 })[0], /frequency is 0/);
  assert.match(setup(idle, { ...voice, 0x405: 0 })[0], /attack, decay and sustain are 0/);
  assert.match(setup("start: lda #$10\n sta $d40b\nd: jmp d")[0], /^Voice 2 never starts: STA \$D40B at start\+2 .* no value with the gate bit/);
  assert.deepEqual(setup("start: lda #$10\n sta $d40b\nd: jmp d", {}, false), [], "the gate may have been set earlier");
  assert.deepEqual(setup("start: lda $d41b\n jmp start", { 0x40f: 0xff, 0x412: 0x81 }), [], "voice 3 as a random generator is silent on purpose");
});

test("the carry of a 16-bit compare is used on purpose; the one of a compare before an addition is not", () => {
  const compare = "*=$c000\nmain: lda pos\n cmp #<1000\n lda pos+1\n sbc #>1000\n bcc main\nd: jmp d\npos: .word 200";
  assert.deepEqual(logic(compare).remarks, []);
  assert.match(logic("*=$c000\nstart: lda #9\n cmp #10\n lda #5\n sbc #1\n sta $0400\nd: jmp d").remarks[0], /SBC #\$01 .* uses the carry that CMP #\$0A .* Use SEC before it/);
});

test("the carry that a shift in another routine left is named, and a rounding with 0 is not", () => {
  const program = (add) => `*=$c000\nstart: lda #3\n jsr half\n lda #5\n ${add}\n sta $0400\nd: jmp d\nhalf: lsr\n rts`;
  assert.match(logic(program("adc #6")).remarks[0], /^ADC #\$06 at start\+7 .* uses the carry that LSR .*at half .* left \(C=1\)/);
  assert.deepEqual(logic(program("adc #0")).remarks, []);
  assert.deepEqual(logic(program("clc\n adc #6")).remarks, []);
  assert.deepEqual(logic("*=$c000\nstart: lda #3\n lsr\n adc #6\nd: jmp d").remarks, [], "a shift and a sum in one routine are often one calculation");
});

test("a pointer whose low byte got a sum that carried is named when it is used without a change of the high byte", () => {
  const program = (after, { sum = "clc\n adc #40", low = 240 } = {}) => `*=$c000\nstart: lda #${low}\n sta $fb\n lda #$04\n sta $fc\n lda $fb\n ${sum}\n sta $fb\n ${after}\n ldy #0\n lda ($fb),y\nd: jmp d`;
  assert.match(logic(program("nop")).remarks[0], /^STA \$FB at start\+13 .* the low byte of a sum that carried \(ADC #\$28 .*\), but \$00FC did not change before LDA \(\$FB\),Y .* 256 too low/);
  assert.match(logic(program("nop", { sum: "sec\n sbc #40", low: 10 })).remarks[0], /a difference that borrowed .* 256 too high/);
  for (const [name, source] of Object.entries({
    "the high byte gets the carry": program("lda $fc\n adc #0\n sta $fc"),
    "a branch on the carry": program("bcc n\n inc $fc\nn: nop"),
    "no carry": program("nop", { low: 10 }),
    "a new high byte": program("lda #5\n sta $fc"),
  })) assert.deepEqual(logic(source).remarks, [], name);
});

test("a second read of the sprite collisions right after a hit is named", () => {
  // The store stands for the chip, which clears the register when it is read.
  const program = (between) => `*=$c000\nstart: lda $d01e\n ldx #0\n stx $d01e\n ${between}\n lda $d01e\nd: jmp d`;
  const hit = { memory: { 0xd01e: [3] } };
  assert.match(logic(program("nop"), hit).remarks[0], /^\$D01E is read twice .* LDA \$D01E at start .* got \$03, LDA \$D01E at start\+9 .* cycles later gets 0/);
  assert.deepEqual(logic(program("nop")).remarks, [], "no hit");
  assert.deepEqual(logic(program("ldy #200\nw: dey\n bne w"), hit).remarks, [], "a look at another part of the picture");
});

test("sprite pointers written for another screen are named", () => {
  const source = "start: lda #$80\n sta $07f8\nd: jmp d";
  assert.match(setup(source, { 0x15: 1, 0x18: 0x35 })[0], /^STA \$07F8 at start\+2 .* the screen is at \$0C00 .* pointers from \$0FF8/);
  assert.deepEqual(setup(source, { 0x15: 1 }), []);
  assert.deepEqual(setup(source, { 0x18: 0x35 }), [], "no sprite is on");
});

test("the store summary shows ranges, repetitions and stray places at one look", () => {
  const run = record("*=$c000\nstart: ldy #0\n sty $fb\n lda #$30\n sta $fc\n ldx #3\nl: tya\n sta ($fb),y\n iny\n bne l\n dex\n bne l\n lda #5\n sta $d020\n ldx #7\nc: sta $d800,x\n dex\n bpl c\n inc lives\nd: jmp d\nlives: .byte 2", { instructions: 4000 });
  const before = Uint8Array.from(run.memory);
  before[run.names.get("lives")] = 2;
  const flow = analyzeFlow(run.entries, run.memory, before);
  const { lines, addresses } = summarizeWrites(flow, run.symbols, { before, loops: 4, chips: 4, single: 3 });
  assert.equal(lines[0], "STA ($FB),Y at l+1: 768x to $3000-$30FF, 3x each, 256 values $00-$FF");
  assert.equal(lines[1], "STA $D800,X at c: 8x to $D800-$D807, value $05");
  assert.equal(lines[2], "chips: $D020=$05");
  assert.match(lines[3], /lives=\$02->\$03/);
  assert.ok(addresses.has(0x30ff) && addresses.has(0xd020));
  const far = record("*=$c000\nstart: ldx #1\nl: lda #1\n sta $03\n lda pages,x\n sta $04\n ldy #0\n tya\n sta ($03),y\n dex\n bpl l\nd: jmp d\npages: .byte $20,$50", { instructions: 60 });
  assert.match(summarizeWrites(analyzeFlow(far.entries, far.memory), far.symbols, { loops: 1, chips: 1, single: 1 }).lines.join("\n"), /2x to \$2001 \$5001/);
});

test("a counter whose old value is not in the history shows its value in memory", () => {
  const run = record("*=$c000\nstart: inc $3000\nd: jmp d", { instructions: 5, memory: { 0x3000: [6] } });
  assert.deepEqual(summarizeWrites(analyzeFlow(run.entries, run.memory), run.symbols, { now: run.memory, loops: 1, chips: 1, single: 1 }).lines, ["single: $3000=$07"]);
});

test("the end of a program is recognized: a provable stop, or a wait for a chip", () => {
  const idle = (source, options = {}) => {
    const run = record(`*=$c000\n${source}`, { instructions: 1500, ...options });
    if (!options.handler) { run.memory[0x0314] = 0x31; run.memory[0x0315] = 0xea; }
    run.memory[0x0318] = 0x47; run.memory[0x0319] = 0xfe;
    return idleLoop(run.entries, run.memory, run.symbols);
  };
  assert.equal(idle("start: lda flag\n beq start\nflag: .byte 0").stuck, true);
  assert.match(idle("start: lda flag\n beq start\nflag: .byte 0").text, /waits at start .* for flag .*, which nothing changes/);
  assert.equal(idle("start: lda $dc01\n and #16\n beq start").stuck, false);
  assert.match(idle("start: lda $dc01\n and #16\n beq start").text, /for \$DC01/);
  assert.equal(idle("start: inc $0400\n jmp start"), undefined, "it still works");
  assert.equal(idle("start: dex\n bne start\n dey\n bne start"), undefined, "a delay");
  assert.equal(idle("start: lda $a2\n beq start"), undefined, "the clock goes on");
  assert.equal(idle("start: cli\nl: lda flag\n beq l\nflag: .byte 0", { handler: true }), undefined, "an interrupt of its own may set the flag");
});

test("the code walk follows branches and calls, stops at data, and finds the ends of the program", () => {
  const run = record("*=$c000\nstart: jsr sub\n beq end\n jmp ($1000)\ndata: .byte $4c,1,2\nend: jmp end\nsub: bne sub\n rts\nhang: bcs hang", { instructions: 1 });
  const code = walkCode(run.memory, [0xc000]);
  assert.ok(code.has(run.names.get("sub")) && code.has(run.names.get("end")) && !code.has(run.names.get("data")) && !code.has(run.names.get("hang")));
  assert.deepEqual(selfJumps(code), [run.names.get("end")], "a branch may not be taken");
  assert.equal(nextInstructions(run.memory, run.names.get("end"), run.symbols, 3), "JMP end");
  assert.equal(nextInstructions(run.memory, 0xc003, run.symbols, 3), "BEQ end / JMP ($1000)");
});

test("an interrupt handler of the program is recognized by its vectors, below the KERNAL too", () => {
  const memory = new Uint8Array(0x10000);
  const vectors = (list) => { for (const [address, value] of list) { memory[address] = value & 255; memory[address + 1] = value >> 8; } };
  memory[1] = 0x37;
  vectors([[0x0314, 0xea31], [0x0318, 0xfe47], [0xfffe, 0xc000], [0xfffa, 0xfe43]]);
  assert.equal(hasOwnHandler(memory, false), false);
  memory[1] = 0x35;
  assert.equal(hasOwnHandler(memory, false), true);
  assert.equal(hasOwnHandler(memory, true), false);
});
