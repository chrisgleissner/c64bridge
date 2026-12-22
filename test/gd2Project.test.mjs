import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { parseTassListing, parseTassOutput, parseTassMap, tassArguments, checkTassInputs } from "../src/project/adapters/tass64.js";
import { resolveLauncher, viceLabelText } from "../src/project/toolchain.js";
import { buildMemoryMap } from "../src/project/memoryMap.js";
import { CONSTANTS_HEADING, LABELS_HEADING, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { parseManifest } from "../src/project/manifest.js";
import { diagnoseCrash } from "../src/testing/crashDiagnosis.js";
import { getProgramSegments, getSymbolAddress, clearViceSymbols, setProgramSegments } from "../src/tools/translation/symbolRegistry.js";
import { prgEntryAddress } from "../src/tools/translation/assembler.js";
import { createLogger } from "./meta/helpers.mjs";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "gd2", "toolchains");
const HAVE_64TASS = resolveLauncher({ name: "64tass", launcher: { kind: "executable", executable: "64tass", env: "C64BRIDGE_TOOL_64TASS" } }) !== undefined;

const context = () => ({
  client: { getAvailableBackends: () => ["vice"] },
  platform: { id: "vice", features: [], limitedFeatures: [] },
  rag: {},
  logger: createLogger(),
  setPlatform() {},
});
const project = (args) => toolRegistry.invoke("c64_project", args, context());
const payload = (result) => JSON.parse(result.content[0].text);

function makeProject(manifestPatch = {}, sources = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gd2-project-"));
  fs.mkdirSync(path.join(dir, "src"));
  const files = {
    "src/main.asm": " .segment code\nstart: lda #1\n sta $d020\n jmp start\n .segment sprites\nspr: .fill 64, $ff\n",
    ...sources,
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const manifest = {
    name: "demo",
    toolchain: { kind: "builtin" },
    sources: Object.keys(files).filter((f) => f.endsWith(".asm")),
    entry: "src/main.asm",
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
    ],
    vicBank: 0,
    ...manifestPatch,
  };
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify(manifest));
  return dir;
}

test("T6 a: two overlapping segments fail and name both segments and the range", async () => {
  const dir = makeProject({
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0xc080, end: 0xc17f, kind: "data" },
    ],
  });
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.memoryMap.overlaps, [{ a: "code", b: "sprites", start: "$C080", end: "$C0FF" }]);
  assert.match(result.memoryMap.findings[0].message, /code and sprites overlap at \$C080-\$C0FF/);
});

test("T6 b: sprite data outside the VIC bank fails with the address", async () => {
  const dir = makeProject({
    vicBank: 1,
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
    ],
  });
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  const finding = result.memoryMap.findings.find((f) => f.code === "vic_bank");
  assert.equal(finding.segment, "sprites");
  assert.equal(finding.address, "$2000");
  assert.equal(result.prgPath, undefined);
});

test("T6 b: VIC data in the character ROM shadow of banks 0 and 2 is reported", async () => {
  const dir = makeProject({
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0x1000, end: 0x103f, kind: "sprites" },
    ],
  }, { "src/main.asm": " .segment code\nstart: jmp start\n .segment sprites\nspr: .fill 64, $ff\n" });
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  assert.equal(result.memoryMap.findings.find((f) => f.code === "vic_charrom").address, "$1000");
});

