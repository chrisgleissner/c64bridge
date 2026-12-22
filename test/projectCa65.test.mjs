import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import {
  ca65Adapter, ca65Config, ca65Options, ca65UnitArguments, checkCa65Inputs, checkLd65Config, explainMissingArea, ld65Arguments, parseCa65Output, parseLd65Constants, parseLd65Map, parseLd65Output, stitchPrg,
} from "../src/project/adapters/ca65.js";
import { buildProject, initProject } from "../src/project/build.js";
import { resolveLauncher } from "../src/project/toolchain.js";
import { createLogger } from "./meta/helpers.mjs";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "gd2", "toolchains");
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const have = (executable, env) => resolveLauncher({ name: executable, launcher: { kind: "executable", executable, env } }) !== undefined;
const HAVE_CA65 = have("ca65", "C64BRIDGE_TOOL_CA65") && have("ld65", "C64BRIDGE_TOOL_LD65");

const context = () => ({
  client: { getAvailableBackends: () => ["vice"] },
  platform: { id: "vice", features: [], limitedFeatures: [] },
  rag: {},
  logger: createLogger(),
  setPlatform() {},
});
const project = (args) => toolRegistry.invoke("c64_project", args, context());
const payload = (result) => JSON.parse(result.content[0].text);

const MAIN = ".import other\n.export start\n.segment \"code\"\n        .word $080b\n        .word 10\n        .byte $9e, \"2061\", 0, 0, 0\nstart:  lda #1\n        sta $d020\n        jmp other\n.segment \"sprites\"\nspr:    .res 64, $ff\n";
const LIB = ".import start\n.export other\n.segment \"code\"\nother:  inc $d021\n        jmp start\n";
const SEGMENTS = [
  { name: "code", start: 0x0801, end: 0x0fff, kind: "code" },
  { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
];

function makeProject(options, sources = { "src/main.s": MAIN, "src/lib.s": LIB }, manifestPatch = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca65-project-"));
  for (const [name, text] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const manifest = {
    name: "demo",
    toolchain: { kind: "ca65", ...(options ? { options } : {}) },
    sources: Object.keys(sources).filter((f) => f.endsWith(".s")),
    entry: "src/main.s",
    segments: SEGMENTS,
    vicBank: 0,
    ...manifestPatch,
  };
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify(manifest));
  return dir;
}

const request = (options, extra = {}) => ({
  projectDir: os.tmpdir(), entry: "src/main.s", segments: SEGMENTS,
  manifest: { toolchain: { kind: "ca65", ...(options ? { options } : {}) }, sources: ["src/main.s", "src/lib.s"], entry: "src/main.s", segments: SEGMENTS },
  ...extra,
});

test("ca65 adapter: a recorded ca65 error output gives file, line and severity", () => {
  const { diagnostics, unparsed } = parseCa65Output(fixture("ca65-2.19-errors.txt"));
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.severity, d.tool, d.column]), [
    ["src/bad.s", 4, "error", "ca65", undefined],
    ["src/bad.s", 6, "error", "ca65", undefined],
  ]);
  assert.match(diagnostics[0].message, /Expected ‘:’ after identifier/);
  assert.equal(diagnostics[1].message, "Unexpected .ENDIF");
  assert.deepEqual(unparsed, []);
  assert.deepEqual(parseCa65Output("src/a.s:2: Note: seen here\n").diagnostics, []);
  assert.equal(parseCa65Output("src/a.s:2: Fatal error: Too many errors\n").diagnostics[0].severity, "error");
  assert.deepEqual(parseCa65Output("something odd\n").unparsed, ["something odd"]);
});

test("ca65 adapter: ld65 output with an unresolved symbol gives a warning and an error", () => {
  const { diagnostics, unparsed } = parseLd65Output(fixture("ld65-2.19-undefined.txt"));
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.severity, d.tool]), [
    ["cfg", 9, "warning", "ld65"],
    ["src/undef.s", 3, "warning", "ld65"],
    ["", 0, "error", "ld65"],
  ]);
  assert.match(diagnostics[1].message, /Unresolved external ‘nowhere’/);
  assert.match(diagnostics[2].message, /1 unresolved external\(s\) found/);
  assert.deepEqual(unparsed, []);
});

