// Builds with ca65, ld65 and oscar64 without the real tools. The operator variables point at POSIX shell scripts
// that behave like the tools from the outputs recorded in test/fixtures/gd2/toolchains/ (ca65 and ld65 V2.19, oscar64
// 1.32.273): they check their arguments, write the recorded files where the real tool writes them, or print a
// recorded error output and exit with a failure status. The production adapters and `c64_project build` run unchanged.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { ca65Adapter } from "../src/project/adapters/ca65.js";
import { oscar64Adapter, oscar64Directories } from "../src/project/adapters/oscar64.js";
import { resolveLauncher } from "../src/project/toolchain.js";
import { createLogger } from "./meta/helpers.mjs";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "gd2", "toolchains");
const posixOnly = process.platform === "win32" ? { skip: true } : {};

const context = () => ({
  client: { getAvailableBackends: () => ["vice"] },
  platform: { id: "vice", features: [], limitedFeatures: [] },
  rag: {},
  logger: createLogger(),
  setPlatform() {},
});
const project = (args) => toolRegistry.invoke("c64_project", args, context());
const payload = (result) => JSON.parse(result.content[0].text);

async function withEnv(vars, body) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await body();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const SH = (text) => text.replace(/^\n/, "");
const CA65_SCRIPT = SH(`
#!/bin/sh
FIX='${FIXTURES}'
[ -n "$FAKE_LOG" ] && echo "ca65 $*" >> "$FAKE_LOG"
if [ "$1" = "--version" ]; then
  [ "$FAKE_VERSION" = "none" ] && exit 1
  echo "ca65 V2.19 - Git cc3c40c54" >&2; exit 0
fi
obj=; lst=; unit=
while [ $# -gt 0 ]; do
  case "$1" in
    --cpu|-D) shift 2;;
    -o) obj=$2; shift 2;;
    -l) lst=$2; shift 2;;
    -g) shift;;
    -*) echo "ca65: Error: Unknown option: $1" >&2; exit 1;;
    *) unit=$1; shift;;
  esac
done
if [ ! -f "$unit" ]; then echo "ca65: Error: Cannot open input file '$unit': No such file or directory" >&2; exit 1; fi
case "$FAKE_CA65" in
  error) cat "$FIX/ca65-2.19-errors.txt" >&2; exit 1;;
  crash) echo "ca65: internal failure" >&2; exit 1;;
  noobject) exit 0;;
esac
printf 'Za\\001U' > "$obj"
if [ -n "$lst" ]; then
  case "$unit" in
    */lib.s) cp "$FIX/ca65-2.19-lib.lst" "$lst";;
    *) cp "$FIX/ca65-2.19-main.lst" "$lst";;
  esac
fi
`);

