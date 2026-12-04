import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs/promises";
import { metaModule } from "../../src/tools/meta/index.js";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { createLogger, tmpPath } from "./helpers.mjs";

test("cross_platform_greeting switches backends, captures screenshots, and restores the starting backend", async () => {
  const switches = [];
  const renders = [];
  let activeBackend = "vice";
  const { dir } = tmpPath("program", "cross-platform-greeting");
  await fs.rm(dir, { recursive: true, force: true });

  const ctx = {
    client: {
      getAvailableBackends() {
        return ["vice", "c64u"];
      },
      async getActiveBackendType() {
        return activeBackend;
      },
      switchBackend(backend) {
        switches.push(backend);
        activeBackend = backend;
      },
      async renderGreetingScreen({ message }) {
        renders.push({ backend: activeBackend, message });
        return { success: true };
      },
      async readScreen() {
        return activeBackend === "vice"
          ? "READY.\nHAVE A GREAT DAY, VICE!"
          : "READY.\nHAVE A GREAT DAY, C64U!";
      },
      async captureFrames() {
        return {
          backend: activeBackend,
          frames: [
            {
              frameNumber: null,
              width: 2,
              height: 2,
              bitsPerPixel: 4,
              pixels: Uint8Array.from([0, 1, 2, 3]),
              complete: true,
            },
          ],
        };
      },
    },
    logger: createLogger(),
    setPlatform(target) {
      activeBackend = target;
      return { id: target, features: [], limitedFeatures: [] };
    },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    outputPath: dir,
    timeoutMs: 100,
    pollIntervalMs: 50,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.deepEqual(data.requestedBackends, ["vice", "c64u"]);
  assert.equal(data.results.length, 2);
  assert.equal(data.results.every((entry) => entry.success === true), true);
  assert.equal(renders.length, 2);
  assert.equal(renders[0].backend, "vice");
  assert.equal(renders[1].backend, "c64u");
  assert.equal(data.results.every((entry) => entry.executionMode === "direct_screen_write"), true);
  assert.equal(typeof data.toolCallLatencyMs, "number");
  assert.equal(typeof data.restoreBackendLatencyMs, "number");
  assert.equal(typeof data.orchestrationOverheadMs, "number");
  assert.equal(data.results.every((entry) => Array.isArray(entry.timeline)), true);
  assert.equal(data.results.every((entry) => entry.timeline.some((phase) => phase.name === "capture_screenshot")), true);
  assert.equal(data.results.every((entry) => entry.timeline.some((phase) => phase.name === "persist_screenshot")), true);
  assert.equal(switches.join(","), "vice,c64u,vice");
  assert.equal(activeBackend, "vice");
  await fs.stat(data.results[0].screenshotPath);
  await fs.stat(data.results[1].screenshotPath);
  await fs.stat(data.reportPath);
});

knowledgeTest(["MEM-047"], "cross_platform_greeting uses the visible VICE fast path by default for a single backend", async () => {
  const originalVisible = process.env.VICE_VISIBLE;
  const originalForceXvfb = process.env.FORCE_XVFB;
  const originalDisableXvfb = process.env.DISABLE_XVFB;
  process.env.VICE_VISIBLE = "true";
  delete process.env.FORCE_XVFB;
  delete process.env.DISABLE_XVFB;

  let activeBackend = "vice";
  let screenReads = 0;
  let captures = 0;

  try {
    const ctx = {
      client: {
        getAvailableBackends() {
          return ["vice"];
        },
        async getActiveBackendType() {
          return activeBackend;
        },
        switchBackend(backend) {
          activeBackend = backend;
        },
        async renderGreetingScreen() {
          return { success: true };
        },
        async readScreen() {
          screenReads += 1;
          return "READY.\nHELLO VICE";
        },
        async captureFrames() {
          captures += 1;
          return { backend: activeBackend, frames: [] };
        },
      },
      logger: createLogger(),
      platform: { id: "vice", features: [], limitedFeatures: [] },
      rag: {},
      setPlatform(target) {
        return { id: target, features: [], limitedFeatures: [] };
      },
    };

    const res = await metaModule.invoke("cross_platform_greeting", {
      platforms: ["vice"],
      messageTemplate: "HELLO VICE",
    }, ctx);

    assert.equal(res.isError, undefined);
    assert.equal(screenReads, 0);
    assert.equal(captures, 0);
    assert.equal(res.structuredContent?.data?.fastPath, "visible_vice_no_probe");
  } finally {
    if (originalVisible === undefined) {
      delete process.env.VICE_VISIBLE;
    } else {
      process.env.VICE_VISIBLE = originalVisible;
    }
    if (originalForceXvfb === undefined) {
      delete process.env.FORCE_XVFB;
    } else {
      process.env.FORCE_XVFB = originalForceXvfb;
    }
    if (originalDisableXvfb === undefined) {
      delete process.env.DISABLE_XVFB;
    } else {
      process.env.DISABLE_XVFB = originalDisableXvfb;
    }
  }
});

knowledgeTest(["MEM-047"], "cross_platform_greeting takes the no-probe fast path with no graphical session; verify and captureScreenshot turn it off (documented in bootstrap.md and fast-paths.md)", async () => {
  const keys = ["VICE_VISIBLE", "FORCE_XVFB", "DISABLE_XVFB", "DISPLAY", "WAYLAND_DISPLAY"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  let active = "vice";
  let reads = 0;
  let captures = 0;
  const ctx = {
    client: {
      getAvailableBackends() { return ["vice"]; },
      async getActiveBackendType() { return active; },
      switchBackend(b) { active = b; },
      async renderGreetingScreen() { return { success: true }; },
      async readScreen() { reads += 1; return "READY.\nHELLO VICE"; },
      async captureFrames() { captures += 1; return { backend: active, frames: [] }; },
    },
    logger: createLogger(),
    setPlatform(t) { active = t; return { id: t, features: [], limitedFeatures: [] }; },
  };
  try {
    const fast = await metaModule.invoke("cross_platform_greeting", { platforms: ["vice"], messageTemplate: "HELLO VICE" }, ctx);
    assert.equal(fast.structuredContent?.data?.fastPath, "visible_vice_no_probe");
    assert.equal(reads + captures, 0);
    const checked = await metaModule.invoke("cross_platform_greeting", { platforms: ["vice"], messageTemplate: "HELLO VICE", verify: true, captureScreenshot: true }, ctx);
    assert.notEqual(checked.structuredContent?.data?.fastPath, "visible_vice_no_probe");
    assert.ok(reads > 0);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test("cross_platform_greeting falls back to BASIC upload when direct greeting rendering is unavailable", async () => {
  const runs = [];
  let activeBackend = "vice";

  const ctx = {
    client: {
      getAvailableBackends() {
        return ["vice"];
      },
      async getActiveBackendType() {
        return activeBackend;
      },
      switchBackend(backend) {
        activeBackend = backend;
      },
      async uploadAndRunBasic(program) {
        runs.push(program);
        return { success: true };
      },
      async readScreen() {
        return "READY.\nHAVE A GREAT DAY, VICE!";
      },
    },
    logger: createLogger(),
    setPlatform(target) {
      activeBackend = target;
      return { id: target, features: [], limitedFeatures: [] };
    },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    platforms: ["vice"],
    verify: true,
    captureScreenshot: false,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  assert.equal(runs.length, 1);
  assert.equal(res.structuredContent?.data?.results?.[0]?.executionMode, "basic_program");
});

test("cross_platform_greeting reuses and releases a prepared C64U capture session", async () => {
  let activeBackend = "c64u";
  let prepared = 0;
  let released = 0;
  const captureArgs = [];

  const ctx = {
    client: {
      getAvailableBackends() {
        return ["c64u"];
      },
      async getActiveBackendType() {
        return activeBackend;
      },
      switchBackend(backend) {
        activeBackend = backend;
      },
      async renderGreetingScreen() {
        return { success: true };
      },
      async prepareVideoCapture() {
        prepared += 1;
      },
      async releaseVideoCapture() {
        released += 1;
      },
      async readScreen() {
        return "READY.\nHAVE A GREAT DAY, C64U!";
      },
      async captureFrames(options) {
        captureArgs.push(options ?? {});
        return {
          backend: activeBackend,
          frames: [
            {
              frameNumber: null,
              width: 2,
              height: 2,
              bitsPerPixel: 4,
              pixels: Uint8Array.from([0, 1, 2, 3]),
              complete: true,
            },
          ],
        };
      },
    },
    logger: createLogger(),
    setPlatform(target) {
      activeBackend = target;
      return { id: target, features: [], limitedFeatures: [] };
    },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    platforms: ["c64u"],
    outputPath: tmpPath("program", "capture-reuse").dir,
    timeoutMs: 100,
    pollIntervalMs: 50,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  assert.equal(prepared, 1);
  assert.equal(released, 1);
  assert.equal(captureArgs.length, 1);
  assert.equal(captureArgs[0].reuseSession, true);
  assert.equal(res.structuredContent?.data?.results?.[0]?.timeline?.some((phase) => phase.name === "prepare_capture"), true);
  assert.equal(res.structuredContent?.data?.results?.[0]?.timeline?.some((phase) => phase.name === "release_capture"), true);
});

test("program_shuffle discovers and runs programs", async () => {
  let resetCount = 0;
  let runPrgCount = 0;
  const ctx = {
    client: {
      async filesInfo(pattern) {
        if (pattern.includes("prg")) return ["/games/demo1.prg", "/games/demo2.prg"];
        return [];
      },
      async runPrgFile() { runPrgCount += 1; return { success: true }; },
      async readScreen() { return "TEST SCREEN"; },
      async reset() { resetCount += 1; return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("program_shuffle", { root: "/games", durationMs: 5, maxPrograms: 2, captureScreen: true, resetDelayMs: 0 }, ctx);
  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.programs, 2);
  assert.equal(runPrgCount, 2);
  assert.equal(resetCount, 2);
  assert.ok(data.logPath);
});

test("program_shuffle handles no programs found", async () => {
  const ctx = {
    client: {
      async filesInfo() { return []; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("program_shuffle", { root: "/empty", durationMs: 5, resetDelayMs: 0 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("program_shuffle handles program run errors gracefully", async () => {
  const ctx = {
    client: {
      async filesInfo() { return ["/games/broken.prg"]; },
      async runPrgFile() { throw new Error("run failed"); },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("program_shuffle", { root: "/games", extensions: ["prg"], durationMs: 5, captureScreen: false, resetDelayMs: 0 }, ctx);
  // HARD06 META-7 (D3): a run that failed is an error result, and the reason is in the result.
  assert.equal(res.metadata?.success, false);
  assert.equal(res.isError, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.errors, 1);
  assert.match(data.results[0].error, /run failed/);
});

for (const extension of ["prg", "crt"]) {
  test(`program_shuffle records an unsuccessful ${extension.toUpperCase()} launch before capturing`, async () => {
    const { dir } = tmpPath(`shuffle-failed-${extension}`, "unused");
    const captures = [];
    let resets = 0;
    let activePath;
    const launch = async (file) => {
      activePath = file;
      return { success: !file.includes("broken"), details: { error: "launch refused" } };
    };
    const ctx = {
      client: {
        async filesInfo() { return [`/games/broken.${extension}`, `/games/working.${extension}`]; },
        runPrgFile: launch,
        runCrtFile: launch,
        async readScreen() { captures.push(activePath); return "READY."; },
        async reset() { resets++; return { success: true }; },
      },
      logger: createLogger(),
    };
    const result = await metaModule.invoke("program_shuffle", {
      root: "/games", extensions: [extension], outputPath: dir, durationMs: 1, resetDelayMs: 0,
    }, ctx);
    assert.equal(result.structuredContent.data.errors, 1);
    assert.deepEqual(captures, [`/games/working.${extension}`]);
    assert.equal(resets, 2);
    const log = JSON.parse(await fs.readFile(result.structuredContent.data.logPath, "utf8"));
    assert.match(log.programs[0].error, /playback failed/);
    assert.equal(log.programs[0].screen, undefined);
    assert.equal(log.programs[1].error, undefined);
  });
}

test("program_shuffle with CRT files", async () => {
  const ctx = {
    client: {
      async filesInfo(pattern) {
        if (pattern.includes("crt")) return ["/games/demo.crt"];
        return [];
      },
      async runCrtFile() { return { success: true }; },
      async readScreen() { return "CRT SCREEN"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("program_shuffle", { root: "/games", extensions: ["crt"], durationMs: 5, maxPrograms: 1, resetDelayMs: 0 }, ctx);
  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.programs, 1);
});

test("program_shuffle uses default discovery settings, caps results, and accepts info.paths payloads", async () => {
  const seenPatterns = [];
  const outputPath = "test/tmp/meta/program-shuffle-defaults";
  let resets = 0;
  const ctx = {
    client: {
      async filesInfo(pattern) {
        seenPatterns.push(pattern);
        if (pattern.endsWith(".prg")) {
          return { paths: ["/games/one.prg", "/games/two.prg"] };
        }
        throw new Error("crt discovery offline");
      },
      async runPrgFile() { return { success: true }; },
      async reset() { resets += 1; throw new Error("reset failed"); },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("program_shuffle", {
    maxPrograms: 1,
    captureScreen: false,
    durationMs: 1,
    outputPath,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.programs, 1);
  assert.equal(data.errors, 0);
  assert.equal(data.outputPath.endsWith("program-shuffle-defaults"), true);
  assert.equal(resets, 1);
  assert.equal(seenPatterns.length, 2);
  assert.equal(seenPatterns.some((pattern) => pattern.endsWith(".prg")), true);
  assert.equal(seenPatterns.some((pattern) => pattern.endsWith(".crt")), true);
});

test("batch_run_with_assertions runs programs with assertions", async () => {
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readScreen() { return "READY."; },
      async readMemory() { return { success: true, data: "$FF" }; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] },
    ],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.total, 1);
  assert.equal(data.summary?.passed, 1);
});

test("batch_run_with_assertions detects assertion failures", async () => {
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readScreen() { return "DIFFERENT TEXT"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] },
    ],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, false);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.failed, 1);
});

test("batch_run_with_assertions validates memory_equals assertion", async () => {
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readMemory(addr) {
        if (addr === "$0400") return { success: true, data: "$AA" };
        return { success: true, data: "$00" };
      },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test.prg", assertions: [{ type: "memory_equals", address: "$0400", expected: "$AA" }] },
    ],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.passed, 1);
});

test("batch_run_with_assertions compares every expected byte for memory_equals", async () => {
  const readCalls = [];
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readMemory(addr, length) {
        readCalls.push({ addr, length });
        return { success: true, data: "$AABB".slice(0, 1 + Number(length) * 2) };
      },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test.prg", assertions: [{ type: "memory_equals", address: "$C000", expected: "$AA $BB" }] },
    ],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  assert.equal(res.structuredContent?.data?.summary?.passed, 1);
  assert.deepEqual(readCalls, [{ addr: "$C000", length: "2" }]);
});

test("batch_run_with_assertions does not pass memory_equals when the read fails", async () => {
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readMemory() { return { success: false, details: { message: "read failed" } }; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test.prg", assertions: [{ type: "memory_equals", address: "$C000", expected: "$00" }] },
    ],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, false);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.passed, 0);
  assert.equal(data.summary?.errors, 1);
});

for (const [maxRms, expectedPassed] of [[0.001, 1], [0.4, 0]]) {
  test(`batch_run_with_assertions sid_silent measures audio (peak RMS ${maxRms})`, async () => {
    const reads = [];
    const ctx = {
      platform: { id: "c64u" },
      client: {
        async runPrgFile() { return { success: true }; },
        // SID control registers are write-only: on an Ultimate 64 $D404 reads $00
        // while a voice plays, so a register read must not decide the assertion.
        async readMemory(addr) { reads.push(addr); return { success: true, data: "$00" }; },
        async recordAndAnalyzeAudio() {
          return { analysis: { global_metrics: { average_rms: maxRms / 2, max_rms: maxRms } } };
        },
        async reset() { return { success: true }; },
      },
      logger: createLogger(),
    };

    const res = await metaModule.invoke("batch_run_with_assertions", {
      programs: [
        { path: "/test.prg", assertions: [{ type: "sid_silent" }] },
      ],
      durationMs: 5,
      resetDelayMs: 0,
    }, ctx);

    assert.equal(res.structuredContent?.data?.summary?.passed, expectedPassed);
    assert.equal(reads.includes("$D404"), false);
  });
}

test("batch_run_with_assertions stops after the first failing CRT program and ignores reset failures", async () => {
  let crtRuns = 0;
  let prgRuns = 0;
  const readCalls = [];
  const ctx = {
    platform: { id: "c64u" },
    client: {
      async runCrtFile() {
        crtRuns += 1;
        return { success: true };
      },
      async runPrgFile() {
        prgRuns += 1;
        return { success: true };
      },
      async readScreen() { return "READY."; },
      async readMemory(addr) {
        readCalls.push(addr);
        return { success: true, data: "$01" };
      },
      async recordAndAnalyzeAudio() {
        readCalls.push("audio");
        return { analysis: { global_metrics: { average_rms: 0.2, max_rms: 0.3 } } };
      },
      async reset() { throw new Error("reset failed"); },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      {
        path: "/demo.crt",
        assertions: [
          { type: "screen_contains", pattern: "READY." },
          { type: "memory_equals" },
          { type: "sid_silent" },
        ],
      },
      { path: "/skipped.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] },
    ],
    durationMs: 1,
    outputPath: "test/tmp/meta/program-batch-stop",
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, false);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.total, 1);
  assert.equal(data.summary?.failed, 1);
  assert.equal(crtRuns, 1);
  assert.equal(prgRuns, 0);
  assert.equal(readCalls.includes("$0400"), true);
  assert.equal(readCalls.includes("audio"), true);
});

test("batch_run_with_assertions records non-Error execution failures as task errors", async () => {
  const ctx = {
    client: {
      async runPrgFile() { throw "boom"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [{ path: "/broken.prg" }],
    continueOnError: true,
    durationMs: 1,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, false);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.errors, 1);
});

test("batch_run_with_assertions continues on error when flag set", async () => {
  let runCount = 0;
  const ctx = {
    client: {
      async runPrgFile() {
        runCount += 1;
        if (runCount === 1) throw new Error("first failed");
        return { success: true };
      },
      async readScreen() { return "READY."; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };

  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/test1.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] },
      { path: "/test2.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] },
    ],
    continueOnError: true,
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);

  assert.equal(res.metadata?.success, false);
  const data = res.structuredContent?.data ?? {};
  assert.equal(data.summary?.total, 2);
  assert.equal(data.summary?.errors, 1);
});

test("cross_platform_greeting throws when a requested backend is not configured", async () => {
  const ctx = {
    client: {
      getAvailableBackends() { return ["vice"]; },
      async getActiveBackendType() { return "vice"; },
      switchBackend() {},
    },
    logger: createLogger(),
    setPlatform(target) { return { id: target, features: [], limitedFeatures: [] }; },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    platforms: ["c64u"],
    captureScreenshot: false,
    verify: false,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("cross_platform_greeting throws when no backends are available", async () => {
  const ctx = {
    client: {
      getAvailableBackends() { return []; },
      async getActiveBackendType() { return "vice"; },
      switchBackend() {},
    },
    logger: createLogger(),
    setPlatform(target) { return { id: target, features: [], limitedFeatures: [] }; },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    captureScreenshot: false,
    verify: false,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

knowledgeTest(["MEM-047"], "cross_platform_greeting disables fast path when FORCE_XVFB=1 is set", async () => {
  const originalForceXvfb = process.env.FORCE_XVFB;
  const originalVisible = process.env.VICE_VISIBLE;
  process.env.FORCE_XVFB = "1";
  process.env.VICE_VISIBLE = "true";

  try {
    let activeBackend = "vice";
    let screenReads = 0;
    const ctx = {
      client: {
        getAvailableBackends() { return ["vice"]; },
        async getActiveBackendType() { return activeBackend; },
        switchBackend(backend) { activeBackend = backend; },
        async renderGreetingScreen() { return { success: true }; },
        async readScreen() {
          screenReads += 1;
          return "HAVE A GREAT DAY, VICE!";
        },
      },
      logger: createLogger(),
      setPlatform(target) {
        activeBackend = target;
        return { id: target, features: [], limitedFeatures: [] };
      },
    };

    const res = await metaModule.invoke("cross_platform_greeting", {
      platforms: ["vice"],
      captureScreenshot: false,
      timeoutMs: 100,
      pollIntervalMs: 50,
    }, ctx);

    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent?.data?.fastPath, null);
    assert.ok(screenReads > 0);
  } finally {
    if (originalForceXvfb === undefined) delete process.env.FORCE_XVFB;
    else process.env.FORCE_XVFB = originalForceXvfb;
    if (originalVisible === undefined) delete process.env.VICE_VISIBLE;
    else process.env.VICE_VISIBLE = originalVisible;
  }
});

knowledgeTest(["MEM-047"], "cross_platform_greeting disables fast path when DISABLE_XVFB=1 and VICE_VISIBLE=false", async () => {
  const originalDisableXvfb = process.env.DISABLE_XVFB;
  const originalVisible = process.env.VICE_VISIBLE;
  process.env.DISABLE_XVFB = "1";
  process.env.VICE_VISIBLE = "false";

  try {
    let activeBackend = "vice";
    const ctx = {
      client: {
        getAvailableBackends() { return ["vice"]; },
        async getActiveBackendType() { return activeBackend; },
        switchBackend(backend) { activeBackend = backend; },
        async renderGreetingScreen() { return { success: true }; },
        async readScreen() { return "HAVE A GREAT DAY, VICE!"; },
      },
      logger: createLogger(),
      setPlatform(target) {
        activeBackend = target;
        return { id: target, features: [], limitedFeatures: [] };
      },
    };

    const res = await metaModule.invoke("cross_platform_greeting", {
      platforms: ["vice"],
      captureScreenshot: false,
      timeoutMs: 100,
      pollIntervalMs: 50,
    }, ctx);

    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent?.data?.fastPath, null);
  } finally {
    if (originalDisableXvfb === undefined) delete process.env.DISABLE_XVFB;
    else process.env.DISABLE_XVFB = originalDisableXvfb;
    if (originalVisible === undefined) delete process.env.VICE_VISIBLE;
    else process.env.VICE_VISIBLE = originalVisible;
  }
});

test("cross_platform_greeting captures and analyses a 24-bit RGB frame", async () => {
  const { dir } = tmpPath("program", "24bit-frame");
  let activeBackend = "vice";

  const ctx = {
    client: {
      getAvailableBackends() { return ["vice"]; },
      async getActiveBackendType() { return activeBackend; },
      switchBackend(backend) { activeBackend = backend; },
      async renderGreetingScreen() { return { success: true }; },
      async readScreen() { return "HAVE A GREAT DAY, VICE!"; },
      async captureFrames() {
        return {
          frames: [{
            frameNumber: null,
            width: 2,
            height: 2,
            bitsPerPixel: 24,
            pixels: Uint8Array.from([
              255, 0, 0,
              0, 255, 0,
              0, 0, 255,
              255, 255, 0,
            ]),
            complete: true,
          }],
        };
      },
    },
    logger: createLogger(),
    setPlatform(target) {
      activeBackend = target;
      return { id: target, features: [], limitedFeatures: [] };
    },
  };

  const res = await metaModule.invoke("cross_platform_greeting", {
    platforms: ["vice"],
    outputPath: dir,
    verify: true,
    timeoutMs: 100,
    pollIntervalMs: 50,
  }, ctx);

  assert.equal(res.isError, undefined);
  const result = res.structuredContent?.data?.results?.[0];
  assert.equal(result?.verification?.screenshotCaptured, true);
  assert.ok(result?.verification?.screenshotAnalysis);
  assert.ok(result?.screenshotPath);
});

test("batch_run_with_assertions rejects CRT programs on VICE before running any program", async () => {
  let effects = 0;
  const ctx = {
    platform: { id: "vice" },
    client: {
      async runPrgFile() { effects += 1; return { success: true }; },
      async runCrtFile() { effects += 1; return { success: true }; },
      async reset() { effects += 1; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [{ path: "/first.prg" }, { path: "/demo.CRT" }],
    durationMs: 1,
    outputPath: "test/tmp/meta/program-batch-vice-crt",
  }, ctx);
  assert.equal(res.metadata?.error?.code, "unsupported_platform");
  assert.equal(effects, 0);
});

test("batch_run_with_assertions reports an unsuccessful PRG launch as a failed run", async () => {
  const ctx = {
    platform: { id: "vice" },
    client: {
      async runPrgFile() { return { success: false, details: { message: "load failed" } }; },
      async readScreen() { return "READY."; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [{ path: "/bad.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] }],
    durationMs: 1,
    resetDelayMs: 0,
    outputPath: "test/tmp/meta/program-batch-prg-fail",
  }, ctx);
  assert.equal(res.metadata?.success, false);
  assert.equal(res.structuredContent?.data?.summary?.passed, 0);
});

test("batch_run_with_assertions reports sid_silent as an error when the audio analysis has no levels", async () => {
  const ctx = {
    platform: { id: "c64u" },
    client: {
      async runPrgFile() { return { success: true }; },
      async recordAndAnalyzeAudio() { return { analysis: { global_metrics: {} } }; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [{ path: "/test.prg", assertions: [{ type: "sid_silent" }] }],
    durationMs: 5,
    resetDelayMs: 0,
  }, ctx);
  assert.equal(res.structuredContent?.data?.summary?.errors, 1);
  assert.equal(res.structuredContent?.data?.summary?.passed, 0);
});

for (const backend of ["vice", "u2"]) {
  test(`batch_run_with_assertions reports sid_silent as unavailable on ${backend} instead of using the host microphone`, async () => {
    let recorded = false;
    const ctx = {
      platform: { id: backend },
      client: {
        async runPrgFile() { return { success: true }; },
        async recordAndAnalyzeAudio() { recorded = true; return { analysis: { global_metrics: { max_rms: 0 } } }; },
        async reset() { return { success: true }; },
      },
      logger: createLogger(),
    };
    const res = await metaModule.invoke("batch_run_with_assertions", {
      programs: [{ path: "/test.prg", assertions: [{ type: "sid_silent" }] }],
      durationMs: 5,
      resetDelayMs: 0,
    }, ctx);
    assert.equal(res.structuredContent?.data?.summary?.errors, 1);
    assert.equal(recorded, false);
  });
}

test("HARD03-023 batch_run_with_assertions rejects unsupported extensions before running anything", async () => {
  const calls = [];
  const ctx = {
    platform: { id: "c64u" },
    client: {
      async runPrgFile() { calls.push("prg"); return { success: true }; },
      async runCrtFile() { calls.push("crt"); return { success: true }; },
      async readScreen() { calls.push("screen"); return "READY."; },
      async reset() { calls.push("reset"); return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("batch_run_with_assertions", {
    programs: [
      { path: "/USB0/ok.prg" },
      { path: "/USB0/elite.d64", assertions: [{ type: "screen_contains", pattern: "READY." }] },
      { path: "/USB0/demo" },
    ],
    durationMs: 5, resetDelayMs: 0,
  }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "validation");
  assert.match(res.content[0].text, /elite\.d64/);
  assert.deepEqual(calls, []);
});

test("HARD03-023 program_shuffle rejects unsupported extensions and skips discovered paths of other types", async () => {
  const calls = [];
  const ctx = {
    client: {
      async filesInfo(pattern) { calls.push(`info ${pattern}`); return ["/games/a.prg", "/games/b.d64", "/games/c"]; },
      async runPrgFile(p) { calls.push(`prg ${p}`); return { success: true }; },
      async readScreen() { return "S"; },
      async reset() { calls.push("reset"); return { success: true }; },
    },
    logger: createLogger(),
  };
  const bad = await metaModule.invoke("program_shuffle", { root: "/games", extensions: ["d64"], durationMs: 5, resetDelayMs: 0 }, ctx);
  assert.equal(bad.isError, true);
  assert.equal(bad.metadata?.error?.kind, "validation");
  assert.deepEqual(calls, []);
  const ok = await metaModule.invoke("program_shuffle", { root: "/games", extensions: ["prg"], durationMs: 5, resetDelayMs: 0 }, ctx);
  assert.equal(ok.metadata?.success, true);
  assert.equal(ok.structuredContent?.data?.programs, 1);
  assert.deepEqual(calls.filter((c) => c.startsWith("prg ")), ["prg /games/a.prg"]);
});

test("HARD03-017 program_shuffle reads the firmware files shape and sends patterns without **", async () => {
  const patterns = [];
  const runs = [];
  const ctx = {
    client: {
      async filesInfo(pattern) {
        patterns.push(pattern);
        if (pattern.endsWith(".prg")) return { files: { path: pattern, filename: "GIANA.PRG", size: 100, extension: "PRG" }, errors: [] };
        throw new Error("404 not found");
      },
      async runPrgFile(p) { runs.push(p); return { success: true }; },
      async readScreen() { return "S"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("program_shuffle", { root: "/Usb0", durationMs: 5, resetDelayMs: 0 }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.deepEqual(runs, ["/Usb0/GIANA.PRG"]);
  assert.ok(patterns.every((p) => !p.includes("**")), patterns.join(","));
});

test("HARD03-017 program_shuffle reports an unknown filesInfo response shape as an error", async () => {
  const ctx = {
    client: {
      async filesInfo() { return { unexpected: true }; },
      async runPrgFile() { return { success: true }; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("program_shuffle", { root: "/Usb0", extensions: ["prg"], durationMs: 5, resetDelayMs: 0 }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /unexpected|unknown/i);
});

test("HARD06 META-6 screen_contains without a pattern is rejected and matching ignores case", async () => {
  let runs = 0;
  const ctx = {
    client: {
      async runPrgFile() { runs += 1; return { success: true }; },
      async readScreen() { return "HELLO WORLD"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const bad = await metaModule.invoke("batch_run_with_assertions", { programs: [{ path: "/a.prg", assertions: [{ type: "screen_contains" }] }], durationMs: 1, resetDelayMs: 0 }, ctx);
  assert.equal(bad.isError, true);
  assert.equal(bad.metadata?.error?.kind, "validation");
  assert.equal(runs, 0);
  const good = await metaModule.invoke("batch_run_with_assertions", { programs: [{ path: "/a.prg", assertions: [{ type: "screen_contains", pattern: "Hello World" }] }], durationMs: 1, resetDelayMs: 0 }, ctx);
  assert.equal(good.metadata?.success, true, JSON.stringify(good.content));
});

test("HARD06 META-7 batch_run_with_assertions returns the failing assertion and screen in the result", async () => {
  const ctx = {
    client: {
      async runPrgFile() { return { success: true }; },
      async readScreen() { return "GURU MEDITATION"; },
      async reset() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("batch_run_with_assertions", { programs: [{ path: "/a.prg", assertions: [{ type: "screen_contains", pattern: "READY." }] }], durationMs: 1, resetDelayMs: 0 }, ctx);
  assert.equal(res.isError, true);
  const entry = res.structuredContent.data.results[0];
  assert.equal(entry.status, "fail");
  assert.match(entry.assertions[0].message, /READY\./);
  assert.equal(entry.screen, "GURU MEDITATION");
  assert.match(res.content[0].text, /GURU MEDITATION/);
});

test("HARD06 META-19 greeting verification survives a line wrap inside a word", async () => {
  // 41 characters wrap after column 40; the screen text then has a newline inside the word.
  const message = "ABCDEFGHIJKLMNOPQRSTUVWXYZ ABCDEFGHIJKLM!";
  const wrapped = `${message.slice(0, 40)}\n${message.slice(40)}`;
  const ctx = {
    platform: { id: "vice" },
    setPlatform() {},
    logger: createLogger(),
    client: {
      getActiveBackendType: async () => "vice",
      getAvailableBackends: () => ["vice"],
      switchBackend() {},
      async uploadAndRunBasic() { return { success: true }; },
      async readScreen() { return wrapped; },
    },
  };
  const res = await metaModule.invoke("cross_platform_greeting", { platforms: ["vice"], messageTemplate: message, captureScreenshot: false, verify: true, timeoutMs: 100 }, ctx);
  assert.equal(res.structuredContent.data.results[0].verification.screenContainsExpectedText, true, JSON.stringify(res.structuredContent.data.results[0]));
});

knowledgeTest(["MEM-047"], "cross_platform_greeting fast path follows the exact FORCE_XVFB and VICE_VISIBLE spellings the code reads", async () => {
  const keys = ["VICE_VISIBLE", "FORCE_XVFB", "DISABLE_XVFB"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const fastPathFor = async (env) => {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, env);
    let activeBackend = "vice";
    const ctx = {
      client: {
        getAvailableBackends() { return ["vice"]; },
        async getActiveBackendType() { return activeBackend; },
        switchBackend(backend) { activeBackend = backend; },
        async renderGreetingScreen() { return { success: true }; },
        async readScreen() { return "READY.\nHELLO VICE"; },
        async captureFrames() { return { backend: activeBackend, frames: [] }; },
      },
      logger: createLogger(),
      platform: { id: "vice", features: [], limitedFeatures: [] },
      rag: {},
      setPlatform(target) { return { id: target, features: [], limitedFeatures: [] }; },
    };
    const res = await metaModule.invoke("cross_platform_greeting", { platforms: ["vice"], messageTemplate: "HELLO VICE", timeoutMs: 100, pollIntervalMs: 50 }, ctx);
    return res.structuredContent?.data?.fastPath;
  };
  try {
    assert.equal(await fastPathFor({}), "visible_vice_no_probe");
    assert.equal(await fastPathFor({ FORCE_XVFB: "0" }), "visible_vice_no_probe");
    assert.equal(await fastPathFor({ DISABLE_XVFB: "1" }), "visible_vice_no_probe");
    for (const value of ["1", "true", "yes"]) assert.equal(await fastPathFor({ FORCE_XVFB: value }), null, `FORCE_XVFB=${value}`);
    for (const value of ["0", "false", "no"]) assert.equal(await fastPathFor({ VICE_VISIBLE: value }), null, `VICE_VISIBLE=${value}`);
    assert.equal(await fastPathFor({ VICE_VISIBLE: "off" }), "visible_vice_no_probe", "off is not recognised there");
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});
