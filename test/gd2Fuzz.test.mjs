// Roadmap F4 (VICE part): deterministic tests of the fuzz core with a fake machine that behaves like
// test/fixtures/gd2/fuzz/walker.asm, and of the tool's argument handling.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRng, generateInputs, hashInputs, quantiles, runFuzz, runSeed } from "../src/testing/fuzz.js";
import { FrameClockTimeoutError, ProgramCrashError, parseTimeline, runScenario } from "../src/testing/scenario.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

/**
 * A machine like the walker program: X starts at 40, left decrements it down to 24, right
 * increments it up to 200. At X = 24 with left and fire held, `bug: "crash"` jams the CPU (the next
 * frame-clock stop never comes) and `bug: "lock"` freezes the input handling.
 */
function walker({ bug, coverage, diagnose, wrap } = {}) {
  let x = 40;
  let joy = 0xff;
  let dead = false;
  let crashed = false;
  let current = -1;
  return {
    backend: "fake",
    modes: ["exact"],
    observer: {
      readMemory: async (address, length) => Uint8Array.from({ length }, (_, i) => (address + i === 0x1000 ? x : 0)),
      readIo: async () => new Uint8Array(0x16),
      readScreenText: async () => "",
      frameHash: async () => "0".repeat(64),
    },
    async start() {},
    async waitForFrame(target) {
      // Like the VICE driver: one machine frame per step, frames between two calls pass without the run loop acting.
      while (current < target) {
        const frame = current + 1;
        if (crashed) throw new FrameClockTimeoutError(frame, 1);
        current = frame;
        if (frame === 0 || dead) continue;
        const left = (joy & 0x04) === 0;
        const right = (joy & 0x08) === 0;
        const fire = (joy & 0x10) === 0;
        if (wrap) {
          // No wall: X wraps around, so any horizontal input changes the state.
          if (left) x = x > 24 ? x - 1 : 200;
          if (right) x = x < 200 ? x + 1 : 24;
          continue;
        }
        if (left) {
          if (x > 24) x -= 1;
          else if (fire && bug === "crash") { crashed = true; throw new FrameClockTimeoutError(frame, 1); }
          else if (fire && bug === "lock") { dead = true; continue; }
        }
        if (right && x < 200) x += 1;
      }
    },
    async applyJoystick(port, value) { if (port === 2) joy = value; },
    async typeKeys() {},
    async capture() { return ""; },
    async finish() {},
    ...(coverage ? { sampleCoverage: coverage } : {}),
    ...(diagnose ? { diagnoseCrash: diagnose } : {}),
  };
}

function options(extra = {}) {
  return {
    createDriver: () => walker(),
    seed: 7,
    runs: 20,
    framesPerRun: 400,
    policy: "random",
    stateHash: [{ at: "$1000", length: 1 }],
    softlockFrames: 40,
    outputDir: fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzz-")),
    ...extra,
  };
}

function cleanup(opts) { fs.rmSync(opts.outputDir, { recursive: true, force: true }); }

// ------------------------------------------------------------------------------------ inputs

test("the same seed gives the same input sequence; another seed gives another", () => {
  const a = generateInputs("random", runSeed(7, 3), 300);
  const b = generateInputs("random", runSeed(7, 3), 300);
  const c = generateInputs("random", runSeed(8, 3), 300);
  assert.deepEqual(a, b);
  assert.equal(hashInputs(a), hashInputs(b));
  assert.notEqual(hashInputs(a), hashInputs(c));
  assert.notEqual(hashInputs(generateInputs("random", runSeed(7, 4), 300)), hashInputs(a));
});

test("generated input starts at frame 0, changes the held directions at every step and stays inside the run", () => {
  const steps = generateInputs("random", 123, 200);
  assert.equal(steps[0].frame, 0);
  let previous;
  for (const step of steps) {
    assert.ok(step.frame < 200);
    const held = step.input.joy2.join(",");
    assert.notEqual(held, previous, "a step is only emitted when the held directions change");
    previous = held;
  }
  parseTimeline(steps, 200);
});

test("a scripted policy repeats its segments until the last frame", () => {
  const steps = generateInputs({ script: [{ frames: 3, joy2: ["left"] }, { frames: 2, joy2: ["fire"] }] }, 0, 12);
  assert.deepEqual(steps.map((step) => [step.frame, step.input.joy2.join("+")]), [[0, "left"], [3, "fire"], [5, "left"], [8, "fire"], [10, "left"]]);
});

