// c64_program run_and_check: every kind of thing that it names is planted once, and the same program without it has none. The programs run in a model of the C64; the runner gets its bytes as VICE sends them.
import test from "#test/runner";
import assert from "#test/assert";
import { PAL, NTSC } from "../src/debugger/timeline.js";
import { addLines, reportRun, reportText } from "../src/testing/review/report.js";
import { parseExpression } from "../src/testing/review/expression.js";
import { isSeen } from "../src/testing/review/picture.js";
import { parsePilot } from "../src/testing/review/pilot.js";
import { runForReview } from "../src/testing/review/runVice.js";
import { judge, otherStandard } from "../src/tools/programReview.js";
import { parseScript, ScriptPlayer } from "../src/testing/review/script.js";
import { different, enlarge, sheet } from "../src/testing/review/sheet.js";
import { groups } from "../src/testing/review/measurement.js";
import { CHECKED } from "./fixtures/reviewCorpus.mjs";
import { judged } from "./helpers/replayModel.mjs";
import { reviewMonitor } from "./helpers/reviewMonitor.mjs";

for (const [name, { good, bad, fault, seen }] of Object.entries(CHECKED)) {
  test(`[A:TOOL-110] run_and_check names the planted fault ${name}, and nothing without it`, () => {
    const { report } = judged(bad);
    if (fault) assert.match(report.faults.join("\n"), fault); else assert.deepEqual(report.faults, []);
    if (seen) assert.match(report.seen.join("\n"), seen);
    const without = judged(good).report;
    assert.deepEqual([...without.faults, ...without.seen], []);
  });
}

test("an interrupt during a wait does not end it", () => {
  // Interrupts at two lines of each frame; only one of them sets the flag that the main program waits for.
  const source = `*=$c000
  sei
  lda #$7f
  sta $dc0d
  lda #<irq
  sta $0314
  lda #>irq
  sta $0315
  lda #$1b
  sta $d011
  lda #100
  sta $d012
  lda #1
  sta $d01a
  cli
main: lda flag
  beq main
  dec flag
  jmp main
irq: inc $d019
  ldx line
  bne low
  inc flag
low: txa
  eor #1
  sta line
  tax
  lda lines,x
  sta $d012
  jmp $ea81
flag: !byte 0
line: !byte 0
lines: !byte 100, 103`;
  const { replay, input } = judged(source, 60);
  const main = [...replay.waits.values()].find(({ start }) => input.symbols.get(start) === "main");
  const frames = main.left.map((cycle) => replay.frameOf(cycle));
  assert.equal(new Set(frames).size, frames.length, frames.join(" "));
  assert.ok(frames.length > 50, `${frames.length}`);
});

test("a program that follows neither the beam nor an interrupt has no change at a fixed place", () => {
  // Its loop takes one cycle more than a frame, with the screen off: the border changes one cycle later each time.
  const free = `*=$c000\n sei\n lda #$0b\n sta $d011\n ldx #0\nw1: dex\n bne w1\n ldx #128\nw2: dex\n bne w2\nmain: inc $d020\n ldy #177\nd2: ldx #21\nd1: dex\n bne d1\n dey\n bne d2\n jmp main`;
  assert.deepEqual(judged(free, 75).report.seen.filter((text) => text.includes("$D020")), []);
});

/** A run through the runner, with the model behind the monitor. */
async function run(source, { script = [], frames = 60, patience = 50, monitor = reviewMonitor(source), ...options } = {}) {
  const { prg, symbols } = monitor.machine;
  const player = new ScriptPlayer(parseScript(script, symbols), patience);
  const result = await runForReview(monitor, { prg, frames, player, bootToBasic: async () => ({ promptOk: true }), symbols: new Map([...symbols].map(([label, address]) => [address, label])), ...options });
  return { result, player, monitor };
}

const GAME = `*=$c000
start: sei
 lda #$1b
 sta $d011
main: lda #251
w1: cmp $d012
 bne w1
 lda $dc00
 and #$10
 bne w2
 inc shots
 lda #7
 sta $0400
w2: lda $d012
 cmp #251
 beq w2
 jmp main
shots: !byte 0`;

