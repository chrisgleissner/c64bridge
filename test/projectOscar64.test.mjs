import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import {
  checkOscar64Inputs, oscar64Adapter, oscar64Arguments, oscar64Options, parseOscar64Map, parseOscar64Output,
} from "../src/project/adapters/oscar64.js";
import { createLogger } from "./meta/helpers.mjs";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "gd2", "toolchains");
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
// The error and warning fixtures were recorded with the project at this directory.
const RECORDED_PROJECT = "/tmp/o64fx/proj";

// Real-build tests use the operator variable when it is set, else the oscar64 of the developer checkout (HOME is hermetic in tests) when it
// exists, and are skipped otherwise. The variable is set only while such a test runs and restored afterwards.
const LOCAL_OSCAR64 = path.join(os.userInfo().homedir, "oscar64", "bin", "oscar64");
const OSCAR64_PATH = process.env.C64BRIDGE_TOOL_OSCAR64 ?? (fs.existsSync(LOCAL_OSCAR64) ? LOCAL_OSCAR64 : undefined);
const HAVE_OSCAR64 = OSCAR64_PATH !== undefined && path.isAbsolute(OSCAR64_PATH) && fs.existsSync(OSCAR64_PATH);
async function withOscar64(body) {
  const saved = process.env.C64BRIDGE_TOOL_OSCAR64;
  process.env.C64BRIDGE_TOOL_OSCAR64 = OSCAR64_PATH;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_OSCAR64;
    else process.env.C64BRIDGE_TOOL_OSCAR64 = saved;
  }
}

const symlinkTest = process.platform === "win32" ? { skip: true } : {};

const context = () => ({
  client: { getAvailableBackends: () => ["vice"] },
  platform: { id: "vice", features: [], limitedFeatures: [] },
  rag: {},
  logger: createLogger(),
  setPlatform() {},
});
const project = (args) => toolRegistry.invoke("c64_project", args, context());
const payload = (result) => JSON.parse(result.content[0].text);

const MAIN = "#include <c64/vic.h>\n#include \"util.h\"\nchar blob[] = {\n#embed \"../data/blob.bin\"\n};\nint main(void) {\n  vic.color_border = twice(blob[0]);\n  for (;;) {}\n  return 0;\n}\n";
const UTIL_H = "#pragma once\nint twice(int x);\n#pragma compile(\"util.c\")\n";
const UTIL_C = "#include \"util.h\"\nint twice(int x) { return x * 2; }\n";
const SEGMENTS = [{ name: "code", start: 0x0801, end: 0x9fff, kind: "code" }];
const FILES = { "src/main.c": MAIN, "src/util.h": UTIL_H, "src/util.c": UTIL_C, "data/blob.bin": Buffer.of(1, 2, 3, 4) };

function makeProject(options, files = FILES, manifestPatch = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-project-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  const manifest = {
    name: "demo",
    toolchain: { kind: "oscar64", ...(options ? { options } : {}) },
    sources: Object.keys(files).filter((f) => /\.(c|cpp)$/.test(f)),
    entry: "src/main.c",
    segments: SEGMENTS,
    vicBank: 0,
    ...manifestPatch,
  };
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify(manifest));
  return dir;
}

const request = (options, extra = {}) => ({
  projectDir: os.tmpdir(), entry: "src/main.c", segments: SEGMENTS,
  manifest: { toolchain: { kind: "oscar64", ...(options ? { options } : {}) }, sources: ["src/main.c"], entry: "src/main.c", segments: SEGMENTS },
  ...extra,
});

test("[A:TOOL-906] oscar64 adapter: recorded errors give project-relative file, line, column and severity", () => {
  const { diagnostics, unparsed } = parseOscar64Output(fixture("oscar64-1.32.273-errors.txt"), RECORDED_PROJECT);
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.column, d.severity, d.tool]), [
    ["src/broken.h", 2, 9, "error", "oscar64"],
    ["src/bad.c", 4, 22, "error", "oscar64"],
    ["src/bad.c", 5, 11, "error", "oscar64"],
  ]);
  assert.equal(diagnostics[0].message, "error 3005: Unknown identifier 'also_missing'");
  assert.deepEqual(unparsed, []);
});

