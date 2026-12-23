// The operation c64_program run_and_check: what it accepts, how it builds, and its answer, with the model of the C64 as VICE.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { programModule } from "../src/tools/registry/program.js";
import { toolHelp } from "../src/tools/toolHelp.js";
import { buildForCheck, looksLikeBasic, otherPlay, otherStandard, sourceLines } from "../src/tools/programReview.js";
import { publishedToolDescription } from "../src/tools/types.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { getProgramImage, getSymbolAddress } from "../src/tools/translation/symbolRegistry.js";
import { CHECKED } from "./fixtures/reviewCorpus.mjs";
import { reviewMonitor } from "./helpers/reviewMonitor.mjs";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Calls the operation as the server does; the machine is the model with `source` in it. */
async function check(source, args, { platform = "vice", second, here = second !== undefined, boot = () => {}, attachDisk } = {}) {
  const monitors = [];
  const client = {
    viceRunsHere: async () => here,
    ...(second ? { viceSecondEmulator: (options, fn) => second(options, (monitor) => { monitors.push(monitor); return fn(monitor, { ...(attachDisk ? { attachDisk } : {}), bootToBasic: async () => ({ promptOk: true }) }); }) } : {}),
    viceBreakpoints: async () => [],
    async viceExclusiveMonitor(fn) {
      const monitor = reviewMonitor(source);
      monitors.push(monitor);
      // A second run needs a machine at the start of the program again.
      return await fn(monitor, { bootToBasic: async () => { boot(monitor); if (monitor.machine.executed() > 0) Object.assign(monitor, { ...reviewMonitor(source), values: monitor.values, resourceGet: monitor.resourceGet, resourceSet: monitor.resourceSet }); return { promptOk: true }; } });
    },
  };
  const ctx = { client, rag: {}, logger: quiet, platform: { id: platform, features: [], limitedFeatures: [] }, setPlatform() {} };
  const result = await programModule.invoke("c64_program", { op: "run_and_check", ...args }, ctx);
  return { result, monitors, text: result.content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n") };
}

test("a model finds run_and_check in the tool list, with its parameters", () => {
  const tool = programModule.describeTools().find(({ name }) => name === "c64_program");
  assert.ok(tool.inputSchema.properties.op.enum.includes("run_and_check"));
  for (const name of ["program", "path", "frames", "script", "cases", "disk", "pilot", "watch", "zoom", "bothStandards"]) assert.ok(tool.inputSchema.properties[name], name);
  assert.match(publishedToolDescription(tool), /- run_and_check\(.*script\?.*cases\?.*\).*type: faults by line.*Disk faults, many cases, PAL\+NTSC/);
});

test("[A:TOOL-960r] run_and_check answers with one short text and one image, and registers the labels", async () => {
  const { bad } = CHECKED.torn_sprite;
  const { result, text } = await check(bad, { program: bad, frames: 60 });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /^Checked 60 frames \(PAL\): \d faults?\./);
  // The line of the store in the source.
  const line = bad.split("\n").findIndex((row) => row.startsWith("mv:")) + 1;
  assert.match(text, new RegExp(`mv \\(\\$C0[0-9A-F]{2}, line ${line}\\)`));
  assert.ok(text.length <= 1600, `${text.length} characters`);
  assert.deepEqual(result.content.map(({ type }) => type), ["text", "image"]);
  const [, directory, names] = /Pictures \(shown in this order; files in (.*)\): (.*)\.$/.exec(text);
  for (const name of names.split(", ")) assert.equal(fs.readFileSync(path.join(directory, name)).subarray(1, 4).toString(), "PNG");
  // A report on source text explains its faults, whatever the call before was about: it may be another program.
  const again = await check(bad, { program: bad, frames: 60, zoom: [10, 20, 40, 0] });
  assert.match(again.text, /\n1\. Sprite 0 is torn/);
  assert.doesNotMatch(again.text, /As before/);
  // The second report on the same file names the fault and its place, and does not explain it again.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-again-")), "torn.asm");
  fs.writeFileSync(file, bad);
  assert.match((await check(bad, { path: file, frames: 60 })).text, /\n1\. Sprite 0 is torn/);
  assert.match((await check(bad, { path: file, frames: 60 })).text, new RegExp(`\\nAs before: Sprite 0 is torn .*mv \\(\\$C0[0-9A-F]{2}, line ${line}\\)`));
  assert.equal(Buffer.from(again.result.content[1].data, "base64").subarray(1, 4).toString(), "PNG", "a zoom without a height shows one line");
  assert.equal(Buffer.from(result.content[1].data, "base64").subarray(1, 4).toString(), "PNG");
  assert.equal(getSymbolAddress("mv") !== undefined, true);
  assert.equal(getProgramImage().address, 0xc000);
});