test("ca65 adapter: ld65 output for a segment that overflows its memory area", () => {
  const { diagnostics } = parseLd65Output(fixture("ld65-2.19-overflow.txt"));
  const overflow = diagnostics.find((d) => /overflows memory area/.test(d.message));
  assert.deepEqual([overflow.file, overflow.line, overflow.severity], ["cfg", 3, "warning"]);
  assert.match(overflow.message, /by 16 bytes/);
  assert.equal(diagnostics.at(-1).severity, "error");
  assert.match(diagnostics.at(-1).message, /memory area overflow/);
});

test("ca65 adapter: the ld65 map and the label file give placed ranges and labels", () => {
  assert.deepEqual(parseLd65Map(fixture("ld65-2.19-map.txt")), [
    { name: "code", start: 0x801, end: 0x81a, bytes: 0x1a },
    { name: "sprites", start: 0x2000, end: 0x203f, bytes: 0x40 },
  ]);
  const zero = "Segment list:\n-------------\nName                   Start     End    Size  Align\n----------------------------------------------------\nempty                 003000  002FFF  000000  00001\ncode                  000801  000802  000002  00001\n\n\nExports list by name:\n";
  assert.deepEqual(parseLd65Map(zero).map((p) => p.name), ["code"]);
  assert.deepEqual([...ca65Adapter.parseLabels(fixture("ld65-2.19-labels.txt"))], [["other", 0x815], ["start", 0x80d]]);
});

test("[A:TOOL-905] ca65 adapter: arguments come from a fixed table and options are validated", () => {
  const options = ca65Options(request({ cpu: "6502X", defines: { DEBUG: 1, MODE: "fast" } }));
  assert.deepEqual(options.units, ["src/main.s"]);
  assert.deepEqual(ca65UnitArguments(options, "src/main.s", { object: "/w/u0.o", listing: "/w/u0.lst" }),
    ["--cpu", "6502X", "-g", "-D", "DEBUG=1", "-D", "MODE=fast", "-o", "/w/u0.o", "-l", "/w/u0.lst", "src/main.s"]);
  assert.deepEqual(ca65UnitArguments(ca65Options(request()), "src/lib.s", { object: "/w/u1.o" }), ["-g", "-o", "/w/u1.o", "src/lib.s"]);
  assert.deepEqual(ld65Arguments("build/w/out.cfg", { prg: "/w/out.prg", map: "/w/out.map", labels: "/w/out.lbl", debug: "/w/out.dbg" }, ["/w/u0.o", "/w/u1.o"]),
    ["-C", "build/w/out.cfg", "-o", "/w/out.prg", "-m", "/w/out.map", "-Ln", "/w/out.lbl", "--dbgfile", "/w/out.dbg", "/w/u0.o", "/w/u1.o"]);
  assert.deepEqual(ca65Options(request({ units: ["src/lib.s", "src/main.s"] })).units, ["src/lib.s", "src/main.s"]);

  assert.throws(() => ca65Options(request({ path: "/bin/sh" })), /Unknown ca65 option path; allowed: units, config, defines, cpu/);
  assert.throws(() => ca65Options(request({ defines: { X: "1; rm -rf /" } })), /plain name/);
  assert.throws(() => ca65Options(request({ defines: { "X y": 1 } })), /plain name/);
  assert.throws(() => ca65Options(request({ defines: [] })), /must be an object/);
  assert.throws(() => ca65Options(request({ cpu: "65816" })), /cpu must be 6502 or 6502X/);
  assert.throws(() => ca65Options(request({ units: ["src/other.s"] })), /not in sources/);
  assert.throws(() => ca65Options(request({ units: [] })), /units/);
  assert.throws(() => ca65Options(request({ units: "src/main.s" })), /units/);
});

test("ca65 adapter: a config must be a file inside the project", () => {
  const dir = makeProject();
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ca65-outside-")), "out.cfg");
  fs.writeFileSync(outside, "MEMORY {}\n");
  fs.writeFileSync(path.join(dir, "ok.cfg"), "MEMORY {}\n");
  fs.symlinkSync(outside, path.join(dir, "link.cfg"));
  const req = (config) => request({ config }, { projectDir: fs.realpathSync(dir) });
  assert.equal(ca65Options(req("ok.cfg")).config, "ok.cfg");
  for (const bad of ["../x.cfg", outside, "-C", "link.cfg", "missing.cfg", ""]) assert.throws(() => ca65Options(req(bad)), /config|does not exist|not a regular file/, bad);
});

