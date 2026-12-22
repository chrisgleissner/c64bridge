// The start-and-verify rule of upload_run_basic, upload_run_asm and run_prg: no success without evidence that this start
// ran the program, no failure when the evidence shows a run, and a plain "not known" otherwise.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkAsmProgramLoaded, pollForProgramOutcome, prepareStart, wasRestarted } from "../src/tools/pollValidator.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { basicToPrg } from "../src/tools/translation/basicTokenizer.js";
import { assemblyToPrg } from "../src/tools/translation/assembler.js";
import { C64Client } from "../src/c64Client.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const FAST = { maxMs: 60, intervalMs: 5, stabilizeMs: 0 };
const BANNER = "\n    **** COMMODORE 64 BASIC V2 ****\n\n 64K RAM SYSTEM  38911 BASIC BYTES FREE\n\nREADY.\n";
const JIFFY = "\n JIFFYDOS V6.01 (C)1989 CMD\n C-64 BASIC V2   38911 BYTES FREE\n\nREADY.\n";

/** A machine with a constant screen, `memory` (address to byte, else 0) and $CC = `cursor` (0: waiting for a key). */
function still(screen, { memory = new Map(), cursor = 0 } = {}) {
  return {
    reads: 0,
    async readScreen() { this.reads += 1; return screen; },
    async readScreenDetailed() { this.reads += 1; return { text: screen }; },
    async readMemoryRaw(address, length) {
      return Uint8Array.from({ length }, (_, i) => (address + i === 0xcc ? cursor : memory.get(address + i) ?? 0));
    },
  };
}
const inMemory = (prg) => new Map([...prg.subarray(2)].map((byte, i) => [prg[0] + prg[1] * 256 + i, byte]));
const bytesOf = (prg) => ({ address: prg[0] + prg[1] * 256, bytes: prg.subarray(2) });
const asm = (client, prg, baseline, start) => pollForProgramOutcome("ASM", client, logger, FAST, prg && bytesOf(prg), baseline, start);
const basic = (client, prg, baseline, start) => pollForProgramOutcome("BASIC", client, logger, FAST, prg && bytesOf(prg), baseline, start);

const LOOP = assemblyToPrg("*=$c000\nstart: jmp start");

for (const [name, banner] of [["stock", BANNER], ["JiffyDOS", JIFFY]]) {
  test(`ASM: the ${name} banner that replaces the previous program's screen is not output of the new program`, async () => {
    for (const start of [undefined, { restarted: true }]) {
      const outcome = await asm(still(`${banner}SYS49152\n`, { memory: inMemory(LOOP) }), LOOP, "OLD PROGRAM OUTPUT\n", start);
      assert.equal(outcome.status, "unconfirmed", JSON.stringify(start));
      assert.equal(outcome.loadCheck, "matched");
    }
  });
}

test("BASIC: a run that ends with the same screen as the previous run is verified when the machine was restarted", async () => {
  const prg = basicToPrg('10 PRINT "HI"');
  const screen = `${BANNER}RUN\nHI\n\nREADY.\n`;
  const outcome = await basic(still(screen, { memory: inMemory(prg) }), prg, screen, { restarted: true });
  assert.equal(outcome.status, "ok");
  assert.equal(outcome.finished, true);
  // Without evidence of a restart the same observation proves nothing, and the result says so.
  const unknown = await basic(still(screen, { memory: inMemory(prg) }), prg, screen);
  assert.equal(unknown.status, "error");
  assert.equal(unknown.undecided, true);
  assert.match(unknown.message, /not known whether the program ran/);
});

test("BASIC: an error that was on the screen before the start is not blamed on a program that may not have run", async () => {
  const prg = basicToPrg('10 PRINT "HI"');
  const screen = `${BANNER}RUN\n\n?SYNTAX  ERROR IN 20\nREADY.\n`;
  const client = still(screen, { memory: inMemory(prg) });
  const unknown = await basic(client, prg, screen);
  assert.equal(unknown.undecided, true);
  assert.equal(unknown.line, undefined);
  const known = await basic(client, prg, screen, { restarted: true });
  assert.equal(known.line, 20);
  assert.equal(known.text, "?SYNTAX  ERROR IN 20");
});