test("T6: code under ROM in a $01 phase fails, data under ROM is a warning", async () => {
  const dir = makeProject({
    segments: [
      { name: "code", start: 0xa000, end: 0xa0ff, kind: "code" },
      { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
    ],
    port01Plan: [{ phase: "run", value: 0x37 }],
  });
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  const rom = result.memoryMap.findings.find((f) => f.code === "rom_shadow");
  assert.equal(rom.severity, "error");
  assert.match(rom.message, /BASIC ROM.*phase run/);
  const ram = makeProject({
    segments: [{ name: "code", start: 0xa000, end: 0xa0ff, kind: "code" }, { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" }],
    port01Plan: [{ phase: "run", value: 0x35 }],
  });
  assert.equal(payload(await project({ op: "build", dir: ram })).ok, true);
});

test("T6 c: a segment over its budget fails with the excess in bytes, and later builds report the change", async () => {
  const dir = makeProject({
    segments: [
      { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
      { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites", budget: 60 },
    ],
  });
  const over = payload(await project({ op: "build", dir }));
  assert.equal(over.ok, false);
  assert.match(over.memoryMap.findings.find((f) => f.code === "budget").message, /uses 64 bytes, 4 bytes over its budget of 60/);

  const manifestPath = path.join(dir, "c64project.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.segments[1].budget = 64;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const first = payload(await project({ op: "build", dir }));
  assert.equal(first.ok, true);
  assert.equal(first.memoryMap.segments[1].change, undefined);
  fs.writeFileSync(path.join(dir, "src/main.asm"), " .segment code\nstart: jmp start\n .segment sprites\nspr: .fill 60, $ff\n");
  const second = payload(await project({ op: "build", dir }));
  assert.equal(second.memoryMap.segments[1].change, -4);
});

test("T6 d: two builds of the same project give byte-identical PRG files", async () => {
  const dir = makeProject();
  const first = payload(await project({ op: "build", dir }));
  assert.equal(first.ok, true);
  const a = fs.readFileSync(first.prgPath);
  const second = payload(await project({ op: "build", dir }));
  assert.deepEqual(fs.readFileSync(second.prgPath), a);
  assert.equal(fs.readFileSync(first.labelsPath, "utf8"), "al C:2000 .spr\nal C:c000 .start\n");
});

/** Runs a c64_program operation on a VICE stand-in that accepts every program start. */
const runProgram = (args) => toolRegistry.invoke("c64_program", args, {
  ...context(),
  client: { getAvailableBackends: () => ["vice"], async runPrgFile() { return { success: true, details: { reset: true } }; }, async loadPrgFile() { return { success: true, details: { reset: true } }; } },
});

test("T6: run_prg of a built project registers its labels and segments for diagnose", async () => {
  clearViceSymbols();
  const dir = makeProject();
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true);
  for (const args of [{ op: "run_prg", path: built.prgPath, symbolsFile: built.labelsPath }, { op: "run_prg", path: built.prgPath }, { op: "load_prg", path: built.prgPath }]) {
    clearViceSymbols();
    const run = await runProgram(args);
    assert.equal(run.isError, undefined, JSON.stringify(run.content));
    assert.equal(getSymbolAddress("start"), 0xc000, JSON.stringify(args));
    assert.deepEqual(getProgramSegments().map((s) => s.name), ["code", "sprites"], JSON.stringify(args));
  }
  const memory = new Uint8Array(0x10000);
  memory[0x2010] = 0xea;
  const report = diagnoseCrash({ samples: [{ pc: 0x2010, sp: 0xf0 }], memory, stackDepth: 4, segments: [{ name: "code", start: 0xc000, end: 0xc0ff }] });
  assert.equal(report.verdict, "pc_outside_code");
  const named = diagnoseCrash({ samples: [{ pc: 0xc004, sp: 0xf0 }], memory, stackDepth: 4, segments: getProgramSegments() });
  assert.equal(named.pc.segment, "code");

  // A PRG outside a build directory belongs to no project.
  const loose = path.join(dir, "demo.prg");
  fs.copyFileSync(built.prgPath, loose);
  await runProgram({ op: "run_prg", path: loose });
  assert.equal(getSymbolAddress("start"), undefined);
  assert.deepEqual(getProgramSegments(), []);
});

test("T6: a failed assembly returns file and line, and removes the stale PRG", async () => {
  const dir = makeProject();
  assert.equal(payload(await project({ op: "build", dir })).ok, true);
  fs.writeFileSync(path.join(dir, "src/main.asm"), " .segment code\nstart: lda missing\n");
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].file, "src/main.asm");
  assert.equal(result.diagnostics[0].line, 2);
  assert.equal(result.diagnostics[0].tool, "builtin");
  assert.equal(fs.existsSync(path.join(dir, "build", "demo.prg")), false);
});

test("T6: an include outside the project directory is refused", async () => {
  const dir = makeProject({}, { "src/main.asm": " .segment code\n .include \"../../outside.asm\"\n" });
  fs.writeFileSync(path.join(path.dirname(dir), "outside.asm"), "nop\n");
  const result = payload(await project({ op: "build", dir }));
  assert.equal(result.ok, false);
  assert.match(result.diagnostics[0].message, /outside the project directory/);
});

test("T6 e: the 64tass adapter parses a recorded error output into file and line", () => {
  const text = fs.readFileSync(path.join(FIXTURES, "64tass-1.60-errors.txt"), "utf8");
  const { diagnostics, unparsed } = parseTassOutput(text);
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.column, d.severity, d.tool]), [
    ["src/main.asm", 4, 13, "error", "64tass"],
    ["src/main.asm", 5, 14, "error", "64tass"],
  ]);
  assert.match(diagnostics[0].message, /missing_label/);
  assert.deepEqual(unparsed, []);
});

test("T6 e: the 64tass map and its named sections give placed ranges", () => {
  const placed = parseTassMap(fs.readFileSync(path.join(FIXTURES, "64tass-1.60-map.txt"), "utf8"));
  assert.deepEqual(placed, [
    { start: 0x801, end: 0x811, bytes: 17 },
    { start: 0x2000, end: 0x203f, bytes: 64, name: "sprites" },
    { start: 0xc000, end: 0xc003, bytes: 4, name: "code" },
  ]);
});

test("T6: external program arguments come from a fixed table and manifest values are validated", () => {
  const request = (options) => ({ manifest: { toolchain: { kind: "64tass", options } }, entry: "src/main.asm" });
  const files = { prg: "/o/a.prg", labels: "/o/a.lbl", numeric: "/o/n.lbl", map: "/o/a.map" };
  const args = tassArguments(request({ defines: { DEBUG: 1 } }), files);
  assert.deepEqual(args, ["-q", "--no-caret-diag", "-C", "-Wall", "-Wno-implied-reg", "-Wunused-label", "-D", "DEBUG=1", "--vice-labels", "-l", "/o/a.lbl", "--vice-labels-numeric", "-l", "/o/n.lbl", "--map=/o/a.map", "-o", "/o/a.prg", "src/main.asm"]);
  assert.throws(() => tassArguments(request({ defines: { X: "1; rm -rf /" } }), files), /plain name/);
  assert.throws(() => tassArguments(request({ defines: { "X y": 1 } }), files), /plain name/);
  assert.throws(() => tassArguments(request({ path: "/bin/sh" }), files), /Unknown 64tass option path/);
  assert.throws(() => parseManifest({ name: "x", toolchain: { kind: "builtin" }, sources: ["-o"], entry: "-o", segments: [] }), /must not start with/);
  assert.throws(() => parseManifest({ name: "x", toolchain: { kind: "builtin" }, sources: ["../a.asm"], entry: "../a.asm", segments: [] }), /below the project/);
});

