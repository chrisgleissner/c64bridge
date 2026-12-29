// A tool replaces an existing host file only with overwrite: true, whichever tool writes it.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";

const SONG = "sidsource: 1.7\ntitle: Demo\ntempo: 120\nmode: PAL\nvoices:\n  - id: 1\n    waveform: triangle\n    patterns: { A: { groove: [C4, E4, G4, C5] } }\ntimeline:\n  - { bars: 2, layers: { v1: A } }\n";
const byte = (address) => 0x55 ^ (address & 0x0f);

function context(reads) {
  const range = (address, length) => { reads.push(address); return Uint8Array.from({ length }, (_, i) => byte(address + i)); };
  return {
    platform: { id: "c64u" },
    client: {
      type: "c64u",
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemoryRaw(address, length) { return range(address, length); },
      async readMemory(address, length) {
        return { success: true, data: `$${Buffer.from(range(Number.parseInt(address.slice(1), 16), Number(length))).toString("hex")}` };
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

/** tool, arguments, the parameter that names the output, its value, and the file that must survive. */
const WRITERS = {
  "compile_play": ["c64_sound", { op: "compile_play", sidsource: SONG, dryRun: true }, "outputPath", "tune.prg", "tune.prg"],
  "memory_dump": ["c64_extract", { op: "memory_dump", address: "$C000", length: 16, format: "binary" }, "outputPath", "dump.bin", "dump.bin"],
  "the manifest of memory_dump": ["c64_extract", { op: "memory_dump", address: "$C000", length: 16 }, "outputPath", "dump.hex", "dump.hex.json"],
  "charset": ["c64_extract", { op: "charset", address: "$3000" }, "outputPath", "chars.bin", "chars.bin"],
  "sprites": ["c64_extract", { op: "sprites", address: "$2000", length: 64 }, "outputDir", "sprites", "sprites/sprite_2000.spr"],
  "save_memory": ["c64_memory", { op: "save_memory", startAddress: "$C000", endAddress: "$C00F" }, "filePath", "save.prg", "save.prg"],
};

for (const [name, [tool, args, parameter, value, file]] of Object.entries(WRITERS)) {
  test(`${name} keeps an existing file unless overwrite is true`, async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "c64b-overwrite-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "OLD");
    const reads = [];
    const call = { ...args, [parameter]: path.join(dir, value) };

    const refused = await toolRegistry.invoke(tool, call, context(reads));
    assert.equal(refused.metadata?.error?.kind, "validation", JSON.stringify(refused.content));
    assert.match(refused.content[0].text, /exists; pass overwrite: true to replace it/);
    assert.equal(refused.metadata.error.path, `$.${parameter}`);
    assert.equal(fs.readFileSync(target, "utf8"), "OLD");
    if (parameter !== "outputDir") assert.deepEqual(reads, [], "refused before the machine is read or paused");
    assert.deepEqual(fs.readdirSync(path.dirname(target)), [path.basename(target)], "nothing else was written");

    const replaced = await toolRegistry.invoke(tool, { ...call, overwrite: true }, context(reads));
    assert.equal(replaced.isError, undefined, JSON.stringify(replaced.content));
    assert.notEqual(fs.readFileSync(target, "latin1"), "OLD");
    assert.deepEqual(fs.readdirSync(path.dirname(target)).filter((entry) => entry.endsWith(".tmp")), []);
  });
}