test("ASM: output equal to that of the previous run counts when the machine was restarted", async () => {
  const outcome = await asm(still("HELLO\n", { memory: inMemory(LOOP) }), LOOP, "HELLO\n", { restarted: true });
  assert.equal(outcome.status, "ok");
  assert.equal((await asm(still("HELLO\n", { memory: inMemory(LOOP) }), LOOP, "HELLO\n")).status, "unconfirmed");
});

test("a start request that did not restart the machine is a definite failure for BASIC and ASM", async () => {
  const prg = basicToPrg('10 PRINT "HI"');
  const client = still(`${BANNER}RUN\nHI\n\nREADY.\n`, { memory: inMemory(prg) });
  const outcome = await basic(client, prg, undefined, { restarted: false });
  assert.equal(outcome.status, "error");
  assert.equal(outcome.undecided, undefined);
  assert.match(outcome.message, /did not restart the machine/);
  assert.equal((await asm(client, LOOP, undefined, { restarted: false })).status, "not_started");
  assert.equal(client.reads, 0, "no polling after the decision");
});

test("BASIC: a loaded program whose RUN never appears is undecided, not finished", async () => {
  const prg = basicToPrg('10 PRINT "HI"');
  const outcome = await basic(still(`${BANNER}LOAD"X",8,1\n\nSEARCHING FOR X\nLOADING\n`, { memory: inMemory(prg), cursor: 1 }), prg, "OLD\n", { restarted: true });
  assert.equal(outcome.status, "error");
  assert.equal(outcome.undecided, true);
  assert.match(outcome.message, /RUN did not appear/);
});

test("ASM: a BASIC error between SYS and READY. is an error, not a return from the program", async () => {
  const outcome = await asm(still(`${BANNER}SYS57344\n\n?OVERFLOW  ERROR\nREADY.\n`), undefined, undefined, { restarted: true });
  assert.equal(outcome.status, "error");
  assert.match(outcome.reason, /\?OVERFLOW  ERROR/);
  assert.equal((await asm(still(`${BANNER}SYS49152\n\nREADY.\n`), undefined, undefined, { restarted: true })).status, "ok");
});

test("ASM: a cleared screen is a sign of the program, a bare READY. is not", async () => {
  assert.equal((await asm(still("\n\n"), undefined, undefined, { restarted: true })).status, "ok");
  const outcome = await asm(still("\nREADY.\n"), undefined, undefined, { restarted: true });
  assert.equal(outcome.status, "unconfirmed");
  assert.match(outcome.reason, /BRK/);
  // The same holds for a PRG with machine code behind a SYS line; a BASIC program may well clear the screen and end.
  assert.equal((await basic(still("READY.\n"), undefined, undefined, { restarted: true, machineCode: true })).undecided, true);
  assert.equal((await basic(still("READY.\n"), undefined, undefined, { restarted: true })).status, "ok");
});

test("load check: a running program that changed a variable near its start is loaded; other bytes are not", async () => {
  const prg = assemblyToPrg("*=$c000\n jmp start\nframe: .byte 0\nstart: inc frame\n lda frame\n sta $0400\n jmp start");
  const memory = inMemory(prg);
  memory.set(0xc003, 0x77);
  const program = bytesOf(prg);
  const check = await checkAsmProgramLoaded(still("", { memory }), logger, program);
  assert.deepEqual(check, { loadCheck: "modified", modified: { address: 0xc000, differing: 1, compared: 16 } });
  assert.notEqual((await asm(still("A\n", { memory }), prg, "", { restarted: true })).status, "not_loaded");
  const unrelated = new Map(Array.from({ length: 32 }, (_, i) => [0xc000 + i, 0xe0 + i]));
  for (const other of [unrelated, new Map()]) {
    assert.equal((await asm(still("", { memory: other }), prg, "", { restarted: true })).status, "not_loaded");
    assert.ok((await checkAsmProgramLoaded(still("", { memory: other }), logger, program)).load);
  }
});

