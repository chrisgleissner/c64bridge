// The cases of c64_program run_and_check without an emulator: disks, the engine that plays several cases, and the report.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildD64, fillDirectory, leaveBlocks, readDirectory, readDiskFile } from "../src/disk/cbmDisk.js";
import { programModule } from "../src/tools/registry/program.js";
import { casesReport, planCases, readDisk } from "../src/tools/programCases.js";
import { buildForCheck } from "../src/tools/programReview.js";
import { toolHelp } from "../src/tools/toolHelp.js";
import { CaseDisk, contentText, diskChanges, readsToo } from "../src/testing/review/caseDisk.js";
import { fateOfBrk } from "../src/testing/review/brk.js";
import { expects, KeyWatch, runCases } from "../src/testing/review/cases.js";
import { DEAD_KEYBOARD, KeyboardWatch } from "../src/testing/review/keyboard.js";
import { sweepRunFolders, withRunFolder } from "../src/testing/review/runFolder.js";
import { parseScript } from "../src/testing/review/script.js";
import { readChipsWithoutTimers } from "../src/vice/ciaRead.js";
import { TextMonitor } from "../src/vice/textMonitor.js";
import { RIGHT, WRONG } from "./fixtures/judgeCorpus.mjs";
import { NO_BASIC_LINE, UNDER_ROM } from "./fixtures/startCorpus.mjs";
import { historyFrame, METADATA, reviewMonitor } from "./helpers/reviewMonitor.mjs";

const bytes = (text) => Buffer.from(text, "latin1");
const disk = (...names) => buildD64({ title: "T", files: names.map((name) => ({ name, type: "SEQ", bytes: bytes(name) })) });
const list = (image) => readDirectory(image, "x.d64").files.map(({ name }) => name);

test("[A:TOOL-109] a full disk has no free block, a full directory has 144 readable files, and the files before stay", () => {
  const full = disk("A", "B");
  leaveBlocks(full, 3);
  assert.equal(readDirectory(full, "x.d64").blocksFree, 3);
  leaveBlocks(full, 0);
  assert.equal(readDirectory(full, "x.d64").blocksFree, 0);
  assert.equal(readDiskFile(full, "x.d64", "B").bytes.toString(), "B");
  for (const names of [["A", "B"], Array.from({ length: 20 }, (_, index) => `N${index}`)]) {
    const image = disk(...names);
    fillDirectory(image);
    const { files, blocksFree } = readDirectory(image, "x.d64");
    assert.equal(files.length, 144);
    assert.deepEqual(files.slice(0, names.length).map(({ name }) => name), names);
    assert.equal(blocksFree, 664 - 144);
    for (const { name } of files) assert.equal(readDiskFile(image, "x.d64", name).complete, true);
  }
  const both = disk("A");
  leaveBlocks(both, 0);
  fillDirectory(both);
  assert.equal(readDirectory(both, "x.d64").files.length, 144);
  assert.throws(() => leaveBlocks(Buffer.alloc(100), 0), /D64 of 35 tracks/);
  assert.throws(() => fillDirectory(Buffer.alloc(100)), /D64 of 35 tracks/);
});

test("the changes of a disk name new, changed, removed and unclosed files", () => {
  const before = disk("KEEP", "EDIT", "GONE");
  const after = buildD64({ title: "T", files: [{ name: "KEEP", type: "SEQ", bytes: bytes("KEEP") }, { name: "EDIT", type: "SEQ", bytes: bytes("OTHER") }, { name: "NEW", type: "PRG", bytes: Buffer.alloc(300, 1) }] });
  // The third entry of the directory: not closed.
  const entry = 357 * 256 + 256 + 2 * 32 + 2;
  after[entry] &= 0x7f;
  assert.deepEqual(diskChanges(before, after, "x.d64"), ['changed "EDIT" (SEQ, 1 block)', '+ "NEW" (PRG, 2 blocks, not closed)', '- "GONE"']);
  assert.deepEqual(diskChanges(before, before, "x.d64"), []);
  assert.deepEqual(diskChanges(before, Buffer.alloc(10), "x.d64"), ["the directory cannot be read any more"]);
  assert.equal(contentText(Buffer.from([0x42, 0x61, 0xc1, 13, 0x31, 0, 0xff])), "BAA\n1..");
});

/** A drive that notes what happens to it; `write(file)` is what the program saves on the disk that is taken out. */
function fakeDrive(write = () => {}) {
  const values = new Map([["Drive8Type", 1542], ["AttachDevice8d0Readonly", 0]]);
  const log = [];
  let inside = "";
  return {
    log, values,
    resourceGet: async (name) => ({ value: values.get(name) }),
    resourceSet: async (name, value) => { values.set(name, value); log.push(`${name === "Drive8Type" ? "type" : "protect"} ${value}`); },
    attachDisk: async (file) => { if (file === "" && inside) write(inside); inside = file; log.push(file === "" ? "out" : path.basename(file)); },
  };
}
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-cases-"));
const image = (name, ...files) => ({ name, bytes: disk(...files), extension: ".d64" });

test("the disk of a run is a copy, and its changes are read after it was taken out", async () => {
  const drive = fakeDrive((file) => fs.writeFileSync(file, disk("A", "SAVED")));
  const run = new CaseDisk(drive, scratch());
  const mine = image("disk", "A");
  await run.start(mine, {});
  assert.equal(run.has1541, true);
  for (const action of ["remove", "insert", "protect", "unprotect", "off"]) await run.change(action);
  assert.equal(run.has1541, false);
  await run.change("on");
  const other = image("the other disk", "A");
  await run.change(other);
  await run.change(other);
  await run.finish();
  assert.deepEqual(drive.log, [
    "type 1542", "protect 0", "disk0.d64", "out", "disk0.d64", "out", "protect 1", "disk0.d64", "out", "protect 0", "disk0.d64",
    "out", "type 0", "type 1542", "disk0.d64", "out", "disk1.d64", "out", "disk1.d64", "out", "protect 0", "type 1542",
  ]);
  assert.equal(run.changes(), '+ "SAVED" (SEQ, 1 block); on the other disk: + "SAVED" (SEQ, 1 block)');
  assert.deepEqual(list(run.image.bytes), ["A", "SAVED"]);
  assert.deepEqual(list(mine.bytes), ["A"]);
  assert.deepEqual([run.file("saved").bytes.toString(), run.file("saved").closed], ["SAVED", true]);
  assert.equal(run.file("none"), undefined);
});

