// c64_program run_and_check with typed input and disks on a real x64sc: the 1541, the text monitor and several emulators at
// once are what programCases.test.mjs has only as fakes. Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ViceBackend } from "../src/device.js";
import { CASES_EXAMPLE } from "../src/tools/registry/programCheck.js";
import { programModule } from "../src/tools/registry/program.js";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const NOTES = fileURLToPath(new URL("./fixtures/cases/notes.asm", import.meta.url));
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Calls the operation on emulators of its own; `starts(number)` may refuse the start of one. */
async function check(vice, args, starts = () => {}, here = true) {
  const settings = { VICE_TEST_TARGET: "", VICE_BINARY: vice.binary, VICE_VISIBLE: "false", VICE_WARP: "true", VICE_ARGS: "-sounddev dummy -drive8type 1541", ...(vice.env.XDG_DATA_HOME ? { XDG_DATA_HOME: vice.env.XDG_DATA_HOME } : {}) };
  const before = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  try {
    return await withViceLock(async () => {
      const backend = new ViceBackend({ host: "127.0.0.1", port: 6643 });
      let started = 0;
      const client = {
        viceRunsHere: async () => here, viceExclusiveMonitor: (fn) => backend.withExclusiveMonitor(fn),
        viceSecondEmulator: async (options, fn) => { started += 1; starts(started); return await backend.withSecondEmulator(options, fn); },
      };
      const result = await programModule.invoke("c64_program", { op: "run_and_check", ...args }, { client, rag: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} });
      return result.content[0].text;
    });
  } finally {
    // The emulator of a run without a disk stays for the next call; it would keep this process alive.
    await ViceBackend.endAllSessions();
    await ViceBackend.quitManagedProcesses(2_000);
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

// The limit counts the wait for the lock as well, which other real-VICE files can hold for minutes.
const vicetest = (title, fn) => test(`real VICE: ${title}`, { timeout: 25 * 60_000 }, async (t) => {
  const vice = gateVice(t);
  if (vice) await fn((args, starts, here) => check(vice, args, starts, here));
});

vicetest("the example of cases in the help passes on both standards, also when an emulator does not start", async (run) => {
  const { op: _op, ...example } = CASES_EXAMPLE;
  const text = await run({ ...example, path: NOTES, bothStandards: true }, (number) => { if (number === 1) throw new Error("no start"); });
  assert.match(text, /^4 cases \(PAL and NTSC, \d VICE, \d+ s\): all passed\.\nok save: \+ "NOTES" \(SEQ, 1 block\)\nok load$/);
});

vicetest("a program meets the messages of the 1541 for each state of the disk", async (run) => {
  const save = (name, disk, message, more = {}) => ({ name, disk, script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: message }], ...more });
  const text = await run({ path: NOTES, cases: [
    save("protected", "write protected", "DISK ERROR 26", { expectFiles: { NOTES: false } }), save("full", "full", "DISK ERROR 67"),
    save("directory", "directory full", "DISK ERROR 72"), save("none", "no disk", "DISK ERROR 21"), save("off", "drive off", "NO DRIVE"),
    { name: "removed", script: [{ waitFor: "4 LOAD" }, { disk: "remove" }, { type: "3" }, { waitFor: "DISK ERROR" }, { disk: "insert" }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: true } },
    { name: "swapped", disk: { files: [{ name: "OLD", text: "X" }] }, script: [{ waitFor: "4 LOAD" }, { disk: { files: [] } }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: false, OLD: true } },
  ] });
  assert.match(text, /^7 cases \(PAL, \d VICE, \d+ s\): all passed\./, text);
  assert.match(text, /\nok swapped: disk unchanged; on the other disk: \+ "NOTES" \(SEQ, 1 block\)$/);
});