const LD65_SCRIPT = SH(`
#!/bin/sh
FIX='${FIXTURES}'
[ -n "$FAKE_LOG" ] && echo "ld65 $*" >> "$FAKE_LOG"
if [ "$1" = "--version" ]; then echo "ld65 V2.19 - Git cc3c40c54" >&2; exit 0; fi
cfg=; prg=; map=; lbl=
while [ $# -gt 0 ]; do
  case "$1" in
    -C) cfg=$2; shift 2;;
    -o) prg=$2; shift 2;;
    -m) map=$2; shift 2;;
    -Ln) lbl=$2; shift 2;;
    --dbgfile) shift 2;;
    -*) echo "ld65: Error: Unknown option: $1" >&2; exit 1;;
    *) [ -f "$1" ] || { echo "ld65: Error: Cannot open '$1': No such file or directory" >&2; exit 1; }; shift;;
  esac
done
if [ ! -f "$cfg" ]; then echo "ld65: Error: Cannot open config file '$cfg'" >&2; exit 1; fi
case "$FAKE_LD65" in
  undefined) sed "s|^cfg:|$cfg:|" "$FIX/ld65-2.19-undefined.txt" >&2; exit 1;;
  overflow) sed "s|^cfg:|$cfg:|" "$FIX/ld65-2.19-overflow.txt" >&2; exit 1;;
  chatter) echo "ld65: this build is not supported"; exit 0;;
  nooutput) cp "$FIX/ld65-2.19-user-map.txt" "$map"; exit 0;;
  empty) printf 'Segment list:\\n-------------\\nName   Start   End   Size  Align\\n----------------------------\\n\\n\\nExports list by name:\\n' > "$map"; : > "$lbl";;
esac
if [ "$FAKE_LD65" = empty ]; then
  for name in $(grep -o 'file = "[^"]*"' "$cfg" | sed 's/file = "\\(.*\\)"/\\1/'); do : > "$name"; done
elif grep -q '%O' "$cfg"; then
  cp "$FIX/ld65-2.19-user.prg" "$prg"; cp "$FIX/ld65-2.19-user-map.txt" "$map"; cp "$FIX/ld65-2.19-user-labels.txt" "$lbl"
else
  for name in $(grep -o 'file = "[^"]*"' "$cfg" | sed 's/file = "\\(.*\\)"/\\1/'); do
    if [ -f "$FIX/ld65-2.19-$name" ]; then cp "$FIX/ld65-2.19-$name" "$name"; else : > "$name"; fi
  done
  cp "$FIX/ld65-2.19-map.txt" "$map"; cp "$FIX/ld65-2.19-project-labels.txt" "$lbl"
fi
exit 0
`);

const OSCAR64_SCRIPT = SH(`
#!/bin/sh
FIX='${FIXTURES}'
[ -n "$FAKE_LOG" ] && echo "oscar64 $*" >> "$FAKE_LOG"
if [ "$1" = "-v" ]; then
  [ "$FAKE_VERSION" = "none" ] && exit 20
  cat "$FIX/oscar64-1.32.273-version.txt"; exit 0
fi
prg=; entry=
for a in "$@"; do
  case "$a" in
    -o=*) prg=\${a#-o=};;
    -*) ;;
    *) entry=$a;;
  esac
done
if [ -z "$prg" ]; then cat "$FIX/oscar64-1.32.273-cmdline.txt"; exit 20; fi
echo "Starting oscar64 1.32.273"
if [ ! -f "$entry" ]; then echo "oscar64: error 3001: Could not open source file. '$entry'"; exit 20; fi
proj=$(dirname "$(dirname "$entry")")
base=\${prg%.prg}
case "$FAKE_OSCAR64" in
  error) sed "s|/tmp/o64fx/proj|$proj|" "$FIX/oscar64-1.32.273-errors.txt"; exit 20;;
  crash) echo "internal compiler failure"; exit 20;;
  silent) exit 0;;
  warning) sed "s|/tmp/o64fx/proj|$proj|" "$FIX/oscar64-1.32.273-warning.txt";;
esac
cp "$FIX/oscar64-1.32.273-out.prg" "$prg"
cp "$FIX/oscar64-1.32.273-labels.txt" "$base.lbl"
cp "$FIX/oscar64-1.32.273-map.txt" "$base.map"
cp "$FIX/oscar64-1.32.273-out.asm" "$base.asm"
exit 0
`);

const SCRIPT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fake-tools-"));
function install(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}
const FAKE_CA65 = install(path.join(SCRIPT_DIR, "ca65", "ca65"), CA65_SCRIPT);
const FAKE_LD65 = install(path.join(SCRIPT_DIR, "ca65", "ld65"), LD65_SCRIPT);
// oscar64 looks for its include directory above the directory of the executable.
const FAKE_OSCAR64 = install(path.join(SCRIPT_DIR, "oscar64", "bin", "oscar64"), OSCAR64_SCRIPT);
fs.mkdirSync(path.join(SCRIPT_DIR, "oscar64", "include", "c64"), { recursive: true });
fs.writeFileSync(path.join(SCRIPT_DIR, "oscar64", "include", "c64", "vic.h"), "/* header */\n");