test("a run without a disk, with a protected one and with a drive that is off", async () => {
  const empty = fakeDrive();
  const run = new CaseDisk(empty, scratch());
  await run.start(undefined, {});
  await assert.rejects(run.change("insert"), /There is no disk to insert/);
  await run.finish();
  assert.equal(run.changes(), undefined);
  assert.equal(run.file("A"), undefined);
  const off = fakeDrive();
  const without = new CaseDisk(off, scratch());
  await without.start({ ...image("disk"), extension: ".d81" }, { off: true, protected: true });
  await without.finish();
  assert.deepEqual(off.log, ["type 0", "protect 1", "protect 0"]);
  assert.equal(without.spent, true);
});

test("each disk keeps its own write protection, and an action that repeats does no harm", async () => {
  const drive = fakeDrive();
  const run = new CaseDisk(drive, scratch());
  const mine = image("disk", "A"), other = { ...image("the other disk", "B"), protected: true };
  await run.start(mine, { removed: true });
  // The disk that was not in the drive can be put in later.
  for (const [action, commands] of [
    ["insert", "disk0.d64"], [other, "out protect 1 disk1.d64"], ["insert", "out protect 0 disk0.d64"], ["off", "out type 0"], ["off", ""], ["on", "type 1542 disk0.d64"], ["on", ""], ["off", "out type 0"],
    // A disk is changed while the drive is off.
    [other, ""], ["on", "type 1542 protect 1 disk1.d64"], ["off", "out type 0"], ["remove", ""], ["on", "type 1542"], ["protect", ""], ["insert", "disk0.d64"],
  ]) {
    drive.log.length = 0;
    await run.change(action);
    assert.equal(drive.log.join(" "), commands, String(action.name ?? action));
  }
});

test("sectors that a program wrote itself are named", () => {
  const before = disk("A");
  const after = Buffer.from(before);
  after[0] = 1; // track 1, sector 0
  assert.deepEqual(diskChanges(before, after, "x.d64"), ["no file changed, but sector 1/0 (track/sector)"]);
  for (let sector = 1; sector < 7; sector += 1) after[sector * 256] = 1;
  assert.deepEqual(diskChanges(before, after, "x.d64"), ["no file changed, but sectors 1/0, 1/1, 1/2, 1/3 and 3 more (track/sector)"]);
});

test("an image that is damaged is named with its size", async () => {
  const folder = scratch();
  for (const [name, bytes, message] of [["short.d64", 1000, /"short\.d64" is damaged: it has 1000 bytes, but a D64 has 174848, 196608 or 205312/], ["a.g64", 200_000, /"a\.g64" is damaged: it does not begin with GCR-1541/], ["b.d81", 819_201, /a D81 has 819200$/]]) {
    fs.writeFileSync(path.join(folder, name), Buffer.alloc(bytes));
    await assert.rejects(readDisk(path.join(folder, name), "$.disk"), message);
  }
});

test("the watch of the keyboard buffer knows which instructions read and write its count", () => {
  const asks = (...entries) => {
    const watch = new KeyWatch();
    watch.feed(historyFrame(entries.map((entry, index) => ({ pc: 0xc000, a: 0, x: 0, y: 0, sp: 0xff, flags: 0, cycle: BigInt(index * 3), bytes: entry }))), METADATA);
    return watch.asks;
  };
  for (const read of [[0xa5, 0xc6, 0], [0xa6, 0xc6, 0], [0xa4, 0xc6, 0], [0x24, 0xc6, 0], [0xad, 0xc6, 0], [0xae, 0xc6, 0], [0xc5, 0xc6, 0]]) assert.equal(asks([0xa9, 0, 0], read), true, String(read));
  for (const write of [[0x85, 0xc6, 0], [0x86, 0xc6, 0], [0x84, 0xc6, 0], [0xc6, 0xc6, 0], [0x8d, 0xc6, 0], [0xce, 0xc6, 0]]) assert.equal(asks([0xa5, 0xc6, 0], write), false, String(write));
  for (const other of [[0xa9, 0xc6, 0], [0xad, 0xc6, 0xd0], [0x4c, 0xc6, 0], [0xb5, 0xc6, 0], [0x20, 0xc6, 0]]) assert.equal(asks(other), false, String(other));
  assert.equal(asks(), false);
});

/** Shows each key at the top left; X leads to a BRK, Z to a JAM; F1 shows a longer text. */
const ECHO = `*=$c000
  lda #0
  sta $c6
main: lda $c6
  beq main
  lda $0277
  ldx #0
  stx $c6
  cmp #$58
  beq crash
  cmp #$5a
  beq halt
  cmp #$85
  beq long
  and #$3f
at: sta $0400
  inc at+1
  jmp main
crash: brk
halt: !byte $02
long: ldx #5
show: lda text,x
  sta $0428,x
  dex
  bpl show
  jmp main
text: !byte 13, 5, 14, 21, 32, 49`;