vicetest("a BRK and a JAM in a case are named with their line", async (run) => {
  const program = ["*=$c000", "wait: jsr $ffe4", "beq wait", "cmp #$42", "beq broken", "cmp #$4a", "beq halted", "jsr $ffd2", "jmp wait", "broken: ldx #5", "brk", "halted: ldy #6", "jam: .byte $02"].join("\n ").replace(/\n (\w+:)/g, "\n$1");
  const text = await run({ program, cases: [{ name: "brk", script: [{ after: 20 }, { type: "xb" }] }, { name: "jam", script: [{ after: 20 }, { type: "j" }] }, { name: "fine", script: [{ after: 20 }, { type: "xyz" }, { waitFor: "XYZ" }, { expect: { $d800: 14 } }] }] });
  assert.match(text, /^3 cases \(PAL, \d VICE, \d+ s\): 1 passed, 2 failed\.\nok fine\n/, text);
  assert.match(text, /FAILED brk, step 2 \(type "xb"\): the program crashed: BRK at broken\+2 \(\$C0[0-9A-F]{2}, line 11\)/);
  assert.match(text, /FAILED jam, step 2 \(type "j"\): the CPU halted at a JAM opcode at jam \(\$C0[0-9A-F]{2}, line 13\)/);
});

vicetest("a checked run has a disk of its own, and waiting for the drive is no fault", async (run) => {
  const text = await run({ path: NOTES, frames: 500, bothStandards: true, disk: "write protected", script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "DISK ERROR 26" }] });
  assert.doesNotMatch(text, /^Fault/m);
  assert.match(text, /^\d+ frames \((PAL|NTSC)\): .*\nDisk: disk unchanged\.\n\d+ frames \((PAL|NTSC)\): /s, text);
  const saved = await run({ path: NOTES, frames: 500, disk: { files: [] }, script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "SAVED" }, { type: "3" }, { waitFor: "SAVED" }] });
  assert.match(saved, /Did not wait, because the text of waitFor was on the screen before the input .*: script step 5\./, saved);
});

const HEAD = `*=$0801
  .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
*=$080d
`;
/** Shows `label`, a text that ends with 0. */
const show = (label) => ` ldx #0\nshow: lda ${label},x\n beq shown\n jsr $ffd2\n inx\n bne show\nshown:\n`;
/** SETLFS, SETNAM and OPEN with the bytes from `name`. */
const open = (file, second, name, length) => ` lda #${file}\n ldx #8\n ldy #${second}\n jsr $ffba\n lda #${length}\n ldx #<${name}\n ldy #>${name}\n jsr $ffbd\n jsr $ffc0\n`;
/** Sends the text at `label` to a file. */
const send = (file, label) => ` ldx #${file}\n jsr $ffc9\n ldx #0\nw${label}: lda ${label},x\n beq d${label}\n jsr $ffd2\n inx\n bne w${label}\nd${label}: jsr $ffcc\n`;
const NOT_CLOSED = `${HEAD}${open(1, 2, "name", 10)}${send(1, "data")}${show("msg")}stay: jmp stay\nname: .text "SCORES,S,W"\ndata: .text "ANNA 1000"\n .byte 13,0\nmsg: .text "SAVED"\n .byte 0\n`;
/** Writes sector 1/0 with U2. */
const BLOCK = `${HEAD}${open(15, 15, "msg", 0)}${open(2, 2, "hash", 1)}${send(2, "data")}${send(15, "cmd")} lda #2\n jsr $ffc3\n lda #15\n jsr $ffc3\n${show("msg")}stay: jmp stay\nhash: .text "#"\ndata: .text "HISCORE 9999"\n .byte 0\ncmd: .text "U2 2 0 1 0"\n .byte 13,0\nmsg: .text "SAVED"\n .byte 0\n`;
/** Shows each key; its own raster interrupt leaves the scan of the keyboard out, or calls it. */
const typer = (scan) => `${HEAD} sei\n lda #$7f\n sta $dc0d\n lda $dc0d\n lda #<irq\n sta $0314\n lda #>irq\n sta $0315\n lda #$1b\n sta $d011\n lda #100\n sta $d012\n lda #1\n sta $d01a\n cli\nmain: jsr $ffe4\n beq main\n jsr $ffd2\n jmp main\nirq: lda #1\n sta $d019\n${scan ? " jsr $ff9f\n" : ""} jmp $ea81\n`;
/** Counts frames with the joystick to the right and to the left, and presses of fire. */
const JOYSTICK = `${HEAD} lda #11\n sta $d020\n lda #0\n sta rights\n sta lefts\n sta fires\n sta last\nmain: lda #$fb\nw: cmp $d012\n bne w\nw2: cmp $d012\n beq w2\n lda $dc00\n lsr\n lsr\n lsr\n bcs notleft\n inc lefts\nnotleft: lsr\n bcs notright\n inc rights\nnotright: lda $dc00\n and #$10\n cmp last\n beq main\n sta last\n cmp #0\n bne main\n inc fires\n jmp main\nrights: .byte 0\nlefts: .byte 0\nfires: .byte 0\nlast: .byte 0\n`;