test("load check: zero bytes of the program do not count as loaded, and the end decides when the start was reused", async () => {
  const mostlyZero = Uint8Array.from([0x4c, 0x10, 0xc0, ...new Array(13).fill(0), 0xee, 0x20, 0xd0, 0x4c, 0x10, 0xc0]);
  const program = { address: 0xc000, bytes: mostlyZero };
  assert.ok((await checkAsmProgramLoaded(still(""), logger, program)).load, "empty memory is not a loaded program");
  const body = Uint8Array.from({ length: 64 }, (_, i) => i + 1);
  const memory = new Map([...body].map((byte, i) => [0xc000 + i, i < 16 ? 0xee : byte]));
  assert.equal((await checkAsmProgramLoaded(still("", { memory }), logger, { address: 0xc000, bytes: body })).loadCheck, "modified");
});

test("the start marker tells a start from a request that did nothing", async () => {
  const ram = new Uint8Array(0x10000);
  const client = {
    async writeMemoryRaw(address, bytes) { ram.set(bytes, address); },
    async readMemoryRaw(address, length) { return ram.slice(address, address + length); },
  };
  const probe = await prepareStart(client, logger, "c64u");
  assert.equal(probe.marker.length, 4);
  assert.equal(await wasRestarted(client, logger, probe, {}), false);
  ram.fill(0, 0x0200, 0x0400); // what the firmware's boot cartridge does before it loads
  assert.equal(await wasRestarted(client, logger, probe, {}), true);
  // VICE reports the reset, so nothing is written; without either the answer is "unknown".
  assert.deepEqual(await prepareStart(client, logger, "vice"), {});
  assert.equal(await wasRestarted(client, logger, {}, { reset: true }), true);
  assert.equal(await wasRestarted(client, logger, {}, { load: { reset: true } }), true);
  assert.equal(await wasRestarted(client, logger, {}, {}), undefined);
  const failing = { async writeMemoryRaw() { throw new Error("busy"); } };
  assert.equal(await wasRestarted(failing, logger, await prepareStart(failing, logger, "u2"), {}), undefined);
});

/**
 * An Ultimate stand-in: `run_prg`-style starts clear $0200-$03FF, load the PRG and show the screen that `screenOf` gives
 * for the loaded bytes. `works: false` answers success and does nothing.
 */
function machine({ screenOf, works = true, id = "c64u", startDelay = 0 }) {
  const ram = new Uint8Array(0x10000);
  let screen = BANNER;
  const start = async (prg) => {
    if (startDelay) await new Promise((resolve) => setTimeout(resolve, startDelay));
    if (!works) return { success: true, details: {} };
    ram.fill(0, 0x0200, 0x0400);
    ram.set(prg.subarray(2), prg[0] + prg[1] * 256);
    screen = screenOf(prg);
    return { success: true, details: id === "vice" ? { reset: true } : {} };
  };
  const client = {
    starts: 0,
    getAvailableBackends: () => [id],
    async readScreen() { return screen; },
    async readScreenDetailed() { return { text: screen }; },
    async readMemoryRaw(address, length) { return ram.slice(address, address + length); },
    async writeMemoryRaw(address, bytes) { ram.set(bytes, address); },
    async uploadAndRunBasic(source) { this.starts += 1; return start(basicToPrg(source)); },
    async uploadAndRunAsm(source, assembled) { this.starts += 1; return start(Buffer.from(assembled.prg)); },
    async runPrg(prg) { this.starts += 1; return start(prg); },
    async runPrgFile(file) { this.starts += 1; return start(fs.readFileSync(file)); },
  };
  return { client, platform: { id, features: [], limitedFeatures: [] }, rag: {}, logger, setPlatform() {} };
}
const program = (args, ctx) => toolRegistry.invoke("c64_program", args, ctx);