const ca65Env = (mode = {}) => ({
  C64BRIDGE_TOOL_CA65: FAKE_CA65, C64BRIDGE_TOOL_LD65: FAKE_LD65,
  FAKE_CA65: undefined, FAKE_LD65: undefined, FAKE_VERSION: undefined, FAKE_LOG: undefined, ...mode,
});
const oscarEnv = (mode = {}) => ({ C64BRIDGE_TOOL_OSCAR64: FAKE_OSCAR64, FAKE_OSCAR64: undefined, FAKE_VERSION: undefined, FAKE_LOG: undefined, ...mode });

const SEGMENTS = [
  { name: "code", start: 0x0801, end: 0x0fff, kind: "code" },
  { name: "sprites", start: 0x2000, end: 0x203f, kind: "sprites" },
];
const CA65_MAIN = ".import other\n.export start\n.segment \"code\"\n        .word $080b\n        .word 10\n        .byte $9e, \"2061\", 0, 0, 0\nstart:  lda #1\n        sta $d020\n        jmp other\n.segment \"sprites\"\nspr:    .res 64, $ff\n";
const CA65_LIB = ".import start\n.export other\n.segment \"code\"\nother:  inc $d021\n        jmp start\n";

function makeProject(toolchain, files, manifestPatch = {}, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fake-${toolchain}-`));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  const manifest = {
    name: "demo",
    toolchain: { kind: toolchain, ...(options ? { options } : {}) },
    sources: Object.keys(files).filter((f) => /\.(s|c|cpp)$/.test(f)),
    entry: toolchain === "ca65" ? "src/main.s" : "src/main.c",
    segments: toolchain === "ca65" ? SEGMENTS : [{ name: "code", start: 0x0801, end: 0x9fff, kind: "code" }],
    vicBank: 0,
    ...manifestPatch,
  };
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify(manifest));
  return dir;
}
const ca65Project = (options, files = { "src/main.s": CA65_MAIN, "src/lib.s": CA65_LIB }, patch = {}) => makeProject("ca65", files, patch, options);
const TWO_UNITS = { units: ["src/main.s", "src/lib.s"] };
const USER_CFG = "MEMORY {\n  LOAD: file = %O, start = $0801, size = $0800;\n}\nSEGMENTS {\n  code: load = LOAD, type = rw;\n}\n";
const USER_MAIN = ".segment \"code\"\n.word $0805\n.word 10\nstart: lda #1\n sta $d020\n jmp start\n";
const USER_PATCH = { sources: ["src/main.s"], segments: [{ name: "code", start: 0x0801, end: 0x0fff, kind: "code" }] };

const build = (dir, extra = {}) => project({ op: "build", dir, ...extra }).then(payload);
const buildDirs = (dir) => fs.readdirSync(path.join(dir, "build"));

test("fake tools: ca65 and ld65 build the generated-config project from recorded outputs", posixOnly, () => withEnv(ca65Env(), async () => {
  const dir = ca65Project(TWO_UNITS);
  const built = await build(dir, { listing: true });
  assert.deepEqual(built.diagnostics, []);
  assert.equal(built.ok, true);
  assert.deepEqual(built.tools.map((t) => [t.name, t.version]).sort(), [["ca65", "2.19"], ["ld65", "2.19"]]);
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["code", 26], ["sprites", 64]]);
  const labels = fs.readFileSync(built.labelsPath, "utf8");
  assert.match(labels, /al C:080d \.start/);
  assert.match(labels, /al C:0815 \.other/);
  assert.match(labels, /al C:2000 \.spr/);
  const prg = fs.readFileSync(built.prgPath);
  assert.equal(prg.readUInt16LE(0), 0x0801);
  assert.equal(prg.length, 2 + (0x2040 - 0x0801));
  assert.deepEqual([...prg.subarray(2, 6)], [0x0b, 0x08, 0x0a, 0x00]);
  assert.equal(prg[2 + 0x2000 - 0x0801], 0xff);
  assert.equal(prg[2 + 0x0fff - 0x0801], 0, "the gap between the areas is filled with zero");
  const listing = fs.readFileSync(built.listingPath, "utf8");
  assert.match(listing, /sta\s+\$d020/);
  assert.match(listing, /inc\s+\$d021/, "the listings of both units are joined");
  assert.deepEqual(buildDirs(dir).filter((f) => f.startsWith(".")), [], "the work directory is removed");
  assert.equal(buildDirs(dir).some((f) => f.startsWith("seg_")), false);
}));

test("fake tools: ca65 and ld65 receive the arguments of the fixed argument table", posixOnly, () => {
  const log = path.join(SCRIPT_DIR, "ca65-args.log");
  fs.rmSync(log, { force: true });
  return withEnv(ca65Env({ FAKE_LOG: log }), async () => {
    const dir = ca65Project({ cpu: "6502X", defines: { DEBUG: 1, MODE: "fast" } });
    const built = await build(dir);
    assert.equal(built.ok, true, JSON.stringify(built.diagnostics));
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines.filter((l) => l === "ca65 --version").length >= 1, true);
    const unit = lines.find((l) => /^ca65 --cpu/.test(l));
    assert.match(unit, /^ca65 --cpu 6502X -g -D DEBUG=1 -D MODE=fast -o \S+\/u0\.o src\/main\.s$/);
    const link = lines.find((l) => /^ld65 -C/.test(l));
    assert.match(link, /^ld65 -C \S+\/out\.cfg -o \S+\/out\.prg -m \S+\/out\.map -Ln \S+\/out\.lbl --dbgfile \S+\/out\.dbg \S+\/u0\.o$/);
  });
});

test("fake tools: a project with its own ld65 config takes the PRG that ld65 writes for %O", posixOnly, () => withEnv(ca65Env(), async () => {
  const dir = ca65Project({ config: "link.cfg" }, { "src/main.s": USER_MAIN, "link.cfg": USER_CFG }, USER_PATCH);
  const built = await build(dir);
  assert.equal(built.ok, true, JSON.stringify(built.diagnostics));
  assert.deepEqual(built.memoryMap.segments.map((s) => [s.name, s.used]), [["code", 12]]);
  assert.deepEqual([...fs.readFileSync(built.prgPath).subarray(0, 4)], [0x05, 0x08, 0x0a, 0x00]);
  assert.match(fs.readFileSync(built.labelsPath, "utf8"), /\.start/);
  assert.equal(built.listingPath, undefined);
}));

test("fake tools: ca65 errors come back with file and line, the link does not run and no output is left", posixOnly, () => {
  const log = path.join(SCRIPT_DIR, "ca65-error.log");
  fs.rmSync(log, { force: true });
  return withEnv(ca65Env({ FAKE_CA65: "error", FAKE_LOG: log }), async () => {
    const dir = ca65Project(TWO_UNITS);
    const built = await build(dir);
    assert.equal(built.ok, false);
    assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.severity, d.tool]), [
      ["src/bad.s", 4, "error", "ca65"], ["src/bad.s", 6, "error", "ca65"],
      ["src/bad.s", 4, "error", "ca65"], ["src/bad.s", 6, "error", "ca65"],
    ], "both units are assembled before the failure is reported");
    assert.equal(built.rawOutput, undefined, "every line was parsed, so no raw output is added");
    assert.equal(built.prgPath, undefined);
    assert.deepEqual(buildDirs(dir), []);
    assert.equal(/^ld65 -C/m.test(fs.readFileSync(log, "utf8")), false, "ld65 was not started");
  });
});

test("fake tools: a ca65 failure without a parsable diagnostic and a run without an object file return the raw output", posixOnly, async () => {
  await withEnv(ca65Env({ FAKE_CA65: "crash" }), async () => {
    const built = await build(ca65Project());
    assert.equal(built.ok, false);
    assert.deepEqual(built.diagnostics, []);
    assert.match(built.rawOutput, /ca65: internal failure/);
  });
  await withEnv(ca65Env({ FAKE_CA65: "noobject" }), async () => {
    const built = await build(ca65Project());
    assert.equal(built.ok, false);
    assert.equal(built.rawOutput ?? "", "", "exit status 0 and no object file: nothing to quote, but the build fails");
  });
});

test("fake tools: an unresolved symbol is reported by ld65, and the generated-config warning about unused segments is dropped", posixOnly, () => withEnv(ca65Env({ FAKE_LD65: "undefined" }), async () => {
  const built = await build(ca65Project());
  assert.equal(built.ok, false);
  assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.severity, d.tool]), [
    ["src/undef.s", 3, "warning", "ld65"],
    ["", 0, "error", "ld65"],
  ]);
  assert.match(built.diagnostics[1].message, /unresolved external/);
  assert.equal(built.prgPath, undefined);
}));

test("fake tools: a segment overflow names the generated config, and a user config by its project path", posixOnly, async () => {
  await withEnv(ca65Env({ FAKE_LD65: "overflow" }), async () => {
    const built = await build(ca65Project());
    assert.equal(built.ok, false);
    assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.severity]), [["<generated ld65 config>", 3, "warning"], ["", 0, "error"]]);
    assert.match(built.diagnostics[0].message, /overflows memory area/);
    assert.equal(JSON.stringify(built).includes(".ca65-"), false, "the work directory does not appear in the output");
  });
  await withEnv(ca65Env({ FAKE_LD65: "overflow" }), async () => {
    const dir = ca65Project({ config: "link.cfg" }, { "src/main.s": USER_MAIN, "link.cfg": USER_CFG }, USER_PATCH);
    const built = await build(dir);
    assert.equal(built.ok, false);
    assert.equal(built.diagnostics[0].file, "link.cfg");
  });
});

test("fake tools: a link that writes no bytes is an error, and a segment table without rows is not placed", posixOnly, () => withEnv(ca65Env({ FAKE_LD65: "empty" }), async () => {
  const built = await build(ca65Project());
  assert.equal(built.ok, false);
  assert.ok(built.diagnostics.some((d) => d.severity === "error" && /no segment holds any bytes/.test(d.message)), JSON.stringify(built.diagnostics));
  assert.equal(built.prgPath, undefined);
}));

test("fake tools: a config without %O and an ld65 that writes nothing are explained in the raw output", posixOnly, async () => {
  const plain = USER_CFG.replace("%O", "\"plain.bin\"");
  await withEnv(ca65Env({ FAKE_LD65: "nooutput" }), async () => {
    const noOutput = await build(ca65Project({ config: "link.cfg" }, { "src/main.s": USER_MAIN, "link.cfg": plain }, USER_PATCH));
    assert.equal(noOutput.ok, false);
    assert.match(noOutput.rawOutput, /no memory area of options\.config uses `file = %O`/);
    const withOutput = await build(ca65Project({ config: "link.cfg" }, { "src/main.s": USER_MAIN, "link.cfg": USER_CFG }, USER_PATCH));
    assert.equal(withOutput.ok, false);
    assert.match(withOutput.rawOutput, /ld65 produced no output file\./);
  });
  await withEnv(ca65Env({ FAKE_LD65: "chatter" }), async () => {
    const built = await build(ca65Project({ config: "link.cfg" }, { "src/main.s": USER_MAIN, "link.cfg": USER_CFG }, USER_PATCH));
    assert.equal(built.ok, false);
    assert.match(built.rawOutput, /ld65: this build is not supported/);
  });
});

test("fake tools: a manifest without segments and without options.config is refused before a tool runs", posixOnly, () => withEnv(ca65Env(), async () => {
  const result = await project({ op: "build", dir: ca65Project(undefined, undefined, { segments: [] }) });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /ca65 needs manifest segments or options\.config/);
}));

test("fake tools: the ca65 adapter passes the abort signal to the tools and removes its work directory", posixOnly, () => withEnv(ca65Env(), async () => {
  const dir = ca65Project(TWO_UNITS);
  const outDir = path.join(dir, "build");
  fs.mkdirSync(outDir);
  const tools = { ca65: resolveLauncher(ca65Adapter.tools[0]), ld65: resolveLauncher(ca65Adapter.tools[1]) };
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8"));
  const request = { projectDir: dir, outDir, entry: "src/main.s", manifest, segments: SEGMENTS, listing: true };
  const result = await ca65Adapter.build({ ...request, signal: new AbortController().signal }, tools);
  assert.equal(result.ok, true);
  assert.ok(result.listing.includes("lda"));
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => ca65Adapter.build({ ...request, signal: aborted.signal }, tools), { name: "AbortError" });
  assert.deepEqual(fs.readdirSync(outDir), []);
}));

test("fake tools: the version of a tool is read from its output; a silent or missing tool has no version", posixOnly, async () => {
  const tools = { ca65: { name: "ca65", command: FAKE_CA65, prefixArgs: [], path: FAKE_CA65 }, oscar64: { name: "oscar64", command: FAKE_OSCAR64, prefixArgs: [], path: FAKE_OSCAR64 } };
  await withEnv({ FAKE_VERSION: undefined }, async () => {
    assert.equal(await ca65Adapter.version(tools.ca65), "2.19");
    assert.equal(await oscar64Adapter.version(tools.oscar64), "1.32.273");
  });
  await withEnv({ FAKE_VERSION: "none" }, async () => {
    assert.equal(await ca65Adapter.version(tools.ca65), undefined);
    assert.equal(await oscar64Adapter.version(tools.oscar64), undefined);
  });
  const missing = path.join(SCRIPT_DIR, "does-not-exist");
  assert.equal(await ca65Adapter.version({ name: "ca65", command: missing, prefixArgs: [], path: missing }), undefined);
  assert.equal(await oscar64Adapter.version({ name: "oscar64", command: missing, prefixArgs: [], path: missing }), undefined);
});

const O64_FILES = {
  "src/main.c": "#include <c64/vic.h>\n#include \"util.h\"\nchar blob[] = {\n#embed \"../data/blob.bin\"\n};\nint main(void) {\n  vic.color_border = twice(blob[0]);\n  for (;;) {}\n  return 0;\n}\n",
  "src/util.h": "#pragma once\nint twice(int x);\n#pragma compile(\"util.c\")\n",
  "src/util.c": "#include \"util.h\"\nint twice(int x) { return x * 2; }\n",
  "data/blob.bin": Buffer.of(1, 2, 3, 4),
};
const oscarProject = (options, files = O64_FILES, patch = {}) => makeProject("oscar64", files, patch, options);

test("fake tools: oscar64 builds from recorded outputs: PRG, labels, placed ranges and listing", posixOnly, () => {
  const log = path.join(SCRIPT_DIR, "oscar64-args.log");
  fs.rmSync(log, { force: true });
  return withEnv(oscarEnv({ FAKE_LOG: log }), async () => {
    assert.ok(oscar64Directories(), "the include directory next to bin is found");
    const dir = oscarProject({ optimize: "O2", defines: { MODE: 1 } });
    const built = await build(dir, { listing: true });
    assert.deepEqual(built.diagnostics, []);
    assert.equal(built.ok, true);
    assert.deepEqual(built.tools.map((t) => [t.name, t.version]), [["oscar64", "1.32.273"]]);
    const labels = fs.readFileSync(built.labelsPath, "utf8");
    assert.match(labels, /al C:0880 \.main\n/);
    assert.match(labels, /al C:088b \.blob\n/);
    const prg = fs.readFileSync(built.prgPath);
    assert.equal(prg.readUInt16LE(0), 0x0801);
    assert.equal(prg.length, 144);
    assert.deepEqual(built.memoryMap.findings, []);
    assert.ok(built.memoryMap.segments[0].used > 0x9000 - 0x0890, "heap and stack count as used");
    assert.match(fs.readFileSync(built.listingPath, "utf8"), /main:/);
    assert.deepEqual(buildDirs(dir).filter((f) => f.startsWith(".")), []);
    const run = fs.readFileSync(log, "utf8").trim().split("\n").find((l) => /-o=/.test(l));
    assert.match(run, new RegExp(`^oscar64 -n -g -O2 -dMODE=1 -o=\\S+/out\\.prg ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/src/main\\.c$`));
  });
});

test("fake tools: an oscar64 build without listing does not read the .asm file", posixOnly, () => withEnv(oscarEnv(), async () => {
  const built = await build(oscarProject());
  assert.equal(built.ok, true);
  assert.equal(built.listingPath, undefined);
}));

test("fake tools: oscar64 errors come back with project-relative file, line and column, and no output is left", posixOnly, () => withEnv(oscarEnv({ FAKE_OSCAR64: "error" }), async () => {
  const dir = oscarProject();
  const built = await build(dir);
  assert.equal(built.ok, false);
  assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.column, d.severity, d.tool]), [
    ["src/broken.h", 2, 9, "error", "oscar64"],
    ["src/bad.c", 4, 22, "error", "oscar64"],
    ["src/bad.c", 5, 11, "error", "oscar64"],
  ]);
  assert.match(built.diagnostics[0].message, /^error 3005: Unknown identifier/);
  assert.equal(built.prgPath, undefined);
  assert.deepEqual(buildDirs(dir), []);
}));

test("fake tools: an oscar64 warning does not fail the build", posixOnly, () => withEnv(oscarEnv({ FAKE_OSCAR64: "warning" }), async () => {
  const built = await build(oscarProject());
  assert.equal(built.ok, true);
  assert.deepEqual(built.diagnostics.map((d) => [d.file, d.line, d.column, d.severity]), [["src/warn.c", 1, 27, "warning"]]);
  assert.match(built.diagnostics[0].message, /^warning 2001: Integer constant truncated/);
}));

test("fake tools: an oscar64 failure with an unparsable message, and a run without output, return the raw output", posixOnly, async () => {
  await withEnv(oscarEnv({ FAKE_OSCAR64: "crash" }), async () => {
    const built = await build(oscarProject());
    assert.equal(built.ok, false);
    assert.deepEqual(built.diagnostics, []);
    assert.match(built.rawOutput, /Starting oscar64 1\.32\.273\ninternal compiler failure/);
  });
  await withEnv(oscarEnv({ FAKE_OSCAR64: "silent" }), async () => {
    const built = await build(oscarProject());
    assert.equal(built.ok, false);
    assert.equal(built.prgPath, undefined);
    assert.match(built.rawOutput, /Starting oscar64/);
  });
});

test("fake tools: the oscar64 adapter passes the abort signal and removes its work directory", posixOnly, () => withEnv(oscarEnv(), async () => {
  const dir = oscarProject();
  const outDir = path.join(dir, "build");
  fs.mkdirSync(outDir);
  const tools = { oscar64: resolveLauncher(oscar64Adapter.tools[0]) };
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8"));
  const request = { projectDir: dir, outDir, entry: "src/main.c", manifest, segments: manifest.segments, listing: true };
  const result = await oscar64Adapter.build({ ...request, signal: new AbortController().signal }, tools);
  assert.equal(result.ok, true);
  assert.match(result.listing, /main:/);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => oscar64Adapter.build({ ...request, signal: aborted.signal }, tools), { name: "AbortError" });
  assert.deepEqual(fs.readdirSync(outDir), []);
  // A missing source file is reported by the compiler itself, without a file position.
  const missing = await oscar64Adapter.build({ ...request, entry: "src/none.c" }, tools);
  assert.equal(missing.ok, false);
  assert.match(missing.diagnostics[0].message, /^error 3001: Could not open source file/);
}));
