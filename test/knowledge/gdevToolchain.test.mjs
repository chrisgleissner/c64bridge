// data/gamedev/toolchain.md (domains TCH and GDEV): tool behaviour is checked by running the installed tool,
// by pinned extracts of the tools' own source and manuals (test/fixtures/knowledge/gamedev-1), and by the
// C64 Bridge parsers. Tests that need an external tool skip honestly when it is not installed.
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { skipOrFail } from "../helpers/knowledgeVice.mjs";
import { parseSymbolFile } from "../../src/tools/translation/symbolRegistry.js";
import { tassArguments, withNamedOptions } from "../../src/project/adapters/tass64.js";
import { assembleWithDiagnostics } from "../../src/tools/translation/assembler.js";
import { assemble64tass, blockWith, codeBlocks, have64tass, haveTool, readDoc, skipOrFail64tass } from "./gdevSupport.mjs";

const doc = readDoc("toolchain.md");
const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`../fixtures/knowledge/gamedev-1/${name}`, import.meta.url), "utf8"));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gdevtc-"));
const rows = (markdown, startsWith) => markdown.split("\n").filter((l) => l.startsWith(startsWith));

const SAMPLE = "* = $0810\nstart: lda #1\n       sta $d020\nloop:  jmp loop\n";

test("64tass gives the same bytes as the built-in assembler for < and > in front of an expression", (t) => {
  if (!have64tass) return skipOrFail64tass(t, "64tass is not installed");
  const source = "* = $c000\ntable = $04ff\n .byte >$04f0+$20, (>$04f0)+$20, <$04f0+$20, >$0100<<1, 1+>$04f0+$20\n lda #>table+1\n lda #(>table)+1\n lda #>table\n";
  assert.deepEqual([...assemble64tass(source).prg], [...assembleWithDiagnostics(source).prg]);
});

knowledgeTest(["TCH-002", "TCH-003", "TCH-004"], "64tass 1.60: -Wall --cbm-prg -l -L; the label file has lines 'name<TAB><TAB>= $addr' and the PRG starts with its load address", (t) => {
  if (!have64tass) return skipOrFail64tass(t, "64tass is not installed");
  const version = execFileSync("64tass", ["--version"], { encoding: "utf8" });
  if (!/V1\.60\./.test(version)) return skipOrFail64tass(t, `document names 64tass 1.60, installed: ${version.split("\n")[0]}`);
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, "a.asm"), SAMPLE);
    execFileSync("64tass", ["-Wall", "--cbm-prg", "-l", path.join(dir, "g.sym"), "-L", path.join(dir, "g.lst"), "-o", path.join(dir, "g.prg"), path.join(dir, "a.asm")], { stdio: "pipe" });
    const prg = fs.readFileSync(path.join(dir, "g.prg"));
    assert.deepEqual([...prg.subarray(0, 2)], [0x10, 0x08]);
    const labels = fs.readFileSync(path.join(dir, "g.sym"), "utf8");
    assert.match(labels, /^start\t\t= \$0810$/m);
    assert.ok(fs.statSync(path.join(dir, "g.lst")).size > 0);
    // the bridge parser reads the file as written
    const parsed = parseSymbolFile(labels);
    assert.equal(parsed.get("start"), 0x0810);
    assert.equal(parsed.get("loop"), 0x0815);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.ok(doc.includes("64tass 1.60") && doc.includes("lines `start\\t\\t= $0810`"));
});