test("run_and_check compares both video standards and leaves the machine as it was", async () => {
  const { good } = CHECKED.late_loop;
  const { result, text, monitors } = await check(good, { program: good, frames: 50, bothStandards: true });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /NTSC/);
  assert.equal(monitors[0].values.get("MachineVideoStandard"), 1);
});

test("with few processors the result of one standard is not lost when the other fails", async () => {
  const { good } = CHECKED.late_loop;
  const { text, monitors } = await check(good, { program: good, frames: 50, bothStandards: true }, { boot: (monitor) => { if (monitor.values.get("MachineVideoStandard") === 2) throw new Error("VICE does not answer"); } });
  assert.match(text, /^Checked 50 frames \(PAL\): no fault/);
  assert.match(text, /\nNTSC: not checked: VICE does not answer\n/);
  assert.equal(monitors[0].values.get("MachineVideoStandard"), 1);
});

test("with a disk and few processors each standard gets an emulator of its own, one after the other", async () => {
  const { good } = CHECKED.late_loop;
  const started = [];
  let open = 0;
  const second = (broken) => async (options, run) => {
    started.push(options.args);
    assert.equal(open, 0, "the emulator before was stopped");
    if (broken && options.args) throw new Error("no answer");
    const monitor = reviewMonitor(good, { resources: { MachineVideoStandard: options.args ? 2 : 1, Drive8Type: 1541, AttachDevice8d0Readonly: 0 } });
    const set = monitor.resourceSet;
    monitor.resourceSet = async (name, value) => { assert.notEqual(name, "MachineVideoStandard", "VICE hangs when the drive is set after the standard"); await set(name, value); };
    monitor.memGetBank = ((read) => async (from, to, bank, memspace) => memspace === 1 ? Buffer.of(0) : await read(from, to, bank))(monitor.memGetBank);
    open += 1;
    try { return await run(monitor); } finally { open -= 1; }
  };
  const args = { program: good, frames: 50, bothStandards: true, disk: { files: [] } };
  const both = await check(good, args, { second: second(false), here: false, attachDisk: async () => {} });
  assert.match(both.text, /^Checked 50 frames \(PAL\): no fault.*\nDisk: disk unchanged\.\nNTSC: /s);
  assert.deepEqual(started, [undefined, ["-ntsc"]]);
  const one = await check(good, args, { second: second(true), here: false, attachDisk: async () => {} });
  assert.match(one.text, /^Checked 50 frames \(PAL\): no fault/);
  assert.match(one.text, /\nNTSC: not checked: no answer\n/);
});

test("pictures that were asked for and are not there are named", async () => {
  const { good } = CHECKED.late_loop;
  const { text } = await check(good, { program: good, frames: 50, script: Array.from({ length: 8 }, (_, index) => ({ at: 10 + index, shot: `s${index + 1}` })) });
  assert.match(text, /\nPictures not taken, because a run takes at most 6: s7, s8\.\n/);
  assert.match(text, /\nNot shown, because the next picture is the same: s1, .*s6\.\n/);
});

const twoAtOnce = { skip: os.availableParallelism() < 4 };