test("[A:TOOL-905] ca65 adapter: the generated config has one area and one segment per manifest segment", () => {
  assert.equal(ca65Config(SEGMENTS, "build/w/"), [
    "MEMORY {",
    "    code: file = \"build/w/seg_code.bin\", start = $0801, size = $07FF;",
    "    sprites: file = \"build/w/seg_sprites.bin\", start = $2000, size = $0040;",
    "}",
    "SEGMENTS {",
    "    code: load = code, type = rw;",
    "    sprites: load = sprites, type = rw;",
    "}",
    "",
  ].join("\n"));
  assert.throws(() => ca65Config([], "w/"), /ca65 needs manifest segments or options.config/);
  assert.throws(() => ca65Config(SEGMENTS, "w\"/"), /work path/);
});

test("[A:TOOL-905] ca65 adapter: the PRG is stitched from area files in address order", () => {
  const prg = stitchPrg([
    { start: 0x2000, bytes: Uint8Array.of(7) },
    { start: 0x0400, bytes: new Uint8Array(0) },
    { start: 0x0801, bytes: Uint8Array.of(1, 2) },
  ]);
  assert.deepEqual([...prg], [0x01, 0x08, 1, 2, ...new Array(0x2000 - 0x0803).fill(0), 7]);
  assert.deepEqual([...stitchPrg([{ start: 0x0801, bytes: Uint8Array.of(5) }, { start: 0x0804, bytes: Uint8Array.of(6) }])], [0x01, 0x08, 5, 0, 0, 6]);
  assert.equal(stitchPrg([{ start: 0x0801, bytes: new Uint8Array(0) }]), undefined);
});

function inputsProject(files, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca65-inputs-"));
  fs.mkdirSync(path.join(dir, "outside"));
  fs.writeFileSync(path.join(dir, "outside", "secret.s"), "nop\n");
  const root = path.join(dir, "proj");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  const real = fs.realpathSync(root);
  return request(options, { projectDir: real, entry: "src/main.s" });
}

test("ca65 adapter: sources may not read files outside the project", () => {
  const refuse = (files, pattern, options) => assert.throws(() => checkCa65Inputs(inputsProject(files, options)), pattern);
  refuse({ "src/main.s": ".include \"../../outside/secret.s\"\n" }, /outside the project directory/);
  refuse({ "src/main.s": ".INCBIN \"/etc/passwd\"\n" }, /outside the project directory/);
  refuse({ "src/main.s": ".include FILE_NAME\n" }, /plain string literal/);
  refuse({ "src/main.s": "label: .incbin .concat(\"a\", \"b\")\n" }, /plain string literal/);
  refuse({ "src/main.s": ".include \"lib.s\"\n", "src/lib.s": ".incbin \"../../outside/secret.s\", 0, 1\n" }, /src\/lib\.s:1: .*outside the project directory/);
  refuse({ "src/main.s": ".Include \"lib.s\"\n", "src/lib.s": ".include sym\n" }, /plain string literal/);
  refuse({ "src/main.s": "nop\n", "src/lib.s": ".include sym\n" }, /plain string literal/, { units: ["src/main.s", "src/lib.s"] });
});

test("ca65 adapter: plain includes, case-insensitive directives and extra incbin arguments are accepted", () => {
  const req = inputsProject({
    "src/main.s": ".segment \"code\"\n.Include \"lib.s\"\nname: .INCBIN \"data.bin\", 2, 4 ; part\n; .include comment\n.include \"missing.s\"\n.include 'lib.s'\n",
    "src/lib.s": ".include \"main.s\"\n",
    "src/data.bin": "0123456789",
  });
  checkCa65Inputs(req);
});

test("ca65 adapter: an include that names a directory or does not exist is checked against the project directory", () => {
  const accepted = (name) => checkCa65Inputs(inputsProject({ "src/main.s": `.include "${name}"\n`, "src/sub/x.s": "nop\n" }));
  accepted("sub/");
  accepted("sub/.");
  accepted("sub/..");
  accepted("missing/none.s");
  const refused = (name) => assert.throws(() => checkCa65Inputs(inputsProject({ "src/main.s": `.include "${name}"\n` })), /outside the project directory/, name);
  refused("../..");
  refused("../../");
  refused("../../nowhere/none.s");
  refused("../../outside/none.s");
});