test("T6: manifest defects name the JSON path", async () => {
  const dir = makeProject({ vicBank: 7 });
  const result = await project({ op: "build", dir });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /\$\.vicBank/);
});

test("T6: init creates a project that builds, and status reports ledger and tools", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gd2-init-")), "game");
  const created = payload(await project({ op: "init", dir, name: "game" }));
  assert.deepEqual(created.files, ["c64project.json", "src/main.asm", "src/testhook.asm", "project.json"]);
  const built = payload(await project({ op: "build", dir, listing: true }));
  assert.equal(built.ok, true);
  assert.equal(built.tools[0].name, "builtin");
  assert.match(built.tools[0].version, /^0\.\d+\.\d+/);
  assert.ok(fs.readFileSync(built.listingPath, "utf8").includes("sta $d020"));
  const status = payload(await project({ op: "status", dir }));
  assert.equal(status.ledger.lastBuild.ok, true);
  assert.equal(status.ledger.baseline.code, 20);
  assert.ok(status.tools.some((t) => t.name === "builtin"));
  const again = await project({ op: "init", dir, name: "game" });
  assert.equal(again.isError, true);
});

test("[A:GDEV-580b] init writes the test hook, which main.asm includes as its comment says", async () => {
  for (const toolchain of ["builtin", ...(HAVE_64TASS ? ["64tass"] : [])]) {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gd2-hook-")), "game");
    payload(await project({ op: "init", dir, name: "game", toolchain }));
    const main = path.join(dir, "src", "main.asm");
    const source = fs.readFileSync(main, "utf8");
    const [include] = /\.include "testhook\.asm"/.exec(source);
    fs.writeFileSync(main, `${source}        ${include}\n`);
    const built = payload(await project({ op: "build", dir }));
    assert.equal(built.ok, true, JSON.stringify(built.diagnostics));
    assert.match(fs.readFileSync(built.labelsPath, "utf8"), /\.th_tick\b/);
  }
});

const have = (name, env) => resolveLauncher({ name, launcher: { kind: "executable", executable: name, env } }) !== undefined;
const STARTERS = {
  builtin: true,
  "64tass": HAVE_64TASS,
  ca65: have("ca65", "C64BRIDGE_TOOL_CA65") && have("ld65", "C64BRIDGE_TOOL_LD65"),
  oscar64: have("oscar64", "C64BRIDGE_TOOL_OSCAR64"),
};
for (const [toolchain, installed] of Object.entries(STARTERS)) {
  test(`the ${toolchain} project created by init begins with a BASIC SYS line to its entry`, { skip: !installed }, async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gd2-starter-")), "game");
    payload(await project({ op: "init", dir, name: "game", toolchain }));
    const built = payload(await project({ op: "build", dir }));
    assert.equal(built.ok, true, JSON.stringify(built));
    assert.deepEqual(built.memoryMap.findings, []);
    const prg = fs.readFileSync(built.prgPath);
    assert.equal(prg.readUInt16LE(0), 0x0801);
    assert.notEqual(prgEntryAddress(prg), 0x0801, "the PRG begins with a SYS line");
    assert.equal(built.start.startedBy, "RUN");
    if (toolchain !== "oscar64") {
      const start = /al C:([0-9a-f]+) \.start\b/.exec(fs.readFileSync(built.labelsPath, "utf8"));
      assert.equal(prgEntryAddress(prg), parseInt(start[1], 16));
    }
  });
}