vicetest("a disk keeps its state when a step inserts it or turns the drive on", async (run) => {
  const start = { waitFor: "4 LOAD" };
  const notes = await run({ path: NOTES, cases: [
    { name: "later", disk: { state: "no disk", files: [{ name: "OLD", text: "X" }] }, script: [start, { type: "3" }, { waitFor: "DISK ERROR 21" }, { disk: "insert" }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: true, OLD: true } },
    { name: "protected", script: [start, { disk: { files: [], state: "write protected" } }, { type: "3" }, { waitFor: "DISK ERROR 26" }, { disk: "insert" }, { type: "3" }, { waitFor: "SAVED" }] },
    { name: "changed while off", script: [start, { disk: "off" }, { disk: { files: [] } }, { disk: "on" }, { type: "3" }, { waitFor: "SAVED" }] },
    { name: "off at the start", disk: "drive off", script: [start, { type: "3" }, { waitFor: "NO DRIVE" }, { disk: "on" }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: true } },
  ] });
  assert.match(notes, /^4 cases \(PAL, \d VICE, \d+ s\): all passed\./, notes);
});

/** Loads BIG to $2000 and prints whether the last address is the one of the whole file. */
const LOADER = `*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n*=$080d\n lda #1\n ldx #8\n ldy #0\n jsr $ffba\n lda #3\n ldx #<name\n ldy #>name\n jsr $ffbd\n lda #0\n ldx #0\n ldy #$20\n jsr $ffd5\n bcs short\n cpx #$98\n bne short\n cpy #$5a\n bne short\n ldx #0\nw: lda whole,x\n beq stay\n jsr $ffd2\n inx\n bne w\nshort: ldx #0\ns: lda part,x\n beq stay\n jsr $ffd2\n inx\n bne s\nstay: jmp stay\nname: .text "BIG"\nwhole: .text "WHOLE"\n .byte 0\npart: .text "SHORT"\n .byte 0\n`;

