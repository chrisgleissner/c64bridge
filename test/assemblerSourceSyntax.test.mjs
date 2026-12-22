// What src/tools/translation/assembler.ts adds to the assembler of 6502-toolkit in the source text: <> and ><, the anonymous
// labels + and -, and .null. The bytes are compared with 64tass where it is installed.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { AssemblyError, assembleWithDiagnostics, assemblyToPrg, assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";

const HAVE_64TASS = !spawnSync("64tass", ["--version"]).error;
const bytes = (source, options) => Buffer.from(assemblyToPrg(`* = $c000\n${source}`, options)).subarray(2).toString("hex");

/** Sources that 64tass and the built-in assembler must assemble to the same bytes. */
const SAME = {
  "not equal": [".byte 3 <> 4, 3 <> 3, 3 >< 4, 3 >< 3", "01000100"],
  "conditional assembly": ["MODE = 2\n .if MODE <> 1\n .byte $aa\n .else\n .byte $bb\n .endif", "aa"],
  "byte selectors and comparisons keep their meaning": ["v = $1234\n .byte <v, >v, (1 < 2), (1 > 2), (1 <= 1), <(v+1) ; a <> b\n .text \"<>\"", "341201000135" + "3c3e"],
  "anonymous labels": ["-\tlda $d012\n\tbne -\n\tbeq +\n\tnop\n+\trts\n-\n-\tnop\n\tjmp --\n\tbcc ++\n+\tnop\n+\trts", undefined],
  "anonymous labels and named ones": ["start\tldx #2\n-\tdex\n\tbne -\nnext\tbne -\n\tbeq +\nlast\tnop\n+\trts", undefined],
  "a default yields to the program, before or after an include of the same name": ["ON = 0\n.weak\nON = 1 ; default\nSIZE = 3\n.endweak\n.if ON\n .byte $aa\n.endif\n .fill SIZE, 7", "070707"],
  "terminated text": ["\t.null \"HI\" ; two letters\nx:\t.null \"A;B\", 13\n\t.byte 1", "4849004" + "13b420d0001"],
};