test("createRng is a pure function of the seed", () => {
  const first = Array.from({ length: 4 }, createRng(42));
  const again = Array.from({ length: 4 }, createRng(42));
  assert.deepEqual(first, again);
  assert.ok(first.every((value) => value >= 0 && value < 1));
});

// ------------------------------------------------------------------------------------ runs

test("a planted crash (left and fire at the left edge) is found within the seed budget and the saved timeline replays it", async () => {
  const opts = options({
    createDriver: () => walker({ bug: "crash", diagnose: async () => ({ verdict: "jam", pc: { address: "$0825", symbol: "edge" }, notes: ["JAM"] }) }),
  });
  try {
    const result = await runFuzz(opts);
    assert.ok(result.crashed >= 1, `crashes: ${result.crashed}`);
    assert.equal(result.crashed + result.softlocked + result.survived, 20);
    const crash = result.crashes[0];
    assert.equal(crash.verdict, "jam");
    assert.equal(crash.symbol, "edge");
    assert.equal(crash.replay.hardReset, true);
    // The replay runs the saved timeline through run_scenario on the same machine model.
    const steps = parseTimeline(JSON.parse(fs.readFileSync(crash.replay.timelinePath, "utf8")), crash.replay.maxFrames);
    const replay = await runScenario(steps, walker({ bug: "crash" }), { maxFrames: crash.replay.maxFrames });
    assert.deepEqual(replay.failed.map((entry) => [entry.kind, entry.frame]), [["frameClock", crash.frame]]);
  } finally { cleanup(opts); }
});

test("a crash that the driver found itself carries its report", async () => {
  const report = { verdict: "brk", pc: { address: "$0850", symbol: "main+16" }, notes: ["BRK at main+16 ($0850)"] };
  const driver = () => ({ ...walker(), async waitForFrame(frame) { if (frame >= 3) throw new ProgramCrashError(3, report); }, diagnoseCrash: async () => { throw new Error("not asked"); } });
  const opts = options({ createDriver: driver, runs: 1, framesPerRun: 60 });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.crashed, 1);
    const [crash] = result.crashes;
    assert.deepEqual([crash.frame, crash.verdict, crash.pc, crash.symbol], [3, "brk", "$0850", "main+16"]);
    const replay = await runScenario([{ frame: 5, input: { joy2: [] } }], driver(), { maxFrames: 6 });
    assert.equal(replay.failed[0].kind, "crash");
  } finally { cleanup(opts); }
});

test("a run that never crashes survives every frame", async () => {
  const opts = options({ runs: 5, softlockFrames: 150 });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.survived, 5);
    assert.equal(result.survival.min, 400);
    assert.deepEqual(result.crashes, []);
  } finally { cleanup(opts); }
});

test("a planted softlock is reported with the frame at which the state hash stopped changing", async () => {
  // Hold left for 30 frames: X reaches 24 after 16 processed frames. Then left and fire freeze the input handling.
  const script = [{ frames: 30, joy2: ["left"] }, { frames: 20, joy2: ["left", "fire"] }, { frames: 20, joy2: ["right"] }];
  const opts = options({ createDriver: () => walker({ bug: "lock" }), policy: { script }, runs: 1, framesPerRun: 200, softlockFrames: 30 });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.softlocked, 1);
    const [lock] = result.softlocks;
    assert.equal(lock.stuckFrom, 16);
    assert.equal(lock.detectedAt, 16 + 30 - 1);
    assert.equal(result.survival.max, 16);
  } finally { cleanup(opts); }
});

test("an unchanged state is no softlock while the input does not change either", async () => {
  const opts = options({ policy: { script: [{ frames: 5, joy2: [] }] }, runs: 1, framesPerRun: 100, softlockFrames: 20 });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.softlocked, 0);
    assert.equal(result.survived, 1);
  } finally { cleanup(opts); }
});

