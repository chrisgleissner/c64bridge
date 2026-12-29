import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import { audioModule } from "../src/tools/audio.js";
import { compileSidSourceToPrg } from "sidsource/compiler";
import { parseSidSource } from "sidsource/sidsource";

function createLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

function buildSidSourceDoc() {
  return {
    sidsource: 1.7,
    title: "Test Song",
    tempo: 110,
    mode: "PAL",
    length_bars: 2,
    voices: [
      {
        id: 1,
        name: "Lead",
        waveform: "triangle",
        adsr: [2, 2, 10, 3],
        pulse_width: 2048,
        patterns: {
          main: {
            type: "arpeggio",
            notes: ["C4", "E4", "G4"],
          },
        },
      },
    ],
    timeline: [
      {
        section: "A",
        bars: 2,
        layers: {
          v1: "main",
        },
      },
    ],
  };
}

test("music_generate reports a seeded score and plays its compiled PRG", async () => {
  const played = [];
  const ctx = {
    client: { runPrg: async (prg) => { played.push(prg); return { success: true }; } },
    logger: createLogger(),
  };
  const result = await audioModule.invoke("music_generate", { includeScore: true }, ctx);
  assert.equal(result.isError, undefined);
  assert.equal(result.metadata.style, "chiptune");
  assert.equal(result.metadata.tempo, 130);
  assert.equal(result.metadata.speed, 1);
  assert.equal(result.metadata.bars, 32);
  assert.equal(result.metadata.key, "C minor");
  assert.deepEqual(result.metadata.progression, ["i", "iv", "VII", "III"]);
  assert.ok(Number.isInteger(result.metadata.seed));
  assert.equal(played.length, 1);
  const expected = compileSidSourceToPrg(parseSidSource(result.metadata.sidsource), { loop: false });
  assert.deepEqual(played[0], expected.prg);
  assert.equal(result.metadata.prgSize, expected.prg.length);
});

test("music_generate returns a failure when the backend cannot start the PRG", async () => {
  const ctx = {
    client: { runPrg: async () => ({ success: false, details: { message: "offline" } }) },
    logger: createLogger(),
  };
  const result = await audioModule.invoke("music_generate", {}, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "execution");
  assert.equal(result.metadata.error.details.message, "offline");
});

test("music_generate reads the clock and launches on the same pinned backend", async () => {
  const first = { type: "vice" };
  const next = { type: "c64u" };
  let active = first;
  const touched = [];
  const client = {
    pinFacade: async () => active,
    readMemoryRaw: async (address, length, facade) => {
      assert.equal(address, 0x02a6);
      assert.equal(length, 1);
      touched.push(facade);
      active = next;
      return Uint8Array.of(0);
    },
    runPrg: async (_prg, facade) => { touched.push(facade); return { success: true }; },
  };
  const result = await audioModule.invoke("music_generate", {}, { client, logger: createLogger() });
  assert.equal(result.isError, undefined);
  assert.equal(result.metadata.system, "NTSC");
  assert.deepEqual(touched, [first, first]);
});