test("upload_run_basic verify:true gives the same answer when one program runs twice", async () => {
  for (const id of ["c64u", "vice"]) {
    const ctx = machine({ id, screenOf: () => `${BANNER}RUN\nHI\n\nREADY.\n` });
    for (let run = 1; run <= 2; run += 1) {
      const result = await program({ op: "upload_run_basic", program: '10 PRINT "HI"', verify: true }, ctx);
      assert.equal(result.isError, undefined, `${id} run ${run}: ${result.content[0].text}`);
      assert.equal(result.structuredContent.data.verified, true);
    }
    const broken = machine({ id: "u2", works: false });
    broken.client.readScreen = async () => `${BANNER}RUN\nHI\n\nREADY.\n`;
    const result = await program({ op: "upload_run_basic", program: '10 PRINT "HI"', verify: true }, broken);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /did not restart the machine/);
  }
});

test("upload_run_asm verify:true: a silent loop is unconfirmed whatever ran before, output is verified twice", async () => {
  const ctx = machine({ screenOf: (prg) => (prg[2] === 0x4c ? `${BANNER}SYS49152\n` : "HELLO\n") });
  const text = "*=$c000\nstart: lda #1\n sta $0400\nh: jmp h";
  for (let run = 1; run <= 2; run += 1) {
    const shown = await program({ op: "upload_run_asm", program: text, verify: true }, ctx);
    assert.equal(shown.isError, undefined, shown.content[0].text);
    assert.equal(shown.structuredContent.data.verified, true);
  }
  for (let run = 1; run <= 2; run += 1) {
    const silent = await program({ op: "upload_run_asm", program: "*=$c000\nstart: jmp start", verify: true }, ctx);
    assert.equal(silent.isError, true, `run ${run}`);
    assert.match(silent.content[0].text, /no screen change was observed.*could not be verified/);
    assert.match(silent.content[0].text, /not a sign of a crash/);
    assert.equal(silent.metadata.error.details.undecided, true);
  }
});

test("upload_run_asm reports a changed program as loaded and names the difference", async () => {
  const ctx = machine({ screenOf: () => `${BANNER}SYS49152\n` });
  const run = ctx.client.uploadAndRunAsm;
  ctx.client.uploadAndRunAsm = async function (...args) {
    const result = await run.apply(this, args);
    await this.writeMemoryRaw(0xc003, Uint8Array.of(0x42));
    return result;
  };
  const result = await program({ op: "upload_run_asm", program: "*=$c000\n jmp start\nframe: .byte 0\nstart: inc frame\n lda frame\n sta $d020\n jmp start" }, ctx);
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.equal(result.structuredContent.data.loadCheck, "modified");
  assert.match(result.content[0].text, /1 of 16 compared bytes at \$C000 differ/);
});

test("SYS into ROM or I/O is refused before the machine is touched", async () => {
  const calls = [];
  const facade = { async loadPrg() { calls.push("load"); return { success: true }; } };
  const client = new C64Client("http://127.0.0.1:1", undefined);
  client.facadePromise = Promise.resolve(facade);
  for (const [origin, what] of [["$a000", "BASIC ROM"], ["$e000", "KERNAL ROM"]]) {
    const result = await client.uploadAndRunAsm(`*=${origin}\nstart: lda #1\n sta $0400\n rts`);
    assert.equal(result.success, false);
    assert.match(result.details.message, new RegExp(`${what}.*\\$01`));
  }
  assert.deepEqual(calls, []);
});

function prgFile(prg) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "start-verify-")), "test.prg");
  fs.writeFileSync(file, prg);
  return file;
}