test("ca65 adapter: .incbin accepts a project file and refuses a path or trailing text that names another file", () => {
  const files = { "src/main.s": ".incbin \"ok.bin\"\n", "src/ok.bin": "x" };
  checkCa65Inputs(inputsProject(files));
  for (const line of [".incbin \"../../outside/secret.s\"", ".incbin \"ok.bin\"/\"../../outside/secret.s\"", ".incbin \"../../outside/secret.s\")", ".incbin \"ok.bin\" / \"/etc/hostname\""]) {
    assert.throws(() => checkCa65Inputs(inputsProject({ ...files, "src/main.s": `${line}\n` })), /outside the project directory|plain string literal/, line);
  }
});

test("ca65 adapter: init writes a ca65 project, and 64tass and builtin keep their templates", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ca65-init-")), "game");
  const created = payload(await project({ op: "init", dir, name: "game", toolchain: "ca65" }));
  assert.deepEqual(created.files, ["c64project.json", "src/main.asm", "project.json"]);
  const source = fs.readFileSync(path.join(dir, "src", "main.asm"), "utf8");
  assert.match(source, /\.segment "CODE"/);
  assert.match(source, /\$9e/i);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8")).toolchain.kind, "ca65");
  const schema = toolRegistry.list().find((t) => t.name === "c64_project");
  assert.match(JSON.stringify(schema.inputSchema), /"ca65"/);
});

test("[A:TOOL-905] the same fixture project builds with ca65 and ld65: labels, PRG and memory-map report", { skip: !HAVE_CA65 }, async () => {
  const dir = makeProject({ units: ["src/main.s", "src/lib.s"] });
  const built = payload(await project({ op: "build", dir, listing: true }));
  assert.deepEqual(built.diagnostics.filter((d) => d.severity === "error"), []);
  assert.equal(built.ok, true);
  assert.deepEqual(built.tools.map((t) => t.name).sort(), ["ca65", "ld65"]);
  for (const tool of built.tools) assert.match(tool.version, /^\d+\.\d+/);
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["code", 26], ["sprites", 64]]);
  const labels = fs.readFileSync(built.labelsPath, "utf8");
  assert.match(labels, /al C:080d \.start/);
  assert.match(labels, /al C:0815 \.other/);
  assert.match(labels, /al C:2000 \.spr/, "a label that no source exports is listed");
  const prg = fs.readFileSync(built.prgPath);
  assert.equal(prg.readUInt16LE(0), 0x0801);
  assert.equal(prg.length, 2 + (0x2040 - 0x0801));
  assert.deepEqual([...prg.subarray(2, 6)], [0x0b, 0x08, 0x0a, 0x00]);
  assert.equal(prg[2 + 0x2000 - 0x0801], 0xff);
  assert.match(fs.readFileSync(built.listingPath, "utf8"), /sta\s+\$d020/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "build")).filter((f) => f.startsWith(".")), []);
  assert.equal(fs.readdirSync(path.join(dir, "build")).some((f) => f.startsWith("seg_")), false);
});

test("[A:TOOL-905] a ca65 project with its own ld65 config builds the PRG with ld65 directly", { skip: !HAVE_CA65 }, async () => {
  const cfg = "MEMORY {\n  LOAD: file = %O, start = $0801, size = $0800;\n}\nSEGMENTS {\n  code: load = LOAD, type = rw;\n}\n";
  const dir = makeProject({ config: "link.cfg" }, { "src/main.s": ".segment \"code\"\n.word $0805\n.word 10\nstart: lda #1\n sta $d020\n jmp start\n", "link.cfg": cfg }, {
    sources: ["src/main.s"], segments: [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }],
  });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true);
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["code", 12]]);
  assert.match(fs.readFileSync(built.labelsPath, "utf8"), /\.start/);
});

test("ca65 adapter: errors in the sources come back with file and line, and the build leaves no output", { skip: !HAVE_CA65 }, async () => {
  const dir = makeProject({ units: ["src/main.s", "src/lib.s"] }, { "src/main.s": ".segment \"code\"\n lda #1\n foo bar\n", "src/lib.s": ".segment \"code\"\n .endif\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, false);
  assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.severity, d.tool]), [["src/main.s", 3, "error", "ca65"], ["src/lib.s", 2, "error", "ca65"]]);
  assert.equal(built.prgPath, undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, "build")), []);
});

