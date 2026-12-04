// Roadmap T1 (a) and (b) on a real VICE (npm run test:vice:device, or VICE_TEST_TARGET=vice VICE_AVAILABLE=1).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { withViceLock } from "./helpers/knowledgeVice.mjs";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");
const RUNS = Number(process.env.GD2_SCENARIO_RUNS ?? 20);

const scenarioSession = (fn) => withViceLock(() => realViceSession({ port: 6540, display: ":140" }, fn));

/** Assembles the sprite program with the test hook and writes the PRG and a VICE label file. */
function buildSpriteProgram(dir) {
  const file = path.join(fixtures, "scenario", "sprite.asm");
  const result = assemblyToPrgDetailed(fs.readFileSync(file, "utf8"), {
    fileName: file,
    resolveInclude: (requested, from) => {
      const target = path.resolve(path.dirname(from), requested);
      return { contents: fs.readFileSync(target, "utf8"), fileName: target };
    },
  });
  const prgPath = path.join(dir, "sprite.prg");
  const symbolsFile = path.join(dir, "sprite.lbl");
  fs.writeFileSync(prgPath, result.prg);
  fs.writeFileSync(symbolsFile, [...result.symbols].map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}`).join("\n"));
  return { prgPath, symbolsFile };
}

/** Fire from frame 10 to 99 and from frame `secondPress` on: X starts at 24 and rises once per frame with fire held. */
function timeline(secondPress, hash) {
  return [
    { frame: 10, input: { joy2: ["fire"] } },
    { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] },
    { frame: 100, input: { joy2: [] } },
    { frame: secondPress, input: { joy2: ["fire"] } },
    { frame: 150, assert: [{ sprite: { index: 0, x: 144 } }, { memory: { at: "th_frame", type: "u16", equals: 150 } }] },
    { frame: 300, assert: [{ sprite: { index: 0, x: 294, enabled: true } }, { frameHash: hash }] },
  ];
}

test("real VICE: exact sprite X at frames 50, 150 and 300 in 20 identical runs; a one-frame input shift fails", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-scenario-"));
  try {
    const program = buildSpriteProgram(dir);
    await scenarioSession(async (call) => {
      const request = (secondPress, hash) => ({
        op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: 301, timeline: timeline(secondPress, hash), verbose: true,
      });
      // The first run learns the picture hash at frame 300; every later run must reproduce it.
      const probe = await call("c64_test", request(120, "00000000"));
      const hash = probe.steps[5].asserts[1].observed;
      assert.deepEqual(probe.failed.map((entry) => entry.kind), ["frameHash"], JSON.stringify(probe.failed));

      const results = [];
      for (let run = 0; run < RUNS; run += 1) {
        const result = await call("c64_test", request(120, hash));
        assert.equal(result.passed, true, `run ${run}: ${JSON.stringify(result.failed)}`);
        results.push(JSON.stringify(result));
      }
      assert.equal(new Set(results).size, 1, "every run gives the same result");
      console.log(`${RUNS} identical runs:`, results[0]);

      const shifted = await call("c64_test", request(121, hash));
      assert.equal(shifted.passed, false);
      assert.deepEqual(shifted.failed.find((entry) => entry.frame === 150 && entry.kind === "sprite"), {
        frame: 150, kind: "sprite", step: 4, expected: { x: 144 }, observed: { x: 143 },
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real VICE: a recorded timeline replays to the same final state in 20 runs; a shifted input step does not", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-record-"));
  try {
    const program = buildSpriteProgram(dir);
    const frameClock = { label: "frame_tick" };
    await scenarioSession(async (call) => {
      const outputPath = path.join(dir, "recorded.json");
      // The recording is stimulated through joyportSet and sampled back from th_joy, so the recorded input is what the program saw.
      const stimulus = [{ frame: 10, input: { joy2: ["fire"] } }, { frame: 100, input: { joy2: [] } }, { frame: 120, input: { joy2: ["fire"] } }];
      const recorded = await call("c64_test", { op: "record", program, frameClock, frames: 301, outputPath, timeline: stimulus });
      const timeline = JSON.parse(fs.readFileSync(outputPath, "utf8"));
      assert.deepEqual(timeline.slice(0, 3), stimulus);
      assert.deepEqual(timeline.at(-1).assert.map((entry) => Object.keys(entry)[0]), ["memory", "frameHash"]);
      assert.equal(timeline.at(-1).frame, 300);
      assert.equal(timeline.at(-1).assert[1].frameHash, recorded.finalHash);
      const results = [];
      for (let run = 0; run < RUNS; run += 1) {
        const result = await call("c64_test", { op: "replay", program, frameClock, timelinePath: outputPath, maxFrames: 301 });
        assert.equal(result.passed, true, `run ${run}: ${JSON.stringify(result.failed)}`);
        results.push(JSON.stringify(result));
      }
      assert.equal(new Set(results).size, 1);
      console.log(`${RUNS} identical replays:`, results[0]);
      const shifted = timeline.map((step) => (step.frame === 120 ? { ...step, frame: 121 } : step));
      const shiftedPath = path.join(dir, "shifted.json");
      fs.writeFileSync(shiftedPath, JSON.stringify(shifted));
      const result = await call("c64_test", { op: "replay", program, frameClock, timelinePath: shiftedPath, maxFrames: 301 });
      assert.equal(result.passed, false);
      assert.deepEqual(result.failed.map((entry) => entry.kind), ["frameHash"], "th_frame still reads 300; the picture differs");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function buildSfxProgram(dir, { callSfx }) {
  const file = path.join(fixtures, "scenario", "sfx.asm");
  const source = fs.readFileSync(file, "utf8");
  // The variant without the effect replaces the call by three NOPs.
  const text = callSfx ? source : source.replace("jsr sfx_play", "nop\n         nop\n         nop");
  const result = assemblyToPrgDetailed(text, {
    fileName: file,
    resolveInclude: (requested, from) => {
      const target = path.resolve(path.dirname(from), requested);
      return { contents: fs.readFileSync(target, "utf8"), fileName: target };
    },
  });
  const prgPath = path.join(dir, "sfx.prg");
  const symbolsFile = path.join(dir, "sfx.lbl");
  fs.writeFileSync(prgPath, result.prg);
  fs.writeFileSync(symbolsFile, [...result.symbols].map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}`).join("\n"));
  return { prgPath, symbolsFile };
}

