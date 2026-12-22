// One way from a BASIC or assembly source to a PRG on this host and onto a disk: c64_disk build_image. An operation that
// needs machine code refuses a source and names that way.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readDirectory, readDiskFile } from "../src/disk/cbmDisk.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { assemblyToPrg } from "../src/tools/translation/assembler.js";
import { basicToPrg } from "../src/tools/translation/basicTokenizer.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const BASIC = "10 PRINT \"MENU\"\n20 GOTO 10\n";
const ASM = "* = $c000\nstart: inc $d020\n .include \"rest.inc\"\n";
const REST = " jmp start\n";

function files(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "source-to-prg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (name, content) => { const file = path.join(dir, name); if (content !== undefined) fs.writeFileSync(file, content); return file; };
  at("rest.inc", REST);
  return at;
}
const asmPrg = Buffer.from(assemblyToPrg(ASM.replace(" .include \"rest.inc\"\n", REST)));

/** The data of a call, or its error text. */
async function call(client, id, tool, args) {
  let result;
  try { result = await toolRegistry.invoke(tool, args, context(client, id)); } catch (error) { return error.message; }
  return result.isError ? result.content[0].text : result.structuredContent.data;
}

test("[A:TOOL-973b] build_image stores a BASIC or assembly source as the PRG that it compiles to, and as text with type seq", async (t) => {
  const at = files(t);
  const [bas, asm] = [at("menu.bas", BASIC), at("pack.asm", ASM)];
  await withMocks("vice", async (client) => {
    const run = (args) => call(client, "vice", "c64_disk", { op: "build_image", overwrite: true, ...args });
    const built = await run({ path: at("x.d64"), files: [{ path: bas }, { path: asm }, { path: asm, name: "SOURCE", type: "seq" }, { path: at("rest.inc") }] });
    assert.deepEqual(built.directory, ['1 "MENU" PRG', '1 "PACK" PRG', '1 "SOURCE" SEQ', '1 "REST" SEQ'], JSON.stringify(built));
    assert.deepEqual(built.start, { PACK: 'LOAD"PACK",8,1 then SYS 49152' });
    const image = fs.readFileSync(at("x.d64"));
    const bytes = (name) => readDiskFile(image, "x.d64", name).bytes;
    assert.ok(bytes("MENU").equals(basicToPrg(BASIC)));
    assert.ok(bytes("PACK").equals(asmPrg));
    assert.equal(bytes("SOURCE").toString(), ASM);

    // A file with the name of a source that is a PRG already, as SAVE of an emulator writes it, is kept.
    await run({ path: at("y.d64"), files: [{ path: at("saved.bas", basicToPrg(BASIC)) }] });
    const kept = fs.readFileSync(at("y.d64"));
    assert.equal(readDirectory(kept, "y.d64").files[0].type, "PRG");
    assert.ok(readDiskFile(kept, "y.d64", "SAVED").bytes.equals(basicToPrg(BASIC)));
  });
});

test("[A:TOOL-973b] build_image with a path that ends in .prg writes one source as a PRG file", async (t) => {
  const at = files(t);
  const asm = at("pack.asm", ASM);
  await withMocks("vice", async (client) => {
    const run = (args) => call(client, "vice", "c64_disk", { op: "build_image", ...args });
    assert.deepEqual(await run({ path: at("menu.prg"), files: [{ path: at("menu.bas", BASIC) }] }), { path: at("menu.prg"), load: "$0801-$0818" });
    assert.ok(fs.readFileSync(at("menu.prg")).equals(basicToPrg(BASIC)));
    assert.deepEqual(await run({ path: at("pack.prg"), files: [{ path: asm }] }), { path: at("pack.prg"), load: "$C000-$C005", entry: "$C000" });
    assert.ok(fs.readFileSync(at("pack.prg")).equals(asmPrg));
    assert.match(await run({ path: at("pack.prg"), files: [{ path: asm }] }), /exists; pass overwrite: true/);
    for (const list of [[], [{ path: asm }, { path: asm }], [{ path: at("menu.prg") }], [{ path: asm, name: "X" }], [{ path: at("rest.inc") }]]) {
      assert.match(await run({ path: at("z.prg"), files: list }), /one BASIC or assembly source/, JSON.stringify(list));
    }
    assert.equal(fs.existsSync(at("z.prg")), false);
  });
});

