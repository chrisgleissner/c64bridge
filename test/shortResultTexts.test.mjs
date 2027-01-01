// Results whose text states long data in a shorter form (ResultWireText.shown): the text names the counts and the
// worst or first entries, and the structured data stays complete.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Jimp } from "jimp";
import { C64Client } from "../src/c64Client.js";
import { installProcessDiagnostics, resetDiagnosticsStateForTesting, writeDiagnosticEvent } from "../src/diagnostics.js";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { registerSecret } from "../src/redact.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { jsonResult } from "../src/tools/responses.js";
import { shownAnalysis, shownReport } from "../src/tools/sidsourceText.js";

const SCORE = fs.readFileSync(fileURLToPath(new URL("../data/sound/examples/chiptune_drive.yaml", import.meta.url)), "utf8");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-short-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name) => path.join(dir, name);

function context(client = {}, backend = "vice") {
  return {
    client, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} },
    platform: { id: backend, features: [], limitedFeatures: [] }, setPlatform() {},
  };
}
const invoke = (tool, args, ctx = context()) => toolRegistry.invoke(tool, args, ctx).catch((error) => unknownErrorResult(error));
const textOf = (result) => toCallToolResult(result).content[0].text;

/** A client on 64 KB of memory. */
function memoryClient() {
  const memory = new Uint8Array(0x10000);
  memory.set([0x04], 0x0288);
  memory.set([0x31, 0xEA], 0x0314);
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({
    type: "vice",
    async readMemory(address, length) { return memory.slice(address, address + length); },
    async writeMemory(address, bytes) { memory.set(bytes, address); },
    async writeMemoryBlocks(blocks) { for (const { address, bytes } of blocks) memory.set(bytes, address); },
  });
  return { client, memory };
}

test("render_bitmap counts the clashes of a picture and lists the worst cells", async () => {
  const colors = [0x000000ff, 0xffffffff, 0x883932ff, 0x67b6bdff];
  const image = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) image.setPixelColor(colors[(x + y) % 4], x, y);
  await image.write(file("busy.png"));
  const { client } = memoryClient();
  const result = await invoke("c64_graphics", { op: "render_bitmap", imagePath: file("busy.png"), format: "hires" }, context(client));
  assert.equal(result.isError, undefined, textOf(result));
  const { data } = result.structuredContent;
  // Every cell has four colours and hires shows two of them: 32 of the 64 pixels change. The list is cut, the count is not.
  assert.equal(data.clashCells, 1000);
  assert.ok(data.clashes.length > 0 && data.clashes.length < 100, `${data.clashes.length} clashes listed`);
  const text = textOf(result);
  assert.ok(Buffer.byteLength(text) < 1700, `${Buffer.byteLength(text)} bytes:\n${text}`);
  assert.match(text, /cells: 1000\b/);
  assert.match(text, /replacedPixels: 32000\b/);
  assert.match(text, /registers: .*d011=\$3B/);

  // The addresses of the result are arguments of the next call.
  const { bitmapAddress, screenAddress } = data;
  assert.deepEqual([bitmapAddress, screenAddress, data.colorRamAddress], ["$2000", "$0400", "$D800"]);
  const again = await invoke("c64_graphics", { op: "render_bitmap", imagePath: file("busy.png"), format: "hires", bitmapAddress, screenAddress }, context(client));
  assert.equal(again.structuredContent.data.bitmapAddress, bitmapAddress, textOf(again));
});

