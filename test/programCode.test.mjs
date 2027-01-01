// The operation c64_program run_js with the model of the C64 as VICE: what the caller's code sees and does, the comparison
// of two runs, and the answer. The process of the code is the real one.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { programModule } from "../src/tools/registry/program.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { toolHelp } from "../src/tools/toolHelp.js";
import { publishedInputSchema, publishedToolDescription } from "../src/tools/types.js";
import { assemblyToPrg } from "../src/tools/translation/assembler.js";
import { reviewMonitor } from "./helpers/reviewMonitor.mjs";
import { RIGHT, WRONG } from "./fixtures/judgeCorpus.mjs";

/** Counts the frames in `count`; the joystick moves `x`; each key is shown at the top left; X leads to a BRK, Z to a JAM. */
const DEMO = `*=$c000
  lda #0
  sta $c6
  sta count
main: lda $d011
  bpl main
low: lda $d011
  bmi low
tick: inc count
  lda $dc00
  and #$08
  bne still
  inc x
still: lda $c6
  beq main
  lda $0277
  ldx #0
  stx $c6
  cmp #$58
  beq crash
  cmp #$5a
  beq halt
  and #$3f
  sta $0400
  jmp main
crash: brk
halt: !byte $02
count: !byte 0
x: !byte 0
wide: !word $0201`;

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Emulators that run the program of the call; `programs` are the sources of a call with two versions, and the one that is loaded runs. With `together` the first one waits for the second. */
function machines({ programs = [], fail = () => false, monitors = [], lost = false, together = false } = {}) {
  let both;
  const met = new Promise((resolve) => { both = resolve; });
  const state = { open: 0, most: 0, opened: 0, monitors, drive: [], options: [], resources: [] };
  const second = (source) => async (options, fn) => {
    state.options.push(options);
    const number = state.opened++;
    if (fail(number)) throw new Error("no VICE");
    state.open += 1;
    state.most = Math.max(state.most, state.open);
    if (state.opened === 2) both();
    if (together) await Promise.race([met, new Promise((resolve) => { setTimeout(resolve, 20_000).unref(); })]);
    const values = new Map([["MonitorChisLines", 8192], ["MachineVideoStandard", options.args?.[0] === "-ntsc" ? 2 : 1], ["JoyPort1Device", 1], ["JoyPort2Device", 1], ["Drive8Type", 1542], ["AttachDevice8d0Readonly", 0]]);
    const monitor = {};
    let handler = () => {};
    const fresh = (program = programs[0] ?? source) => {
      const machine = reviewMonitor(program, { hits: true });
      machine.setUnsolicitedHandler((...event) => handler(...event));
      Object.assign(monitor, machine, {
        setUnsolicitedHandler: (next) => { handler = next; },
        memSet: async (address, bytes) => {
          const loaded = programs.find((one) => one !== program && address === 0xc000 && Buffer.compare(assemblyToPrg(one).subarray(2), bytes) === 0);
          if (loaded) fresh(loaded);
          await (loaded ? monitor : machine).memSet(address, bytes);
        },
        resourceGet: async (name) => { if (!values.has(name)) throw new Error("no such resource"); return { type: "int", value: values.get(name) }; },
        resourceSet: async (name, value) => { state.resources.push([name, value]); values.set(name, value); if (name === "MonitorChisLines") await machine.resourceSet(name, value); },
        ...(lost ? { batch: async () => { throw new Error("VICE binary monitor connection closed"); } } : {}),
      });
    };
    fresh();
    state.monitors.push(monitor);
    try {
      return await fn(monitor, { bootToBasic: async () => { fresh(); return { promptOk: true }; }, attachDisk: async (file) => { state.drive.push(file === "" ? "out" : path.basename(file)); } });
    } finally { state.open -= 1; }
  };
  return { state, second };
}

async function run(code, args = {}, { here = true, signal, platform = "vice", ...options } = {}) {
  const { state, second } = machines(options);
  const program = args.path ? undefined : args.program ?? DEMO;
  const client = {
    viceRunsHere: async () => here, viceSecondEmulator: (settings, fn) => second(program)(settings, fn),
    viceExclusiveMonitor: (fn) => second(program)({}, fn), viceBreakpoints: async () => [],
  };
  const progress = [];
  const result = await programModule.invoke("c64_program", { op: "run_js", code, ...(program ? { program } : {}), ...args }, { client, rag: {}, logger: quiet, ...(signal ? { signal } : {}), platform: { id: platform, features: [], limitedFeatures: [] }, setPlatform() {}, reportProgress: (...values) => progress.push(values) });
  const text = result.content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n");
  assert.equal(state.open, 0, "no emulator is left");
  return { result, state, progress, text, log: text.split("\n").filter((line) => /^\d+: /.test(line)) };
}