test("music_compile_and_play compiles SIDSOURCE to PRG and runs on C64", async () => {
  let runPrgCalls = 0;
  let sidAttachmentCalls = 0;

  const ctx = {
    client: {
      runPrg: async (prg) => {
        runPrgCalls += 1;
        assert.ok(prg instanceof Uint8Array || Buffer.isBuffer(prg));
        return { success: true, details: { bytes: prg.length } };
      },
      sidplayAttachment: async () => {
        sidAttachmentCalls += 1;
        return { success: true };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: buildSidSourceDoc() },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.ranOnC64, true);
  assert.equal(result.metadata.format, "prg");
  assert.equal(runPrgCalls, 1);
  assert.equal(sidAttachmentCalls, 0);
});

test("music_compile_and_play can emit SID and use attachment playback", async () => {
  let sidAttachmentCalls = 0;

  const ctx = {
    client: {
      runPrg: async () => {
        throw new Error("runPrg should not be called for SID output");
      },
      sidplayAttachment: async (sidBuffer) => {
        sidAttachmentCalls += 1;
        assert.ok(Buffer.isBuffer(sidBuffer));
        return { success: true, details: { bytes: sidBuffer.length } };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: buildSidSourceDoc(), output: "sid" },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.format, "sid");
  assert.equal(result.metadata.ranOnC64, true);
  assert.equal(sidAttachmentCalls, 1);
});

test("sidplay_file delegates to C64 client and returns metadata", async () => {
  const calls = [];
  const ctx = {
    client: {
      sidplayFile: async (path, songnr) => {
        calls.push({ path, songnr });
        return { success: true, details: { path, songnr } };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "sidplay_file",
    { path: "/music/song.sid", songnr: 1 },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { path: "/music/song.sid", songnr: 1 });
  assert.equal(result.metadata.path, "/music/song.sid");
  assert.equal(result.metadata.songnr, 1);
});

test("modplay_file delegates to C64 client", async () => {
  const calls = [];
  const ctx = {
    client: {
      modplayFile: async (path) => {
        calls.push(path);
        return { success: true, details: { path } };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "modplay_file",
    { path: "/music/song.mod" },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(calls.length, 1);
  assert.equal(calls[0], "/music/song.mod");
  assert.equal(result.metadata.path, "/music/song.mod");
});

test("music_compile_and_play handles C64 firmware failure for PRG", async () => {
  const ctx = {
    client: {
      runPrg: async () => {
        return { success: false, details: { error: "firmware error" } };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: buildSidSourceDoc() },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("music_compile_and_play handles C64 firmware failure for SID", async () => {
  const ctx = {
    client: {
      sidplayAttachment: async () => {
        return { success: false, details: { error: "firmware error" } };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: buildSidSourceDoc(), output: "sid" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("music_compile_and_play wraps unexpected errors", async () => {
  const ctx = {
    client: {
      runPrg: async () => { throw new Error("unexpected boom"); },
    },
    logger: createLogger(),
  };
  const result = await audioModule.invoke("music_compile_and_play", { sidsource: buildSidSourceDoc() }, ctx);
  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("unexpected boom"));
});

test("music_compile_and_play validates sidsource input", async () => {
  const ctx = {
    client: {
      runPrg: async () => ({ success: true }),
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: null },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("sidsource or cpg"));
});

test("music_compile_and_play respects dryRun flag", async () => {
  let runPrgCalled = false;
  const ctx = {
    client: {
      runPrg: async () => {
        runPrgCalled = true;
        return { success: true };
      },
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke(
    "music_compile_and_play",
    { sidsource: buildSidSourceDoc(), dryRun: true },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.ranOnC64, false);
  assert.equal(result.metadata.dryRun, true);
  assert.equal(runPrgCalled, false);
});

// --- Additional coverage for audio tools ---

test("sid_volume clamps and normalizes address", async () => {
  const ctx = {
    client: {
      sidSetVolume: async () => ({ success: true, details: { address: 0xD418 } }),
    },
    logger: createLogger(),
  };
  const res = await audioModule.invoke("sid_volume", { volume: 12.9 }, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.appliedVolume, 12);
  assert.equal(res.metadata.address, "$D418");
});

test("sid_volume reports firmware failure", async () => {
  const ctx = { client: { sidSetVolume: async () => ({ success: false, details: { reason: "denied" } }) }, logger: createLogger() };
  const res = await audioModule.invoke("sid_volume", { volume: 10 }, ctx);
  assert.equal(res.isError, true);
});

test("sid_volume wraps unexpected errors", async () => {
  const ctx = { client: { sidSetVolume: async () => { throw "bad"; } }, logger: createLogger() };
  const res = await audioModule.invoke("sid_volume", { volume: 5 }, ctx);
  assert.equal(res.isError, true);
});

test("sid_reset soft and hard", async () => {
  let hard = 0; let soft = 0;
  const ctx = {
    client: {
      sidReset: async (isHard) => { isHard ? hard++ : soft++; return { success: true }; },
    },
    logger: createLogger(),
  };
  const softRes = await audioModule.invoke("sid_reset", {}, ctx);
  const hardRes = await audioModule.invoke("sid_reset", { hard: true }, ctx);
  assert.equal(softRes.isError, undefined);
  assert.equal(hardRes.isError, undefined);
  assert.equal(soft, 1);
  assert.equal(hard, 1);
});

test("sid_reset reports firmware failure and unexpected errors", async () => {
  const failure = await audioModule.invoke("sid_reset", { hard: true }, {
    client: { sidReset: async () => ({ success: false, details: "denied" }) },
    logger: createLogger(),
  });
  assert.equal(failure.isError, true);

  const unexpected = await audioModule.invoke("sid_reset", {}, {
    client: { sidReset: async () => { throw new Error("boom"); } },
    logger: createLogger(),
  });
  assert.equal(unexpected.isError, true);
});

test("sid_note_on passes parameters and returns metadata", async () => {
  const calls = [];
  const ctx = {
    client: {
      sidNoteOn: async (p) => { calls.push(p); return { success: true }; },
    },
    logger: createLogger(),
  };
  const res = await audioModule.invoke("sid_note_on", { voice: 2, note: "A4", waveform: "tri", pulseWidth: 1000, attack: 2, decay: 3, sustain: 4, release: 5 }, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(res.metadata.voice, 2);
  assert.equal(res.metadata.waveform, "tri");
});

test("sid_note_on surfaces firmware failure", async () => {
  const ctx = { client: { sidNoteOn: async () => ({ success: false, details: { e: 1 } }) }, logger: createLogger() };
  const res = await audioModule.invoke("sid_note_on", { voice: 1, frequencyHz: 440 }, ctx);
  assert.equal(res.isError, true);
});

test("sid_note_on uses default PAL reminder when system is omitted", async () => {
  const res = await audioModule.invoke("sid_note_on", {
    voice: 1,
    note: "C4",
  }, {
    client: { sidNoteOn: async () => ({ success: true, details: { address: "d400" } }) },
    logger: createLogger(),
  });

  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.system, "PAL");
  assert.ok(String(res.content[0].text).includes("Using PAL timing"));
});

test("sid_note_off and silence_all", async () => {
  const ctx = {
    client: {
      sidNoteOff: async () => ({ success: true }),
      sidSilenceAll: async () => ({ success: true }),
    },
    logger: createLogger(),
  };
  const off = await audioModule.invoke("sid_note_off", { voice: 1 }, ctx);
  const silence = await audioModule.invoke("sid_silence_all", {}, ctx);
  assert.equal(off.isError, undefined);
  assert.equal(silence.isError, undefined);
});

test("sid_note_off reports firmware failure", async () => {
  const res = await audioModule.invoke("sid_note_off", { voice: 2 }, {
    client: { sidNoteOff: async () => ({ success: false, details: "busy" }) },
    logger: createLogger(),
  });

  assert.equal(res.isError, true);
});

test("sid_note_off wraps unexpected errors", async () => {
  const res = await audioModule.invoke("sid_note_off", { voice: 2 }, {
    client: { sidNoteOff: async () => { throw new Error("note off boom"); } },
    logger: createLogger(),
  });

  assert.equal(res.isError, true);
  assert.ok(String(res.content[0].text).includes("note off boom"));
});

test("sid_silence_all verify reports silence metrics", async () => {
  const ctx = {
    client: {
      sidSilenceAll: async () => ({ success: true, details: { address: 0xd400 } }),
      recordAndAnalyzeAudio: async ({ durationSeconds }) => ({
        analysis: {
          durationSeconds,
          global_metrics: {
            average_rms: 0.01,
            max_rms: 0.015,
          },
        },
      }),
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke("sid_silence_all", { verify: true }, ctx);

  assert.equal(result.isError, undefined);
  assert.ok(result.metadata);
  assert.equal(result.metadata.verify, true);
  assert.ok(result.metadata.verification);
  assert.equal(result.metadata.verification.silent, true);
  assert.ok(result.metadata.verification.maxRms <= 0.02);
});

test("sid_silence_all verify fails when residual audio remains", async () => {
  const ctx = {
    client: {
      sidSilenceAll: async () => ({ success: true }),
      recordAndAnalyzeAudio: async () => ({
        analysis: {
          durationSeconds: 1.5,
          global_metrics: {
            average_rms: 0.03,
            max_rms: 0.05,
          },
        },
      }),
    },
    logger: createLogger(),
  };

  const result = await audioModule.invoke("sid_silence_all", { verify: true }, ctx);

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("residual audio"));
});

test("sid_silence_all verify fails when analyzer omits RMS metrics", async () => {
  const result = await audioModule.invoke("sid_silence_all", { verify: true }, {
    client: {
      sidSilenceAll: async () => ({ success: true }),
      recordAndAnalyzeAudio: async () => ({
        analysis: {
          durationSeconds: 1.5,
          global_metrics: {},
        },
      }),
    },
    logger: createLogger(),
  });

  assert.equal(result.isError, true);
  assert.ok(String(result.content[0].text).includes("RMS metrics"));
});

test("sid_silence_all surfaces firmware failure before verification", async () => {
  const result = await audioModule.invoke("sid_silence_all", { verify: true }, {
    client: {
      sidSilenceAll: async () => ({ success: false }),
    },
    logger: createLogger(),
  });

  assert.equal(result.isError, true);
  assert.ok(String(result.content[0].text).includes("silencing SID"));
});

test("sidplay_file and modplay_file surface execution failures", async () => {
  const sidResult = await audioModule.invoke("sidplay_file", { path: "/music/bad.sid" }, {
    client: {
      sidplayFile: async () => ({ success: false, details: "offline" }),
    },
    logger: createLogger(),
  });
  assert.equal(sidResult.isError, true);

  const modResult = await audioModule.invoke("modplay_file", { path: "/music/bad.mod" }, {
    client: {
      modplayFile: async () => { throw new Error("mod boom"); },
    },
    logger: createLogger(),
  });
  assert.equal(modResult.isError, true);
});

test("sidplay_file wraps unexpected failures and modplay_file surfaces firmware failures", async () => {
  const sidResult = await audioModule.invoke("sidplay_file", { path: "/music/crash.sid" }, {
    client: {
      sidplayFile: async () => { throw new Error("sid crash"); },
    },
    logger: createLogger(),
  });
  assert.equal(sidResult.isError, true);
  assert.ok(String(sidResult.content[0].text).includes("sid crash"));

  const modResult = await audioModule.invoke("modplay_file", { path: "/music/fail.mod" }, {
    client: {
      modplayFile: async () => ({ success: false }),
    },
    logger: createLogger(),
  });
  assert.equal(modResult.isError, true);
  assert.ok(String(modResult.content[0].text).includes("MOD playback"));
});

test("analyze_audio records for any request wording and without a request (SOUND-9)", async () => {
  for (const args of [{ request: "analyze" }, { request: "measure the pitch" }, {}]) {
    let calls = 0;
    const res = await audioModule.invoke("analyze_audio", args, {
      client: { recordAndAnalyzeAudio: async () => { calls += 1; return { analysis: { durationSeconds: 3, voices: [{ id: 0, detected_notes: [{ note: "A4", frequency: 440 }], average_deviation: 1 }], global_metrics: { average_rms: 0.1, max_rms: 0.2 } } }; } },
      logger: createLogger(),
    });
    assert.equal(res.isError, undefined);
    assert.equal(calls, 1, JSON.stringify(args));
    assert.equal(res.metadata.analyzed, true);
    assert.ok(res.content[0].text.includes("mixed SID output"), res.content[0].text);
    assert.ok(res.content[0].text.includes("Mix: 1 note(s)"), res.content[0].text);
    assert.ok(!/3 voice/.test(res.content[0].text));
  }
});

test("analyze_audio wraps backend errors when keywords present", async () => {
  const res = await audioModule.invoke("analyze_audio", { request: "please check if the music sounds right" }, { client: {} });
  assert.equal(res.isError, true);
});

test("analyze_audio reports missing analysis and moderate pitch drift feedback", async () => {
  const missing = await audioModule.invoke("analyze_audio", { request: "please check if the music sounds right" }, {
    client: {
      recordAndAnalyzeAudio: async () => ({}),
    },
    logger: createLogger(),
  });
  assert.equal(missing.isError, undefined);
  assert.ok(String(missing.content[0].text).includes("no musical content"));

  const moderate = await audioModule.invoke("analyze_audio", { request: "does the music sound right?" }, {
    client: {
      recordAndAnalyzeAudio: async () => ({
        analysis: {
          durationSeconds: 2,
          voices: [{ id: 1, detected_notes: [{ note: "A4", frequency: 440 }], average_deviation: 30 }],
          global_metrics: {
            average_pitch_deviation: 30,
            detected_bpm: 128,
          },
        },
      }),
    },
    logger: createLogger(),
  });
  assert.equal(moderate.isError, undefined);
  assert.ok(String(moderate.content[0].text).includes("Detected tempo: 128 BPM"));
  assert.ok(String(moderate.content[0].text).includes("some pitch variation"));
});

test("record_and_analyze_audio returns error when backend missing", async () => {
  const res = await audioModule.invoke("record_and_analyze_audio", { durationSeconds: 0.5 }, { client: {} });
  assert.equal(res.isError, true);
});

test("record_and_analyze_audio validates schema-level errors", async () => {
  const res = await audioModule.invoke("record_and_analyze_audio", { durationSeconds: 0.1 }, { client: {} });
  assert.equal(res.isError, true);
  assert.ok(String(res.content[0].text).length > 0);
});

test("music_generate rejects the arguments of the removed composer 1", async () => {
  const res = await audioModule.invoke("music_generate", { root: "C4", pattern: "0,4,7", steps: 1, tempoMs: 50, waveform: "pulse" }, { client: {} });
  assert.equal(res.isError, true);
});

test("music_compile_and_play accepts cpg text input on dry run", async () => {
  const sidsourceText = `
sidsource: 1.7
title: Test Song
tempo: 110
mode: PAL
length_bars: 1
voices:
  - id: 1
    name: Lead
    waveform: triangle
    adsr: [2, 2, 10, 3]
    pulse_width: 2048
    patterns:
      main:
        type: arpeggio
        notes: [C4, E4, G4]
timeline:
  - section: A
    bars: 1
    layers:
      v1: main
`;
  const result = await audioModule.invoke("music_compile_and_play", {
    cpg: sidsourceText,
    dryRun: true,
  }, {
    client: {},
    logger: createLogger(),
  });

  assert.equal(result.isError, undefined);
  assert.equal(result.metadata.dryRun, true);
  assert.equal(result.metadata.ranOnC64, false);
});

test("music_compile_and_play rejects empty sidsource strings", async () => {
  const result = await audioModule.invoke("music_compile_and_play", {
    sidsource: "   ",
    dryRun: true,
  }, {
    client: {},
    logger: createLogger(),
  });

  assert.equal(result.isError, true);
  assert.ok(String(result.content[0].text).includes("must not be empty"));
});

test("record_and_analyze_audio analyzes through the client instead of the host microphone", async () => {
  const calls = [];
  const res = await audioModule.invoke(
    "record_and_analyze_audio",
    { durationSeconds: 1.5 },
    {
      client: {
        recordAndAnalyzeAudio: async (options) => {
          calls.push(options);
          return {
            sidsource: 1,
            analysis: {
              source: "ultimate-stream",
              durationSeconds: 1.5,
              voices: [],
              global_metrics: { average_rms: 0.1, max_rms: 0.12 },
            },
          };
        },
      },
      logger: createLogger(),
    },
  );

  assert.equal(res.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].durationSeconds, 1.5);
  assert.equal(res.metadata.globalMetrics.max_rms, 0.12);
});

test("sid_note_on rejects notes above the SID frequency range, and music_generate keeps a high root playable", async () => {
  const calls = [];
  const ctx = {
    client: {
      sidNoteOn: async (payload) => { calls.push(payload); return { success: true }; },
      sidSetVolume: async () => ({ success: true }),
      sidNoteOff: async () => ({ success: true }),
    },
    logger: createLogger(),
  };
  const noteOn = await audioModule.invoke("sid_note_on", { voice: 1, note: "B7" }, ctx);
  assert.equal(noteOn.isError, true);
  assert.equal(noteOn.metadata?.error?.kind, "validation");
  assert.equal(noteOn.metadata?.error?.path, "$.note");

  assert.equal(calls.length, 0);

  // The composer uses only the pitch class of the root, so a root of C7 composes a piece inside the PAL range.
  const played = [];
  const generated = await audioModule.invoke("music_generate", { root: "C7", system: "PAL", includeScore: true }, {
    client: { runPrg: async (prg) => { played.push(prg); return { success: true }; } }, logger: createLogger(),
  });
  assert.equal(generated.isError, undefined, JSON.stringify(generated.content));
  assert.match(generated.metadata.key, /^C /);
  assert.ok(generated.metadata.timeline.every(({ note }) => Number(note.replace(/\D*(-?\d+)$/, "$1")) <= 7));
  assert.equal(played.length, 1);
});

test("music_compile_and_play shows compiler warnings and BASIC free memory", async () => {
  const notes = ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5", "D5", "E5", "F5", "G5", "A5", "B5", "C6", "D6"];
  // The compiler stores a repeated bar once, so 300 different bars of 32 eighth notes on three voices make a PRG that ends past $A000.
  const bars = 300;
  const patterns = (id) => Object.fromEntries(Array.from({ length: bars }, (_, bar) => [`P${bar}`, {
    length: 0.125, groove: Array.from({ length: 32 }, (_, i) => notes[(i * (id + 2) + bar * (id + 1) + (i >> 2) * bar) % 16]),
  }]));
  const sidsource = {
    sidsource: 1.7,
    tempo: 120,
    voices: [1, 2, 3].map((id) => ({ id, waveform: "triangle", patterns: patterns(id) })),
    timeline: Array.from({ length: bars }, (_, bar) => ({ bars: 1, layers: { v1: `P${bar}`, v2: `P${bar}`, v3: `P${bar}` } })),
  };
  const result = await audioModule.invoke("music_compile_and_play", { sidsource, output: "prg", dryRun: true }, { client: {}, logger: createLogger() });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.match(result.content[0].text, /Warning: The PRG ends at \$[0-9A-F]+, past BASIC's memory/);
  assert.equal(result.structuredContent?.data?.basicFreeBytes, 0);
  assert.equal(result.structuredContent?.data?.warnings?.filter((warning) => /^The PRG ends at /.test(warning)).length, 1);
});

test("record_analyze descriptions state host microphone use on non-C64U backends", async () => {
  const { soundModuleGroup } = await import("../src/tools/registry/sound.js");
  const text = JSON.stringify(soundModuleGroup.describeTools().find((t) => t.name === "c64_sound").inputSchema);
  assert.ok(text.includes("host microphone on other backends"));
  const tool = audioModule.describeTools().find((t) => t.name === "record_and_analyze_audio");
  assert.ok(/host default input device \(microphone\)/.test(tool.description));
});

test("music_generate returns a style resource and omits the score by default", async () => {
  const ctx = { client: { runPrg: async () => ({ success: true }) }, logger: createLogger() };
  const result = await audioModule.invoke("music_generate", { style: "ambient" }, ctx);
  assert.equal(result.isError, undefined);
  assert.equal(result.metadata.styleExampleUri, "c64://sound/examples/ambient_filter");
  assert.equal(result.metadata.sidsource, undefined);
  assert.equal(result.metadata.timeline, undefined);
});