test("run_prg verify:true reports a BASIC error, a finished and a running program", async () => {
  const file = prgFile(basicToPrg('10 PRINT "HI"'));
  for (const [id, location] of [["vice", undefined], ["c64u", "host"]]) {
    const args = { op: "run_prg", path: file, ...(location ? { location } : {}), verify: true };
    const failed = await program(args, machine({ id, screenOf: () => `${BANNER}RUN\n\n?SYNTAX  ERROR IN 8333\nREADY.\n` }));
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /\?SYNTAX  ERROR IN 8333/);
    assert.equal(failed.metadata.error.details.line, 8333);
    const done = await program(args, machine({ id, screenOf: () => `${BANNER}RUN\nHI\n\nREADY.\n` }));
    assert.equal(done.isError, undefined, done.content[0].text);
    assert.equal(done.structuredContent.data.verified, true);
    const running = machine({ id, screenOf: () => `${BANNER}RUN\n` });
    const read = running.client.readMemoryRaw;
    running.client.readMemoryRaw = async (address, length) => (address === 0xcc ? Uint8Array.of(1) : read(address, length));
    const result = await program(args, running);
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.match(result.content[0].text, /still running/);
    assert.equal(result.structuredContent.data.verified, false);
    assert.equal(result.structuredContent.data.running, true);
  }
});

test("run_prg verify:true on an Ultimate does not take READY. after RUN for a run of code that RUN cannot start", async () => {
  const file = prgFile(LOOP);
  const args = { op: "run_prg", path: file, location: "host", verify: true };
  const result = await program(args, machine({ screenOf: () => `${BANNER}RUN\n\nREADY.\n` }));
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /RUN.*\$C000/);
  assert.equal(result.metadata.error.details.undecided, true);
  // VICE enters it with SYS, and READY. below SYS is a return.
  const vice = await program({ op: "run_prg", path: file, verify: true }, machine({ id: "vice", screenOf: () => `${BANNER}SYS49152\n\nREADY.\n` }));
  assert.equal(vice.isError, undefined, vice.content[0].text);
  assert.equal(vice.structuredContent.data.verified, true);
});

test("run_prg and load_prg warn about a PRG that covers the I/O registers", async () => {
  const prgAt = (load, size) => { const prg = Buffer.alloc(size + 2, 0x55); prg.writeUInt16LE(load, 0); return prgFile(prg); };
  for (const [id, location] of [["vice", undefined], ["c64u", "host"]]) {
    for (const op of ["run_prg", "load_prg"]) {
      const call = async (load, size) => {
        const ctx = machine({ id, screenOf: () => BANNER });
        ctx.client.loadPrg = ctx.client.runPrg;
        ctx.client.loadPrgFile = ctx.client.runPrgFile;
        const result = await program({ op, path: prgAt(load, size), ...(location ? { location } : {}) }, ctx);
        assert.equal(result.isError, undefined, result.content[0].text);
        return result;
      };
      const covering = await call(0x0801, 0xe7ff - 0x0801 + 1);
      assert.match(covering.content[0].text, /Warning: The PRG covers \$0801-\$E7FF.*\$D000-\$DFFF to the VIC-II, SID and CIA registers/);
      assert.deepEqual(covering.structuredContent.data.warnings.slice(1), [
        "$A000-$BFFF lies under BASIC ROM: the CPU reads ROM there until the program changes $01.",
        "$E000-$E7FF lies under KERNAL ROM: the CPU reads ROM there until the program changes $01.",
      ]);
      const grown = await call(0x0801, 0xa0ff - 0x0801 + 1);
      assert.match(grown.content[0].text, /Warning: \$A000-\$A0FF lies under BASIC ROM/);
      assert.equal(grown.structuredContent.data.warnings.length, 1);
      assert.equal((await call(0x0801, 0x9fff - 0x0801 + 1)).structuredContent.data.warnings, undefined);
      assert.equal((await call(0xc000, 0x1000)).structuredContent.data.warnings, undefined);
      assert.equal((await call(0xd800, 1000)).structuredContent.data.warnings, undefined, "colour RAM is loaded as intended");
    }
  }
});

