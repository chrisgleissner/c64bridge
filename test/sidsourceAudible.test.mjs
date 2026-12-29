// Recovery of the sound of a tune (`reconstruct` with `audible`) and the comparison of two tunes by hearing thresholds
// (`compare` with `audible`). The original is compiled from a score with samples, so its notes, SIDs and samples are known.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import YAML from "yaml";
import { parseSidSource } from "sidsource";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { ok, rejected, workspace } from "./helpers/sidsourceCalls.mjs";

const { at, write } = workspace("audible");
const DIGI = {
  sidsource: 1.8, title: "Two bars", mode: "PAL", tempo: 126,
  samples: { method: "volume_fast", rate: 6000, defs: { kick: { kit: "kick" } }, triggers: [{ sample: "kick", at_beat: [0, 2] }] },
  instruments: { bass: { waveform: "saw", adsr: [0, 6, 9, 2] } },
  voices: [{ id: 1, instrument: "bass", patterns: { a: { length: 0.5, groove: "E2 E2 E3 E2 G2 G2 D2 D3" } } }],
  timeline: [{ section: "Verse", bars: 2, layers: { v1: "a" } }],
};
let original;
const originalSid = async () => original ??= (await ok({ op: "compile", sidsource: DIGI, output: "sid", outputPath: at("original.sid") })).outputPath;

const call = (args, extra = {}) => toolRegistry.invoke("c64_sidsource", args, {
  client: {}, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {}, ...extra,
});

knowledgeTest(["SWV-305", "SWV-306"], "reconstruct with audible recovers the samples of a tune, and its result names a comparison that finds no audible difference", async () => {
  const sid = await originalSid();
  assert.equal(fs.readFileSync(sid).subarray(0, 4).toString("latin1"), "RSID");
  const progress = [];
  const result = await call(
    { op: "reconstruct", inputPath: sid, audible: true, durationSeconds: 5, outputPath: at("recovered.yaml") },
    { reportProgress: (completed) => progress.push(completed) },
  );
  assert.notEqual(result.isError, true, result.content[0].text);
  const { data } = result.structuredContent;
  assert.ok(progress.length > 4 && progress.every((value, i) => i === 0 || value > progress[i - 1]), "progress increases");
  const score = parseSidSource(fs.readFileSync(data.outputPath, "utf8"));
  assert.equal(score.samples.fast, true);
  assert.equal(data.audible, true);
  assert.equal(data.recovery.samples, score.samples.defs.size ?? Object.keys(score.samples.defs).length);
  assert.ok(data.recovery.samples > 0);
  // The exact calls of the original player are not the aim here, so there is no verdict on them.
  assert.equal(data.verdict, "recovered");
  assert.deepEqual(data.next, { op: "compare", inputPath: sid, comparePath: data.outputPath, audible: true, durationSeconds: 3.5 });

  const judged = await ok(data.next);
  assert.equal(judged.verdict, "transparent");
  assert.equal(judged.score, 100);
  assert.equal(judged.notes.matched, judged.notes.original);
  assert.match(judged.basis, /calculated.*not.*listeners/);
});

knowledgeTest(["SWV-306"], "compare with audible places what differs in the score and keeps the full report in a file", async () => {
  const changed = structuredClone(DIGI);
  changed.voices[0].patterns.a.groove = "E2 E2 E3 E2 A2 G2 D2 D3";
  const data = await ok({ op: "compare", inputPath: await originalSid(), comparePath: write("changed.yaml", YAML.stringify(changed)), audible: true, level: "T0", durationSeconds: 3 });
  assert.equal(data.verdict, "audible");
  assert.ok(data.score < 100 && data.score > 0, String(data.score));
  assert.equal(data.soundCompared, false, "level T0 compares the registers");
  const text = data.report.join("\n");
  assert.match(text, /G2 against A2|A2 against G2/);
  assert.match(text, /Verse/, "the place in the score");
  assert.doesNotMatch(text, /--registers-only/, "options of another program");
  const full = JSON.parse(fs.readFileSync(data.completeFile, "utf8"));
  assert.ok(full.differences.length > 0 && full.groups.length > 0);
  assert.ok(JSON.stringify(data).length < 6000, "the result stays short");
});

knowledgeTest(["SWV-306"], "compare with audible measures a score against itself as identical, also from its text", async () => {
  const data = await ok({ op: "compare", sidsource: DIGI, comparePath: write("same.yaml", YAML.stringify(DIGI)), audible: true });
  assert.equal(data.verdict, "identical");
  assert.equal(data.seconds, 2.3, "by default the length of the score without the last 1.5 s");
  assert.equal(data.soundCompared, true);
});

for (const [op, extra] of [["reconstruct", {}], ["compare", { comparePath: "same.yaml" }]]) {
  test(`a cancelled ${op} with audible stops at the pass that runs and writes nothing`, async () => {
    const sid = await originalSid();
    write("same.yaml", YAML.stringify(DIGI));
    const controller = new AbortController();
    const passes = new Set();
    const output = at(`cancelled-${op}.yaml`);
    const result = await call({
      op, inputPath: sid, audible: true, durationSeconds: 60,
      ...(extra.comparePath ? { comparePath: at(extra.comparePath) } : { outputPath: output }),
    }, {
      signal: controller.signal,
      reportProgress: (completed, total, message) => { passes.add(message); if (message.endsWith("pass 2")) controller.abort(); },
    });
    assert.equal(result.isError, true);
    assert.equal(result.metadata.cancelled, true);
    assert.equal(passes.size, 2, [...passes].join());
    assert.equal(fs.existsSync(output), false);
  });
}

test("audible is refused where it cannot apply", async () => {
  const sid = await originalSid();
  const dump = (await ok({ op: "convert", inputPath: sid, to: "vice-dump", durationSeconds: 1, outputPath: at("source.dump") })).outputPath;
  await rejected({ op: "reconstruct", inputPath: dump, audible: true }, /audible needs a SID file/);
  await rejected({ op: "compare", inputPath: sid, comparePath: sid, audible: true, ladder: true }, /ladder does not apply with audible/);
  await rejected({ op: "compare", inputPath: sid, comparePath: sid, audible: true, song: 2 }, /song must be/);
});