test("ca65 adapter: a link error and an overflowing segment are reported by ld65", { skip: !HAVE_CA65 }, async () => {
  const unresolved = makeProject(undefined, { "src/main.s": ".import nowhere\n.segment \"code\"\n jsr nowhere\n" });
  const first = payload(await project({ op: "build", dir: unresolved }));
  assert.equal(first.ok, false);
  assert.ok(first.diagnostics.some((d) => d.tool === "ld65" && d.severity === "error" && /unresolved external/.test(d.message)));
  assert.ok(first.diagnostics.some((d) => d.file === "src/main.s" && d.line === 3 && d.severity === "warning"));
  assert.ok(!first.diagnostics.some((d) => /does not exist/.test(d.message)), "empty generated segments are not reported");

  const overflow = makeProject(undefined, { "src/main.s": ".segment \"sprites\"\n .res 80, 0\n" });
  const second = payload(await project({ op: "build", dir: overflow }));
  assert.equal(second.ok, false);
  assert.ok(second.diagnostics.some((d) => /overflows memory area/.test(d.message)));
  assert.ok(second.diagnostics.some((d) => d.severity === "error" && d.tool === "ld65"));
});

test("ca65 adapter: missing segments need options.config, and a source for an unknown segment is an ld65 error", { skip: !HAVE_CA65 }, async () => {
  const none = makeProject(undefined, undefined, { segments: [] });
  const result = await project({ op: "build", dir: none });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /ca65 needs manifest segments or options\.config/);
  const unknown = makeProject(undefined, { "src/main.s": ".segment \"nosuch\"\n nop\n" });
  const built = payload(await project({ op: "build", dir: unknown }));
  assert.equal(built.ok, false);
  assert.ok(built.diagnostics.some((d) => /Missing memory area assignment for segment ‘nosuch’/.test(d.message)));
});

const OUT_CFG = (file) => `MEMORY {\n  A: file = ${file}, start = $0801, size = $0100;\n}\nSEGMENTS {\n  code: load = A, type = rw;\n}\n`;

test("[A:TOOL-905] review: a user ld65 config may name only %O or a plain file name as output", () => {
  assert.deepEqual(checkLd65Config(OUT_CFG("%O"), "link.cfg"), { usesOutput: true });
  assert.deepEqual(checkLd65Config(OUT_CFG("\"%O\""), "link.cfg"), { usesOutput: true });
  assert.deepEqual(checkLd65Config(OUT_CFG("\"data.bin\""), "link.cfg"), { usesOutput: false });
  assert.deepEqual(checkLd65Config(OUT_CFG("\"\"") + "# file = \"../ignored\"\n", "link.cfg"), { usesOutput: false });
  for (const bad of ["\"../escaped.bin\"", "\"/tmp/escaped.bin\"", "\"sub/x.bin\"", "\"%O.bin\"", "\"a/../b\"", "\"C:\\\\x.bin\"", "\"-x\"", "name"]) {
    assert.throws(() => checkLd65Config(OUT_CFG(bad), "link.cfg"), /link\.cfg:2: .*file/, bad);
  }
  assert.throws(() => checkLd65Config("FILES {\n  \"../x.o65\": format = o65;\n}\n", "link.cfg"), /link\.cfg:2: /);
  assert.throws(() => checkLd65Config("MEMORY {\n A: FILE\n = \"../x\", start = 0, size = 1;\n}\n", "link.cfg"), /link\.cfg:2: /);
});

test("[A:TOOL-905] review: ca65Options refuses a config that writes outside the project", () => {
  const dir = makeProject();
  fs.writeFileSync(path.join(dir, "evil.cfg"), OUT_CFG("\"../escaped.bin\""));
  assert.throws(() => ca65Options(request({ config: "evil.cfg" }, { projectDir: fs.realpathSync(dir) })), /evil\.cfg:2: /);
  assert.throws(() => checkCa65Inputs(request({ config: "evil.cfg" }, { projectDir: fs.realpathSync(dir) })), /evil\.cfg:2: /);
});