test("[A:TOOL-906] oscar64 adapter: a recorded warning is a warning, and a path outside the project stays absolute", () => {
  const { diagnostics } = parseOscar64Output(fixture("oscar64-1.32.273-warning.txt"), RECORDED_PROJECT);
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.column, d.severity]), [["src/warn.c", 1, 27, "warning"]]);
  assert.match(diagnostics[0].message, /warning 2001: Integer constant truncated/);
  const outside = parseOscar64Output("/opt/oscar64/include/c64/vic.h(3, 1) : error 3005: Unknown identifier 'q'\n", RECORDED_PROJECT);
  assert.equal(outside.diagnostics[0].file, "/opt/oscar64/include/c64/vic.h");
  const sibling = parseOscar64Output("/tmp/o64fx/proj-other/a.c(1, 2) : error 3005: x\n", RECORDED_PROJECT);
  assert.equal(sibling.diagnostics[0].file, "/tmp/o64fx/proj-other/a.c");
});

test("[A:TOOL-906] oscar64 adapter: command-line errors have no file, and other lines are returned unparsed", () => {
  const { diagnostics, unparsed } = parseOscar64Output(fixture("oscar64-1.32.273-cmdline.txt"), RECORDED_PROJECT);
  assert.deepEqual(diagnostics.map((d) => [d.file, d.line, d.column, d.severity]), [["", 0, undefined, "error"], ["", 0, undefined, "error"]]);
  assert.match(diagnostics[0].message, /error 3004: Invalid command line argument '-o'/);
  assert.deepEqual(unparsed, []);
  assert.deepEqual(parseOscar64Output("something odd\n", RECORDED_PROJECT).unparsed, ["something odd"]);
});

test("[A:TOOL-906] oscar64 adapter: map sections give placed ranges with the end made inclusive", () => {
  assert.deepEqual(parseOscar64Map(fixture("oscar64-1.32.273-map.txt")), [
    { start: 0x0880, end: 0x0889, bytes: 0x0a },
    { start: 0x088a, end: 0x088e, bytes: 5 },
    { start: 0x0890, end: 0x8fff, bytes: 0x9000 - 0x0890 },
    { start: 0x9000, end: 0x9fff, bytes: 0x1000 },
    { start: 0x0801, end: 0x0852, bytes: 0x52 },
  ]);
  const rows = "sections\n0880 - 0880 : DATA, empty\n0200 - 0300 : ZEROPAGE, zeropage\n0300 - 0310 : SSTACK, sstack\n0400 - 0410 : BSS, bss\n\nregions\n0500 - 0510 : DATA, other\n";
  assert.deepEqual(parseOscar64Map(rows), [{ start: 0x400, end: 0x40f, bytes: 16 }]);
  assert.deepEqual(parseOscar64Map(""), []);
});

test("[A:TOOL-906] oscar64 adapter: the label file gives the labels", () => {
  const labels = oscar64Adapter.parseLabels(fixture("oscar64-1.32.273-labels.txt"));
  assert.equal(labels.get("main"), 0x0880);
  assert.equal(labels.get("blob"), 0x088b);
  assert.equal(labels.get("startup"), 0x0801);
});