test("T6 e: the same fixture project builds with 64tass and gives the same memory-map report", { skip: !HAVE_64TASS }, async () => {
  const builtinDir = makeProject();
  const tassDir = makeProject({
    toolchain: { kind: "64tass" },
    segments: [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }, { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" }],
  }, {
    "src/main.asm": " * = $0801\n .dsection code\n * = $2000\n .dsection sprites\n .section code\nstart: lda #1\n sta $d020\n jmp start\n .send\n .section sprites\nspr: .fill 64, $ff\n .send\n",
  });
  const builtin = payload(await project({ op: "build", dir: builtinDir }));
  const tass = payload(await project({ op: "build", dir: tassDir }));
  assert.equal(tass.diagnostics.filter((d) => d.severity === "error").length, 0);
  assert.equal(tass.tools[0].name, "64tass");
  assert.match(tass.tools[0].version, /^\d+\.\d+/);
  assert.equal(tass.ok, true);
  // The fixtures put code at $0801 for 64tass; compare sizes of the sprite segment and label sets.
  assert.deepEqual(tass.memoryMap.segments[1], builtin.memoryMap.segments[1]);
  assert.equal(fs.readFileSync(tass.labelsPath, "utf8").includes(".spr"), true);
});

const VARIABLE_SOURCES = {
  builtin: ["src/main.asm", " .segment code\nlives = $02\nlimit = 2063\nstart lda #3\nl inc lives\n jmp l\n"],
  "64tass": ["src/main.asm", " * = $080d\nlives = $02\nlimit = 2063\nstart lda #3\nl inc lives\n jmp l\n"],
  ca65: ["src/main.asm", "lives = $02\nlimit = 2063\n.segment \"code\"\nstart: lda #3\nl: inc lives\n jmp l\n"],
};
for (const [toolchain, [entry, source]] of Object.entries(VARIABLE_SOURCES)) {
  test(`a ${toolchain} project has the names defined with = in its label file`, { skip: !STARTERS[toolchain] }, async () => {
    const dir = makeProject({ toolchain: { kind: toolchain }, entry, segments: [{ name: "code", start: 0x080d, end: 0x0fff, kind: "code" }] }, { [entry]: source });
    const built = payload(await project({ op: "build", dir }));
    assert.equal(built.ok, true, JSON.stringify(built));
    // The label `l` is at the address that `limit` holds as a number.
    assert.equal(fs.readFileSync(built.labelsPath, "utf8"), `${CONSTANTS_HEADING}\nal C:0002 .lives\nal C:080f .limit\n${LABELS_HEADING}\nal C:080d .start\nal C:080f .l\n`);
  });
}

test("the label file lists constants below a heading of their own, and a label once", () => {
  assert.equal(viceLabelText(new Map([["a", 5], ["loop", 0x0810]]), new Map([["a", 5], ["z", 5], ["limit", 0x0810]])),
    `${CONSTANTS_HEADING}\nal C:0005 .z\nal C:0810 .limit\n${LABELS_HEADING}\nal C:0005 .a\nal C:0810 .loop\n`);
  assert.equal(viceLabelText(new Map([["a", 5]])), "al C:0005 .a\n");
});

const tassRequest = (dir) => ({ projectDir: fs.realpathSync(dir), entry: "src/main.asm" });

test("review 2: 64tass sources may not read files outside the project", () => {
  const dir = makeProject({}, { "src/main.asm": ' .include "/etc/hostname"\n' });
  assert.throws(() => checkTassInputs(tassRequest(dir)), /outside the project directory/);
  fs.writeFileSync(path.join(dir, "src/main.asm"), ' .binary "../../../../etc/hostname"\n');
  assert.throws(() => checkTassInputs(tassRequest(dir)), /outside the project directory/);
  fs.writeFileSync(path.join(dir, "src/main.asm"), " .include FILE_NAME\n");
  assert.throws(() => checkTassInputs(tassRequest(dir)), /plain string literal/);
  fs.writeFileSync(path.join(dir, "src/main.asm"), ' .include "inc.asm"\n');
  fs.writeFileSync(path.join(dir, "src/inc.asm"), 'x .binclude "/etc/hostname"\n');
  assert.throws(() => checkTassInputs(tassRequest(dir)), /inc\.asm:1/);
  fs.symlinkSync("/etc/hostname", path.join(dir, "src/link.bin"));
  fs.writeFileSync(path.join(dir, "src/main.asm"), ' .binary "link.bin"\n');
  assert.throws(() => checkTassInputs(tassRequest(dir)), /outside the project directory/);
  fs.writeFileSync(path.join(dir, "src/inc.asm"), "nop\n");
  fs.writeFileSync(path.join(dir, "src/main.asm"), ' .include "inc.asm"\n');
  assert.doesNotThrow(() => checkTassInputs(tassRequest(dir)));
});

test("review 2b: 64tass .binary accepts a project file and refuses a path or trailing text that names another file", () => {
  const dir = makeProject({}, { "src/main.asm": ' .binary "ok.bin"\n', "src/ok.bin": "x" });
  assert.doesNotThrow(() => checkTassInputs(tassRequest(dir)));
  for (const line of [' .binary "../../../../etc/hostname"', ' .binary "ok.bin"/"../../../../etc/hostname"', ' .binary "../../../../etc/hostname")', ' .binary "ok.bin" / "/etc/hostname"']) {
    fs.writeFileSync(path.join(dir, "src/main.asm"), `${line}\n`);
    assert.throws(() => checkTassInputs(tassRequest(dir)), /outside the project directory|plain string literal/, line);
  }
});

test("review 1: a symbolic link as output directory or output file is refused", async () => {
  const dir = makeProject();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "gd2-out-"));
  fs.symlinkSync(elsewhere, path.join(dir, "build"));
  assert.equal((await project({ op: "build", dir })).isError, true);
  fs.rmSync(path.join(dir, "build"));
  fs.mkdirSync(path.join(dir, "build"));
  fs.symlinkSync(path.join(elsewhere, "x.prg"), path.join(dir, "build", "demo.prg"));
  assert.equal((await project({ op: "build", dir })).isError, true);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("review 3: output outside every declared segment, or under an unknown name, is an error", () => {
  const placed = parseTassMap(fs.readFileSync(path.join(FIXTURES, "64tass-1.60-map.txt"), "utf8"));
  const segments = [
    { name: "code", start: 0xc000, end: 0xc0ff, kind: "code" },
    { name: "gfx", start: 0x2000, end: 0x203f, kind: "sprites" },
  ];
  const map = buildMemoryMap({ segments, placed, vicBank: 0, port01Plan: [{ phase: "run", value: 0x37 }] });
  const undeclared = map.findings.filter((f) => f.code === "undeclared");
  assert.deepEqual(undeclared.map((f) => [f.segment, f.address]), [[undefined, "$0801"], ["sprites", "$2000"]]);
  assert.match(undeclared[0].message, /17 bytes of output at \$0801-\$0811 are not in any declared segment/);
  assert.match(undeclared[1].message, /sprites, which is not a segment/);
});

test("review 4/5: init refuses an existing project.json; a corrupt ledger is an error and is kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gd2-init-"));
  fs.writeFileSync(path.join(dir, "project.json"), "{}");
  assert.equal((await project({ op: "init", dir, name: "game" })).isError, true);
  assert.equal(fs.existsSync(path.join(dir, "c64project.json")), false);
  const built = makeProject();
  fs.writeFileSync(path.join(built, "project.json"), "{ not json");
  assert.equal((await project({ op: "build", dir: built })).isError, true);
  assert.equal((await project({ op: "status", dir: built })).isError, true);
  assert.equal(fs.readFileSync(path.join(built, "project.json"), "utf8"), "{ not json");
  assert.deepEqual(fs.readdirSync(built).filter((f) => f.endsWith(".tmp")), []);
});

