import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { toolRegistry } from "../src/tools/registry/index.js";
import { programRunnersModule } from "../src/tools/programRunners.js";
import { assembleWithDiagnostics } from "../src/tools/translation/assembler.js";
import { runUnitCases } from "../src/testing/unit.js";
import { createLogger } from "./meta/helpers.mjs";

function context(platform) {
  return {
    client: { getAvailableBackends: () => [platform] },
    platform: { id: platform, features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}

const unit = (args, platform = "c64u") => toolRegistry.invoke("c64_test", { op: "unit", ...args }, context(platform));

// 16 x 16 -> low 16 bits. Multiplicand $FB/$FC, multiplier $FD/$FE, result $02/$03.
const MUL16 = `
*=$C000
mul16:  lda #0
        sta $02
        sta $03
        ldx #16
loop:   lsr $FE
        ror $FD
        bcc skip
        clc
        lda $02
        adc $FB
        sta $02
        lda $03
        adc $FC
        sta $03
skip:   asl $FB
        rol $FC
        dex
        bne loop
        rts
`;

function mulCase(a, b) {
  const product = (a * b) & 0xffff;
  return {
    in: { memory: [{ at: 0xfb, bytes: [a & 0xff, a >> 8, b & 0xff, b >> 8] }] },
    expect: { memory: [{ at: 0x02, bytes: [product & 0xff, product >> 8] }] },
  };
}

test("unit passes 10,000 input pairs of a 16-bit multiply in under 2 s of CPU time", async () => {
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 0xffff;
  const cases = Array.from({ length: 10_000 }, () => mulCase(next(), next()));
  const before = process.cpuUsage();
  const result = await unit({ source: MUL16, entry: "mul16", cases });
  const used = process.cpuUsage(before);
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const data = result.structuredContent.data;
  assert.equal(data.passed, true, JSON.stringify(data.failures));
  assert.equal(data.total, 10_000);
  assert.ok(data.cycles.min > 0 && data.cycles.max >= data.cycles.min);
  assert.ok((used.user + used.system) / 1e6 < 2, `CPU time ${(used.user + used.system) / 1e6} s`);
});

test("unit names the register or address that differs and reports cycles", async () => {
  const source = "*=$C000\nf: lda #$12\n sta $0300\n ldx #7\n rts\n";
  const result = await unit({
    source, entry: "f",
    cases: [
      { name: "ok", expect: { a: 0x12, x: 7, memory: [{ at: 0x300, bytes: [0x12] }] } },
      { name: "wrong register", expect: { a: 0x13 } },
      { name: "wrong memory", expect: { memory: [{ at: 0x300, bytes: [0x99] }] } },
    ],
  });
  const data = result.structuredContent.data;
  assert.equal(data.passed, false);
  assert.equal(data.failedCount, 2);
  assert.deepEqual(data.failures[0].differences, [{ what: "a", expected: "$13", actual: "$12" }]);
  assert.equal(data.failures[0].name, "wrong register");
  assert.deepEqual(data.failures[1].differences, [{ what: "$0300", expected: "$99", actual: "$12" }]);
  assert.equal(data.cycles.min, 2 + 4 + 2 + 6);
});

test("unit checks flags, input registers, cycle and stack limits and a runaway routine", async () => {
  const source = "*=$C000\nadd: clc\n adc #1\n rts\nstk: pha\n pha\n pla\n pla\n rts\nforever: jmp forever\n";
  const result = await unit({
    source, entry: "add",
    cases: [
      { in: { a: 0xff }, expect: { a: 0, flags: { c: true, z: true } } },
      { in: { a: 1 }, expect: { flags: { z: true } } },
      { in: { a: 1 }, maxCycles: 5, expect: { a: 2 } },
    ],
  });
  const data = result.structuredContent.data;
  assert.deepEqual(data.failures.map((f) => [f.index, f.reasons]), [[1, ["mismatch"]], [2, ["cycles"]]]);
  assert.deepEqual(data.failures[0].differences, [{ what: "flag.z", expected: "1", actual: "0" }]);

  const stack = await unit({ source, entry: "stk", cases: [{ maxStack: 3 }, { maxStack: 4 }] });
  assert.deepEqual(stack.structuredContent.data.failures.map((f) => f.reasons), [["stack"]]);
  assert.equal(stack.structuredContent.data.stackMax, 4);

  const loop = await unit({ source, entry: "forever", cases: [{}], defaultMaxCycles: 1000 });
  const looped = loop.structuredContent.data.failures[0];
  assert.deepEqual(looped.reasons, ["cycles"]);
  assert.match(looped.message, /more than 1000 cycles/);
  assert.ok(looped.cycles > 1000 && looped.cycles <= 1003, `stopped at ${looped.cycles}`);
  assert.equal(loop.structuredContent.data.cycles, null);

  // One case with a wrong register and too much stack reports both.
  const both = await unit({ source, entry: "stk", cases: [{ maxStack: 1, expect: { a: 9 } }] });
  assert.deepEqual(both.structuredContent.data.failures[0].reasons, ["mismatch", "stack"]);

  // The entry cannot be the harness return address.
  const trap = await unit({ source, entry: "$FFF0", cases: [{}] });
  assert.equal(trap.isError, true);
});

test("unit runs on every backend, needs no device and rejects bad input", async () => {
  for (const platform of ["c64u", "u2", "vice"]) {
    const result = await unit({ source: "*=$C000\nf: rts\n", entry: "$C000", cases: [{}] }, platform);
    assert.equal(result.isError, undefined, platform);
  }
  const both = await unit({ source: "rts", prgPath: "x.prg", entry: 1, cases: [{}] });
  assert.equal(both.isError, true);
  const unknown = await unit({ source: "*=$C000\nf: rts\n", entry: "missing", cases: [{}] });
  assert.equal(unknown.isError, true);
  assert.match(JSON.stringify(unknown.content), /missing/);
  const broken = await unit({ source: "lda #\n", entry: 0xc000, cases: [{}] });
  assert.equal(broken.isError, true);
  const outside = await unit({ source: "*=$C000\nf: rts\n", entry: "f", cases: [{ in: { memory: [{ at: 0xffff, bytes: [1, 2] }] } }] });
  assert.equal(outside.isError, true);
});

// ---------------------------------------------------------------------------- T7: diagnostics and listing

function asmContext() {
  let loaded;
  return {
    client: {
      async uploadAndRunAsm(_program, assembled) { loaded = assembled.prg; return { success: true }; },
      async readMemoryRaw(_address, length) { return Uint8Array.from(loaded.subarray(2, 2 + length)); },
      async readScreen() { return "READY.\n"; },
    },
    logger: createLogger(), platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform() {},
  };
}

test("upload_run_asm returns every error with file and line, and a suggestion for a misspelt label", async () => {
  const source = "*=$C000\nstart: lda #1\n bogus\n jmp stat\n sta $zz\n rts\n";
  const result = await programRunnersModule.invoke("upload_run_asm", { program: source }, asmContext());
  assert.equal(result.isError, true);
  const details = JSON.stringify(result.structuredContent ?? result.content);
  const diagnostics = result.structuredContent.data.error.details.diagnostics;
  assert.ok(Array.isArray(diagnostics), details);
  const errors = diagnostics.filter((d) => d.severity === "error");
  assert.ok(errors.length >= 3, `three errors expected: ${details}`);
  assert.deepEqual(errors.slice(0, 3).map((d) => d.line), [3, 4, 5]);
  assert.ok(errors.every((d) => typeof d.file === "string"));
  assert.equal(errors.find((d) => d.line === 4).suggestion, "start");
});

test("upload_run_asm returns the listing on request and its cycle sum equals the CPU emulator count", async () => {
  const source = "*=$C000\nblk: ldx #5\n lda $10\n sta $11,x\n inc $12\n rts\n";
  const without = await programRunnersModule.invoke("upload_run_asm", { program: source }, asmContext());
  assert.equal(without.structuredContent.data.listing, undefined);
  const result = await programRunnersModule.invoke("upload_run_asm", { program: source, listing: true }, asmContext());
  const rows = result.structuredContent.data.listing;
  const sum = rows.reduce((total, row) => total + (row.cycles ?? 0), 0);
  const prg = assembleWithDiagnostics(source).prg;
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0xc000);
  const cpu = new Cpu6502(mem);
  assert.equal(cpu.call(0xc000), sum);
  assert.equal(rows[0].address, "$C000");
  assert.equal(rows[0].bytes, "A2 05");
});

test("unit stops when all cases together exceed the cycle budget", async () => {
  const prg = assembleWithDiagnostics("*=$C000\nforever: jmp forever\n").prg;
  const cases = Array.from({ length: 30 }, () => ({}));
  const data = runUnitCases({ prg, entry: 0xc000, cases, defaultMaxCycles: 1000, cycleBudget: 10_000 });
  assert.equal(data.budgetExhausted, true);
  assert.equal(data.passed, false);
  assert.equal(data.ran, 9);
});

test("c64_test unit counts a case that jams as run", async () => {
  const result = await unit({ source: "*=$C000\njam: .byte $02\n", entry: "$C000", cases: [{}, {}] });
  const data = result.structuredContent.data;
  assert.deepEqual([data.total, data.ran, data.failedCount], [2, 2, 2], JSON.stringify(data));
});

test("unit takes labels, hex addresses and hex bytes in memory, and names an unknown label", async () => {
  const source = "*=$c000\ncopy: lda board\n sta $0400\n rts\nboard: .byte 0,0";
  const run = async (memory, expected) => (await unit({ source, entry: "copy", cases: [{ in: { memory: [memory] }, expect: { memory: [expected] } }] }));
  for (const [memory, expected] of [
    [{ at: "board", bytes: "2a01" }, { at: "$0400", bytes: "$2A" }],
    [{ at: "$C007", bytes: [42] }, { at: 1024, bytes: [42] }],
    [{ at: "0xC007", bytes: "$2A $01" }, { at: "1024", bytes: [42] }],
  ]) {
    const result = JSON.parse((await run(memory, expected)).content[0].text);
    assert.equal(result.passed, true, JSON.stringify(result));
    // The same values are compared, so a wrong expectation still fails.
    assert.equal(JSON.parse((await run(memory, { ...expected, bytes: "2b" })).content[0].text).passed, false);
  }
  const unknown = await run({ at: "bord", bytes: [1] }, { at: 0, bytes: [0] });
  assert.equal(unknown.isError, true);
  assert.match(JSON.stringify(unknown), /at bord is not a label of the program \(labels: .*board.*cases\[0\]\.in\.memory\[0\]\.at/);
  await assert.rejects(async () => { const r = await run({ at: 0, bytes: "123" }, { at: 0, bytes: [0] }); if (r.isError) throw new Error(JSON.stringify(r)); }, /pairs of hex digits/);
});

test("unit says where a case was stopped and that a ROM routine is missing", async () => {
  const run = async (source, extra = {}) => JSON.parse((await unit({ source, entry: "s", defaultMaxCycles: 5000, cases: [{ ...extra }] })).content[0].text);
  const endless = await run("*=$c000\ns: nop\nl: jmp l");
  assert.match(endless.failures[0].message, /more than 5000 cycles without returning; the CPU was at \$C001\.$/);
  assert.equal(endless.failures[0].pc, "$C001");
  const rom = await run("*=$c000\ns: lda #65\n jsr $ffd2\n rts");
  assert.match(rom.failures[0].message, /went to \$FFD2 from \$C002, and there is no ROM in unit/);
  // A stand-in for the ROM routine, and code of the program under the ROM, run as before.
  assert.equal((await run("*=$c000\ns: lda #65\n jsr $ffd2\n rts", { in: { memory: [{ at: "$FFD2", bytes: "60" }] } })).passed, true);
  const own = await run("*=$a000\ns: jsr t\n rts\nt: jmp t");
  assert.equal(/ROM/.test(own.failures[0].message), false);
});

test("[A:TOOL-578d] unit reads its source from path, with includes relative to the file, and a file name is refused as source text", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unit-path-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "mul.asm");
  const [head, rest] = MUL16.split("loop:");
  fs.writeFileSync(path.join(dir, "loop.inc"), `loop:${rest}`);
  fs.writeFileSync(file, `${head}        .include "loop.inc"\n`);
  const cases = [{ in: { memory: [{ at: "$FB", bytes: [3, 0, 5, 0] }] }, expect: { memory: [{ at: 2, bytes: [15, 0] }] } }];
  const byPath = await unit({ path: file, entry: "mul16", cases });
  const bySource = await unit({ source: MUL16, entry: "mul16", cases });
  assert.equal(byPath.structuredContent?.data.passed, true, JSON.stringify(byPath));
  assert.deepEqual(byPath.structuredContent.data, bySource.structuredContent.data);

  fs.writeFileSync(file, " frob\n");
  const failed = await unit({ path: file, entry: "mul16", cases });
  assert.match(failed.content[0].text, /mul\.asm:1: /);
  assert.equal(failed.metadata.error.path, "$.path");
  assert.match((await unit({ path: file, source: MUL16, entry: "mul16", cases })).content[0].text, /exactly one of source .*path .*prgPath/);
  for (const [tool, args, argument] of [
    ["c64_test", { op: "unit", source: "pack/packer.asm", entry: "pack", cases }, "$.source"],
    ["c64_program", { op: "lint", source: "pack/packer.asm" }, "$.source"],
    ["c64_program", { op: "upload_run_asm", program: "pack/packer.asm" }, "$.program"],
    ["c64_program", { op: "upload_run_basic", program: "menu.bas\n" }, "$.program"],
  ]) {
    const refused = await toolRegistry.invoke(tool, args, context("vice"));
    assert.match(refused.content[0].text, /(packer\.asm|menu\.bas) is a file name, not source text; pass it as path/);
    assert.equal(refused.metadata.error.path, argument);
  }
});