test("the same seed gives the same result and input digest in two runs", async () => {
  const a = options({ createDriver: () => walker({ bug: "crash" }) });
  const b = options({ createDriver: () => walker({ bug: "crash" }) });
  const other = options({ createDriver: () => walker({ bug: "crash" }), seed: 8 });
  try {
    const first = await runFuzz(a);
    const second = await runFuzz(b);
    const different = await runFuzz(other);
    const strip = (result) => ({ ...result, outputDir: "", crashes: result.crashes.map((c) => ({ ...c, replay: c.replay.maxFrames })) });
    assert.deepEqual(strip(first), strip(second));
    assert.notEqual(first.inputDigest, different.inputDigest);
  } finally { cleanup(a); cleanup(b); cleanup(other); }
});

test("coverage is grouped by symbol and lists the labels that never ran", async () => {
  const symbols = new Map([["main", 0x0810], ["edge", 0x0830], ["never", 0x0850], ["th_tick", 0x0900], ["screen", 0x0400]]);
  const opts = options({
    createDriver: () => walker({ coverage: async () => [0x0810, 0x0812, 0x0832, 0x0901, 0x0400] }),
    runs: 1, framesPerRun: 16, symbols, codeRange: { start: 0x0801, end: 0x09ff },
  });
  try {
    const { coverage } = await runFuzz(opts);
    assert.equal(coverage.distinctAddresses, 5);
    assert.deepEqual(coverage.covered, [{ symbol: "main", addresses: 2 }, { symbol: "edge", addresses: 1 }, { symbol: "th_tick", addresses: 1 }]);
    assert.deepEqual(coverage.uncovered, ["never"]);
    assert.equal(coverage.symbolsTotal, 4);
    assert.equal(coverage.sampled, true);
    assert.match(coverage.note, /label that is data.*before frame 0/);
  } finally { cleanup(opts); }
});

test("coverage reports that CPU history is missing when the driver cannot sample", async () => {
  const opts = options({ createDriver: () => walker({ coverage: async () => { throw new Error("unknown command"); } }), runs: 1, framesPerRun: 8 });
  try {
    const { coverage } = await runFuzz(opts);
    assert.match(coverage.note, /needs 3\.10/);
    assert.equal(coverage.sampled, true);
  } finally { cleanup(opts); }
});

test("survival quantiles", () => {
  assert.deepEqual(quantiles([10, 20, 30, 40, 100]), { min: 10, p25: 20, median: 30, p75: 40, p90: 100, max: 100, mean: 40 });
});

test("a cancelled fuzz returns the report of the runs that finished", async () => {
  const controller = new AbortController();
  const opts = options({ signal: controller.signal, onRun: (run) => { if (run === 1) controller.abort(); } });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.cancelled, true);
    assert.equal(result.runsCompleted, 1);
    assert.equal(result.survived, 1);
    assert.equal(result.survival.max, 400);
  } finally { cleanup(opts); }
});

test("any abort reason, such as a timeout, returns the partial report", async () => {
  const controller = new AbortController();
  const opts = options({ signal: controller.signal, onRun: (run) => { if (run === 1) controller.abort(new DOMException("took too long", "TimeoutError")); } });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.cancelled, true);
    assert.equal(result.runsCompleted, 1);
  } finally { cleanup(opts); }
});

test("random input never holds opposite directions on one axis", () => {
  for (let seed = 0; seed < 200; seed += 1) {
    for (const step of generateInputs("random", seed, 100)) {
      const held = step.input.joy2;
      assert.ok(!(held.includes("left") && held.includes("right")), `seed ${seed}: ${held}`);
      assert.ok(!(held.includes("up") && held.includes("down")), `seed ${seed}: ${held}`);
    }
  }
});

test("a program that cannot sit at a wall reports no softlock over 200 random runs", async () => {
  const opts = options({ createDriver: () => walker({ wrap: true }), runs: 200, framesPerRun: 400, softlockFrames: 60 });
  try {
    const result = await runFuzz(opts);
    assert.equal(result.softlocked, 0, JSON.stringify(result.softlocks.map((lock) => [lock.run, lock.stuckFrom])));
    assert.equal(result.survived, 200);
  } finally { cleanup(opts); }
});

test("a constant held input is no softlock, however long the state stays the same", async () => {
  const frozen = () => { const d = walker(); d.observer.readMemory = async () => new Uint8Array(1); return d; };
  const opts = options({ createDriver: frozen, policy: { script: [{ frames: 300, joy2: ["left"] }] }, runs: 1, framesPerRun: 200, softlockFrames: 20 });
  try {
    assert.equal((await runFuzz(opts)).softlocked, 0, "one input state only");
  } finally { cleanup(opts); }
});