test("the code sees the memory of each frame, by label, address and as words, and moves the joystick", async () => {
  const { log, text, result } = await run(`
    log(frame, peek("count"), word("wide"), word("wide+0"), peek("wide+1"), peek("count + 0x3"));
    let last = 0, steps = 0;
    run(30, () => { steps += peek("count") - last === 1 ? 1 : 0; last = peek("count"); });
    joy2("right"); run(10); joy2(""); run(5);
    log(peek("x"), steps);
    poke("count", 200); run(1); log(peek("count"), bytes("count", 2));
        poke(0x4000, [7, 8]); log(peek(0x4000), word(0x4000), bytes(0x3fff, 3));
    return { frame };`);
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /^Ran 46 frames \(PAL\) in \d+\.\d s\.\nResult: \{"frame":46\}\nLog \(frame: text\):\n/);
  assert.deepEqual(log.slice(0, 2), ["0: 0 0 513 513 2 2", "45: 10 29"]);
  assert.equal(log[2], "46: 201 [201,10]");
  // A page that the code has not read before has what it wrote.
  assert.equal(log[3], "46: 7 2055 [0,7,8]");
});

test("frame(count) runs frames while frame remains the current frame number", async () => {
  const { log, text, result } = await run("log(frame); frame(20); return [frame, frame + 1, frame % 2, frame === 20];");
  assert.match(text, /^Ran 20 frames \(PAL\) in \d+\.\d s\./);
  assert.deepEqual(log, ["0: 0"]);
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /Result: \[20,21,0,true\]/);
});

test("an address calls its function between the frames, with the registers and the beam, and can end the run", async () => {
  const { log, text } = await run(`
    const seen = [];
    at("tick", (cpu) => { seen.push(cpu.pc.toString(16) + " " + (cpu.line < 40) + " " + peek("count")); return peek("count") === 4; });
    log(run(20), frame, seen.length, seen[4]);
    at("tick"); log(run(3), seen.length, peek("count"));`);
  assert.equal(log.length, 2, text);
  assert.match(log[0], /^\d: true \d 5 c0[0-9a-f]{2} true 4$/);
  assert.match(log[1], /: false 5 [78]$/);
});

/** The program counts frames; `add` stands beside it: A + X + $02 into $03 and A, and Y goes down to 0. */
const ROUTINES = `${DEMO}
add: stx $04
  clc
  adc $04
  adc $02
  sta $03
again: dey
  bne again
  rts
never: jmp never`;

test("call runs a routine with values in the registers and the program goes on where it stood", async () => {
  const { log, text, result } = await run(`
    run(3); const before = [cpu(), peek("count")];
    poke(2, 30);
    const got = call("add", { a: 10, x: 2, y: 3 });
    log(got.a, got.x, got.y, peek(3), typeof got.cycles, Object.keys(got).join());
    const after = cpu();
    log(["pc", "a", "x", "y", "sp", "flags"].every((name) => before[0][name] === after[name]), peek("count") === before[1]);
    let seen = 0; at("again", () => { seen++; }); call("add", { y: 5 }); at("again"); log(seen);
    run(4); log(peek("count") - before[1] >= 4);`, { program: ROUTINES });
  assert.equal(result.isError ?? false, false, text);
  assert.deepEqual(log.map((line) => line.replace(/^\d+: /, "")), ["42 2 0 42 number cycles,a,x,y,flags", "true true", "5", "true"]);
});

test("call says what is wrong with a routine that does not return and with its arguments", async () => {
  const text = async (code) => (await run(code, { program: ROUTINES })).text;
  assert.match(await text('call("never", {}, 5);'), /call: never did not return within 5 frames; the CPU is at never/);
  assert.match(await text('call("add", { a: 256 });'), /call: a must be a byte from 0 to 255, but it is 256/);
  assert.match(await text('call("add", { z: 1 });'), /call: the registers are a, x and y, not z/);
  assert.match(await text('call("nix");'), /nix/);
  assert.match(await text('at("tick", () => { call("add"); }); run(3);'), /call\(\) lets/);
  assert.match(await text('at("again", () => true); call("add", { y: 2 });'), /call: a function of at\(\) ended the call of add/);
});