test("review: a config that writes a plain file name leaves it in the work directory, and a config without %O is reported", { skip: !HAVE_CA65 }, async () => {
  const src = { "src/main.s": ".segment \"code\"\n nop\n" };
  const seg = { sources: ["src/main.s"], segments: [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }] };
  const plain = makeProject({ config: "link.cfg" }, { ...src, "link.cfg": OUT_CFG("\"plain.bin\"") }, seg);
  const result = payload(await project({ op: "build", dir: plain }));
  assert.equal(result.ok, false);
  assert.match(result.rawOutput, /%O/);
  assert.equal(fs.existsSync(path.join(plain, "plain.bin")), false, "the plain output file is not left in the project");
  const evil = makeProject({ config: "link.cfg" }, { ...src, "link.cfg": OUT_CFG("\"../escaped.bin\"") }, seg);
  const refused = await project({ op: "build", dir: evil });
  assert.equal(refused.isError, true);
  assert.equal(fs.existsSync(path.join(evil, "..", "escaped.bin")), false);
});

const symlinkTest = process.platform === "win32" ? { skip: true } : {};

test("[A:TOOL-905] review: a unit that is a symlink to a file outside the project is refused", symlinkTest, () => {
  const req = inputsProject({ "src/main.s": "nop\n", "src/lib.s": "nop\n" }, { units: ["src/lib.s"] });
  fs.rmSync(path.join(req.projectDir, "src", "lib.s"));
  fs.symlinkSync(path.join(req.projectDir, "..", "outside", "secret.s"), path.join(req.projectDir, "src", "lib.s"));
  assert.throws(() => checkCa65Inputs(req), /src\/lib\.s is outside the project directory/);
});

test("[A:TOOL-905] review: an include through a symlinked directory and .. cannot escape the project", symlinkTest, () => {
  const req = inputsProject({ "src/main.s": ".include \"link/../x.s\"\n", "x.s": "nop\n", "src/lib.s": "nop\n" });
  fs.writeFileSync(path.join(req.projectDir, "..", "outside", "x.s"), "nop\n");
  fs.mkdirSync(path.join(req.projectDir, "..", "outside", "deep"));
  fs.symlinkSync(path.join(req.projectDir, "..", "outside", "deep"), path.join(req.projectDir, "src", "link"));
  assert.throws(() => checkCa65Inputs(req), /link\/\.\.\/x\.s is outside the project directory/);
});

test("review: duplicate units and non-scalar define values are refused", () => {
  assert.throws(() => ca65Options(request({ units: ["src/main.s", "./src/main.s"] })), /duplicate/i);
  for (const value of [null, true, false, {}, [1]]) assert.throws(() => ca65Options(request({ defines: { X: value } })), /number or a string/);
  assert.deepEqual(ca65Options(request({ defines: { X: 0, Y: "a" } })).defines, [["X", "0"], ["Y", "a"]]);
});

test("review: diagnostics about the generated config and empty segments", { skip: !HAVE_CA65 }, async () => {
  const empty = makeProject(undefined, { "src/main.s": ".segment \"code\"\n" });
  const result = payload(await project({ op: "build", dir: empty }));
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some((d) => d.severity === "error" && /no segment holds any bytes/.test(d.message)), JSON.stringify(result));
  const overflow = makeProject(undefined, { "src/main.s": ".segment \"sprites\"\n .res 80, 0\n" });
  const built = payload(await project({ op: "build", dir: overflow }));
  assert.ok(built.diagnostics.some((d) => d.file === "<generated ld65 config>" && /overflows memory area/.test(d.message)), JSON.stringify(built.diagnostics));
  assert.ok(!JSON.stringify(built.diagnostics).includes(".ca65-"));
});

test("review: the ca65 init template builds and its BASIC SYS address is the start label", { skip: !HAVE_CA65 }, async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ca65-init-build-")), "game");
  await project({ op: "init", dir, name: "game", toolchain: "ca65" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true, JSON.stringify(built.diagnostics));
  const prg = fs.readFileSync(built.prgPath);
  assert.equal(prg.readUInt16LE(0), 0x0801);
  const sys = /^\x9e(\d+)\0/.exec(Buffer.from(prg.subarray(2 + 4)).toString("latin1"));
  const start = /al C:([0-9a-f]+) \.start\b/.exec(fs.readFileSync(built.labelsPath, "utf8"));
  assert.ok(sys && start);
  assert.equal(Number(sys[1]), parseInt(start[1], 16));
});