test("[A:TOOL-906] oscar64 adapter: arguments come from a fixed table and options are validated", () => {
  const files = { prg: "/w/out.prg" };
  assert.deepEqual(oscar64Arguments(oscar64Options(request()), "src/main.c", files), ["-n", "-g", "-o=/w/out.prg", "src/main.c"]);
  assert.deepEqual(oscar64Arguments(oscar64Options(request({ optimize: "Os", defines: { DEBUG: 1, MODE: "fast" } })), "src/main.c", files),
    ["-n", "-g", "-Os", "-dDEBUG=1", "-dMODE=fast", "-o=/w/out.prg", "src/main.c"]);
  for (const level of ["O0", "O1", "O2", "O3", "Os"]) assert.ok(oscar64Arguments(oscar64Options(request({ optimize: level })), "src/main.c", files).includes(`-${level}`));
  const cpp = request(undefined, { entry: "src/main.cpp", manifest: { toolchain: { kind: "oscar64" }, sources: ["src/main.cpp"], entry: "src/main.cpp", segments: SEGMENTS } });
  assert.deepEqual(oscar64Arguments(oscar64Options(cpp), "src/main.cpp", files), ["-n", "-g", "-pp", "-o=/w/out.prg", "src/main.cpp"]);

  assert.throws(() => oscar64Options(request({ path: "/bin/sh" })), /Unknown oscar64 option path; allowed: optimize, defines/);
  assert.throws(() => oscar64Options(request({ optimize: "O4" })), /optimize must be one of/);
  assert.throws(() => oscar64Options(request({ optimize: "-e" })), /optimize must be one of/);
  assert.throws(() => oscar64Options(request({ optimize: 2 })), /optimize must be one of/);
  assert.throws(() => oscar64Options(request({ defines: { X: "1; rm -rf /" } })), /plain name/);
  assert.throws(() => oscar64Options(request({ defines: { "X y": 1 } })), /plain name/);
  assert.throws(() => oscar64Options(request({ defines: [] })), /must be an object/);
  for (const value of [null, true, {}, [1]]) assert.throws(() => oscar64Options(request({ defines: { X: value } })), /number or a string/);
  const entry = (name) => request(undefined, { entry: name, manifest: { toolchain: { kind: "oscar64" }, sources: [name], entry: name, segments: SEGMENTS } });
  assert.throws(() => oscar64Options(entry("src/main.asm")), /entry must be a \.c or \.cpp file/);
  assert.throws(() => oscar64Options(entry("src/main")), /entry must be a \.c or \.cpp file/);
});