test("run_prg without verify polls nothing and says that the outcome was not observed", async () => {
  const ctx = machine({ screenOf: () => BANNER });
  ctx.client.readScreen = ctx.client.readScreenDetailed = async () => { throw new Error("no read expected"); };
  ctx.client.writeMemoryRaw = async () => { throw new Error("no write expected"); };
  const result = await program({ op: "run_prg", path: prgFile(LOOP), location: "host" }, ctx);
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /outcome was not observed/);
});

test("two program starts at the same time wait for each other, so each reports on its own program", async () => {
  const ctx = machine({ startDelay: 5, screenOf: (prg) => (Buffer.from(prg).includes("ONE") ? `${BANNER}RUN\nONE\n\n?DIVISION BY ZERO  ERROR IN 20\nREADY.\n` : `${BANNER}RUN\nTWO\n\nREADY.\n`) });
  const [one, two] = await Promise.all([
    program({ op: "upload_run_basic", program: '10 PRINT "ONE"\n20 PRINT 1/0', verify: true }, ctx),
    program({ op: "upload_run_basic", program: '10 PRINT "TWO"', verify: true }, ctx),
  ]);
  assert.equal(one.isError, true);
  assert.match(one.content[0].text, /DIVISION BY ZERO/);
  assert.equal(two.isError, undefined, two.content[0].text);
  // A waiting start that is cancelled never reaches the machine.
  const abort = new AbortController();
  const before = ctx.client.starts;
  const first = program({ op: "upload_run_basic", program: '10 PRINT "TWO"', verify: true }, ctx);
  const cancelled = program({ op: "upload_run_basic", program: '10 PRINT "TWO"' }, { ...ctx, signal: abort.signal });
  abort.abort();
  assert.equal((await cancelled).isError, true);
  await first;
  assert.equal(ctx.client.starts, before + 1);
});

/** Lets `ctx` answer as a VICE whose CPU is at `pc`; the JAM event is not sent, as with the default JAMAction. */
function viceCpuAt(ctx, pc, stop = { session: false, stopped: false }) {
  const monitor = {
    async registersAvailable() { return [{ id: 3, name: "PC", bits: 16, size: 2 }]; },
    async registersGet() { return [{ id: 3, size: 2, value: pc }]; },
    memGet: async (start, end) => ctx.client.readMemoryRaw(start, end - start + 1),
  };
  ctx.client.viceWaitForStop = async () => stop;
  ctx.client.viceInspect = async (fn) => fn(monitor);
  return ctx;
}
const STUB = [0x01, 0x08, 0x0b, 0x08, 0x0a, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0];

test("VICE: a JAM opcode at the PC is an error with its address, also when the screen had changed before", async () => {
  const jammed = prgFile(Buffer.from([...STUB, 0xa9, 1, 0x8d, 0, 4, 0x02]));
  const screens = { output: `${BANNER}RUN\nHELLO\n`, silent: `${BANNER}RUN\n` };
  for (const [name, screen] of Object.entries(screens)) {
    for (const verify of [true, false]) {
      const ctx = viceCpuAt(machine({ id: "vice", screenOf: () => screen }), 0x0812);
      const result = await program({ op: "run_prg", path: jammed, verify }, ctx);
      assert.equal(result.isError, true, `${name} ${verify}`);
      assert.match(result.content[0].text, /JAM opcode \$02 at \$0812/);
      assert.deepEqual(result.metadata.error.details, { jammed: true, pc: "$0812" });
    }
  }
  const text = "* = $c000\nstart: lda #1\n sta $0400\nbad: .byte 2\n";
  for (const screen of ["HELLO\n", `${BANNER}SYS49152\n`]) {
    const result = await program({ op: "upload_run_asm", program: text, verify: true }, viceCpuAt(machine({ id: "vice", screenOf: () => screen }), 0xc005));
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /JAM opcode \$02 at bad \(\$C005\)/);
    assert.equal(result.metadata.error.details.symbol, "bad");
  }
  const loader = "10 POKE 49152,2\n20 SYS 49152";
  for (const verify of [true, false]) {
    const ctx = viceCpuAt(machine({ id: "vice", screenOf: () => `${BANNER}RUN\n` }), 0xc000);
    ctx.client.uploadAndRunBasic = async (source) => { await ctx.client.runPrg(basicToPrg(source)); await ctx.client.writeMemoryRaw(0xc000, Uint8Array.of(2)); return { success: true, details: { reset: true } }; };
    const result = await program({ op: "upload_run_basic", program: loader, verify }, ctx);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /JAM opcode \$02 at \$C000/);
  }
});

