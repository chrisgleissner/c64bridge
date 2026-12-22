// Every operation that takes assembly source accepts what the built-in assembler or the installed 64tass accepts. The bytes are
// compared with 64tass where it is installed; the choice between the assemblers is also tested with a stand-in for 64tass.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveLauncher } from "../src/project/toolchain.js";
import { namedTassOptions, tassFlags } from "../src/project/adapters/tassOptions.js";
import { tassArguments, withNamedOptions } from "../src/project/adapters/tass64.js";
import { buildProject } from "../src/project/build.js";
import { compileSource } from "../src/tools/compileSource.js";
import { buildForCheck } from "../src/tools/programReview.js";
import { assemblyFailure } from "../src/tools/programRunners.js";
import { needsAscii } from "../src/project/adapters/tassAttempts.js";
import { assembleSource } from "../src/tools/sourceAssembly.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

const HAVE_64TASS = !spawnSync("64tass", ["--version"]).error;
const real = { skip: !HAVE_64TASS };
const posix = process.platform === "win32" ? { skip: true } : {};

/** Calls `use` with a directory that holds `files`. */
async function inDirectory(files, use) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "source-assembly-")));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  try { return await use(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function withTool(tool, use) {
  const saved = process.env.C64BRIDGE_TOOL_64TASS;
  process.env.C64BRIDGE_TOOL_64TASS = tool;
  try { return await use(); }
  finally { if (saved === undefined) delete process.env.C64BRIDGE_TOOL_64TASS; else process.env.C64BRIDGE_TOOL_64TASS = saved; }
}
const NOWHERE = "/nonexistent/64tass";

function tass(dir, file, ...flags) {
  const out = path.join(dir, "expected.bin");
  const run = spawnSync("64tass", ["-q", ...flags, "-o", out, path.join(dir, file)], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return fs.readFileSync(out);
}

/** What the sources that models write need: lists, functions, loops, structures, encodings and macros with default values. */
const GAME = `; Assemble: 64tass NAMED game.asm -o game.prg
        .cpu "6502"
at      .sfunction row, col, $0400 + row*40 + col
set     .macro value, to, more=0
        lda \\value
        .for target in \\to, \\more
        .if target
        sta target
        .endif
        .endfor
        .endm
        .virtual $02
lives   .byte ?
pos     .word ?
        .cerror * > $fb, "zero page"
        .endvirtual
MOST = 5
* = $0801
        .word (+), 2026
        .null $9e, format("%d", start)
+       .word 0
start   #set #MOST, lives, pos+1
        lda text
        sta at(12, 10)
_loop   dec lives
        gne _loop
        .include "sub.asm"
        .enc "screen"
text    .text "press Fire", 0
        .enc "none"
raw     .text "Hello"
rows := []
        .for y in range(4)
rows ..= [y * 40]
        .next
low     .byte <(rows)
        .align 16
        .for i = 0, i < 3, i += 1
        .byte i ^ 1
        .next
buffer  .fill 20, ?
`;
const SUB = "delay   .proc\nloop    dex\n        bne loop\n        rts\n        .pend\n        jsr delay\n        rts\n";

test("a source for 64tass gives the program, the labels, the lines and the listing of 64tass", real, async () => {
  for (const [named, note] of [["-a", /^Assembled with 64tass -a\.$/], ["", /^Assembled with 64tass\.$/]]) {
    await inDirectory({ "game.asm": GAME.replace("NAMED", named), "sub.asm": SUB }, async (dir) => {
      const before = fs.readdirSync(dir).sort();
      const file = path.join(dir, "game.asm");
      const built = await buildForCheck({ path: file });
      assert.deepEqual(fs.readdirSync(dir).sort(), before, "nothing is written beside the source");
      assert.deepEqual(Buffer.from(built.prg), tass(dir, "game.asm", ...named.split(" ").filter(Boolean)));
      assert.match(built.note, note);
      assert.deepEqual([built.symbols.get("lives"), built.symbols.get("pos"), built.symbols.get("start"), built.symbols.get("MOST")], [2, 3, 0x080d, 5]);
      assert.deepEqual([...built.symbols.constants].filter((name) => ["lives", "MOST"].includes(name)), ["MOST"]);
      const address = built.symbols.get("delay");
      assert.equal(built.lines.get(address), "sub.asm:2");
      assert.equal(built.lines.get(built.symbols.get("start") + 6), "game.asm:23");
    });
  }
});

test("a source that does not name its options gets those with which it makes sense", real, async () => {
  const program = (text, enc = "none") => `* = $c000\nv := 1\n .enc "${enc}"\n .text "${text}", v\n`;
  const cases = [
    [program("press fire"), "-a", /-a \(-a: text as PETSCII\)/], [program("press fire", "screen"), "-a", /-a/],
    [program("PRESS FIRE"), undefined, /64tass \(without -a/], [program("PRESS FIRE", "screen"), undefined, /without -a/], [program("{clear}HI"), "-a", /-a/],
    [program("12"), undefined, /^Assembled with 64tass\.$/],
  ];
  for (const [source, flag, note] of cases) {
    await inDirectory({ "a.asm": source }, async (dir) => {
      const result = await assembleSource(source, { fileName: path.join(dir, "a.asm") });
      assert.deepEqual(Buffer.from(result.prg), tass(dir, "a.asm", ...(flag ? [flag] : [])), source);
      assert.match(result.note, note);
    });
  }
  // The program that the user built from the source before tells more than its letters.
  await inDirectory({ "a.asm": program("press fire") }, async (dir) => {
    fs.writeFileSync(path.join(dir, "a.prg"), tass(dir, "a.asm"));
    const result = await assembleSource(program("press fire"), { fileName: path.join(dir, "a.asm") });
    assert.deepEqual(Buffer.from(result.prg), tass(dir, "a.asm"));
  });
  const far = "* = $c000\nv := 1\nstart nop\n .fill 200, v\n BNE start\n";
  await inDirectory({ "a.asm": far, "b.asm": "* = $c000\nv := 1\nName nop\nname nop\n .word Name, name\n" }, async (dir) => {
    const result = await assembleSource(far, { fileName: path.join(dir, "a.asm") });
    assert.deepEqual(Buffer.from(result.prg), tass(dir, "a.asm", "-B"));
    assert.match(result.note, /64tass -B; -B turns the branches that are too far into jumps/);
    const cased = await assembleSource(fs.readFileSync(path.join(dir, "b.asm"), "utf8"), { fileName: path.join(dir, "b.asm") });
    assert.deepEqual([cased.symbols.get("Name"), cased.symbols.get("name")], [0xc000, 0xc001]);
  });
});

test("a source without a file is assembled as well, with includes from the working directory", real, async () => {
  const result = await assembleSource("* = $c000\nv := [1, 2]\nmain .byte v\n nop\n");
  assert.deepEqual([...result.prg], [0, 0xc0, 1, 2, 0xea]);
  assert.deepEqual([result.entryAddress, result.listing[0].file, result.listing[0].line], [0xc002, "(input)", 3]);
  const include = await assembleSource('* = $c000\nv := [1]\n .include "test/fixtures/no-such-file.asm"\n');
  assert.match(include.diagnostics[0].message, /no-such-file/);
  await inDirectory({ "part.asm": " .byte 7\n" }, async (dir) => {
    const relative = path.relative(process.cwd(), path.join(dir, "part.asm"));
    assert.deepEqual([...(await assembleSource(`* = $c000\nv := [1]\n .byte v\n .include "${relative}"\n`)).prg], [0, 0xc0, 1, 7]);
  });
  await assert.rejects(async () => { const failed = await assembleSource('* = $c000\nv := [1]\n .binary "/etc/hostname"\n'); throw assemblyFailure(failed); }, /outside the allowed directories/);
  const nowhere = await assembleSource("v := [1]\n .byte v\n");
  assert.match(nowhere.diagnostics[0].message, /sets no start address; begin with \* = \$0801/);
});

test("the errors are those of the assembler that the source is written for", real, async () => {
  const messages = async (source) => { const result = await assembleSource(source); assert.equal(result.ok, false); return [result.assembler, result.diagnostics.filter((d) => d.severity === "error").map(({ line, message }) => [line, message]), result.note]; };
  const [assembler, errors, note] = await messages("* = $c000\nv := [1]\n .byte v\n lda speed\n sta speed\n bne *+300\n beq *+400\n");
  assert.deepEqual([assembler, errors.map(([line]) => line)], ["64tass", [4, 6]]);
  assert.match(errors[0][1], /not defined symbol 'speed'$/);
  assert.match(errors[1][1], /branch too far.*\(lines 6, 7\)/);
  assert.match(note, /those of 64tass/);
  const [own, [[line, message]]] = await messages("* = $c000\n!byte 1\n lda speed\n");
  assert.deepEqual([own, line], ["builtin", 3]);
  assert.match(message, /Undefined symbol "speed"/);
});

test("the other operations take the same source", real, async () => {
  const source = "; 64tass -a a.asm\n* = $c000\nv := [1, 2]\nmain lda data\n rts\ndata .byte v\n";
  const files = { "a.asm": source, "c64project.json": JSON.stringify({ name: "p", toolchain: { kind: "64tass" }, sources: ["a.asm"], entry: "a.asm", segments: [] }) };
  await inDirectory({ "a.asm": source }, async (dir) => {
    const compiled = await compileSource(path.join(dir, "a.asm"), Buffer.from(source));
    assert.deepEqual([...compiled.prg.subarray(2)], [0xad, 4, 0xc0, 0x60, 1, 2]);
    assert.deepEqual([compiled.entry, compiled.warnings], [0xc000, ["a.asm: Assembled with 64tass -a."]]);
    const ctx = { client: { getAvailableBackends: () => ["vice"] }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} };
    const unit = await toolRegistry.invoke("c64_test", { op: "unit", path: path.join(dir, "a.asm"), entry: "main", cases: [{ in: {}, expect: { a: 1 } }] }, ctx);
    assert.notEqual(unit.isError, true, JSON.stringify(unit));
  });
  await inDirectory(files, async (dir) => {
    const built = await buildForCheck({ path: dir });
    assert.equal(built.lines.get(0xc003), "5");
    assert.equal((await assembleSource(source, { fileName: path.join(dir, "a.asm") })).note, "Assembled with 64tass.");
  });
});

test("the options that a source names for 64tass are read from its first command line", () => {
  assert.deepEqual(namedTassOptions("; Assemble:  64tass -a game.asm -o game.prg   Joystick"), { ascii: true });
  assert.deepEqual(namedTassOptions("; 64tass -C -a -B --cbm-prg -o c.prg c.asm\n; 64tass -i x.asm"), { caseSensitive: true, ascii: true, longBranch: true });
  assert.deepEqual(namedTassOptions("; run 64tass -qaCi -Wall -oa.prg -D FAST=1 -DMODE=$02 -D 'x y'=1 a.asm"), { ascii: true, caseSensitive: true, undocumented: true, defines: { FAST: "1", MODE: "$02" }, unused: ["-D x y=1"] });
  assert.deepEqual(namedTassOptions("; build with `64tass game.asm -o a.prg`"), {});
  assert.deepEqual(namedTassOptions("; 64tass --ascii --long-branch a.asm -o -a"), { ascii: true, longBranch: true });
  for (const text of ["", "; written for 64tass 1.60", "; Syntax: 64tass / built-in", " lda #1"]) assert.equal(namedTassOptions(text), undefined, text);
  assert.equal(tassFlags({ ascii: true, longBranch: true, undocumented: true, defines: { A: "1" } }), " -a -B -i -D A=1");
  assert.equal(tassFlags({ caseSensitive: true }), " -C");
  const manifest = (options) => ({ toolchain: { kind: "64tass", ...(options ? { options } : {}) } });
  const flags = (options, text) => tassArguments({ entry: "a.asm", manifest: withNamedOptions(manifest(options), text) }, { prg: "p", labels: "l", map: "m" }).filter((flag) => ["-a", "-B", "-i", "-C"].includes(flag));
  assert.deepEqual(flags(undefined, "; 64tass -a -B a.asm"), ["-C", "-a", "-B"]);
  assert.deepEqual(flags({ ascii: false, undocumented: true }, "; 64tass -a a.asm"), ["-C", "-i"]);
  assert.deepEqual(flags(undefined, " nop"), ["-C"]);
  assert.throws(() => flags({ ascii: 1 }, ""), /ascii must be true or false/);
});

test("lower-case letters and escapes need -a, and capitals do not", () => {
  const bytes = (text) => Buffer.from(text, "latin1");
  assert.equal(needsAscii(bytes("\x01\x08abc"), bytes("\x01\x08ABC")), true);
  assert.equal(needsAscii(bytes("\x01\x08ABC"), bytes("\x01\x08\xc1\xc2\xc3")), false);
  assert.equal(needsAscii(bytes("\x01\x08AB"), bytes("\x01\x08\x01\x02")), true);
  assert.equal(needsAscii(bytes("\x01\x08{x}"), bytes("\x01\x08\x93")), true);
});

/** Stands for 64tass: it writes what 64tass writes for a source of two lines, or fails as its arguments and the source tell. */
const STAND_IN = `#!/bin/sh
[ "$1" = "--version" ] && { echo "64tass Turbo Assembler Macro V1.60.3243"; exit 0; }
ascii=0; case=0; long=0; numeric=0
while [ $# -gt 0 ]; do
  case "$1" in
    -a) ascii=1;; -C) case=1;; -B) long=1;; --vice-labels-numeric) numeric=1;;
    -I|-D) shift;;
    -l) shift; if [ $numeric = 1 ]; then printf 'al c000 .Main\\nal 7 .COUNT\\n' > "$1"; else printf 'al c000 .Main\\n' > "$1"; fi;;
    -L) shift; lst=$1;; -M) shift; dep=$1;; -o) shift; prg=$1;; -*) ;; *) src=$1;;
  esac
  shift
done
printf ':1\\t;******  Processing input file: %s\\n\\n' "$src" > "$lst"
printf '3\\t.c000\\ta9 01\\t\\tlda #$01\\tMain lda #1\\n4\\t>c002\\t61\\t\\t\\t\\t .text "a"\\n' >> "$lst"
if grep -q BROKEN "$src"; then echo "$src:3:1: error: not defined symbol 'x'"; echo "$src:4:1: error: not defined symbol 'x'"; exit 1; fi
if grep -q CASE "$src" && [ $case = 0 ]; then echo "$src:3:1: error: duplicate definition 'main'"; echo "$src:3:1: note: here"; exit 1; fi
if grep -q FAR "$src" && [ $long = 0 ]; then echo "$src:5:2: error: branch too far by +9 bytes"; exit 1; fi
if grep -q FOREIGN "$src"; then echo "out.prg: $src /etc/hostname" > "$dep"; else echo "out.prg: $src" > "$dep"; fi
grep -q WARN "$src" && echo "$src:3:2: warning: possibly wrong"
grep -q WRAP "$src" && echo "$src:4:2: warning: compile offset overflow [-Wwrap-mem]"
grep -q LONE "$src" && { echo "$src:3:1: warning: unused label 'main' [-Wunused-label]"; echo "$src:5:1: warning: unused label 'inxx' [-Wunused-label]"; }
grep -q DIES "$src" && { echo "64tass: cannot load libtass.so" >&2; exit 127; }
grep -q KILLED "$src" && kill -KILL $$
grep -q EMPTY "$src" && { printf '\\000\\300' > "$prg"; exit 0; }
grep -q LOW "$src" && { printf '\\000\\000\\251\\001' > "$prg"; exit 0; }
if [ $ascii = 1 ]; then printf '\\000\\300\\251\\001A' > "$prg"; else printf '\\000\\300\\251\\001a' > "$prg"; fi
`;

test("the assembler is chosen by what it accepts", posix, async () => {
  await inDirectory({ "64tass": STAND_IN }, async (dir) => {
    fs.chmodSync(path.join(dir, "64tass"), 0o755);
    const file = path.join(dir, "main.asm");
    const assemble = async (source) => { fs.writeFileSync(file, source); return await withTool(path.join(dir, "64tass"), () => assembleSource(source, { fileName: file })); };
    const lists = "* = $c000\nv := [1]\nMain lda #1\n .text \"a\"\n";
    const first = await assemble(lists);
    assert.deepEqual([first.ok, first.assembler, first.note, first.entryAddress], [true, "64tass", "Assembled with 64tass -a (-a: text as PETSCII).", 0xc000]);
    assert.deepEqual([[...first.symbols], [...first.symbols.constants]], [[["Main", 0xc000], ["COUNT", 7]], ["COUNT"]]);
    assert.deepEqual(first.listing.map(({ file: name, line, address, cycles }) => [path.basename(name), line, address, cycles]), [["main.asm", 3, 0xc000, 2], ["main.asm", 4, 0xc002, undefined]]);
    assert.equal((await assemble(`; 64tass main.asm\n${lists}`)).note, "Assembled with 64tass.");
    assert.match((await assemble(`${lists}; CASE\n`)).note, /^Assembled with 64tass -C -a /);
    assert.match((await assemble(`${lists}; FAR\n`)).note, /-B turns/);
    const warned = await assemble(`${lists}; WARN\n`);
    assert.deepEqual(warned.diagnostics.map(({ severity, line, text }) => [severity, line, text]), [["warning", 3, "Main lda #1"]]);
    assert.match((await assemble(`${lists}; FOREIGN\n`)).diagnostics[0].message, /outside the allowed directories/);
    const broken = await assemble(`${lists}; BROKEN\n`);
    assert.deepEqual(broken.diagnostics.map(({ message, text }) => [message, text]), [["not defined symbol 'x' (lines 3, 4)", "Main lda #1"]]);
    // The built-in assembler accepts these; 64tass counts only when the source names it and its bytes differ.
    assert.equal((await assemble("* = $c000\n nop\n")).assembler, "builtin");
    assert.equal((await assemble("; 64tass main.asm\n* = $c000\n nop\n")).assembler, "64tass");
    assert.equal((await assemble("; 64tass main.asm\n* = $c000\n lda #1\n .byte $61\n")).assembler, "builtin");
    // The author assembles this source with 64tass, so its errors count although the built-in assembler accepts it.
    const named = await assemble("; 64tass main.asm\n* = $c000\n nop ; BROKEN\n");
    assert.deepEqual([named.ok, named.assembler, named.note], [false, "64tass", "The errors are those of 64tass."]);
    // One mistake in a source for the built-in assembler, against two errors of 64tass.
    assert.equal((await assemble("* = $c000\n lda speed ; BROKEN\n")).assembler, "builtin");
    const text = await withTool(path.join(dir, "64tass"), () => assembleSource(lists));
    let sent;
    const client = { getAvailableBackends: () => ["vice"], uploadAndRunAsm: async (_, options) => { sent = options; return { success: true, details: {} }; } };
    const ctx = { client, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} };
    const uploaded = await withTool(path.join(dir, "64tass"), () => toolRegistry.invoke("c64_program", { op: "upload_run_asm", program: lists }, ctx));
    assert.match(uploaded.content[0].text, /Assembled with 64tass -a/);
    assert.deepEqual([sent.entryAddress, sent.symbols.get("Main"), [...sent.prg].length], [0xc000, 0xc000, 5]);
    assert.equal(text.listing[0].file, "(input)");
    const compiled = await withTool(path.join(dir, "64tass"), () => { fs.writeFileSync(file, lists); return buildForCheck({ path: file }); });
    assert.equal(compiled.lines.get(0xc001), "3");
    fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({ name: "p", toolchain: { kind: "64tass" }, sources: ["main.asm"], entry: "main.asm", segments: [] }));
    const project = await withTool(path.join(dir, "64tass"), () => buildForCheck({ path: dir }));
    assert.equal(project.lines.get(0xc001), "3");
    // A project that names the built-in assembler, with a source that only 64tass accepts.
    const manifest = { name: "p", toolchain: { kind: "builtin", options: { loadAddress: 0xc000 } }, sources: ["main.asm"], entry: "main.asm", segments: [] };
    fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify(manifest));
    const taken = await withTool(path.join(dir, "64tass"), () => buildProject(dir));
    assert.deepEqual([taken.ok, taken.tools.map(({ name }) => name)], [true, ["64tass"]]);
    assert.match(taken.diagnostics.at(-1).message, /^Built with 64tass -a, because the built-in assembler lacks := .*set toolchain to \{"kind":"64tass","options":\{"caseSensitive":false,"ascii":true\}\}/);
    const checked = await withTool(path.join(dir, "64tass"), () => buildForCheck({ path: dir }));
    assert.equal(checked.lines.get(0xc001), "3");
    const refused = await withTool(NOWHERE, () => buildProject(dir));
    assert.deepEqual([refused.ok, refused.tools.map(({ name }) => name)], [false, ["builtin"]]);
    fs.writeFileSync(file, `${lists}; BROKEN\n`);
    const broken2 = await withTool(path.join(dir, "64tass"), () => buildProject(dir));
    assert.equal(broken2.ok, false);
    assert.match(broken2.diagnostics[0].message, /:= is not supported here/);
  });
});

