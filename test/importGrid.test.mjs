// Imports of MIDI, MusicXML and ABC files: the grid follows the note starts of the file, and moved notes are a loss.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSidSource } from "sidsource";
import { exportEvents } from "sidsource/export";
import { convertOnGrid, exactGrid } from "../src/tools/sidsourceGrid.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-grid-"));
process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
const at = (name) => path.join(work, name);
const PPQ = 480;

/** A MIDI file of one track; `notes` are [tick, length, pitch]. */
function midi(notes, { bpm = 125 } = {}) {
  const variable = (n) => { const out = [n & 127]; while ((n >>= 7)) out.unshift((n & 127) | 128); return out; };
  const uint = (n, size) => Array.from({ length: size }, (_, i) => (n >> (8 * (size - 1 - i))) & 255);
  const events = [[0, 0, [0xff, 0x51, 3, ...uint(Math.round(6e7 / bpm), 3)]]];
  for (const [tick, length, pitch] of notes) events.push([tick, 2, [0x90, pitch, 100]], [tick + length, 1, [0x80, pitch, 0]]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let last = 0;
  const track = events.flatMap(([tick, , data]) => { const delta = variable(tick - last); last = tick; return [...delta, ...data]; }).concat([0, 0xff, 0x2f, 0]);
  return Buffer.from([..."MThd"].map((c) => c.charCodeAt(0)).concat(uint(6, 4), uint(0, 2), uint(1, 2), uint(PPQ, 2), [..."MTrk"].map((c) => c.charCodeAt(0)), uint(track.length, 4), track));
}
const run = (count, step, length = step - 10) => Array.from({ length: count }, (_, i) => [i * step, length, 72 + [0, 4, 7][i % 3]]);
/** The note starts of a score in beats. */
const starts = (score) => exportEvents(parseSidSource(score)).voices.flatMap((voice) => voice.notes).map((note) => note.on.tick / 480);
const beatsOf = (notes) => notes.map(([tick]) => tick / PPQ);
function near(actual, expected, tolerance = 0.011) {
  assert.equal(actual.length, expected.length);
  actual.forEach((beat, i) => assert.ok(Math.abs(beat - expected[i]) <= tolerance, `note ${i}: beat ${beat}, expected ${expected[i]}`));
}
const quantised = (losses) => losses.filter((loss) => loss.code === "timing.quantised");

async function sound(args, { client = {}, id = "vice" } = {}) {
  const ctx = {
    client: { async readMemoryRaw() { return new Uint8Array([1]); }, ...client },
    platform: { id, features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {},
  };
  const result = await toolRegistry.invoke("c64_sound", args, ctx);
  return { data: result.structuredContent?.data, error: result.isError ? result.content[0].text : undefined };
}

test("[A:TOOL-992] a MIDI file of triplets keeps the time of every note", async () => {
  const notes = run(48, 160);
  fs.writeFileSync(at("triplets.mid"), midi(notes));
  const { data, error } = await sound({ op: "convert", inputPath: at("triplets.mid"), to: "sidsource", includeScore: true, verify: true });
  assert.equal(error, undefined);
  assert.equal(Math.round(1 / data.defaults.grid), 3);
  assert.deepEqual(quantised(data.losses), []);
  assert.equal(data.metrics.sourceVsOutput.noteF1, 1);
  near(starts(data.sidsource), beatsOf(notes));
});

for (const [name, notes, cells] of [
  ["quarter notes and 16ths", [...run(4, 480), [1920, 100, 60], [2040, 100, 62]], 4],
  ["triplets of 16ths", run(48, 80), 6],
  ["32nds", run(48, 60), 8],
  ["16ths and triplets", [...run(12, 160), ...run(16, 120).map(([tick, ...rest]) => [tick + 1920, ...rest])], 12],
]) {
  test(`[A:TOOL-992] the grid is the coarsest that holds every note start: ${name}`, async () => {
    const result = await convertOnGrid(midi(notes, { bpm: 100 }), "midi", { from: "midi", to: "sidsource" });
    assert.equal(Math.round(1 / result.defaults.grid), cells);
    assert.deepEqual(quantised(result.losses), []);
    near(starts(result.score), beatsOf(notes));
  });
}

test("[A:TOOL-993] a performance off any grid is imported in 16ths, and the moved notes are a loss that names grid", async () => {
  const notes = run(16, 480, 200).map(([tick, ...rest], i) => [tick + [0, 37, 71, 13][i % 4], ...rest]);
  const result = await convertOnGrid(midi(notes), "midi", { from: "midi", to: "sidsource" });
  assert.equal(result.defaults.grid, 0.25);
  const [loss] = quantised(result.losses);
  assert.equal(loss.count, 12);
  assert.equal(loss.severity, "approx");
  assert.match(loss.message, /^12 of 16 note starts moved to the grid of 1\/4 beat, by up to 0\.10\d beats\. Set grid \(beats\)/);
  assert.notEqual(result.severity, "info");
});

test("[A:TOOL-993] grid sets the grid, and a coarser one than the music is a loss", async () => {
  const notes = run(48, 160);
  fs.writeFileSync(at("set.mid"), midi(notes));
  const { data } = await sound({ op: "convert", inputPath: at("set.mid"), to: "sidsource", grid: 0.25, includeScore: true });
  assert.equal(data.defaults.grid, undefined);
  assert.equal(quantised(data.losses)[0].count, 32);
  const fine = await sound({ op: "convert", inputPath: at("set.mid"), to: "sidsource", grid: 1 / 12, includeScore: true });
  assert.deepEqual(quantised(fine.data.losses), []);
  near(starts(fine.data.sidsource), beatsOf(notes));
  const other = await sound({ op: "convert", inputPath: path.resolve("data/sound/examples/fuer_elise.yaml"), to: "midi", grid: 0.25 });
  assert.match(other.error, /grid applies to MIDI, MusicXML, ABC and MUS files only/);
});

test("[A:TOOL-993b] a rounded grid of triplets is the exact one for every format, and other grids stay as given", async () => {
  const mixed = midi([...run(12, 160), ...run(16, 120).map(([tick, ...rest]) => [tick + 1920, ...rest])]);
  const abc = Buffer.from("X:1\nT:Triplets\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\n(3CEG (3ceg C2 D2|\n");
  for (const [format, bytes] of [["midi", mixed], ["musicxml", Buffer.from(xml(4, 12))], ["abc", abc]]) {
    const exact = await convertOnGrid(bytes, format, { from: format, to: "sidsource", grid: 1 / 12 });
    for (const grid of [0.083, 0.08333, 0.083333, 0.0833333333]) {
      const rounded = await convertOnGrid(bytes, format, { from: format, to: "sidsource", grid });
      assert.equal(rounded.score, exact.score, `${format} ${grid}`);
      assert.deepEqual(quantised(rounded.losses), []);
    }
  }
  assert.deepEqual([0.333333, 0.667, 1.3333, 0.1667, 0.0417, 0.020833].map((grid) => Math.round(48 * exactGrid(grid) * 1e9) / 1e9), [16, 32, 64, 8, 2, 1]);
  for (const grid of [0.25, 0.2, 0.125, 0.0625, 0.03125, 0.375, 0.5, 0.6, 1, 1.5, 4, 0.08]) assert.equal(exactGrid(grid), grid);
  const score = "sidsource: 1.7\ntempo: 120\nvoices:\n  - { id: 1, waveform: pulse, patterns: { a: { notes: [C4, E4, G4] } } }\ntimeline:\n  - { bars: 1, layers: { v1: a } }\n";
  const quantise = async (grid) => (await sound({ op: "transform", action: "quantise", sidsource: score, grid, includeScore: true, outputPath: at(`q-${grid}.yaml`) })).data?.sidsource;
  assert.ok(await quantise(1 / 12));
  assert.equal(await quantise(0.083333), await quantise(1 / 12 + 1e-7));
});

test("[A:TOOL-993c] a tempo that the MIDI or MusicXML importer limits is a loss", async () => {
  const xmlAt = (bpm) => Buffer.from(xml(12, 4).replace('tempo="125"', `tempo="${bpm}"`));
  for (const [format, make] of [["midi", (bpm) => midi(run(8, 480), { bpm })], ["musicxml", xmlAt]]) {
    for (const [bpm, tempo] of [[250, 220], [20, 30]]) {
      const result = await convertOnGrid(make(bpm), format, { from: format, to: "sidsource" });
      assert.match(result.score, new RegExp(`tempo: ${tempo}\\b`));
      const [loss] = result.losses.filter(({ code }) => code === `${format}.tempo.clamped`);
      assert.deepEqual([loss.count, loss.severity, result.severity], [1, "approx", "approx"], JSON.stringify(result.losses));
      assert.match(loss.message, /a tempo outside 30 to 220 BPM/);
    }
    assert.deepEqual((await convertOnGrid(make(200), format, { from: format, to: "sidsource" })).losses, []);
  }
  fs.writeFileSync(at("fast.mid"), midi(run(8, 480), { bpm: 250 }));
  const { data } = await sound({ op: "convert", inputPath: at("fast.mid"), to: "sidsource", outputPath: at("fast.yaml") });
  assert.equal(data.losses[0].code, "midi.tempo.clamped");
  // The advice of the message: a score may be faster than the importer writes it.
  fs.writeFileSync(at("fast250.yaml"), fs.readFileSync(at("fast.yaml"), "utf8").replaceAll("tempo: 220", "tempo: 250"));
  const speed = async (name) => (await sound({ op: "compile", inputPath: at(name), outputPath: at(`${name}.prg`) })).data.durationSeconds;
  const [slow, fast] = [await speed("fast.yaml"), await speed("fast250.yaml")];
  assert.ok(Math.abs(slow / fast - 250 / 220) < 0.02, `${slow} s and ${fast} s`);
});

test("[A:TOOL-992] play and render use the grid of the file", async () => {
  const notes = run(24, 160);
  fs.writeFileSync(at("play.mid"), midi(notes));
  const { data, error } = await sound({ op: "play", inputPath: at("play.mid"), outputDir: work }, { client: { async runPrg() { return { success: true }; } } });
  assert.equal(error, undefined);
  near(starts(fs.readFileSync(data.score.outputPath, "utf8")), beatsOf(notes));
  assert.deepEqual(quantised(data.losses), []);
  const rendered = await sound({ op: "render", inputPath: at("play.mid"), outputPath: at("play.wav") });
  assert.equal(rendered.error, undefined);
  assert.ok(!JSON.stringify(rendered.data).includes("timing.quantised"));
});

const xml = (duration, count) => `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>L</part-name></score-part></part-list><part id="P1">${[1, 2].map((m) => `<measure number="${m}">${m === 1 ? `<attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><direction><sound tempo="125"/></direction>` : ""}${Array.from({ length: count }, (_, i) => `<note><pitch><step>${"CEG"[i % 3]}</step><octave>5</octave></pitch><duration>${duration}</duration></note>`).join("")}</measure>`).join("")}</part></score-partwise>`;

test("[A:TOOL-992] a MusicXML file of triplets keeps the time of every note, and a forced grid reports the moves", async () => {
  const source = Buffer.from(xml(4, 12));
  const result = await convertOnGrid(source, "musicxml", { from: "musicxml", to: "sidsource" });
  near(starts(result.score), Array.from({ length: 24 }, (_, i) => i / 3));
  assert.deepEqual(quantised(result.losses), []);
  const coarse = await convertOnGrid(source, "musicxml", { from: "musicxml", to: "sidsource", grid: 0.5 });
  assert.match(quantised(coarse.losses)[0].message, /^16 of 24 note starts moved to the grid of 1\/2 beat, by up to 0\.167 beats/);
});

test("[A:TOOL-992] an ABC tune with triplets keeps the time of every note", async () => {
  const source = Buffer.from("X:1\nT:Triplets\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\n(3CEG (3ceg C2 D2|(3CEG (3ceg C2 D2|\n");
  const result = await convertOnGrid(source, "abc", { from: "abc", to: "sidsource" });
  assert.equal(Math.round(1 / result.defaults.grid), 3);
  assert.ok(!result.losses.some((loss) => /moved or resized/.test(loss.message)), JSON.stringify(result.losses));
  const bar = [0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3, 2, 3];
  near(starts(result.score), [...bar, ...bar.map((beat) => beat + 4)]);
});

test("a file that cannot be read is refused with the importer's message", async () => {
  await assert.rejects(convertOnGrid(Buffer.from("MThd"), "midi", { from: "midi", to: "sidsource" }), /./);
});
