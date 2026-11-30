import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { parseTassOutput, parseTassMap, tassArguments } from "../src/project/adapters/tass64.js";
import { findExecutable } from "../src/project/toolchain.js";
import { parseManifest } from "../src/project/manifest.js";
import { diagnoseCrash } from "../src/testing/crashDiagnosis.js";
import { getProgramSegments, getSymbolAddress, clearViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { createLogger } from "./meta/helpers.mjs";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "gd2", "toolchains");
const HAVE_64TASS = findExecutable("64tass") !== undefined;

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

test("T6: a successful build loads the labels and the segments for diagnose", async () => {
  clearViceSymbols();
  const dir = makeProject();
  assert.equal(payload(await project({ op: "build", dir })).ok, true);
  assert.equal(getSymbolAddress("start"), 0xc000);
  const segments = getProgramSegments();
  assert.deepEqual(segments.map((s) => s.name), ["code", "sprites"]);
  const memory = new Uint8Array(0x10000);
  memory[0x2010] = 0xea;
  const report = diagnoseCrash({ samples: [{ pc: 0x2010, sp: 0xf0 }], memory, stackDepth: 4, segments: [{ name: "code", start: 0xc000, end: 0xc0ff }] });
  assert.equal(report.verdict, "pc_outside_code");
  const named = diagnoseCrash({ samples: [{ pc: 0xc004, sp: 0xf0 }], memory, stackDepth: 4, segments });
  assert.equal(named.pc.segment, "code");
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
  const files = { prg: "/o/a.prg", labels: "/o/a.lbl", map: "/o/a.map" };
  const args = tassArguments(request({ defines: { DEBUG: 1 } }), files);
  assert.deepEqual(args, ["-q", "--no-caret-diag", "--vice-labels", "-C", "-Wall", "-D", "DEBUG=1", "-l", "/o/a.lbl", "--map=/o/a.map", "-o", "/o/a.prg", "src/main.asm"]);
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
  assert.deepEqual(created.files, ["c64project.json", "src/main.asm", "project.json"]);
  const built = payload(await project({ op: "build", dir, listing: true }));
  assert.equal(built.ok, true);
  assert.equal(built.tools[0].name, "builtin");
  assert.match(built.tools[0].version, /^0\.\d+\.\d+/);
  assert.ok(fs.readFileSync(built.listingPath, "utf8").includes("sta $d020"));
  const status = payload(await project({ op: "status", dir }));
  assert.equal(status.ledger.lastBuild.ok, true);
  assert.equal(status.ledger.baseline.code, 8);
  assert.ok(status.tools.some((t) => t.name === "builtin"));
  const again = await project({ op: "init", dir, name: "game" });
  assert.equal(again.isError, true);
});

test("T6 e: the same fixture project builds with 64tass and gives the same memory-map report", { skip: !HAVE_64TASS }, async () => {
  const builtinDir = makeProject();
  const tassDir = makeProject({ toolchain: { kind: "64tass" } }, {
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