test("a run of 64tass that gives no usable program is told, and does not count as the program", posix, async () => {
  await inDirectory({ "64tass": STAND_IN }, async (dir) => {
    fs.chmodSync(path.join(dir, "64tass"), 0o755);
    const inTool = (action) => withTool(path.join(dir, "64tass"), action);
    const assemble = (source) => inTool(() => assembleSource(source));
    const messages = (result) => [result.ok, ...result.diagnostics.map(({ line, message }) => `${line}: ${message}`)];
    const lists = "* = $c000\nv := [1]\nMain lda #1\n .text \"a\"\ninxx\n";
    assert.deepEqual(messages(await assemble(`${lists}; WRAP\n`)), [false, "4: Output passes $FFFF"]);
    assert.deepEqual(messages(await assemble(`${lists}; EMPTY\n`)), [false, "0: the source produces no bytes"]);
    assert.match(messages(await assemble(`v := [1]\n lda #1 ; LOW\n`))[1], /no start address; begin with \* = \$/);
    const lone = await assemble(`${lists}; LONE\n`);
    assert.equal(lone.ok, true);
    assert.match(lone.diagnostics[0].message, /^"inxx" stands alone in a line and nothing refers to it/);
    assert.equal(lone.diagnostics.length, 1);
    for (const [mark, reason] of [["DIES", "64tass: cannot load libtass.so"], ["KILLED", "it ended with SIGKILL"]]) {
      const lacking = await assemble(`${lists}; ${mark}\n`);
      assert.deepEqual([lacking.ok, lacking.assembler], [false, "builtin"]);
      assert.equal(lacking.note, `64tass could not run (${reason}); the errors are those of the built-in assembler.`);
      const named = await assemble(`; 64tass main.asm\n* = $c000\n nop ; ${mark}\n`);
      assert.deepEqual([named.ok, named.assembler], [true, "builtin"]);
      assert.equal(named.note, `The source names 64tass, which could not run (${reason}): assembled with the built-in assembler, whose bytes can differ.`);
      assert.equal((await assemble(`* = $c000\n lda speed ; ${mark}\n`)).note, undefined);
    }
    // A project of 64tass has no other assembler; one for the built-in assembler tells why 64tass did not help.
    const project = async (kind, source) => {
      fs.writeFileSync(path.join(dir, "main.asm"), source);
      fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({ name: "p", toolchain: { kind }, sources: ["main.asm"], entry: "main.asm", segments: [] }));
      return await inTool(() => buildProject(dir));
    };
    assert.match((await inTool(async () => { await project("64tass", `${lists}; DIES\n`); return assembleSource(`${lists}; DIES\n`, { fileName: path.join(dir, "main.asm") }); })).diagnostics[0].message, /^64tass could not run \(64tass: cannot load/);
    const texts = ({ ok, diagnostics }) => [ok, ...diagnostics.map(({ message }) => message)];
    assert.match(texts(await project("builtin", `${lists}; DIES\n`)).at(-1), /^64tass could not run \(64tass: cannot load libtass\.so\)/);
    assert.match(texts(await project("builtin", `v := [1]\n lda #1 ; LOW\n`)).at(-1), /^64tass accepts this source, but .*no start address/);
    assert.deepEqual(texts(await project("64tass", `${lists}; EMPTY\n`)).slice(0, 2), [false, "the source produces no bytes"]);
    assert.ok(texts(await project("64tass", `${lists}; WRAP\n`)).includes("Output passes $FFFF"));
    assert.ok(texts(await project("64tass", `; 64tass -I lib -T main.asm\n${lists}`)).includes("Not used of its options in the comment: -T, -I lib."));
  });
});

