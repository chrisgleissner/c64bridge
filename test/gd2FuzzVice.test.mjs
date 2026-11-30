// Roadmap F4 (a), (b) and (c) on a real VICE (npm run test:vice:device, or VICE_TEST_TARGET=vice VICE_AVAILABLE=1).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");
const DEFECTS = {
  crash: "edge_jam .byte $02        ; JAM",
  lock: "         lda #1\n         sta dead",
  ram: "",
};
const INIT = {
  ram: "         inc $c000\n         lda $c000\n         cmp #2\n         bne ramok\n         .byte $02\nramok",
};

/** Assembles the walker program with one planted defect and writes the PRG and a VICE label file. */
function buildWalker(dir, defect) {
  const file = path.join(fixtures, "fuzz", "walker.asm");
  const source = fs.readFileSync(file, "utf8").replace(";;DEFECT;;", DEFECTS[defect]).replace(";;INIT;;", INIT[defect] ?? "");
  const result = assemblyToPrgDetailed(source, {
    fileName: file,
    resolveInclude: (requested, from) => {
      const target = path.resolve(path.dirname(from), requested);
      return { contents: fs.readFileSync(target, "utf8"), fileName: target };
    },
  });
  const prgPath = path.join(dir, `walker-${defect}.prg`);
  const symbolsFile = path.join(dir, `walker-${defect}.lbl`);
  fs.writeFileSync(prgPath, result.prg);
  fs.writeFileSync(symbolsFile, [...result.symbols].map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}`).join("\n"));
  return { prgPath, symbolsFile };
}

test("real VICE: a planted crash is found within the seed budget, diagnosed, replayed from its timeline, and the seed repeats", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzz-"));
  try {
    const program = buildWalker(dir, "crash");
    await realViceSession({ port: 6590, display: ":190" }, async (call) => {
      const request = (outputDir) => ({
        op: "fuzz", program, frameClock: { label: "frame_tick" }, seed: 6, runs: 3, framesPerRun: 200,
        stateHash: [{ at: "px", length: 1 }], softlockFrames: 150, outputDir,
      });
      const first = await call("c64_test", request(path.join(dir, "out-a")));
      console.log(JSON.stringify(first));
      assert.ok(first.crashed >= 1, `no crash found: ${JSON.stringify(first)}`);
      const crash = first.crashes[0];
      assert.equal(crash.verdict, "jam");
      assert.equal(crash.symbol, "edge_jam");

      // The saved timeline reproduces the crash at the same frame.
      const replay = await call("c64_test", {
        op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: crash.replay.maxFrames, timelinePath: crash.replay.timelinePath, hardReset: crash.replay.hardReset,
      });
      assert.deepEqual(replay.failed.map((entry) => [entry.kind, entry.frame]), [["frameClock", crash.frame]], JSON.stringify(replay));

      // The same seed gives the same input sequence and the same outcome.
      const second = await call("c64_test", request(path.join(dir, "out-b")));
      assert.equal(second.inputDigest, first.inputDigest);
      assert.deepEqual(second.crashes.map((c) => [c.run, c.frame, c.inputHash]), first.crashes.map((c) => [c.run, c.frame, c.inputHash]));
      assert.ok(first.coverage.sampledInstructions > 0, "CPU history gave coverage");
      assert.ok(first.coverage.symbolsCovered >= 3, JSON.stringify(first.coverage));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real VICE: a planted softlock is reported at the frame where the state stopped changing", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzz-"));
  try {
    const program = buildWalker(dir, "lock");
    await realViceSession({ port: 6591, display: ":191" }, async (call) => {
      const script = [{ frames: 30, joy2: ["left"] }, { frames: 20, joy2: ["left", "fire"] }, { frames: 20, joy2: ["right"] }];
      const result = await call("c64_test", {
        op: "fuzz", program, frameClock: { label: "frame_tick" }, seed: 1, runs: 1, framesPerRun: 300, policy: { script },
        stateHash: [{ at: "px", length: 1 }], softlockFrames: 40, outputDir: path.join(dir, "out"),
      });
      assert.equal(result.softlocked, 1, JSON.stringify(result));
      const [lock] = result.softlocks;
      assert.equal(lock.detectedAt, lock.stuckFrom + 40 - 1);
      // The saved timeline shows px reaching 24 at stuckFrom and not before: the hash stopped changing there.
      const probe = await call("c64_test", {
        op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: lock.replay.maxFrames, timelinePath: lock.replay.timelinePath,
        verbose: true,
      });
      const timeline = JSON.parse(fs.readFileSync(lock.replay.timelinePath, "utf8"));
      const asserts = [
        { frame: lock.stuckFrom - 1, assert: [{ memory: { at: "px", type: "u8", equals: 25 } }] },
        { frame: lock.stuckFrom, assert: [{ memory: { at: "px", type: "u8", equals: 24 } }] },
        { frame: lock.detectedAt, assert: [{ memory: { at: "px", type: "u8", equals: 24 } }] },
      ];
      const checked = await call("c64_test", {
        op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: lock.replay.maxFrames,
        timeline: [...timeline.filter((step) => step.input), ...asserts],
      });
      assert.equal(probe.passed, true);
      assert.deepEqual(checked.failed, [], JSON.stringify(checked.failed));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("real VICE: RAM outside the program does not carry from one run to the next, so two calls give the same verdicts", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzz-"));
  try {
    // Start-up increments $C000 and jams when it reaches 2: a second start without a hard reset crashes.
    const program = buildWalker(dir, "ram");
    await realViceSession({ port: 6592, display: ":192" }, async (call) => {
      const request = (outputDir) => ({
        op: "fuzz", program, frameClock: { label: "frame_tick" }, seed: 4, runs: 3, framesPerRun: 20,
        stateHash: [{ at: "px", length: 1 }], softlockFrames: 20, outputDir,
      });
      const first = await call("c64_test", request(path.join(dir, "out-a")));
      const second = await call("c64_test", request(path.join(dir, "out-b")));
      assert.equal(first.crashed, 0, JSON.stringify(first.crashes));
      assert.equal(second.crashed, 0, JSON.stringify(second.crashes));
      assert.equal(second.inputDigest, first.inputDigest);
      assert.deepEqual(second.survival, first.survival);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