test("two emulators check both video standards at once, and the machine of the user keeps its own", twoAtOnce, async () => {
  const { good } = CHECKED.late_loop;
  const started = [];
  const ntsc = await check(good, { program: good, frames: 50, bothStandards: true, watch: ["frame"] }, { second: (options, run) => { started.push(options); return run(reviewMonitor(good, { resources: { MachineVideoStandard: 2 } })); } });
  assert.equal(ntsc.result.isError ?? false, false, ntsc.text);
  assert.deepEqual(started, [{ args: ["-ntsc"] }]);
  assert.match(ntsc.text, /NTSC/);
  assert.equal(ntsc.monitors.length, 2);
  assert.equal(ntsc.monitors[0].values.get("MachineVideoStandard"), 1);
  // Without a second VICE the first result is not lost.
  const alone = await check(good, { program: good, frames: 50, bothStandards: true }, { second: async () => { throw new Error("VICE did not start"); } });
  assert.match(alone.text, /^Checked 50 frames \(PAL\): no fault/);
  assert.match(alone.text, /NTSC: not checked: VICE did not start/);
});

test("a label with the name frame does not hide the number of the frame, and the report says so", async () => {
  const program = "*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n inc frame\nw2: cmp $d012\n beq w2\n jmp main\nframe: !byte 200";
  const { text } = await check(program, { program, frames: 60, watch: ["frame > 40", "@frame"] });
  assert.match(text, /\nframe is the number of the frame here; the label of the program is @frame\.\n/);
  assert.match(text, /Watched: frame > 40 1 \(0 to 1\)/);
  assert.doesNotMatch((await check(program, { program, frames: 60, watch: ["@frame"] })).text, /is the number of the frame/);
});

test("a constant is no name of a place in the code", async () => {
  const program = "SPEED = $c002\n*=$c000\nstart: ldx #SPEED & 255\n nop\n nop\n nop\nbad: .byte $02";
  const { text } = await check(program, { program, frames: 60 });
  assert.match(text, /JAM.* bad \(\$C005, line 7\)/);
  assert.doesNotMatch(text, /SPEED/);
});

test("the values and rules that differ on the other standard are named", () => {
  const checked = (watched, unused) => ({ watch: { summary: () => watched }, pilot: { unused } });
  assert.deepEqual(otherPlay(checked("score 1", undefined), checked("score 1", undefined), "NTSC"), []);
  assert.deepEqual(otherPlay(checked("score 1", '1 "x"'), checked("score 2", undefined), "NTSC"), ["Watched on NTSC: score 2.", "Pilot rules never used on NTSC: none."]);
  assert.deepEqual(otherPlay({}, {}, "NTSC"), []);
});

test("[A:TOOL-107] the example of a pilot in the help plays its game", async () => {
  const tool = programModule.describeTools().find(({ name }) => name === "c64_program");
  const example = tool.metadata.examples.map(({ arguments: args }) => args).find(({ op }) => op === "run_and_check");
  const help = toolHelp(tool, "run_and_check");
  assert.ok(help.includes(`Example: ${JSON.stringify(example)}`));
  for (const word of [/`set`/, /`shot`/, /word\(label\)/, /label\[index\]/]) assert.match(help, word);
  const bee = fs.readFileSync(new URL("./fixtures/pilot/bee.asm", import.meta.url), "utf8").replace(/^\*=\$0801[^]*?(?=\*=\$0810)/m, "");
  const { path: _file, bothStandards: _both, ...args } = example;
  const { result, text } = await check(bee, { ...args, program: bee, frames: 200 });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /Pilot, frames or times that each rule was used: 1, /);
  assert.match(text, /Watched: word\(score\) [1-9]0 \(0 to [1-9]0\), lives \d \(0 to 3\), xs\[flower & 7\]/);
});