test("an input applied less than 10 frames before the check does not make a frozen state a softlock", async () => {
  // The state is frozen from frame 0 (dead from the start); the second input state comes at frame 35, only 4 frames before the check at 39.
  const script = [{ frames: 35, joy2: [] }, { frames: 100, joy2: ["right"] }];
  const opts = options({ createDriver: () => { const d = walker(); d.observer.readMemory = async () => new Uint8Array(1); return d; }, policy: { script }, runs: 1, framesPerRun: 39, softlockFrames: 30 });
  try {
    assert.equal((await runFuzz(opts)).softlocked, 0);
  } finally { cleanup(opts); }
  const later = options({ createDriver: () => { const d = walker(); d.observer.readMemory = async () => new Uint8Array(1); return d; }, policy: { script }, runs: 1, framesPerRun: 60, softlockFrames: 30 });
  try {
    const result = await runFuzz(later);
    assert.equal(result.softlocked, 1);
    assert.equal(result.softlocks[0].stuckFrom, 0);
    assert.equal(result.softlocks[0].detectedAt, 45);
  } finally { cleanup(later); }
});

test("failures beyond maxFailures are counted but get no entry and no timeline file", async () => {
  const opts = options({ createDriver: () => walker({ bug: "crash" }), runs: 40, maxFailures: 1 });
  try {
    const result = await runFuzz(opts);
    assert.ok(result.crashed >= 3, `crashed ${result.crashed}`);
    assert.equal(result.crashes.length, 1);
    assert.equal(result.failuresNotSaved, result.crashed - 1);
    assert.equal(fs.readdirSync(opts.outputDir).length, 1);
    assert.ok(!fs.readFileSync(result.crashes[0].replay.timelinePath, "utf8").includes("\n"), "compact JSON");
  } finally { cleanup(opts); }
});

test("runs x framesPerRun above the limit and a script policy with several runs are rejected", async () => {
  const big = options({ runs: 1000, framesPerRun: 3000 });
  const script = options({ policy: { script: [{ frames: 5, joy2: [] }] }, runs: 2 });
  try {
    await assert.rejects(() => runFuzz(big), (error) => error.path === "$.runs" && /2000000/.test(error.message));
    await assert.rejects(() => runFuzz(script), (error) => error.path === "$.runs" && /script policy/.test(error.message));
  } finally { cleanup(big); cleanup(script); }
});

// ------------------------------------------------------------------------------------ tool

function toolContext(platform, client) {
  return { client, platform: { id: platform, features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} };
}

test("c64_test fuzz is refused on the Ultimate backends before any device access", async () => {
  for (const platform of ["c64u", "u2"]) {
    const client = new Proxy({}, { get(_target, key) { if (key === "getAvailableBackends") return () => [platform]; throw new Error("unexpected client access"); } });
    await assert.rejects(
      () => toolRegistry.invoke("c64_test", { op: "fuzz" }, toolContext(platform, client)),
      (error) => /fuzz runs on the vice backend only.*later milestone/.test(error.message),
    );
  }
});

test("c64_test fuzz rejects a softlock window longer than the run and an unknown state label before touching the machine", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-fuzz-"));
  try {
    const prg = path.join(dir, "g.prg");
    fs.writeFileSync(prg, Buffer.from([0x01, 0x08, 0x00, 0x00, 0x00]));
    const client = { async viceExclusiveMonitor() { throw new Error("machine touched"); }, getAvailableBackends: () => ["vice"] };
    const base = {
      op: "fuzz", program: { prgPath: prg }, frameClock: { rasterLine: 251 }, seed: 1, runs: 2, framesPerRun: 10,
      stateHash: [{ at: "$1000", length: 1 }], softlockFrames: 5, outputDir: path.join(dir, "out"),
    };
    const long = await toolRegistry.invoke("c64_test", { ...base, softlockFrames: 20 }, toolContext("vice", client));
    assert.equal(long.isError, true);
    assert.match(long.content[0].text, /softlockFrames cannot exceed framesPerRun/);
    const unknown = await toolRegistry.invoke("c64_test", { ...base, stateHash: [{ at: "score", length: 1 }] }, toolContext("vice", client));
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /score/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
