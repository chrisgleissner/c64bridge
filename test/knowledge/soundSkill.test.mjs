// The sid-music skill, the SIDSource cookbook, the HIL and CI rendering documents and the c64bridge additions to the SIDSource
// specification against the tool schemas (mcp/tools.json), the bundled examples and the constants of the sidsource 0.11.0 package.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { DEFAULT_THRESHOLDS, FRAME_SECONDS, HOP_SECONDS } from "sidsource/similarity";
import { DEFAULT_QUALITY_THRESHOLDS } from "sidsource/quality";
import { DEFAULT_THRESHOLD_DB } from "sidsource/fidelity";
import { DEFAULT_COMPOSER2_PROFILES, generateSidSource } from "sidsource/generate";
import { composeScore } from "../../src/sidsourceComposer.js";
import { SIDSOURCE_EXAMPLES, readSidSourceExample } from "sidsource/examples";
import { listedOperationNames } from "../helpers/listingLines.mjs";
import { read, root } from "./soundOracles.mjs";

const skill = read(".github/skills/sid-music/SKILL.md") + read("data/sound/music-jobs.md");
const cookbook = read("doc/sidsource-cookbook.md");
const hil = read("doc/sidsource-hil.md");
const ci = read("doc/sidsource-ci-rendering.md");
const addendum = read("scripts/sidsource-spec-mcp.md");
const tools = JSON.parse(read("mcp/tools.json"));
const toolList = Array.isArray(tools) ? tools : tools.tools;
const opsOf = (name) => listedOperationNames(toolList.find((t) => t.name === name));
const allOps = new Set(toolList.flatMap(listedOperationNames));

/** Operation names written as `op: "name"` or `op: name` in a text, with the line number. */
export function mentionedOps(markdown) {
  const out = [];
  markdown.split("\n").forEach((line, i) => {
    const seen = new Set();
    for (const m of line.matchAll(/\bop: "?([a-z_]+)"?/g)) if (!seen.has(m[1])) { seen.add(m[1]); out.push({ op: m[1], line: i + 1 }); }
  });
  return out;
}
export const unknownOps = (markdown, known) => mentionedOps(markdown).filter(({ op }) => !known.has(op)).map(({ op, line }) => `${op} (line ${line})`);

knowledgeTest(["SWV-001", "SWV-010", "SWV-018", "SWV-020", "SWV-022", "SWV-040", "SWV-250", "SWV-251", "SWV-286"], "every operation named in the skill, the cookbook and the specification additions exists in the tool schemas", () => {
  for (const [file, text] of Object.entries({ skill, cookbook, addendum })) assert.deepEqual(unknownOps(text, allOps), [], file);
  // the two sound tools have the documented operations
  for (const op of ["play", "play_preset", "compile_play", "pipeline", "generate", "analyze", "record_analyze", "audition_sfx", "play_sid_file"]) assert.ok(opsOf("c64_sound").includes(op), op);
  for (const op of ["sample_render", "render", "convert", "validate", "lint", "format", "compile", "transform", "retarget", "reconstruct", "analyze_music", "compare", "sid_info", "sid_edit", "preserve",
    "compose", "complete", "inspect", "formats", "extract_instruments"]) assert.ok(opsOf("c64_sidsource").includes(op), op);
});

knowledgeTest(["SWV-018"], "an operation that does not exist is reported", () => {
  assert.deepEqual(unknownOps("Use `op: \"play_midi\"` or `op: render`.", allOps), ["play_midi (line 1)"]);
  assert.deepEqual(unknownOps("Use `op: \"play\"`.", allOps), []);
});

// ---- examples named in the skill ----
const exampleNames = new Set(SIDSOURCE_EXAMPLES.map((e) => e.name));
const sourceOf = (name) => fs.readFileSync(path.join(root, "data/sound/examples", `${name}.yaml`), "utf8");

