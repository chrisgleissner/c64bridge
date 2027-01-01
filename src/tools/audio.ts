import { SIDSOURCE_EXAMPLES_URI } from "sidsource/examples";
import { DEFAULT_MUSIC_SEED, MUSIC_STYLES, type MusicStyle } from "sidsource/generate";
import { composeScore } from "../sidsourceComposer.js";
import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { compileSidSourceToPrg, compileSidSourceToSid, planSidSourceSidExport, type CompileResult } from "sidsource/compiler";
import { midiToHz, noteNameToMidi, parseSidSource, type ParsedSidSource } from "sidsource/sidsource";
import {
  analyzePcm, noAudioMeasurement, NOISE_GATE_RMS, readExpectedSidSource, recordAndAnalyzeAudio, type PitchFinding, type TempoFinding,
} from "../audio/record_and_analyze_audio.js";
import { cancelledResult, defineToolModule, type JsonSchema, type ToolExecutionContext } from "./types.js";
import {
  booleanSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
} from "./schema.js";
import { jsonResult, textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  ToolUnsupportedPlatformError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";

import { sidsourceSetupWarnings, validateViceSidSourceMap } from "../sidsourcePlaybackConfig.js";
import { getPlatformStatus } from "../platform.js";
import { readPcmFile } from "sidsource/pcm";
import { hostSidSourceFileReader, hostSidSourceReadOptions, hostSidSourceReadOptionsFor } from "../sidsourceHost.js";
import { refuseInputAsOutput, resolveHostPath } from "../hostPaths.js";
import { refuseExistingFiles, storeArtifact } from "./hostOutput.js";
import type { StreamOptions } from "../streamLink.js";
import { soundStreamProperties, streamArgument } from "./streamArgs.js";

export const NOTE_PATTERN = /^([A-Ga-g])([#b]?)(-?\d+)$/;

const DEFAULT_SILENCE_VERIFY_DURATION_SECONDS = 1.5;
const DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD = 0.02;
const DEFAULT_SILENCE_VERIFY_WAIT_MS = 150;
type AudioClient = ToolExecutionContext["client"];
type PinnedFacade = Awaited<ReturnType<AudioClient["pinFacade"]>>;
const generatedPlaybacks = new WeakMap<AudioClient, { facade?: PinnedFacade; started: Promise<unknown> }>();

/** Detach a generated score before another tool takes over the machine or SID. */
export async function cancelGeneratedSidPlayback(client: AudioClient): Promise<void> {
  const playback = generatedPlaybacks.get(client);
  if (!playback) {
    await client.stopManagedSidSourcePlayback?.();
    return;
  }
  await playback.started.catch(() => {});
  if (generatedPlaybacks.get(client) !== playback) return;
  await client.stopSidSourcePlayback?.(playback.facade);
  if (generatedPlaybacks.get(client) === playback) generatedPlaybacks.delete(client);
}

export async function startCompiledSidSource(
  client: AudioClient, document: ParsedSidSource, compiled: CompileResult, backend: string,
  options: { configure?: boolean; sid?: Uint8Array; facade?: PinnedFacade } = {},
) {
  if (backend === "vice") validateViceSidSourceMap(document);
  // The Ultimate firmware reads a version 5 header as version 4 and maps the SIDs wrongly.
  if (options.sid?.[5] === 5) {
    throw new ToolValidationError("The Ultimate cannot play a SID file of version 5, which this score needs. Play it with output: prg, or write the file with dryRun: true.", { path: "$.output" });
  }
  if (typeof client.playSidSource === "function") return client.playSidSource(document, compiled, options);
  // Lightweight clients used by callers for a plain one-SID playback.
  if (options.configure) throw new ToolExecutionError("This client does not support SIDSOURCE configuration");
  return options.sid ? client.sidplayAttachment(options.sid) : client.runPrg(compiled.prg, options.facade);
}

/** Whether song `song` of a score (from 0) starts again after its last bar; `loop` is the option of the compiler. */
export function sidsourceLoops(document: ParsedSidSource, song = 0, loop = true): boolean {
  return loop && (document.songs ? document.songs[song]?.loop !== false : !document.end);
}

export function playbackSetupWarnings(document: ParsedSidSource, backend: string, configured?: boolean): string[] {
  return [
    ...(configured && backend !== "vice" ? [] : sidsourceSetupWarnings(document, backend)),
    ...(document.samples?.fast || document.samples?.oscillator
      ? ["This player keeps the CPU while it plays: BASIC does not return, and stopping it (op silence_all or another program) resets the machine. Samples with method volume leave BASIC running."]
      : []),
  ];
}

function toRecord(details: unknown): Record<string, unknown> | undefined {
  if (details && typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return undefined;
}

function normaliseFailure(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return { value: details };
}

function normaliseAddress(value: unknown, fallback: string): string {
  if (typeof value === "number") {
    return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  if (typeof value === "string" && value.length > 0) {
    return value.startsWith("$") ? value : `$${value.toUpperCase()}`;
  }
  return fallback;
}

const sidVolumeArgsSchema = objectSchema({
  description: "Set the SID master volume (0-15).",
  properties: {
    volume: numberSchema({
      description: "Writes all of $D418.",
      minimum: 0,
      maximum: 15,
    }),
    filterMode: optionalSchema(numberSchema({
      description: "$D418 bits 4-7: low/band/high-pass, voice 3 off.",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
  },
  required: ["volume"],
  additionalProperties: false,
});

const sidResetArgsSchema = objectSchema({
  description: "Reset or silence the SID chip.",
  properties: {
    hard: booleanSchema({
      description: "Full register scrub.",
      default: false,
    }),
  },
  additionalProperties: false,
});

const sidNoteOnArgsSchema = objectSchema({
  description: "Parameters for starting a SID note on a specific voice.",
  properties: {
    voice: numberSchema({
      description: "SID voice (note_on: 1-3).",
      integer: true,
      minimum: 1,
      maximum: 3,
      default: 1,
    }),
    note: optionalSchema(stringSchema({
      description: "Note such as C#5; overrides frequencyHz.",
      pattern: NOTE_PATTERN,
    })),
    frequencyHz: optionalSchema(numberSchema({
      description: "Explicit frequency in Hz. Used when note is omitted.",
      minimum: 1,
    })),
    system: optionalSchema(stringSchema({
      description: "Default: the machine's.",
      enum: ["PAL", "NTSC"],
    })),
    waveform: stringSchema({
      description: "SID waveform to enable.",
      enum: ["pulse", "saw", "tri", "noise"],
      default: "pulse",
    }),
    pulseWidth: numberSchema({
      description: "For the pulse waveform.",
      integer: true,
      minimum: 0,
      maximum: 0x0fff,
      default: 0x0800,
    }),
    attack: numberSchema({
      integer: true,
      minimum: 0,
      maximum: 15,
      default: 1,
    }),
    decay: numberSchema({
      integer: true,
      minimum: 0,
      maximum: 15,
      default: 1,
    }),
    sustain: numberSchema({
      integer: true,
      minimum: 0,
      maximum: 15,
      default: 15,
    }),
    release: numberSchema({
      integer: true,
      minimum: 0,
      maximum: 15,
      default: 3,
    }),
  },
  additionalProperties: false,
});

const sidNoteOffArgsSchema = objectSchema({
  description: "Parameters for releasing a SID voice.",
  properties: {
    voice: numberSchema({
      description: "SID voice to release (1-3).",
      integer: true,
      minimum: 1,
      maximum: 3,
    }),
  },
  required: ["voice"],
  additionalProperties: false,
});

const sidSilenceArgsSchema = objectSchema({
  description: "Silence all SID voices with an optional verification capture.",
  properties: {
    verify: optionalSchema(booleanSchema({
      description: "Check that the output is quiet.",
      default: false,
    }), false),
  },
  additionalProperties: false,
});

const sidFileSchema = stringSchema({
  description: "File path on the Ultimate.",
  minLength: 1,
});

const sidplayFileArgsSchema = objectSchema({
  description: "Parameters for playing a SID file that already resides on the Ultimate filesystem.",
  properties: {
    path: sidFileSchema,
    songnr: optionalSchema(numberSchema({
      description: "Subtune from 1; 0: start song.",
      integer: true,
      minimum: 0,
    })),
  },
  required: ["path"],
  additionalProperties: false,
});

const modplayFileArgsSchema = objectSchema({
  description: "Parameters for playing a MOD tracker module via the Ultimate SID player.",
  properties: {
    path: sidFileSchema,
  },
  required: ["path"],
  additionalProperties: false,
});

export const MUSIC_GENERATE_DESCRIPTION = "Compose and play a seeded SIDSOURCE PRG (replaces the program in memory).";

const musicGenerateArgsSchema = objectSchema({
  description: "Compose and play a seeded SIDSOURCE piece.",
  properties: {
    includeScore: optionalSchema(booleanSchema()),
    configure: optionalSchema(booleanSchema({ description: "Set up SID playback." })),
    root: stringSchema({ description: "Tonic and lead register.", pattern: NOTE_PATTERN, default: "C4" }),
    system: optionalSchema(stringSchema({ description: "PAL/NTSC timing. Defaults to the machine.", enum: ["PAL", "NTSC"] })),
    style: stringSchema({ description: "Arrangement style.", enum: Object.keys(MUSIC_STYLES), default: "chiptune" }),
    seed: numberSchema({ description: "Random seed (compose: 65).", integer: true, minimum: 0, maximum: 0xffffffff, default: DEFAULT_MUSIC_SEED }),
  },
  additionalProperties: false,
});

const sidsourceSourceSchema: Schema<string | Record<string, unknown>> = {
  jsonSchema: {
    description: "SIDSOURCE score: YAML/JSON text or object.",
    type: ["string", "object"],
  } satisfies JsonSchema,
  parse(value: unknown, path?: string) {
    const resolvedPath = path ?? "$";
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) {
        throw new ToolValidationError("SIDSOURCE string must not be empty", { path: resolvedPath });
      }
      return trimmed;
    }
    if (value && typeof value === "object") {
      return value as Record<string, unknown>;
    }
    throw new ToolValidationError("Expected SIDSOURCE string or object", { path: resolvedPath });
  },
};

const musicCompileArgsSchema = objectSchema({
  description: "Compile a SIDSOURCE composition and optionally play it immediately.",
  properties: {
    configure: optionalSchema(booleanSchema({ description: "Set up SID playback." })),
    sidsource: optionalSchema(sidsourceSourceSchema),
    cpg: optionalSchema(sidsourceSourceSchema),
    format: optionalSchema(stringSchema({
      description: "Raw text format.",
      enum: ["yaml", "json"],
    })),
    output: optionalSchema(stringSchema({
      description: "SID playback needs c64u or u2; SID export with dryRun works anywhere.",
      enum: ["prg", "sid"],
      default: "prg",
    }), "prg"),
    dryRun: optionalSchema(booleanSchema({
      description: "Skip playback; return only compilation metadata.",
      default: false,
    }), false),
    outputPath: optionalSchema(stringSchema({
      description: "Host PRG or SID file. Works with dryRun.",
      minLength: 1,
    })),
    overwrite: optionalSchema(booleanSchema({ description: "Replace an existing file.", default: false }), false),
  },
  additionalProperties: false,
});

/** Seconds that the Ultimate stream and the host microphone record at most; VICE takes MAX_VICE_SECONDS. */
const MAX_LIVE_SECONDS = 30;
const MAX_VICE_SECONDS = 120;

/** A long recording needs the backend that can make it; the other ones would be minutes of silence or lost packets. */
function assertRecordableDuration(seconds: number | undefined, ctx: ToolExecutionContext): void {
  if (seconds !== undefined && seconds > MAX_LIVE_SECONDS && (ctx.platform?.id ?? getPlatformStatus().id) !== "vice") {
    throw new ToolValidationError(`durationSeconds above ${MAX_LIVE_SECONDS} needs the vice backend.`, { path: "$.durationSeconds" });
  }
}

const recordAndAnalyzeArgsSchema = objectSchema({
  description: "Record audio and analyze SID playback. c64u: the Ultimate audio stream; vice: the sound VICE computes; u2: the host microphone.",
  properties: {
    durationSeconds: numberSchema({
      description: "Capture duration in seconds of the C64 (0.5 - 30; on vice up to 120).",
      minimum: 0.5,
      maximum: MAX_VICE_SECONDS,
    }),
    outputPath: optionalSchema(stringSchema({ description: "vice: keep the recording as this WAV file.", minLength: 1 })),
    overwrite: optionalSchema(booleanSchema({ description: "Replace an existing file.", default: false }), false),
    expectedSidSource: optionalSchema(sidsourceSourceSchema),
    ...soundStreamProperties,
  },
  required: ["durationSeconds"],
  additionalProperties: false,
});

const analyzeAudioArgsSchema = objectSchema({
  description: "Analyze recent SID playback when a verification-style request is detected.",
  properties: {
    wavPath: optionalSchema(stringSchema({ minLength: 1 })),
    request: optionalSchema(stringSchema({
      description: "\"Does it sound right\" adds a verdict.",
      minLength: 1,
    }), "analyze the SID output"),
    durationSeconds: optionalSchema(numberSchema({
      description: "Override capture duration in seconds (0.5 - 30; on vice up to 120).",
      minimum: 0.5,
      maximum: MAX_VICE_SECONDS,
    })),
    expectedSidSource: optionalSchema(sidsourceSourceSchema),
    ...soundStreamProperties,
  },
  additionalProperties: false,
});

/** Highest frequency the SID's 16-bit frequency register can produce (about 3848 Hz PAL, 3995 Hz NTSC). */
/**
 * The SID frequency tables differ for PAL and NTSC. When the caller gives no system, take the clock of the
 * System Mode on a C64U or Ultimate 64. Elsewhere read the KERNAL PAL/NTSC flag at $02A6 (1 = PAL, 0 = NTSC;
 * Mapping the Commodore 64), which is set at a reset only. Say where the value came from.
 */
export async function resolveSidSystem(
  ctx: ToolExecutionContext,
  given: "PAL" | "NTSC" | undefined,
  facade?: PinnedFacade,
): Promise<{ system: "PAL" | "NTSC"; source: string }> {
  if (given) return { system: given, source: "given" };
  const clock = await ctx.client.readClockSystem?.(facade);
  if (clock) return { system: clock.system, source: `System Mode ${clock.mode}` };
  try {
    const flag = (await ctx.client.readMemoryRaw(0x02a6, 1, facade))[0];
    if (flag === 0) return { system: "NTSC", source: "read from the machine ($02A6 = 0)" };
    if (flag === 1) return { system: "PAL", source: "read from the machine ($02A6 = 1)" };
  } catch {
    // Fall through to the default below.
  }
  return { system: "PAL", source: "default PAL; $02A6 could not be read" };
}

function maxSidFrequencyHz(system: "PAL" | "NTSC"): number {
  return (0xffff * (system === "PAL" ? 985_248 : 1_022_727)) / 16_777_216;
}

/** Reject a note or frequency the SID cannot play instead of letting playback clamp or skip it. */
function assertPlayableFrequency(hz: number, label: string, system: "PAL" | "NTSC", path: string): void {
  const max = maxSidFrequencyHz(system);
  if (hz > max + 0.5) {
    throw new ToolValidationError(`${label} (${hz.toFixed(1)} Hz) is above the SID's highest ${system} frequency of ${max.toFixed(1)} Hz`, { path });
  }
}

function noteHz(note: string): number {
  const midi = noteNameToMidi(note);
  return midi === undefined ? Number.NaN : midiToHz(midi);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

type AudioAnalyzer = (options: {
  durationSeconds: number;
  expectedSidSource?: string | Record<string, unknown>;
  signal?: AbortSignal;
  stream?: StreamOptions;
  saveWav?: (wav: Buffer) => Promise<string>;
}) => Promise<Awaited<ReturnType<typeof recordAndAnalyzeAudio>>>;

function resolveAnalyzer(ctx: ToolExecutionContext): AudioAnalyzer {
  const candidate = (ctx.client as { recordAndAnalyzeAudio?: unknown } | undefined)?.recordAndAnalyzeAudio;
  if (typeof candidate === "function") {
    return (options) => {
      ctx.signal?.throwIfAborted();
      return (candidate as AudioAnalyzer).call(ctx.client, { ...options, ...(ctx.signal ? { signal: ctx.signal } : {}) });
    };
  }
  return (options) => recordAndAnalyzeAudio({ ...options, ...(ctx.signal ? { signal: ctx.signal } : {}) });
}

function audioMeasurementError(ctx: ToolExecutionContext, error: unknown) {
  const verification = noAudioMeasurement(ctx.platform?.id ?? getPlatformStatus().id, error);
  const result = toolErrorResult(new ToolExecutionError(verification.message, {
    cause: error instanceof Error ? error : undefined,
  }));
  return { ...textResult(verification.message, { ...result.metadata, verification }), isError: true as const };
}

/**
 * Measure whether the SID is silent by capturing audio (the Ultimate audio
 * stream on C64U, VICE's own output, otherwise the host microphone). The SID's control registers
 * are write-only, so reading them back cannot show whether a voice sounds.
 */
export async function measureSidSilence(ctx: ToolExecutionContext): Promise<{ silent: boolean; averageRms: number; maxRms: number; threshold: number }> {
  if (DEFAULT_SILENCE_VERIFY_WAIT_MS > 0) {
    await sleep(DEFAULT_SILENCE_VERIFY_WAIT_MS);
  }
  const analysis = await resolveAnalyzer(ctx)({ durationSeconds: DEFAULT_SILENCE_VERIFY_DURATION_SECONDS });
  const { average, max } = extractRmsMetrics((analysis?.analysis?.global_metrics ?? {}) as Record<string, unknown>);
  if (average === null && max === null) {
    throw new ToolExecutionError("Audio analysis did not provide RMS metrics for silence verification");
  }
  const maxRms = max ?? average ?? 0;
  return {
    silent: maxRms <= DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD,
    averageRms: average ?? maxRms,
    maxRms,
    threshold: DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD,
  };
}

function extractRmsMetrics(globalMetrics: Record<string, unknown>): { average: number | null; max: number | null } {
  const average = typeof globalMetrics.average_rms === "number" ? globalMetrics.average_rms : null;
  const max = typeof globalMetrics.max_rms === "number" ? globalMetrics.max_rms : null;
  return { average, max };
}

function normaliseSidSourceInput(input?: string | Record<string, unknown>): string | Record<string, unknown> | undefined {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (input && typeof input === "object") {
    return input;
  }
  return undefined;
}

const VOICE_CHECK = 'To check one voice at a time, render the score with action "stems" and analyze each file.';
const NO_AUDIO = "No audio was detected, so there is no verdict on the music. Check that the SID is playing and the audio source is connected.";

/** The verdict sentence. It names a fault only when the recording shows one, and says so when it cannot decide. */
function pitchVerdict(pitch: PitchFinding | undefined, voices: any[], metrics: Record<string, unknown>): string {
  const others = pitch?.not_in_score?.length ? ` (${pitch.not_in_score.join(", ")})` : "";
  switch (pitch?.verdict) {
    case "silent":
      return NO_AUDIO;
    case "match":
      return "✓ The music sounds accurate with good pitch stability.";
    case "off_tune":
      return "⚠ The music has some pitch variation but is generally recognizable.";
    case "partly":
      return `⚠ Some measured pitches are not in the score${others}. Slides and percussion also cause this.`;
    case "other_notes":
      return `✗ The music shows significant pitch deviation: most measured pitches are not in the score${others}. Check SID programming or playback.`;
    case "undecided":
      if (pitch.reason?.startsWith("no sound")) return `N${pitch.reason.slice(1)}, so there is no verdict on the music. Record again, or use interface "ethernet".`;
      return `Sound is present, but there is no verdict on the pitch: ${pitch.reason}. This does not mean that the music is wrong. ${VOICE_CHECK}`;
  }
  // An analysis without a pitch finding: only the metrics are known.
  const deviation = metrics.average_pitch_deviation;
  const notesDetected = voices.some((voice: any) =>
    Array.isArray(voice?.detected_notes) && voice.detected_notes.some((n: any) => n?.note && n?.frequency));
  if (typeof deviation === "number" && Number.isFinite(deviation) && notesDetected) {
    return Math.abs(deviation) < 20 ? "✓ The music sounds accurate with good pitch stability."
      : Math.abs(deviation) < 50 ? "⚠ The music has some pitch variation but is generally recognizable."
        : "✗ The music shows significant pitch deviation - check SID programming or playback.";
  }
  const { average, max } = extractRmsMetrics(metrics);
  return (max ?? average ?? 0) >= NOISE_GATE_RMS
    ? `Sound is present, but no single pitch could be measured, so there is no verdict on the pitch. ${VOICE_CHECK}`
    : NO_AUDIO;
}

function tempoSentence(tempo: TempoFinding | undefined, detectedBpm: unknown): string | null {
  if (!tempo) return typeof detectedBpm === "number" ? `Detected tempo: ${Math.round(detectedBpm)} BPM` : null;
  const rate = tempo.notes_per_minute;
  if (tempo.bpm !== null && tempo.score_bpm) {
    const change = Math.round((tempo.bpm / tempo.score_bpm - 1) * 100);
    if (Math.abs(change) < 3) return `Tempo: ${Math.round(tempo.score_bpm)} BPM, as in the score`;
    return `Tempo: ${Math.round(tempo.bpm)} BPM, ${Math.abs(change)}% ${change > 0 ? "faster" : "slower"} than the score (${Math.round(tempo.score_bpm)} BPM)`;
  }
  if (rate === null) return tempo.score_bpm ? "Tempo: not measured; the note starts do not settle it" : null;
  const lengths = `${rate} BPM if they are quarter notes, ${Math.round(rate / 2)} if eighths, ${Math.round(rate / 4)} if sixteenths`;
  return `Note rate: ${rate} notes per minute (${lengths})${tempo.score_bpm ? "; the note starts do not settle the score's tempo" : "; pass expectedSidSource to check the tempo"}`;
}

function generateAudioFeedback(analysisResult: unknown, userRequest: string): string {
  try {
    const analysis = (analysisResult as Record<string, any> | undefined)?.analysis;
    if (!analysis) {
      return "Audio analysis completed but no musical content was detected. Ensure the C64 is playing audio.";
    }

    const voices = Array.isArray(analysis.voices) ? analysis.voices : [];
    const globalMetrics = (analysis.global_metrics ?? {}) as Record<string, unknown>;

    let feedback = `Audio analysis of the mixed SID output over ${Math.round((analysis.durationSeconds ?? 0) * 10) / 10}s (voices are not separated):\n\n`;

    voices.forEach((voice: any, index: number) => {
      const notes = Array.isArray(voice?.detected_notes) ? voice.detected_notes : [];
      const validNotes = analysis.pitch?.verdict === "undecided" ? [] : notes.filter((n: any) => n?.note && n?.frequency);
      const voiceId = voice?.id ?? index + 1;
      const label = voiceId === 0 ? "Mix" : `Voice ${voiceId}`;

      if (validNotes.length > 0) {
        const preview = validNotes.slice(0, 5).map((n: any) => `${n.note}(${Math.round(n.frequency)}Hz)`);
        const extra = validNotes.length > preview.length ? "..." : "";
        feedback += `${label}: ${validNotes.length} note(s) - ${preview.join(", ")}${extra}`;
        if (typeof voice?.average_deviation === "number") {
          feedback += ` [avg deviation: ${Math.round(voice.average_deviation * 10) / 10} cents]`;
        }
        feedback += "\n";
      } else {
        const total = voice?.notes_total;
        feedback += `${label}: No clear notes detected${typeof total === "number" ? ` (${notes.length} of ${total} uncertain notes listed)` : ""}\n`;
      }
    });

    if (typeof globalMetrics.average_pitch_deviation === "number") {
      feedback += `\nOverall pitch accuracy: ${Math.round(globalMetrics.average_pitch_deviation * 10) / 10} cents deviation`;
    }
    const tempo = tempoSentence(analysis.tempo, globalMetrics.detected_bpm);
    if (tempo) feedback += `\n${tempo}`;

    if (/(sound.*right|sound.*good|sound.*correct)/.test(userRequest.toLowerCase())) {
      feedback += `\n\n${pitchVerdict(analysis.pitch, voices, globalMetrics)}`;
    }

    return feedback;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Audio feedback generation failed: ${message}`;
  }
}

export const audioModule = defineToolModule({
  domain: "audio",
  summary: "SID composition, playback, and audio analysis workflows.",
  resources: [
    "c64://sound/sid/spec",
    "c64://sound/sidsource/quick",
    "c64://sound/sid/file-format",
  ],
  prompts: ["sid-music"],
  defaultTags: ["sid", "audio"],
  supportedPlatforms: ["c64u", "u2", "vice"] as const,
  workflowHints: [
    "Reach for SID helpers when the user talks about sound design, playback quality, or stuck notes.",
    "After changing playback state, suggest verify-by-ear steps such as analyze_audio so the user gets concrete feedback.",
  ],
  tools: [
    {
      name: "sid_volume",
      description: "Set the SID master volume register at $D418. See c64://sound/sid/spec.",
      summary: "Clamps the requested volume and writes it to the SID master volume register.",
      inputSchema: sidVolumeArgsSchema.jsonSchema,
      tags: ["sid", "control"],
      prerequisites: [],
      examples: [
        { name: "Set volume", description: "Volume 12", arguments: { volume: 12 } },
      ],
      workflowHints: [
        "Adjust volume when the user mentions level issues and remind them the valid range is 0-15.",
        "Offer to run analyze_audio if the listener still cannot confirm the change.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidVolumeArgsSchema.parse(args ?? {});
          const appliedVolume = Math.max(0, Math.min(15, Math.floor(parsed.volume)));
          ctx.logger.info("Setting SID master volume", {
            requested: parsed.volume,
            applied: appliedVolume,
          });

          const result = await ctx.client.sidSetVolume(parsed.volume, undefined, parsed.filterMode === undefined ? undefined : { filterMode: parsed.filterMode });
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while setting SID volume", {
              details: normaliseFailure(result.details),
            });
          }

          const detailRecord = toRecord(result.details) ?? {};
          const address = normaliseAddress(detailRecord.address, "$D418");

          const notice = typeof detailRecord.notice === "string" ? ` ${detailRecord.notice}` : "";
          return textResult(`SID master volume set to ${appliedVolume}.${notice}`, {
            success: true,
            requestedVolume: parsed.volume,
            appliedVolume,
            address,
            bytes: detailRecord.bytes ?? null,
            details: detailRecord,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "sid_reset",
      description: "Reset the SID chip either softly (silence) or with a full register scrub.",
      summary: "Invokes the Ultimate firmware to silence or fully reset SID registers.",
      inputSchema: sidResetArgsSchema.jsonSchema,
      tags: ["sid", "control"],
      prerequisites: [],
      examples: [
        { name: "Hard reset", description: "Full register scrub", arguments: { hard: true } },
      ],
      workflowHints: [
        "Use after glitches or hanging notes and tell the user whether you performed a soft or hard reset.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidResetArgsSchema.parse(args ?? {});
          ctx.logger.info("Resetting SID", { mode: parsed.hard ? "hard" : "soft" });

          await cancelGeneratedSidPlayback(ctx.client);
          const result = await ctx.client.sidReset(parsed.hard);
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while resetting SID", {
              details: normaliseFailure(result.details),
            });
          }

          const detailRecord = toRecord(result.details) ?? {};

          return textResult(`SID ${parsed.hard ? "hard" : "soft"} reset completed.`, {
            success: true,
            mode: parsed.hard ? "hard" : "soft",
            details: detailRecord,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "sid_note_on",
      description: "Trigger a SID voice with configurable waveform, pulse width, and ADSR envelope. See c64://sound/sid/spec.",
      summary: "Resolves note or frequency, clamps parameters, and writes the SID voice registers.",
      inputSchema: sidNoteOnArgsSchema.jsonSchema,
      tags: ["sid", "control", "music", "pal-ntsc"],
      prerequisites: ["sid_volume"],
      examples: [
        { name: "Note on", description: "Voice 1 C4 triangle", arguments: { voice: 1, note: "C4", waveform: "tri" } },
      ],
      workflowHints: [
        "Invoke when the user wants to audition a single voice; summarise waveform, ADSR, and pitch afterwards.",
        "Translate note descriptions into frequencies yourself if the request is ambiguous.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidNoteOnArgsSchema.parse(args ?? {});
          await cancelGeneratedSidPlayback(ctx.client);
          const voice = Math.max(1, Math.min(3, Math.floor(parsed.voice ?? 1))) as 1 | 2 | 3;
          const { system, source: systemSource } = await resolveSidSystem(ctx, parsed.system as "PAL" | "NTSC" | undefined);
          if (parsed.note) {
            assertPlayableFrequency(noteHz(parsed.note), parsed.note, system, "$.note");
          } else if (parsed.frequencyHz !== undefined) {
            assertPlayableFrequency(parsed.frequencyHz, `${parsed.frequencyHz} Hz`, system, "$.frequencyHz");
          }
          ctx.logger.info("Starting SID voice", {
            voice,
            note: parsed.note ?? null,
            frequencyHz: parsed.frequencyHz ?? null,
            waveform: parsed.waveform,
          });

          const result = await ctx.client.sidNoteOn({
            voice,
            note: parsed.note ?? undefined,
            frequencyHz: parsed.frequencyHz ?? undefined,
            system,
            waveform: (parsed.waveform ?? "pulse") as "pulse" | "saw" | "tri" | "noise",
            pulseWidth: parsed.pulseWidth,
            attack: parsed.attack,
            decay: parsed.decay,
            sustain: parsed.sustain,
            release: parsed.release,
          });
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while starting SID voice", {
              details: normaliseFailure(result.details),
            });
          }

          const detailRecord = toRecord(result.details) ?? {};
          const systemNote = `Using ${system} timing (${systemSource}).`;
          const volumeSet = detailRecord.volumeSet !== 15 ? ""
            : detailRecord.volumeBefore === "unknown"
              ? " Master volume was set to 15 and the filter modes to off, because $D418 is write-only and its value was not known."
              : " Master volume was set to 15 because it was muted.";

          return textResult(`Started SID voice ${voice}${parsed.note ? ` with note ${parsed.note.toUpperCase()}` : ""}.${volumeSet} ${systemNote}`, {
            success: true,
            voice,
            note: parsed.note ?? null,
            frequencyHz: parsed.frequencyHz ?? null,
            system,
            systemSource,
            ...(systemSource.includes("$02A6") ? { systemReminder: "$02A6 holds the KERNAL PAL/NTSC flag: 1 = PAL, 0 = NTSC" } : {}),
            waveform: parsed.waveform ?? "pulse",
            pulseWidth: parsed.pulseWidth,
            envelope: {
              attack: parsed.attack,
              decay: parsed.decay,
              sustain: parsed.sustain,
              release: parsed.release,
            },
            details: detailRecord,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "sid_note_off",
      description: "Release a SID voice by clearing its GATE bit.",
      summary: "Clears the GATE bit of the voice control register, keeping the waveform last sent by note_on so the release phase is heard.",
      inputSchema: sidNoteOffArgsSchema.jsonSchema,
      tags: ["sid", "control", "music"],
      prerequisites: ["sid_note_on"],
      examples: [
        { name: "Note off", description: "Release voice 1", arguments: { voice: 1 } },
      ],
      workflowHints: [
        "Stop individual voices after prior note_on calls and confirm which voice you released.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidNoteOffArgsSchema.parse(args ?? {});
          await cancelGeneratedSidPlayback(ctx.client);
          const voice = Math.max(1, Math.min(3, Math.floor(parsed.voice))) as 1 | 2 | 3;
          ctx.logger.info("Stopping SID voice", { voice });

          const result = await ctx.client.sidNoteOff(voice);
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while stopping SID voice", {
              details: normaliseFailure(result.details),
            });
          }

          const detailRecord = toRecord(result.details) ?? {};

          return textResult(`Released SID voice ${voice}.`, {
            success: true,
            voice,
            details: detailRecord,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "sid_silence_all",
      description: "Silence all SID voices by clearing control and envelope registers.",
      summary: "Performs a soft reset of SID voices, ensuring audio output stops.",
      inputSchema: sidSilenceArgsSchema.jsonSchema,
      tags: ["sid", "control"],
      prerequisites: [],
      examples: [
        { name: "Silence", description: "Stop all voices", arguments: {} },
      ],
      workflowHints: [
        "Run when the user asks to stop all audio or before switching to a new composition.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidSilenceArgsSchema.parse(args ?? {});
          const verify = Boolean(parsed.verify);

          ctx.logger.info("Silencing all SID voices", { verify });

          await cancelGeneratedSidPlayback(ctx.client);
          const result = await ctx.client.sidSilenceAll();
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while silencing SID", {
              details: normaliseFailure(result.details),
            });
          }

          const detailRecord = toRecord(result.details) ?? {};

          if (!verify) {
            return textResult("SID voices silenced.", {
              success: true,
              details: detailRecord,
              verify: false,
              verification: null,
            });
          }

          ctx.logger.info("Verifying SID silence via audio capture", {
            durationSeconds: DEFAULT_SILENCE_VERIFY_DURATION_SECONDS,
            waitBeforeCaptureMs: DEFAULT_SILENCE_VERIFY_WAIT_MS,
            rmsThreshold: DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD,
          });

          const analyzer = resolveAnalyzer(ctx);

          if (DEFAULT_SILENCE_VERIFY_WAIT_MS > 0) {
            await sleep(DEFAULT_SILENCE_VERIFY_WAIT_MS);
          }

          let analysis: Awaited<ReturnType<AudioAnalyzer>>;
          try {
            analysis = await analyzer({ durationSeconds: DEFAULT_SILENCE_VERIFY_DURATION_SECONDS });
          } catch (error) {
            if (ctx.signal?.aborted) return cancelledResult();
            const verification = noAudioMeasurement(ctx.platform?.id ?? getPlatformStatus().id, error);
            return textResult(`SID voices silenced. ${verification.message}`, {
              success: true,
              details: detailRecord,
              verify: true,
              verification,
            });
          }

          const globalMetrics = (analysis?.analysis?.global_metrics ?? {}) as Record<string, unknown>;
          const { average, max } = extractRmsMetrics(globalMetrics);

          if (average === null && max === null) {
            return audioMeasurementError(ctx, new Error("Audio analysis did not provide RMS metrics for silence verification"));
          }

          const averageRms = average ?? max ?? 0;
          const maxRms = max ?? average ?? 0;
          const silent = maxRms <= DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD;

          ctx.logger.info("Silence verification completed", {
            silent,
            averageRms,
            maxRms,
            threshold: DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD,
          });

          const verification = {
            silent,
            durationSeconds: analysis?.analysis?.durationSeconds ?? DEFAULT_SILENCE_VERIFY_DURATION_SECONDS,
            waitBeforeCaptureMs: DEFAULT_SILENCE_VERIFY_WAIT_MS,
            threshold: DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD,
            averageRms,
            maxRms,
            analysis,
          } as const;

          if (!silent) {
            throw new ToolExecutionError("SID silence verification detected residual audio above threshold", {
              details: verification,
            });
          }

          const message = `SID voices silenced. Verified silence (max RMS ${maxRms.toFixed(3)} <= ${DEFAULT_SILENCE_VERIFY_RMS_THRESHOLD.toFixed(3)}).`;

          return textResult(message, {
            success: true,
            details: detailRecord,
            verify: true,
            verification,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "sidplay_file",
      description: "Play a SID file stored on the Ultimate filesystem via the firmware player.",
      summary: "Instructs the SID player to load the given file and optional song number.",
      inputSchema: sidplayFileArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sid/spec"],
      tags: ["sid", "playback"],
      prerequisites: ["drives_list"],
      examples: [
        { name: "Play SID", description: "song 0", arguments: { path: "//USB0/tune.sid", songnr: 0 } },
      ],
      workflowHints: [
        "Use when the user references an existing SID file path; surface song numbers if the firmware reports them.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = sidplayFileArgsSchema.parse(args ?? {});
          await cancelGeneratedSidPlayback(ctx.client);
          ctx.logger.info("Playing SID file", { path: parsed.path, songnr: parsed.songnr ?? null });

          const result = await ctx.client.sidplayFile(parsed.path, parsed.songnr);
          if (result.success) clearViceSymbols(); // labels belong to one program
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while starting SID playback", {
              details: normaliseFailure(result.details),
            });
          }

          const details = toRecord(result.details) ?? {};
          return textResult(`SID file ${parsed.path} queued for playback.`, {
            success: true,
            path: parsed.path,
            songnr: parsed.songnr ?? null,
            details,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "modplay_file",
      description: "Play a MOD tracker module stored on the Ultimate filesystem.",
      summary: "Sends the module to the Ultimate SID player and starts playback.",
      inputSchema: modplayFileArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sid/spec"],
      tags: ["sid", "playback"],
      prerequisites: ["drives_list"],
      examples: [
        { name: "Play MOD", description: "module.mod", arguments: { path: "//USB0/module.mod" } },
      ],
      workflowHints: [
        "Trigger for MOD playback requests and confirm the module path is reachable on Ultimate storage.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = modplayFileArgsSchema.parse(args ?? {});
          await cancelGeneratedSidPlayback(ctx.client);
          ctx.logger.info("Playing MOD file", { path: parsed.path });

          const result = await ctx.client.modplayFile(parsed.path);
          if (result.success) clearViceSymbols(); // labels belong to one program
          if (!result.success) {
            throw new ToolExecutionError("C64 backend reported failure while starting MOD playback", {
              details: normaliseFailure(result.details),
            });
          }

          const details = toRecord(result.details) ?? {};
          return textResult(`MOD file ${parsed.path} queued for playback.`, {
            success: true,
            path: parsed.path,
            details,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "music_generate",
      description: MUSIC_GENERATE_DESCRIPTION,
      summary: "Plays a seeded three-voice composition as a PRG.",
      inputSchema: musicGenerateArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sidsource/quick"],
      relatedPrompts: ["sid-music"],
      tags: ["sid", "music", "generator", "pal-ntsc"],
      examples: [
        { name: "Chiptune", description: "An eight-bar piece", arguments: {} },
        { name: "Ambient in D", description: "A seeded ambient arrangement", arguments: { root: "D4", style: "ambient", seed: 9 } },
      ],
      async execute(args, ctx) {
        try {
          const parsed = musicGenerateArgsSchema.parse(args ?? {});
          const facade = await ctx.client.pinFacade?.();
          const { system, source: systemSource } = await resolveSidSystem(ctx, parsed.system as "PAL" | "NTSC" | undefined, facade);
          const style = parsed.style as MusicStyle;
          const { score, key, progression, tempo, bars, speed, leadTimeline } = composeScore({
            root: parsed.root, style, seed: parsed.seed, system,
          });
          for (const { note } of leadTimeline) assertPlayableFrequency(noteHz(note), note, system, "$.root");
          const sidsource = JSON.stringify(score);
          const document = parseSidSource(sidsource, hostSidSourceReadOptions);
          const compiled = compileSidSourceToPrg(document, { loop: false });
          const backend = facade?.type ?? ctx.platform?.id ?? getPlatformStatus().id;
          const warnings = [...compiled.warnings, ...playbackSetupWarnings(document, backend, parsed.configure)];
          await cancelGeneratedSidPlayback(ctx.client);
          const started = startCompiledSidSource(ctx.client, document, compiled, backend, { configure: parsed.configure, facade }).then((result) => {
            if (!result.success) throw new ToolExecutionError("C64 backend reported failure while running compiled PRG", {
              details: normaliseFailure(result.details),
            });
            clearViceSymbols();
          });
          const playback = { facade, started };
          generatedPlaybacks.set(ctx.client, playback);
          try {
            await started;
          } catch (error) {
            if (generatedPlaybacks.get(ctx.client) === playback) generatedPlaybacks.delete(ctx.client);
            throw error;
          }

          return textResult(`Playing ${bars} ${bars === 1 ? "bar" : "bars"} of ${style} in ${key} at ${tempo} BPM (${progression.join("–")}, seed ${parsed.seed}).`, {
            success: true,
            key, progression, tempo, style, seed: parsed.seed, bars, speed,
            styleExampleUri: `${SIDSOURCE_EXAMPLES_URI}/${{ ambient: "ambient_filter", chiptune: "chiptune_drive", funk: "funk_bass" }[style]}`,
            ...(parsed.includeScore ? { sidsource } : {}),
            root: parsed.root, system, systemSource,
            durationSeconds: compiled.totalFrames / compiled.framesPerSecond,
            ...(parsed.includeScore && leadTimeline.length ? { timeline: leadTimeline } : {}),
            prgSize: compiled.prg.length,
            ...(warnings.length ? { warnings } : {}),
          });
        } catch (error) {
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "music_compile_and_play",
      description: "Compile a SIDSOURCE composition to PRG or SID and optionally play it immediately.",
      summary: "Parses SIDSOURCE/CPG input, compiles to a PRG, and plays via PRG or SID attachment.",
      inputSchema: musicCompileArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sid/spec", "c64://sound/sidsource/quick", "c64://sound/sid/file-format"],
      relatedPrompts: ["sid-music"],
      tags: ["sid", "music", "compiler"],
      prerequisites: [],
      examples: [
        {
          name: "Compile PRG",
          description: "Play compiled PRG",
          arguments: {
            sidsource: "sidsource: 1.7\ntitle: Demo\ntempo: 120\nmode: PAL\nvoices:\n  - id: 1\n    waveform: triangle\n    patterns: { A: { groove: [C4, E4, G4, C5] } }\ntimeline:\n  - { bars: 2, layers: { v1: A } }\n",
            output: "prg",
            dryRun: false,
          },
        },
      ],
      workflowHints: [
        "Use when the user provides SIDSOURCE/CPG scores or asks for export to PRG/SID; share any generated download URIs in your response.",
        "Suggest analyze_audio afterwards if they want objective feedback on the compiled performance.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = musicCompileArgsSchema.parse(args ?? {});
          const source = normaliseSidSourceInput(parsed.sidsource) ?? normaliseSidSourceInput(parsed.cpg);
          if (!source) {
            throw new ToolValidationError("Provide sidsource or cpg source", { path: "$.sidsource" });
          }

          const outputFormat = parsed.output === "sid" ? "sid" : "prg";
          const platform = ctx.platform?.id ?? getPlatformStatus().id;
          if (outputFormat === "sid" && !parsed.dryRun && platform === "vice") {
            throw new ToolUnsupportedPlatformError("sidplay_attachment (use output: prg or dryRun: true on VICE)", platform, ["c64u", "u2"]);
          }

          ctx.logger.info("Compiling SIDSOURCE composition", {
            output: outputFormat,
            dryRun: parsed.dryRun,
          });

          const reads = new Set<string>();
          const score = parseSidSource(source, hostSidSourceReadOptionsFor(undefined, reads));
          if (!parsed.dryRun && platform === "vice") validateViceSidSourceMap(score);
          const { document, compiled, sid, warnings: compileWarnings } = compileSidSourceForPlayback(score, outputFormat);
          let outputFile: string | undefined;
          if (parsed.outputPath) {
            outputFile = resolveHostPath(parsed.outputPath, { purpose: "write" });
            refuseInputAsOutput([outputFile], reads, "$.outputPath");
            await storeArtifact(outputFile, sid ?? compiled.prg, parsed.overwrite === true);
          }

          let ranOnC64 = false;
          let runDetails: Record<string, unknown> | null = null;

          if (!parsed.dryRun) {
            await cancelGeneratedSidPlayback(ctx.client);
            const result = await startCompiledSidSource(ctx.client, document, compiled, platform, {
              configure: parsed.configure,
              sid,
            });
            if (!result.success) throw new ToolExecutionError("C64 backend reported failure while playing SIDSOURCE", {
              details: normaliseFailure(result.details),
            });
            clearViceSymbols();
            ranOnC64 = true;
            runDetails = toRecord(result.details) ?? null;
          }
          const warnings = [...compileWarnings, ...playbackSetupWarnings(document, platform, !parsed.dryRun && parsed.configure)];

          const durationSeconds = Math.round((compiled.totalFrames / compiled.framesPerSecond) * 10) / 10;
          const entry = `$${compiled.entryAddress.toString(16).toUpperCase().padStart(4, "0")}`;
          const message = `Compiled '${document.song.title}' to ${outputFormat.toUpperCase()}${parsed.dryRun ? " (dry run)" : ""}: ${compiled.prg.length} bytes, ${durationSeconds} s ${sidsourceLoops(document) ? "per loop" : "and plays once"} (${compiled.totalFrames} frames at ${Math.round(compiled.framesPerSecond * 100) / 100} Hz), PRG entry ${entry} (SYS ${compiled.entryAddress})${outputFile ? `, written to ${outputFile}` : ""}.`;
          const voiceSummaries = document.voices.map((voice) => ({
            id: voice.id,
            name: voice.name,
            waveform: voice.waveform,
            pulse_width: voice.pulse_width,
            adsr: voice.adsr,
          }));

          // Warnings (for example a PRG that leaves no room for BASIC) go into the text that clients show.
          const warningText = warnings.length > 0 ? `\nWarning: ${warnings.join("\nWarning: ")}` : "";
          return textResult(`${message}${warningText}`, {
            success: true,
            ranOnC64,
            dryRun: parsed.dryRun,
            format: outputFormat,
            prgSize: compiled.prg.length,
            ...(sid ? { sidSize: sid.length } : {}),
            ...(outputFile ? { outputPath: outputFile } : {}),
            totalFrames: compiled.totalFrames,
            framesPerSecond: compiled.framesPerSecond,
            durationSeconds,
            entryAddress: compiled.entryAddress,
            basicFreeBytes: compiled.basicFreeBytes,
            worstCaseCyclesPerCall: compiled.worstCaseCyclesPerCall,
            streamBytes: compiled.streamBytes,
            ...(compiled.arrangement ? { arrangement: compiled.arrangement, loopTo: compiled.loopTo, lint: compiled.lint } : {}),
            ...(document.samples && {
              sampleDefinitions: compiled.sampleDefinitions,
              sampleBytes: compiled.sampleBytes,
              bytesBelowD000: compiled.bytesBelowD000,
              digiCyclesPerCall: compiled.digiCyclesPerCall,
              digiWorstCaseCyclesPerNmi: compiled.digiWorstCaseCyclesPerNmi,
            }),
            warnings,
            song: document.song,
            voices: voiceSummaries,
            runDetails,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "record_and_analyze_audio",
      description: "Record audio and analyze SID playback. c64u: the Ultimate audio stream; vice: the sound VICE computes; u2: the host microphone.",
      summary: "Captures PCM data, extracts notes, tempo, and deviation metrics for SID verification workflows.",
      inputSchema: recordAndAnalyzeArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sid/spec", "c64://sound/sid/file-format"],
      relatedPrompts: ["sid-music"],
      tags: ["sid", "analysis"],
      prerequisites: [],
      examples: [
        { name: "Analyze 3s", description: "Quick capture", arguments: { durationSeconds: 3 } },
      ],
      workflowHints: [
        "Recommend after playback when the user wants tuning confirmation; mention capture duration in your summary.",
        "If the user sounded uncertain about audio quality, run this proactively for objective metrics.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = recordAndAnalyzeArgsSchema.parse(args ?? {});
          if (ctx.signal?.aborted) return cancelledResult();
          ctx.logger.info("Recording audio for analysis", { durationSeconds: parsed.durationSeconds });

          const expectedSidSource = normaliseSidSourceInput(parsed.expectedSidSource);
          readExpectedSidSource(expectedSidSource); // before anything is recorded
          assertRecordableDuration(parsed.durationSeconds, ctx);
          let saveWav: ((wav: Buffer) => Promise<string>) | undefined;
          if (parsed.outputPath !== undefined) {
            const target = resolveHostPath(parsed.outputPath, { purpose: "write" });
            refuseExistingFiles([target], parsed.overwrite === true, "$.overwrite");
            saveWav = async (wav) => (await storeArtifact(target, wav, parsed.overwrite === true)).outputPath;
          }
          const analyzer = resolveAnalyzer(ctx);
          const result = await analyzer({
            durationSeconds: parsed.durationSeconds,
            expectedSidSource,
            ...streamArgument(parsed),
            ...(saveWav ? { saveWav } : {}),
          });

          return jsonResult(result, {
            success: true,
            durationSeconds: result.analysis?.durationSeconds ?? parsed.durationSeconds,
            voices: result.analysis?.voices ?? [],
            globalMetrics: result.analysis?.global_metrics ?? {},
          });
        } catch (error) {
          if (ctx.signal?.aborted) return cancelledResult("Audio recording was cancelled by the client.");
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          const executionError = new ToolExecutionError(
            error instanceof Error ? error.message : String(error),
            { cause: error instanceof Error ? error : undefined },
          );
          return toolErrorResult(executionError);
        }
      },
    },
    {
      name: "analyze_audio",
      description: "Record a short clip (default 3 s) of the SID output and return the detected notes, pitch deviation, tempo and level.",
      summary: "Records a short clip and returns musical feedback; requests such as 'does it sound right' add a verdict.",
      inputSchema: analyzeAudioArgsSchema.jsonSchema,
      relatedResources: ["c64://sound/sid/spec", "c64://sound/sid/file-format"],
      relatedPrompts: ["sid-music"],
      tags: ["sid", "analysis"],
      prerequisites: [],
      examples: [
        { name: "Check music", description: "Verify by ear", arguments: { request: "does the music sound right?" } },
      ],
      workflowHints: [
        "Invoke when the user asks to check or verify the music so you can return measured results.",
        "Translate the analysis into concrete next steps like ADSR or tempo tweaks in your response.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = analyzeAudioArgsSchema.parse(args ?? {});
          if (ctx.signal?.aborted) return cancelledResult();
          const request = parsed.request ?? "analyze the SID output";
          const duration = parsed.durationSeconds ?? 3;
          ctx.logger.info("Auto-analyzing SID audio", { durationSeconds: duration });

          let analysis: Awaited<ReturnType<AudioAnalyzer>>;
          const expected = normaliseSidSourceInput(parsed.expectedSidSource);
          readExpectedSidSource(expected);
          const stream = streamArgument(parsed);
          if (!parsed.wavPath) assertRecordableDuration(parsed.durationSeconds, ctx);
          if (parsed.wavPath) {
            const { data, rate } = readPcmFile(parsed.wavPath, undefined, hostSidSourceFileReader);
            if (!data.length) throw new ToolValidationError("WAV contains no audio frames");
            const limit = Math.max(1, Math.floor((parsed.durationSeconds ?? 120) * rate));
            analysis = await analyzePcm(Float32Array.from(data.subarray(0, limit)), rate, "wav", expected, undefined, ctx.signal);
          } else {
            try {
              analysis = await resolveAnalyzer(ctx)({ durationSeconds: duration, expectedSidSource: expected, ...stream });
            } catch (error) {
              if (ctx.signal?.aborted) return cancelledResult("Audio recording was cancelled by the client.");
              if (error instanceof ToolValidationError) throw error;
              return audioMeasurementError(ctx, error);
            }
          }
          const metrics = analysis?.analysis?.global_metrics;
          const { average, max } = extractRmsMetrics(metrics ?? {});
          const hasMusicalMeasurement = Number.isFinite(metrics?.average_pitch_deviation)
            || Number.isFinite(metrics?.detected_bpm)
            || analysis?.analysis?.voices?.some((voice) => voice.detected_notes.some((note) => Number.isFinite(note.frequency)));
          if (average === null && max === null && !hasMusicalMeasurement) {
            const verification = noAudioMeasurement(ctx.platform?.id ?? getPlatformStatus().id,
              "Audio analysis found no musical content or RMS measurements.");
            return textResult(verification.message, { analyzed: false, request, verification });
          }

          const feedback = generateAudioFeedback(analysis, request);
          return textResult(feedback, {
            analyzed: true,
            request,
            durationSeconds: analysis.analysis?.durationSeconds ?? duration,
            analysis,
          });
        } catch (error) {
          if (ctx.signal?.aborted) return cancelledResult("Audio recording was cancelled by the client.");
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          const executionError = new ToolExecutionError(
            error instanceof Error ? error.message : String(error),
            { cause: error instanceof Error ? error : undefined },
          );
          return toolErrorResult(executionError);
        }
      },
    },
  ],
});

export function compileSidSourceForPlayback(document: ParsedSidSource, format: "prg" | "sid") {
  const plan = format === "sid" ? planSidSourceSidExport(document) : undefined;
  const score = plan?.doc ?? document;
  const compiled = compileSidSourceToPrg(score);
  const sid = plan ? compileSidSourceToSid(score, compiled.prg, { plan, startSong: compiled.startSong }).sid : undefined;
  const warnings = [...compiled.warnings, ...(plan?.notes ?? []).map(({ code, message }) => `${code}: ${message}`)];
  return { document: score, compiled, sid, warnings };
}
