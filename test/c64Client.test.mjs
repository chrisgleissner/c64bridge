import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client, audioSampleRateForSystemMode, isLocalAddress, pingableHost, readSystemMode, streamTargetHost } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { audioModule } from "../src/tools/audio.js";
import { streamingModule } from "../src/tools/streaming.js";
import {
  buildPrinterBasicProgram,
  buildCommodoreBitmapBasicProgram,
  buildEpsonBitmapBasicProgram,
  buildCommodoreDllBasicProgram,
  buildPetsciiScreenBasic,
} from "../src/c64Client.js";
import { basicToPrg } from "../src/tools/translation/basicTokenizer.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { startViceMockServer } from "../src/vice/mockServer.js";

const SCREEN_BASE = "$0400";
const SAFE_RAM_BASE = "$C000";

function asciiToHexBytes(text) {
  return Buffer.from(text, "ascii").toString("hex").toUpperCase();
}

async function writeMessageAt(client, baseAddress, message) {
  const hex = asciiToHexBytes(message);
  const write = await client.writeMemory(baseAddress, `$${hex}`);
  return { write, hex: `$${hex}` };
}

async function withEnv(overrides, fn) {
  const previous = new Map(Object.keys(overrides).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined || value === null) {
        delete process.env[key];
      } else {
        process.env[key] = String(value);
      }
    }
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function withConfigScenario({
  envConfig,
  repoConfig,
  homeConfig,
  mode,
}, fn) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-client-config-"));
  const envConfigPath = path.join(tempRoot, "env.json");
  const homeDir = path.join(tempRoot, "home");
  const homeConfigPath = path.join(homeDir, ".c64bridge.json");
  // Use an isolated cwd rather than the real repo root: loadConfig() resolves
  // its "cwd config" candidate from process.cwd() fresh on every call, and
  // several test files exercise this same scenario concurrently (each in its
  // own process). Writing to the literal repo-root .c64bridge.json would
  // race across those processes on the same real file.
  const cwdDir = path.join(tempRoot, "cwd");
  const cwdConfigPath = path.join(cwdDir, ".c64bridge.json");
  const previousCwd = process.cwd();

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(cwdDir, { recursive: true });

  try {
    if (repoConfig !== null && repoConfig !== undefined) {
      fs.writeFileSync(cwdConfigPath, JSON.stringify(repoConfig), "utf8");
    }

    if (homeConfig !== undefined) {
      if (homeConfig === null) {
        fs.rmSync(homeConfigPath, { force: true });
      } else {
        fs.writeFileSync(homeConfigPath, JSON.stringify(homeConfig), "utf8");
      }
    }

    if (envConfig !== undefined && envConfig !== null) {
      fs.writeFileSync(envConfigPath, JSON.stringify(envConfig), "utf8");
    }

    process.chdir(cwdDir);
    return await withEnv({
      HOME: homeDir,
      C64BRIDGE_CONFIG: envConfig !== undefined ? envConfigPath : undefined,
      C64_MODE: mode ?? undefined,
    }, fn);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

const target = (process.env.C64_TEST_TARGET ?? "mock").toLowerCase();
const platform = (process.env.C64_MODE ?? "c64u").toLowerCase();
const injectedBaseUrl = process.env.C64_TEST_BASE_URL;

test("C64Client against mock server", async (t) => {
  if (target !== "mock") {
    t.skip("mock target disabled");
    return;
  }
  if (platform !== "c64u") {
    t.skip("C64Client mock integration is only exercised on c64u");
    return;
  }

  const mock = await startMockC64Server();
  t.after(async () => {
    await mock.close();
  });

  const client = new C64Client(mock.baseUrl);

  await t.test("uploadAndRunBasic sends PRG payload", async () => {
    const program = '10 PRINT "HELLO"';
    const result = await client.uploadAndRunBasic(program);
    assert.equal(result.success, true);
    assert.ok(mock.state.lastPrg instanceof Buffer);
    assert.equal(mock.state.runCount, 1);
    const prg = mock.state.lastPrg;
    assert.equal(prg.readUInt16LE(0), 0x0801);
    const firstLinePointer = prg.readUInt16LE(2);
    const firstLineNumber = prg.readUInt16LE(4);
    assert.equal(firstLineNumber, 10);
    assert.ok(firstLinePointer > 0x0801);
    assert.equal(prg[6], 0x99);
    const finalMarker = prg.subarray(-2);
    assert.deepEqual(Array.from(finalMarker), [0x00, 0x00]);
  });

  await t.test("captureFrames reconstructs a complete streamed video frame", async () => {
    const result = await client.captureFrames({ count: 1 });

    assert.equal(result.backend, "c64u");
    assert.equal(result.frames.length, 1);
    assert.equal(result.frames[0].width, 384);
    assert.equal(result.frames[0].height, 272);
    assert.equal(result.frames[0].bitsPerPixel, 4);
    assert.equal(result.frames[0].complete, true);
    assert.equal(result.frames[0].pixels.length, 384 * 272);
    assert.equal(mock.state.streams.video.active, false);
    assert.ok(mock.state.streams.video.packetsSent >= 68);
  });

  await t.test("prepareVideoCapture reuses a single C64U video stream across captures", async () => {
    const startsBefore = mock.state.streamActionLog.filter((entry) => entry.action === "start" && entry.stream === "video").length;
    const stopsBefore = mock.state.streamActionLog.filter((entry) => entry.action === "stop" && entry.stream === "video").length;

    await client.prepareVideoCapture({ keepAliveMs: 5_000 });
    assert.equal(mock.state.streams.video.active, true);
    assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "start" && entry.stream === "video").length - startsBefore, 1);

    const first = await client.captureFrames({ count: 1, reuseSession: true, keepAliveMs: 5_000 });
    const second = await client.captureFrames({ count: 1, reuseSession: true, keepAliveMs: 5_000 });

    assert.equal(first.backend, "c64u");
    assert.equal(first.frames.length, 1);
    assert.equal(second.backend, "c64u");
    assert.equal(second.frames.length, 1);
    assert.equal(mock.state.streams.video.active, true);
    assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "start" && entry.stream === "video").length - startsBefore, 1);
    assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "stop" && entry.stream === "video").length - stopsBefore, 0);

    await client.releaseVideoCapture();

    assert.equal(mock.state.streams.video.active, false);
    assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "stop" && entry.stream === "video").length - stopsBefore, 1);
  });

  await t.test("captureSamples collects stereo PCM pairs from streamed audio", async () => {
    const result = await client.captureSamples({ count: 256 });

    assert.equal(result.backend, "c64u");
    assert.equal(result.channels, 2);
    assert.equal(result.samplePairs, 256);
    assert.equal(result.samples.length, 512);
    assert.equal(result.sampleRateHz, 47982.8869047619);
    assert.equal(mock.state.streams.audio.active, false);
    assert.ok(mock.state.streams.audio.packetsSent >= 2);
  });

  await t.test("captureSamples pings the device and retries once after Network Host Resolve Error", async () => {
    const primedHosts = [];
    const priming = new C64Client(mock.baseUrl);
    priming.primeDeviceNeighborCache = async (host) => {
      primedHosts.push(host);
    };
    const rejectedBefore = mock.state.streamActionLog.filter((entry) => entry.action === "start-rejected").length;
    mock.state.streamHostResolveFailures = 1;

    const result = await priming.captureSamples({ count: 256 });

    assert.equal(result.samplePairs, 256);
    assert.deepEqual(primedHosts, ["127.0.0.1"]);
    assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "start-rejected").length - rejectedBefore, 1);
    assert.equal(mock.state.streams.audio.active, false);
  });

  await t.test("captureSamples reports the host resolve error when the retry fails too", async () => {
    const priming = new C64Client(mock.baseUrl);
    let primeCalls = 0;
    priming.primeDeviceNeighborCache = async () => {
      primeCalls += 1;
    };
    mock.state.streamHostResolveFailures = 2;

    await assert.rejects(
      () => priming.captureSamples({ count: 256 }),
      /could not resolve stream target .*Network Host Resolve Error.*after pinging/,
    );
    assert.equal(primeCalls, 1);
    mock.state.streamHostResolveFailures = 0;
  });

  await t.test("streamStart does not ping or retry for other failures", async () => {
    const priming = new C64Client(mock.baseUrl);
    let primeCalls = 0;
    priming.primeDeviceNeighborCache = async () => {
      primeCalls += 1;
    };
    const result = await priming.streamStart("audio", "127.0.0.1:19999");
    assert.equal(result.success, true);
    assert.equal(primeCalls, 0);
    await priming.streamStop("audio");
  });

  await t.test("recordAndAnalyzeAudio analyzes the Ultimate audio stream on c64u", async () => {
    const result = await client.recordAndAnalyzeAudio({ durationSeconds: 0.5 });

    assert.equal(result.analysis.source, "ultimate-stream");
    assert.ok(result.analysis.durationSeconds >= 0.5);
    assert.ok(result.analysis.global_metrics.max_rms > 0);
    assert.equal(mock.state.streams.audio.active, false);
  });

  await t.test("recordAndAnalyzeAudio analyzes the packets that arrived when the stream falls short", async () => {
    mock.state.audioPacketLimit = 40;
    try {
      const result = await client.recordAndAnalyzeAudio({ durationSeconds: 0.5 });

      assert.equal(result.analysis.source, "ultimate-stream");
      assert.ok(result.analysis.durationSeconds > 0.1 && result.analysis.durationSeconds < 0.3);
      assert.equal(mock.state.streams.audio.active, false);
    } finally {
      mock.state.audioPacketLimit = null;
    }
  });

  await t.test("streamStart does not ping or retry when the target is not an address of this host", async () => {
    const priming = new C64Client(mock.baseUrl);
    let primeCalls = 0;
    priming.primeDeviceNeighborCache = async () => {
      primeCalls += 1;
    };
    const requestsBefore = mock.state.streamActionLog.filter((entry) => entry.action === "start-rejected").length;
    mock.state.streamHostResolveFailures = 5;
    try {
      const result = await priming.streamStart("audio", "192.0.2.77:11010");
      assert.equal(result.success, false);
      assert.match(JSON.stringify(result.details), /Network Host Resolve Error/);
      assert.equal(primeCalls, 0);
      assert.equal(mock.state.streamActionLog.filter((entry) => entry.action === "start-rejected").length - requestsBefore, 1);
    } finally {
      mock.state.streamHostResolveFailures = 0;
    }
  });

  await t.test("stream start handles failures returned as results and non-resolve failures on the retry", async () => {
    const resolveFailure = { success: false, details: { response: {}, errors: ["Network Host Resolve Error"] } };
    const build = (responses) => {
      const stub = new C64Client(mock.baseUrl);
      const calls = [];
      let primeCalls = 0;
      stub.primeDeviceNeighborCache = async () => {
        primeCalls += 1;
      };
      stub.facadePromise = Promise.resolve({
        type: "c64u",
        streamStart: async (stream, target) => {
          calls.push([stream, target]);
          const next = responses.shift();
          if (next instanceof Error) {
            throw next;
          }
          return next;
        },
      });
      return { stub, calls, primeCalls: () => primeCalls };
    };

    const recovered = build([resolveFailure, { success: true, details: {} }]);
    assert.equal((await recovered.stub.streamStart("audio", "127.0.0.1:9")).success, true);
    assert.equal(recovered.calls.length, 2);
    assert.equal(recovered.primeCalls(), 1);

    const foreign = build([resolveFailure]);
    assert.equal(await foreign.stub.streamStart("audio", "192.0.2.77:9").then((r) => r.success), false);
    assert.equal(foreign.calls.length, 1);
    assert.equal(foreign.primeCalls(), 0);

    const otherResult = build([resolveFailure, { success: false, details: { errors: ["busy"] } }]);
    const busy = await otherResult.stub.streamStart("audio", "127.0.0.1:9");
    assert.deepEqual(busy.details, { errors: ["busy"] });

    const otherError = build([resolveFailure, new Error("socket hang up")]);
    const failed = await otherError.stub.streamStart("audio", "127.0.0.1:9");
    assert.equal(failed.success, false);
    assert.equal(failed.details.message, "socket hang up");

    const resultFormExhausted = build([resolveFailure, resolveFailure]);
    const exhausted = await resultFormExhausted.stub.streamStart("audio", "127.0.0.1:9");
    assert.match(exhausted.details.message, /could not resolve stream target 127\.0\.0\.1:9/);
  });

  await t.test("streamTargetHost and isLocalAddress parse targets and recognise local addresses", () => {
    assert.equal(streamTargetHost("192.168.1.5:11001"), "192.168.1.5");
    assert.equal(streamTargetHost("[fe80::1]:11001"), "fe80::1");
    assert.equal(streamTargetHost("pc.local:9"), "pc.local");
    assert.equal(streamTargetHost("192.168.1.5"), "192.168.1.5");
    assert.equal(streamTargetHost("fe80::1"), "fe80::1");
    assert.equal(streamTargetHost(":9"), null);
    assert.equal(streamTargetHost(""), null);
    assert.equal(isLocalAddress("127.0.0.1"), true);
    assert.equal(isLocalAddress("192.0.2.77"), false);
    assert.equal(isLocalAddress("not-an-address"), false);
  });

  await t.test("captureFrames pings the device and retries once after Network Host Resolve Error", async () => {
    const priming = new C64Client(mock.baseUrl);
    const primedHosts = [];
    priming.primeDeviceNeighborCache = async (host) => {
      primedHosts.push(host);
    };
    mock.state.streamHostResolveFailures = 1;

    const result = await priming.captureFrames({ count: 1 });

    assert.equal(result.frames.length, 1);
    assert.deepEqual(primedHosts, ["127.0.0.1"]);
    assert.equal(mock.state.streams.video.active, false);
  });

  await t.test("a reused video capture session retries the stream start after Network Host Resolve Error", async () => {
    const priming = new C64Client(mock.baseUrl);
    let primeCalls = 0;
    priming.primeDeviceNeighborCache = async () => {
      primeCalls += 1;
    };
    mock.state.streamHostResolveFailures = 1;
    try {
      const result = await priming.captureFrames({ count: 1, reuseSession: true, keepAliveMs: 1_000 });
      assert.equal(result.frames.length, 1);
      assert.equal(primeCalls, 1);
    } finally {
      await priming.releaseVideoCapture();
    }
    assert.equal(mock.state.streams.video.active, false);
  });

  await t.test("stream_start tool retries after Network Host Resolve Error and reports a repeated failure with its reason", async () => {
    const priming = new C64Client(mock.baseUrl);
    let primeCalls = 0;
    priming.primeDeviceNeighborCache = async () => {
      primeCalls += 1;
    };
    const ctx = { client: priming, logger: { info() {} } };

    mock.state.streamHostResolveFailures = 1;
    const recovered = await streamingModule.invoke("stream_start", { stream: "audio", target: "127.0.0.1:19001" }, ctx);
    await streamingModule.invoke("stream_stop", { stream: "audio" }, ctx);
    assert.equal(primeCalls, 1);
    await priming.streamStop("audio");

    mock.state.streamHostResolveFailures = 2;
    const failed = await streamingModule.invoke("stream_start", { stream: "audio", target: "127.0.0.1:19001" }, ctx);
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /could not resolve stream target 127\.0\.0\.1:19001.*Network Host Resolve Error/);
    assert.equal(primeCalls, 2);
    mock.state.streamHostResolveFailures = 0;
  });

  await t.test("record_and_analyze_audio tool analyzes the Ultimate stream through the client on c64u", async () => {
    const result = await audioModule.invoke(
      "record_and_analyze_audio",
      { durationSeconds: 1 },
      { client, logger: { info() {}, debug() {}, warn() {} } },
    );

    assert.equal(result.isError, undefined);
    assert.equal(result.metadata.globalMetrics.max_rms > 0, true);
    assert.equal(mock.state.streams.audio.active, false);
  });

  await t.test("primeDeviceNeighborCache runs ping against the device host and ignores a missing ping binary", async (st) => {
    if (process.platform === "win32") {
      st.skip("uses a POSIX ping stub");
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-ping-"));
    const argsFile = path.join(dir, "args.txt");
    const stub = path.join(dir, "ping");
    fs.writeFileSync(stub, `#!/bin/sh\necho "$@" > "${argsFile}"\nexit 1\n`, { mode: 0o755 });
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = dir;
      await client.primeDeviceNeighborCache("192.168.1.13");
      assert.match(fs.readFileSync(argsFile, "utf8"), /(^|\s)192\.168\.1\.13\s*$/);

      fs.rmSync(argsFile);
      await client.primeDeviceNeighborCache("-f");
      assert.equal(fs.existsSync(argsFile), false, "option-like hosts must not reach ping");

      fs.rmSync(stub);
      await client.primeDeviceNeighborCache("192.168.1.13");
    } finally {
      process.env.PATH = originalPath;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test("readSystemMode reads the nested firmware response and the bare value form", () => {
    assert.equal(
      readSystemMode({ "U64 Specific Settings": { "System Mode": { current: "NTSC", values: ["PAL", "NTSC"], default: "NTSC" } }, errors: [] }),
      "NTSC",
    );
    assert.equal(readSystemMode({ value: "PAL" }), "PAL");
    assert.equal(readSystemMode("PAL-60"), "PAL-60");
    assert.equal(readSystemMode({ errors: [] }), null);
    assert.equal(readSystemMode(undefined), null);
  });

  await t.test("audioSampleRateForSystemMode follows the machine clock of each System Mode", () => {
    for (const mode of ["NTSC", "PAL-60", "PAL-60/L", "ntsc"]) {
      assert.equal(audioSampleRateForSystemMode(mode), 47940.3408482143, mode);
    }
    for (const mode of ["PAL", "NTSC-50", "NTSC-50/L", null]) {
      assert.equal(audioSampleRateForSystemMode(mode), 47982.8869047619, String(mode));
    }
  });

  await t.test("captureSamples reports the sample rate of the configured System Mode", async () => {
    mock.state.configs["U64 Specific Settings"]["System Mode"] = "NTSC";
    try {
      const result = await client.captureSamples({ count: 256 });
      assert.equal(result.sampleRateHz, 47940.3408482143);
    } finally {
      mock.state.configs["U64 Specific Settings"]["System Mode"] = "PAL";
    }
  });

  await t.test("recordAndAnalyzeAudio fails instead of analyzing when too few packets arrive", async () => {
    mock.state.audioPacketLimit = 2;
    try {
      await assert.rejects(() => client.recordAndAnalyzeAudio({ durationSeconds: 0.5 }), /Timed out/);
      assert.equal(mock.state.streams.audio.active, false);
    } finally {
      mock.state.audioPacketLimit = null;
    }
  });

  await t.test("pingableHost accepts hostnames and addresses and rejects option-like values", () => {
    assert.equal(pingableHost("c64u"), "c64u");
    assert.equal(pingableHost("192.168.1.13"), "192.168.1.13");
    assert.equal(pingableHost("[fe80::1]"), "fe80::1");
    assert.equal(pingableHost("u64.example.com"), "u64.example.com");
    assert.equal(pingableHost("-f"), null);
    assert.equal(pingableHost("--help"), null);
    assert.equal(pingableHost("host name"), null);
    assert.equal(pingableHost(""), null);
  });

  await t.test("printTextOnPrinterAndRun generates Commodore BASIC and runs it", async () => {
    const opts = { text: "HELLO\nWORLD", formFeed: true };
    const prevRuns = mock.state.runCount;
    const result = await client.printTextOnPrinterAndRun(opts);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, prevRuns + 1);
    assert.ok(mock.state.lastPrg instanceof Buffer);
    const expectedSource = buildPrinterBasicProgram(opts);
    const expectedPrg = basicToPrg(expectedSource);
    assert.deepEqual(Array.from(mock.state.lastPrg), Array.from(expectedPrg));
  });

  await t.test("buildPrinterBasicProgram keeps each printer's letter case", () => {
    // Epson printers take ASCII, so lowercase must not be folded to PETSCII capitals.
    assert.ok(buildPrinterBasicProgram({ text: "Hi", target: "epson" }).includes('PRINT#1,"H";CHR$(105)'));
    // Commodore lowercase mode (secondary address 7) prints $C1-$DA as capitals.
    assert.ok(buildPrinterBasicProgram({ text: "Hi", target: "commodore", secondaryAddress: 7 }).includes('PRINT#1,CHR$(200);"i"'));
    // Commodore uppercase mode prints PETSCII letters, so the literal is unchanged.
    assert.ok(buildPrinterBasicProgram({ text: "Hi" }).includes('PRINT#1,"Hi"'));
    const epsonPrg = basicToPrg(buildPrinterBasicProgram({ text: "Hi", target: "epson" }));
    // Tokenized as CHR$ ($C7) followed by "(105)".
    assert.ok(epsonPrg.includes(Buffer.from([0xc7, 0x28, 0x31, 0x30, 0x35])));
  });

  await t.test("buildPrinterBasicProgram keeps lines short when CHR$ splicing expands the text", () => {
    const text = "abcdefghijklmnopqrstuvwxyz".repeat(4);
    for (const opts of [{ text, target: "epson" }, { text: text.toUpperCase(), target: "commodore", secondaryAddress: 7 }]) {
      const source = buildPrinterBasicProgram(opts);
      for (const line of source.split("\n")) {
        assert.ok(line.length <= 80, `line exceeds the BASIC input limit: ${line}`);
      }
      // The chunks still print the whole text, joined with ";" so no CR is sent between them.
      const printed = source.split("\n").filter((line) => line.includes("PRINT#1,")).length;
      assert.ok(printed > 1);
      assert.ok(basicToPrg(source).length < 4096);
    }
  });

  await t.test("HARD01-007 buildPrinterBasicProgram uses CHR$(34) for quotes", () => {
    const src = buildPrinterBasicProgram({ text: 'A"B' });
    assert.ok(src.includes('PRINT#1,"A";CHR$(34);"B"'));
    assert.equal(src.includes('""B'), false);
  });

  await t.test("HARD01-008 buildPetsciiScreenBasic actually waits for a key instead of falling through to READY.", () => {
    const src = buildPetsciiScreenBasic({ text: "HELLO" });
    // The wait line must branch back to itself while no key is pending, and
    // only fall through (to END) once a key has actually been pressed.
    assert.match(src, /^30 POKE828,170$/m, "the completion marker is its own line before the wait");
    assert.match(src, /^40 GETA\$:IFA\$=""THEN40/m);
    assert.equal(/40 GETA\$:IFA\$<>""THEN/.test(src), false, "must not use the old non-blocking condition");
  });

  await t.test("Commodore BIM builder sets bit7 and emits DATA lines", () => {
    const src = buildCommodoreBitmapBasicProgram({ columns: [0, 1, 2, 127], repeats: 2, secondaryAddress: 7 });
    // Expect bit7 set => 128,129,130,255 in DATA
    assert.ok(src.includes("DATA 128,129,130,255"));
    assert.ok(src.includes("OPEN1,4,7"));
    // HARD06 CLIENT-4: the row is printed from 255-byte strings after CHR$(8).
    assert.ok(src.includes("PRINT#1,CHR$(8);"));
    assert.ok(src.includes("PRINT#1,A$(K);"));
  });

  await t.test("Epson bitmap builder encodes length in n,m", () => {
    const src = buildEpsonBitmapBasicProgram({ columns: Array.from({ length: 16 }).map((_, i) => i), mode: "K", repeats: 3, timesPerLine: 2 });
    // HARD06 CLIENT-4: n is the length of each string of at most 255 bytes (16 here), m=0.
    assert.ok(src.includes("PRINT#1,CHR$(27);CHR$(75);CHR$(LEN(A$(K)));CHR$(0);A$(K);"), src);
    assert.ok(src.includes("FOR T=1 TO 2"));
    assert.ok(src.includes("PRINT#1,CHR$(10);CHR$(13)"));
  });

  await t.test("Commodore DLL builder computes m,n and sends each character without separators", () => {
    const src = buildCommodoreDllBasicProgram({ firstChar: 65, chars: [{ a: 0, columns: [1,2,3,4,5,6,7,8,9,10,11] }] });
    // t = (1*13)+2 = 15 => n=0, m=15
    assert.ok(src.includes('CHR$(27);"=";CHR$(15);CHR$(0);CHR$(20);CHR$(65);\n'));
    assert.ok(src.includes('PRINT#1,CHR$(0);CHR$(0);CHR$(1);CHR$(2);CHR$(3);CHR$(4);CHR$(5);CHR$(6);CHR$(7);CHR$(8);CHR$(9);CHR$(10);CHR$(11);\n'));
  });

  await t.test("printBitmapOnCommodoreAndRun sends expected PRG", async () => {
    const opts = { columns: [0, 1, 2, 3, 4, 5, 6, 7], repeats: 2, secondaryAddress: 7 };
    const before = mock.state.runCount;
    const result = await client.printBitmapOnCommodoreAndRun(opts);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, before + 1);
    const expected = basicToPrg(buildCommodoreBitmapBasicProgram(opts));
    assert.deepEqual(Array.from(mock.state.lastPrg), Array.from(expected));
  });

  await t.test("printBitmapOnEpsonAndRun sends expected PRG", async () => {
    const opts = { columns: Array.from({ length: 16 }).map((_, i) => i), mode: "L", repeats: 1, timesPerLine: 1 };
    const before = mock.state.runCount;
    const result = await client.printBitmapOnEpsonAndRun(opts);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, before + 1);
    const expected = basicToPrg(buildEpsonBitmapBasicProgram(opts));
    assert.deepEqual(Array.from(mock.state.lastPrg), Array.from(expected));
  });

  await t.test("defineCustomCharsOnCommodoreAndRun sends expected PRG", async () => {
    const opts = { firstChar: 65, chars: [{ a: 1, columns: [1,2,3,4,5,6,7,8,9,10,11] }], secondaryAddress: 0 };
    const before = mock.state.runCount;
    const result = await client.defineCustomCharsOnCommodoreAndRun(opts);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, before + 1);
    const expected = basicToPrg(buildCommodoreDllBasicProgram(opts));
    assert.deepEqual(Array.from(mock.state.lastPrg), Array.from(expected));
  });

  await t.test("printTextOnPrinterAndRun honors explicit Epson target (same BASIC by default)", async () => {
    const opts = { text: "EPSON TEXT", target: "epson", formFeed: false };
    const before = mock.state.runCount;
    const result = await client.printTextOnPrinterAndRun(opts);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, before + 1);
    const expected = basicToPrg(buildPrinterBasicProgram(opts));
    assert.deepEqual(Array.from(mock.state.lastPrg), Array.from(expected));
  });

  await t.test("version and info endpoints respond", async () => {
    const v = await client.version();
    assert.ok(v && typeof v === "object");
    const info = await client.info();
    assert.ok(info && typeof info === "object");
  });

  await t.test("networkPassword is sent as X-Password header when configured", async () => {
    const passwordClient = new C64Client(mock.baseUrl, { networkPassword: "open-sesame" });
    await passwordClient.info();
    assert.equal(mock.state.lastRequest.headers["x-password"], "open-sesame");
  });

  await t.test("networkPassword-protected mock rejects missing or wrong passwords", async () => {
    const protectedMock = await startMockC64Server({ networkPassword: "open-sesame" });
    t.after(async () => {
      await protectedMock.close();
    });

    const missingPasswordClient = new C64Client(protectedMock.baseUrl);
    await assert.rejects(() => missingPasswordClient.info(), (error) => {
      assert.equal(error?.response?.status, 403);
      return true;
    });

    const wrongPasswordClient = new C64Client(protectedMock.baseUrl, { networkPassword: "wrong-pass" });
    await assert.rejects(() => wrongPasswordClient.info(), (error) => {
      assert.equal(error?.response?.status, 403);
      return true;
    });

    const correctPasswordClient = new C64Client(protectedMock.baseUrl, { networkPassword: "open-sesame" });
    const info = await correctPasswordClient.info();
    assert.ok(info && typeof info === "object");
    assert.equal(protectedMock.state.lastRequest.headers["x-password"], "open-sesame");
  });

  await t.test("pause/resume and debugreg read/write work", async () => {
    let r = await client.pause();
    assert.equal(r.success, true);
    r = await client.resume();
    assert.equal(r.success, true);

    const write = await client.debugregWrite("AB");
    assert.equal(write.success, true);
    const read = await client.debugregRead();
    assert.equal(read.success, true);
    assert.equal(read.value?.toUpperCase(), "AB");
  });

  await t.test("menu matrix and REST input endpoints work", async () => {
    // The firmware serves machine:menu_screen only while the Ultimate menu is shown.
    mock.state.menuVisible = true;
    const matrix = await client.readMenuScreen();
    mock.state.menuVisible = false;
    // The default mock profile serves the main menu recorded on the Ultimate 64 Elite (REST-127): 2000 bytes.
    assert.deepEqual(Buffer.from(matrix), fs.readFileSync(new URL("./fixtures/knowledge/menu-screen/u64-ea0ec543-main-menu.bin", import.meta.url)));
    const pressed = await client.sendInputEvents({
      events: [{ kind: "keyboard", inputs: ["left_shift", "a"], transition: "press" }],
    });
    assert.deepEqual(pressed.keyboard.inputs, ["left_shift", "a"]);
    const state = await client.getInputState();
    assert.deepEqual(state.keyboard.inputs, ["left_shift", "a"]);
    const tapped = await client.sendInputEvents({
      events: [{ kind: "joystick", port: 2, inputs: ["fire"], transition: "tap" }],
    });
    assert.deepEqual(tapped.joysticks.find((joystick) => joystick.port === 2)?.inputs, []);
    const released = await client.sendInputEvents({ events: [{ kind: "release_all" }] });
    assert.deepEqual(released.keyboard.inputs, []);
  });

  await t.test("symbol address 'screen' resolves for readMemory", async () => {
    const result = await client.readMemory("screen", "1");
    assert.equal(result.success, true);
    assert.equal(typeof result.data, "string");
    assert.ok(result.data?.startsWith("$"));
  });

  await t.test("readScreen returns translated ASCII text", async () => {
    const screen = await client.readScreen();
    assert.ok(screen.includes("READY."));
  });

  await t.test("SID: set volume, note on/off, and silence all", async () => {
    // Volume write should produce a write to $D418
    const vol = await client.sidSetVolume(12);
    assert.equal(vol.success, true);
    assert.equal(mock.state.lastWrite.address, 0xd418);
    assert.equal(mock.state.lastWrite.bytes.length, 1);

    // Note on voice 1 writes FREQ..SR block starting at $D400
    const noteOn = await client.sidNoteOn({ voice: 1, note: "A4", waveform: "pulse", pulseWidth: 0x0800, attack: 1, decay: 2, sustain: 8, release: 3 });
    assert.equal(noteOn.success, true);
    assert.equal(mock.state.lastWrite.address, 0xd400);
    assert.equal(mock.state.lastWrite.bytes.length, 7);

    const noteOff = await client.sidNoteOff(1);
    assert.equal(noteOff.success, true);
    assert.equal(mock.state.lastWrite.address, 0xd404);
    // HARD06 MEDIA-5: only the gate bit is cleared; the pulse waveform (bit 6) stays for the release.
    assert.equal(mock.state.lastWrite.bytes[0], 0x40);

    const silence = await client.sidSilenceAll();
    assert.equal(silence.success, true);
    assert.equal(mock.state.lastWrite.address, 0xd418);
    assert.equal(mock.state.lastWrite.bytes[0], 0x00);
  });

  await t.test("sidSilenceAll unhooks a running SIDSOURCE PRG player but leaves other IRQ handlers alone", async () => {
    const client = new C64Client(mock.baseUrl);
    // As on an Ultimate 64 running a SIDSOURCE PRG: $0813 is JMP $08CA (play) and the
    // IRQ handler at $084F is JSR $08CA / JMP $EA31, hooked into $0314.
    mock.state.memory.set([0x4c, 0xca, 0x08], 0x0813);
    mock.state.memory.set([0x20, 0xca, 0x08, 0x4c, 0x31, 0xea], 0x084f);
    mock.state.memory.set([0x4f, 0x08], 0x0314);
    const result = await client.sidSilenceAll();
    assert.equal(result.success, true);
    assert.deepEqual(result.details, { stoppedSidSourcePlayer: true });
    assert.deepEqual([...mock.state.memory.subarray(0x0314, 0x0316)], [0x31, 0xea]);

    // A vector near $FFFF is not read past the end of memory, and silencing still happens.
    mock.state.memory.set([0xfd, 0xff], 0x0314);
    const nearEnd = await client.sidSilenceAll();
    assert.equal(nearEnd.success, true);
    assert.equal(nearEnd.details, undefined);

    // Some other program's IRQ handler stays hooked, even one shaped like JSR x / JMP $EA31.
    mock.state.memory.set([0x20, 0x00, 0xc3, 0x4c, 0x31, 0xea], 0xc200);
    mock.state.memory.set([0x00, 0xc2], 0x0314);
    await client.sidSilenceAll();
    assert.deepEqual([...mock.state.memory.subarray(0x0314, 0x0316)], [0x00, 0xc2]);
  });

  await t.test("HARD01-032 A4 (440Hz) on PAL resolves to the literal SID register value $1D45 (7493), not the old 2^16 formula", async () => {
    const client = new C64Client(mock.baseUrl);
    await client.sidNoteOn({ voice: 1, note: "A4", waveform: "tri", attack: 1, decay: 7, sustain: 15, release: 0, system: "PAL" });
    assert.equal(mock.state.lastWrite.address, 0xd400);
    const lo = mock.state.lastWrite.bytes[0];
    const hi = mock.state.lastWrite.bytes[1];
    // 24-bit phase accumulator: round(440 * 2^24 / 985248) = 7493 = $1D45.
    assert.equal(lo, 0x45);
    assert.equal(hi, 0x1d);
    assert.equal((hi << 8) | lo, 7493);
  });

  await t.test("sidNoteOn uses the note name when frequencyHz is also given", async () => {
    const client = new C64Client(mock.baseUrl);
    await client.sidNoteOn({ voice: 1, note: "A4", frequencyHz: 1000, system: "PAL" });
    assert.equal(mock.state.lastWrite.address, 0xd400);
    // A4 = 440 Hz = 7493 on PAL; 1000 Hz would be 17028.
    assert.equal(mock.state.lastWrite.bytes[0] | (mock.state.lastWrite.bytes[1] << 8), 7493);

    await client.sidNoteOn({ voice: 1, frequencyHz: 1000, system: "PAL" });
    assert.equal(mock.state.lastWrite.bytes[0] | (mock.state.lastWrite.bytes[1] << 8), 17028);
  });

  await t.test("SID frequency bytes are correct for PAL vs NTSC", async () => {
    const client = new C64Client(mock.baseUrl);
    function expectFreqBytes(hz, system) {
      const phi2 = system === "PAL" ? 985_248 : 1_022_727;
      const value = Math.round((hz * 16777216) / phi2) & 0xffff;
      const lo = value & 0xff;
      const hi = (value >> 8) & 0xff;
      return { lo, hi };
    }

    // Use A4 = 440Hz via note name
    await client.sidNoteOn({ voice: 1, note: "A4", waveform: "tri", attack: 1, decay: 7, sustain: 15, release: 0, system: "PAL" });
    assert.equal(mock.state.lastWrite.address, 0xd400);
    const palLo = mock.state.lastWrite.bytes[0];
    const palHi = mock.state.lastWrite.bytes[1];
    const expectedPal = expectFreqBytes(440, "PAL");
    assert.equal(palLo, expectedPal.lo);
    assert.equal(palHi, expectedPal.hi);

    await client.sidNoteOn({ voice: 1, note: "A4", waveform: "tri", attack: 1, decay: 7, sustain: 15, release: 0, system: "NTSC" });
    assert.equal(mock.state.lastWrite.address, 0xd400);
    const ntscLo = mock.state.lastWrite.bytes[0];
    const ntscHi = mock.state.lastWrite.bytes[1];
    const expectedNtsc = expectFreqBytes(440, "NTSC");
    assert.equal(ntscLo, expectedNtsc.lo);
    assert.equal(ntscHi, expectedNtsc.hi);
  });

  await t.test("write message to high RAM and read back", async () => {
    const message = "HELLO FROM MCP";
    const length = message.length.toString(10);

    const before = await client.readMemory(SAFE_RAM_BASE, length);
    assert.equal(before.success, true);
    const previousHex = before.data ?? null;

    try {
      const { write, hex } = await writeMessageAt(client, SAFE_RAM_BASE, message);
      assert.equal(write.success, true, `Write failed: ${JSON.stringify(write.details)}`);

      const readBack = await client.readMemory(SAFE_RAM_BASE, length);
      assert.equal(readBack.success, true);
      assert.equal(readBack.data, hex);
    } finally {
      if (previousHex) {
        await client.writeMemory(SAFE_RAM_BASE, previousHex);
      }
    }
  });

  await t.test("runPrg uploads a raw PRG payload", async () => {
    const prg = basicToPrg('10 PRINT "RAW"');
    const before = mock.state.runCount;
    const result = await client.runPrg(prg);
    assert.equal(result.success, true);
    assert.equal(mock.state.runCount, before + 1);
  });

  await t.test("HARD01-018 uploadAndRunAsm loads the assembled PRG without running it and enters via a typed SYS to the real entry point", async () => {
    const before = mock.state.loadCount;
    // The tool's own published example.
    const result = await client.uploadAndRunAsm("start: lda #$01\n sta $0400\n rts");
    assert.equal(result.success, true);
    // Without an origin the code follows a 10 SYS02062 stub at $0801.
    assert.equal(result.details.entryAddress, 0x080e);

    // Loaded (not LOAD+RUN): the firmware :load_prg endpoint was used, not
    // :run_prg, and the code landed at its own address in emulated memory.
    assert.equal(mock.state.loadCount, before + 1);
    assert.equal(mock.state.memory[0x0805], 0x9e); // SYS token in the stub
    assert.equal(mock.state.memory[0x080e], 0xa9); // LDA #imm opcode
    assert.equal(mock.state.memory[0x080f], 0x01);

    // Entered via a typed SYS to the real entry point, never a bare RUN.
    const sysWrite = mock.state.writeLog.slice().reverse().find((entry) => entry.address === 0x0277);
    assert.ok(sysWrite, "expected a write to the KERNAL keyboard buffer");
    assert.equal(Buffer.from(sysWrite.bytes).toString("ascii"), "SYS2062\r");
  });

  await t.test("uploadAndRunAsm enters at the first instruction when a lower block follows it", async () => {
    const result = await client.uploadAndRunAsm(".org $C000\n jmp sub\n.org $0900\nsub: rts");
    assert.equal(result.success, true);
    assert.equal(result.details.entryAddress, 0xc000);
    const sysWrite = mock.state.writeLog.slice().reverse().find((entry) => entry.address === 0x0277);
    assert.equal(Buffer.from(sysWrite.bytes).toString("ascii"), "SYS49152\r");
  });

  await t.test("uploadAndRunAsm refuses raw machine code at $0801 that BASIC would relink", async () => {
    const before = mock.state.loadCount;
    const result = await client.uploadAndRunAsm(".org $0801\nstart: lda #$01\n sta $0400\n rts");
    assert.equal(result.success, false);
    assert.match(result.details.message, /relink/);
    assert.equal(mock.state.loadCount, before);
  });

  await t.test("HARD01-018 uploadAndRunAsm keeps a non-$0801 origin intact instead of corrupting BASIC pointers", async () => {
    const before = mock.state.loadCount;
    const result = await client.uploadAndRunAsm(".org $C000\nstart: lda #$07\n sta $D020\n rts");
    assert.equal(result.success, true);
    assert.equal(result.details.entryAddress, 0xC000);
    assert.equal(mock.state.loadCount, before + 1);
    assert.equal(mock.state.memory[0xC000], 0xa9);

    const sysWrite = mock.state.writeLog.slice().reverse().find((entry) => entry.address === 0x0277);
    assert.ok(sysWrite, "expected a write to the KERNAL keyboard buffer");
    assert.equal(Buffer.from(sysWrite.bytes).toString("ascii"), "SYS49152\r");
  });

  await t.test("reset returns success", async () => {
    const result = await client.reset();
    assert.equal(result.success, true);
    assert.equal(mock.state.resets, 1);
  });

  await t.test("reboot triggers firmware endpoint", async () => {
    const result = await client.reboot();
    assert.equal(result.success, true);
    assert.equal(mock.state.reboots, 1);
  });

  await t.test("writeMemory writes bytes to mock memory", async () => {
    const result = await client.writeMemory("$0400", "$AA55");
    assert.equal(result.success, true);
    assert.deepEqual(Array.from(mock.state.lastWrite.bytes), [0xaa, 0x55]);
  });

  await t.test("readMemory returns hex string with prefix", async () => {
    const result = await client.readMemory("%0000010000000000", "2");
    assert.equal(result.success, true);
    assert.equal(result.data, "$AA55");
  });

  await t.test("readMemory requests binary and falls back to JSON", async () => {
    const r = await client.readMemory("$0400", "4");
    assert.equal(r.success, true);
    assert.equal(typeof r.data, "string");
    // Ensure the mock recorded Accept header with octet-stream
    const accept = String(mock.state.lastRequest.headers["accept"] || "");
    assert.ok(accept.includes("application/octet-stream"));
  });

  await t.test("writeMemory uses POST for >128 bytes", async () => {
    const big = Buffer.alloc(200, 0x42); // 'B'
    const hex = `$${big.toString("hex").toUpperCase()}`;
    const res = await client.writeMemory("$C100", hex);
    assert.equal(res.success, true);
    assert.equal(mock.state.lastWrite.address, 0xC100);
    assert.equal(mock.state.lastWrite.bytes.length, 200);
  });
});