test("keys go in one by one, the text of the screen is read, and the machine starts again", async () => {
  const { log, text } = await run(`
    type("ab"); run(2); log(screen().split("\\n").length, screen()[0], frame > 2);
    joy2("fire"); run(1); reset(); log(frame, peek("count"), screen().length); run(3); log(peek("count"));`);
  assert.equal(log[2], "3: 2", text);
  assert.match(log[0], /^\d+: 25 B true$/);
  assert.match(log[1], /^0: 0 0 1024$/);
});

test("a crash of the program is an error of the run, with its place, in single frames and in many", async () => {
  for (const step of ["run(100)", "run(100, () => {})"]) {
    const { text, result } = await run(`run(3);\npoke("$0277", 0x58); poke("$c6", 1);\n${step};\nlog("not reached");`);
    assert.equal(result.isError, true);
    assert.match(text, /^Ran \d+ frames \(PAL\) in .*\nStopped in frame [45]: the program crashed: BRK at crash \(\$C0[0-9A-F]{2}, line 26\)\.$/, text);
    const halted = await run(`run(3);\npoke("$0277", 0x5a); poke("$c6", 1);\n${step};\nlog("not reached");`);
    assert.match(halted.text, /the CPU halted at a JAM opcode at halt \(\$C0[0-9A-F]{2}, line 27\)/, halted.text);
    assert.doesNotMatch(halted.text, /not reached/);
  }
});

test("a program with code of its own below the BRK handler of the KERNAL loses no frame", async () => {
  // The checkpoint of the driver at $FE66 stops the CPU there once in each frame.
  const program = DEMO.replace("main: lda", "  sei\n  lda #$35\n  sta $01\n  lda #$60\n  sta $fe66\nmain: lda").replace("tick: inc", "  jsr $fe66\ntick: inc");
  const { log, text } = await run(`
    run(5);
    const first = peek("count"); run(120); log(peek("count") - first, frame);
    const second = peek("count"); let odd = 0, last = second; run(20, () => { if (peek("count") !== last + 1) odd += 1; last = peek("count"); }); log(last - second, odd, frame);`, { program });
  assert.deepEqual(log, ["125: 120 125", "145: 20 0 145"], text);
});