test("run_and_check refuses what it cannot use before the machine is touched", async () => {
  const refused = async (args, message) => {
    const { result, text, monitors } = await check("*=$c000\n rts", args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(text, message);
    assert.equal(monitors.length, 0);
  };
  await refused({ program: "*=$c000\n lda #\n bogus x" }, /Assembly failed with 2 errors:\n.*:2/);
  await refused({}, /exactly one of program .* and path/);
  await refused({ program: "*=$c000\n rts", script: [{ joy2: "jump" }] }, /script\[0\]\.joy2/);
  await refused({ program: "*=$c000\n rts", script: [{ expect: { nolabel: 1 } }] }, /nolabel/);
  await refused({ program: "*=$c000\n rts", frames: 3 }, /frames/);
  await refused({ program: "*=$c000\n rts", pilot: [{ if: "nolabel", joy2: "up" }] }, /pilot\[0\]\.if.*nolabel/);
  await refused({ program: "*=$c000\n rts", watch: ["1 +"] }, /watch\[0\]/);
});

test("run_and_check builds source, BASIC, a PRG with its labels, and a project", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-check-op-"));
  try {
    const file = (name, data) => { const target = path.join(directory, name); fs.writeFileSync(target, data); return target; };
    const source = "*=$c000\nstart: inc $d020\n jmp start\n";
    const assembled = await buildForCheck({ path: file("a.asm", source) });
    assert.equal(assembled.symbols.get("start"), 0xc000);
    assert.equal(assembled.lines.get(0xc003), "3");
    const basic = await buildForCheck({ path: file("b.bas", '10 PRINT "HI"') });
    assert.deepEqual([...basic.prg.slice(0, 2)], [0x01, 0x08]);
    assert.equal((await buildForCheck({ program: '10 PRINT "HI"' })).prg.length, basic.prg.length);
    const prg = file("c.prg", assemblyToPrgDetailed(source).prg);
    const labelled = await buildForCheck({ path: prg, symbolsFile: file("c.labels", "al C:c000 .start\n") });
    assert.equal(labelled.symbols.get("start"), 0xc000);
    assert.equal((await buildForCheck({ path: prg })).prg.length, 8);
    await assert.rejects(buildForCheck({ path: file("d.prg", "x") }), /shorter than 3 bytes/);
    file("main.asm", " .segment \"code\"\nstart: inc $d020\n jmp start\n");
    const manifest = (entry) => JSON.stringify({ name: "demo", toolchain: { kind: "builtin" }, sources: [entry], entry, segments: [{ name: "code", start: "$C000", end: "$C0FF", kind: "code" }], vicBank: 0, port01Plan: [{ phase: "all", value: 55 }] });
    file("c64project.json", manifest("main.asm"));
    const project = await buildForCheck({ path: directory });
    assert.equal(project.symbols.get("start"), 0xc000);
    assert.equal(project.lines.get(0xc003), "3");
    assert.equal(project.segments[0].name, "code");
    file("broken.asm", " .segment \"code\"\n lda #\n");
    file("c64project.json", manifest("broken.asm"));
    await assert.rejects(buildForCheck({ path: path.join(directory, "c64project.json") }), /The build failed:\n.*broken\.asm:2/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a listing is told from source, and lines name their file when there are several", () => {
  assert.equal(looksLikeBasic("10 PRINT 5"), true);
  assert.equal(looksLikeBasic("\n 20?\"A\""), true);
  assert.equal(looksLikeBasic("*=$c000\n rts"), false);
  assert.equal(looksLikeBasic("start: rts"), false);
  const row = (file, address) => ({ file, line: 7, address, byteCount: 1, bytes: [0], text: "" });
  assert.deepEqual([...sourceLines([row("/p/a.asm", 1), row("/p/src/b.asm", 2)], "/p")], [[1, "a.asm:7"], [2, "src/b.asm:7"]]);
});

test("the other standard adds only what is wrong there", () => {
  const report = (summary, ...faults) => ({ summary, faults, notes: [], measured: "" });
  const pal = report("Checked 500 frames (PAL): 1 fault.", "The loop is late 5 times.");
  assert.deepEqual(otherStandard(pal, report("Checked 500 frames (NTSC): 1 fault.", "The loop is late 9 times."), "NTSC"), ["NTSC: no other fault."]);
  assert.deepEqual(otherStandard(pal, report("Checked.", "A sprite is torn."), "NTSC"), ["Only on NTSC: A sprite is torn."]);
  assert.match(otherStandard(pal, report("The program jammed in frame 3: 1 fault.", "JAM."), "NTSC")[0], /^Only on NTSC: The program jammed in frame 3: 1 fault\. JAM\.$/);
});
