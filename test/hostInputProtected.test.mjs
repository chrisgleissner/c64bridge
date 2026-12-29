// An operation that reads a host file never writes over it, also not with overwrite: true and not through a link. The
// asset converters have their own tests in assetInputProtected.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { buildD64 } from "../src/disk/cbmDisk.js";
import { inputReplacedBy } from "../src/hostPaths.js";
import { writeCfgFile } from "../src/machineProfile.js";
import { buildProject } from "../src/project/build.js";
import { audioModule } from "../src/tools/audio.js";
import { buildImage, readImage } from "../src/tools/diskFiles.js";
import { metaModule } from "../src/tools/meta/index.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { ok, rejected, workspace } from "./helpers/sidsourceCalls.mjs";
import { SCORE } from "./helpers/musicFixtures.mjs";
import { createLogger } from "./meta/helpers.mjs";

const { work, at, write } = workspace("host-input");
const REFUSED = /would replace the input file/;
const offline = (id = "c64u") => ({
  client: new Proxy({}, { get(_target, key) { if (key === "getAvailableBackends") return () => [id]; throw new Error(`backend must not be used: ${String(key)}`); } }),
  logger: createLogger(), platform: { id, features: [], limitedFeatures: [] }, rag: {}, setPlatform() {},
});
const errorText = async (call) => {
  try {
    const result = await call();
    assert.equal(result.isError, true, JSON.stringify(result.content));
    return result.content[0].text;
  } catch (error) {
    return error.message;
  }
};
/** The call fails, and `file` keeps its bytes. */
async function keeps(file, call, message = REFUSED) {
  const before = fs.readFileSync(file);
  assert.match(await errorText(call), message);
  assert.ok(fs.readFileSync(file).equals(before), `${file} is unchanged`);
}

test("[A:TOOL-985b] one file under several names is recognised, and other files are not", () => {
  const file = write("one.bin", "1");
  fs.symlinkSync(file, at("link.bin"));
  assert.equal(inputReplacedBy([file], [at("other.bin"), undefined, file]), file);
  assert.equal(inputReplacedBy([at("link.bin")], [file]), file);
  assert.equal(inputReplacedBy([file], [at("link.bin")]), at("link.bin"));
  fs.linkSync(file, at("hard.bin"));
  assert.equal(inputReplacedBy([at("hard.bin")], [file]), file);
  assert.equal(inputReplacedBy([at("new.bin"), write("two.bin", "1")], [file, at("missing.bin")]), undefined);
});

test("[A:TOOL-985b] c64_disk never writes over the disk image or the files that it reads", async () => {
  const image = write("game.d64", buildD64({ title: "GAME", files: [{ name: "INTRO", type: "PRG", bytes: Buffer.from("hello c64 disk") }] }));
  fs.symlinkSync(image, at("alias.d64"));
  const read = (args) => () => readImage({ name: "intro", overwrite: true, ...args }, offline());
  await keeps(image, read({ path: image, outputPath: image }));
  await keeps(image, read({ path: image, outputPath: at("alias.d64") }));
  await keeps(image, read({ path: at("alias.d64"), outputPath: image }));
  const roots = process.env.C64BRIDGE_ALLOWED_DIRS;
  process.env.C64BRIDGE_ALLOWED_DIRS = "*"; // paths are then used as given, with their links
  try {
    await keeps(image, read({ path: image, outputPath: at("alias.d64") }));
    assert.ok(fs.lstatSync(at("alias.d64")).isSymbolicLink());
  } finally {
    if (roots === undefined) delete process.env.C64BRIDGE_ALLOWED_DIRS; else process.env.C64BRIDGE_ALLOWED_DIRS = roots;
  }
  const saved = await read({ path: image, outputPath: at("intro.prg") })();
  assert.equal(fs.readFileSync(saved.structuredContent.data.outputPath, "latin1"), "hello c64 disk");
  const listed = write("list.d64", "a text file with the name of an image");
  fs.symlinkSync(listed, at("list-link.d64"));
  for (const target of [listed, at("list-link.d64")]) await keeps(listed, () => buildImage({ path: target, files: [{ path: listed }], overwrite: true }, offline()));
});

test("[A:TOOL-985b] the sidecar of write_cfg never replaces its program", async () => {
  const program = write("odd.cfg", "\x01\x08program");
  await keeps(program, async () => writeCfgFile(program, { turbo: 8 }, true));
  const other = write("linked.prg", "\x01\x08program");
  fs.symlinkSync(other, at("linked.cfg"));
  await keeps(other, async () => writeCfgFile(other, { turbo: 8 }, true));
});