test("a mistake names the frame, the line and its text, and keeps the log until then", async () => {
  const { text, result } = await run("log('a');\nrun(3);\nlog('b', nothing);");
  assert.equal(result.isError, true);
  assert.match(text, /^Ran 3 frames \(PAL\) in \d+\.\d s\.\nStopped in frame 3, line 3 of the code: ReferenceError: nothing is not defined\. Functions: run\(count, each\), .*, log\. Their arguments: c64:\/\/help\/c64_program#run_js\.\n {2}log\('b', nothing\);\nLog \(frame: text\):\n0: a$/);
  const standard = Object.getOwnPropertyNames(vm.runInNewContext("globalThis"));
  const { log: names } = await run("log(Object.getOwnPropertyNames(globalThis).join(' '))");
  const offered = names[0].replace(/^\d+: /, "").split(" ").filter((name) => !standard.includes(name) && name !== "console");
  assert.ok(offered.length > 15 && offered.includes("joy2"), names[0]);
  for (const name of offered) assert.match(text, new RegExp(`[ ,]${name}\\b.*Their arguments`), `the text names ${name}`);
  const similar = await run("peek('cuont')");
  assert.match(similar.text, /line 1 of the code: Error: "cuont" is no label of the program; did you mean "count"\?\.\n/);
  const syntax = await run("run(;");
  assert.match(syntax.text, /^Ran 0 frames .*\nStopped in frame 0, line 1 of the code: SyntaxError: Unexpected token ';'\. All functions: \S+\n {2}run\(;$/);
  assert.equal(syntax.state.opened, 0, "no emulator starts for a mistake in the text");
  const bare = await run("log(peek(count));");
  assert.match(bare.text, /ReferenceError: count is not defined\. A label is written in quotes: peek\("count"\)\.\n/);
  const inside = await run("at('tick', () => {\n  peek('nix');\n});\nrun(5);");
  assert.match(inside.text, /line 2 of the code: Error: "nix" is no label/);
});

test("the pictures come as image and as files; names may repeat", async () => {
  const { text, result } = await run("run(1); log(pixel(-8, 16), row(17), column(-7)[0]); shot('Start 1'); run(1); shot(); shot(); for (let i = 0; i < 12; i += 1) shot('more' + i);");
  assert.match(text, /\n1: 1 \[\[-8,6\]\] \[16,6\]\n/);
  const [, directory, names] = /Pictures \(shown in this order; files in (.*)\): (.*)\.$/.exec(text);
  assert.deepEqual(names.split(", ").slice(0, 3), ["1-start-1.png", "2-picture.png", "2-picture-2.png"]);
  for (const name of names.split(", ")) assert.equal(fs.readFileSync(path.join(directory, name)).subarray(1, 4).toString(), "PNG");
  assert.match(text, /\nPictures not taken, because a run keeps at most 12: more9, more10, more11\.\n/);
  assert.equal(result.content[1].type, "image");
});

test("a long log is shortened in the answer and complete in a file", async () => {
  const { text } = await run("for (let i = 0; i < 900; i += 1) log('value', i, 'x'.repeat(20));");
  assert.ok(text.length < 3_600, `${text.length}`);
  const [, file] = /\nLog \(frame: text\), all 900 lines in (.*):\n0: value 0 /.exec(text);
  assert.match(text, /\n\.\.\. \d+ lines \.\.\.\n0: value \d+ (.*\n)+0: value 899 x+$/);
  assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 900);
  assert.match((await run("run(2)")).text, /^Ran 2 frames .*\nThe code logged nothing and returned nothing\.$/);
});

test("the same code runs on two versions of a program at once, and the answer shows where their logs differ", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-code-"));
  const changed = DEMO.replace("inc x", "inc x\n  inc x");
  fs.writeFileSync(path.join(folder, "old.asm"), DEMO);
  fs.writeFileSync(path.join(folder, "new.asm"), changed);
  const code = 'joy2("right"); log("start"); run(3, () => { log("x", peek("x")); }); log("end"); return peek("x");';
  const files = { path: path.join(folder, "new.asm"), compare: path.join(folder, "old.asm") };
  const { text, state } = await run(code, files, { programs: [changed, DEMO], together: os.availableParallelism() >= 4 });
  assert.equal(state.most, os.availableParallelism() >= 4 ? 2 : 1);
  assert.match(text, /^Ran new\.asm and old\.asm: 3 frames each, \d+\.\d s\.\nnew\.asm: Result: 4\nold\.asm: Result: 2\nThe logs differ in 2 of 5 lines \(- new\.asm, \+ old\.asm; frame: text\):\n/);
  assert.match(text, /\n- 2: x 2\n\+ 2: x 1\n- 3: x 4\n\+ 3: x 2\n/);
  const [, first, second] = /\nThe logs: (.*), (.*)$/.exec(text);
  assert.match(fs.readFileSync(first, "utf8"), /^0: start\n1: x 0\n2: x 2\n/);
  assert.match(fs.readFileSync(second, "utf8"), /^0: start\n1: x 0\n2: x 1\n/);
  const same = await run(code, { compare: DEMO });
  assert.match(same.text, /^Ran first and second: 3 frames each, .*\nResult: 2\nThe logs have the same 5 lines, in the same frames\.\n/);
  // The same text at another time.
  const later = await run('run(100, () => peek("x") === 2 || joy2("right")); log("two");', { compare: DEMO.replace("inc x", "lda count\n  lsr\n  bcc still\n  inc x") });
  assert.match(later.text, /\nThe logs have the same line, but in other frames: "two" in frame \d+ and \d+\.\n/);
  // One of them crashes.
  const crash = await run("run(5); log('there');", { compare: DEMO.replace("tick: inc count", "tick: brk") }, { programs: [DEMO, DEMO.replace("tick: inc count", "tick: brk")] });
  assert.equal(crash.result.isError, true);
  assert.match(crash.text, /\nfirst: none\nsecond: Stopped in frame \d: the program crashed: BRK at tick/);
  // An emulator that does not start ends the call when the other one is gone.
  const none = await run(code, { compare: DEMO }, { fail: (number) => number === 1 });
  assert.equal(none.result.isError, true);
  assert.match(none.text, /no VICE/);
});

test("the code runs on PAL and NTSC at once", async () => {
  const { text, state } = await run("run(2); log(picture().y, picture().height);", { bothStandards: true });
  assert.deepEqual(state.options.map(({ args }) => args[0]).sort(), ["-ntsc", "-pal"]);
  assert.match(text, /^Ran PAL and NTSC: 2 frames each/);
});