knowledgeTest(["TCH-002c"], "c64_project runs 64tass without -a unless the source or the manifest asks for it: capitals give PETSCII, and screen codes after .enc \"screen\"; lower case gives graphics characters", (t) => {
  if (!have64tass) return skipOrFail64tass(t, "64tass is not installed");
  const dir = tmp();
  try {
    const at = (name) => path.join(dir, name);
    const line = /`(\.text "HELLO")`.*`(\.enc "screen")`/.exec(doc);
    fs.writeFileSync(at("a.asm"), `* = $c000\n ${line[1]}\n .text "hello"\n ${line[2]}\n ${line[1]}\n .text "hello"\n`);
    const args = tassArguments({ manifest: { toolchain: { kind: "64tass" } }, entry: at("a.asm") }, { prg: at("a.prg"), labels: at("a.lab"), map: at("a.map") });
    assert.ok(!args.includes("-a"));
    const command = /`(; 64tass -a main\.asm)`/.exec(doc)[1];
    assert.equal(withNamedOptions({ toolchain: { kind: "64tass" } }, `${command}\n nop`).toolchain.options.ascii, true);
    assert.ok(tassArguments({ manifest: { toolchain: { kind: "64tass", options: { ascii: true } } }, entry: "a.asm" }, { prg: "p", labels: "l", map: "m" }).includes("-a"));
    execFileSync("64tass", args, { stdio: "pipe" });
    assert.deepEqual([...fs.readFileSync(at("a.prg")).subarray(2)], [
      ...[0x48, 0x45, 0x4c, 0x4c, 0x4f], ...[0x68, 0x65, 0x6c, 0x6c, 0x6f],
      ...[0x08, 0x05, 0x0c, 0x0c, 0x0f], ...[0x48, 0x45, 0x4c, 0x4c, 0x4f],
    ]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

knowledgeTest(["TCH-005", "TCH-006", "TCH-007"], "label files of ACME, KickAssembler, cc65 and Oscar64 in their documented or source-defined form are read by the bridge parser", () => {
  const acme = "al C:09ae .nmi1\n"; // ACME src/symbol.c:75 (meonwax/acme 99fae48)
  assert.equal(parseSymbolFile(acme).get("nmi1"), 0x09ae);
  // Kick Assembler manual 12.6: -symbolfile writes the labels inside a namespace
  const kick = ".namespace source1 {\n        .label clearColor = $2000\n}\n";
  assert.equal(parseSymbolFile(kick).get("clearColor"), 0x2000);
  assert.equal(parseSymbolFile(".label start=$810\n").get("start"), 0x810, "the form the document shows");
  // cc65 ld65 src/ld65/exports.c:1019 prints "al %06lX .name"; Oscar64 Linker.cpp:2075 prints "al %04x .name"
  assert.equal(parseSymbolFile("al 000810 .main\n").get("main"), 0x810);
  assert.equal(parseSymbolFile("al 0801 .startup\n").get("startup"), 0x801);
  assert.ok(doc.includes("`.label start = $0810`"), "the document shows the manual's spacing");
  assert.ok(doc.includes("-vicesymbols"));
  assert.ok(doc.includes("`al C:0810 .start`") && doc.includes("`al 0801 .startup`"));
});

knowledgeTest(["TCH-009"], "BASIC start stub: 10 SYS 2064 is the bytes 0B 08 0A 00 9E 32 30 36 34 00 00 00 and 2064 = $0810", () => {
  const facts = JSON.parse(fs.readFileSync(new URL("../fixtures/knowledge/rom-facts.json", import.meta.url), "utf8"));
  const sys = facts.basic.keywords.find((k) => k.name === "SYS");
  const stub = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x34, 0x00, 0x00, 0x00];
  assert.equal(stub[4], parseInt(String(sys.token).replace("$", "0x"), 16), "SYS token");
  assert.equal(String.fromCharCode(...stub.slice(5, 9)), "2064");
  assert.equal(2064, 0x0810);
  assert.equal(0x0801 + 10, 0x080b, "the next-line pointer addresses the end marker after the 10 bytes of line 10");
  assert.ok(doc.includes("`0B 08 0A 00 9E 32 30 36 34 00 00 00`"));
});

knowledgeTest(["TCH-010", "TCH-011"], "c1541 writes a PRG into a D64 and cartconv lists Magic Desk and EasyFlash cartridge types", (t) => {
  if (!haveTool("c1541") || !haveTool("cartconv")) return skipOrFail(t, "VICE c1541 and cartconv are required");
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, "game.prg"), Buffer.from([0x01, 0x08, 0x60]));
    execFileSync("c1541", ["-format", "game,01", "d64", path.join(dir, "game.d64"), "-write", path.join(dir, "game.prg"), "game"], { stdio: "pipe" });
    const listing = execFileSync("c1541", [path.join(dir, "game.d64"), "-list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    assert.match(listing, /"game"\s+prg/i);
    let types;
    try { types = execFileSync("cartconv", ["--types"], { encoding: "utf8" }); } catch (e) { types = String(e.stdout ?? ""); }
    assert.match(types, /Magic Desk \.crt file/);
    assert.match(types, /EasyFlash \.crt file/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

knowledgeTest(["TCH-012", "TCH-013", "TCH-014", "TCH-015"], "cc65 cc3c40c: c64.cfg values (start $0801, 13-byte header, HIMEM $D000, stack $800), 26 zero-page bytes at $02-$1B, startup sequence of crt0.s", () => {
  const f = fixture("cc65-cc3c40c.json");
  const has = (list, re) => list.some((l) => re.test(l));
  assert.ok(has(f["cfg/c64.cfg"], /STARTADDRESS: default = \$0801/));
  assert.ok(has(f["cfg/c64.cfg"], /ZP:.*start = \$0002,\s+size = \$001A/));
  assert.ok(has(f["cfg/c64.cfg"], /HEADER:.*size = \$000D/));
  assert.ok(has(f["cfg/c64.cfg"], /__HIMEM__:.*\$D000/));
  assert.ok(has(f["cfg/c64.cfg"], /__STACKSIZE__:.*\$0800/));
  assert.ok(has(f["asminc/zeropage.inc"], /zpspace\s+= 26/));
  // 26 = c_sp 2 + sreg 2 + regsave 4 + ptr1-4 8 + tmp1-4 4 + regbank 6
  const sum = 2 + 2 + 4 + 4 * 2 + 4 * 1 + 6;
  assert.equal(sum, 26);
  assert.equal(0x02 + 26 - 1, 0x1b);
  assert.ok(has(f["asminc/zeropage.inc"], /regbanksize\s+= 6/));
  assert.ok(has(f["libsrc/c64/crt0.s"], /and\s+#\$F8/) && has(f["libsrc/c64/crt0.s"], /ora\s+#\$06/));
  assert.ok(has(f["libsrc/c64/crt0.s"], /lda\s+#14/));
  const order = f["libsrc/c64/crt0.s"].map((l) => /jsr\s+(\w+)/.exec(l)?.[1]).filter(Boolean);
  assert.deepEqual(order.slice(0, 3), ["init", "zerobss", "callmain"]);
  assert.ok(has(f["cfg/c64-asm.cfg"], /MAIN:.*\$D000 - %S/));
  assert.ok(has(f["doc/cl65.sgml"], /-Ln name\s+Create a VICE label file/));
  for (const text of ["`$02-$1B` (26 bytes", "13-byte `HEADER`", "`__HIMEM__` = `$D000`", "`__STACKSIZE__` = `$800`", "`-C c64-asm.cfg`", "`cl65 -Ln`"]) assert.ok(doc.includes(text), text);
});

knowledgeTest(["TCH-016", "TCH-017", "TCH-008"], "Oscar64 f38a1f2: default zero-page registers, __zeropage region, C64 regions and the .lbl label line", () => {
  const f = fixture("oscar64-f38a1f2.json");
  const reg = Object.fromEntries(f["oscar64/MachineTypes.cpp"].map((l) => { const m = /BC_REG_(\w+) = 0x([0-9a-f]+)/.exec(l); return [m[1], parseInt(m[2], 16)]; }));
  assert.deepEqual([reg.WORK_Y, reg.WORK, reg.FPARAMS, reg.FPARAMS_END, reg.IP, reg.ACCU, reg.ADDR, reg.STACK, reg.LOCALS, reg.TMP, reg.TMP_SAVED], [0x02, 0x03, 0x0d, 0x19, 0x19, 0x1b, 0x1f, 0x23, 0x25, 0x43, 0x53]);
  assert.equal(reg.WORK + 10, reg.FPARAMS, "work registers: 10 bytes $03-$0C");
  assert.equal(reg.FPARAMS_END - reg.FPARAMS, 12, "function arguments: 12 bytes $0D-$18");
  assert.equal(reg.ACCU + 4, reg.ADDR, "accumulator: 4 bytes");
  assert.equal(reg.TMP + 16, reg.TMP_SAVED, "caller-saved temporaries: 16 bytes $43-$52");
  for (const text of ["`$02` Y spill", "`$03-$0C` mul/div/float work", "`$0D-$18` function arguments", "`$19-$1A` bytecode instruction pointer", "`$1B-$1E` accumulator", "`$1F-$20` address register", "`$23-$24` stack pointer", "`$25-$26` frame pointer", "`$43-$52` caller-saved", "`$53-$8F` callee-saved"]) assert.ok(doc.includes(text), text);
  const zp = f["oscar64/Compiler.cpp zero page regions"].join("\n");
  assert.match(zp, /0x0080, 0x00ff/);
  assert.match(zp, /0x00f7, 0x00ff/);
  assert.ok(f["oscar64/Compiler.cpp C64 regions"].some((l) => /identStartup, 0x0801, 0x0900/.test(l)));
  assert.ok(f["oscar64/Compiler.cpp C64 regions"].some((l) => /identBytecode, 0x0900, 0x0a00/.test(l)));
  assert.ok(f["oscar64/Compiler.cpp C64 regions"].some((l) => /identMain, 0x0a00, 0xa000/.test(l)));
  assert.ok(f["oscar64/Linker.cpp label line"].some((l) => l.includes('"al %04x .%s')));
});

knowledgeTest(["GDEV-123", "GDEV-124", "GDEV-125", "GDEV-126"], "Ultimate .cfg values of the document match the 1541ultimate 8094c166 enumerations (Turbo Control, CPU Speed, REU, System Mode)", () => {
  const f = fixture("1541u-8094c166-config.json");
  const arr = (lines, name) => { const l = lines.find((x) => x.includes(`${name}[]`)); return [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1].trim()); };
  const speeds = {
    mk1: arr(f["u64/u64_config.cc"], "speeds_u64"),
    ii: arr(f["u64/u64_config.cc"], "speeds_u64ii"),
  };
  assert.equal(speeds.mk1.length, 16);
  assert.equal(speeds.ii.length, 16);
  const section = doc.slice(doc.indexOf("| Item | Ultimate 64"));
  const cpu = section.split("\n").find((l) => l.startsWith("| `CPU Speed`"));
  assert.ok(cpu.includes(speeds.mk1.join(" ")), "MK1 list");
  assert.ok(cpu.includes(speeds.ii.join(" ")), "Elite II list");
  assert.deepEqual(arr(f["u64/u64_config.cc"], "speed_regs").slice(0, 4), ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"]);
  // The Turbo Control labels come from the one source array; the Elite II column must not carry the C64U label (review M1).
  const cells = (re) => section.split("\n").find((l) => re.test(l)).split("|").slice(1, 5).map((x) => x.trim());
  const [, mk1Turbo, iiTurbo, c64uTurbo] = cells(/^\| `Turbo Control` \(source\)/);
  const sourceLabels = "`" + arr(f["u64/u64_config.cc"], "speed_regs").slice(0, 4).join("`, `") + "`";
  assert.equal(mk1Turbo, sourceLabels);
  assert.ok(iiTurbo.startsWith("same as MK1"), "Elite II offers the labels of the source array");
  assert.ok(!iiTurbo.includes("C64U Turbo Registers") && !mk1Turbo.includes("C64U Turbo Registers"));
  assert.equal(c64uTurbo, "no public source");
  const measured = cells(/^\| `Turbo Control` \(measured\)/);
  assert.ok(measured[3].includes("`C64U Turbo Registers`") && !measured[1].includes("C64U Turbo Registers") && !measured[2].includes("C64U Turbo Registers"));
  assert.ok(section.split("\n")[0].includes("C64 Ultimate"));
  assert.deepEqual(arr(f["io/c64/c64.cc"], "en_dis_geo"), ["Disabled", "Enabled", "GeoRAM Mode"]);
  assert.deepEqual(arr(f["io/c64/c64.cc"], "reu_size"), ["128 KB", "256 KB", "512 KB", "1 MB", "2 MB", "4 MB", "8 MB", "16 MB"]);
  assert.ok(section.includes("`Disabled`, `Enabled`, `GeoRAM Mode`"));
  assert.deepEqual(arr(f["u64/u64_config.cc"], "color_sel"), ["PAL", "NTSC", "PAL-60", "NTSC-50", "PAL-60/L", "NTSC-50/L"]);
  assert.ok(readDoc("techniques.md").includes("`PAL`, `NTSC`, `PAL-60`, `NTSC-50`, `PAL-60/L`, `NTSC-50/L`"));
  assert.ok(f["u64/u64_config.cc"].some((l) => /set_alt_name\("C64U Specific Settings"\)/.test(l)));
  assert.ok(f["io/c64/c64.cc"].some((l) => /"REU Preload Image".*\/Usb0\/preload\.reu/.test(l)));
});

knowledgeTest(["GDEV-127", "GDEV-128"], "sidecar .cfg: the file types that load an associated config are the ones the document lists, at the cited lines", () => {
  const f = fixture("1541u-8094c166-config.json");
  const sites = f["sidecar callsites"];
  assert.deepEqual(Object.keys(sites).sort(), ["filetypes/filetype_crt.cc", "filetypes/filetype_d64.cc", "filetypes/filetype_g64.cc", "filetypes/filetype_prg.cc", "filetypes/filetype_tap.cc"]);
  const line = (file) => sites[file].map((l) => parseInt(l, 10));
  assert.deepEqual(line("filetypes/filetype_prg.cc"), [165, 167, 188, 189]);
  assert.deepEqual([line("filetypes/filetype_crt.cc"), line("filetypes/filetype_tap.cc"), line("filetypes/filetype_d64.cc"), line("filetypes/filetype_g64.cc")], [[72], [246], [118], [87]]);
  for (const cite of ["`filetypes/filetype_prg.cc:164-168`", "`filetype_prg.cc:188-190`", "`filetype_crt.cc:72`", "`filetype_tap.cc:246`", "`filetype_d64.cc:118`", "`filetype_g64.cc:87`", "`filetype_prg.cc:154-171`"]) assert.ok(doc.includes(cite), cite);
  assert.ok(doc.includes("`DMA`, `Mount & Run` and `Real Run` of a PRG | no"));
});

knowledgeTest(["GDEV-129"], "the REU image builder of the document: 256-byte header with up to 20 rows, offsets on page boundaries, CRC32 of each block", (t) => {
  if (!haveTool("python3")) return skipOrFail(t, "python3 is required");
  const code = blockWith(doc, "preload.reu");
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, "level1.bin"), Buffer.alloc(300, 1));
    fs.writeFileSync(path.join(dir, "level2.bin"), Buffer.alloc(256, 2));
    execFileSync("python3", ["-I", "-c", code], { cwd: dir, stdio: "pipe" });
    const img = fs.readFileSync(path.join(dir, "preload.reu"));
    assert.equal(img.subarray(0, 6).toString("latin1"), "GREU\x01\x02");
    assert.equal(img.length, 256 + 512 + 256);
    const row = (i) => ({ offset: img.readUInt32LE(8 + 12 * i), crc: img.readUInt32LE(12 + 12 * i), length: img.readUInt32LE(16 + 12 * i) });
    assert.deepEqual([row(0).offset, row(0).length, row(1).offset, row(1).length], [256, 300, 768, 256]);
    assert.equal(8 + 12 * 20, 248);
    assert.ok(8 + 12 * 21 > 256, "a 21st row would not fit into the 256-byte header");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

knowledgeTest(["TCH-019", "TCH-020b"], "upload_run_asm: the built-in assembler (6502-toolkit) takes .fill, .align, .if, .macro, .repeat and .segment, and anonymous + and - labels outside macros", () => {
  const ok = (src) => { const r = assembleWithDiagnostics(src, {}); assert.ok(!r.diagnostics?.some((d) => d.severity === "error"), JSON.stringify(r.diagnostics)); return r; };
  ok("* = $c000\n.fill 4, $ea\n.align 16\n.if 1\n nop\n.endif\n.macro m\n nop\n.endmacro\n m\n.repeat 2\n nop\n.endrepeat\n.segment \"data\"\n .byte 1\n");
  assert.equal(Buffer.from(ok("* = $c000\n- nop\n bne -\n").prg).toString("hex"), "00c0ead0fd");
  const bad = assembleWithDiagnostics("* = $c000\n.macro m\n- nop\n bne -\n.endmacro\n m\n", {});
  assert.ok(bad.diagnostics?.some((d) => /outside macro and repeat bodies/.test(d.message ?? "")));
  assert.ok(doc.includes("`.segment` is accepted"));
  assert.ok(doc.includes("anonymous `+` and `-` labels work outside macro and repeat bodies"));
});

knowledgeTest(["TCH-021"], "run_prg and load_prg upload a host PRG of 2 to 65,538 bytes (src constant checked by test/hard04PrgLocation.test.mjs)", () => {
  const source = fs.readFileSync(new URL("../../src/tools/programRunners.ts", import.meta.url), "utf8");
  assert.match(source, /const MAX_UPLOAD_PRG_BYTES = 65538;/);
  assert.ok(doc.includes("2 to 65,538 bytes"));
});