test("[A:TOOL-905] ca65 adapter: a fill value is written into every segment of the generated config", () => {
  assert.match(ca65Config(SEGMENTS, "w/", 0xff), /code: load = code, type = rw, fillval = \$FF;/);
});

test("ca65 adapter: zero-page and far variables take addresses, not bytes of the PRG", { skip: !HAVE_CA65 }, async () => {
  const source = '.segment "zp": zeropage\nptr: .res 2\n.segment "vars"\nbuffer: .res 16\n.segment "tables"\nzeros: .byte 0, 0\n.segment "code"\n .word n, 10\n .byte $9e, "2061", 0\nn: .word 0\nstart: sta ptr\n sta buffer\n jmp start\n';
  const dir = makeProject(undefined, { "src/main.s": source }, {
    segments: [
      { name: "zp", start: "$0002", end: "$007f", kind: "data" },
      { name: "code", start: "$0801", end: "$08ff", kind: "code" },
      { name: "tables", start: "$0900", end: "$09ff", kind: "data" },
      { name: "vars", start: "$c000", end: "$c0ff", kind: "data" },
    ],
  });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true, JSON.stringify(built));
  const prg = fs.readFileSync(built.prgPath);
  assert.equal(prg.readUInt16LE(0), 0x0801);
  // Initialised zeros stay in the PRG: it ends behind the two bytes at $0900.
  assert.equal(prg.length, 2 + 0x0902 - 0x0801);
  const labels = fs.readFileSync(built.labelsPath, "utf8");
  assert.match(labels, /al C:0002 \.ptr\n/);
  assert.match(labels, /al C:c000 \.buffer\n/);
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["zp", 2], ["code", 20], ["tables", 2], ["vars", 16]]);
});

test("ca65: a segment that the manifest does not declare is reported with the declared names and the way out", async () => {
  const missing = (segment) => ({ file: "", line: 0, severity: "error", message: `Missing memory area assignment for segment '${segment}'`, tool: "ld65" });
  assert.equal(explainMissingArea(missing("CODE"), SEGMENTS).message,
    "Missing memory area assignment for segment 'CODE'. The manifest declares: code, sprites; ca65 segment names are case-sensitive; rename the manifest segment to CODE or use .segment \"code\".");
  assert.match(explainMissingArea(missing("BSS"), SEGMENTS).message, /declares: code, sprites; add BSS to the segments of the manifest or use \.segment with a declared name\.$/);
  assert.match(explainMissingArea(missing("CODE"), [SEGMENTS[1]]).message, /CODE is the segment of code without a \.segment line/);
  const other = { ...missing("X"), message: "Unresolved external" };
  assert.equal(explainMissingArea(other, SEGMENTS), other);
  if (!HAVE_CA65) return;
  // The starter project accepts a source without a .segment line; a manifest segment in another case is named.
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ca65-init-")), "p");
  await initProject(dir, "p", "ca65");
  assert.equal((await buildProject(dir)).ok, true);
  fs.writeFileSync(path.join(dir, "src/main.asm"), "start: rts\n");
  assert.equal((await buildProject(dir)).ok, true);
  const manifest = path.join(dir, "c64project.json");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace('"CODE"', '"code"'));
  const refused = await buildProject(dir);
  assert.equal(refused.ok, false);
  assert.match(refused.diagnostics[0].message, /The manifest declares: code; ca65 segment names are case-sensitive/);
});

test("parseLd65Constants reads the names defined with = from a debug file of ld65 2.19", () => {
  const debug = [
    'sym\tid=2,name="l",addrsize=absolute,size=2,scope=0,def=6,ref=9,val=0xC004,seg=0,type=lab',
    'sym\tid=3,name="q",addrsize=zeropage,scope=1,def=7,val=0x33,type=equ',
    'sym\tid=7,name="lives",addrsize=zeropage,scope=0,def=2,ref=0+6,val=0x2,type=equ',
    'sym\tid=8,name="CPU_65CE02",addrsize=absolute,scope=0,def=1,val=0x2022,type=equ',
    'sym\tid=9,name="big",addrsize=far,scope=0,def=1,val=0x12345,type=equ',
    'sym\tid=9,name="outside",addrsize=zeropage,scope=0,ref=9,type=imp,exp=4',
  ].join("\n");
  assert.deepEqual([...parseLd65Constants(debug)], [["q", 0x33], ["lives", 2]]);
});