test("a disk is in the drive when the code or the call uses one", async () => {
  const { text, state, log } = await run('disk("remove"); run(2); disk("protect"); disk("insert"); try { disk("eat"); } catch (error) { log(error.message); }', {});
  assert.deepEqual(state.drive, ["disk0.d64", "out", "disk0.d64", "out"], text);
  assert.equal(state.options[0].changesDisks, true);
  assert.deepEqual(log, ['2: disk: "eat" is not remove, insert, protect, unprotect, off, on']);
  assert.match(text, /\nDisk: .*\.$/);
  const off = await run('disk("off"); try { reset(); } catch (error) { log(error.message); } disk("on"); reset(); return frame;', { disk: "write protected" });
  assert.match(off.text, /Result: 0\n.*\n0: reset: switch the drive on before, with disk\("on"\)/);
  const alias = await run('const change = globalThis["di" + "sk"]; change("remove");');
  assert.match(alias.text, /disk: this run has no drive; give the argument disk/);
  const without = await run("run(1)");
  assert.deepEqual(without.state.options, [{}], "one run takes the video standard that VICE has");
  assert.deepEqual(without.state.drive, []);
});

test("what does not fit together is refused before an emulator starts", async () => {
  const refused = async (args, message, options, code = "run(1)") => {
    const { result, text, state } = await run(code, args, options);
    assert.equal(result.isError, true);
    assert.match(text, message);
    assert.equal(state.opened, 0);
  };
  await refused({ compare: DEMO, bothStandards: true }, /use one of compare and bothStandards/);
  await refused({ disk: { from: "a" } }, /from names a case of run_and_check/);
  await refused({ compare: DEMO }, /need a VICE that this server starts itself/, { here: false });
  await refused({ code: undefined }, /code/);
  await assert.rejects(run("run(1)", {}, { platform: "c64u" }), /requires backend vice/);
  await refused({}, /not found|no such file|ENOENT/i, {}, "missing-code.js");
});

test("[A:TOOL-121] the operation is a write: read-only access refuses it", async () => {
  const before = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try { await assert.rejects(toolRegistry.invoke("c64_program", { op: "run_js", program: DEMO, code: "run(1)" }, { client: {}, rag: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} }), /"run_js" is blocked.*"write".*read-only/); } finally { if (before === undefined) delete process.env.C64BRIDGE_ACCESS; else process.env.C64BRIDGE_ACCESS = before; }
});

test("one run uses the VICE that is there; the code may come from a file", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-code-")), "driver.js");
  fs.writeFileSync(file, "run(4);\nreturn peek('count');\n");
  const { text } = await run(file, {}, { here: false });
  assert.match(text, /^Ran 4 frames \(PAL\) in .*\nResult: [34]$/);
});

test("a cancelled call ends at once, a lost VICE and a loop without an end with their reason", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("cancelled")), 1_500);
  const began = Date.now();
  const cancelled = await run("log('x'); run(() => false);", {}, { signal: controller.signal });
  assert.equal(cancelled.result.isError, true);
  assert.match(cancelled.text, /cancelled/);
  assert.ok(Date.now() - began < 20_000);
  const { text, result } = await run("log('x'); run(5);", {}, { lost: true });
  assert.equal(result.isError, true);
  assert.match(text, /VICE/);
});

test("progress is told while the frames pass", async () => {
  const { progress } = await run("run(120)");
  assert.ok(progress.length >= 2 && progress.at(-1)[0] >= 100, JSON.stringify(progress));
});