test("review 6: a build, passed or failed, leaves the labels and segments of the running program", async () => {
  const dir = makeProject();
  setViceSymbols([["running", 0x1234]]);
  setProgramSegments([{ name: "old", start: 0x1200, end: 0x12ff }]);
  const unchanged = () => {
    assert.equal(getSymbolAddress("running"), 0x1234);
    assert.equal(getSymbolAddress("start"), undefined);
    assert.deepEqual(getProgramSegments().map((s) => s.name), ["old"]);
  };
  assert.equal(payload(await project({ op: "build", dir })).ok, true);
  unchanged();
  fs.writeFileSync(path.join(dir, "src/main.asm"), " .segment code\n lda missing\n");
  assert.equal(payload(await project({ op: "build", dir })).ok, false);
  unchanged();
});

test("a build that is refused before the tool starts removes the old PRG and records the failure", async () => {
  const spoil = {
    "missing entry": (dir) => fs.rmSync(path.join(dir, "src/main.asm")),
    "missing tool": (dir) => {
      const file = path.join(dir, "c64project.json");
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), toolchain: { kind: "64tass" } }));
    },
    "include outside the project": (dir) => {
      const file = path.join(dir, "c64project.json");
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), toolchain: { kind: "64tass" } }));
      fs.writeFileSync(path.join(dir, "src/main.asm"), ' .include "../../x.asm"\n');
    },
  };
  const saved = process.env.C64BRIDGE_TOOL_64TASS;
  try {
    for (const [name, change] of Object.entries(spoil)) {
      // Any executable serves as 64tass for the include check, which runs before the tool.
      process.env.C64BRIDGE_TOOL_64TASS = name === "missing tool" ? "/nonexistent/64tass" : process.execPath;
      const dir = makeProject();
      const built = payload(await project({ op: "build", dir, listing: true }));
      assert.equal(built.ok, true);
      change(dir);
      assert.equal((await project({ op: "build", dir })).isError, true, name);
      assert.deepEqual(fs.readdirSync(path.join(dir, "build")), [], name);
      assert.equal(payload(await project({ op: "status", dir })).ledger.lastBuild.ok, false, name);
    }
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_64TASS; else process.env.C64BRIDGE_TOOL_64TASS = saved;
  }
});