test("<>, anonymous labels and .null give the bytes of 64tass", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asm-syntax-"));
  for (const [name, [source, expected]] of Object.entries(SAME)) {
    if (expected !== undefined) assert.equal(bytes(source), expected, name);
    if (!HAVE_64TASS) continue;
    const file = path.join(dir, "a.asm");
    fs.writeFileSync(file, `* = $c000\n${source}\n`);
    const run = spawnSync("64tass", ["-q", "-C", "-o", path.join(dir, "a.prg"), file], { encoding: "utf8" });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.equal(bytes(source), fs.readFileSync(path.join(dir, "a.prg")).subarray(2).toString("hex"), name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an .if with a condition that cannot be read gives one error, and an .endif too many is still reported", () => {
  const errors = (source) => assembleWithDiagnostics(`* = $c000\n${source}`).diagnostics.map(({ line, message }) => [line, message]);
  const unread = "Unexpected token in expression";
  assert.deepEqual(errors(".if (1)&&(1)\n lda #1\n.else\n lda #2\n.endif\n rts"), [[2, unread]]);
  assert.deepEqual(errors(".if 1\n.if (1)&&(1)\n lda #1\n.endif\n.endif\n rts"), [[3, unread]]);
  assert.deepEqual(errors(".if (1)&&(1)\n.endif\n.endif"), [[2, unread], [4, ".endif without a matching .if"]]);
  assert.deepEqual(errors(".if nope\n.endif\n.endif").map(([line]) => line), [2, 4]);
  assert.deepEqual(errors(" rts\n.else"), [[3, ".else without a matching .if"]]);
});

test("a default of .weak yields to definitions of the main source, and a .weak without its end is an error", () => {
  const module = ".weak\nON = 1\n.endweak\n.if ON\n .byte 1\n.else\n .byte 2\n.endif";
  const include = { resolveInclude: () => module };
  assert.equal(bytes(".include \"m\"", include), "01");
  assert.equal(bytes("ON = 0\n.include \"m\"", include), "02");
  assert.equal(bytes(".include \"m\"\n.include \"m\"", include), "0101");
  const errors = (source) => assembleWithDiagnostics(`* = $c000\n${source}`).diagnostics.filter((d) => d.severity === "error").map((d) => d.line);
  assert.deepEqual(errors(".weak\nA = 1\n nop"), [2]);
  assert.deepEqual(errors("A = 1\n.endweak"), [3]);
});

test("a source that defines -- or ++ uses the labels of ACME, where the number of signs is part of the name", () => {
  assert.equal(bytes("--\tnop\n-\tnop\n\tbne --\n\tbne -\n\tbeq ++\n+\tnop\n++\trts"), "eaead0fcd0fbf001ea60");
});

test("anonymous labels do not end the scope of local labels", () => {
  assert.equal(bytes("s:\tnop\n.l:\tnop\n-\tbne -\n\tbne .l\n\trts"), "eaead0fed0fb60");
});

test("results show the original text and no generated label", () => {
  const source = "* = $c000\n.if 1 <> 2\n- lda $d012 ; x <> y\n bne -\n.fi\n .null \"A\"\nend: rts";
  const { symbols } = assemblyToPrgDetailed(source);
  assert.deepEqual([...symbols], [["end", 0xc007]]);
  const result = assembleWithDiagnostics(source);
  assert.deepEqual([...result.symbols.keys()], ["end"]);
  assert.deepEqual(result.listing.map((entry) => entry.text.trim()), ["- lda $d012 ; x <> y", "bne -", '.null "A"', "end: rts"]);
  assert.deepEqual(result.listing[0].labels, [".anonymous"]);
});

test("errors name the original source, and only the first one lists the directives", () => {
  const failing = " .foo\n .if 1 <> q\n .endif\n .bar";
  const { diagnostics } = assembleWithDiagnostics(failing);
  assert.deepEqual(diagnostics.filter((d) => d.line === 2)[0].text, ".if 1 <> q");
  const lists = diagnostics.filter((d) => /supported: \.org/.test(d.message));
  assert.deepEqual(lists.map((d) => d.line), [1]);
  assert.match(lists[0].message, /\.null/);
  assert.match(diagnostics.find((d) => d.line === 4).message, /^unsupported directive \.bar/);
  assert.throws(() => assemblyToPrg(" .if q <> 1\n .endif", { fileName: "a.asm" }), (error) => error instanceof AssemblyError
    && /a\.asm:1/.test(error.message) && /\.if q <> 1/.test(error.message) && error.location.text === " .if q <> 1");
  assert.throws(() => assemblyToPrg(" .include \"x\"", { resolveInclude: () => { throw new TypeError("no"); } }), /no/);
});

test("an anonymous label that cannot be resolved for certain is an error, not another address", () => {
  const message = (source, options) => assembleWithDiagnostics(source, options).diagnostics.filter((d) => d.severity === "error").map((d) => d.message).join(" | ");
  assert.match(message(" bne -"), /needs its counterpart in the same file/);
  assert.match(message(".macro m\n- nop\n bne -\n.endmacro\n m"), /outside macro and repeat bodies/);
  const include = { resolveInclude: () => "- nop\n bne -\n" };
  assert.match(message("- nop\n .include \"x\"\n bne -", include), /needs its counterpart in the same file/);
  assert.equal(message("- nop\n bne -\n .include \"x\"\n .include \"x\"", include), "");
  // The nearest label lies in a branch that .if leaves out.
  assert.match(message("- nop\n .if 0\n- nop\n .fi\n bne -"), /Undefined symbol the anonymous label - of line 3/);
  assert.match(message("s: nop\n.l: nop\n- nop\nt: bne -"), /Undefined symbol the anonymous label - of line 3/);
  assert.equal(message("- nop\n .include \"y\"\n bne +\n+ rts", { resolveInclude: () => ({ contents: " .byte 1 <> 2", fileName: "y.asm" }) }), "");
});

test("branches that cross a page give one warning that names their lines", () => {
  const assemble = (branches) => assembleWithDiagnostics(`* = $c0f0\n nop\n${" bne far\n".repeat(branches)} lda $0002\n .fill 40, $ea\nfar: rts\n`);
  const crossing = (result) => result.diagnostics.filter((entry) => /cross/.test(entry.message));
  assert.match(crossing(assemble(1))[0].message, /^bne to \$C1..? crosses a page/i);
  const [merged, ...others] = crossing(assemble(3));
  assert.equal(others.length, 0);
  assert.equal(merged.line, 3);
  assert.match(merged.message, /^3 branches cross a page: a taken branch costs 4 cycles instead of 3, which matters in timed code only \(lines 3, 4, 5\)$/);
  assert.equal(crossing(assemble(0)).length, 0);
});

test("a refused ACME macro is the only error; its closing brace and its calls are not listed as further ones", () => {
  const errors = (source) => assembleWithDiagnostics(source).diagnostics.filter((d) => d.severity === "error").map((d) => [d.line, d.message.replace(/;.*/s, "")]);
  assert.deepEqual(errors("* = $c000\n!macro flash .n {\n inc $d020\n}\n +flash 1\nl: +flash 2 ; twice\n rts\n"), [[2, "unsupported directive !macro"]]);
  // without a refused block the same lines are errors of their own
  assert.deepEqual(errors("* = $c000\n +flash 1\n}\n").map(([line]) => line), [2, 3]);
});

test("one warning names all labels without a colon that nothing refers to", () => {
  const { warnings } = assemblyToPrgDetailed("* = $c000\nstart lda #1\nframe rts\nl2 nop\n");
  assert.equal(warnings.length, 1, warnings.join("\n"));
  assert.match(warnings[0], /^3 names in column 0.*start \(line 2\), frame \(line 3\), l2 \(line 4\)/);
  assert.match(assemblyToPrgDetailed("* = $c000\nstart lda #1\n rts\n").warnings[0], /"start" in column 0 is taken as a label/);
});

test("the uses of a zero-page name before its definition are one warning per name", () => {
  const { diagnostics } = assembleWithDiagnostics("* = $c000\n lda cmdp\n sta cmdp+1\n ldx count\n lda cmdp,x\n rts\ncmdp = $fb\ncount = $fd\n");
  assert.deepEqual(diagnostics.map(({ line, severity }) => [line, severity]), [[2, "warning"], [4, "warning"]]);
  assert.equal(diagnostics[0].message, "cmdp: 3 zero-page operands are assembled as absolute, with 3 bytes instead of 2 and one cycle more (lines 2, 3, 5); define cmdp before its first use");
  assert.match(diagnostics[1].message, /^LDX operand \$00FD is in zero page but/);
});