test("renderGreetingScreen uses batched writes when the facade supports them", async () => {
  const client = new C64Client("http://127.0.0.1:65535");
  const writeMemoryCalls = [];
  const writeMemoryBlocksCalls = [];
  let readMemoryCalls = 0;

  client.facadePromise = Promise.resolve({
    type: "c64u",
    async readMemory() {
      readMemoryCalls += 1;
      return Uint8Array.of(0);
    },
    async writeMemory(address, bytes) {
      writeMemoryCalls.push({ address, length: bytes.length });
    },
    async writeMemoryBlocks(blocks) {
      writeMemoryBlocksCalls.push(blocks.map(({ address, bytes }) => ({ address, length: bytes.length })));
    },
  });

  const result = await client.renderGreetingScreen({ message: "HELLO TEST" });

  assert.equal(result.success, true);
  assert.equal(writeMemoryCalls.length, 0);
  assert.equal(writeMemoryBlocksCalls.length, 1);
  assert.equal(writeMemoryBlocksCalls[0].length, 8);
  assert.equal(readMemoryCalls, 1);
});

test("renderGreetingScreen reuses the cached DD00 value across repeated renders", async () => {
  const client = new C64Client("http://127.0.0.1:65535");
  let readMemoryCalls = 0;

  client.facadePromise = Promise.resolve({
    type: "c64u",
    async readMemory() {
      readMemoryCalls += 1;
      return Uint8Array.of(0);
    },
    async writeMemory() {},
    async writeMemoryBlocks() {},
  });

  const first = await client.renderGreetingScreen({ message: "HELLO ONCE" });
  const second = await client.renderGreetingScreen({ message: "HELLO TWICE" });

  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.equal(readMemoryCalls, 1);
});