test("built-in toolchain: output before the first .segment is checked against the manifest", async () => {
  const segments = [{ name: "code", start: 0xc000, end: 0xc0ff, kind: "code" }];
  const dir = makeProject({ segments }, { "src/main.asm": "* = $9000\n .byte $aa,$bb\n .segment code\nstart: rts\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, false);
  const finding = built.memoryMap.findings.find((f) => f.code === "undeclared");
  assert.equal(finding.address, "$9000");
  assert.match(finding.message, /^2 bytes of output at \$9000-\$9001/);
  assert.equal(built.memoryMap.segments[0].used, 1);
});

test("built-in toolchain: the gap between two * = blocks in different segments is not output", async () => {
  const dir = makeProject({
    segments: [{ name: "main", start: 0xc000, end: 0xc0ff, kind: "code" }, { name: "gfx", start: 0x2000, end: 0x203f, kind: "sprites" }],
  }, { "src/main.asm": "* = $2000\nspr: .fill 64, $ff\n* = $c000\nstart: jmp start\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true, JSON.stringify(built.memoryMap.findings));
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["main", 3], ["gfx", 64]]);
  // Reserved space inside one segment still counts, also at the end.
  const reserved = makeProject({ segments: [{ name: "main", start: 0xc000, end: 0xc0ff, kind: "code" }] }, { "src/main.asm": "* = $c000\nstart: jmp start\n .res 5\n .byte 1\n .res 7\n" });
  assert.equal(payload(await project({ op: "build", dir: reserved })).memoryMap.segments[0].used, 16);
});

test("the build of a cartridge says how it starts, and warns when the test hook has its variables in the ROM", async () => {
  const build = async (hook) => payload(await project({ op: "build", dir: makeProject(
    { segments: [{ name: "rom", start: 0x8000, end: 0x9fff, kind: "code" }] },
    { "src/main.asm": `* = $8000\n .word start, start\n .byte $c3, $c2, $cd, $38, $30\nstart: jmp start\n${hook}\n` },
  ) }));
  const inRom = await build("th_frame: .word 0");
  assert.equal(inRom.ok, true);
  assert.deepEqual(inRom.memoryMap.findings.map((f) => [f.severity, f.code, f.address]), [["warning", "hook_in_rom", "$800C"]]);
  assert.match(inRom.memoryMap.findings[0].message, /counts no frame and shows no input.*test-hook#in-a-cartridge/);
  const inRam = await build("th_frame = $c000");
  assert.deepEqual(inRam.memoryMap.findings, []);
  assert.deepEqual(inRam.start, { load: "$8000", end: "$800B", entry: "$8009", startedBy: "the reset; make a .crt with c64_disk build_image, then c64_program run_crt" });
});

test("the build reports how the PRG starts, and warns when RUN finds no BASIC line at $0801", async () => {
  const segments = [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }];
  const raw = payload(await project({ op: "build", dir: makeProject({ segments }, { "src/main.asm": " .segment code\nstart: lda #5\n sta $d020\n jmp start\n" }) }));
  assert.equal(raw.ok, true);
  assert.deepEqual(raw.memoryMap.findings.map((f) => [f.severity, f.code]), [["warning", "no_start_line"]]);
  const stub = payload(await project({ op: "build", dir: makeProject({ segments }, { "src/main.asm": " .segment code\n .word n, 10\n .byte $9e, \"2061\", 0\nn: .word 0\nstart: rts\n" }) }));
  assert.deepEqual(stub.memoryMap.findings, []);
  assert.deepEqual(stub.start, { load: "$0801", end: "$080D", entry: "$080D", startedBy: "RUN" });
  const other = payload(await project({ op: "build", dir: makeProject() }));
  assert.equal(other.start.entry, "$2000");
  assert.match(other.start.startedBy, /^SYS 8192 on VICE; an Ultimate types RUN/);
});

test("a PRG that covers $D000-$DFFF gets a warning: a loader writes those bytes to the I/O registers", { skip: !HAVE_64TASS }, async () => {
  const at = async (address, size) => {
    const end = address + size - 1;
    const segments = [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }, { name: "gfx", start: address, end, kind: "sprites" }];
    const source = `* = $0801\n .word n, 10\n .text $9e, "2061", 0\nn .word 0\nstart rts\n* = $${address.toString(16)}\n .fill ${size}, $55\n`;
    return payload(await project({ op: "build", dir: makeProject({ toolchain: { kind: "64tass" }, segments, vicBank: address >> 14 }, { "src/main.asm": source }) }));
  };
  for (const address of [0xd000, 0xe000]) { // a PRG is one block, so data at $E000 also fills the I/O area
    const built = await at(address, 64);
    assert.equal(built.ok, true, JSON.stringify(built.memoryMap.findings));
    const finding = built.memoryMap.findings.find((f) => f.code === "io_load");
    assert.equal(finding?.severity, "warning");
    assert.equal(finding.address, "$D000");
    assert.match(finding.message, /VIC-II, SID and CIA registers/);
  }
  assert.equal((await at(0xc000, 64)).memoryMap.findings.some((f) => f.code === "io_load"), false);
});

test("a PRG with initialised bytes in the zero page is refused", async () => {
  const dir = makeProject({ segments: [{ name: "zp", start: 0x02, end: 0x7f, kind: "data" }, { name: "code", start: 0x0801, end: 0x0fff, kind: "code" }] },
    { "src/main.asm": " .segment zp\nptr: .byte 1,2\n .segment code\n .word n, 10\n .byte $9e, \"2061\", 0\nn: .word 0\nstart: rts\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, false);
  assert.equal(built.memoryMap.findings.find((f) => f.code === "system_area").address, "$0002");
  assert.equal(built.prgPath, undefined);
});

test("64tass map: the blocks of a section with a gap or a nested section belong to that section", () => {
  const placed = parseTassMap(fs.readFileSync(path.join(FIXTURES, "64tass-1.60-map-sections.txt"), "utf8"));
  assert.deepEqual(placed.map((p) => [p.name, p.start, p.bytes]), [
    ["main", 0x0805, 1], ["main", 0x0808, 1], ["main", 0x0801, 4], ["main", 0x0809, 2], ["main", 0x0900, 1],
    [undefined, 0x2000, 1], ["vars", 0xc002, 1],
  ].sort((a, b) => a[1] - b[1]));
});

test("64tass: .align and uninitialised variables inside a declared section build", { skip: !HAVE_64TASS }, async () => {
  const dir = makeProject({
    toolchain: { kind: "64tass" },
    segments: [{ name: "main", start: 0x0801, end: 0x0fff, kind: "code" }, { name: "vars", start: 0xc000, end: 0xc0ff, kind: "data" }],
  }, {
    "src/main.asm": "* = $0801\n .dsection main\n* = $c000\n .dsection vars\n .section main\n .word (+), 10\n .null $9e, format(\"%d\", start)\n+ .word 0\nstart lda tab\n rts\n .align 256\ntab .byte 1\n .send\n .section vars\nscore .word ?\nlives .byte 3\n .send\n",
  });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true, JSON.stringify(built.memoryMap.findings));
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["main", 17], ["vars", 1]]);
});

