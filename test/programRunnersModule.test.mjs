import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { __programRunnerHelpersForTests, programOperationHandlers, programRunnersModule } from "../src/tools/programRunners.js";
import { assemblyToPrg } from "../src/tools/translation/assembler.js";
import { ToolUnsupportedPlatformError } from "../src/tools/errors.js";
import { resultText } from "../src/mcp/resultText.js";
import { clearViceSymbols, getProgramImage, getViceSymbol, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";

function createLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

// A backend that really loaded the program returns its bytes at the load
// address (the readback upload_run_asm now performs); every other read goes to
// the test's own memory behaviour.
function withProgramLoaded(ctx, source) {
  const prg = assemblyToPrg(source);
  const loadAddress = prg[0] | (prg[1] << 8);
  const body = prg.subarray(2);
  const inner = ctx.client.readMemoryRaw?.bind(ctx.client) ?? (async (_address, length) => new Uint8Array(length));
  return {
    ...ctx,
    client: {
      ...ctx.client,
      async readMemoryRaw(address, length) {
        if (address === loadAddress && length <= 16) return Uint8Array.from(body.subarray(0, length));
        return inner(address, length);
      },
    },
  };
}

function createPlatformStatus(id) {
  return { id, features: [], limitedFeatures: [] };
}

test.afterEach(() => {
  clearViceSymbols();
});

test("program runner helper adapters normalise detail payloads and strip op tags", () => {
  assert.equal(__programRunnerHelpersForTests.extractFailureDetails(undefined), undefined);
  assert.equal(__programRunnerHelpersForTests.extractFailureDetails(null), undefined);
  assert.deepEqual(__programRunnerHelpersForTests.extractFailureDetails({ code: "FAIL" }), { code: "FAIL" });
  assert.deepEqual(__programRunnerHelpersForTests.extractFailureDetails("boom"), { value: "boom" });

  assert.equal(__programRunnerHelpersForTests.toRecord(undefined), undefined);
  assert.equal(__programRunnerHelpersForTests.toRecord(null), undefined);
  assert.deepEqual(__programRunnerHelpersForTests.toRecord({ ok: true }), { ok: true });
  assert.deepEqual(__programRunnerHelpersForTests.toRecord(42), { value: 42 });
  assert.deepEqual(
    __programRunnerHelpersForTests.stripOperationDiscriminator({ op: "run_prg", path: "//USB0/demo.prg", verify: true }),
    { path: "//USB0/demo.prg", verify: true },
  );
});

test("program runner helper parser extracts unique BASIC runtime errors", () => {
  const errors = __programRunnerHelpersForTests.parseBasicRuntimeErrors([
    "READY.",
    "?SYNTAX ERROR IN 10",
    "?SYNTAX ERROR IN 10",
    "?TYPE   MISMATCH ERROR IN 20",
    "?BAD ERROR IN 999999",
    "ERROR IN nope",
    "?UNDEF'D STATEMENT  ERROR IN 30",
  ].join("\r\n"));

  assert.deepEqual(errors, [
    { line: 10, type: "SYNTAX", raw: "?SYNTAX ERROR IN 10" },
    { line: 20, type: "TYPE MISMATCH", raw: "?TYPE   MISMATCH ERROR IN 20" },
    { line: 30, type: "UNDEF'D STATEMENT", raw: "?UNDEF'D STATEMENT  ERROR IN 30" },
  ]);
});

test("program runner helper auto-fix appends quotes and parentheses while ignoring REM text", () => {
  const fixed = __programRunnerHelpersForTests.attemptAutoFixBasicProgram(
    '10 PRINT ("HELLO":REM ")"\n20 PRINT "A""B\n30 END',
    [
      { line: 10, type: "SYNTAX", raw: "?SYNTAX ERROR IN 10" },
      { line: 20, type: "SYNTAX", raw: "?SYNTAX ERROR IN 20" },
    ],
  );

  assert.ok(fixed);
  assert.equal(fixed.changes.length, 2);
  assert.equal(fixed.program.includes('10 PRINT ("HELLO":REM ")")'), true);
  assert.equal(fixed.program.includes('20 PRINT "A""B"'), true);
  assert.ok(fixed.changes[0].notes.some((note) => note.includes("closing parenthesis")));
  assert.ok(fixed.changes[1].notes.some((note) => note.includes("closing quote")));
});

test("program runner helper auto-fix returns undefined when nothing can be changed", () => {
  assert.equal(
    __programRunnerHelpersForTests.attemptAutoFixBasicProgram("10 PRINT \"OK\"", []),
    undefined,
  );
  assert.equal(
    __programRunnerHelpersForTests.attemptAutoFixBasicProgram(
      "10 PRINT \"OK\"",
      [{ line: 99, type: "SYNTAX", raw: "?SYNTAX ERROR IN 99" }],
    ),
    undefined,
  );
});

test("program runner helper normalises runtime errors without adding empty types", () => {
  const normalized = __programRunnerHelpersForTests.normalizeRuntimeErrors([
    { line: 10, type: "SYNTAX", raw: "?SYNTAX ERROR IN 10" },
    { line: 20, raw: "?ERROR IN 20" },
  ]);

  assert.deepEqual(normalized, [
    { line: 10, type: "SYNTAX", text: "?SYNTAX ERROR IN 10" },
    { line: 20, text: "?ERROR IN 20" },
  ]);
});

test("run_prg executes via client", async () => {
  const calls = [];
  const ctx = {
    client: {
      async runPrgFile(path) {
        calls.push(path);
        return { success: true, details: { prgLength: 4096 } };
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "run_prg",
    { path: "//USB0/demo.prg" },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.path, "//USB0/demo.prg");
  assert.deepEqual(result.metadata.details, { prgLength: 4096 });
  assert.deepEqual(calls, ["//USB0/demo.prg"]);
});

test("load_prg returns structured content with path", async () => {
  const calls = [];
  const ctx = {
    client: {
      async loadPrgFile(path) {
        calls.push(path);
        return { success: true, details: { ok: true } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const result = await programRunnersModule.invoke(
    "load_prg",
    { path: "//USB0/demo.prg" },
    ctx,
  );

  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent && result.structuredContent.type === "json");
  const data = result.structuredContent.data;
  assert.equal(data.kind, "load_prg");
  assert.equal(data.format, "prg");
  assert.equal(data.path, "//USB0/demo.prg");
  assert.deepEqual(calls, ["//USB0/demo.prg"]);
});

test("run_prg returns structured content with path", async () => {
  const calls = [];
  const ctx = {
    client: {
      async runPrgFile(path) {
        calls.push(path);
        return { success: true, details: { ok: true } };
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "run_prg",
    { path: "//USB0/run.prg" },
    ctx,
  );

  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent && result.structuredContent.type === "json");
  const data = result.structuredContent.data;
  assert.equal(data.kind, "run_prg");
  assert.equal(data.format, "prg");
  assert.equal(data.path, "//USB0/run.prg");
  assert.deepEqual(calls, ["//USB0/run.prg"]);
});

test("run_prg clears stale VICE symbols when no symbols file is provided", async () => {
  setViceSymbols([["stale", 0x0810]]);
  const ctx = {
    client: {
      async runPrgFile() {
        return { success: true, details: { ok: true } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  };

  const result = await programRunnersModule.invoke("run_prg", { path: "//USB0/run.prg" }, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(getViceSymbol(0x0810), undefined);
});

test("run_prg loads VICE symbols from file", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-symbols-"));
  const symbolsPath = path.join(tempDir, "demo.vs");
  fs.writeFileSync(symbolsPath, "add_label 0x0810 .main\n", "utf8");

  const ctx = {
    client: {
      async runPrgFile() {
        return { success: true, details: { ok: true } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  };

  try {
    const result = await programRunnersModule.invoke("run_prg", { path: "//USB0/run.prg", symbolsFile: symbolsPath }, ctx);

    assert.equal(result.isError, undefined);
    assert.equal(result.metadata.symbolsLoaded, 1);
    assert.equal(getViceSymbol(0x0810), "main");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("run_crt returns structured content with path", async () => {
  const calls = [];
  const ctx = {
    client: {
      async runCrtFile(path) {
        calls.push(path);
        return { success: true, details: { ok: true } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const result = await programRunnersModule.invoke(
    "run_crt",
    { path: "//USB0/game.crt" },
    ctx,
  );

  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent && result.structuredContent.type === "json");
  const data = result.structuredContent.data;
  assert.equal(data.kind, "run_crt");
  assert.equal(data.format, "crt");
  assert.equal(data.path, "//USB0/game.crt");
  assert.deepEqual(calls, ["//USB0/game.crt"]);
});

test("run_crt says so when the labels place the test hook in the cartridge ROM", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-crt-hook-"));
  try {
    const run = async (address) => {
      const symbolsFile = path.join(dir, "cart.lbl");
      fs.writeFileSync(symbolsFile, `al ${address} .th_frame\nal 8009 .start\n`);
      const ctx = { client: { runCrtFile: async () => ({ success: true, details: {} }) }, logger: createLogger(), platform: createPlatformStatus("c64u"), setPlatform: () => createPlatformStatus("c64u") };
      return (await programRunnersModule.invoke("run_crt", { path: "//USB0/game.crt", symbolsFile }, ctx)).content[0].text;
    };
    assert.match(await run("8123"), /th_frame \(\$8123\).*counts no frame and shows no input.*c64:\/\/gamedev\/test-hook#in-a-cartridge/);
    assert.doesNotMatch(await run("c000"), /th_frame.*counts no frame/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("upload_run_basic is available on vice", async () => {
  const calls = [];
  const ctx = {
    client: {
      async uploadAndRunBasic(program) {
        calls.push(program);
        return { success: true };
      },
      async readScreen() {
        return "READY.\n";
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  };

  const result = await programRunnersModule.invoke(
    "upload_run_basic",
    { program: '10 PRINT "HELLO"\n20 END' },
    ctx,
  );

  assert.equal(result.isError, undefined);
  // Structured output should be present with entryAddress and prgSize
  assert.ok(result.structuredContent && result.structuredContent.type === "json");
  const data = result.structuredContent.data;
  assert.equal(data.kind, "upload_run_basic");
  assert.equal(data.format, "prg");
  assert.ok(typeof data.entryAddress === "number");
  assert.ok(typeof data.prgSize === "number" && data.prgSize > 2);
  assert.equal(data.screen, undefined); // HARD06 PROGMEM-6: an unverified run does not read the screen
  assert.equal(calls.length, 1);
});

test("load_prg is accepted on the vice platform", async () => {
  const calls = [];
  const ctx = {
    client: {
      async loadPrgFile(path) {
        calls.push(path);
        return { success: true };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  };

  const result = await programRunnersModule.invoke("load_prg", { path: "/tmp/demo.prg" }, ctx);
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls, ["/tmp/demo.prg"]);
});

test("load_prg validates path", async () => {
  const ctx = {
    client: {
      async loadPrgFile() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const result = await programRunnersModule.invoke("load_prg", {}, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

test("run_crt reports firmware failure", async () => {
  const ctx = {
    client: {
      async runCrtFile() {
        return { success: false, details: { code: "FAIL" } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const result = await programRunnersModule.invoke(
    "run_crt",
    { path: "//USB0/game.crt" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "execution");
  assert.deepEqual(result.metadata.error.details, { code: "FAIL" });
});

test("program operation handlers accept op-tagged args and use shared CRT helper path", async () => {
  const calls = [];
  const ctx = {
    client: {
      async loadPrgFile(path) {
        calls.push(["load", path]);
        return { success: true };
      },
      async runPrgFile(path) {
        calls.push(["run", path]);
        return { success: true };
      },
      async runCrtFile(path) {
        calls.push(["crt", path]);
        return { success: true, details: { mounted: true } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const loadResult = await programOperationHandlers.load_prg({ op: "load_prg", path: "//USB0/handler.prg" }, ctx);
  const runResult = await programOperationHandlers.run_prg({ op: "run_prg", path: "//USB0/handler.prg" }, ctx);
  const crtResult = await programOperationHandlers.run_crt({ op: "run_crt", path: "//USB0/handler.crt" }, ctx);

  assert.equal(loadResult.isError, undefined);
  assert.equal(runResult.isError, undefined);
  assert.equal(crtResult.isError, undefined);
  assert.ok(String(crtResult.content[0].text).includes("CRT //USB0/handler.crt started"));
  assert.deepEqual(calls, [
    ["load", "//USB0/handler.prg"],
    ["run", "//USB0/handler.prg"],
    ["crt", "//USB0/handler.crt"],
  ]);
});

test("run_prg reports firmware failure", async () => {
  const ctx = {
    client: {
      async runPrgFile() {
        return { success: false, details: { error: "prg error" } };
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "run_prg",
    { path: "//USB0/test.prg" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("load_prg reports firmware failure", async () => {
  const ctx = {
    client: {
      async loadPrgFile() {
        return { success: false, details: { error: "load error" } };
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const result = await programRunnersModule.invoke(
    "load_prg",
    { path: "//USB0/demo.prg" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("program runners wrap unexpected file execution errors", async () => {
  const ctx = {
    client: {
      async loadPrgFile() {
        throw new Error("load exploded");
      },
      async runPrgFile() {
        throw new Error("run exploded");
      },
      async runCrtFile() {
        throw new Error("crt exploded");
      },
    },
    logger: createLogger(),
    platform: createPlatformStatus("c64u"),
    setPlatform: () => createPlatformStatus("c64u"),
  };

  const load = await programRunnersModule.invoke("load_prg", { path: "//USB0/a.prg" }, ctx);
  const run = await programRunnersModule.invoke("run_prg", { path: "//USB0/b.prg" }, ctx);
  const crt = await programRunnersModule.invoke("run_crt", { path: "//USB0/c.crt" }, ctx);

  assert.equal(load.isError, true);
  assert.equal(run.isError, true);
  assert.equal(crt.isError, true);
});

test("upload_run_basic validates program input", async () => {
  const ctx = {
    client: {
      async uploadAndRunBasic() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke("upload_run_basic", {}, ctx);

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

test("upload_run_basic handles firmware failure", async () => {
  const ctx = {
    client: {
      async uploadAndRunBasic() {
        return { success: false, details: { error: "upload failed" } };
      },
      async readScreen() {
        return "?SYNTAX ERROR IN 10\n";
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "upload_run_basic",
    { program: "10 PRINT" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("upload_run_basic verify true annotates metadata", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  // The RUN output appears at the third screen read; the poll loop stops there. A window far above that
  // keeps the result independent of scheduling under full-suite load (issue #270: 30 ms failed once).
  process.env.C64BRIDGE_POLL_MAX_MS = "10000";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";

  try {
    let screenReads = 0;
    const ctx = {
      client: {
        async uploadAndRunBasic() {
          return { success: true };
        },
        async readScreen() {
          screenReads += 1;
          // Reads 1 and 2 are the screen before the run and the immediate
          // post-run check in executeUploadRunBasic; the poll loop's first
          // read then observes the firmware's own RUN echo.
          return screenReads <= 2 ? "READY.\n" : "RUN\nHI\n\nREADY.\n";
        },
      },
      logger: createLogger(),
    };

    const result = await programRunnersModule.invoke(
      "upload_run_basic",
      { program: '10 PRINT "HI"\n20 END', verify: true },
      ctx,
    );

    assert.equal(result.isError, undefined);
    assert.ok(screenReads >= 1);
    assert.equal(result.metadata.verified, true);
    assert.ok(result.structuredContent && result.structuredContent.type === "json");
    assert.equal(result.structuredContent.data.verified, true);
  } finally {
    if (originalMax === undefined) {
      delete process.env.C64BRIDGE_POLL_MAX_MS;
    } else {
      process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    }
    if (originalInterval === undefined) {
      delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    } else {
      process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
    }
  }
});

test("upload_run_basic verify reports BASIC runtime error details", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  process.env.C64BRIDGE_POLL_MAX_MS = "10000";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";

  try {
    let screenReads = 0;
    const ctx = {
      client: {
        async uploadAndRunBasic() {
          return { success: true, details: { ok: true } };
        },
        async readScreen() {
          screenReads += 1;
          if (screenReads <= 2) {
            return "READY.\n"; // before the run, then the immediate post-run check
          }
          return "?TYPE MISMATCH ERROR IN 30\nREADY.\n";
        },
      },
      logger: createLogger(),
    };

    const result = await programRunnersModule.invoke(
      "upload_run_basic",
      { program: '10 PRINT "HI"\n20 PRINT 2\n30 PRINT "A"+1', verify: true },
      ctx,
    );

    assert.equal(result.isError, true);
    assert.equal(result.metadata.error.kind, "execution");
    assert.equal(result.metadata.error.details.message, "TYPE MISMATCH");
    assert.equal(result.metadata.error.details.line, 30);
  } finally {
    if (originalMax === undefined) delete process.env.C64BRIDGE_POLL_MAX_MS;
    else process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    if (originalInterval === undefined) delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    else process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
  }
});

test("upload_run_basic verify tolerates repeated screen read failures", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  process.env.C64BRIDGE_POLL_MAX_MS = "5000"; // the poll ends at READY.; a 20 ms window could pass before the fourth read on a busy host
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";

  try {
    let readCalls = 0;
    const ctx = {
      client: {
        async uploadAndRunBasic() {
          return { success: true };
        },
        async readScreen() {
          readCalls += 1;
          // Transient failures (e.g. a momentary transport hiccup) must not
          // be mistaken for "nothing executed" — the poller should keep
          // retrying and still observe RUN once reads start succeeding.
          if (readCalls <= 3) {
            throw new Error("screen transport offline");
          }
          return "RUN\nHI\n\nREADY.\n";
        },
      },
      logger: createLogger(),
    };

    const result = await programRunnersModule.invoke(
      "upload_run_basic",
      { program: '10 PRINT "HI"\n20 END', verify: true },
      ctx,
    );

    assert.equal(result.isError, undefined);
    assert.equal(result.metadata.verified, true);
  } finally {
    if (originalMax === undefined) delete process.env.C64BRIDGE_POLL_MAX_MS;
    else process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    if (originalInterval === undefined) delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    else process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
  }
});

test("upload_run_basic handles screen read failures without errors", async () => {
  const uploads = [];
  const ctx = {
    client: {
      async uploadAndRunBasic(program) {
        uploads.push(program);
        return { success: true };
      },
      async readScreen() {
        throw new Error("screen read failed");
      },
    },
    logger: createLogger(),
  };

  const program = '10 PRINT "HI"\n20 END';
  const result = await programRunnersModule.invoke(
    "upload_run_basic",
    { program },
    ctx,
  );

  assert.equal(result.isError, undefined);
  assert.ok(result.content[0].text.includes("BASIC program uploaded"));
  assert.equal(uploads.length, 1);
});

test("upload_run_asm validates source input", async () => {
  const ctx = {
    client: {
      async uploadAndRunAsm() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke("upload_run_asm", {}, ctx);

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

test("upload_run_asm handles firmware failure", async () => {
  const ctx = {
    client: {
      async uploadAndRunAsm() {
        return { success: false, details: { error: "asm upload failed" } };
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "upload_run_asm",
    { program: "NOP" },
    ctx,
  );

  assert.equal(result.isError, true);
  // Should return an error with text message
  const text = String(result.content?.[0]?.text ?? "");
  assert.ok(text.length > 0);
});

test("upload_run_asm returns structured content on success", async () => {
  const calls = [];
  let screenRamCall = 0;
  const ctx = {
    client: {
      async uploadAndRunAsm(program) {
        calls.push(program);
        return { success: true, details: { ok: true } };
      },
      async readScreen() {
        return "RUN\n";
      },
      async readMemoryRaw(_address, length) {
        screenRamCall += 1;
        return new Uint8Array(length).fill(screenRamCall <= 1 ? 0 : 1);
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "upload_run_asm",
    { program: ".org $0801\n rts" },
    withProgramLoaded(ctx, ".org $0801\n rts"),
  );

  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent && result.structuredContent.type === "json");
  const data = result.structuredContent.data;
  assert.equal(data.kind, "upload_run_asm");
  assert.equal(data.format, "prg");
  assert.ok(typeof data.entryAddress === "number");
  assert.ok(typeof data.prgSize === "number" && data.prgSize > 2);
  assert.equal(calls.length, 1);
});

test("upload_run_asm verify true annotates metadata", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  const originalStabilize = process.env.C64BRIDGE_POLL_STABILIZE_MS;
  // The screen changes at the second read and the poll loop stops there. A wide window keeps the result
  // independent of scheduling: with 120 ms, one stall of the computer made this test fail.
  process.env.C64BRIDGE_POLL_MAX_MS = "10000";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";
  process.env.C64BRIDGE_POLL_STABILIZE_MS = "0";

  try {
    let screenCall = 0;
    let screenRamCall = 0;
    const ctx = {
      client: {
        async uploadAndRunAsm() {
          return { success: true };
        },
        async readScreen() {
          screenCall += 1;
          return screenCall === 1 ? "RUN\n" : "READY.\n";
        },
        async readMemoryRaw(address, length) {
          if (address === 0x0400) {
            const buffer = new Uint8Array(length);
            buffer[0] = screenRamCall & 0xff;
            screenRamCall += 1;
            return buffer;
          }
          throw new Error(`unexpected address ${address}`);
        },
      },
      logger: createLogger(),
    };

    const asmSource = ".org $0801\nstart: lda #$00\n sta $0400\n rts";
    const result = await programRunnersModule.invoke(
      "upload_run_asm",
      { program: asmSource, verify: true },
      withProgramLoaded(ctx, asmSource),
    );

    assert.equal(result.isError, undefined);
    assert.equal(result.metadata.verified, true);
    assert.ok(result.structuredContent && result.structuredContent.type === "json");
    assert.equal(result.structuredContent.data.verified, true);
  } finally {
    if (originalMax === undefined) {
      delete process.env.C64BRIDGE_POLL_MAX_MS;
    } else {
      process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    }
    if (originalInterval === undefined) {
      delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    } else {
      process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
    }
    if (originalStabilize === undefined) {
      delete process.env.C64BRIDGE_POLL_STABILIZE_MS;
    } else {
      process.env.C64BRIDGE_POLL_STABILIZE_MS = originalStabilize;
    }
  }
});

test("upload_run_asm reports crashed programs when verification detects no progress", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  process.env.C64BRIDGE_POLL_MAX_MS = "40";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";

  try {
    const ctx = {
      client: {
        async uploadAndRunAsm() {
          return { success: true };
        },
        async readScreen() {
          return "RUN\n";
        },
        async readMemoryRaw(address, length) {
          if (address === 0x0400) {
            return new Uint8Array(length);
          }
          throw new Error(`unexpected address ${address}`);
        },
      },
      logger: createLogger(),
    };

    const result = await programRunnersModule.invoke(
      "upload_run_asm",
      { program: ".org $0801\nstart: rts", verify: true },
      withProgramLoaded(ctx, ".org $0801\nstart: rts"),
    );

    assert.equal(result.isError, true);
    assert.equal(result.metadata.error.kind, "execution");
    assert.equal(result.metadata.error.details.reason, "no program-visible screen progression within window");
  } finally {
    if (originalMax === undefined) delete process.env.C64BRIDGE_POLL_MAX_MS;
    else process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    if (originalInterval === undefined) delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    else process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
  }
});

test("upload_run_asm verify tolerates transient screen read failures and still verifies via liveness", async () => {
  const originalMax = process.env.C64BRIDGE_POLL_MAX_MS;
  const originalInterval = process.env.C64BRIDGE_POLL_INTERVAL_MS;
  process.env.C64BRIDGE_POLL_MAX_MS = "10000";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";

  try {
    let readScreenCalls = 0;
    let screenRamCall = 0;
    const ctx = {
      client: {
        async uploadAndRunAsm() {
          return { success: true };
        },
        async readScreen() {
          readScreenCalls += 1;
          // A momentary monitor hiccup must not be mistaken for "nothing
          // executed" — the poller should keep retrying and still confirm
          // real liveness once reads start succeeding.
          if (readScreenCalls <= 3) {
            throw new Error("monitor unavailable");
          }
          return "RUN\n";
        },
        async readMemoryRaw(_address, length) {
          screenRamCall += 1;
          return new Uint8Array(length).fill(screenRamCall <= 1 ? 0 : 1);
        },
      },
      logger: createLogger(),
    };

    const result = await programRunnersModule.invoke(
      "upload_run_asm",
      { program: ".org $0801\nstart: rts", verify: true },
      withProgramLoaded(ctx, ".org $0801\nstart: rts"),
    );

    assert.equal(result.isError, undefined);
    assert.equal(result.metadata.verified, true);
  } finally {
    if (originalMax === undefined) delete process.env.C64BRIDGE_POLL_MAX_MS;
    else process.env.C64BRIDGE_POLL_MAX_MS = originalMax;
    if (originalInterval === undefined) delete process.env.C64BRIDGE_POLL_INTERVAL_MS;
    else process.env.C64BRIDGE_POLL_INTERVAL_MS = originalInterval;
  }
});

test("upload_run_asm reports assembly diagnostics with file and line", async () => {
  const ctx = {
    client: {
      async uploadAndRunAsm() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const result = await programRunnersModule.invoke(
    "upload_run_asm",
    { program: ".org $0801\n lda #$00\nbogus #1" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
  assert.ok(typeof result.metadata.error.details.line === "number");
  assert.ok(String(result.metadata.error.details.message ?? "").length > 0);
});

test("upload_run_basic reports BASIC syntax problems as validation errors naming the line", async () => {
  const ctx = {
    client: {
      async uploadAndRunBasic() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const noNumber = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "A"\nPRINT "B"' }, ctx);
  assert.equal(noNumber.isError, true);
  assert.equal(noNumber.metadata.error.kind, "validation");
  assert.equal(noNumber.metadata.error.path, "$.program");
  assert.match(noNumber.content[0].text, /line 2 of the program/);

  const tooBig = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "A"\n99999 END' }, ctx);
  assert.equal(tooBig.isError, true);
  assert.equal(tooBig.metadata.error.kind, "validation");
  assert.match(tooBig.content[0].text, /Line number out of range: 99999 on line 2/);
});

// HARD06 PROGMEM-6: errors are seen by the verify:true poll, so auto-fix runs there. The screen
// depends on how many runs were started: "READY." before the first run, then screens[n - 1].
function autoFixContext(calls, screens = ["?SYNTAX  ERROR IN 10\nREADY.\n", "RUN\nREADY.\n"], runResults = []) {
  return {
    client: {
      async uploadAndRunBasic(program) {
        calls.push(program);
        return runResults[calls.length - 1] ?? { success: true };
      },
      async readScreen() {
        return calls.length === 0 ? "READY.\n" : screens[Math.min(calls.length, screens.length) - 1];
      },
    },
    logger: createLogger(),
  };
}

async function withPollWindow(fn) {
  const saved = [process.env.C64BRIDGE_POLL_MAX_MS, process.env.C64BRIDGE_POLL_INTERVAL_MS];
  process.env.C64BRIDGE_POLL_MAX_MS = "10000";
  process.env.C64BRIDGE_POLL_INTERVAL_MS = "1";
  try {
    return await fn();
  } finally {
    if (saved[0] === undefined) delete process.env.C64BRIDGE_POLL_MAX_MS; else process.env.C64BRIDGE_POLL_MAX_MS = saved[0];
    if (saved[1] === undefined) delete process.env.C64BRIDGE_POLL_INTERVAL_MS; else process.env.C64BRIDGE_POLL_INTERVAL_MS = saved[1];
  }
}

test("upload_run_basic verify auto-fixes a missing closing quote", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HELLO\n20 END', verify: true }, autoFixContext(calls));
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('10 PRINT "HELLO"'));
  assert.ok(result.content[0].text.includes("auto-fix"));
  assert.equal(result.metadata.autoFix.applied, true);
  const data = result.structuredContent.data;
  assert.equal(data.autoFix.changes[0].line, 10);
  assert.equal(data.autoFix.originalErrors[0].line, 10);
  assert.equal(data.verified, true);
}));

test("upload_run_basic verify reports failure when auto-fix not possible", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT 1\n20 PRINT "A"+5', verify: true },
    autoFixContext(calls, ["?TYPE MISMATCH  ERROR IN 20\nREADY.\n"]));
  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "execution");
  assert.match(result.content[0].text, /runtime errors.*ERROR IN 20/);
  const data = result.structuredContent.data;
  assert.equal(data.autoFix.attempted, false);
  assert.equal(data.errors[0].line, 20);
  assert.ok(String(data.errors[0].text).includes("ERROR IN 20"));
  assert.match(data.screen, /TYPE MISMATCH/);
  assert.equal(calls.length, 1);
}));

test("upload_run_basic verify reports firmware failure after auto-fix retry", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HELLO\n20 END', verify: true },
    autoFixContext(calls, undefined, [{ success: true }, { success: false, details: { error: "still broken" } }]));
  assert.equal(result.isError, true);
  const data = result.structuredContent.data;
  assert.equal(data.kind, "basic_runtime_error");
  assert.equal(data.autoFix.attempted, true);
  assert.equal(data.autoFix.failure.reason, "firmware_failure");
  assert.equal(data.autoFix.changes[0].line, 10);
  assert.equal(calls.length, 2);
}));

test("upload_run_basic verify reports remaining errors after auto-fix retry", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HELLO\n20 END', verify: true },
    autoFixContext(calls, ["?SYNTAX  ERROR IN 10\nREADY.\n", "?TYPE MISMATCH  ERROR IN 10\nREADY.\n"]));
  assert.equal(result.isError, true);
  const data = result.structuredContent.data;
  assert.equal(data.kind, "basic_runtime_error");
  assert.equal(data.autoFix.attempted, true);
  assert.equal(data.autoFix.resultingErrors[0].line, 10);
  assert.equal(calls.length, 2);
}));

test("upload_run_basic verify auto-fixes missing closing parenthesis while ignoring REM text", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT ("DUCKS":REM ")"\n20 END', verify: true }, autoFixContext(calls));
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('REM ")"'));
  assert.ok(result.metadata.autoFix.changes[0].notes.some((note) => note.includes("closing parenthesis")));
}));

test("a BASIC runtime error names the failing line and does not send the program back", () => withPollWindow(async () => {
  const lines = Array.from({ length: 200 }, (_, index) => `${index + 1} REM ${"X".repeat(38)}`);
  const program = [...lines, "5000 PRINT 2", "5000 PRINT 1/0"].join("\n");
  const result = await programRunnersModule.invoke("upload_run_basic", { program, verify: true }, autoFixContext([], ["?DIVISION BY ZERO  ERROR IN 5000\nREADY.\n"]));
  assert.equal(result.isError, true);
  const text = resultText(result);
  assert.ok(Buffer.byteLength(text) < 1000, `${Buffer.byteLength(text)} bytes`);
  assert.match(text, /^source: 5000 PRINT 1\/0$/m);
  assert.doesNotMatch(text, /REM/);
}));

test("upload_run_basic autoFix:false does not rewrite or re-run the program", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HELLO\n20 END', autoFix: false, verify: true }, autoFixContext(calls));
  assert.equal(calls.length, 1);
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.data.autoFix.attempted, false);
  assert.equal(result.structuredContent.data.autoFix.disabled, true);
  assert.match(result.content[0].text, /not rewritten or run again/);
}));

test("upload_run_basic reports the rewritten lines before and after", () => withPollWindow(async () => {
  const calls = [];
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HELLO\n20 END', verify: true }, autoFixContext(calls));
  assert.equal(calls.length, 2);
  assert.equal(result.isError, undefined);
  const change = result.structuredContent.data.autoFix.changes[0];
  assert.equal(change.before, '10 PRINT "HELLO');
  assert.equal(change.after, '10 PRINT "HELLO"');
  assert.match(result.content[0].text, /10 PRINT "HELLO" -> .*10 PRINT "HELLO"/);
  assert.match(result.content[0].text, /second time/);
}));

test("upload_run_basic words an unverified run as started, not executed successfully", async () => {
  const calls = [];
  const ctx = autoFixContext(calls);
  const result = await programRunnersModule.invoke("upload_run_basic", { program: "10 PRINT 1" }, {
    ...ctx,
    client: { ...ctx.client, async readScreen() { return "READY.\n"; } },
  });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /uploaded and started/);
  assert.ok(!/executed successfully/.test(result.content[0].text));
});

test("run_prg keeps the previous VICE symbols when the symbols file is rejected or the run fails", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-symbols-keep-"));
  const symbolsPath = path.join(tempDir, "new.vs");
  fs.writeFileSync(symbolsPath, "add_label 0x0900 .newlabel\n", "utf8");
  const makeCtx = (runResult) => ({
    client: { async runPrgFile() { return runResult; } },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  });
  try {
    // Missing symbols file: the old table survives.
    setViceSymbols([["old", 0x0810]]);
    let result = await programRunnersModule.invoke("run_prg", { path: "//USB0/run.prg", symbolsFile: path.join(tempDir, "missing.vs") }, makeCtx({ success: true }));
    assert.equal(result.isError, true);
    assert.equal(getViceSymbol(0x0810), "old");

    // Failed run: the new labels are not registered and the old ones stay.
    result = await programRunnersModule.invoke("run_prg", { path: "//USB0/run.prg", symbolsFile: symbolsPath }, makeCtx({ success: false, details: { error: "no" } }));
    assert.equal(result.isError, true);
    assert.equal(getViceSymbol(0x0900), undefined);
    assert.equal(getViceSymbol(0x0810), "old");

    // Successful run replaces them.
    result = await programRunnersModule.invoke("run_prg", { path: "//USB0/run.prg", symbolsFile: symbolsPath }, makeCtx({ success: true }));
    assert.equal(result.isError, undefined);
    assert.equal(getViceSymbol(0x0900), "newlabel");
    assert.equal(getViceSymbol(0x0810), undefined);
  } finally {
    clearViceSymbols();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("upload_run_asm keeps the previous VICE symbols when the run fails", async () => {
  const makeCtx = (result) => ({
    client: { async uploadAndRunAsm() { return result; } },
    logger: createLogger(),
    platform: createPlatformStatus("vice"),
    setPlatform: () => createPlatformStatus("vice"),
  });
  const program = ".org $0801\nnewlabel: rts";
  try {
    setViceSymbols([["old", 0x0810]]);
    let result = await programRunnersModule.invoke("upload_run_asm", { program }, makeCtx({ success: false, details: { error: "no" } }));
    assert.equal(result.isError, true);
    assert.equal(getViceSymbol(0x0810), "old");
    assert.equal(getViceSymbol(0x0801), undefined, "labels of a program that did not run must not be registered");

    result = await programRunnersModule.invoke("upload_run_asm", { program }, makeCtx({ success: true }));
    assert.equal(result.isError, undefined);
    assert.equal(getViceSymbol(0x0801), "newlabel");
    assert.equal(getViceSymbol(0x0810), undefined);
  } finally {
    clearViceSymbols();
  }
});

test("HARD03-021 upload_run_basic verify:true reports not verified when the program is not in memory", async () => {
  const ctx = {
    platform: { id: "c64u" },
    client: {
      async uploadAndRunBasic() { return { success: true }; },
      async readScreen() { return "RUN\nHI\n\nREADY.\n"; },
      async readMemoryRaw(address, length) { return new Uint8Array(length); },
    },
    logger: createLogger(),
  };
  const result = await programRunnersModule.invoke("upload_run_basic", { program: '10 PRINT "HI"\n20 END', verify: true }, ctx);
  assert.equal(result.isError, true);
  assert.notEqual(result.metadata?.verified, true);
  assert.match(JSON.stringify(result.metadata?.error ?? {}), /not loaded/);
});

test("upload_run_asm judges the load before the start, and registers the program that is in memory", async () => {
  const memory = new Uint8Array(0x10000);
  const run = (started, load = true) => programRunnersModule.invoke("upload_run_asm", { program: "* = $C000\nfresh: inc $c000\n jmp fresh\n" }, {
    platform: { id: "vice" },
    client: {
      async uploadAndRunAsm(_program, assembled, onLoaded) {
        if (load) memory.set(assembled.prg.subarray(2), 0xc000);
        await onLoaded();
        memory.fill(0xff, 0xc000, 0xc100); // the program overwrites itself
        return started ? { success: true } : { success: false, details: { error: "no" } };
      },
      async readMemoryRaw(address, length) { return memory.slice(address, address + length); },
    },
    logger: createLogger(),
  });
  try {
    for (const started of [true, false]) {
      setViceSymbols([["old", 0xc000]]);
      const result = await run(started);
      assert.equal(result.isError, started ? undefined : true, result.content[0].text);
      assert.equal(getViceSymbol(0xc000), "fresh", "the memory holds the new program, started or not");
      assert.equal(getProgramImage().entry, 0xc000);
      if (started) assert.equal(result.structuredContent.data.loadCheck, "matched");
    }
    assert.match((await run(true, false)).content[0].text, /does not contain the assembled program/);
  } finally {
    clearViceSymbols();
  }
});

test("HARD03-029 upload_run_asm reports a queued SYS command in the text and structured content", async () => {
  const ctx = {
    platform: { id: "vice" },
    client: {
      async uploadAndRunAsm() {
        return { success: true, details: { entryAddress: 49152, keyboard: { status: "queued", pending: 9 } } };
      },
      async readScreen() { return ""; },
      async readMemoryRaw(address, length) { return new Uint8Array(length).fill(0x60); },
    },
    logger: createLogger(),
  };
  const result = await programRunnersModule.invoke("upload_run_asm", { program: "* = $C000\n  RTS\n" }, ctx);
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /queued/i);
  assert.equal(/executed successfully/.test(result.content[0].text), false);
  assert.equal(result.structuredContent.data.keyboard.status, "queued");
  assert.equal(result.structuredContent.data.keyboard.pending, 9);
  const verified = await programRunnersModule.invoke("upload_run_asm", { program: "* = $C000\n  RTS\n", verify: true }, ctx);
  assert.equal(verified.isError, true);
});

test("HARD03-029 upload_run_asm fails with the stop address when the feed was stopped by a checkpoint", async () => {
  const ctx = {
    platform: { id: "vice" },
    client: {
      async uploadAndRunAsm() {
        // HARD06 PROGMEM-1: a stop outside the program ($E5CD, KERNAL keyboard wait) means it did not start.
        return { success: false, details: { started: false, keyboard: { status: "stopped", pending: 6, stoppedAt: 0xe5cd } } };
      },
    },
    logger: createLogger(),
  };
  const result = await programRunnersModule.invoke("upload_run_asm", { program: "* = $C000\n  RTS\n" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.details.keyboard.status, "stopped");
});

test("run_prg keeps the bytes and the entry of a program, so that c64_debug can start it again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-prg-image-"));
  const ctx = {
    client: { async runPrgFile() { return { success: true }; }, async viceWaitForStop() { return { session: false, stopped: false }; } },
    logger: createLogger(), platform: createPlatformStatus("vice"), setPlatform: () => createPlatformStatus("vice"),
  };
  const run = async (prg) => {
    const file = path.join(dir, "game.prg");
    fs.writeFileSync(file, prg);
    const result = await programOperationHandlers.run_prg({ op: "run_prg", path: file }, ctx);
    assert.equal(result.isError, undefined, result.content[0].text);
    return getProgramImage();
  };
  try {
    const sys = assemblyToPrg("*=$0801\n .byte $0b,$08,$0a,0,$9e,$32,$30,$36,$31,0,0,0\nmain: lda #1\n sta $0400\n rts\n .fill 3000,7");
    const image = await run(sys);
    assert.deepEqual([image.address, image.entry, image.bytes.length], [0x0801, 0x080d, sys.length - 2]);
    assert.deepEqual([...image.bytes.slice(-2)], [7, 7], "all bytes, not only the start");
    assert.equal((await run(assemblyToPrg("*=$c000\n rts"))).entry, 0xc000);
    // 10 PRINT: BASIC runs it, so no machine code can be called.
    assert.equal(await run(Buffer.from([0x01, 0x08, 0x07, 0x08, 0x0a, 0, 0x99, 0, 0, 0])), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