test("[A:TOOL-985b] c64_test record and fuzz never write over the program, its labels or its project", async () => {
  const prgPath = write("game.prg", Buffer.from([0x01, 0x08, 0x60]));
  const symbolsFile = write("game.lbl", "al C:080d .frame\n");
  const record = (outputPath, program = { prgPath, symbolsFile }) => () => toolRegistry.invoke(
    "c64_test", { op: "record", program, frameClock: { label: "$080d" }, frames: 3, outputPath, overwrite: true }, offline("vice"),
  );
  await keeps(prgPath, record(prgPath));
  await keeps(symbolsFile, record(symbolsFile));
  // fuzz names its reports itself, and a link of that name can lead to the program.
  fs.mkdirSync(at("runs"));
  fs.symlinkSync(prgPath, at("runs/run-0000-crash-f12.json"));
  await keeps(prgPath, () => toolRegistry.invoke("c64_test", {
    op: "fuzz", program: { prgPath, symbolsFile }, frameClock: { label: "$080d" }, seed: 1, runs: 1, framesPerRun: 9, stateHash: [{ at: "$02", length: 1 }], softlockFrames: 5, outputDir: at("runs"),
  }, offline("vice")));
  fs.mkdirSync(at("game/build"), { recursive: true });
  const manifest = write("game/c64project.json", JSON.stringify({ name: "g", toolchain: { kind: "builtin" }, sources: ["main.asm"], entry: "main.asm", segments: [] }));
  write("game/build/g.prg", Buffer.from([0x01, 0x08, 0x60]));
  write("game/build/g.labels", "al C:080d .frame\n");
  await keeps(manifest, record(manifest, { project: at("game") }));
});

test("[A:TOOL-985b] a project build keeps a source that has the name of an output", async () => {
  fs.mkdirSync(at("odd/build"), { recursive: true });
  write("odd/c64project.json", JSON.stringify({ name: "g", toolchain: { kind: "builtin" }, sources: ["build/g.lst"], entry: "build/g.lst", segments: [{ name: "code", start: 0xc000, end: 0xc0ff, kind: "code" }] }));
  // The build would remove the listing of an earlier build, also when it fails.
  for (const source of [" .segment code\n rts\n", " nonsense\n"]) await keeps(write("odd/build/g.lst", source), () => buildProject(at("odd")));
});

test("[A:TOOL-985b] the report of a batch or shuffle run never replaces a program", async () => {
  const program = write("run.prg", "\x01\x08program");
  fs.mkdirSync(at("reports"));
  for (const name of ["results.json", "shuffle.json"]) fs.symlinkSync(program, at(`reports/${name}`));
  await keeps(program, () => metaModule.invoke("batch_run_with_assertions", { programs: [{ path: program }], outputPath: at("reports") }, offline("vice")));
  const client = { filesInfo: async () => ({ paths: [program] }) };
  await keeps(program, () => metaModule.invoke("program_shuffle", { root: work, extensions: ["prg"], outputPath: at("reports") }, { ...offline("vice"), client }));
});

const LIBRARY = `sidsource: 1.7
library: { name: t, version: 1.0.0, licence: CC0-1.0, provenance: { author: t, source: original, created: 2026-12-22 } }
instruments:
  lead: { waveform: pulse }
`;
const importing = SCORE.replace("voices:", "imports:\n  - { as: x, from: lib.yaml }\nvoices:").replace(/waveform: \w+\n/, "instrument: x.lead\n");

test("[A:TOOL-985b A:TOOL-985c] score operations never write over a library that the score imports, and transform still edits a score in place", async () => {
  const library = write("lib.yaml", LIBRARY);
  const score = write("song.yaml", importing);
  for (const args of [
    { op: "format" }, { op: "transform", action: "transpose", semitones: 2 }, { op: "compile" }, { op: "convert", to: "sidsource" }, { op: "render", durationSeconds: 1 },
  ]) {
    const before = fs.readFileSync(library, "utf8");
    await rejected({ ...args, inputPath: score, outputPath: library, overwrite: true }, /output file is an input file/);
    assert.equal(fs.readFileSync(library, "utf8"), before, args.op);
  }
  const edited = await ok({ op: "transform", action: "transpose", semitones: 2, inputPath: score, outputPath: score, overwrite: true });
  assert.equal(edited.outputPath, score);
  assert.notEqual(fs.readFileSync(score, "utf8"), importing);
});

test("[A:TOOL-985b] a score is not compiled over one of its sample files", async () => {
  const sample = write("kick.u8", Buffer.alloc(800, 0x90));
  const groove = fs.readFileSync(path.resolve("data/sound/examples/digi_groove.yaml"), "utf8");
  const score = groove.replace(/^ {4}kick: .*$/m, `    kick: { file: ${JSON.stringify(sample)}, file_rate: 8000 }`);
  assert.notEqual(score, groove);
  await keeps(sample, async () => rejected({ op: "compile", sidsource: score, outputPath: sample, overwrite: true }, /input file/).then(() => { throw new Error("refused"); }), /refused/);
  await keeps(sample, () => audioModule.invoke("music_compile_and_play", { sidsource: score, dryRun: true, outputPath: sample }, offline("vice")));
});