test("review 7: a tool that cannot be started is an execution error, not an option error", { skip: !HAVE_64TASS }, async () => {
  const dir = makeProject({ toolchain: { kind: "64tass" }, segments: [] }, { "src/main.asm": "nop\n" });
  const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gd2-fake-")), "64tass");
  fs.writeFileSync(fake, "#!/nonexistent/interpreter\n", { mode: 0o755 });
  const saved = process.env.C64BRIDGE_TOOL_64TASS;
  process.env.C64BRIDGE_TOOL_64TASS = fake;
  try {
    const result = await project({ op: "build", dir });
    assert.equal(result.metadata?.error?.kind, "execution", JSON.stringify(result).slice(0, 400));
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_64TASS; else process.env.C64BRIDGE_TOOL_64TASS = saved;
  }
});

test("review 8: a toolchain declares named tools, including a Java jar launcher", () => {
  const jar = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gd2-jar-")), "KickAss.jar");
  fs.writeFileSync(jar, "x");
  process.env.GD2_TEST_JAR = jar;
  process.env.GD2_TEST_JAVA = "/bin/echo";
  try {
    const tool = resolveLauncher({ name: "kickass", launcher: { kind: "java-jar", jarEnv: "GD2_TEST_JAR", javaEnv: "GD2_TEST_JAVA" } });
    assert.deepEqual([tool.command, tool.prefixArgs, tool.path], ["/bin/echo", ["-jar", jar], jar]);
    process.env.GD2_TEST_JAR = "relative.jar";
    assert.equal(resolveLauncher({ name: "kickass", launcher: { kind: "java-jar", jarEnv: "GD2_TEST_JAR" } }), undefined);
  } finally {
    delete process.env.GD2_TEST_JAR;
    delete process.env.GD2_TEST_JAVA;
  }
});

test("review 9: diagnose treats banked-in BASIC and KERNAL ROM as known code when only segments exist", () => {
  const memory = new Uint8Array(0x10000);
  memory[0x01] = 0x37;
  const segments = [{ name: "code", start: 0xc000, end: 0xc0ff }];
  for (const pc of [0xa000, 0xe5a8]) {
    assert.equal(diagnoseCrash({ samples: [{ pc, sp: 0xf0 }], memory, stackDepth: 4, segments }).verdict, "running");
  }
  memory[0x01] = 0x34;
  assert.equal(diagnoseCrash({ samples: [{ pc: 0xe5a8, sp: 0xf0 }], memory, stackDepth: 4, segments }).verdict, "pc_outside_code");
});

const GROWN = { segments: [{ name: "code", start: 0x0801, end: 0x1fff, kind: "code" }, { name: "sprites", start: 0x2000, end: 0x23ff, kind: "sprites" }] };
/** A program whose code, `size` bytes of filling included, ends at $080D + size + 15. */
const grownSource = (size, tail = "") => `* = $0801
 .word nl, 10
 .text $9e, "2061", 0
nl: .word 0
start: lda #$01
 sta $0400
 jmp far
 .fill ${size}, $ea
far: lda #$02
 sta $0401
stop: jmp stop
${tail}`;
/** Filling after which the code ends at $1FFF, directly below the sprites. */
const FULL = 0x2000 - 0x080d - 16;

async function buildGrown(kind, source) {
  const dir = makeProject({ toolchain: { kind }, ...GROWN }, { "src/main.asm": source });
  const result = payload(await project({ op: "build", dir }));
  return { ok: result.ok, findings: result.memoryMap.findings.map((f) => [f.severity, f.code, f.address]), messages: result.memoryMap.findings.map((f) => f.message).join("\n"), result };
}

for (const kind of ["builtin", "64tass"]) {
  test(`${kind}: code that grows into the sprite segment fails with the address; full segments build`, { skip: kind === "64tass" && !HAVE_64TASS }, async () => {
    const grown = await buildGrown(kind, grownSource(6200));
    assert.equal(grown.ok, false);
    assert.deepEqual(grown.findings, [["error", "spill", "$2000"]]);
    assert.match(grown.messages, /The block \$0801-\$2054 runs from code into sprites \(sprites\) at \$2000/);
    // Code that ends at the last byte of its segment, followed by the sprites at the first byte of theirs.
    const full = await buildGrown(kind, grownSource(FULL, "* = $2000\nspr: .fill 128, 0\n"));
    assert.deepEqual([full.ok, full.findings], [true, []], full.messages);
    // The same without an origin line: the data was placed there by padding.
    const padded = await buildGrown(kind, grownSource(FULL - 100, " .fill $2000-*, 0\nspr: .fill 128, 0\n"));
    assert.deepEqual([padded.ok, padded.findings], [true, []], padded.messages);
    const apart = await buildGrown(kind, grownSource(100, "* = $2000\nspr: .fill 128, 0\n"));
    assert.deepEqual([apart.ok, apart.findings], [true, []], apart.messages);
    // One data statement over two segments may be intended.
    const blob = await buildGrown(kind, grownSource(FULL - 100, "blob: .fill 200, 0\n"));
    assert.deepEqual([blob.ok, blob.findings], [true, [["warning", "spill", "$2000"]]]);
  });
}