knowledgeTest(["SWV-013", "SWV-014", "SWV-015"], "the examples that the skill recommends exist, with the properties the skill gives", () => {
  for (const name of ["acid_line", "arp_ballad", "drum_and_bass", "digi_groove", "metal_sync", "chamber_waltz", "title_fanfare", "stereo_echo", "ultisid_orchestra", "wall_of_sid", "chiptune_drive"]) {
    assert.ok(exampleNames.has(name) || fs.existsSync(path.join(root, "data/sound/examples", `${name}.yaml`)), name);
  }
  assert.ok(fs.existsSync(path.join(root, "data/sound/examples/fuer_elise.yaml")), "fuer_elise preset");
  const head = (name) => sourceOf(name).split("\n").slice(0, 6).join("\n");
  assert.match(sourceOf("drum_and_bass"), /^speed: 2$/m, "drum_and_bass runs at speed 2");
  assert.ok(!/speed 4 drums/.test(skill), "drum_and_bass was wrongly described as speed 4 drums");
  assert.match(skill, /`drum_and_bass` for a wavetable break kit at speed 2/);
  assert.match(sourceOf("drum_and_bass"), /wavetable/);
  assert.match(sourceOf("metal_sync"), /sync/i);
  assert.match(sourceOf("metal_sync"), /ring/i);
  assert.match(head("chamber_waltz"), /3\/4/);
  assert.match(head("title_fanfare"), /brass/);
  assert.match(sourceOf("acid_line"), /filter/);
  assert.match(sourceOf("arp_ballad"), /pwm|pulse/i);
  assert.match(sourceOf("digi_groove"), /^samples:/m);
  assert.match(head("stereo_echo"), /second SID/);
  assert.match(head("ultisid_orchestra"), /8 SIDs/);
  assert.match(head("wall_of_sid"), /9 SIDs/);
});

knowledgeTest(["SWV-016"], "the library instruments named in the skill occur in the SIDSource specification of the sidsource package", () => {
  const spec = fs.readFileSync(path.join(root, "node_modules/sidsource/data/sound/sidsource.md"), "utf8");
  for (const name of ["kick", "snare", "hat", "filter_bass", "chip_arp_major", "chip_arp_minor", "bell_ring", "sync_lead"]) {
    assert.ok(spec.includes(`lib:${name}`), `lib:${name}`);
    assert.ok(skill.includes(`lib:${name}`), `skill names lib:${name}`);
  }
  assert.ok(!spec.includes("lib:no_such_instrument"));
});

knowledgeTest(["SWV-064"], "the sound effect presets named in the skill have a fragment in data/sound/sfx", () => {
  const m = /`sfxPreset` \(([^)]*)\)/.exec(skill);
  const names = [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]);
  assert.equal(names.length, 8);
  for (const name of names) assert.ok(fs.existsSync(path.join(root, "data/sound/sfx", `${name}.yaml`)), name);
  assert.deepEqual(fs.readdirSync(path.join(root, "data/sound/sfx")).map((f) => f.replace(/\.yaml$/, "")).sort(), [...names].sort());
});