test("[A:TOOL-999k] render_bitmap names outputPath *.prg when only the plain modes were tried and the picture is not exact", { timeout: 600_000 }, async () => {
  const image = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) image.setPixelColor((((x * 255 / 320) | 0) * 0x1000000 + ((y % 256) << 16) + 0x80ff) >>> 0, x, y);
  await image.write(file("gradient.png"));
  const plain = new Jimp({ width: 320, height: 200, color: 0x000000ff });
  await plain.write(file("black.png"));
  const run = async (args) => {
    const result = await invoke("c64_graphics", { op: "render_bitmap", imagePath: file("gradient.png"), display: false, ...args });
    assert.equal(result.isError, undefined, textOf(result));
    return { data: result.structuredContent.data, text: textOf(result) };
  };
  for (const args of [{ preview: true }, { outputPath: file("g.bin.prg"), format: "hires" }]) {
    const shown = await run(args);
    assert.equal(shown.data.better === undefined, "outputPath" in args, shown.text);
  }
  assert.match((await run({ preview: true })).text, /better: outputPath "\*\.prg" also tries FLI \(new colours in every line\)/);
  assert.equal((await run({ outputPath: file("g.prg") })).data.better, undefined);
  assert.equal((await run({ preview: true, format: "multicolor" })).data.better, undefined);
  assert.equal((await run({ preview: true, imagePath: file("black.png") })).data.better, undefined);
});

test("[A:TOOL-999k] render_bitmap gives only the number of clashing cells in the text for a picture with more than 16 colours", async () => {
  const result = await invoke("c64_graphics", { op: "render_bitmap", imagePath: file("gradient.png"), format: "hires", display: false, preview: true });
  const { data } = result.structuredContent;
  assert.ok(data.clashCells > 5 && data.clashes.length > 0);
  const text = textOf(result);
  assert.match(text, new RegExp(`clashCells: ${data.clashCells}\\b`));
  assert.ok(!/worst|replacedPixels|kept/.test(text), text);
});

test("the address in the result of render_sprite is accepted as dataAddress", async () => {
  const { client } = memoryClient();
  const args = { op: "render_sprite", sprite: Array.from({ length: 63 }, () => 255) };
  const first = await invoke("c64_graphics", args, context(client));
  const address = first.structuredContent.data.details.spriteAddress;
  assert.match(address, /^\$[0-9A-F]{4}$/, textOf(first));
  const second = await invoke("c64_graphics", { ...args, dataAddress: address }, context(client));
  assert.equal(second.structuredContent.data.details.spriteAddress, address, textOf(second));
});