const AUDIO_TIMELINE = [
  { frame: 5, assert: [{ audio: { active: false } }] },
  { frame: 10, input: { joy2: ["fire"] } },
  { frame: 12, input: { joy2: [] } },
  { frame: 15, assert: [{ audio: { voice: 1, active: true, levelMin: 100 } }, { audio: { voice: 2, active: false } }] },
  { frame: 60, assert: [{ audio: { active: false } }] },
];

test("real VICE: an audio assertion sees the SFX voice and fails when the SFX call is removed", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-audio-"));
  try {
    await scenarioSession(async (call) => {
      const run = (program) => call("c64_test", { op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: 61, timeline: AUDIO_TIMELINE });
      const withSfx = await run(buildSfxProgram(dir, { callSfx: true }));
      assert.equal(withSfx.passed, true, JSON.stringify(withSfx.failed));
      const without = await run(buildSfxProgram(dir, { callSfx: false }));
      assert.equal(without.passed, false);
      assert.deepEqual(without.failed.map((entry) => [entry.frame, entry.kind]), [[15, "audio"]]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real VICE: matrix over PAL/NTSC x 6581/8580 passes the sprite scenario in all four configurations", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-matrix-"));
  try {
    const program = buildSpriteProgram(dir);
    const scenarioPath = path.join(dir, "scenario.json");
    fs.writeFileSync(scenarioPath, JSON.stringify(timeline(120, "00000000").slice(0, 2)));
    await scenarioSession(async (call) => {
      const result = await call("c64_test", {
        op: "matrix", program, scenarioPath, frameClock: { label: "frame_tick" }, maxFrames: 60,
        axes: { videoStandard: ["PAL", "NTSC"], sidModel: ["6581", "8580"] },
      });
      console.log("matrix result:", JSON.stringify(result));
      assert.equal(result.passed, true, JSON.stringify(result));
      assert.deepEqual(result.configurations.map((entry) => entry.status), ["passed", "passed", "passed", "passed"]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