test("VICE: a program whose PC is not at a JAM opcode keeps its verdict", async () => {
  const text = "* = $c000\nstart: lda #1\n sta $0400\nh: jmp h\n .byte 2\n";
  const ok = await program({ op: "upload_run_asm", program: text, verify: true }, viceCpuAt(machine({ id: "vice", screenOf: () => "HELLO\n" }), 0xc005));
  assert.equal(ok.isError, undefined, ok.content[0].text);
  assert.equal(ok.structuredContent.data.verified, true);
  // A checkpoint that stops the CPU after the program showed output does not take the verdict back.
  const stop = { session: true, stopped: true, checkpointIds: [3] };
  const held = await program({ op: "upload_run_asm", program: text, verify: true }, viceCpuAt(machine({ id: "vice", screenOf: () => "HELLO\n" }), 0xc005, stop));
  assert.equal(held.structuredContent.data.verified, true);
  const silent = await program({ op: "upload_run_asm", program: text, verify: true }, viceCpuAt(machine({ id: "vice", screenOf: () => `${BANNER}SYS49152\n` }), 0xc005, stop));
  assert.match(silent.content[0].text, /checkpoint 3 stopped the CPU/);
  // The PRG that returns to BASIC on purpose.
  const file = prgFile(Buffer.from([...STUB, 0xa9, 1, 0x8d, 0, 4, 0x60]));
  const done = await program({ op: "run_prg", path: file, verify: true }, viceCpuAt(machine({ id: "vice", screenOf: () => `${BANNER}RUN\nA\n\nREADY.\n` }), 0xe5cd));
  assert.equal(done.structuredContent.data.verified, true);
  // With JAMAction 0 VICE stops the CPU and says so; the address is read all the same.
  const event = await program({ op: "run_prg", path: file }, viceCpuAt(machine({ id: "vice", screenOf: () => `${BANNER}RUN\n` }), 0x080f, { session: true, stopped: true, jammed: true }));
  assert.match(event.content[0].text, /executed a JAM opcode/);
});

test("upload_run_asm warns about a program that lies under a ROM or in the I/O range, and starts it", async () => {
  const run = async (text) => {
    const result = await program({ op: "upload_run_asm", program: text, verify: true }, machine({ id: "vice", screenOf: () => "HELLO\n" }));
    assert.equal(result.isError, undefined, result.content[0].text);
    return result;
  };
  const grown = await run('* = $9f00\nstart: lda msg\n sta $0400\nh: jmp h\n .fill 256,$ea\nmsg: .text "HI"');
  assert.deepEqual(grown.structuredContent.data.warnings, ["$A000-$A00A lies under BASIC ROM: the CPU reads ROM there until the program changes $01."]);
  assert.match(grown.content[0].text, /Warning: \$A000-\$A00A lies under BASIC ROM/);
  assert.match((await run("* = $cff0\nh: jmp h\n .fill 32,1")).structuredContent.data.warnings[0], /writes \$D000-\$D012 to the VIC-II/);
  for (const inside of ["* = $c000\nh: jmp h\n .fill $ffd,1", "* = $0801\n .fill 8,1\nh: jmp h\n .fill $97f4,1"]) assert.equal((await run(inside)).structuredContent.data.warnings, undefined);
});

