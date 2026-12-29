import test from "#test/runner";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { composeScore } from "../src/sidsourceComposer.js";
import { arrangeSidSource } from "sidsource/compiler";
import { parseSidSource } from "sidsource/sidsource";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
async function generate(args) {
  const client = { runPrg: async () => ({ success: true }) };
  const platform = { id: "vice", features: [], limitedFeatures: [] };
  const result = await toolRegistry.invoke("c64_sound", { op: "generate", includeScore: true, ...args }, { client, logger, platform });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const score = parseSidSource(result.metadata.sidsource);
  return { ...result.metadata, score, arrangement: arrangeSidSource(score) };
}

test("generate plays the composer 2 piece of its seed, key and system", async () => {
  const original = await generate({ seed: 65, system: "PAL" });
  const repeat = await generate({ seed: 65, system: "PAL" });
  assert.equal(original.sidsource, repeat.sidsource);
  assert.notEqual(original.sidsource, (await generate({ seed: 7, system: "PAL" })).sidsource);
  const expected = composeScore({ root: "C4", style: "chiptune", seed: 65, system: "PAL" });
  assert.deepEqual(JSON.parse(original.sidsource), JSON.parse(JSON.stringify(expected.score)));
  assert.deepEqual([original.key, original.bars, original.speed], [expected.key, expected.bars, expected.speed]);
  assert.deepEqual(original.timeline.map(({ note }) => note), expected.leadTimeline.map(({ note }) => note));
  assert.equal(original.score.song.mode, "PAL");
  assert.equal(JSON.parse(original.sidsource).voices.length, 3);
  assert.ok(original.arrangement.voices.every((voice) => voice.notes.length > 0), "all three voices play");
});

knowledgeTest(["SWV-288"], "generate keeps the explicit root and system", async () => {
  const music = await generate({ root: "D4", system: "NTSC" });
  assert.equal(music.system, "NTSC");
  assert.equal(music.score.song.mode, "NTSC");
  assert.match(music.key, /^D /);
  assert.equal(music.root, "D4");
});

test("generate styles use their composer 2 profiles and tempos", async () => {
  for (const [style, tempo, profile] of [["chiptune", 130, "chip-aaba-minor"], ["ambient", 80, "soft-aaba-minor"], ["funk", 105, "funk-vc-dorian"]]) {
    const music = await generate({ style });
    assert.equal(music.tempo, tempo, style);
    assert.ok(JSON.parse(music.sidsource).title.includes(profile), `${style} uses ${profile}`);
  }
});

test("generate no longer takes the composer 1 arguments", async () => {
  for (const args of [{ pattern: "0,4,7" }, { steps: 8 }, { tempoMs: 120 }, { waveform: "saw" }, { preset: "expression" }]) {
    const result = await toolRegistry.invoke("c64_sound", { op: "generate", ...args }, { client: { runPrg: async () => ({ success: true }) }, logger, platform: { id: "vice", features: [], limitedFeatures: [] } });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
});