// ---- ring modulation sideband ----
knowledgeTest(["SWV-017"], "an octave source keeps the ring modulation products harmonic; an off-key source gives a difference tone", () => {
  const hz = (semitonesFromA4) => 440 * 2 ** (semitonesFromA4 / 12);
  const b4 = hz(2), asharp5 = hz(13), b5 = hz(14);
  const difference = Math.abs(asharp5 - b4), a4 = 440;
  assert.ok(Math.abs(1200 * Math.log2(difference / a4)) < 10, `difference ${difference.toFixed(1)} Hz is within 10 cents of A4`);
  // octave source: difference equals the carrier and the sum is its third harmonic
  assert.ok(Math.abs(b5 - b4 - b4) < 1e-9);
  assert.ok(Math.abs((b5 + b4) / b4 - 3) < 1e-9);
  const doc = fs.readFileSync(path.join(root, "data/sound/sid-programming-best-practices.md"), "utf8");
  assert.match(doc, /a B4 carrier and an A#5 source produce an A4 sideband/);
  assert.match(doc, /An octave source keeps the carrier's harmonics aligned/);
  assert.match(skill, /read "Pitched Ring Modulation" in `c64:\/\/sound\/sid\/best-practices`/);
  // a wrong sideband claim would be caught: the difference of B4 and A#5 is not G4
  assert.ok(Math.abs(1200 * Math.log2(difference / hz(-2))) > 100);
});

// ---- thresholds in the HIL document ----
const num = (s) => Number(s.replace(",", "."));
knowledgeTest(["SWV-163"], "the pass thresholds and frame sizes of the reference comparison equal the constants of sidsource/similarity", () => {
  assert.equal(DEFAULT_THRESHOLDS.chromaMedian, 0.6);
  assert.equal(DEFAULT_THRESHOLDS.onset, 0.5);
  assert.equal(DEFAULT_THRESHOLDS.controlMargin, 0.2);
  assert.equal(DEFAULT_THRESHOLDS.balanceError, 0.3);
  assert.match(hil, /A pass needs chroma median >= 0\.6, onset correlation >= 0\.5, both at least 0\.2 above the controls, and balance error <= 0\.3/);
  assert.equal(FRAME_SECONDS, 0.3);
  assert.equal(HOP_SECONDS, 0.05);
  assert.match(hil, /Similarity on 300 ms frames every 50 ms/);
  assert.match(hil, /offsets from -200 ms to `--latency-ms` \(default 4000\)/);
  assert.match(hil, /fraction of frames above 0\.7/);
  assert.match(hil, /the best 8 are ranked by the mean chroma similarity of 48 frames/);
  assert.ok(num("0.6") !== DEFAULT_THRESHOLDS.onset, "a wrong threshold would differ");
});

knowledgeTest(["SWV-172"], "the 6 dB presence threshold equals DEFAULT_THRESHOLD_DB of sidsource/fidelity", () => {
  assert.equal(DEFAULT_THRESHOLD_DB, 6);
  assert.match(hil, /exceeds 6 dB and the fundamental alone exceeds 6 dB/);
});

/** [text of the quality table row, expected constant checks]. */
const QUALITY_ROWS = [
  ["| clipping |", ["samples at or above 0.99", "run >= 3", "run >= 8 or more than 1e-4"], (t) => t.clipLevel === 0.99 && t.clipRunWarn === 3 && t.clipRunFail === 8 && t.clipFractionFail === 1e-4],
  ["| glitches (score) |", ["8×", "absolute floor of 0.02", "| 1 event | 6 events |"], (t) => t.glitchRatio === 8 && t.glitchFloor === 0.02 && t.glitchWarn === 1 && t.glitchFail === 6],
  ["| dropouts (score) |", ["-66 dBFS for more than 30 ms", "| 1 | 3 |"], (t) => t.dropoutFloorDb === -66 && t.dropoutMs === 30 && t.dropoutFail === 3],
  ["| tonal balance |", ["12 dB below, or centroid above 2.5 kHz", "20 dB, or 3.5 kHz"], (t) => t.bassBelowMidWarnDb === 12 && t.bassBelowMidFailDb === 20 && t.centroidWarnHz === 2500 && t.centroidFailHz === 3500],
  ["| fullness |", ["within 15 dB", "bass above -60 dBFS", "below 0.5 / 0.8", "below 0.25 / 0.5"], (t) => t.fullnessWithinDb === 15 && t.fullnessBands === 3 && t.bassBarFloorDb === -60 && t.fullnessWarn === 0.5 && t.bassBarWarn === 0.8 && t.fullnessFail === 0.25 && t.bassBarFail === 0.5],
  ["| dynamics |", ["-30..-8 dBFS", "below 3 dB"], (t) => t.rmsLowDb === -30 && t.rmsHighDb === -8 && t.sectionFlatDb === 3 && t.lraFlatDb === 3],
  ["| repetition (score) |", ["more than 75 % of bars above 0.95", "more than 90 %"], (t) => t.repeatSimilarity === 0.95 && t.repeatWarn === 0.75 && t.repeatFail === 0.9],
  ["| stereo |", ["loss above 3 dB", "above 6 dB"], (t) => t.monoLossWarnDb === 3 && t.monoLossFailDb === 6],
  ["| pitch stability (score) |", ["notes of 0.3 s or more", "above 15 cents", "above 30 cents"], (t) => t.longNoteSeconds === 0.3 && t.detuneWarnCents === 15 && t.detuneFailCents === 30],
  ["| pre-roll |", ["up to 50 ms before the offset", "| above -60 dBFS | above -50 dBFS |"], (t) => t.preRollWarnDb === -60 && t.preRollFailDb === -50],
];

/** Problems of the quality table rows against the thresholds. */
export function checkQualityTable(markdown, thresholds) {
  const problems = [];
  for (const [prefix, fragments, ok] of QUALITY_ROWS) {
    const row = markdown.split("\n").find((l) => l.startsWith(prefix));
    if (!row) { problems.push(`${prefix}: row missing`); continue; }
    for (const f of fragments) if (!row.includes(f) && !(f.startsWith("|") && markdown.includes(f))) problems.push(`${prefix}: text "${f}" missing`);
    if (!ok(thresholds)) problems.push(`${prefix}: constants differ`);
  }
  return problems;
}

knowledgeTest(["SWV-181", "SWV-182", "SWV-183", "SWV-184", "SWV-185", "SWV-186", "SWV-187", "SWV-188", "SWV-189", "SWV-284"], "the quality gate table equals DEFAULT_QUALITY_THRESHOLDS of sidsource/quality", () => {
  assert.deepEqual(checkQualityTable(hil, DEFAULT_QUALITY_THRESHOLDS), []);
});

knowledgeTest(["SWV-284"], "the quality gate table has one row for every check that sidsource/quality produces", () => {
  const source = fs.readFileSync(path.resolve("node_modules/sidsource/dist/audio/sidSourceQuality.js"), "utf8");
  const checks = new Set([...source.matchAll(/checks\.(\w+) =/g)].map((m) => m[1]));
  assert.equal(checks.size, 10, [...checks].join(", "));
  assert.equal(QUALITY_ROWS.length, checks.size, "a check without a table row, or a row without a check");
  assert.ok(checks.has("preRoll"));
});

knowledgeTest(["SWV-181", "SWV-185"], "a changed threshold in the quality gate table or in the constants is reported", () => {
  assert.ok(checkQualityTable(hil.replace("run >= 8 or more than 1e-4", "run >= 9 or more than 1e-4"), DEFAULT_QUALITY_THRESHOLDS).length > 0);
  assert.ok(checkQualityTable(hil, { ...DEFAULT_QUALITY_THRESHOLDS, centroidWarnHz: 3000 }).length > 0);
});

// ---- CI rendering ----
knowledgeTest(["SWV-200", "SWV-205", "SWV-207"], "the render counts (14 examples, 13 without samples, 28 files) follow from the public examples", () => {
  const withSamples = SIDSOURCE_EXAMPLES.filter((e) => /^samples:/m.test(readSidSourceExample(e.name)));
  assert.equal(SIDSOURCE_EXAMPLES.length, 14);
  assert.deepEqual(withSamples.map((e) => e.name), ["digi_groove"]);
  assert.equal(SIDSOURCE_EXAMPLES.length - withSamples.length, 13);
  assert.match(ci, /renders the 14 public SIDSOURCE example scores/);
  assert.match(ci, /The 13 examples without CIA2 samples/);
  assert.match(ci, /attaches the 28 MP3\/YAML files/);
  assert.equal(SIDSOURCE_EXAMPLES.length * 2, 28);
  assert.ok(readSidSourceExample("game_songs").includes("title"), "game_songs has a song named title");
  assert.match(ci, /`game_songs` holds three songs; its MP3 contains the first one, `title`/);
});

knowledgeTest(["SWV-215"], "the pinned ROM commit of the CI document is the one in the Dockerfile", () => {
  const docker = read("Dockerfile.sidsource-render");
  const commit = /pinned to commit `([0-9a-f]{40})`/.exec(ci)[1];
  assert.equal(commit, "ad178dbe4d48cd6a317737a8e0e7e662f7e33d32");
  assert.ok(docker.includes(`open-roms/${commit}/`));
  assert.ok((docker.match(/sha256sum -c/g) ?? []).length >= 3, "each ROM is checked against a hash");
  assert.ok(docker.includes("C64BRIDGE_VICE_ROM_DIR"));
  assert.ok(fs.existsSync(path.join(root, "doc/third-party/MEGA65-Open-ROMs-LICENSE.txt")));
});

knowledgeTest(["SWV-213"], "the render script applies a 10 dB gain to the sample example only", () => {
  const script = read("scripts/render-sidsource-examples.mjs");
  assert.match(script, /audioGainDb: doc\.samples \? 10 : 0/);
  assert.match(ci, /fixed 10 dB gain/);
});

// ---- generated pieces in the specification additions ----
knowledgeTest(["SWV-286", "SWV-287", "SWV-289"], "the styles, tempos and profiles in the additions equal the sidsource composer 2 output, and generate and compose both use it", () => {
  const composed = (style) => generateSidSource({ composer: 2, style, seed: 1, system: "PAL" });
  assert.equal(composed("chiptune").tempo, 130);
  assert.equal(composed("ambient").tempo, 80);
  assert.equal(composed("funk").tempo, 105);
  assert.deepEqual(DEFAULT_COMPOSER2_PROFILES, { chiptune: "chip-aaba-minor", ambient: "soft-aaba-minor", funk: "funk-vc-dorian" });
  for (const style of Object.keys(DEFAULT_COMPOSER2_PROFILES)) assert.equal(composed(style).profile.name, DEFAULT_COMPOSER2_PROFILES[style]);
  assert.match(addendum, /`chiptune` \(130 BPM\), `ambient` \(80 BPM\) and `funk` \(105 BPM\)/);
  assert.match(addendum, /`chip-aaba-minor`, `soft-aaba-minor` and `funk-vc-dorian`/);
  assert.match(addendum, /`op: generate` and `op: compose` both use composer 2/);
  // Behaviour, not wording: composeScore returns the arrangement of composer 2, and the two ops call it.
  assert.equal("sections" in composeScore({ style: "chiptune", seed: 1, system: "PAL", root: "C4" }), true);
  assert.match(read("src/tools/audio.ts"), /composeScore\(\{\s*root: parsed\.root, style, seed: parsed\.seed, system,?\s*\}\)/);
  assert.match(read("src/tools/sidsourceOperations.ts"), /composeScore\(\{[^}]*style, seed, system/);
  assert.deepEqual(composeScore({ style: "chiptune", seed: 1, system: "PAL", root: "C3" }).score, generateSidSource({ style: "chiptune", seed: 1, system: "PAL", root: "C3" }).score, "the options reach the composer unchanged");
});

knowledgeTest(["SWV-278", "SWV-277"], "sample_render defaults to a kick at 4000 Hz and writes below artifacts/samples", () => {
  const schema = toolRegistry.list().find((t) => t.name === "c64_sidsource").inputSchema.properties;
  assert.equal(schema.rate.default, 4000);
  const source = read("src/tools/registry/sidsource.ts");
  assert.match(source, /definition \?\? \{ kit: "kick" \}, rate \?\? 4000/);
  assert.match(source, /defaultHostOutputDir\("artifacts", "samples"\)/);
  assert.match(addendum, /defaults to a kick at 4,000 Hz/);
});

knowledgeTest(["SWV-050", "SWV-005"], "a SID file on VICE is reconstructed for 30 s by default and renders 30 s", () => {
  assert.match(read("src/tools/sidsourcePlay.ts"), /const SID_HORIZON_SECONDS = 30;/);
  assert.match(read("src/tools/sidsourceRender.ts"), /const SID_SECONDS = 30;/);
  assert.match(skill, /For a SID file on VICE set `durationSeconds` for more than the first 30 s/);
  assert.match(skill, /a SID file renders 30 s unless `durationSeconds` is set/);
});

knowledgeTest(["SWV-022"], "render with action stems refuses a SID file, as the skill says", () => {
  assert.match(read("src/tools/sidsourceRender.ts"), /Stems need a score: use action solo for each voice of a SID file/);
  assert.match(skill, /a SID file is refused: use `solo` per voice/);
  assert.ok(!/for one file per voice of a score, `action: "solo"`/.test(skill));
});

test("the cookbook names input files that exist", () => {
  for (const f of ["harbour_lights.mid", "tin_robot.mod"]) assert.ok(fs.existsSync(path.join(root, "examples/pulse-guard/convert", f)), f);
  for (const name of ["harbour_lights.mid", "tin_robot.mod"]) assert.ok(cookbook.includes(name));
});

// ---- play-call counts in the sfx preset headers ----
knowledgeTest(["SWV-064"], "the 'About N play calls' header of each sfx preset equals the sum of its step waits (wait defaults to 1)", () => {
  const dir = path.join(root, "data/sound/sfx");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".yaml"))) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const claimed = Number(/About (\d+) play calls/.exec(text.split("\n")[0])?.[1]);
    let sum = 0;
    for (const line of text.split("\n")) {
      if (!/^\s+- \{/.test(line)) continue;
      const w = /wait: (\d+)/.exec(line);
      sum += Math.max(1, w ? Number(w[1]) : 1);
    }
    assert.equal(claimed, sum, `${f}: header says ${claimed}, steps sum to ${sum}`);
  }
});