test("a model finds run_js in the tool list, and its help has everything in one short text", () => {
  const tool = programModule.describeTools().find(({ name }) => name === "c64_program");
  assert.match(publishedToolDescription(tool), /- run_js\(code, .*compare\?.*\)/);
  const help = toolHelp(tool, "run_js");
  assert.ok(help.length < 4_000, `${help.length} characters`);
  const source = fs.readFileSync(new URL("../src/testing/code/sandbox.ts", import.meta.url), "utf8");
  const api = /const api = \{([\s\S]*?)\n\};/.exec(source)[1];
  const names = [...api.matchAll(/^ {2}([a-z][a-z0-9]*)(?:\(|:|,)/gm)].map(([, name]) => name).filter((name) => name !== "console");
  assert.ok(names.length >= 18, names.join(" "));
  for (const name of [...names, "joy2", "cpu", "frame"]) assert.match(help, new RegExp(`\\b${name}\\b`), `${name} is in the help`);
});

/** Shows an A at the top left; a constant has the address of its loop. */
const BARE = "lives = $c005\n*=$c000\n lda #1\n sta $0400\nmain: jmp main";
const UNDER_ROM = "*=$a000\nstart: lda #1\n sta $0400\nmain: jmp main";
const NO_BASIC_LINE = "*=$0801\nstart: lda #1\n sta $0400\nmain: jmp main";

test("a program that does not start ends the run with the cause, as in run_and_check", async () => {
  const rom = await run('log("no");', { program: UNDER_ROM });
  assert.equal(rom.result.isError, true);
  assert.match(rom.text, /\nStopped in frame 0: The program did not start: it loads from \$A000 to \$A007 into the RAM below the ROM, and SYS40960 executes what lies in front of it\. /);
  const same = await run('log("no");', { program: UNDER_ROM, bothStandards: true });
  assert.equal(same.text.split("did not start").length, 2, same.text);
  // RUN made something else of the code; the machine runs another program. The code waits, returns, or fails.
  const cause = /The program did not start: RUN looks for a BASIC line at \$0801, but the output begins there with start \(\$0801, line 2\)\. Put a line such as/;
  for (const [code, frame] of [["run(() => false);", 100], ["run(9); return 1;", 9], ["run(3); throw new Error('no title');", 3]]) {
    const { text, result } = await run(code, { program: NO_BASIC_LINE }, { programs: [BARE] });
    assert.equal(result.isError, true, code);
    assert.match(text, cause, code);
    assert.match(text, new RegExp(`\\nStopped in frame ${frame}: `), code);
  }
});

test("code at $0801 without a BASIC line that runs all the same is a program as any other", async () => {
  const { text, result } = await run("run(110); reset(); run(3); return [frame, peek(0x400)];", { program: NO_BASIC_LINE });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /Result: \[3,1\]/);
});

test("a constant names no place in the code", async () => {
  const { text } = await run("run(20);", { program: "bad = $20\n*=$c000\n ldx #0\nput: lda code,x\n sta $20,x\n inx\n cpx #1\n bne put\n jmp $20\ncode: !byte 0" });
  assert.match(text, /BRK at \$0020\.?(\n|$)/, text);
});

for (const [kind, wait] of [["many frames at once", "run(50)"], ["each frame", "run(50, () => {})"]]) {
  test(`with ${kind}, a BRK that the program's own interrupt handler takes ends the run, and one that the program uses does not`, async () => {
    const taken = await run(`${wait}; log("no");`, { program: WRONG["a BRK that the interrupt handler takes for an interrupt"].source });
    assert.match(taken.text, /\nStopped in frame 40: the program crashed: BRK at bad\+5 \(\$C0[0-9A-F]{2}, line \d+\); the interrupt handler irq \(\$C0[0-9A-F]{2}, line \d+\) took it for an interrupt, because it does not test the B flag\.$/, taken.text);
    for (const [name, wanted] of [["calls through BRK", "calls"], ["tasks that change with BRK", "ticks"]]) {
      const { text, result } = await run(`${wait}; log(frame, peek("${wanted}") > 0);`, { program: RIGHT[name] });
      assert.equal(result.isError ?? false, false, text);
      assert.match(text, /^Ran 50 frames .*\n(.*\n)*50: 50 true$/, `${name}: ${text}`);
    }
  });
}

test("the program's own handler behind $0316 is there for BRK alone", async () => {
  const vector = "*=$c000\nstart: lda #<own\n sta $0316\n lda #>own\n sta $0317\nmain: brk\n nop\n inc $0400\n ldx #0\nw: dex\n bne w\n jmp main\nown: pla\n tay\n pla\n tax\n pla\n rti";
  assert.match((await run("run(40); log(frame, peek(0x400) > 9);", { program: vector })).text, /\n40: 40 true$/);
});

test("a frame costs one exchange, with the bytes that the code has read and no others", async () => {
  const { state, text } = await run(`
    run(100, () => { peek("count"); word("wide"); screen(); });
    log(peek("count"), screen().length);`);
  assert.match(text, /\n100: \d+ 1024$/, text);
  const { reads } = state.monitors[0];
  // The program is loaded and started, each place is asked for once, and the CPU stands at one of few addresses.
  const alone = reads.filter((read) => read.alone).length;
  assert.ok(alone < 30, `${alone} reads alone`);
  const chips = new Set(reads.filter(({ from }) => from >= 0xd000 && from < 0xe000).map(({ from, to }) => `${from.toString(16)}-${to.toString(16)}`));
  assert.deepEqual([...chips].sort(), ["d018-d018", "dd00-dd00"], "a read of the timers would disturb the program");
  assert.ok(reads.filter(({ from, to, alone: single }) => !single && from >= 0xc000 && from < 0xd000 && to - from < 12).length >= 95);
});

