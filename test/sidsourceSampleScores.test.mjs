// Scores with samples and scores of retired versions through the operations of c64bridge. A score with samples compiles to
// an RSID, which only a complete C64 can play.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import YAML from "yaml";
import { parseSidFile, parseSidSource } from "sidsource";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { workspace } from "./helpers/sidsourceCalls.mjs";

const { at, write } = workspace("sample-scores");
const digi = (method) => ({
  sidsource: 1.8, title: "Digi", mode: "PAL", tempo: 126,
  samples: { method, rate: 6000, defs: { kick: { kit: "kick" } }, triggers: [{ sample: "kick", at_beat: [0, 2] }] },
  instruments: { bass: { waveform: "saw", adsr: [0, 6, 9, 2] } },
  voices: [{ id: 1, instrument: "bass", patterns: { a: { length: 0.5, groove: "E2 E2 E3 E2 G2 G2 D2 D3" } } }],
  timeline: [{ bars: 1, layers: { v1: "a" } }],
});
const METHODS = ["volume", "volume_fast", "oscillator"];
const isRsid = (bytes) => Buffer.from(bytes).subarray(0, 4).toString("latin1") === "RSID";

function machine(platform = "c64u") {
  const started = [];
  const start = (method) => async (bytes) => { started.push({ method, bytes: Buffer.from(bytes) }); return { success: true }; };
  return {
    started,
    client: {
      async readMemoryRaw() { return new Uint8Array([1]); },
      runPrg: start("runPrg"), sidplayAttachment: start("sidplayAttachment"), sidSilenceAll: async () => ({ success: true }),
    },
    platform: { id: platform, features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {},
    // Audio of the device: a tone, so that the pipeline measures a sound.
    analyzer: async () => ({ analysis: { durationSeconds: 1, voices: [], global_metrics: { average_rms: 0.2, max_rms: 0.3 } } }),
  };
}
async function call(tool, args, ctx = machine()) {
  const result = await toolRegistry.invoke(tool, args, ctx);
  return { result, data: result.structuredContent?.data ?? result.structuredContent, text: result.content[0].text, ctx };
}
async function ok(...args) {
  const outcome = await call(...args);
  assert.notEqual(outcome.result.isError, true, outcome.text);
  return outcome;
}

for (const method of METHODS) {
  test(`a score with ${method} samples compiles to an RSID that renders, describes itself and is preserved`, async () => {
    const { data } = await ok("c64_sidsource", { op: "compile", sidsource: digi(method), output: "sid", outputPath: at(`${method}.sid`) });
    const bytes = fs.readFileSync(data.outputPath);
    assert.ok(isRsid(bytes));
    assert.equal(parseSidFile(bytes).songs, 1);
    const info = await ok("c64_sidsource", { op: "sid_info", inputPath: data.outputPath });
    assert.equal(info.data.magic, "RSID");
    const wav = await ok("c64_sidsource", { op: "render", sidsource: digi(method), durationSeconds: 1, outputPath: at(`${method}.wav`) });
    assert.ok(fs.statSync(wav.data.outputPath).size > 90_000, "one second at 48 kHz");
    const analysis = await ok("c64_sidsource", { op: "analyze_music", inputPath: data.outputPath, durationSeconds: 2 });
    assert.equal(analysis.result.isError, undefined);
  });

  test(`playback of ${method} samples hands an RSID to an Ultimate and a PRG to every backend`, async () => {
    const sid = await ok("c64_sound", { op: "compile_play", sidsource: digi(method), output: "sid" });
    assert.equal(sid.ctx.started.length, 1);
    assert.equal(sid.ctx.started[0].method, "sidplayAttachment");
    assert.ok(isRsid(sid.ctx.started[0].bytes));
    for (const platform of ["c64u", "vice"]) {
      const prg = await ok("c64_sound", { op: "compile_play", sidsource: digi(method) }, machine(platform));
      assert.equal(prg.ctx.started[0].method, "runPrg");
      assert.ok(prg.data.sampleBytes > 0);
      // The volume method leaves BASIC running; the other two keep the CPU, and only a reset stops them.
      assert.equal(/BASIC does not return.*resets the machine/.test(prg.text), method !== "volume", prg.text);
    }
  });
}

knowledgeTest(["SWV-304"], "play on VICE says that a reconstructed RSID has no samples and names the way to get them", async () => {
  const { data } = await ok("c64_sidsource", { op: "compile", sidsource: digi("volume_fast"), output: "sid", outputPath: at("tune.sid") });
  const played = await ok("c64_sound", { op: "play", inputPath: data.outputPath, durationSeconds: 2, outputDir: at("out") }, machine("vice"));
  assert.match(played.data.warnings.join("\n"), /samples.*op reconstruct.*audible: true/);
  const plain = await ok("c64_sidsource", { op: "compile", sidsource: { ...digi("volume"), samples: undefined }, output: "sid", outputPath: at("plain.sid") });
  const other = await ok("c64_sound", { op: "play", inputPath: plain.data.outputPath, durationSeconds: 2, outputDir: at("out") }, machine("vice"));
  assert.doesNotMatch(other.data.warnings.join("\n"), /audible/, "a PSID has no samples to lose");
});

// The text is all a user of an old score gets, so it must say what to change.
for (const [version, pattern] of [
  ["1.4", /changing the header to sidsource: 1\.7/], ["1.6", /changing the header to sidsource: 1\.7/], ["1.0", /port it by hand/],
]) {
  test(`a SIDSource ${version} score is refused by every operation that reads it, with the change it needs`, async () => {
    const score = YAML.stringify({ sidsource: 0, voices: [{ id: 1, waveform: "triangle", patterns: { a: { notes: ["C4"] } } }], timeline: [{ bars: 1, layers: { v1: "a" } }] })
      .replace("sidsource: 0", `sidsource: ${version}`);
    const file = write(`old-${version}.yaml`, score);
    for (const [tool, args] of [
      ["c64_sidsource", { op: "validate", inputPath: file }], ["c64_sidsource", { op: "compile", inputPath: file, outputPath: at("old.prg") }],
      ["c64_sidsource", { op: "lint", inputPath: file }], ["c64_sound", { op: "play", inputPath: file, outputDir: at("out") }],
      ["c64_sound", { op: "compile_play", sidsource: score }], ["c64_sound", { op: "pipeline", sidsource: score }],
    ]) {
      const { text, ctx } = await call(tool, args);
      assert.match(text, pattern, `${args.op}: ${text}`);
      assert.equal(ctx.started.length, 0);
    }
  });
}

test("a sample of the volume_fast method is auditioned at its full rate", async () => {
  const { data } = await ok("c64_sidsource", { op: "sample_render", definition: { kit: "kick" }, rate: 10000, outputDir: at("samples") });
  assert.equal(fs.readFileSync(data.outputPath).readUInt32LE(24), 10000);
});

test("convert reads an inline score given as an object, like the other operations", async () => {
  const { data } = await ok("c64_sidsource", { op: "convert", sidsource: digi("volume"), to: "sidsource", outputPath: at("inline.yaml") });
  assert.equal(data.from, "sidsource");
  assert.equal(parseSidSource(fs.readFileSync(data.outputPath, "utf8")).song.title, "Digi");
});