test("the runner holds an input for its frames, takes pictures around it and puts the machine back", async () => {
  const progress = [];
  const { result, player, monitor } = await run(GAME, {
    frames: 40, onProgress: (frame) => progress.push(frame),
    script: [{ at: 15, joy2: "fire", hold: 4 }, { after: 10, expect: { shots: 4, $0400: [7], text: "G" } }, { after: 1, expect: { shots: ">=4", noText: "GAME" } }],
  });
  assert.deepEqual(player.failures, []);
  assert.equal(player.expectations, 5);
  assert.equal(result.replay.gap, false);
  assert.deepEqual(result.pictures.map(({ label }) => label), ["start", "fire", "end"]);
  assert.equal(result.inputs[0].label, "fire");
  const joystick = monitor.log.filter((line) => line.startsWith("joy2"));
  assert.match(joystick[0], /^joy2 ef at 1[56]$/);
  assert.match(joystick[1], /^joy2 ff at (19|20)$/);
  assert.equal(monitor.values.get("VICIIFilter"), 1);
  assert.equal(monitor.values.get("MonitorChisLines"), 8192);
  assert.equal(monitor.values.get("JoyPort2Device"), 1);
  // An input is watched for a second, although the run was to end before.
  assert.ok(result.replay.completed >= 75, `${result.replay.completed} frames`);
  assert.ok(progress.length > 3);
});

test("a run that takes too long ends with what it has checked", async () => {
  const { result, player } = await run(GAME, { frames: 5000, mostMs: 1500 });
  assert.equal(result.late, true);
  assert.ok(result.replay.completed < 4900, `${result.replay.completed} frames`);
  assert.match(reportRun({ ...result, symbols: new Map(), failures: player.failures, cut: "not 5,000" }).summary, /^\d+ frames \(PAL\): .*, not 5,000\.$/);
});

test("a long run is stepped in stretches without a gap in the history", async () => {
  const { result } = await run(GAME, { frames: 150 });
  assert.equal(result.replay.gap, false);
  assert.ok(result.replay.completed >= 150 && result.replay.completed < 153, `${result.replay.completed} frames`);
  assert.equal(result.replay.instructions > 400_000, true);
});

test("a missed text and a wrong value are reported with what the machine shows", async () => {
  const { result, player } = await run(GAME, { frames: 30, patience: 10, script: [{ waitFor: "GAME OVER" }, { after: 1, key: "Y" }, { after: 1, expect: { shots: "$02", text: "WON", $0400: "< 3" } }] });
  const report = reportRun({ ...result, symbols: new Map(), failures: player.failures, expectations: player.expectations });
  assert.match(report.faults.join("\n"), /"GAME OVER" did not appear within 10 frames .*the screen shows no text/);
  assert.match(report.faults.join("\n"), /shots \(\$C0[0-9A-F]{2}\) is \$00, expected \$02/);
  assert.match(report.faults.join("\n"), /the text "WON" is not on the screen/);
  assert.match(report.faults.join("\n"), /\$0400 is \$20, expected < \$03/);
});

/** Takes a key, works for some frames, empties the buffer, as after a long command, and shows the key. */
const SLOW_READER = `*=$c000
  lda #0
  sta $c6
  lda #$17
  sta $d018
main:
  lda $c6
  beq main
  lda $0277
  ldy #0
  sty $c6
place: ldx #0
  sta typed,x
  inc place+1
  ldx #60
busy: dey
  bne busy
  dex
  bne busy
  stx $c6
  jmp main
typed: !fill 20, 0`;

test("[A:TOOL-108] a text is typed key by key when the program asks, so none is lost while it works", async () => {
  const { player, monitor, result } = await run(SLOW_READER, { frames: 20, script: [{ at: 5, type: "Bach{RETURN}17" }, { after: 6, expect: { typed: [0xc2, 0x41, 0x43, 0x48, 13, 0x31, 0x37, 0] } }] });
  assert.deepEqual(player.failures, []);
  assert.equal(player.remaining, 0);
  assert.ok(result.replay.completed > 25, `${result.replay.completed} frames`);
  // After the line that starts the program there is one key in the buffer at a time.
  assert.ok(monitor.log.filter((line) => line.startsWith("write c6 ")).slice(1).every((line) => line === "write c6 01"));
});