test("renderGreetingScreen coalesces contiguous C64U register writes", async () => {
  const mock = await startMockC64Server();

  try {
    const client = new C64Client(mock.baseUrl);
    const result = await client.renderGreetingScreen({ message: "HELLO MOCK" });

    assert.equal(result.success, true);
    assert.equal(mock.state.writeLog.length, 7);
    const mergedRegisters = mock.state.writeLog.find((entry) => entry.address === 0xD020);
    assert.ok(mergedRegisters);
    assert.equal(mergedRegisters.bytes.length, 2);
  } finally {
    await mock.close();
  }
});

test("C64Client against real C64", async (t) => {
  if (target !== "real") {
    t.skip("real target disabled");
    return;
  }
  if (platform !== "c64u") {
    t.skip("C64Client real-hardware integration is only exercised on c64u");
    return;
  }

  const baseUrl = injectedBaseUrl ?? "http://c64u";
  const client = new C64Client(baseUrl);

  await t.test("reset real C64", async () => {
    const response = await client.reset();
    assert.equal(response.success, true, `Reset failed: ${JSON.stringify(response.details)}`);
  });

  await t.test("upload program to real C64", async () => {
    const program = '10 PRINT "MCP!"\n20 END';
    const response = await client.uploadAndRunBasic(program);
    assert.equal(response.success, true, `Upload failed: ${JSON.stringify(response.details)}`);
  });

  await t.test("read screen from real C64", async () => {
    const screen = await client.readScreen();
    assert.equal(typeof screen, "string");
    assert.ok(screen.length > 0, "Screen buffer empty");
  });

  // TODO(chris): Re-enable once the real hardware exposes consistent RAM reads at $C000
  // await t.test("write message to real high RAM and read back", async () => {
  //   const message = "MCP SCREEN TEST";
  //   const length = message.length.toString(10);

  //   const before = await client.readMemory(SAFE_RAM_BASE, length);
  //   assert.equal(before.success, true, `Pre-read failed: ${JSON.stringify(before.details)}`);
  //   const previousHex = before.data ?? null;

  //   try {
  //     const { write, hex } = await writeMessageAt(client, SAFE_RAM_BASE, message);
  //     assert.equal(write.success, true, `Write failed: ${JSON.stringify(write.details)}`);

  //     const readBack = await client.readMemory(SAFE_RAM_BASE, length);
  //     assert.equal(readBack.success, true, `Read-back failed: ${JSON.stringify(readBack.details)}`);
  //     assert.equal(readBack.data, hex);
  //   } finally {
  //     if (previousHex) {
  //       await client.writeMemory(SAFE_RAM_BASE, previousHex);
  //     }
  //   }
  // });

  await t.test("reboot real C64", async () => {
    const response = await client.reboot();
    assert.equal(response.success, true, `Reboot failed: ${JSON.stringify(response.details)}`);
  });
});