test("the text of the screen is that of each frame, whether it has changed or not", async () => {
  const { log, text } = await run(`
    const all = [];
    run(6, (now) => { if (now === 2 || now === 5) poke(0x400, now); all.push(screen()[0]); });
    poke(0x400, 7); all.push(screen()[0], screen()[0]);
    log(all.join(""));`, { program: "*=$c000\nmain: jmp main" });
  assert.match(log[0], /^6: [^B]BBBEEGG$/, text);
});

test("a BRK is looked for before each instruction only while the program has the KERNAL off", async () => {
  const each = "run(80, () => {});";
  const on = (await run(each)).state.monitors[0].log;
  assert.equal(on.filter((line) => line.startsWith("disable")).length, 1);
  assert.equal(on.filter((line) => line.startsWith("enable")).length, 0);
  assert.equal((await run("run(80, () => {}); run(5); run(5);")).state.monitors[0].log.filter((line) => line.startsWith("enable")).length, 1, "many frames at once cost no waiting");
  const off = (await run(each, { program: RIGHT["tasks that change with BRK"] })).state.monitors[0].log;
  assert.equal(off.filter((line) => line.startsWith("disable")).length, 0);
});

test("a run without a disk has no drive, and the emulator gets it back", async () => {
  const drives = ({ state }) => state.resources.filter(([name]) => name === "Drive8Type");
  assert.deepEqual(drives(await run("run(2);")), [["Drive8Type", 0], ["Drive8Type", 1542]]);
  assert.deepEqual(drives(await run("throw 1;")), [["Drive8Type", 0], ["Drive8Type", 1542]]);
  assert.ok(!drives(await run("run(2);", { disk: "full" })).some(([, value]) => value === 0));
});

test("an instruction that becomes a JAM later, where the CPU has long stood, ends the run", async () => {
  const { text } = await run("run(60, () => {}); poke('main', 2); run(200, () => {});", { program: "*=$c000\nmain: jmp main" });
  assert.match(text, /the CPU halted at a JAM opcode at main \(\$C000, line 2\)/, text);
  assert.ok(Number(/Stopped in frame (\d+)/.exec(text)[1]) <= 115, text);
});

test("what the CPU sees is read with its own word, by label as well", async () => {
  const { log, text } = await run(`
    run(2);
    log(peek("cpu count") === peek("count"), peek("cpu $0001"), bytes("cpu wide", 2));`);
  assert.deepEqual(log, ["2: true 55 [1,2]"], text);
});

test("frames in which the code reads nothing are counted as well", async () => {
  const { log, text } = await run(`
    run(3); const before = peek("count");
    run(150, () => {}); run(5, () => {});
    log(peek("count") - before, frame);`);
  assert.deepEqual(log, ["158: 155 158"], text);
});