test("a program that takes no key from the buffer is named, and the script goes on", async () => {
  const { player } = await run("*=$c000\nmain: lda $dc01\n jmp main", { frames: 20, patience: 10, script: [{ type: "ab" }, { after: 1 }] });
  assert.match(player.failures.join("\n"), /did not take key 1 of 2 \(a\) from the KERNAL's buffer within 1\d frames; keys cannot reach a program that reads \$DC01/);
  assert.equal(player.remaining, 0);
});

test("a picture that the script asks for is taken after many inputs, too", async () => {
  const inputs = Array.from({ length: 8 }, () => ({ after: 12, joy2: "fire" }));
  const { result } = await run(GAME, { frames: 150, script: [...inputs, { after: 5, shot: "asked for" }] });
  assert.ok(result.pictures.some(({ label }) => label === "asked for"), result.pictures.map(({ label }) => label).join());
});

test("a crash and a halted CPU end the run at once", async () => {
  const crashed = await run(CHECKED.crash.bad, { frames: 5000, script: [{ at: 300, joy2: "fire" }] });
  assert.equal(crashed.result.replay.end.kind, "brk");
  assert.equal(crashed.player.remaining, 1);
  const jammed = await run("*=$c000\n sei\n ldx #0\nl: inx\n bne l\n jam: !byte $02", { frames: 5000 });
  const report = reportRun({ ...jammed.result, symbols: new Map() });
  assert.match(report.summary, /^The program jammed in frame 0 \(PAL\)\.$/);
  assert.match(report.faults.join("\n"), /JAM/);
});

/** The return addresses that BASIC has on the stack while it waits for a line; the model goes to the wait at once. */
const DIRECT = [0x64, 0xa5, 0x85, 0xa4].map((byte, index) => `lda #${byte}\n sta ${0x1f9 + index}\n`).join(" ");

test("a program that returns to BASIC ends the run, but not when its interrupt goes on", async () => {
  const ended = await run(`*=$c000\n lda #0\n sta $d021\n ${DIRECT} rts`, { frames: 2000 });
  assert.ok(ended.result.replay.completed < 60, `${ended.result.replay.completed} frames`);
  assert.match(reportRun({ ...ended.result, symbols: new Map() }).summary, /^The program returned to BASIC in frame \d \(PAL\)/);
  const goesOn = await run(`*=$c000\n sei\n lda #<irq\n sta $0314\n lda #>irq\n sta $0315\n ${DIRECT} cli\n rts\nirq: inc $0400\n jmp $ea31`, { frames: 40 });
  assert.ok(goesOn.result.replay.completed >= 40, `${goesOn.result.replay.completed} frames`);
});

/** Fills the screen with blanks, writes HELLO and READY. into two rows and goes to the wait of BASIC for a line. */
const PROMPTED = `*=$c000
 ldx #0
 lda #32
clr: sta $0400,x
 sta $0500,x
 sta $0600,x
 sta $0700,x
 inx
 bne clr
 ldx #5
txt: lda hello,x
 sta $0428,x
 lda ready,x
 sta $0478,x
 dex
 bpl txt
 ${DIRECT} rts
hello: !scr "hello "
ready: !scr "ready."`;

const answer = ({ result, player, monitor }) => reportText(judge(result, player, new Map([...monitor.machine.symbols].map(([label, address]) => [address, label])), new Map(), 2000));

test("a program that ends at the prompt is reported with the text of the screen, and a step that waits for the prompt is done", async () => {
  const ended = await run(PROMPTED, { frames: 2000, script: [{ waitFor: "READY.", after: 100, expect: { text: "HELLO" } }] });
  assert.equal(ended.player.remaining, 0);
  assert.deepEqual(ended.player.failures, []);
  assert.equal(ended.player.expectations, 1);
  const text = answer(ended);
  assert.match(text, /^The program returned to BASIC in frame \d \(PAL\)/);
  assert.match(text, /\nScreen at the end:\nHELLO\nREADY\.(\n|$)/);
});

test("a step that waits for a text that the ended program does not show, or that gives an input, has not run", async () => {
  for (const step of [{ waitFor: "GOODBYE", after: 100 }, { waitFor: "READY.", after: 100, joy2: "fire" }]) {
    const ended = await run(PROMPTED, { frames: 2000, script: [step] });
    assert.equal(ended.player.remaining, 1, JSON.stringify(step));
    assert.match(answer(ended), /; 1 script step did not run\./);
  }
});

test("the screen of the other standard is shown only when it differs", () => {
  const report = (screen) => ({ summary: "The program returned to BASIC in frame 1 (NTSC).", faults: [], seen: [], measured: "", ...(screen === undefined ? {} : { screen }) });
  assert.doesNotMatch(otherStandard(report("A\nREADY."), report("A\nREADY."), "NTSC").join("\n"), /Screen/);
  assert.match(otherStandard(report("PAL\nREADY."), report("NTSC\nREADY."), "NTSC").join("\n"), /\nScreen at the end on NTSC:\nNTSC\nREADY\./);
});

test("a long screen keeps its last rows", () => {
  const screen = Array.from({ length: 25 }, (_, row) => `row ${row} `.padEnd(40, "x")).join("\n");
  const text = reportText({ summary: "s", faults: [], seen: [], measured: "", screen });
  assert.ok(text.length < 650, `${text.length}`);
  assert.match(text, /\nScreen at the end \(the last \d+ rows\):\n/);
  assert.match(text, /row 24 x+$/);
});

test("a cancelled run stops and puts the machine back", async () => {
  const controller = new AbortController();
  const monitor = reviewMonitor(GAME);
  await assert.rejects(run(GAME, { monitor, frames: 500, signal: controller.signal, onProgress: (frame) => { if (frame > 5) controller.abort(); } }), /abort/i);
  assert.equal(monitor.values.get("VICIIFilter"), 1);
});

test("a script names its mistakes with their place", () => {
  const symbols = new Map([["lives", 0xc010]]);
  const refused = (step, message) => assert.throws(() => parseScript([step], symbols), message);
  refused({ at: 5, after: 3 }, /script\[0\]: use at alone, or after, waitFor or both/);
  refused({ joy2: "jump" }, /script\[0\]\.joy2: "jump" is not up, down, left, right or fire/);
  refused({ expect: { nolabel: 1 } }, /nolabel/);
  refused({ expect: { lives: "many" } }, /"many" is not a number/);
  refused({ expect: { lives: [300] } }, /each byte must be at most 255/);
  refused({ expect: { text: 5 } }, /expect\.text: must be a string/);
  refused({ key: "a", type: "b" }, /script\[0\]: use one of key and type/);
  refused({ type: "{NOKEY}" }, /Unknown token \{NOKEY\}/);
  assert.throws(() => parseScript([{ at: 50 }, { at: 20 }], symbols), /frame 20 comes before frame 50/);
  assert.equal(parseScript([{ joy1: ["up", "fire"], joy2: "left, fire" }], symbols)[0].label, "up+fire, left, fire");
});

test("relations and words in an expectation", () => {
  const symbols = new Map([["n", 0x20]]);
  const failures = (value, byte = 5) => {
    const player = new ScriptPlayer(parseScript([{ expect: { n: value } }], symbols), 10);
    player.frame(0, { text: () => "", byte: (address) => (address === 0x20 ? byte : 1) });
    return player.failures.length;
  };
  for (const met of ["<6", "> 4", "<=5", ">=5", "!=4", "=5", 5, "$05", 0x105]) assert.equal(failures(met), 0, String(met));
  for (const missed of ["<5", ">5", "<=4", ">=6", "!=5", "=4", 4, 0x205]) assert.equal(failures(missed), 1, String(missed));
});

/** The failures of one expectation on a machine whose memory is `bytes`. */
const unmet = (expect, bytes, labels = { score: 0x20 }, text = "") => {
  const player = new ScriptPlayer(parseScript([{ expect }], new Map(Object.entries(labels))), 10, false);
  player.frame(0, { text: () => text, byte: (address) => bytes[address] ?? 0 });
  return player.failures;
};

test("a relation to a number above 255 compares a word, and word(label) is a value as in a pilot", () => {
  const score = { 0x20: 0x2c, 0x21: 0x05 }; // 1324
  for (const met of [{ score: ">= 1000" }, { score: "> 1323" }, { score: "!= 1000" }, { score: 1324 }, { "word(score)": 1324 }, { "word(score)": "> 200" }, { "score[1]": 5 }, { score: "< 45" }]) assert.deepEqual(unmet(met, score), [], JSON.stringify(met));
  assert.deepEqual(unmet({ score: "<= 1000" }, score), ["Frame 0: score ($0020) is $052C, expected <= $03E8."]);
  assert.deepEqual(unmet({ score: "< 1000" }, score).length, 1);
  assert.deepEqual(unmet({ "word(score)": 5 }, score), ["Frame 0: word(score) is $052C, expected $05."]);
  assert.throws(() => unmet({ "word(score)": [1, 2] }, score), /a list of bytes needs a label or an address/);
});

test("the bits that a register does not have count in no expectation, pilot or watch", () => {
  const io = { 0xd020: 0xfb, 0xd021: 0xf6, 0xd016: 0xc8, 0xd018: 0x15, 0xd019: 0x71, 0xd01a: 0xf1, 0xd800: 0xf1, 0xd012: 0xfb, 0xc000: 0xfb };
  for (const met of [{ $d020: 11 }, { $d020: "= 11" }, { $d021: "< 7" }, { $d016: 8 }, { $d016: 0xc8 }, { $d018: 0x14 }, { $d018: 0x15 }, { $d019: 1 }, { $d01a: 1 }, { $d800: 1 }, { $d012: 0xfb }, { $c000: 0xfb }, { "@$d020": 11 }]) assert.deepEqual(unmet(met, io), [], JSON.stringify(met));
  for (const missed of [{ $d020: 12 }, { $d016: 0x18 }, { $d012: 11 }, { $c000: 11 }]) assert.equal(unmet(missed, io).length, 1, JSON.stringify(missed));
  const machine = { frame: 0, byte: (address) => io[address] ?? 0 };
  for (const [source, value] of [["@$D020", 11], ["@$D020 == 11", 1], ["@$D016 == $C8", 1], ["@$D016 != $C8", 0], ["@$D016 == 8", 1], ["@$D021", 6], ["word($D020)", 0x60b], ["@$C000", 0xfb]]) assert.equal(parseExpression(source, new Map(), "$").value(machine), value, source);
});

test("a wrong label is named with its place and the most similar one", () => {
  const symbols = new Map([["px", 0x20], ["lives", 0x21]]);
  assert.throws(() => parseScript([{}, { expect: { Px: 1 } }], symbols), /\$\.script\[1\]\.expect\.Px: "Px" is no label of the program; did you mean "px"\?/);
  assert.throws(() => parseScript([{ expect: { livs: 1 } }], symbols), /did you mean "lives"\?/);
  assert.throws(() => parseScript([{ expect: { other: 1 } }], symbols), /"other" is no label of the program\.$/);
  assert.throws(() => parseScript([{ expect: { zz: 1 } }], new Map()), /the program has no labels, use an address/);
  assert.throws(() => parsePilot([{ if: "lifes == 0", end: true }], symbols), /"lifes" is no label of the program; did you mean "lives"\?/);
  assert.throws(() => parsePilot([{ set: { Lives: 3 } }], symbols), /pilot\[0\]\.set\.Lives: .*did you mean "lives"\?/);
});

test("a text that goes on in the next row is found, with and without a blank", () => {
  const row = (text) => text.padEnd(40);
  const screen = [row("THE LONG TEXT OF THIS ROOM ENDS WITH A D").slice(0, 40), row("OOR TO THE NORTH"), row("AND A"), row("KEY")].join("\n");
  assert.deepEqual(unmet({ text: ["a door", "door to", "and a key"] }, {}, {}, screen), []);
  assert.equal(unmet({ noText: "a door" }, {}, {}, screen).length, 1);
  assert.equal(unmet({ text: "northand" }, {}, {}, screen).length, 1);
});

test("a step without a time waits for the end of the input before, and after: 0 does not", () => {
  const symbols = new Map([["n", 0x20]]);
  /** Frame and label of each input; `keys(frame)` is the count in the buffer of the KERNAL. */
  const played = (steps, keys = () => 0) => {
    const player = new ScriptPlayer(parseScript(steps, symbols), 100, false);
    const seen = [];
    for (let frame = 0; frame < 200; frame += 1) {
      player.frame(frame, { text: () => "", byte: (address) => (address === 0xc6 ? keys(frame) : frame), asksForKey: () => true, lowerCase: () => false });
      for (const { label } of player.inputs.splice(0)) seen.push(`${frame} ${label}`);
    }
    return { seen, player };
  };
  assert.deepEqual(played([{ joy2: "right", hold: 20 }, { joy2: "left", hold: 20 }, { shot: "end" }]).seen, ["0 right", "22 left", "42 end"]);
  assert.deepEqual(played([{ joy2: "fire" }, { joy2: "fire" }, { after: 0, joy1: "up" }]).seen, ["0 fire", "8 fire", "8 up"]);
  assert.deepEqual(played([{ joy2: "right", hold: 20 }, { after: 5, shot: "on the way" }]).seen, ["0 right", "5 on the way"]);
  // The expectation is unmet when the hold is over: the byte is the number of the frame.
  assert.deepEqual(played([{ joy2: "right", hold: 20 }, { expect: { n: 20 } }]).player.failures, []);
  assert.deepEqual(played([{ key: "a" }, { shot: "taken" }], (frame) => (frame >= 1 && frame < 9 ? 1 : 0)).seen, ['0 key "a"', "9 taken"]);
  // A program that reads the keyboard itself leaves the key in the buffer.
  assert.deepEqual(played([{ key: "a" }, { shot: "left" }], () => 1).seen, ['0 key "a"', "50 left"]);
});

test("the report names the source line once, and stays below its limit", () => {
  assert.equal(addLines("a ($C000) b ($C000) c ($E000)", (address) => (address === 0xc000 ? "12" : undefined)), "a ($C000, line 12) b ($C000) c ($E000)");
  const report = { summary: "S.", faults: Array.from({ length: 6 }, (_, index) => `fault ${index} ${"word ".repeat(80)}`), seen: Array.from({ length: 9 }, (_, index) => `thing ${index}.`), measured: "Looked at: all." };
  const text = reportText(report, ["Pictures: end."]);
  assert.match(text, /^S\.\nFault: fault 0 .*\.\.\.\n/);
  assert.equal(text.match(/^Fault: /gm).length, 4);
  assert.match(text, /\nAnd 2 more\.\nMay be wanted:\n- thing 0\.\n(?:- thing \d\.\n){4}And 4 more\.\nLooked at: all\.\nPictures: end\.$/);
  assert.ok(text.length <= 1800, `${text.length} characters`);
});

test("what an earlier report has explained is only named", () => {
  const known = new Set();
  const report = (faults, seen) => reportText({ summary: "S.", faults, seen, measured: "" }, [], known);
  const late = (count) => `The main loop (wait at w ($${count}930), line ${count}) comes round every frame, but ${count} passes took longer, first in frame ${count}0; ${"and so on ".repeat(10)}`;
  assert.match(report([late(3)], ["Voice 1 is out of tune: 5."]), /^S\.\nFault: The main loop .*and so on .*\nMay be wanted:\n- Voice 1 is out of tune: 5\.$/);
  assert.match(report([late(5)], ["Voice 2 is out of tune: 5."]), /^S\.\nFault: as before: The main loop \(wait at w .{20,80}\.\nMay be wanted:\n- Voice 2 is out of tune: 5\.$/);
});

test("the horizontal blank hides a colour change, and the window hides the border", () => {
  assert.equal(isSeen(0x20, 100, 30, PAL.lines), false);
  assert.equal(isSeen(0x20, 100, 57, PAL.lines), true);
  assert.equal(isSeen(0x20, 40, 30, PAL.lines), true);
  assert.equal(isSeen(0x20, 40, 61, PAL.lines), false);
  assert.equal(isSeen(0x20, 295, 30, PAL.lines), false);
  assert.equal(isSeen(0x20, 5, 30, NTSC.lines), true);
  assert.equal(isSeen(0x21, 100, 30, PAL.lines), true);
  assert.equal(isSeen(0x21, 40, 30, PAL.lines), false);
  assert.equal(groups([5, 6, 7, 20]), 2);
});

test("the pictures of a run form one image, without repeated ones", () => {
  const picture = (colour) => ({ picture: { width: 4, height: 2, pixels: new Uint8Array(8).fill(colour) } });
  assert.deepEqual(different([picture(1), picture(1), picture(2), picture(1)]).map(({ picture: { pixels } }) => pixels[0]), [1, 2, 1]);
  const size = (count) => { const { width, height } = sheet(Array.from({ length: count }, () => picture(1).picture)); return [width, height]; };
  const cut = enlarge({ width: 4, height: 3, pixels: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) }, [2, 1, 9, 1]);
  const line = enlarge({ width: 4, height: 3, pixels: new Uint8Array(12) }, [0, 0, 4, 0]);
  assert.deepEqual([line.width, line.height, line.pixels.length], [32, 8, 256], "a height of 0 shows one line");
  assert.deepEqual([cut.width, cut.height, cut.pixels[0], cut.pixels[7], cut.pixels[8], cut.pixels[127]], [16, 8, 6, 6, 7, 7]);
  assert.deepEqual([size(1), size(2), size(4), size(5)], [[4, 2], [10, 2], [10, 6], [16, 6]]);
});
