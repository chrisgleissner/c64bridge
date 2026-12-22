import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { toolRegistry } from "../src/tools/registry/index.js";
import { tassListingEntries } from "../src/testing/lint/tass.js";
import { createLogger } from "./meta/helpers.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2", "lint");

function context() {
  return {
    client: { getAvailableBackends: () => ["vice"] },
    platform: { id: "vice", features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}
const lint = (args) => toolRegistry.invoke("c64_program", { op: "lint", ...args }, context());
const payload = (result) => result.structuredContent?.data ?? result.structuredContent ?? JSON.parse(result.content[0].text);

const fixtures = fs.readdirSync(dir).filter((name) => name.endsWith(".asm")).sort();

test("12 defective fixtures yield exactly the expected finding each", async () => {
  const defective = fixtures.filter((name) => /^\d\d-/.test(name));
  assert.equal(defective.length, 12);
  for (const name of defective) {
    const source = fs.readFileSync(path.join(dir, name), "utf8");
    const expected = /; expect: (\S+)/.exec(source)[1];
    const result = payload(await lint({ source }));
    assert.deepEqual(result.findings.map((f) => f.rule), [expected], `${name}: ${JSON.stringify(result.findings)}`);
    assert.ok(result.findings[0].line > 0 && result.findings[0].file && result.findings[0].message, name);
  }
});

test("clean fixtures yield no findings, also through path", async () => {
  for (const name of fixtures.filter((n) => n.startsWith("ok-"))) {
    const result = payload(await lint({ path: path.join(dir, name) }));
    assert.deepEqual(result.findings, [], name);
    assert.equal(result.clean, true);
  }
});

test("the handler of a vector store is the operand of the last load of the stored register", async () => {
  const source = `*=$C000
setup:  sei
        ldx #<irq
        ldy #>irq
        lda #$7f
        sta $dc0d
        stx $0314
        sty $0315
        lda #$01
        sta $d01a
        cli
        rts
irq:    inc $d020
        jmp $ea31
`;
  const result = payload(await lint({ source }));
  assert.deepEqual(result.findings.map((f) => f.rule), ["irq-no-ack"], JSON.stringify(result.findings));
  assert.deepEqual(result.handlers, ["irq"]);
});

test("a TXA or TYA before a vector store is followed back to the LDX or LDY of the handler", async () => {
  const source = `*=$C000
setup:  sei
        ldx #<irq
        ldy #>irq
        txa
        sta $0314
        tya
        sta $0315
        lda #$01
        sta $d01a
        cli
        rts
irq:    inc $d020
        jmp $ea31
`;
  const result = payload(await lint({ source }));
  assert.deepEqual(result.handlers, ["irq"]);
  assert.deepEqual(result.findings.map((f) => f.rule), ["irq-no-ack"], JSON.stringify(result.findings));
});

test("rules limits the checks, cycles adds blocks, bad input is rejected", async () => {
  const source = fs.readFileSync(path.join(dir, "10-sei-no-cli.asm"), "utf8");
  assert.equal(payload(await lint({ source, rules: ["rom-write"] })).count, 0);
  const withCycles = payload(await lint({ source, cycles: true }));
  assert.ok(withCycles.blocks[0].maxCycles >= withCycles.blocks[0].minCycles);
  assert.equal(payload(await lint({ source })).blocks, undefined);
  const unknown = await lint({ source, rules: ["nope"] });
  assert.equal(unknown.isError, true);
  assert.equal((await lint({})).isError, true);
});

const HW = `*=$C000
setup:  sei
        lda #<irq
        sta $fffe
        lda #>irq
        sta $ffff
        lda #$01
        sta $d01a
        cli
        rts
`;
const VEC = HW.replaceAll("$fffe", "$0314").replaceAll("$ffff", "$0315");
const rules = async (source) => payload(await lint({ source })).findings.map((f) => f.rule);

test("save and restore are checked per path to RTI", async () => {
  const balanced = HW + "irq: pha\n bne a\n pla\n asl $d019\n rti\na: pla\n asl $d019\n rti\n";
  assert.deepEqual(await rules(balanced), []);
  const oneBad = HW + "irq: pha\n bne a\n pla\n asl $d019\n rti\na: asl $d019\n rti\n";
  assert.deepEqual(await rules(oneBad), ["irq-no-restore"]);
  assert.deepEqual(await rules(HW + "irq: asl\n asl $d019\n rti\n"), ["irq-no-save"]);
});

const DIRECT_VECTORS = {
  "$FFFE": HW,
  "$FFFA": HW.replaceAll("$fffe", "$fffa").replaceAll("$ffff", "$fffb"),
  "$0318": HW.replaceAll("$fffe", "$0318").replaceAll("$ffff", "$0319"),
};

test("a handler that stores to other addresses between save and restore is clean", async () => {
  const work = " lda #1\n sta $d020\n sta $d021\n lda #<irq\n sta $fffe\n lda #>irq\n sta $ffff\n lda #100\n sta $d012\n lda $d019\n sta $d019\n";
  const good = {
    "stack, A only": `irq: pha\n${work} pla\n rti\n`,
    "stack, all": `irq: pha\n txa\n pha\n tya\n pha\n ldx #3\n ldy #4\n stx $d020\n sty $0400\n${work} pla\n tay\n pla\n tax\n pla\n rti\n`,
    "zero page": `irq: sta $f0\n stx $f1\n sty $f2\n ldx #1\n ldy #2\n sta $d020\n${work} lda $f0\n ldx $f1\n ldy $f2\n rti\n`,
    "operand": `irq: sta ra+1\n stx rx+1\n sty ry+1\n ldx #1\n ldy #2\n${work}ra: lda #0\nrx: ldx #0\nry: ldy #0\n rti\n`,
    "register": `irq: stx $f1\n tax\n${work} txa\n ldx $f1\n rti\n`,
    "status and scratch": `irq: php\n pha\n sta $0400\n${work} sta $fb\n inc $fb\n pla\n plp\n rti\n`,
    "stack pointer": `irq: pha\n txa\n pha\n tsx\n stx $f3\n${work} ldx $f3\n txs\n pla\n tax\n pla\n rti\n`,
  };
  for (const [vector, setup] of Object.entries(DIRECT_VECTORS)) {
    for (const [name, handler] of Object.entries(good)) assert.deepEqual(await rules(setup + handler), [], `${vector}, ${name}`);
  }
});

test("a register that is not restored is found, whatever the handler stores", async () => {
  for (const [vector, setup] of Object.entries(DIRECT_VECTORS)) {
    for (const [handler, expected] of [
      ["irq: pha\n lda #1\n sta $d020\n asl $d019\n rti\n", ["irq-no-restore"]],
      ["irq: sta $f0\n stx $f1\n ldx #1\n lda #2\n asl $d019\n lda $f0\n rti\n", ["irq-no-restore"]],
      ["irq: sta $f0\n lda #2\n sta $f0\n asl $d019\n lda $f0\n rti\n", ["irq-no-restore"]],
      ["irq: pha\n txa\n pha\n ldx #1\n asl $d019\n pla\n pla\n rti\n", ["irq-no-restore"]],
      ["irq: sta $d020\n lda #2\n asl $d019\n rti\n", ["irq-no-save"]],
      ["irq: pha\n ldx #1\n asl $d019\n pla\n rti\n", ["irq-no-save"]],
      ["irq: lda $d019\n sta $d019\n pha\n pla\n rti\n", ["irq-no-save"]],
    ]) assert.deepEqual(await rules(setup + handler), expected, `${vector}: ${handler}`);
  }
});

test("registers that a subroutine saves, restores or changes are followed through the call", async () => {
  const SAVE = "save: sta $f0\n stx $f1\n sty $f2\n rts\nrest: lda $f0\n ldx $f1\n ldy $f2\n rts\n";
  const body = "irq: jsr save\n lda #1\n ldx #2\n ldy #3\n sta $d020\n asl $d019\n";
  assert.deepEqual(await rules(`${HW}${body} jsr rest\n rti\n${SAVE}`), []);
  assert.deepEqual(await rules(`${HW}${body} rti\n${SAVE}`), ["irq-no-restore"]);
  assert.deepEqual(await rules(`${HW}irq: jsr ack\n rti\nack: ldx #$ff\n stx $d019\n rts\n`), ["irq-no-save"]);
  assert.deepEqual(await rules(`${HW}irq: pha\n jsr outer\n pla\n rti\nouter: jsr inner\n rts\ninner: lda #$ff\n sta $d019\n rts\n`), []);
  // A subroutine with branches or work on the stack is not followed, and nothing is said about the registers it loads or stores.
  const BRANCHING = SAVE.replace(" sty $f2\n rts", " sty $f2\n bit $d011\n bmi s\n inc $fb\ns: rts");
  assert.deepEqual(await rules(`${HW}${body} jsr rest\n rti\n${BRANCHING}`), []);
  assert.deepEqual(await rules(`${HW}irq: txa\n jsr wait\n asl $d019\n rti\nwait: ldy #9\nw: dey\n bne w\n rts\n`), ["irq-no-save"]);
});

test("a handler goes on behind NOPs that are written as data, and ends at other data", async () => {
  for (const nops of [".fill 12, $ea", ".byte $ea,$ea"]) assert.deepEqual(await rules(`${HW}irq: asl $d019\n ${nops}\n rti\n`), [], nops);
  assert.deepEqual(await rules(`${HW}irq: asl $d019\n .fill 12, $00\n rti\n`), ["irq-no-rti"]);
});

test("an acknowledgement in a subroutine or in the common exit of the handlers counts", async () => {
  const ack = "ack: asl $d019\n rts\n";
  assert.deepEqual(await rules(`${VEC}irq: jsr outer\n jmp $ea31\nouter: jsr ack\n rts\n${ack}`), []);
  assert.deepEqual(await rules(`${HW}irq: pha\n jmp exit\n${ack}exit: jsr ack\n pla\n rti\n`), []);
  // Code that nobody calls, and a call that returns to itself, do not acknowledge.
  assert.deepEqual(await rules(`${VEC}irq: jsr other\n jmp $ea31\nother: jsr other\n rts\n${ack}`), ["irq-no-ack"]);
});

test("handlers installed through $0314 skip the save checks", async () => {
  assert.deepEqual(await rules(VEC + "irq: lda #1\n sta $d020\n asl $d019\n pla\n tay\n pla\n tax\n pla\n rti\n"), []);
  assert.deepEqual(await rules(VEC + "irq: ldx #1\n asl $d019\n jmp $ea81\n"), []);
});

test("a handler installed through $0314 has to pull the registers that the KERNAL pushed before its own RTI", async () => {
  const bad = payload(await lint({ source: VEC + "irq: asl $d019\n inc $d020\n rti\n" }));
  assert.deepEqual(bad.findings.map((f) => [f.rule, f.line]), [["irq-no-restore", 13]]);
  assert.match(bad.findings[0].message, /the KERNAL pushed A, X and Y .* JMP \$EA81, or with PLA TAY PLA TAX PLA RTI/);
  // Its own balanced save does not help, and one path without the pulls is enough.
  assert.deepEqual(await rules(VEC + "irq: pha\n asl $d019\n pla\n rti\n"), ["irq-no-restore"]);
  assert.deepEqual(await rules(VEC + "irq: asl $d019\n bne a\n jmp $ea81\na: rti\n"), ["irq-no-restore"]);
  const PULLS = " pla\n tay\n pla\n tax\n pla\n rti\n";
  for (const good of [
    ` asl $d019\n${PULLS}`, " asl $d019\n jmp $ea31\n", " asl $d019\n jmp $ea81\n", ` lda $01\n pha\n lda #$35\n sta $01\n asl $d019\n pla\n sta $01\n${PULLS}`,
    " asl $d019\n ldx #2\nl: pla\n dex\n bpl l\n rti\n", " asl $d019\n ldx #$f0\n txs\n rti\n", ` php\n asl $d019\n plp\n${PULLS}`,
  ]) assert.deepEqual(await rules(`${VEC}irq:${good}`), [], good);
  // A handler that both vectors use may tell the two entries apart.
  assert.deepEqual(await rules(HW.replace(" cli\n", " lda #<irq\n sta $0314\n lda #>irq\n sta $0315\n cli\n") + "irq: asl $d019\n rti\n"), []);
});

test("an NMI handler installed through $0318 saves the registers itself, because the KERNAL has pushed nothing", async () => {
  const NMI = "*=$C000\n lda #<nmi\n sta $0318\n lda #>nmi\n sta $0319\n rts\n";
  for (const good of ["nmi: rti\n", "nmi: pha\n lda $dd0d\n pla\n rti\n", "nmi: inc $d020\n rti\n"]) assert.deepEqual(await rules(NMI + good), [], good);
  assert.deepEqual(await rules(NMI + "nmi: lda $dd0d\n rti\n"), ["irq-no-save"]);
  assert.deepEqual((await rules(NMI + "nmi: pla\n tay\n pla\n tax\n pla\n rti\n")).sort(), ["irq-no-restore", "irq-no-save"]);
});

test("reading $D019 is not an acknowledgement", async () => {
  assert.deepEqual(await rules(VEC + "irq: lda $d019\n jmp $ea31\n"), ["irq-no-ack"]);
});

test("ROM rules need a $01 plan that the program set", async () => {
  assert.deepEqual(await rules("*=$C000\n lda #0\n sta $e000\n sta $a000\n rts\n"), []);
  assert.deepEqual(await rules("*=$C000\n lda #$37\n sta $01\n lda #0\n sta $a000,x\n rts\n"), ["rom-write"]);
  assert.deepEqual(await rules("*=$C000\n lda #$35\n sta $01\nloop: jsr $ffd2\n jmp loop\n"), []);
});

test("SEI is flagged only when no path can release it", async () => {
  assert.deepEqual(await rules("*=$C000\n sei\n beq x\n cli\nx: rts\n"), []);
  assert.deepEqual(await rules("*=$C000\n sei\n jsr sub\n rts\nsub: cli\n rts\n"), []);
  assert.deepEqual(await rules("*=$C000\n sei\n beq x\n nop\nx: rts\n"), ["sei-no-cli"]);
});

test("findings are capped, and a source that does not assemble is not checked", async () => {
  const many = "*=$C000\n lda #$37\n sta $01\n lda #0\n" + " sta $a000\n".repeat(600) + " rts\n";
  const capped = payload(await lint({ source: many }));
  assert.equal(capped.count, 500);
  assert.equal(capped.truncated, true);
  const bad = await lint({ source: "lda #" });
  assert.notEqual(bad.isError, true);
  const result = payload(bad);
  assert.equal(result.checked, false);
  assert.equal(result.clean, undefined);
  assert.equal(result.findings[0].rule, "assembly-error");
  assert.ok(result.findings[0].line > 0);
  // One line per directive of another assembler is no use to the caller: the count and the first error are.
  const foreign = await lint({ source: " .virtual $02\n".repeat(30) });
  assert.deepEqual([payload(foreign).errors, payload(foreign).findings.length], [30, 1]);
  assert.match(payload(foreign).note, /no rule ran.*built-in assembler; pass a 64tass source as path/);
  assert.ok(JSON.stringify(payload(foreign)).length < 1500);
});

const HAVE_64TASS = !spawnSync("64tass", ["--version"]).error;
const TASS = `        .virtual $02
frame   .byte ?
        .endv
* = $0801
        .word (+), 10
        .null $9e, format("%d", start)
+       .word 0
start   sei
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        cli
        .include "sub.asm"
main    .block
loop    inc frame
        jmp loop
        .bend
        .logical $c000
irq     inc frame
        asl $d019
        rti
        .here
        .fill 100, $ea
`;
const project = (files, manifest) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-project-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
  if (manifest) fs.writeFileSync(path.join(root, "c64project.json"), JSON.stringify({ name: "p", sources: ["main.asm"], entry: "main.asm", segments: [], ...manifest }));
  return root;
};

test("a 64tass source is linted from the 64tass listing, inside a project and alone", { skip: !HAVE_64TASS }, async () => {
  for (const manifest of [undefined, { toolchain: { kind: "64tass" } }]) {
    const root = project({ "main.asm": TASS, "sub.asm": "wait    lda $d012\n        lsr\n        sta $a000\n        rts\n" }, manifest);
    const before = fs.readdirSync(root);
    const result = payload(await lint({ path: path.join(root, "main.asm"), cycles: true }));
    assert.equal(result.assembler, "64tass", JSON.stringify(result));
    assert.equal(result.clean, false);
    assert.deepEqual(result.handlers, ["irq"]);
    assert.deepEqual(result.findings.map((f) => [f.rule, path.basename(f.file), f.line]), [["zp-shared", "main.asm", 16], ["irq-no-restore", "main.asm", 22]]);
    assert.ok(result.blocks.some((block) => block.name === "wait" && path.basename(block.file) === "sub.asm" && block.minCycles === 4 + 2 + 4 + 6));
    assert.deepEqual(fs.readdirSync(root), before, "nothing is written beside the source");
    const clean = path.join(root, "clean.asm");
    fs.writeFileSync(clean, TASS.replace("        rti\n", "        jmp $ea81\n").replace("loop    inc frame", "loop"));
    assert.equal(payload(await lint({ path: clean })).clean, true);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a source that no available assembler accepts names the assembler of its project", async () => {
  const run = async (manifest, text = " .proc\n lda\n", tool) => {
    const root = project({ "main.asm": text }, manifest);
    const saved = process.env.C64BRIDGE_TOOL_64TASS;
    if (tool) process.env.C64BRIDGE_TOOL_64TASS = tool;
    try { return payload(await lint({ path: path.join(root, "main.asm") })); }
    finally {
      if (saved === undefined) delete process.env.C64BRIDGE_TOOL_64TASS; else process.env.C64BRIDGE_TOOL_64TASS = saved;
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const ca65 = await run({ toolchain: { kind: "ca65" } });
  assert.equal(ca65.checked, false);
  assert.match(ca65.note, /The project uses ca65; lint reads only the syntax of the built-in assembler and 64tass/);
  assert.match((await run(undefined, " .foo\n")).note, /and of 64tass where that is installed/);
  assert.match((await run({ toolchain: { kind: "64tass" } }, " .foo\n", "/nonexistent/64tass")).note, /because 64tass is not installed/);
  if (!HAVE_64TASS) return;
  const failed = await run({ toolchain: { kind: "64tass" } }, " nop\n lda undefined\n .foo\n");
  assert.deepEqual([failed.checked, failed.findings.length], [false, 1]);
  assert.match(failed.note, /those of 64tass/);
  // An include outside the project is refused before 64tass starts.
  const outside = await run({ toolchain: { kind: "64tass" } }, " .include \"/etc/hostname\"\n");
  assert.equal(outside.checked, false);
  assert.match(outside.findings[0].message, /outside|absolute/);
});

test("the 64tass listing gives run addresses, whole byte counts and labels per line", () => {
  const listing = ":1\t;******  Processing input file: a.asm\n\n4\t.0810\tc000\ta2 02\t\tldx #$02\tirq     ldx #2\n"
    + "5\t.0812\tc002\td0 fe\t\tbne $c002\t        bne *\n6\t>0814\t\tea ea ea ea ea ea ea ea\t\t\t .fill 100,$ea\n\t>081c\t\tea ea ea ea ea ea ea ea ea ea ea ea ea ea ea ea\n"
    + "\t;\t\t...repeated 4 times (64 bytes)...\n\t>086c\t\tea ea ea ea ea ea ea ea ea ea ea ea\n7\t.0878\t\t\t\t\t\tb\n";
  const entries = tassListingEntries(listing, new Map([["irq", 0xc000], ["b", 0x0878], ["b:c", 0x0878]]));
  assert.deepEqual(entries.map((e) => [e.file, e.line, e.address, e.byteCount, e.labels, e.cycles, e.maxCycles]), [
    ["a.asm", 4, 0xc000, 2, ["irq"], 2, 2], ["a.asm", 5, 0xc002, 2, undefined, 2, 4], ["a.asm", 6, 0x0814, 100, undefined, undefined, undefined], ["a.asm", 7, 0x0878, 0, ["b"], undefined, undefined],
  ]);
  assert.equal(entries[0].text, "irq     ldx #2");
});

test("a 64tass listing has no column for the run address when the source needs none, and its rows are read all the same", () => {
  const listing = [
    ":1\t;******  Processing input file: main.asm", "2\t=100\t\t\t\t\tLINE = 100", "3\t.0810\t48\t\tpha\t\tirq1:   pha", "17\t>0829\tea ea ea ea ea ea ea ea\t\t        .fill 12, $ea", "\t>0831\tea ea ea ea",
    "28\t.084a\t\t\t\t\tstable:", "30\t.084c\t8d fe ff\tsta $fffe\t        sta $fffe",
  ].join("\n");
  assert.deepEqual(tassListingEntries(listing, new Map([["irq1", 0x0810], ["stable", 0x084a]])).map((e) => [e.line, e.address, e.byteCount, e.text.trim(), e.labels?.[0]]), [
    [3, 0x0810, 1, "irq1:   pha", "irq1"], [17, 0x0829, 12, ".fill 12, $ea", undefined], [28, 0x084a, 0, "stable:", "stable"], [30, 0x084c, 3, "sta $fffe", undefined],
  ]);
});

test("the defects of a plain 64tass source are found", { skip: !HAVE_64TASS }, async () => {
  const root = project({ "main.asm": `${HW}irq     .block\n asl $d019\n lda #1\n rti\n .bend\n` });
  try {
    const result = payload(await lint({ path: path.join(root, "main.asm") }));
    assert.deepEqual([result.assembler, result.findings.map((f) => f.rule)], ["64tass", ["irq-no-save"]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("lint with a directory as path names the main source file of the project", async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-lint-dir-"));
  const message = async (target) => JSON.stringify((await lint({ path: target })).content);
  assert.match(await message(project), /path is a directory: .*Pass the main source file\./);
  fs.writeFileSync(path.join(project, "c64project.json"), JSON.stringify({ name: "g", toolchain: { kind: "builtin" }, sources: ["src/main.asm"], entry: "src/main.asm", segments: [] }));
  fs.mkdirSync(path.join(project, "src"));
  assert.match(await message(project), /Pass the main source file, here [^ ]*c64bridge-lint-dir-[^ ]*\/src\/main\.asm\./);
  assert.match(await message(path.join(project, "src")), /Pass the main source file\./);
  fs.rmSync(project, { recursive: true, force: true });
});
