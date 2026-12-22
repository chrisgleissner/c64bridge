// 64tass reads its input files itself, so the server has to know every one of them: the text of the sources is checked before
// 64tass starts, and the list of files that 64tass reports is checked before its result is used.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildProject } from "../src/project/build.js";
import { checkTassInputs, dependenciesOf } from "../src/project/adapters/tass64.js";

const HAVE_64TASS = !spawnSync("64tass", ["--version"]).error;

/** A 64tass project beside a file that it may not read. */
async function inProject(source, use) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tass-inputs-")));
  const dir = path.join(parent, "project");
  const secret = path.join(parent, "secret.bin");
  fs.mkdirSync(dir);
  fs.writeFileSync(secret, "SECRET");
  fs.writeFileSync(path.join(dir, "inside.bin"), "INSIDE");
  fs.writeFileSync(path.join(dir, "main.asm"), `* = $1000\n${source.replaceAll("SECRET", secret)}\n`);
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({ name: "p", toolchain: { kind: "64tass" }, sources: ["main.asm"], entry: "main.asm", segments: [] }));
  try { return await use(dir); } finally { fs.rmSync(parent, { recursive: true, force: true }); }
}

test("every spelling that makes 64tass read a file is checked before it starts", async () => {
  const check = (source) => inProject(source, (dir) => checkTassInputs({ projectDir: fs.realpathSync(dir), entry: "main.asm" }));
  for (const line of ['+ .binary "SECRET"', 'x = binary("SECRET")', ' .text binary("SECRET", 2)', 'a b .include "SECRET"', '\t.byte 1 \\\n , 2\nx\t:= BINARY ( "SECRET" )', ' .bin\\\nary "SECRET"']) {
    await assert.rejects(check(line), /main\.asm:\d+: .*secret\.bin is outside the project directory/, line);
  }
  await assert.rejects(check("n = \"a\"\nx = binary(n)"), /main\.asm:3: binary\(\) must name its file with a plain string literal/);
  // A name that only looks like the directive, a comment and a text do not read anything.
  await check('x = binary("inside.bin")\nbinary_length = 3\n; .binary "SECRET"\n .text ".binary SECRET"\n .word music.binary');
});

test("the file list of 64tass is read with its escapes", () => {
  assert.deepEqual(dependenciesOf("out.prg: main.asm sp\\ ace/a\\ \\#b$$c.inc \\\n /x/y.bin\n"), ["main.asm", "sp ace/a #b$c.inc", "/x/y.bin"]);
  assert.deepEqual(dependenciesOf(""), []);
});

test("a file that only 64tass can name is refused after the run, and nothing of it is returned", { skip: !HAVE_64TASS }, async () => {
  for (const source of ['q .macro\n .\\1 "SECRET"\n .endm\n #q binary', 'q .macro\n .\\1 "SECRET"\n .endm\n #q include']) {
    await inProject(source, async (dir) => {
      await assert.rejects(buildProject(dir), (error) => /secret\.bin is outside the project directory/.test(error.message) && !/SECRET\b/.test(error.message));
      assert.deepEqual(fs.readdirSync(path.join(dir, "build")), []);
    });
  }
  await inProject('x = binary("inside.bin")\n .text x', async (dir) => {
    const result = await buildProject(dir);
    assert.equal(fs.readFileSync(result.prgPath).subarray(2).toString(), "INSIDE");
  });
});

test("the errors of a run that stopped early are listed, but not what a hidden name may have read", { skip: !HAVE_64TASS }, async () => {
  const errors = async (source) => await inProject(source, async (dir) => {
    const result = await buildProject(dir);
    return { lines: result.diagnostics.filter(({ severity }) => severity === "error").map(({ line }) => line), all: JSON.stringify(result) };
  });
  assert.deepEqual((await errors(" lda\t(\n nop\n .byte ]\n jmp nowhere")).lines, [2, 4, 5]);
  for (const source of ['b = binary\n .error b("SECRET")\n .byte ]\n .byte )', 'q .macro\n .error \\1("SECRET")\n .endm\n #q binary\n .byte ]', 'q .macro\n .\\1 "SECRET"\n .endm\n #q include\n .byte ]\n lda (']) {
    let all = "";
    try { all = (await errors(source)).all; } catch (error) { all = error.message; }
    assert.equal(/SECRET\b/.test(all), false, all);
  }
});
