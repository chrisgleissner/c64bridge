import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolRegistry } from "../src/tools/registry/index.js";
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

test("findings are capped and assembly errors are findings", async () => {
  const many = "*=$C000\n lda #$37\n sta $01\n lda #0\n" + " sta $a000\n".repeat(600) + " rts\n";
  const capped = payload(await lint({ source: many }));
  assert.equal(capped.count, 500);
  assert.equal(capped.truncated, true);
  const bad = await lint({ source: "lda #" });
  assert.notEqual(bad.isError, true);
  const result = payload(bad);
  assert.equal(result.clean, false);
  assert.equal(result.findings[0].rule, "assembly-error");
  assert.ok(result.findings[0].line > 0);
});