// A read of all registers of a CIA in the wrong moment ends a transfer: in a file of 60 blocks one of the hundreds of stops meets it.
vicetest("[A:TOOL-975] the stops of a case do not cut a file short that the program loads", async (run) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-big-"));
  const file = path.join(folder, "big.prg");
  fs.writeFileSync(file, Buffer.concat([Buffer.of(0x00, 0x20), Buffer.alloc(15_000, 0x55)]));
  try {
    const text = await run({ program: LOADER, bothStandards: true, cases: [{ name: "big", disk: { files: [{ name: "BIG", path: file }] }, script: [{ waitFor: "WHOLE", within: 4_000 }] }] });
    assert.match(text, /^2 cases \(PAL and NTSC, \d VICE, \d+ s\): all passed/, text);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

vicetest("a file that was not closed and a sector that a program wrote are named", async (run) => {
  const open = await run({ program: NOT_CLOSED, cases: [{ name: "a", script: [{ waitFor: "SAVED" }], expectFiles: { SCORES: true } }] });
  assert.match(open, /FAILED a, the file "SCORES" was never closed.*Disk: \+ "SCORES" \(SEQ, 0 blocks, not closed\)/, open);
  const block = await run({ program: BLOCK, cases: [{ name: "b", script: [{ waitFor: "SAVED" }] }] });
  assert.match(block, /\nok b: no file changed, but sector 1\/0 \(track\/sector\)$/, block);
});

vicetest("a program that hangs fails its case, also behind the last step, and one that waits does not", async (run) => {
  const program = (loop) => `*=$c000\nstart: lda $dc00\n and #16\n bne start\n inc $0400\n${loop}`;
  const script = [{ after: 30, joy2: "fire" }, { after: 20, expect: { $0400: "!= 32" } }];
  const hangs = await run({ program: program("find: lda table\n cmp #7\n bne find\n rts\ntable: !byte 1"), cases: [{ name: "fire", script }, { name: "text", script: [...script, { waitFor: "DONE", within: 20 }] }] });
  assert.match(hangs, /FAILED fire, after the last step the program hangs: the loop from find \(\$C0[0-9A-F]{2}, line 6\) to find\+5 \(\$C0[0-9A-F]{2}, line 8\) never ends/, hangs);
  assert.match(hangs, /FAILED text, step 3 .*did not appear.*; the program hangs: the loop from find /, hangs);
  assert.match(await run({ program: program("rest: jmp rest"), cases: [{ name: "fire", script }] }), /all passed/);
});

vicetest("a case can wait for the message of an error that ends a BASIC program", async (run) => {
  const program = '10 OPEN 1,8,2,"X,S,R"\n20 INPUT#1,A$';
  assert.match(await run({ program, cases: [{ name: "off", disk: "drive off", script: [{ waitFor: "DEVICE NOT PRESENT" }] }] }), /all passed/);
  assert.match(await run({ program, cases: [{ name: "off", disk: "drive off", script: [{ waitFor: "READY." }] }] }), /the program ended with "\?DEVICE NOT PRESENT ERROR IN 10"/);
});

vicetest("a BASIC error fails a case, and the end of a program is said", async (run) => {
  const error = await run({ program: '10 PRINT "HI"\n20 INPUT A$\n30 GOTO 99', cases: [{ name: "x", script: [{ waitFor: "HI" }, { type: "A{RETURN}" }] }] });
  assert.match(error, /FAILED x, .*: the program ended with "\?UNDEF'D STATEMENT ERROR IN 30"\./, error);
  const over = await run({ program: '10 PRINT "HI"', cases: [{ name: "x", script: [{ waitFor: "HI" }] }] });
  assert.match(over, /\nok x, back in BASIC in frame \d+( during step 1)?$/, over);
});

vicetest("keys fail a program that does not scan the keyboard, in a case and in a run", async (run) => {
  const typing = { script: [{ after: 20 }, { type: "HELLO" }, { waitFor: "HELLO" }] };
  assert.match(await run({ program: typer(false), cases: [typing] }), /1 failed\.\nFAILED case 1, step \d.*: The keyboard is dead: /);
  assert.match(await run({ program: typer(true), cases: [typing] }), /all passed/);
  assert.match(await run({ program: typer(false), frames: 150, ...typing }), /\nFault: The keyboard is dead: /);
  assert.doesNotMatch(await run({ program: typer(true), frames: 150, ...typing }), /keyboard is dead/);
});

vicetest("inputs follow each other", async (run) => {
  const joystick = await run({ program: JOYSTICK, cases: [
    { name: "ways", script: [{ after: 40 }, { joy2: "right", hold: 20 }, { joy2: "left", hold: 20 }, { expect: { rights: "> 18", lefts: "> 18", $d020: 11 } }] },
    { name: "fire", script: [{ after: 40 }, { joy2: "fire" }, { joy2: "fire" }, { joy2: "fire" }, { after: 20, expect: { fires: 3 } }] },
  ] });
  assert.match(joystick, /all passed/, joystick);
});

vicetest("both standards with a disk work one after the other, also when the drive still turns at the end", async (run) => {
  const text = await run({ path: NOTES, frames: 100, bothStandards: true, disk: { files: [] }, script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "SAVED" }] }, () => {}, false);
  assert.doesNotMatch(text, /^Fault/m);
  assert.match(text, /^\d+ frames \(PAL\): .*\n\d+ frames \(NTSC\): /s, text);
});

vicetest("a program that ends at the prompt is reported with the text of the screen, once for both standards", async (run) => {
  const program = '10 print chr$(147)"hello world":print "second"';
  const text = await run({ program, bothStandards: true, script: [{ waitFor: "READY.", after: 100, expect: { text: "SECOND" } }] });
  assert.match(text, /^The program returned to BASIC in frame \d+ \(PAL\)\.\n/, text);
  assert.match(text, /\nScreen at the end:\nHELLO WORLD\nSECOND\nREADY\.\n/, text);
  assert.equal(text.match(/Screen at the end/g).length, 1, text);
});