test("compile and convert_sample take addresses as $HHHH and as numbers", async () => {
  fs.writeFileSync(file("tune.yaml"), SCORE);
  const compile = (name, extra) => invoke("c64_sidsource", { op: "compile", inputPath: file("tune.yaml"), output: "game", outputDir: file(name), ...extra });
  const hex = await compile("hex", { origin: "$6000", dataOrigin: "$8000", zeroPage: "$F7" });
  const decimal = await compile("decimal", { origin: 24576, dataOrigin: 32768, zeroPage: 0xf7 });
  assert.equal(hex.isError, undefined, textOf(hex));
  const sums = (result) => result.structuredContent.data.files.map((entry) => entry.sha256);
  assert.deepEqual(sums(hex), sums(decimal));
  assert.match(textOf(hex), /entryPoints: init=\$6000 play=\$6003/);
  assert.match(textOf(hex), /^ +\$F7 2 /m);
  assert.equal(hex.structuredContent.data.contract.entryPoints.init, 0x6000);
  assert.match(textOf(await compile("none", {})), /needs the address of the player, for example \$1000 \(at \$\.origin\)/);
  assert.match(textOf(await compile("none", { origin: "6000x" })), /\$1000 or 4096/);
  assert.match(textOf(await compile("none", { origin: "C000" })), /\$C000/);
  assert.match(textOf(await compile("none", { zeroPage: "$FF" })), /maximum: 251/);

  const samples = Buffer.alloc(200);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples.length, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(22050, 24); header.writeUInt32LE(44100, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(samples.length, 40);
  fs.writeFileSync(file("in.wav"), Buffer.concat([header, samples]));
  const convert = (reuOffset) => invoke("c64_sound", { op: "convert_sample", inputPath: file("in.wav"), outputDir: file("pcm"), name: "in", overwrite: true, reuOffset });
  const [text, number] = [await convert("$10000"), await convert(0x10000)];
  assert.equal(text.isError, undefined, textOf(text));
  assert.equal(text.structuredContent.data.startAddress, number.structuredContent.data.startAddress);
});

test("formats lists one line per format, and from states what one format loses", async () => {
  const all = await invoke("c64_sidsource", { op: "formats" });
  assert.ok(Buffer.byteLength(textOf(all)) < 1000, textOf(all));
  assert.match(textOf(all), /^ +midi \| \.mid,\.midi,\.smf \| yes \| yes$/m);
  assert.match(textOf(all), /^ +sf2 .* needs driverPath$/m);
  assert.ok(all.structuredContent.data.formats.every((format) => format.losses));
  assert.match(textOf(await invoke("c64_sidsource", { op: "formats", from: "midi" })), /lossSummary=/);
});

test("an analysis keeps the runs only when a bar repeats", () => {
  const data = (bars) => ({ key: { tonic: "A", method: "profiles" }, form: { barLabels: "AB", runs: [{ label: "A", startBar: 0, bars }] }, motifs: [{ method: "n-gram", notes: 4 }] });
  assert.deepEqual(shownAnalysis(data(1)), { key: { tonic: "A" }, form: { barLabels: "AB" }, motifs: [{ notes: 4 }] });
  assert.equal(shownAnalysis(data(2)).form.runs.length, 1);
});

test("a long analysis states the first places of a motif and no labels when every bar is new", () => {
  const places = Array.from({ length: 9 }, (_, bar) => ({ voice: 1, bar, beat: 0.5 }));
  const shown = shownAnalysis({
    form: { barLabels: Array.from({ length: 70 }, (_, bar) => `#${bar}`).join(""), distinctBars: 70, runs: Array.from({ length: 70 }, (_, bar) => ({ label: `#${bar}`, startBar: bar, bars: 1 })) },
    motifs: [{ notes: 4, occurrenceCount: 9, occurrences: places }],
    techniques: [{ name: "vibrato", voices: [3], summary: "the frequency oscillates", evidence: { runs: 5 } }],
  });
  assert.deepEqual(shown.form, { distinctBars: 70 });
  assert.deepEqual(shown.motifs, [{ notes: 4, occurrenceCount: 9, firstOccurrences: ["voice 1 bar 0 beat 0.5", "voice 1 bar 1 beat 0.5", "voice 1 bar 2 beat 0.5"] }]);
  assert.deepEqual(shown.techniques, [{ name: "vibrato", voices: [3], evidence: { runs: 5 } }]);
});

test("a transformation counts the changed places and names the first", () => {
  const changed = Array.from({ length: 80 }, (_, index) => `/voices/${index}`);
  assert.deepEqual(shownReport({ changed, warnings: [] }), { changed: "80 places, first /voices/0, /voices/1, /voices/2, /voices/3, /voices/4", warnings: [] });
  assert.deepEqual(shownReport({ changed: ["/a"] }), { changed: ["/a"] });
});

test("a write of many bytes does not repeat them", async () => {
  const { client, memory } = memoryClient();
  const write = async (count) => textOf(await invoke("c64_memory", { op: "write", address: "$4000", bytes: "A9".repeat(count) }, context(client)));
  assert.match(await write(4), /^Wrote 4 bytes starting at \$4000\.\n(.*\n)*.*A9A9A9A9/);
  const text = await write(500);
  assert.match(text, /^Wrote 500 bytes starting at \$4000\./);
  assert.ok(text.length < 200, text);
  assert.equal(memory[0x4000 + 499], 0xa9);
});

test("compare states the part of a long pattern that differs", async () => {
  fs.writeFileSync(file("a.yaml"), SCORE);
  // The first change is in a groove of several hundred characters.
  const at = SCORE.indexOf("E4@pluck D4@pluck");
  assert.ok(at > 0);
  fs.writeFileSync(file("b.yaml"), `${SCORE.slice(0, at)}F4${SCORE.slice(at + 2)}`);
  const result = await invoke("c64_sidsource", { op: "compare", inputPath: file("a.yaml"), comparePath: file("b.yaml"), durationSeconds: 5, level: "T0", ladder: false });
  const text = textOf(result);
  const { first } = result.structuredContent.data.musical;
  assert.ok(first.some((change) => change.before.length > 200), JSON.stringify(first));
  assert.ok(Buffer.byteLength(text) < 1500, text);
  assert.match(text, /\.\.\..{1,40}E4@pluck.*\.\.\..{1,40}F4@pluck/);
});

test("performance_report states whole milliseconds, ten spans and the events on request", async () => {
  const previous = { dir: process.env.C64BRIDGE_DIAGNOSTICS_DIR, enable: process.env.C64BRIDGE_ENABLE_TEST_DIAGNOSTICS };
  process.env.C64BRIDGE_DIAGNOSTICS_DIR = file("diagnostics");
  process.env.C64BRIDGE_ENABLE_TEST_DIAGNOSTICS = "1";
  // Bun runs several test files in one process, and an earlier one may have opened a session elsewhere.
  resetDiagnosticsStateForTesting();
  try {
    installProcessDiagnostics("short-texts");
    for (let index = 0; index < 15; index += 1) {
      writeDiagnosticEvent("perf_span_end", { spanId: `s${index}`, category: "tool", name: `span${index}.`, outcome: "ok", durationMs: 900100.123 - index });
    }
    const report = (args = {}) => invoke("c64_system", { op: "performance_report", ...args });
    const plain = await report();
    const spans = (result) => (textOf(result).match(/span\d+\./g) ?? []).length;
    assert.equal(spans(plain), 10, textOf(plain));
    assert.match(textOf(plain), /span0\..*\b900100\b/);
    assert.doesNotMatch(textOf(plain), /900100\.1/);
    assert.match(textOf(plain), /timeline: \d+ events, listed with includeTimeline: true/);
    assert.ok(plain.structuredContent.data.topSpans.length > 10 && plain.structuredContent.data.timeline.length > 10);
    assert.equal(spans(await report({ maxEntries: 3, includeTimeline: false })), 3);
    assert.match(textOf(await report({ includeTimeline: true })), /event: perf_span_end|perf_span_end/);
  } finally {
    resetDiagnosticsStateForTesting();
    for (const [name, value] of [["C64BRIDGE_DIAGNOSTICS_DIR", previous.dir], ["C64BRIDGE_ENABLE_TEST_DIAGNOSTICS", previous.enable]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("extract sprites lists address and row count, and the bytes with includeRows", async () => {
  const { client, memory } = memoryClient();
  memory.fill(0x3c, 0x2000, 0x2000 + 64 * 16);
  const args = { op: "sprites", address: "$2000", length: 64 * 16 };
  const short = await invoke("c64_extract", args, context(client));
  const text = textOf(short);
  assert.equal(short.structuredContent.data.sprites.length, 16, text);
  assert.ok(Buffer.byteLength(text) < 1200, `${Buffer.byteLength(text)} bytes`);
  assert.match(text, /in every row: nonZeroRows=21 /);
  assert.match(text, /\$2040 \$81/);
  assert.doesNotMatch(text, /3C3C3C/i);
  assert.match(text, /includeRows/);
  assert.match(textOf(await invoke("c64_extract", { ...args, length: 64, includeRows: true }, context(client))), /3C ?3C ?3C/i);
});

test("an unknown VICE resource is named as such", async () => {
  const client = (message) => ({ async viceResourceGet() { throw new Error(message); } });
  const unknown = client("BM error 0x1 (object does not exist) in resource get 0x51");
  for (const args of [{ op: "resource_get", name: "SidNoSuch" }, { op: "resource_set", name: "SidNoSuch", value: 1 }]) {
    assert.match(textOf(await invoke("c64_vice", args, context(unknown))), /VICE does not know the resource SidNoSuch: BM error 0x1 /);
  }
  assert.doesNotMatch(textOf(await invoke("c64_vice", { op: "resource_get", name: "SidModel" }, context(client("the connection closed")))), /does not know/);
});

test("a secret is removed from the short form of a result too", () => {
  registerSecret("s3cr3t-short-form");
  const text = textOf(jsonResult({ entries: ["a", "b"] }, undefined, { shown: { entries: "2, first with s3cr3t-short-form" } }));
  assert.match(text, /entries: 2, first with /);
  assert.doesNotMatch(text, /s3cr3t-short-form/);
});