test("64tass: output that a later block replaced is an error for instructions and a warning for data", { skip: !HAVE_64TASS }, async () => {
  const lost = await buildGrown("64tass", grownSource(6200, "* = $2000\nspr: .fill 128, 0\n"));
  assert.equal(lost.ok, false);
  assert.deepEqual(lost.findings, [["error", "overwritten", "$2000"], ["error", "spill", "$2000"]]);
  assert.match(lost.messages, /Output at \$2000-\$2054 was written twice: "spr: \.fill 128, 0" replaced "\.fill 6200, \$ea"/);
  assert.equal(lost.result.prgPath, undefined);
  // A patch of an included file is a known technique.
  const patched = await buildGrown("64tass", grownSource(100, "* = $1000\ntune: .fill 64, $ea\n* = $1003\n nop\n"));
  assert.deepEqual([patched.ok, patched.findings], [true, [["warning", "overwritten", "$1003"]]]);
});

test("64tass listing: statements, continued rows, repeated rows, .logical and .virtual", () => {
  const listing = [";Offset\t;PC\t;Hex\t\t;Monitor\t;Source", "",
    ">0801\t\t0b 08 0a 00\t\t\t .word (+), 10", ".080d\t\ta9 01\t\tlda #$01\tstart lda #$01", ".0817\tc000\ta9 01\t\tlda #$01\txx lda #1",
    ">0002\t\t\t\t\t\tzp .byte ?", ">2000\t\t00 00 00 00 00 00 00 00\t\tspr .fill 128, $00", ">2008\t\t00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00",
    ";\t\t...repeated 6 times (96 bytes)...", ">2078\t\t00 00 00 00 00 00 00 00", ">2080\t\t2a 20\t\t .binary \"a\""].join("\n");
  assert.deepEqual(parseTassListing(listing), [
    { start: 0x0801, end: 0x0804, instruction: false, text: ".word (+), 10" },
    { start: 0x080d, end: 0x080e, instruction: true, text: "start lda #$01" },
    { start: 0x0817, end: 0x0818, instruction: true, text: "xx lda #1" },
    { start: 0x2000, end: 0x207f, instruction: false, text: "spr .fill 128, $00" },
    { start: 0x2080, end: 0x2081, instruction: false, text: '.binary "a"' },
  ]);
  // Without .logical and .virtual there is no column for the program counter.
  assert.deepEqual(parseTassListing(">0801\t0b 08\t\t\t .word nl\n.0803\ta9 01\t\tlda #$01\tstart: lda #$01\n"), [
    { start: 0x0801, end: 0x0802, instruction: false, text: ".word nl" },
    { start: 0x0803, end: 0x0804, instruction: true, text: "start: lda #$01" },
  ]);
});

test("memory map: code that runs into a data segment is a warning, and named output is checked by its own range", () => {
  const segments = [{ name: "code", start: 0x1000, end: 0x10ff, kind: "code" }, { name: "tables", start: 0x1100, end: 0x11ff, kind: "data" }];
  const map = (placed, written) => buildMemoryMap({ segments, placed, written, vicBank: 0, port01Plan: [{ phase: "run", value: 0x37 }] }).findings.map((f) => [f.severity, f.code]);
  const written = [{ start: 0x1000, end: 0x10fe, instruction: false, text: ".fill" }, { start: 0x10ff, end: 0x1101, instruction: true, text: "jmp x" }];
  assert.deepEqual(map([{ start: 0x1000, end: 0x1101, bytes: 0x102 }], written), [["warning", "spill"]]);
  const named = [{ start: 0x1000, end: 0x10ff, instruction: true, text: "a" }, { start: 0x1100, end: 0x1101, instruction: true, text: "b" }];
  assert.deepEqual(map([{ name: "code", start: 0x1000, end: 0x10ff, bytes: 256 }, { name: "tables", start: 0x1100, end: 0x1101, bytes: 2 }], named), []);
});

test("a 64tass build reports real warnings and not the spelling of lsr without an operand", { skip: !HAVE_64TASS }, async () => {
  const build = async (tail) => payload(await project({ op: "build", dir: makeProject({ toolchain: { kind: "64tass" } }, { "src/main.asm": `* = $c000\nstart: nop\n${" lsr\n asl\n".repeat(5)}${tail}` }) }));
  const plain = await build(" rts\n");
  assert.deepEqual([plain.ok, plain.diagnostics], [true, []]);
  const real = await build(" jmp ($12ff)\n");
  assert.deepEqual(real.diagnostics.map((d) => [d.severity, d.line]), [["warning", 13]]);
});
