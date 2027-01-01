// A program that comes back as "ok" is the program that the author wrote: 64tass takes over only what the built-in assembler lacks,
// mistakes in the source stay errors or become warnings with their line, and a 64tass that was named but not used is said.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { namedTassOptions } from "../src/project/adapters/tassOptions.js";
import { buildProject } from "../src/project/build.js";
import { compileSource } from "../src/tools/compileSource.js";
import { buildForCheck } from "../src/tools/programReview.js";
import { assemblyFailure } from "../src/tools/programRunners.js";
import { assembleSource, doubts } from "../src/tools/sourceAssembly.js";
import { assembleWithDiagnostics } from "../src/tools/translation/assembler.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { knowledgeTest } from "./helpers/knowledge.mjs";

const real = { skip: Boolean(spawnSync("64tass", ["--version"]).error) };
const posix = process.platform === "win32" ? { skip: true } : {};
const NOWHERE = "/nonexistent/64tass";

async function inDirectory(files, use) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "assembler-choice-")));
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

/** Runs `use` with a shell script in place of 64tass. */
const withScript = (script, use) => inDirectory({ "64tass": `#!/bin/sh\n${script}\n` }, async (dir) => {
  fs.chmodSync(path.join(dir, "64tass"), 0o755);
  return await withTool(path.join(dir, "64tass"), () => use(dir));
});

const bytes = ({ prg }) => (prg ? Buffer.from(prg.subarray(2)).toString("hex") : undefined);
const said = ({ diagnostics }, severity) => diagnostics.filter((d) => d.severity === severity).map(({ line, message }) => `${line}: ${message}`);
const errorsOf = (result) => { assert.equal(result.ok, false, `ok with ${bytes(result)}: ${result.note}`); return said(result, "error"); };
const context = () => ({ client: { getAvailableBackends: () => ["vice"] }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} });
const project = (options, kind = "builtin") => JSON.stringify({ name: "p", toolchain: { kind, ...(options ? { options } : {}) }, sources: ["main.asm"], entry: "main.asm", segments: [] });

/** A source that the built-in assembler cannot read, with a mistake that 64tass takes for a label. */
const LISTS = "* = $c000\nv := [1]\n lda #1\n";

test("a misspelt instruction stays an error of the built-in assembler", real, async () => {
  for (const word of ["inxx", "clrc", "rts2", "iny2", "cli1", "clearscreen2"]) {
    const [first, ...others] = errorsOf(await assembleSource(`* = $c000\n lda #1\n sta $d020\n ${word}\n rts\n`));
    assert.match(first, new RegExp(`^4: Unknown instruction "${word}"`, "i"));
    assert.deepEqual(others, []);
  }
  const lint = await toolRegistry.invoke("c64_program", { op: "lint", source: "* = $c000\n lda #1\n inxx\n rts\n" }, context());
  assert.equal(lint.structuredContent.data.checked, false);
  assert.match(JSON.stringify(lint.structuredContent), /Unknown instruction/);
  // The author names 64tass, which makes a program without the instruction.
  assert.match(errorsOf(await assembleSource("; 64tass a.asm -o a.prg\n* = $c000\n inxx\n rts\n"))[0], /^3: Unknown instruction/);
});

test("instructions that only 64tass knows are no mistakes", real, async () => {
  const result = await assembleSource("* = $c000\nq shl\n bge q\n rts\n");
  assert.deepEqual([result.assembler, bytes(result)], ["64tass", "0ab0fd60"]);
});