test("upload_run_basic: a cleared screen after SYS or USR is not verified, and no failure", async () => {
  const run = (source, screen) => program({ op: "upload_run_basic", program: source, verify: true }, machine({ screenOf: () => screen }));
  const cleared = "\nREADY.\n";
  for (const source of ["10 POKE 49152,169\n20 SYS 49152\n30 PRINT \"DONE\"", "10 A=USR(0)"]) {
    const result = await run(source, cleared);
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.equal(result.structuredContent.data.verified, false);
    assert.equal(result.structuredContent.data.undecided, true);
    assert.match(result.content[0].text, /not verified: the screen was cleared .* BRK/);
  }
  // Without machine code nothing but the program itself can have cleared the screen.
  for (const source of ['10 PRINT CHR$(147)', '10 PRINT CHR$(147):REM SYS 1', '10 PRINT CHR$(147)"{$9e}"', "10 DATA SYS,1\n20 PRINT CHR$(147)"]) {
    assert.equal((await run(source, cleared)).structuredContent.data.verified, true, source);
  }
  assert.equal((await run('10 SYS 49152\n20 PRINT "DONE"', `${BANNER}RUN\nDONE\n\nREADY.\n`)).structuredContent.data.verified, true);
});

test("upload_run_basic warns about a string with letters in both cases", async () => {
  for (const verify of [true, false]) {
    const run = async (source) => (await program({ op: "upload_run_basic", program: source, verify }, machine({ screenOf: () => `${BANNER}RUN\nHI\n\nREADY.\n` }))).structuredContent.data;
    const { warnings } = await run('10 print "HELLO"\n20 PRINT "Hello"\n30 PRINT "hello {CLR}"');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^Line\(s\) 20: .*\{\$c8\} for H/);
    for (const text of ['10 PRINT "HELLO";"hello"', '10 PRINT "{red}HELLO {$c8}ELLO"', '10 REM "Hello"', '10 PRINT "Hello"\n10 PRINT "HELLO"']) assert.equal((await run(text)).warnings, undefined, text);
  }
});

test("upload_run_basic and upload_run_asm read the source from a file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "source-path-"));
  const write = (name, data) => { fs.writeFileSync(path.join(dir, name), data); return path.join(dir, name); };
  const basicText = '10 PRINT "HI"\r\n20 END\r\n';
  const asmText = '* = $c000\n .include "sub.asm"\nh: jmp h\n';
  write("sub.asm", " lda #1\n sta $0400\n");
  const screens = { upload_run_basic: `${BANNER}RUN\nHI\n\nREADY.\n`, upload_run_asm: "HELLO\n" };
  const run = (op, args) => program({ op, verify: true, ...args }, machine({ screenOf: () => screens[op] }));
  const direct = await run("upload_run_basic", { program: basicText });
  const byPath = await run("upload_run_basic", { path: write("light.bas", `\uFEFF${basicText}`) });
  assert.equal(byPath.content[0].text, direct.content[0].text);
  // An include is found beside the source file, and an error names that file.
  const assembled = await run("upload_run_asm", { path: write("main.asm", asmText) });
  assert.equal(assembled.isError, undefined, assembled.content[0].text);
  assert.deepEqual(assembled.structuredContent.data.addresses, { load: "$C000", end: "$C007", entry: "$C000" });
  assert.match((await run("upload_run_asm", { path: write("bad.asm", " lda #1\n lda foo\n") })).content[0].text, /bad\.asm:2/);
  for (const op of ["upload_run_basic", "upload_run_asm"]) {
    for (const [args, message] of [
      [{}, /exactly one of program .* and path/], [{ program: basicText, path: write("x.bas", basicText) }, /exactly one/],
      [{ path: "/etc/hostname" }, /outside|allowed/i], [{ path: write("game.prg", Buffer.from([1, 8, 0, 0])) }, /binary file.*run_prg/], [{ path: write("empty.bas", " \n") }, /is empty/],
    ]) {
      const result = await run(op, args);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, message);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