test("C64Client backend selection and switching", async (t) => {
  await t.test("single c64u config exposes only c64u", async () => {
    const mock = await startMockC64Server();
    t.after(async () => {
      await mock.close();
    });

    await withConfigScenario(
      {
        envConfig: { c64u: { baseUrl: mock.baseUrl } },
        repoConfig: null,
        homeConfig: null,
      },
      async () => {
        const client = new C64Client("http://unused.local", { forceC64uFacade: false });

        assert.equal(await client.getActiveBackendType(), "c64u");
        assert.equal(await client.getBackendType(), "c64u");
        assert.deepEqual(client.getAvailableBackends(), ["c64u"]);

        const info = await client.info();
        assert.ok(info && typeof info === "object");
        await assert.rejects(() => client.viceCheckpointList(), /VICE-specific operation requested/);
      },
    );
  });

  await t.test("single vice config exposes only vice", async () => {
    const vice = await startViceMockServer({ host: "127.0.0.1", port: 0 });
    t.after(async () => {
      await vice.stop();
    });

    await withConfigScenario(
      {
        envConfig: { vice: { host: "127.0.0.1", port: vice.port } },
        repoConfig: null,
        homeConfig: null,
      },
      async () => {
        const client = new C64Client("http://unused.local", { forceC64uFacade: false });

        assert.equal(await client.getActiveBackendType(), "vice");
        assert.equal(await client.getBackendType(), "vice");
        assert.deepEqual(client.getAvailableBackends().sort(), ["c64u", "vice"]);

        const info = await client.info();
        assert.equal(info?.emulator, "vice");
        assert.equal(info?.port, vice.port);

        client.switchBackend("c64u");
        assert.equal(await client.getActiveBackendType(), "c64u");

        client.switchBackend("vice");
        assert.equal(await client.getActiveBackendType(), "vice");
      },
    );
  });

  await t.test("both configured initialises both facades and switchBackend swaps the active facade", async () => {
    const c64u = await startMockC64Server();
    const vice = await startViceMockServer({ host: "127.0.0.1", port: 0 });
    t.after(async () => {
      await Promise.all([c64u.close(), vice.stop()]);
    });

    await withConfigScenario(
      {
        repoConfig: { c64u: { baseUrl: c64u.baseUrl }, vice: { host: "127.0.0.1", port: vice.port } },
        homeConfig: null,
        mode: "vice",
      },
      async () => {
        const client = new C64Client("http://unused.local", { forceC64uFacade: false });

        assert.equal(await client.getActiveBackendType(), "vice");
        assert.deepEqual(client.getAvailableBackends().sort(), ["c64u", "vice"]);

        const warmResults = await client.prewarmBackends();
        assert.equal(warmResults.c64u, true);
        assert.equal(warmResults.vice, true);

        const viceFrames = await client.captureFrames({ count: 1 });
        assert.equal(viceFrames.backend, "vice");
        assert.equal(viceFrames.frames.length, 1);

        const streamLogBefore = c64u.state.streamActionLog.length;
        // No audio stream exists on VICE, so this takes the microphone path. It may fail without an audio backend.
        const viceRecording = await client.recordAndAnalyzeAudio({ durationSeconds: 0.5 }).then(
          (value) => value,
          (error) => error,
        );
        assert.equal(c64u.state.streamActionLog.length, streamLogBefore, "VICE analysis must not start a C64U stream");
        if (viceRecording instanceof Error) {
          assert.match(viceRecording.message, /Audio backend not available/);
        } else {
          assert.equal(viceRecording.analysis.source, "microphone");
        }

        const viceInfo = await client.info();
        assert.equal(viceInfo?.emulator, "vice");
        assert.equal((await client.version())?.emulator, "vice");
        assert.equal(await client.getBackendType(), "vice");

        client.switchBackend("c64u");
        assert.equal(await client.getActiveBackendType(), "c64u");
        assert.equal(await client.getBackendType(), "c64u");

        const c64uInfo = await client.info();
        assert.ok(c64uInfo && typeof c64uInfo === "object");
        assert.equal(c64u.state.lastRequest?.method, "GET");
        assert.match(c64u.state.lastRequest?.url ?? "", /\/v1\/info$/);

        client.switchBackend("vice");
        assert.equal(await client.getActiveBackendType(), "vice");
        assert.equal(await client.getBackendType(), "vice");
        assert.equal((await client.info())?.emulator, "vice");
      },
    );
  });

  await t.test("HARD01-016 a pinned facade keeps write/read on the original backend across a mid-flight switchBackend", async () => {
    const c64u = await startMockC64Server();
    const vice = await startViceMockServer({ host: "127.0.0.1", port: 0 });
    t.after(async () => {
      await Promise.all([c64u.close(), vice.stop()]);
    });

    await withConfigScenario(
      {
        repoConfig: { c64u: { baseUrl: c64u.baseUrl }, vice: { host: "127.0.0.1", port: vice.port } },
        homeConfig: null,
        mode: "vice",
      },
      async () => {
        const client = new C64Client("http://unused.local", { forceC64uFacade: false });
        assert.equal(await client.getActiveBackendType(), "vice");

        const pinnedFacade = await client.pinFacade();

        // A concurrent select_backend call must not affect steps already
        // holding a pinned facade snapshot.
        client.switchBackend("c64u");
        assert.equal(await client.getActiveBackendType(), "c64u");

        const writeResult = await client.writeMemory("$C000", "$AA", pinnedFacade);
        assert.equal(writeResult.success, true);

        const readResult = await client.readMemory("$C000", "1", pinnedFacade);
        assert.equal(readResult.success, true);
        assert.equal(readResult.data, "$AA");

        // The c64u mock must never have seen any of the pinned operations.
        assert.ok(!c64u.state.lastRequest);

        // A fresh, unpinned call now correctly targets the switched-to backend.
        const c64uInfo = await client.info();
        assert.ok(c64uInfo && typeof c64uInfo === "object");
        assert.match(c64u.state.lastRequest?.url ?? "", /\/v1\/info$/);
      },
    );
  });

  await t.test("vice backend stays lazy until a vice-routed request needs it", async () => {
    const c64u = await startMockC64Server();
    const vice = await startViceMockServer({ host: "127.0.0.1", port: 0 });
    t.after(async () => {
      await Promise.all([c64u.close(), vice.stop()]);
    });

    await withConfigScenario(
      {
        repoConfig: { c64u: { baseUrl: c64u.baseUrl }, vice: { host: "127.0.0.1", port: vice.port } },
        homeConfig: null,
        mode: "c64u",
      },
      async () => {
        const originalPing = ViceBackend.prototype.ping;
        const originalReadMemory = ViceBackend.prototype.readMemory;
        const originalInfo = ViceBackend.prototype.info;
        let vicePingCalls = 0;
        let viceReadCalls = 0;
        let viceInfoCalls = 0;

        ViceBackend.prototype.ping = async function patchedPing(...args) {
          vicePingCalls += 1;
          return await originalPing.apply(this, args);
        };
        ViceBackend.prototype.readMemory = async function patchedReadMemory(...args) {
          viceReadCalls += 1;
          return await originalReadMemory.apply(this, args);
        };
        ViceBackend.prototype.info = async function patchedInfo(...args) {
          viceInfoCalls += 1;
          return await originalInfo.apply(this, args);
        };

        try {
          const client = new C64Client("http://unused.local", { forceC64uFacade: false });

          assert.equal(await client.getActiveBackendType(), "c64u");
          assert.deepEqual(client.getAvailableBackends().sort(), ["c64u", "vice"]);
          assert.equal(vicePingCalls, 0);
          assert.equal(viceReadCalls, 0);
          assert.equal(viceInfoCalls, 0);

          client.switchBackend("vice");
          const info = await client.info();

          assert.equal(info?.emulator, "vice");
          assert.equal(vicePingCalls, 0);
          assert.equal(viceReadCalls, 0);
          assert.equal(viceInfoCalls, 1);
        } finally {
          ViceBackend.prototype.ping = originalPing;
          ViceBackend.prototype.readMemory = originalReadMemory;
          ViceBackend.prototype.info = originalInfo;
        }
      },
    );
  });

  await t.test("switchBackend throws for an unconfigured backend", async () => {
    const mock = await startMockC64Server();
    t.after(async () => {
      await mock.close();
    });

    await withConfigScenario(
      {
        envConfig: { c64u: { baseUrl: mock.baseUrl } },
        repoConfig: null,
        homeConfig: null,
      },
      async () => {
        const client = new C64Client("http://unused.local", { forceC64uFacade: false });
        await client.getActiveBackendType();

        assert.throws(() => client.switchBackend("vice"), /not configured/);
      },
    );
  });
});