test("a source that needs 64tass gets a warning for a name alone in a line that nothing refers to", real, async () => {
  const result = await assembleSource(`${LISTS} inxx\nclrc ; clear\nused\nnamed:\n jsr used\n rts\n`);
  assert.equal(result.ok, true);
  assert.deepEqual(said(result, "warning"), ["4: 2 names stand alone in a line and nothing refers to them: inxx (line 4), clrc (line 5). 64tass takes them for labels; if one is a misspelt instruction or a macro call without #, it is missing in the program. A colon behind a name silences this"]);
  const one = await assembleSource(`${LISTS} inxx\n rts\n`);
  assert.match(said(one, "warning")[0], /^4: "inxx" stands alone in a line and nothing refers to it\. 64tass takes it for a label; /);
  assert.deepEqual(said(await assembleSource(`* = $c000\nv := [1]\nstart\n rts\n .byte v\n`), "warning"), [], "the entry needs no reference");
  await inDirectory({ "main.asm": `${LISTS} inxx\n rts\n` }, async (dir) => {
    const file = path.join(dir, "main.asm");
    assert.match((await buildForCheck({ path: file })).note, /"inxx" stands alone/);
    assert.match((await compileSource(file, fs.readFileSync(file))).warnings.join("\n"), /main\.asm:4: "inxx" stands alone/);
    const lint = (await toolRegistry.invoke("c64_program", { op: "lint", path: file }, context())).structuredContent.data;
    assert.deepEqual([lint.clean, lint.findings.map(({ rule, line }) => [rule, line])], [false, [["assembly-warning", 4]]]);
    const unit = (await toolRegistry.invoke("c64_test", { op: "unit", path: file, entry: "$C000", cases: [{ in: {}, expect: { a: 1 } }] }, context())).structuredContent.data;
    assert.equal(unit.assembler.startsWith("Assembled with 64tass"), true, JSON.stringify(unit));
    assert.match(unit.warnings.join("\n"), /"inxx" stands alone/);
    for (const kind of ["builtin", "64tass"]) {
      fs.writeFileSync(path.join(dir, "c64project.json"), project(undefined, kind));
      const built = await buildProject(dir);
      assert.equal(built.ok, true);
      assert.match(said(built, "warning").join("\n"), /4: "inxx" stands alone/, kind);
    }
  });
});

test("output over other output and output beyond $FFFF stay errors", real, async () => {
  assert.match(errorsOf(await assembleSource("* = $c000\n lda #1\n sta $d020\n rts\n* = $c002\n .byte 1,2,3\n"))[0], /Overlapping output/);
  assert.match(errorsOf(await assembleSource("* = $fffe\n .byte 1,2,3,4\n"))[0], /\$FFFF/);
  const twice = errorsOf(await assembleSource(`${LISTS} sta $d020\n rts\n* = $c002\n .byte v, 2, 3\n`));
  assert.deepEqual(twice.length, 1);
  assert.match(twice[0], /^7: Output at \$C002-\$C004 was written twice: "\.byte v, 2, 3" replaced "sta \$d020" of line 4\. /);
  const patched = await assembleSource("* = $c000\nv := [1]\nt .byte 1, 2, 3\n* = $c001\n .byte v\n");
  assert.deepEqual([patched.ok, bytes(patched)], [true, "010103"]);
  assert.match(said(patched, "warning")[0], /^5: Output at \$C001-\$C001 was written twice/);
  assert.match(errorsOf(await assembleSource("* = $fffe\nv := [1]\n .byte v, 2, 3, 4\n"))[0], /^3: Output passes \$FFFF/);
});

test("the errors of the built-in assembler stand where the source uses nothing that it lacks", real, async () => {
  const several = errorsOf(await assembleSource("* = $c000\n inxx\n lda #1\n clrc\n nop\n nop\n jms far\nfar rts\n"));
  assert.deepEqual(several.map((text) => text.split(":")[0]), ["2", "4", "7"]);
  const names = errorsOf(await assembleSource("* = $c000\n ldaa #1\n inxx\n foo #2\n"));
  assert.deepEqual(names.map((text) => /"(\w+)"/.exec(text)[1]), ["LDAA", "INXX", "FOO"]);
});

const DEBUG = "; 64tass -D DEBUG=1 game.asm -o game.prg\n .weak\nDEBUG = 0\n .endweak\n* = $c000\n lda #DEBUG\n";