test("without 64tass the errors say that it would accept the source", async () => {
  await withTool(NOWHERE, async () => {
    const failed = await assembleSource("* = $c000\nv := [1]\n .byte v\n");
    assert.equal(failed.assembler, "builtin");
    assert.match(assemblyFailure(failed).message, /:= is not supported here.*\n.*written for 64tass, which was not found\. Install it, or set C64BRIDGE_TOOL_64TASS/s);
    assert.equal((await assembleSource("* = $c000\n lda speed\n")).note, undefined);
    const named = await assembleSource("; 64tass -a main.asm\n* = $c000\n nop\n");
    assert.deepEqual([named.ok, named.assembler, named.note], [true, "builtin", "The source names 64tass, which was not found: assembled with the built-in assembler, whose bytes can differ."]);
  });
});

test("a tool is also found where users install it when PATH does not name that directory", posix, async () => {
  await inDirectory({ ".local/bin/tool-of-test": "#!/bin/sh\n" }, async (home) => {
    const file = path.join(home, ".local", "bin", "tool-of-test");
    fs.chmodSync(file, 0o755);
    const saved = process.env.HOME;
    process.env.HOME = home;
    try { assert.equal(resolveLauncher({ name: "t", launcher: { kind: "executable", executable: "tool-of-test", env: "C64BRIDGE_TOOL_OF_TEST" } })?.path, file); }
    finally { process.env.HOME = saved; }
  });
});