test("build_image assembles a cartridge source, reports the errors of a source, and passes on its warnings", async (t) => {
  const at = files(t);
  await withMocks("vice", async (client) => {
    const run = (name, content, out = "x.d64") => call(client, "vice", "c64_disk", { op: "build_image", overwrite: true, path: at(out), files: [{ path: at(name, content) }] });
    const cart = await run("cart.asm", "* = $8000\n .word start,start\n .byte $c3,$c2,$cd,$38,$30\nstart: jmp start\n", "cart.crt");
    assert.deepEqual([cart.type, cart.banks, cart.warning], ["8 KB", 1, undefined], JSON.stringify(cart));
    assert.match(await run("menu.bas", BASIC, "cart.crt"), /menu\.bas is assembled for \$0801, but its bank appears at \$8000/);
    assert.match(await run("cart.txt", "just some notes, no ROM at all\n", "cart.crt"), /source text, not a ROM/);
    assert.match(await run("bad.asm", " lda #300\n frob\n"), /Assembly failed with 2 errors:\n.*bad\.asm:1: .*\n.*bad\.asm:2: /);
    assert.match(await run("bad.bas", "PRINT 1\n"), /bad\.bas: Expected a line number at the start of line 1/);
    assert.match(await run("empty.bas", ""), /is empty/);
    const mixed = await run("mixed.bas", "10 PRINT \"Hello\"\n20 PRINT 1\n20 PRINT 2\n");
    assert.match(mixed.warnings.join("\n"), /mixed\.bas: .*20 appear more than once.*\n?.*letters in both cases/s);
    const late = await run("late.asm", "* = $c000\n lda late\n rts\nlate = $fb\n");
    assert.match(late.warnings.join("\n"), /late\.asm:2: .*zero page/);
  });
});

test("a source is refused where a PRG is expected, before the machine is touched, and the refusal names the way to a PRG", async (t) => {
  const at = files(t);
  const refusals = [
    [at("menu.bas", BASIC), /source text, not a PRG\. .*upload_run_basic with this path.*c64_disk build_image/],
    [at("pack.asm", ASM), /source text, not a PRG\. .*upload_run_asm with this path.*c64_disk build_image/],
    [at("umlaut.s", "; Größe\n rts\n"), /upload_run_asm/],
    [at("game.c", "int main(void) { return 0; }\n"), /source text, not a PRG\. Build it with c64_project\./],
    [at("listing.txt", BASIC), /upload_run_basic/],
    [at("notes.prg", "start: inc $d020\n jmp start ; a comment\n"), /upload_run_asm/],
  ];
  const calls = (file) => [
    ["c64_program", { op: "run_prg", path: file, location: "host" }], ["c64_program", { op: "load_prg", path: file, location: "host" }],
    ["c64_test", { op: "run_scenario", program: { prgPath: file }, frameClock: { rasterLine: 251 }, maxFrames: 10, timeline: [{ frame: 1, assert: [{ frameHash: "0".repeat(64) }] }] }],
    ["c64_test", { op: "unit", prgPath: file, entry: "$C000", cases: [{}] }],
  ];
  await withMocks("vice", async (client, vice) => {
    await client.readMemoryRaw(0x0400, 1);
    const sent = vice.commands.length;
    for (const [file, message] of refusals) {
      for (const [tool, args] of calls(file)) assert.match(String(await call(client, "vice", tool, args)), message, `${args.op} ${path.basename(file)}`);
    }
    assert.equal(vice.commands.length, sent, "no command reached VICE");
    // Machine code at $2020, and a tokenized program with the name of a source.
    for (const [name, bytes] of [["code.prg", [0x20, 0x20, 0xa9, 0x00, 0x60]], ["short.prg", [0x41, 0x42, 0x60]], ["saved.bas", [...basicToPrg(BASIC)]]]) {
      assert.equal((await call(client, "vice", "c64_program", { op: "load_prg", path: at(name, Buffer.from(bytes)) })).format, "prg", name);
    }
  });
  await withMocks("c64u", async (client, _vice, c64u) => {
    const { runCount, loadCount } = c64u.state;
    for (const [tool, args] of calls(refusals[0][0]).slice(0, 2)) assert.match(String(await call(client, "c64u", tool, args)), refusals[0][1]);
    assert.deepEqual([c64u.state.runCount, c64u.state.loadCount], [runCount, loadCount]);
  });
});