test("the answer says when the 64tass that the source names was not used", posix, async () => {
  const missing = await withTool(NOWHERE, () => assembleSource(DEBUG));
  assert.deepEqual([missing.ok, bytes(missing)], [true, "a900"]);
  assert.match(missing.note, /^The source names 64tass, which was not found: assembled with the built-in assembler, whose bytes can differ\./);
  await withScript('echo "64tass: unknown option -- map=x" >&2; exit 2', async () => {
    const old = await assembleSource(DEBUG);
    assert.deepEqual([old.ok, old.assembler], [true, "builtin"]);
    assert.match(old.note, /^The source names 64tass, which could not run \(64tass: unknown option -- map=x\): assembled with the built-in assembler/);
    const listed = await assembleSource(LISTS);
    assert.match(errorsOf(listed)[0], /^2: := is not supported here/);
    assert.match(listed.note, /^64tass could not run \(64tass: unknown option -- map=x\)/);
    assert.equal(errorsOf(await assembleSource("* = $c000\n ldaa #1\n inxx\n foo #2\n")).length, 3);
    await inDirectory({ "main.asm": LISTS, "c64project.json": project(undefined, "64tass") }, async (dir) => {
      assert.match(errorsOf(await assembleSource(LISTS, { fileName: path.join(dir, "main.asm") }))[0], /64tass could not run \(64tass: unknown option/);
    });
  });
  await withScript("kill -9 $$", async () => assert.match((await assembleSource(DEBUG)).note, /could not run \(it ended with SIGKILL\)/));
  await withScript('for last; do :; done; echo "$last:6:2: error: sprites must begin at a page"; exit 1', async () => {
    const refused = await assembleSource(DEBUG);
    assert.deepEqual([errorsOf(refused), refused.note], [["6: sprites must begin at a page"], "The errors are those of 64tass."]);
  });
});

test("the named options that change the program are used", real, async () => {
  assert.equal(bytes(await assembleSource(DEBUG)), "a901");
  const quoted = DEBUG.replace("DEBUG=1", '"DEBUG=1"');
  assert.equal(bytes(await assembleSource(quoted)), "a901");
  await inDirectory({ "lib/x.inc": " .byte 7\n", "main.asm": '; 64tass -I lib main.asm\n* = $c000\n .include "x.inc"\n' }, async (dir) => {
    const file = path.join(dir, "main.asm");
    const text = fs.readFileSync(file, "utf8");
    assert.equal(bytes(await assembleSource(text, { fileName: file })), "07");
    const outside = await assembleSource(text.replace("-I lib", "-I /etc").replace("x.inc", "hostname"), { fileName: file });
    assert.match(errorsOf(outside)[0], /outside the allowed directories/);
  });
  const odd = await assembleSource("; 64tass -T -b -D MUSIC=(1+2) a.asm -o a.prg\n* = $c000\nv := [1]\n .byte v\n");
  assert.match(odd.note, /^Assembled with 64tass\. Not used of its options in the comment: -T, -b, -D MUSIC=\(1\+2\)\.$/);
  // Also when the built-in assembler gives the same bytes.
  assert.match((await assembleSource("; 64tass -b a.asm\n* = $c000\n rts\n")).note, /Not used of its options in the comment: -b\./);
  // The call of the author fails, so this one does not succeed with other options.
  assert.match(errorsOf(await assembleSource("; 64tass a.asm\n* = $c000\nv := 1\nName nop\nname nop\n"))[0], /duplicate definition/);
  assert.match(errorsOf(await assembleSource("; 64tass a.asm\n* = $c000\nv := 1\ns nop\n .fill 200, v\n bne s\n"))[0], /branch too far/);
});

test("the options end with the command", () => {
  const cases = [
    ["; 64tass game.asm -o game.prg && x64sc -autostart game.prg", {}], ["; 64tass game.asm -o game.prg && c1541 -attach d.d64 -write game.prg", {}],
    ["; 64tass -a game.asm > log -i", { ascii: true }], ["; 64tass -a game.asm; x64sc -Ci", { ascii: true }], ["; 64tass -a game.asm | tee -i", { ascii: true }],
    ["; 64tass -autostart game.asm", { unused: ["-autostart"] }], ["; written for 64tass - lower case text", undefined], ["; Syntax: 64tass\n- dex", undefined],
    ["; 64tass -Wall -q -l a.lbl -L a.lst --vice-labels --cbm-prg --map=m a.asm", {}],
    ["; 64tass -I lib -I 'my lib' -D \"A=1\" a.asm", { search: ["lib", "my lib"], defines: { A: "1" } }],
    ["; 64tass --flat -DX a.asm", { unused: ["--flat", "-D X"] }],
  ];
  for (const [text, options] of cases) assert.deepEqual(namedTassOptions(text), options, text);
});

test("a bit operator beside a comparison is read as in 64tass in a check, and is a warning elsewhere", async () => {
  await withTool(NOWHERE, async () => {
    const check = '* = $c010\n .cerror * & $ff != 0, "sprites must begin at a page"\n rts\n';
    assert.match(errorsOf(await assembleSource(check))[0], /^2: \.cerror: sprites must begin at a page/);
    assert.equal((await assembleSource(check.replace("$c010", "$c100"))).ok, true);
    assert.equal((await assembleSource('* = $c010\n .cerror $10 | $01 != $11, "x"\n rts\n')).ok, true);
    const flags = await assembleSource("FLAGS = 6\n* = $c000\n .if FLAGS & 4 == 4\n inc $d020\n .fi\n rts\n");
    assert.match(said(flags, "warning").join("\n"), /^3: assemblers read "FLAGS & 4 == 4" differently: here == comes before &, in 64tass & comes before ==\. Write parentheses/);
    for (const clear of ["(FLAGS & 4) == 4", "FLAGS & (4 == 4)", "FLAGS == 4", "FLAGS & 4"]) {
      assert.deepEqual(said(await assembleSource(`FLAGS = 6\n* = $c000\n .if ${clear}\n .fi\n rts\n`), "warning"), [], clear);
    }
    assert.deepEqual(said(await assembleSource("* = $c000\nt nop\n lda #<t\n ldx #>t & 1\n .byte <t, >t | 1\n rts\n"), "warning"), []);
  });
});

test("the checks of a source with a bit operator agree with 64tass", real, async () => {
  for (const condition of ["* & $ff != 0", "$10 | $01 == $11", "$11 ^ $01 < $11", "1 == 1 & 0", "3 & 1 << 1 == 2", "2 > 1 | 4 & 4", "(1 | 2) == 3 & 1"]) {
    const source = `* = $c010\n rts\n .cerror ${condition}, "x"\n`;
    await inDirectory({ "a.asm": source }, async (dir) => {
      const { status } = spawnSync("64tass", ["-q", "-o", path.join(dir, "o"), path.join(dir, "a.asm")]);
      assert.equal(assembleWithDiagnostics(source).ok, status === 0, condition);
    });
  }
});

test("(+) behind an instruction keeps the parentheses of the addressing mode", real, async () => {
  const source = "* = $c000\n jmp (+)\n .word (+)\n+ .word $c000\n lda #<(+)\n+ rts\n";
  await inDirectory({ "a.asm": source }, async (dir) => {
    spawnSync("64tass", ["-q", "-o", path.join(dir, "o"), path.join(dir, "a.asm")]);
    assert.equal(bytes({ prg: assembleWithDiagnostics(source).prg }), fs.readFileSync(path.join(dir, "o")).subarray(2).toString("hex"));
  });
  const indirect = assembleWithDiagnostics("* = $20\n- .word 0\n lda (-),y\n");
  assert.equal(bytes(indirect), "0000b120");
});

test("a project for the built-in assembler keeps its start address and its texts when 64tass takes over", real, async () => {
  const build = (source, options) => inDirectory({ "main.asm": source, "c64project.json": project(options) }, async (dir) => {
    const result = await buildProject(dir);
    const lines = result.ok ? (await buildForCheck({ path: dir })).lines : undefined;
    return { ...result, lines, ...(result.prgPath ? { prg: fs.readFileSync(result.prgPath) } : {}) };
  });
  const noStart = await build("x := 1\nx := 2\n lda #x\n", { loadAddress: 4096 });
  assert.match(errorsOf(noStart).at(-1), /sets no start address; begin with \* = \$1000/);
  assert.match(errorsOf(await build("x := 1\nx := 2\n lda #x\n")).at(-1), /sets no start address; begin with \* = \$0801/);
  const text = await build('* = $1000\nx := 1\nStart .text "hello"\n jmp start\n');
  assert.equal(bytes(text), "48454c4c4f4c0010");
  assert.equal(text.lines.get(0x1005), "4");
  assert.match(said(text, "warning").at(-1), /^2: Built with 64tass -a, because the built-in assembler lacks := .*\. To keep it, set toolchain to \{"kind":"64tass","options":\{"caseSensitive":false,"ascii":true\}\}/);
});

test("run_and_check names the warnings of a project build, but not a label alone at the start of the program", real, async () => {
  const source = "* = $0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,0,0,0\nstart\nspeed := 1\nspeed := 2\n lda #speed\nclrc\n rts\n";
  await inDirectory({ "main.asm": source, "c64project.json": project({}) }, async (dir) => {
    const { note } = await buildForCheck({ path: dir });
    assert.match(note, /^main\.asm:7: "clrc" stands alone in a line and nothing refers to it\..* main\.asm:4: Built with 64tass/);
    assert.doesNotMatch(note, /start/);
  });
});

/** Removes the names that the scan of a source passed as text must not leave to 64tass. */
test("an include of a source passed as text cannot name a file outside through the search directory", real, async () => {
  await inDirectory({ "outer/etcx/secret": "TOPSECRET-LINE", "outer/work/sub/s.inc": 't = binary("../etcx/secret")\n .error t[:14]\n', "outer/work/lib/ok.inc": " .byte 7\n" }, async (dir) => {
    const saved = { cwd: process.cwd(), tmp: process.env.TMPDIR, dirs: process.env.C64BRIDGE_ALLOWED_DIRS };
    const work = path.join(dir, "outer", "work");
    fs.mkdirSync(path.join(work, "tmp"));
    process.env.TMPDIR = path.join(work, "tmp");
    delete process.env.C64BRIDGE_ALLOWED_DIRS;
    process.chdir(work);
    try {
      const named = "* = $c000\nv := [1]\n .byte v\n";
      const leaked = await assembleSource(`${named} .include "sub/s.inc"\n`);
      assert.equal(/544f50|TOPSECRET/i.test(JSON.stringify(leaked)), false, JSON.stringify(leaked.diagnostics));
      assert.match(errorsOf(leaked)[0], /outside the allowed directories/);
      const option = await assembleSource(`; 64tass -I lib/x a.asm\n${named} .include "../../../etcx/secret"\n`);
      assert.match(errorsOf(option)[0], /outside the allowed directories/);
      const twoSteps = await assembleSource(`; 64tass -I lib a.asm\n${named} .include "ok.inc"\n`);
      assert.equal(bytes(twoSteps), "0107");
      // A file that is not found leaves the scan without its text, so only the last error may be shown.
      fs.writeFileSync(path.join(work, "sub", "s.inc"), ' .include "missing.inc"\n .error "seen"\n');
      const missing = errorsOf(await assembleSource(`${named} .include "sub/s.inc"\n`));
      assert.equal(missing.length, 1);
    } finally {
      process.chdir(saved.cwd);
      if (saved.tmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved.tmp;
      if (saved.dirs !== undefined) process.env.C64BRIDGE_ALLOWED_DIRS = saved.dirs;
    }
  });
});

test("an endless loop ends after a few seconds, and the answer names it", real, async () => {
  const begin = performance.now();
  const errors = errorsOf(await assembleSource("* = $c000\nx := 0\n lda #1\n .while true\n .next\n rts\n"));
  assert.ok(performance.now() - begin < 20_000);
  assert.match(errors[0], /^[45]: 64tass was stopped after \d+ seconds here: does this loop end\?/);
});

test("a cancelled call ends 64tass at once", real, async () => {
  const control = new AbortController();
  await inDirectory({ "main.asm": "* = $c000\nx := 0\n .while true\n .next\n" }, async (dir) => {
    const file = path.join(dir, "main.asm");
    setTimeout(() => control.abort(), 200);
    const begin = performance.now();
    await assert.rejects(() => compileSource(file, fs.readFileSync(file), control.signal));
    assert.ok(performance.now() - begin < 4_000);
  });
});

test("a source without output is an error", async () => {
  for (const source of ["* = $c000\nbuf .byte ?\n", "* = $c000\n"]) {
    const result = await withTool(NOWHERE, () => assembleSource(source));
    assert.match(errorsOf(result)[0], /the source produces no bytes/, source);
    assert.match(assemblyFailure(result).message, /no bytes/);
  }
  for (const kind of real.skip ? ["builtin"] : ["builtin", "64tass"]) {
    await inDirectory({ "main.asm": "* = $c000\nbuf .byte ?\n", "c64project.json": project(undefined, kind) }, async (dir) => {
      assert.match(errorsOf(await buildProject(dir))[0], /the source produces no bytes/, kind);
      await assert.rejects(() => compileSource(path.join(dir, "main.asm"), fs.readFileSync(path.join(dir, "main.asm"))), /produces no bytes/);
    });
  }
});

test("messages name the source that the caller knows, and odd names are files", real, async () => {
  const text = await assembleSource('* = $c000\nv := [1]\nx = "a"\n .include x\n');
  assert.match(errorsOf(text)[0], /\(input\):4/);
  assert.equal(/source\.asm/.test(JSON.stringify(text)), false);
  const label = errorsOf(await assembleSource("* = $c000\nv := [1]\nbinary .byte v\n lda binary\n .byte ]\n .byte )\n"));
  assert.deepEqual(label, ["5: an expression is expected (lines 5, 6)"]);
  await inDirectory({ "-o.asm": LISTS, "@x.asm": LISTS }, async (dir) => {
    for (const name of ["-o.asm", "@x.asm"]) assert.equal(bytes(await assembleSource(LISTS, { fileName: path.join(dir, name) })), "a901", name);
  });
});

test("a label that nothing refers to is no doubt about a source for the built-in assembler", async () => {
  const of = async (source) => doubts(await assembleSource(source)).map(({ line }) => line);
  assert.deepEqual(await of("* = $c000\nstart sei\n rts\n"), []);
  assert.deepEqual(await of("* = $c000\nF = 7\n .if F & 4 == 4\n nop\n .endif\n rts\n"), [3]);
});

knowledgeTest(["TOOL-738b"], "a name alone in a line that nothing refers to is an unknown instruction", async () => {
  assert.deepEqual(said(await assembleSource("* = $c000\n lda #1\nrts2\n"), "error").map((text) => text.slice(0, 29)), ['3: Unknown instruction "rts2"']);
  assert.equal((await assembleSource("* = $c000\nstart\n rts\n")).ok, true);
  assert.match(said(await assembleSource("* = $c000\ninz\n"), "error")[0], /^2: Unknown instruction "inz"/);
  assert.equal((await assembleSource("* = $c000\n lda #1\nrts2:\n rts\n")).ok, true);
  assert.equal((await assembleSource("* = $c000\n lda #1\nrts2\n jmp rts2\n")).ok, true);
});