/** Emulators that all run `source`; the counters say how many were open at once and in all. */
function farm(source, { log = [], disks = () => {}, fail = () => false, boot = () => {}, motor = 0, gone = false } = {}) {
  const state = { opened: 0, open: 0, most: 0, monitors: [] };
  const second = async (options, fn) => {
    state.opened += 1;
    if (fail(state.opened)) throw new Error("no VICE");
    state.open += 1;
    state.most = Math.max(state.most, state.open);
    const drive = fakeDrive(disks);
    const values = new Map([["MonitorChisLines", 8192], ["MachineVideoStandard", 1], ["JoyPort1Device", 1], ["JoyPort2Device", 1], ...drive.values]);
    const monitor = reviewMonitor(source);
    let handler = () => {};
    const fresh = () => {
      const machine = reviewMonitor(source);
      machine.setUnsolicitedHandler((...event) => handler(...event));
      Object.assign(monitor, machine, {
      setUnsolicitedHandler: (next) => { handler = next; },
      resourceGet: async (name) => { if (!values.has(name)) throw new Error("no such resource"); return { type: "int", value: values.get(name) }; },
      resourceSet: async (name, value) => { values.set(name, value); log.push(`${name} ${value}`); },
      // The register of the 1541 that has the motor.
      memGetBank: async (from, to, bank, memspace) => memspace === 1 ? Buffer.of(motor) : await machine.memGetBank(from, to, bank),
      });
    };
    fresh();
    state.monitors.push(monitor);
    try { return await fn(monitor, { bootToBasic: async () => { boot(); fresh(); return { promptOk: true }; }, attachDisk: async (file) => { if (gone && file === "") throw new Error("connection lost"); await drive.attachDisk(file); } }); } finally { state.open -= 1; }
  };
  return Object.assign(state, { second });
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
async function check(args, options) {
  const emulators = farm(options?.runs ?? args.program ?? ECHO, options);
  const client = { viceRunsHere: async () => true, viceSecondEmulator: emulators.second };
  const progress = [];
  const result = await programModule.invoke("c64_program", { op: "run_and_check", program: ECHO, ...args }, { client, rag: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {}, reportProgress: (...values) => progress.push(values) });
  return { result, emulators, progress, text: result.content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n") };
}

test("[A:TOOL-109] several cases run at once, each in a fresh machine; one line for a case that passed, the screen for one that failed", async () => {
  const { text, emulators, progress, result } = await check({ cases: [
    { name: "typed", script: [{ type: "ab{RETURN}1" }, { waitFor: "1" }, { expect: { text: ["AB"], noText: "MENU" }, shot: "typed" }] },
    { name: "menu", script: [{ key: "{F1}" }, { waitFor: "MENU 1", within: 20 }, { joy2: "fire" }] },
    { name: "wrong", script: [{ type: "q" }, { waitFor: "Q" }, { after: 2, expect: { text: "BACH", $0400: 1 } }] },
    { name: "crash", script: [{ type: "ax" }] },
    { name: "halt", script: [{ type: "z" }] },
    { script: [{ waitFor: "NEVER", within: 10 }] },
  ] });
  assert.match(text, /^6 cases \(PAL, \d VICE, \d+ s\): 2 passed, 4 failed\.\nok typed\nok menu\n/);
  assert.match(text, /FAILED wrong, step 3: Frame \d+: the text "BACH" is not on the screen; the CPU is at main.*\.; Frame \d+: \$0400 is \$11, expected \$01\. Disk: disk unchanged\.\n 0\|Q\n/);
  assert.match(text, /FAILED crash, step 1 \(type "ax"\): the program crashed: BRK at crash \(\$C0[0-9A-F]{2}, line 19\)\./);
  assert.match(text, /FAILED halt, .*the CPU halted at a JAM opcode at halt /);
  assert.match(text, /FAILED case 6, step 1 \(waitFor "NEVER"\): The text "NEVER" did not appear within 10 frames .*\nThe screen shows no text\./s);
  assert.ok(emulators.most >= 2 && emulators.opened <= 6, `${emulators.most} of ${emulators.opened}`);
  assert.deepEqual(progress.at(-1).slice(0, 2), [6, 6]);
  assert.match(text, /typed-typed\.png/);
  assert.deepEqual(result.content.map(({ type }) => type), ["text", "image"]);
  assert.ok(text.length < 2500, `${text.length} characters`);
});

test("a case goes on with the disk of an earlier one, and expects files", async () => {
  const seen = [];
  const { text } = await check({ cases: [
    { name: "save", script: [{ type: "s" }], expectFiles: { NOTES: "bach", OLD: false } },
    { name: "open", disk: { from: "save" }, script: [{ type: "o" }], expectFiles: { NOTES: true, MORE: true } },
    { name: "protected", disk: { from: "save", state: "write protected" }, expectFiles: { NOTES: false } },
    { name: "content", expectFiles: { NOTES: "MOZART" } },
  ] }, { disks: (file) => { seen.push(list(fs.readFileSync(file)).join()); fs.writeFileSync(file, buildD64({ title: "T", files: [{ name: "NOTES", type: "SEQ", bytes: bytes("BACH\r1722") }] })); } });
  assert.match(text, /\nok save: \+ "NOTES" \(SEQ, 1 block\)\n/);
  assert.match(text, /FAILED open, the disk has no file "MORE" at the end/);
  assert.match(text, /FAILED protected, the disk has a file "NOTES" at the end/);
  assert.match(text, /FAILED content, the file "NOTES" does not have "MOZART"; its 9 bytes begin with "BACH\\n1722"/);
  assert.deepEqual(seen.sort(), ["", "", "NOTES", "NOTES"]);
});

test("a file that was not closed is lost, and a disk that a step inserts keeps its state", async () => {
  const open = buildD64({ title: "T", files: [{ name: "SCORES", type: "SEQ", bytes: bytes("1") }] });
  open[357 * 256 + 256 + 2] &= 0x7f;
  const plans = await planCases([{ script: [{ disk: { files: [], state: "write protected" } }] }], { symbols: new Map(), standards: [1] });
  assert.equal(plans[0].steps[0].disk.protected, true);
  const { text } = await check({ cases: [{ name: "a", expectFiles: { SCORES: true } }, { name: "b", expectFiles: { SCORES: "1" } }, { name: "c", expectFiles: { SCORES: false } }] }, { disks: (file) => fs.writeFileSync(file, open) });
  assert.match(text, /: 1 passed, 2 failed\.\nok c: .*not closed\)\nFAILED a, the file "SCORES" was never closed, so its content is lost on a C64\. Disk: .*\n(.*\n)*FAILED b, the file "SCORES" was never closed/);
});

/** Waits for a key, prints two rows and ends in BASIC, which waits for a line in $A560. */
const ends = (error) => `*=$c000
  lda #0
  sta $c6
wait: lda $c6
  beq wait
  lda #0
  sta $c6
  ldx #39
show: lda text,x
  sta $0400,x
  lda ready,x
  sta $0428,x
  dex
  bpl show
  ldx #$fa
  txs
  lda #$a4
  pha
  lda #$85
  pha
  lda #$a5
  pha
  lda #$64
  pha
  jmp $e5cd
text: !scr "${error.padEnd(40)}"
ready: !scr "ready.                                  "`;

test("a case that ends in BASIC with an error fails, and a plain end is said", async () => {
  const cases = [{ name: "x", script: [{ type: "a" }] }, { name: "y", script: [{ type: "a" }, { waitFor: "more", within: 9 }] }];
  const failed = await check({ program: ends("?undef'd statement  error in 30"), cases });
  assert.match(failed.text, /: 2 failed\.\nFAILED x, step 1 \(type "a"\): the program ended with "\?UNDEF'D STATEMENT ERROR IN 30"\./);
  const plain = await check({ program: ends("bye"), cases });
  assert.match(plain.text, /\nran x, \d+ frames without a crash, back in BASIC in frame \d+( during step 1)?\nFAILED y, .* did not appear within 9 frames \(frame \d+\); the program returned to BASIC in frame \d+ during step \d\./);
});

test("a BRK that the program's own interrupt handler takes fails a case, and one that it expects does not", async () => {
  const cases = [{ name: "fire", script: [{ after: 60, joy2: "fire" }, { after: 30, expect: { ticks: "> 0" } }] }];
  const taken = await check({ program: WRONG["a BRK that the interrupt handler takes for an interrupt"].source, cases });
  assert.match(taken.text, /: 1 failed\.\nFAILED fire, step 1 .*: the program crashed: BRK at bad\+5 \(\$C0[0-9A-F]{2}, line \d+\); the interrupt handler irq \(\$C0[0-9A-F]{2}, line \d+\) took it for an interrupt, because it does not test the B flag\./);
  // Nothing at $FFFE: the CPU goes on in empty memory.
  const none = await check({ program: "*=$c000\nstart: sei\n lda #$35\n sta $01\n lda #0\n sta $fffe\n sta $ffff\n ldx #0\nw: dex\n bne w\nbad: brk", cases: [{ script: [{ after: 5 }] }] });
  assert.match(none.text, /the program crashed: BRK at bad \(\$C0[0-9A-F]{2}, line \d+\)\./);
  for (const [name, wanted] of [["calls through BRK", "calls"], ["tasks that change with BRK", "ticks"]]) {
    const meant = await check({ program: RIGHT[name], cases: [{ script: [{ after: 60 }, { after: 30, expect: { [wanted]: "> 0", ticks: "> 80" } }] }] });
    assert.match(meant.text, /all passed/, name);
  }
  // With the KERNAL on, the vector at $0316 is there for BRK alone.
  const vector = "*=$c000\nstart: lda #<own\n sta $0316\n lda #>own\n sta $0317\nmain: brk\n nop\n inc $0400\n ldx #0\nw: dex\n bne w\n jmp main\nown: pla\n tay\n pla\n tax\n pla\n rti";
  assert.match((await check({ program: vector, cases: [{ script: [{ after: 40, expect: { $0400: "> 9" } }] }] })).text, /all passed/);
});

test("what became of a BRK is told from the instructions behind it", () => {
  const memory = new Uint8Array(0x10000).fill(0xea);
  const steps = (...list) => list.map(([pc, op, sp, cycle, p1 = 0, p2 = 0]) => ({ pc, a: 0, x: 0, y: 0, sp, flags: 0, cycle: BigInt(cycle), bytes: [op, p1, p2] }));
  const brk = [[0xc010, 0x00, 0xf6, 0], [0xc100, 0xea, 0xf3, 7]];
  assert.equal(fateOfBrk(steps(...brk), 0xc020, memory), "open");
  assert.equal(fateOfBrk(steps(brk[0]), 0xc010, memory), "open");
  assert.equal(fateOfBrk(steps(...brk), 0xc010, memory), "open");
  assert.equal(fateOfBrk(steps(...brk, [0xc101, 0xea, 0xf3, 50_000]), 0xc010, memory), "meant", "it does not come back");
  assert.equal(fateOfBrk(steps(...brk, [0xc101, 0x40, 0xf3, 9], [0xc012, 0xea, 0xf6, 15]), 0xc010, memory), "open", "no interrupt has used the handler yet");
  assert.equal(fateOfBrk(steps(...brk, [0xc101, 0x40, 0xf3, 9], [0xc012, 0xea, 0xf6, 15], [0xc013, 0xea, 0xf6, 50_000]), 0xc010, memory), "meant");
  assert.deepEqual(fateOfBrk(steps(...brk, [0xc101, 0x40, 0xf3, 9], [0xc012, 0xea, 0xf6, 15], [0xc100, 0xea, 0xf3, 25], [0xc101, 0x40, 0xf3, 27]), 0xc010, memory), { handler: 0xc100 });
  // An interrupt that puts the pointer back after a second one, and a BRK whose handler finds the pointer where it is, or lost.
  const txs = (sp, x, cycle) => [0xc102, 0x9a, sp, cycle, 0, 0, x];
  const withX = (...list) => steps(...list).map((step, index) => ({ ...step, x: list[index][6] ?? 0 }));
  const earlier = (x) => [[0xc000, 0xea, 0xf6, -99], [0xc100, 0xea, 0xf3, -90], txs(0xf0, x, -80), [0xc103, 0x40, 0xf3, -70]];
  for (const [sp, x] of [[0xf3, 0xf3], [0xf0, 0x03]]) {
    const steps = [...brk, txs(sp, x, 9), [0xc103, 0xea, x, 11]];
    assert.deepEqual(fateOfBrk(withX(...earlier(0xf3), ...steps), 0xc010, memory), { handler: 0xc100 });
    assert.equal(fateOfBrk(withX(...earlier(0x80), ...steps), 0xc010, memory), "meant", "tasks change in an interrupt as well");
    assert.equal(fateOfBrk(withX(...steps), 0xc010, memory), "meant");
  }
  memory[0xc100] = 0;
  assert.deepEqual(fateOfBrk(steps(...brk), 0xc010, memory), {});
});

test("a program that does not start fails its cases with the cause, which stands once", async () => {
  const cases = [{ name: "a", script: [{ after: 5 }] }, { name: "b", script: [{ waitFor: "X" }] }];
  const rom = await check({ program: UNDER_ROM, cases, bothStandards: true });
  assert.match(rom.text, /: 4 failed\.\nFAILED a \(PAL\), a \(NTSC\), b \(PAL\), b \(NTSC\), the program did not start: it loads from \$A000 to \$A00A into the RAM below the ROM, and SYS40960 executes what lies in front of it\. [^\n]*$/);
  // BASIC made something else of the code; the machine runs another program.
  const line = await check({ program: NO_BASIC_LINE, cases: [{ name: "a", script: [{ type: "a" }] }] }, { runs: ends("?syntax error") });
  assert.match(line.text, /FAILED a, the program did not start: RUN looks for a BASIC line at \$0801, but the output begins there with start \(\$0801, line \d\)\./);
  const runs = await check({ program: NO_BASIC_LINE, cases: [{ name: "a", script: [{ waitFor: "NEVER", within: 5 }] }] });
  assert.match(runs.text, /FAILED a, step 1 .*did not appear/);
});

test("a case without an expectation has not passed", async () => {
  const { text } = await check({ cases: [{ name: "only" }, { name: "typed", script: [{ type: "a" }] }, { name: "seen", script: [{ type: "a" }, { waitFor: "A" }] }] });
  assert.match(text, /: 1 passed, 2 only ran, without an expectation\.\nran only, \d\d frames without a crash\nran typed, \d\d frames without a crash\nok seen$/);
  const { text: none } = await check({ cases: [{}] });
  assert.match(none, /: 1 only ran, without an expectation\.\nran case 1, /);
  const plan = async (spec) => expects((await planCases([spec], { symbols: new Map(), standards: [1] }))[0]);
  for (const spec of [{ expectFiles: { A: false } }, { script: [{ expect: { noText: "X" } }] }, { script: [{ expect: { $c000: 1 } }] }]) assert.equal(await plan(spec), true, JSON.stringify(spec));
});

test("keys that reach a program although nothing scans the keyboard are a fault", async () => {
  const dead = ECHO.replace("  lda #0\n", "  sei\n  lda #0\n");
  const { text } = await check({ program: dead, cases: [{ name: "name", script: [{ type: "a" }, { waitFor: "A" }] }] });
  assert.match(text, /: 1 failed\.\nFAILED name, step \d.*: The keyboard is dead: .*end with jmp \$EA31\. /);
  const run = await check({ program: dead, frames: 50, disk: { files: [] }, script: [{ at: 5, key: "a" }] });
  assert.match(run.text, /\nFault: The keyboard is dead: /);
  const alive = await check({ frames: 50, disk: { files: [] }, script: [{ at: 5, key: "a" }] });
  assert.doesNotMatch(alive.text, /keyboard is dead/);
  // The scan of the program itself counts, a load with the interrupts off does not matter.
  const reads = ECHO.replace("  lda #0\n", "  sei\n  lda #0\n").replace("main: lda $c6\n", "main: lda $dc01\n  lda $c6\n");
  assert.match((await check({ program: reads, cases: [{ script: [{ type: "a" }, { waitFor: "A" }] }] })).text, /all passed/);
  const off = ECHO.replace("  stx $c6\n", "  stx $c6\n  sei\n");
  const silent = (await check({ program: off, cases: [{ script: [{ type: "a" }, { waitFor: "A" }, { after: 40 }] }] })).text;
  assert.doesNotMatch(silent, /keyboard is dead/);
  // What it does then has no end: nothing fills the buffer any more.
  assert.match(silent, /FAILED case 1, after the last step the program hangs: the loop from main /);
});

test("the watch of the keyboard needs 25 frames without a scan around a key that was taken", () => {
  const watch = (...events) => {
    const keyboard = new KeyboardWatch();
    for (const event of events) if (event === "key") keyboard.key(); else if (event === "skip") keyboard.skip(); else for (let count = Math.abs(event); count > 0; count -= 1) keyboard.frame(event < 0, false);
    return keyboard.dead;
  };
  assert.equal(watch(5, "key", 25), true);
  assert.equal(watch(5, "key", 10), false);
  assert.equal(watch(-1, "key", 40), false, "the program turned the interrupts off after the key");
  assert.equal(watch(5, "key", 10, -1, 30), false);
  assert.equal(watch(5, "key", 10, "skip", 24), false);
  assert.match(DEAD_KEYBOARD, /\$FF9F/);
});

test("a break of the connection says that VICE has ended, and the standard is set after the drive", async () => {
  const log = [];
  const { text } = await check({ cases: [{ standard: "ntsc", script: [{ type: "a" }] }] }, { log, boot: () => { throw new Error("read ECONNRESET"); } });
  assert.match(text, /FAILED case 1, not finished: VICE has ended during the case \(read ECONNRESET\)/);
  assert.ok(log.indexOf("Drive8Type 1541") >= 0 || log.some((line) => line.startsWith("Drive8Type")), log.join());
  assert.ok(log.findIndex((line) => line.startsWith("Drive8Type")) < log.indexOf("MachineVideoStandard 2"), log.join());
});

test("a case reads the registers of the CIAs, not the RAM below them", async () => {
  const { text } = await check({ program: ECHO.replace("  lda #0\n", "  lda #$5a\n  sta $dc02\n  lda #0\n"), cases: [{ script: [{ after: 3, expect: { $dc02: 0x5a } }] }] });
  assert.match(text, /all passed/);
});

test("folders of a server that was killed are removed by the next one", async () => {
  const root = scratch();
  const gone = "c64bridge-run-2000000000-abc", mine = `c64bridge-run-${process.pid}-abc`;
  for (const name of [gone, mine, "c64bridge-run-x", "other-2000000000-a"]) fs.mkdirSync(path.join(root, name));
  await sweepRunFolders(root);
  assert.deepEqual(fs.readdirSync(root).sort(), [mine, "c64bridge-run-x", "other-2000000000-a"].sort());
  let seen;
  await assert.rejects(withRunFolder(async (directory) => { seen = directory; assert.ok(fs.existsSync(directory)); throw new Error("x"); }), /x/);
  assert.equal(fs.existsSync(seen), false);
});

test("another disk, and the first one back", async () => {
  const old = path.join(scratch(), "old.d64");
  fs.writeFileSync(old, disk("OLD"));
  const { text } = await check({ cases: [{ name: "swap", script: [{ type: "a" }, { disk: old }, { disk: "insert" }, { type: "b" }] }] });
  assert.match(text, /^1 case \(PAL, .*: 1 only ran, without an expectation\.\nran swap, \d+ frames without a crash$/);
});

test("both video standards, and a case for one of them", async () => {
  const { text, emulators } = await check({ bothStandards: true, cases: [{ name: "both", script: [{ type: "a" }, { waitFor: "A" }] }, { name: "ntsc only", standard: "ntsc", expectFiles: { A: false } }] });
  assert.match(text, /^3 cases \(PAL and NTSC, .*all passed\.\nok both\nok ntsc only/);
  assert.equal(text.split("\n").length, 3, text);
  assert.ok(emulators.opened >= 2);
});

test("the states of a disk", async () => {
  const data = path.join(scratch(), "data.seq");
  const old = path.join(scratch(), "old.d64");
  fs.writeFileSync(data, "HELLO");
  fs.writeFileSync(old, disk("OLD"));
  const { text } = await check({ disk: { files: [data, { name: "HEX", hex: "$01 02" }, { name: "PRG", type: "prg", text: "a{RETURN}" }] }, cases: [
    { name: "no drive", disk: "drive off" }, { name: "none", disk: "no disk" }, { name: "image", disk: { image: old, free: 1 } }, { name: "directory", disk: { state: "directory full" } }, { name: "files" },
  ] });
  assert.match(text, /^5 cases \(PAL, .*: 5 only ran, without an expectation\./);
  const read = await readDisk({ files: [data, { name: "PRG", type: "prg", text: "a{RETURN}" }], state: "full" }, "$");
  assert.equal(readDirectory(read.disk.bytes, "x.d64").blocksFree, 0);
  assert.equal(readDiskFile(read.disk.bytes, "x.d64", "PRG").bytes.toString("latin1"), "A\r");
  assert.equal(readDiskFile(read.disk.bytes, "x.d64", "DATA").bytes.toString(), "HELLO");
});

test("a waitFor that met an old text is named, and one behind `after` is not", async () => {
  const { text } = await check({ cases: [
    { name: "old", script: [{ type: "a" }, { waitFor: "A" }, { type: "b" }, { waitFor: "A" }] }, { name: "new", script: [{ type: "a" }, { waitFor: "A" }, { type: "b" }, { after: 2, waitFor: "A" }] },
  ] });
  assert.match(text, /all passed\.\nok old\nok new\nDid not wait, because the text of waitFor was on the screen before the input \(.*\): old, step 4\.$/);
  const run = await check({ frames: 50, disk: { files: [] }, script: [{ type: "a" }, { waitFor: "A" }, { type: "b" }, { waitFor: "A" }] }, { motor: 4 });
  assert.match(run.text, /\nDid not wait, .*: script step 4\.\nDisk: disk unchanged; the drive was still at work when the run ended\./);
});

test("a run with a disk that ends with an error reports it, not that of the clean-up", async () => {
  const { result, text } = await check({ frames: 50, disk: { files: [] } }, { boot: () => { throw new Error("no prompt"); }, gone: true });
  assert.equal(result.isError, true);
  assert.match(text, /no prompt/);
  assert.doesNotMatch(text, /connection lost/);
  const dead = await check({ frames: 50, disk: { files: [] } }, { boot: () => { throw new Error("VICE monitor socket is not connected"); } });
  assert.match(dead.text, /VICE has ended during the run \(VICE monitor socket is not connected\)/);
});

test("pictures of one moment with one title have files of their own", async () => {
  const twice = await check({ cases: [{ name: "a", script: [{ shot: "same" }, { shot: "same" }] }] });
  assert.match(twice.text, /(\d+-a-same)\.png, \1-2\.png\.$/);
});

test("a doubt of the assembler stands in both reports, and a program with an error starts no emulator", async () => {
  const doubtful = `* = $c000\nFLAGS = 4\n lda #FLAGS & 4 == 4\nloop: jmp loop\n`;
  for (const args of [{ cases: [{}] }, { frames: 50, disk: { files: [] } }]) {
    const { result, text } = await check({ ...args, program: doubtful });
    assert.equal(result.isError ?? false, false, text);
    assert.match(text, /\nLine 3: assemblers read "#FLAGS & 4 == 4" differently: .*Write parentheses\./);
  }
  for (const args of [{ cases: [{}] }, { frames: 50, disk: { files: [] } }]) {
    const { result, emulators, text } = await check({ ...args, program: `* = $c000\nloop: jmp nowhere\n` });
    assert.equal(result.isError, true, text);
    assert.match(text, /nowhere/);
    assert.equal(emulators.opened, 0);
  }
});

test("mistakes in the cases are named before an emulator starts", async () => {
  const refused = async (args, message) => {
    const { result, emulators, text } = await check(args);
    assert.equal(result.isError, true, text);
    assert.match(text, message);
    assert.equal(emulators.opened, 0);
  };
  await refused({ cases: [{ name: "a" }, { name: "a" }] }, /two cases have the name "a"/);
  await refused({ cases: [{ disk: { from: "x" } }] }, /"x" is not the name of an earlier case/);
  await refused({ cases: [{ disk: "notes.txt" }] }, /no disk image/);
  await refused({ cases: [{ disk: { files: [], image: "a.d64" } }] }, /use one of image, files and from/);
  await refused({ cases: [{ disk: { files: [{ name: "A" }] } }] }, /a file needs a path, or a name and its content/);
  await refused({ cases: [{ disk: { files: [{ name: "A", hex: "123" }] } }] }, /two digits for each byte/);
  await refused({ cases: [{ disk: { files: [{ path: "a", text: "b" }] } }] }, /use one of path, text and hex/);
  await refused({ cases: [{ script: [{ disk: "eject" }] }] }, /"eject" is not remove, insert/);
  await refused({ cases: [{ script: [{ disk: { from: "a" } }] }] }, /another disk needs image or files/);
  await refused({ cases: [{ script: [{ disk: { files: [], state: "drive off" } }] }] }, /switches the drive off with disk: "off"/);
  await refused({ cases: [{ disk: "no disk", script: [{ disk: "insert" }] }] }, /there is no disk to insert: start with disk: \{state: "no disk", files: \[\]\}/);
  await refused({ disk: "no disk", script: [{ disk: "insert" }] }, /there is no disk to insert/);
  await refused({ cases: [{ expectFiles: { A: 5 } }] }, /must be true \(present\), false \(absent\) or a text/);
  await refused({ cases: [{ name: "a", standard: "ntsc" }, { disk: { from: "a" } }] }, /runs on another standard only/);
  await refused({ cases: [{}], script: [] }, /script belongs into a call without cases, or into each case/);
  await refused({ cases: [{ script: [{ at: 5, expect: { nolabel: 1 } }] }] }, /cases\[0\]\.script\[0\]\.expect\.nolabel: "nolabel" is no label of the program/);
  await refused({ disk: { from: "a" } }, /from names a case/);
  const d81 = path.join(scratch(), "big.d81");
  fs.writeFileSync(d81, Buffer.alloc(819_200));
  await refused({ cases: [{ script: [{ disk: d81 }] }] }, /the drive cannot read this kind of image, .*start with a disk of this kind/);
  const kind = (extension) => ({ name: "x", bytes: Buffer.alloc(0), extension });
  assert.deepEqual([[".d81", ".d64"], [".d71", ".d64"], [".g71", ".d71"], [".d81", ".d81"], [".d64", ".g64"], [".g64", ".d71"]].map(([first, other]) => readsToo(kind(first), kind(other))), [false, true, true, true, true, false]);
});

test("[A:TOOL-109] the example of cases in the help fits the program that it names", async () => {
  const tool = programModule.describeTools().find(({ name }) => name === "c64_program");
  const example = tool.metadata.examples.map(({ arguments: args }) => args).find(({ cases }) => cases);
  const help = toolHelp(tool, "run_and_check");
  assert.ok(help.includes(`Example: ${JSON.stringify(example)}`));
  for (const word of [/expectFiles/, /- disk: string or object\. /, /"directory full"/, /- zoom: /, /`within`/]) assert.match(help, word);
  const { symbols } = await buildForCheck({ path: fileURLToPath(new URL("./fixtures/cases/notes.asm", import.meta.url)) });
  const plans = await planCases(example.cases, { symbols, standards: [1] });
  assert.deepEqual(plans.map(({ name, from }) => [name, from]), [["save", undefined], ["load", "save"]]);
});

test("a disk, cases, a script and a pilot that a client sends as text are read as what they are", async () => {
  const { text } = await check({ disk: JSON.stringify({ files: [{ name: "A", text: "B" }] }), cases: [{ name: "a", expectFiles: { A: "B" } }] });
  assert.match(text, /^1 case \(PAL, 1 VICE, \d+ s\): all passed\./);
  const script = JSON.stringify([{ type: "a" }, { waitFor: "A" }]);
  assert.match((await check({ cases: `[{"name": "a", "script": ${script}}]` })).text, /all passed\.\nok a$/);
  assert.match((await check({ frames: 50, disk: { files: [] }, script, pilot: '[{"if": "frame > 9", "joy2": "up"}]' })).text, /^\d+ frames \(PAL\): [^]*\nPilot, /);
  const { result } = await check({ disk: "{files", cases: [{}] });
  assert.equal(result.isError, true);
});

const plan = (name, extra = {}) => ({ name, steps: parseScript([], new Map()), state: {}, files: [], ...extra });
const PRG = reviewMonitor(ECHO).machine.prg;
const play = (plans, emulators, size = 2, mostMs = undefined) => runCases(plans, (fn) => emulators.second({}, fn), { prg: PRG, patience: 20, place: String, symbols: new Map(), size, ...(mostMs === undefined ? {} : { mostMs }) });

test("[A:TOOL-975] a case reads the timers and control registers of the CIAs only for an expectation that asks for them", async () => {
  const timerReads = async (expect) => {
    const { emulators, text } = await check({ cases: [{ name: "a", script: [{ after: 40 }, { after: 6, expect }] }] });
    const begin = (reads) => reads.findIndex(({ from, bank }) => bank !== undefined && from === 0xd000) + 1;
    return { text, count: emulators.monitors.flatMap(({ reads }) => reads.slice(begin(reads))).filter(({ from, to, bank }) => bank !== undefined && bank > 1 && from <= 0xdd07 && to >= 0xdc04 && !(from >= 0xdc08 && to <= 0xdc0d) && !(from >= 0xdd00 && to <= 0xdd03)).length };
  };
  const plain = await timerReads({ $D020: ">= 0", $DC00: ">= 0", $DD0D: ">= 0" });
  // The search for a loop without an end reads them once, after the last step and when the drive has finished.
  assert.equal(plain.count, 1, plain.text);
  for (const expect of [{ $DC04: ">= 0" }, { $DD0F: ">= 0" }, { $DC03: [0, 0] }]) assert.ok((await timerReads(expect)).count > 1, JSON.stringify(expect));
});

test("the chips without the CIA timers keep every other register and its mirrors", async () => {
  const all = Buffer.from(Array.from({ length: 0x1000 }, (_, index) => (index * 7 + (index >> 8) + 1) & 0xff));
  // The registers of a CIA repeat every 16 bytes.
  for (const page of [0xc00, 0xd00]) for (let at = 16; at < 256; at += 1) all[page + at] = all[page + (at & 15)];
  const asked = [];
  const chips = await readChipsWithoutTimers(async (from, to) => { asked.push([from, to]); return Buffer.from(all.subarray(from - 0xd000, to - 0xd000 + 1)); });
  const timer = (address) => address >= 0xdc00 && address < 0xde00 && [4, 5, 6, 7, 14, 15].includes(address & 15);
  assert.equal(chips.length, 0x1000);
  for (let at = 0; at < 0x1000; at += 1) assert.equal(chips[at], timer(0xd000 + at) ? 0 : all[at], (0xd000 + at).toString(16));
  for (const [from, to] of asked) for (let at = from; at <= to; at += 1) assert.ok(!timer(at), `${at.toString(16)} was read`);
});

test("an emulator that breaks costs its case only, and one that does not start leaves its case to the others", async () => {
  const broken = farm(ECHO);
  const boots = broken.second;
  broken.second = (options, fn) => boots(options, (monitor, tools) => fn(monitor, { ...tools, bootToBasic: async () => { if (broken.opened === 1) throw new Error("gone"); return await tools.bootToBasic(); } }));
  const results = await play([plan("a"), plan("b"), plan("c", { from: "a" })], broken, 1);
  assert.deepEqual(results.map(({ failures }) => failures), [["not finished: gone"], [], ['not run, because the case "a" did not finish']]);
  assert.equal(broken.opened, 2);
  const late = farm(ECHO, { fail: (number) => number === 1 });
  assert.deepEqual((await play([plan("a"), plan("b")], late)).map(({ failures }) => failures), [[], []]);
  assert.deepEqual((await play([plan("a"), plan("b")], farm(ECHO, { fail: (number) => number === 1 }), 1)).map(({ failures }) => failures), [[], []], "the only worker tries again");
  await assert.rejects(() => play([plan("a"), plan("b")], farm(ECHO, { fail: () => true })), /no VICE/);
  const once = await play([plan("a", { state: { off: true }, disk: image("disk") }), plan("b")], farm(ECHO, { fail: (number) => number > 1 }), 1);
  assert.deepEqual(once.map(({ failures }) => failures), [[], ["not run: no VICE"]]);
  const brief = await play([plan("a"), plan("b")], farm(ECHO), 1, -1);
  assert.deepEqual(brief.map(({ failures }) => failures), [["not run, because the call took 0 s"], ["not run, because the call took 0 s"]]);
});

test("a worker that waits for the disk of a case lets the others work when an emulator fails", async () => {
  const results = await play([plan("a"), plan("b", { from: "a" }), plan("c", { from: "b" })], farm(ECHO, { fail: (number) => number === 1 }), 3);
  assert.deepEqual(results.map(({ failures }) => failures), [[], [], []]);
});

test("a cancelled call stops its cases", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(() => runCases([plan("a")], (fn) => farm(ECHO).second({}, fn), { prg: PRG, patience: 20, place: String, symbols: new Map(), size: 1, signal: controller.signal }), /cancelled/);
});

test("a long report keeps to its limit and names a file with the rest", () => {
  const screen = Array.from({ length: 25 }, (_, row) => `ROW ${row} ${"X".repeat(30)}`).join("\n");
  const result = (name, failures) => ({ plan: { ...plan(name), standard: 1, files: [["A", true]] }, frames: 100, failures, screen, changes: "disk unchanged", shots: [] });
  const text = casesReport([...Array.from({ length: 8 }, (_, index) => result(`fails ${index}`, [`step 1: ${"why ".repeat(20)}`])), result("fine", [])], { emulators: 4, seconds: 9 });
  assert.ok(text.length < 2700, `${text.length} characters`);
  assert.match(text, /^9 cases \(PAL, 4 VICE, 9 s\): 1 passed, 8 failed\.\nok fine\n/);
  for (let index = 0; index < 8; index += 1) assert.ok(text.includes(`FAILED fails ${index}, step 1`));
  const file = /The complete report: (.*)$/.exec(text)[1];
  assert.match(fs.readFileSync(file, "utf8"), /24\|ROW 24[^]*\nok fine: disk unchanged$/);
  // Many cases that change much: each keeps its line.
  const many = casesReport(Array.from({ length: 40 }, (_, index) => ({ ...result(`saves ${index}`, []), changes: `+ "FILE ${index}" ${"X".repeat(150)}` })), { emulators: 4, seconds: 9 });
  assert.ok(many.length < 2500, `${many.length} characters`);
  assert.match(many, /\nok saves 39: \+ "FILE 39" X+\.\.\.\nThe complete report: /);
});

test("the text monitor changes a disk and reports what VICE says", async () => {
  const commands = [];
  const server = net.createServer((socket) => socket.on("data", (data) => {
    const line = data.toString().trim();
    commands.push(line);
    // A mark is answered with its number in decimal, behind the answer to the command; the prompt before says nothing.
    const mark = /^print \$([0-9a-f]+)$/.exec(line);
    if (mark) { commands.pop(); setTimeout(() => socket.write(`\t${parseInt(mark[1], 16)}\n(C:$e5cf) `), 3); }
    else if (line === "detach 9") socket.destroy();
    else if (line.includes("bad")) { socket.write("(C:$e5cf) "); setTimeout(() => socket.write("Failed.\n(C:$e5cf) "), 1); }
    else socket.write("(C:$e5cf) ");
  }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let nudges = 0;
  const monitor = await TextMonitor.connect(server.address().port, async () => { nudges += 1; });
  try {
    await monitor.attach("/tmp/a.d64");
    await monitor.attach("");
    await assert.rejects(() => monitor.attach("/tmp/bad.d64"), /could not change the disk: Failed\./);
    await assert.rejects(() => monitor.attach('a"b'), /quotation mark/);
    await assert.rejects(() => monitor.attach("x".repeat(300)), /too long/);
    await assert.rejects(() => monitor.attach("", 9), /closed the connection/);
    assert.deepEqual(commands, ['attach "/tmp/a.d64" 8', "detach 8", 'attach "/tmp/bad.d64" 8', "detach 9"]);
    assert.ok(nudges > 0);
  } finally {
    monitor.close();
    server.close();
  }
  await assert.rejects(() => TextMonitor.connect(1, async () => {}), /ECONNREFUSED/);
});