test("an error of the code at the end keeps what the run has logged and shown", async () => {
  const { result, text } = await run(`run(5); shot("early"); log("one"); run(9, () => { log("each", frame); }); shot("late"); log("two"); row(311);`);
  assert.notEqual(result.isError, true, "a client may leave out the pictures of an error");
  assert.match(text, /Stopped in frame 14, line 1 of the code: RangeError: y 311 is outside of the picture/);
  assert.match(text, /\n5: one\n6: each 6\n(.*\n)*14: each 14\n14: two\nPictures \(.*5-early\.png, 14-late\.png\./, text);
  assert.equal(result.content.filter(({ type }) => type === "image").length, 1);
});

test("a stop at an address costs one exchange, for all that its function and the others read", async () => {
  const { state, log, text } = await run(`
    run(1); let stops = 0;
    at("tick", () => { stops++; peek("count"); word("wide"); peek("$D020"); peek(0xc100); });
    run(100, () => { for (let a = 0xc200; a < 0xc228; a++) peek(a); joy2(frame & 8 ? "left" : ""); });
    log(stops);`);
  const stops = Number(log[0]?.split(" ")[1]);
  assert.ok(stops >= 100, text);
  const alone = state.monitors[0].reads.filter((read) => read.alone).length;
  assert.ok(alone < 12, `${alone} reads alone for ${stops} stops`);
});

test("the first hidden BRK is named, also when the program reaches the handler of the KERNAL in the same exchange", async () => {
  const program = WRONG["a BRK that the interrupt handler takes for an interrupt"].source;
  // The BRK comes back two bytes behind itself, where the KERNAL is switched on and a second BRK stands.
  const wild = program.replace(/( stx \$d021\n brk\n)( brk\n)+/, (_, first) => `${first} nop\n lda #$37\n sta $01\n brk\n nop\n`);
  assert.notEqual(wild, program);
  for (const wait of ["run(60)", "run(60, () => {})"]) {
    const { text } = await run(wait, { program: wild });
    assert.match(text, /\nStopped in frame 40: the program crashed: BRK at bad\+5 .*the interrupt handler irq/, text);
  }
});

test("disassemble gives the instructions from a label or an address as text, with labels, from the RAM or what the CPU sees", async () => {
  const { text, result } = await run(`
    const lines = disassemble("$c000", 3).split("\\n"); log(lines.length, lines.join(" | "));
    log(disassemble("tick", 2));
    poke(0x4000, [0xa7, 0x02, 0x4c, 0x00, 0xc0]); log(disassemble(0x4000, 2));
    log(disassemble("cpu $4000", 1), disassemble(0xfffe, 5).split("\\n").length <= 2);`);
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /\n0: 3 C000 A900 LDA #\$00 \| C002 85C6 STA \$C6 \| C004 8D[0-9A-F]{2}C0 STA \$C0[0-9A-F]{2} ;count\n/, text);
  assert.match(text, /\n0: tick:\nC0[0-9A-F]{2} EE[0-9A-F]{2}C0 INC \$C0[0-9A-F]{2} ;count\nC0[0-9A-F]{2} AD00DC LDA \$DC00( ;\w+)?\n/, text);
  assert.match(text, /\n0: 4000 A702 LAX\* \$02\n4002 4C00C0 JMP \$C000( ;\w+)?\n0: 4000 A702 LAX\* \$02 true/, text);
});

test("disassemble says what is wrong with its arguments", async () => {
  assert.match((await run('disassemble("main");')).text, /disassemble: the count must be a whole number from 1 on/);
  assert.match((await run('disassemble("main", 5000);')).text, /disassemble: at most 4096 instructions/);
  assert.match((await run('disassemble("mian", 1);')).text, /"mian" is no label of the program; did you mean "main"\?/);
});

test("a long disassembly in the log is whole in the file", async () => {
  const { text } = await run('log(disassemble(0x2000, 600));');
  const file = /all 600 lines in (\S+?):\n/.exec(text)?.[1];
  assert.ok(file, text.slice(0, 400));
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 600);
  assert.match(lines[599], /^[0-9A-F]{4} /);
  assert.ok(text.length < 4000, `${text.length}`);
});

test("an unknown label of a label file says that the source knows constants as well", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-code-labels-"));
  try {
    fs.writeFileSync(path.join(directory, "demo.prg"), assemblyToPrg(DEMO));
    fs.writeFileSync(path.join(directory, "demo.lbl"), "al C:c000 .main\n");
    const args = { path: path.join(directory, "demo.prg"), symbolsFile: path.join(directory, "demo.lbl"), program: undefined };
    const { text } = await run('peek("lives");', args, { programs: [DEMO] });
    assert.match(text, /"lives" is no label of the program\. A label file lacks constants: path with the source knows them\./, text);
    const plain = await run('peek("lives");');
    assert.doesNotMatch(plain.text, /constants/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("the help and the listing name disassemble", () => {
  const tool = toolRegistry.list().find(({ name }) => name === "c64_program");
  assert.match(toolHelp(tool, "run_js"), /disassemble\(a, n\)/);
});

test("the listing names every function of the code, so that a client need not read the help first", () => {
  const tool = toolRegistry.list().find(({ name }) => name === "c64_program");
  const listed = publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }).properties.code.description;
  const sandbox = fs.readFileSync(new URL("../src/testing/code/sandbox.ts", import.meta.url), "utf8");
  const api = sandbox.slice(sandbox.indexOf("const api = {"), sandbox.indexOf("for (const [name, value] of Object.entries(api))"));
  // The functions are the entries at the first level of the object; console repeats log.
  const names = [...api.matchAll(/^  (?:(\w+)(?:\(|:)|(joy1): )/gm)].map((match) => match[1] ?? match[2]).concat("joy2", "cpu", "log", "frame").filter((name) => name !== "console");
  assert.ok(names.length >= 20, names.join());
  for (const name of names) assert.match(listed, new RegExp(`\\b${name}\\b`), name);
});