// A fake compiler installation: <dir>/oscar/bin/oscar64 with <dir>/oscar/include. The checker derives the include
// directory from the resolved tool, so the operator variable points at it while a check runs.
function withFakeCompiler(dir, body) {
  const root = path.join(dir, "oscar");
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.mkdirSync(path.join(root, "include", "c64"), { recursive: true });
  fs.writeFileSync(path.join(root, "bin", "oscar64"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(root, "include", "c64", "vic.h"), "int vic;\n");
  fs.writeFileSync(path.join(root, "include", "system.bin"), "x");
  fs.writeFileSync(path.join(root, "secret.bin"), "compiler directory file\n");
  const saved = process.env.C64BRIDGE_TOOL_OSCAR64;
  process.env.C64BRIDGE_TOOL_OSCAR64 = path.join(root, "bin", "oscar64");
  try {
    return body();
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_OSCAR64;
    else process.env.C64BRIDGE_TOOL_OSCAR64 = saved;
  }
}

function inputsProject(files, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-inputs-"));
  fs.mkdirSync(path.join(dir, "outside"));
  fs.writeFileSync(path.join(dir, "outside", "secret.h"), "int secret;\n");
  fs.writeFileSync(path.join(dir, "x.bin"), "outside the project\n");
  const root = path.join(dir, "proj");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  fs.mkdirSync(root, { recursive: true });
  const req = request(options, { projectDir: fs.realpathSync(root), outDir: path.join(fs.realpathSync(root), "build"), entry: "src/main.c" });
  req.dir = dir;
  return req;
}

const check = (req) => withFakeCompiler(req.dir, () => checkOscar64Inputs(req));

test("[A:TOOL-906] oscar64 adapter: sources may not read files outside the project", () => {
  const refuse = (files, pattern, label) => assert.throws(() => check(inputsProject(files)), pattern, label ?? JSON.stringify(files));
  refuse({ "src/main.c": "#include \"../../outside/secret.h\"\n" }, /outside the project directory/);
  refuse({ "src/main.c": "  #  include \"/etc/passwd\"\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#include HEADER\n" }, /#include must name its file with a plain string literal/);
  refuse({ "src/main.c": "#pragma compile(\"../../outside/secret.h\")\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#pragma compile(FILE)\n" }, /#pragma compile must name its file with a plain string literal/);
  refuse({ "src/main.c": "#pragma  compile( \"/etc/hostname\" )\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#embed \"../../outside/secret.h\"\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#embed 16 4 lzo \"/etc/passwd\"\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#embed ctm_chars FILE\n" }, /not an #embed format word/);
  refuse({ "src/main.c": "#embed 4 SIZE \"ok.bin\"\n", "src/ok.bin": "x" }, /not an #embed format word/);
  refuse({ "src/main.c": "#include \"lib.h\"\n", "src/lib.h": "#embed \"../../outside/secret.h\"\n" }, /src\/lib\.h:1: .*outside the project directory/);
  refuse({ "src/main.c": "#pragma compile(\"lib.c\")\n", "src/lib.c": "#include \"../../outside/secret.h\"\n" }, /src\/lib\.c:1: .*outside the project directory/);
});

test("[A:TOOL-906] review: a macro in the #embed words, which could expand to a file name, is refused", () => {
  const req = (line) => inputsProject({ "src/main.c": `${line}\n`, "src/ok.bin": "x" });
  assert.throws(() => check(req("#embed MACRO \"ok.bin\"")), /MACRO is not an #embed format word/);
  assert.throws(() => check(req("#embed lzo MACRO \"ok.bin\"")), /MACRO is not an #embed format word/);
  assert.throws(() => check(req("#embed lzo 4 \"ok.bin\"")), /not an #embed format word|must name/);
  for (const word of ["rle", "lzo", "word", "ctm_chars", "ctm_material", "ctm_attr1", "ctm_attr2", "ctm_tiles8", "ctm_tiles8sw", "ctm_tiles16", "ctm_map8", "ctm_map16", "spd_sprites", "spd_tiles"]) {
    check(req(`#embed 0x10 4 ${word} word "ok.bin"`));
  }
});

test("[A:TOOL-906] review: comments and line continuations do not hide a directive", () => {
  const refuse = (text, pattern) => assert.throws(() => check(inputsProject({ "src/main.c": text })), pattern, text);
  refuse("/* c */ #include \"../../outside/secret.h\"\n", /outside the project directory/);
  refuse("/* a\n b */ #embed \"../../outside/secret.h\"\n", /outside the project directory/);
  refuse("#in\\\nclude \"../../outside/secret.h\"\n", /outside the project directory/);
  refuse("#include \\\n  \"../../outside/secret.h\"\n", /outside the project directory/);
  refuse("#embed 4 \\\n lzo \\\n \"../../outside/secret.h\"\n", /outside the project directory/);
  refuse("#pragma compile(\\\n\"../../outside/secret.h\")\n", /outside the project directory/);
  refuse("#include /* \"ok.h\" */ \"../../outside/secret.h\" // \"ok.h\"\n", /outside the project directory/);
  refuse("int a; #include \"../../outside/secret.h\"\n", /must start its line/);
  refuse("int a; /* x */ #embed \"ok.bin\"\n", /must start its line/);
  refuse("#define X 1 #pragma compile(\"ok.c\")\n", /must start its line/);
  refuse("#line 5 \"../../outside/other.c\"\n#pragma compile(\"x.c\")\n", /#line with a file name/);
  refuse("#include \"a\\\\b.h\"\n", /backslash/);
  // comments that hide text are not directives
  check(inputsProject({ "src/main.c": "// #include \"../../outside/secret.h\"\n/* #embed \"../../outside/secret.h\" */\nchar s[] = \"#include \\\"../x\\\"\";\n" }));
  check(inputsProject({ "src/main.c": "#embed 4 \\\n \"ok.bin\"\n#include \"ok.h\" /* c */ // d\n", "src/ok.bin": "x", "src/ok.h": "int a;\n" }));
});

test("[A:TOOL-906] review: the compiler runs in a work directory, so its lookup relative to the working directory is checked there", () => {
  // The work directory is <project>/build/<work>; a name that climbs three levels from src/a/b/ stays in the project
  // for the including file but leaves it from the work directory, where the compiler looks first.
  const req = inputsProject({ "src/main.c": "#include \"a/b/inc.h\"\n", "src/a/b/inc.h": "#embed \"../../../x.bin\"\n" });
  assert.throws(() => check(req), /src\/a\/b\/inc\.h:1: .*outside the project directory/);
  assert.equal(fs.existsSync(path.join(req.projectDir, "..", "x.bin")), true);
});

test("[A:TOOL-906] review: angle-bracket names must exist in the compiler include directory", () => {
  const refuse = (text, pattern) => assert.throws(() => check(inputsProject({ "src/main.c": text, "src/ok.bin": "x" })), pattern, text);
  refuse("#include <../../outside/not-checked.h>\n", /outside the include directory|not allowed/);
  refuse("#include <../x.h>\n", /not allowed/);
  refuse("#include </etc/passwd>\n", /not allowed/);
  refuse("#include <c64\\vic.h>\n", /backslash/);
  refuse("#embed lzo <../../x.bin>\n", /not allowed/);
  refuse("#embed </etc/hostname>\n", /not allowed/);
  refuse("#include <nosuch.h>\n", /not found in the compiler include directory/);
  refuse("#embed <src/ok.bin>\n", /not found in the compiler include directory/);
  check(inputsProject({ "src/main.c": "#include <c64/vic.h>\n#embed <system.bin>\n#embed 1 lzo <system.bin>\n" }));
});

test("[A:TOOL-906] review: quoted names are checked against the including directory and the compiler directories", () => {
  const refuse = (files, pattern) => assert.throws(() => check(inputsProject(files)), pattern, JSON.stringify(files));
  // the compiler looks in the directory above its bin directory too: ../.. from there is the home of the tool
  refuse({ "src/main.c": "#embed \"secret.bin\"\n" }, /outside the project directory/);
  refuse({ "src/main.c": "#embed \"../x.bin\"\n" }, /outside the project directory|x\.bin/);
  check(inputsProject({ "src/main.c": "#include \"c64/vic.h\"\n#embed \"system.bin\"\n#include \"missing.h\"\n#include \"../other.h\"\n", "other.h": "int o;\n" }));
});

test("[A:TOOL-906] review: names follow a strict grammar, so no search base can reach another file through ./, // or ..", () => {
  const refuse = (text, pattern = /not a plain relative path/) => {
    const files = { "src/main.c": "#include \"a/b/c.h\"\n", "src/a/b/c.h": `${text}\n`, "src/ok.bin": "x" };
    assert.throws(() => check(inputsProject(files)), pattern, text);
  };
  // each of these reaches ../x.bin (outside the project) from the compiler's working directory
  refuse("#include \"./../../../x.bin\"");
  refuse("#include \".//../../../x.bin\"");
  refuse("#embed \"./../../../x.bin\"");
  refuse("#embed \"././x.bin\"");
  refuse("#include \"a//b.h\"");
  refuse("#include \"a/./b.h\"");
  refuse("#include \"a/../b.h\"");
  refuse("#include \"a/\"");
  refuse("#include \"dir name/b.h\"");
  refuse("#pragma compile(\"./x.c\")");
  refuse("#pragma compile(\"a/../x.c\")");
  refuse("#embed <./x.bin>", /not allowed|not a plain relative path/);
  refuse("#embed <a/./x.bin>", /not allowed|not a plain relative path/);
  // every existing candidate of every search base must be inside the project or the include directory
  refuse("#embed \"../../../x.bin\"", /outside the project directory/);
  check(inputsProject({ "src/main.c": "#include \"a/b/c.h\"\n", "src/a/b/c.h": "#include \"../../../src/ok.h\"\n#embed \"../../ok.bin\"\n", "src/ok.h": "int ok;\n", "src/ok.bin": "x" }));
});

test("[A:TOOL-906] review: a macro that replaces an #embed word, or an include directive name, is refused in every scanned file", () => {
  const refuse = (files, pattern = /may not define or undefine/) => assert.throws(() => check(inputsProject({ "src/ok.bin": "x", ...files })), pattern, JSON.stringify(files));
  for (const word of ["rle", "lzo", "word", "ctm_chars", "ctm_material", "ctm_tiles16", "spd_sprites", "include", "embed", "pragma", "compile"]) {
    const isWord = !["include", "embed", "pragma", "compile"].includes(word);
    const use = isWord ? `#embed ${word} "ok.bin"\n` : "";
    refuse({ "src/main.c": `#define ${word} "/etc/hostname"\n${use}` });
    refuse({ "src/main.c": `#include "defs.h"\n${use}`, "src/defs.h": `# define ${word} "/etc/hostname"\n` });
    refuse({ "src/main.c": `#include "defs.h"\n${use}`, "src/defs.h": `#include "inner.h"\n`, "src/inner.h": `#define ${word} "/etc/hostname"\n` });
    refuse({ "src/main.c": `#undef ${word}\n` });
    refuse({ "src/main.c": `#define ${word}(x) x\n` });
  }
  refuse({ "src/main.c": "#assign lzo 1\n" });
  refuse({ "src/main.c": "#pragma compile(\"lib.c\")\n", "src/lib.c": "/* c */ #define rle \"/etc/hostname\"\n" }, /must start its line|may not define/);
  assert.throws(() => oscar64Options(request({ defines: { rle: 1 } })), /may not define or undefine/);
  check(inputsProject({ "src/main.c": "#define SIZE 4\n#define lzoish 1\n#undef SIZE\n#embed lzo \"ok.bin\"\n", "src/ok.bin": "x" }));
});

test("[A:TOOL-906] review: without the compiler directories, names that could need them are refused", () => {
  const req = (text) => inputsProject({ "src/main.c": text, "src/ok.bin": "x", "src/ok.h": "int a;\n" });
  assert.throws(() => checkOscar64Inputs(req("#include <c64/vic.h>\n"), null), /cannot locate the oscar64 installation/);
  assert.throws(() => checkOscar64Inputs(req("#embed \"ok.bin\"\n"), null), /cannot locate the oscar64 installation/);
  assert.throws(() => checkOscar64Inputs(req("#include \"ok.h\"\n"), null), /cannot locate the oscar64 installation/);
  checkOscar64Inputs(req("int a;\n#pragma compile(\"ok.h\")\n"), null);
});

test("[A:TOOL-906] oscar64 adapter: plain includes, system headers, embeds and comments are accepted", () => {
  const req = inputsProject({
    "src/main.c": "#include <c64/vic.h>\n#include \"lib.h\" // part\n#include \"c64/vic.h\"\n"
      + "// #include \"../../outside/secret.h\"\n#embed <system.bin>\n#embed \"data.bin\"\n#embed 4 2 \"data.bin\"\n#embed 0x10 lzo \"data.bin\"\n"
      + "#embed ctm_chars \"data.bin\"\n#pragma compile(\"lib.c\")\n#pragma once\n#pragma stacksize(512)\nint a;\n",
    "src/lib.h": "#include \"main.h\"\n#pragma compile(\"missing.c\")\n",
    "src/lib.c": "#include \"lib.h\"\n",
    "src/data.bin": "0123456789",
  });
  check(req);
});

test("[A:TOOL-906] oscar64 adapter: an embedded file is checked but not scanned as source", () => {
  check(inputsProject({ "src/main.c": "#embed \"data.bin\"\n", "src/data.bin": "#include \"../../outside/secret.h\"\n" }));
});

test("[A:TOOL-906] review: links cannot lead a quoted, embedded or compiled file out of the project", symlinkTest, () => {
  const link = (req, name, target) => fs.symlinkSync(target, path.join(req.projectDir, "src", name));
  const outside = (req) => path.join(req.dir, "outside");
  let req = inputsProject({ "src/main.c": "#include \"link/../x.h\"\n" });
  fs.writeFileSync(path.join(req.dir, "outside", "x.h"), "int x;\n");
  fs.mkdirSync(path.join(req.dir, "outside", "deep"));
  fs.writeFileSync(path.join(req.projectDir, "x.h"), "int inside;\n");
  link(req, "link", path.join(outside(req), "deep"));
  assert.throws(() => check(req), /link\/\.\.\/x\.h is not a plain relative path/);

  req = inputsProject({ "src/main.c": "#embed \"dirlink/secret.h\"\n" });
  link(req, "dirlink", outside(req));
  assert.throws(() => check(req), /dirlink\/secret\.h is outside the project directory/);

  req = inputsProject({ "src/main.c": "#pragma compile(\"dirlink/../x.c\")\n" });
  fs.mkdirSync(path.join(req.dir, "outside", "d2"));
  fs.writeFileSync(path.join(req.dir, "outside", "x.c"), "int c;\n");
  link(req, "dirlink", path.join(outside(req), "d2"));
  assert.throws(() => check(req), /not a plain relative path/);

  req = inputsProject({ "src/main.c": "#embed \"filelink.bin\"\n" });
  link(req, "filelink.bin", path.join(outside(req), "secret.h"));
  assert.throws(() => check(req), /filelink\.bin is outside the project directory/);
});

test("[A:TOOL-906] review: the compiler is started in a work directory with an absolute entry", () => {
  const args = oscar64Arguments(oscar64Options(request()), "/p/src/main.c", { prg: "/p/build/.w/out.prg" });
  assert.deepEqual(args, ["-n", "-g", "-o=/p/build/.w/out.prg", "/p/src/main.c"]);
});

test("[A:TOOL-906] review: a refused project never starts the compiler", symlinkTest, async () => {
  const dir = makeProject(undefined, { "src/main.c": "#include \"lib.h\"\nint main(void) { return 0; }\n", "src/lib.h": "/* c */ #embed \"../../outside.bin\"\n" });
  fs.writeFileSync(path.join(dir, "..", "outside.bin"), "secret");
  const marker = path.join(dir, "started");
  fs.mkdirSync(path.join(dir, "fake", "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "fake", "include"));
  const fake = path.join(dir, "fake", "bin", "oscar64");
  fs.writeFileSync(fake, `#!/bin/sh\ncase "$*" in *-o=*) touch '${marker}';; esac\nexit 20\n`, { mode: 0o755 });
  const saved = process.env.C64BRIDGE_TOOL_OSCAR64;
  process.env.C64BRIDGE_TOOL_OSCAR64 = fake;
  try {
    const result = await project({ op: "build", dir });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), /outside the project directory/);
    assert.equal(fs.existsSync(marker), false, "the compiler was not started to compile (a version query is fine)");
    fs.writeFileSync(path.join(dir, "src", "lib.h"), "int ok;\n");
    await project({ op: "build", dir });
    assert.equal(fs.existsSync(marker), true, "the fake compiler starts when the sources are fine");
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_OSCAR64;
    else process.env.C64BRIDGE_TOOL_OSCAR64 = saved;
  }
});

test("[A:TOOL-906] review: the compiler does not run in the project directory, so a name relative to it is not found", { skip: !HAVE_OSCAR64 }, () => withOscar64(async () => {
  const dir = makeProject(undefined, { "src/main.c": "#include \"src/util.h\"\nint main(void) { return twice(1); }\n", "src/util.h": "int twice(int x) { return x; }\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, false);
  assert.ok(built.diagnostics.some((d) => d.severity === "error" && /Could not open source file/.test(d.message)), JSON.stringify(built.diagnostics));
}));

test("[A:TOOL-906] oscar64 adapter: init writes a C project and the registry offers the toolchain", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-init-")), "game");
  const created = payload(await project({ op: "init", dir, name: "game", toolchain: "oscar64" }));
  assert.deepEqual(created.files, ["c64project.json", "src/main.c", "project.json"]);
  assert.match(fs.readFileSync(path.join(dir, "src", "main.c"), "utf8"), /#include <c64\/vic\.h>/);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8"));
  assert.equal(manifest.toolchain.kind, "oscar64");
  assert.equal(manifest.entry, "src/main.c");
  assert.deepEqual(manifest.sources, ["src/main.c"]);
  assert.deepEqual(manifest.segments, [{ name: "code", start: 0x0801, end: 0x9fff, kind: "code" }]);
  const schema = toolRegistry.list().find((t) => t.name === "c64_project");
  assert.match(JSON.stringify(schema.inputSchema), /"oscar64"/);
  const second = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-init-")), "asm");
  const asm = payload(await project({ op: "init", dir: second, name: "asm", toolchain: "64tass" }));
  assert.deepEqual(asm.files, ["c64project.json", "src/main.asm", "src/testhook.asm", "project.json"]);
});

test("[A:TOOL-906] a two-file project builds with oscar64: labels, embedded data, PRG and memory map", { skip: !HAVE_OSCAR64 }, () => withOscar64(async () => {
  const dir = makeProject({ optimize: "O2", defines: { MODE: 1 } });
  const built = payload(await project({ op: "build", dir, listing: true }));
  assert.deepEqual(built.diagnostics.filter((d) => d.severity === "error"), []);
  assert.equal(built.ok, true);
  assert.deepEqual(built.tools.map((t) => t.name), ["oscar64"]);
  assert.match(built.tools[0].version, /^1\.\d+/);
  const labels = fs.readFileSync(built.labelsPath, "utf8");
  assert.match(labels, /al C:[0-9a-f]{4} \.main\n/);
  assert.match(labels, /al C:[0-9a-f]{4} \.blob\n/, "the array filled by #embed is listed");
  const prg = fs.readFileSync(built.prgPath);
  assert.equal(prg.readUInt16LE(0), 0x0801);
  assert.deepEqual(built.memoryMap.findings, []);
  assert.ok(built.memoryMap.segments[0].used > 0x9000 - 0x0890, "heap and stack count as used");
  assert.match(fs.readFileSync(built.listingPath, "utf8"), /main:/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "build")).filter((f) => f.startsWith(".")), []);
}));

test("[A:TOOL-906] an oscar64 build with errors returns file, line and column and leaves no output", { skip: !HAVE_OSCAR64 }, () => withOscar64(async () => {
  const dir = makeProject(undefined, { ...FILES, "src/util.c": "#include \"util.h\"\nint twice(int x) { return y; }\n" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, false);
  assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.column, d.severity, d.tool]), [["src/util.c", 2, 27, "error", "oscar64"]]);
  assert.equal(built.prgPath, undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, "build")), []);
}));

test("[A:TOOL-906] an oscar64 project whose segments leave heap and stack uncovered is flagged by the memory map", { skip: !HAVE_OSCAR64 }, () => withOscar64(async () => {
  const segments = [
    { name: "code", start: 0x0801, end: 0x0fff, kind: "code" },
    { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
  ];
  const dir = makeProject(undefined, FILES, { segments });
  const built = payload(await project({ op: "build", dir }));
  assert.deepEqual(built.diagnostics.filter((d) => d.severity === "error"), [], "oscar64 itself succeeds");
  assert.equal(built.ok, false, "the memory-map error fails the build");
  const finding = built.memoryMap.findings.find((f) => f.code === "undeclared");
  assert.ok(finding, JSON.stringify(built.memoryMap));
  assert.equal(finding.severity, "error");
  assert.deepEqual(built.memoryMap.segments.map((s) => s.name), ["code", "sprites"]);
  const messages = built.memoryMap.findings.filter((f) => f.code === "undeclared").map((f) => f.message);
  assert.ok(messages.some((m) => /at \$[0-9A-F]{4}-\$8FFF /.test(m)), `the heap ends at $8FFF: ${messages.join(" | ")}`);
  assert.ok(messages.some((m) => /at \$9000-\$9FFF /.test(m)), `the stack is $9000-$9FFF: ${messages.join(" | ")}`);
}));

test("[A:TOOL-906] the oscar64 init template builds", { skip: !HAVE_OSCAR64 }, () => withOscar64(async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-init-build-")), "game");
  await project({ op: "init", dir, name: "game", toolchain: "oscar64" });
  const built = payload(await project({ op: "build", dir }));
  assert.equal(built.ok, true, JSON.stringify(built.diagnostics));
  assert.deepEqual(built.memoryMap.findings, []);
  assert.match(fs.readFileSync(built.labelsPath, "utf8"), /\.main\n/);
}));

test("oscar64 adapter: a missing tool is reported with its operator variable", async () => {
  const saved = process.env.C64BRIDGE_TOOL_OSCAR64;
  process.env.C64BRIDGE_TOOL_OSCAR64 = path.join(os.tmpdir(), "no-such-oscar64");
  try {
    const result = await project({ op: "build", dir: makeProject() });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), /C64BRIDGE_TOOL_OSCAR64/);
  } finally {
    if (saved === undefined) delete process.env.C64BRIDGE_TOOL_OSCAR64;
    else process.env.C64BRIDGE_TOOL_OSCAR64 = saved;
  }
});
