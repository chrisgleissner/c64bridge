import type { StreamOptions } from "../streamLink.js";
import { parseSidSource, midiToHz, noteNameToMidi } from "sidsource/sidsource";
import { arrangeSidSource } from "sidsource/compiler";
import { hostSidSourceReadOptionsFor } from "../sidsourceHost.js";
import { ToolValidationError } from "../tools/errors.js";
import { VICE_RECORDING_RATE } from "../vice/soundRecording.js";
import { isBeatingCluster, isHarmonicSeries, semitoneBeatSeconds } from "./singlePitch.js";
import { detectOnsets, matchSpeed, noteRate } from "./tempo.js";

// Minimal ambient types for dynamic imports
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = any;

/** RMS below which a window counts as silent. */
export const NOISE_GATE_RMS = 0.01;
/** Windows a pitch must last to count as a held note instead of a slide or a note change. */
const HELD_WINDOWS = 3;
/** Share of the sounding time that needs a single pitch before the recording gets a pitch verdict. */
const MIN_MEASURED_SHARE = 0.5;
/** A measured pitch this far (cents) from every pitch of the score is another note. */
const OTHER_NOTE_CENTS = 50;

export interface RecordAndAnalyzeParams {
  durationSeconds: number;
  expectedSidSource?: unknown;
  signal?: AbortSignal;
  /** Interface and options of the stream of the Ultimate; the host microphone ignores them. */
  stream?: StreamOptions;
  /** VICE only: keeps the recording as a WAV file and returns its path. */
  saveWav?: (wav: Buffer) => Promise<string>;
}

export interface DetectedNote {
  note: string | null;
  frequency: number | null;
  duration_ms: number;
  deviation_cents?: number;
  uncertain?: boolean;
}

export interface VoiceAnalysis {
  /** 0 = the mixed SID output: the analysis does not separate the three voices. */
  id: number;
  /** What the notes were measured from. */
  source?: string;
  detected_notes: DetectedNote[];
  /** The number of notes found, when detected_notes has only the first of them. */
  notes_total?: number;
  average_deviation: number | null;
}

/** What the recording says about the pitches. */
export interface PitchFinding {
  /**
   * silent: nothing above the noise gate. match: the held notes are in tune. off_tune: 20 to 50 cents off.
   * other_notes: most held notes are not pitches of the score. partly: some are not. undecided: see `reason`.
   */
  verdict: "silent" | "match" | "off_tune" | "partly" | "other_notes" | "undecided";
  reason?: string;
  /** Share (0 to 1) of the sounding time in which one single pitch could be measured. */
  measured_share: number;
  /** Measured notes that are not pitches of the score. */
  not_in_score?: string[];
}

export interface TempoFinding {
  /** Tempo of the recording; null without a score, because the audio does not show which note length is one beat. */
  bpm: number | null;
  score_bpm?: number;
  /** Usual rate of note starts. */
  notes_per_minute: number | null;
}

export interface AnalysisResult {
  sidsource: number;
  analysis: {
    source: "microphone" | "ultimate-stream" | "vice" | "wav";
    durationSeconds: number;
    voices: VoiceAnalysis[];
    pitch?: PitchFinding;
    tempo?: TempoFinding;
    global_metrics: {
      average_pitch_deviation: number | null;
      detected_bpm: number | null;
      average_rms: number | null;
      max_rms: number | null;
    };
  };
  /** How the sound came from the Ultimate (interface, format and, over Wi-Fi, what was lost) or where VICE's was kept. */
  capture?: {
    interface?: "ethernet" | "wifi";
    streamFormat?: string;
    packetsLost?: number;
    filledMs?: number;
    /** Sound at the end that did not come. */
    missingMs?: number;
    outputPath?: string;
    warnings?: readonly string[];
    [key: string]: unknown;
  };
}

export function noAudioMeasurement(backend: string, error?: unknown) {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  const microphoneUnavailable = !detail || detail.startsWith("Audio backend not available");
  const reason = microphoneUnavailable
    ? "the host microphone is unavailable because naudiodon (PortAudio) is not installed."
    : `host microphone capture did not provide a measurement: ${detail}`;
  // VICE records itself: its errors say what to do, and no microphone is involved.
  const message = backend === "u2" || (backend === "vice" && microphoneUnavailable)
    ? `No measurement: the ${backend} backend has no audio stream (only c64u streams audio), and ${reason}`
    : `No measurement: ${detail || reason}`;
  return { measured: false, message } as const;
}

export function normalizeAudioDuration(durationSeconds: number): number {
  const duration = Number(durationSeconds);
  if (!Number.isFinite(duration)) {
    throw new Error("durationSeconds must be a number");
  }
  return Math.max(0.5, Math.min(120, duration));
}

export async function recordAndAnalyzeAudio(params: RecordAndAnalyzeParams): Promise<AnalysisResult> {
  params.signal?.throwIfAborted();
  const duration = normalizeAudioDuration(params.durationSeconds);

  // Capture PCM from default microphone using naudiodon (PortAudio)
  const sampleRate = 44100;
  const channelCount = 1;

  let portAudio: AnyFn;
  try {
    // Use non-literal specifier to avoid TS resolution during tests when module isn't present
    const naModule = "naudiodon" as unknown as string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    portAudio = await import(naModule as any);
  } catch (e) {
    throw new Error(
      "Audio backend not available. Please install 'naudiodon' dependencies (PortAudio). No external CLI tools are required."
    );
  }
  params.signal?.throwIfAborted();

  const input = new portAudio.AudioIO({
    inOptions: {
      channelCount,
      sampleFormat: portAudio.SampleFormat16Bit,
      sampleRate,
      deviceId: -1,
      closeOnError: true,
    },
  });

  const chunks: Buffer[] = [];
  input.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });

  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (failure?: { error: unknown }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      try {
        if (typeof input.quit === "function") input.quit();
        else if (typeof input.stop === "function") input.stop();
      } catch {}
      if (failure) reject(failure.error);
      else resolve();
    };
    const onAbort = () => finish({ error: new DOMException("Audio recording was cancelled by the client", "AbortError") });
    params.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      input.start();
    } catch (err) {
      finish({ error: err });
      return;
    }
    // start() can synchronously dispatch an abort through a backend callback.
    // Do not arm a recording timer after that callback already closed the input.
    if (!settled) timer = setTimeout(() => finish(), Math.round(duration * 1000));
    if (params.signal?.aborted) onAbort();
  });

  const pcm16 = Buffer.concat(chunks);
  const float32 = convertInt16ToFloat32(pcm16);

  const analysis = await analyzePcm(float32, sampleRate, "microphone", params.expectedSidSource, undefined, params.signal);
  return analysis;
}

/**
 * Analyzes interleaved 16-bit stereo PCM captured from the Ultimate audio stream.
 *
 * The stream carries a large constant offset per channel even when silent
 * (for example left 26900, right 20000). The mean of each channel is removed
 * before analysis; otherwise the RMS measures the offset instead of the audio level.
 * Analyze channel energy separately, since a mono mix can cancel opposite-phase
 * audio and falsely verify silence. Pitch and level follow the louder channel in each window.
 */
export async function analyzeStereoStream(
  interleaved: Int16Array,
  sampleRate: number,
  expectedSidSource?: unknown,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  const [left, right] = stereoToCenteredChannels(interleaved);
  return analyzePcm(left, sampleRate, "ultimate-stream", expectedSidSource, right, signal);
}

/** Analyzes a recording that VICE made of itself. Each channel is one group of SIDs and has its own constant offset. */
export async function analyzeViceSound(
  samples: Int16Array,
  channels: number,
  expectedSidSource?: unknown,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  const interleaved = channels === 2 ? samples : Int16Array.from({ length: samples.length * 2 }, (_, i) => samples[i >> 1]!);
  const [left, right] = stereoToCenteredChannels(interleaved);
  return analyzePcm(left, VICE_RECORDING_RATE, "vice", expectedSidSource, channels === 2 ? right : undefined, signal);
}

function stereoToCenteredChannels(interleaved: Int16Array): [Float32Array, Float32Array] {
  const frames = Math.floor(interleaved.length / 2);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  if (frames === 0) {
    return [left, right];
  }
  let leftSum = 0;
  let rightSum = 0;
  for (let i = 0; i < frames; i += 1) {
    leftSum += interleaved[i * 2]!;
    rightSum += interleaved[i * 2 + 1]!;
  }
  const leftMean = leftSum / frames;
  const rightMean = rightSum / frames;
  for (let i = 0; i < frames; i += 1) {
    left[i] = (interleaved[i * 2]! - leftMean) / 32768;
    right[i] = (interleaved[i * 2 + 1]! - rightMean) / 32768;
  }
  return [left, right];
}

export function stereoToCenteredMono(interleaved: Int16Array): Float32Array {
  const [left, right] = stereoToCenteredChannels(interleaved);
  for (let i = 0; i < left.length; i += 1) left[i] = (left[i]! + right[i]!) / 2;
  return left;
}

function convertInt16ToFloat32(buf: Buffer): Float32Array {
  const len = Math.floor(buf.length / 2);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const v = buf.readInt16LE(i * 2);
    out[i] = v / 32768;
  }
  return out;
}

/** The most notes that an analysis without a verdict on the pitch lists. */
export const UNDECIDED_NOTES = 12;

/**
 * The reference score of an analysis. One that cannot be read is an error: a comparison that did not happen must not
 * end in a verdict.
 */
export function readExpectedSidSource(input: unknown): ReturnType<typeof parseSidSource> | undefined {
  if (!input) return undefined;
  try {
    return parseSidSource(input as any, hostSidSourceReadOptionsFor());
  } catch (error) {
    throw new ToolValidationError(
      `expectedSidSource cannot be read (it takes score text or an object, not a file path): ${error instanceof Error ? error.message : String(error)}`,
      { path: "$.expectedSidSource", cause: error },
    );
  }
}

export async function analyzePcm(
  signal: Float32Array,
  sampleRate: number,
  source: AnalysisResult["analysis"]["source"],
  expectedSidSource?: unknown,
  secondChannel?: Float32Array,
  abortSignal?: AbortSignal,
): Promise<AnalysisResult> {
  let Pitchfinder: AnyFn;
  let Meyda: AnyFn | null = null;
  try {
    Pitchfinder = (await import("pitchfinder")).default ?? (await import("pitchfinder"));
  } catch (e) {
    throw new Error("Missing dependency: pitchfinder");
  }
  try {
    // meyda exports default in recent versions
    const m = await import("meyda");
    Meyda = (m as any).default ?? m;
  } catch (e) {
    // Optional: fall back to manual RMS if meyda is unavailable in environment
    Meyda = null;
  }

  // A preview can be a short hit at a much lower rate than a live capture.
  const windowSize = source === "wav"
    ? 2 ** Math.floor(Math.log2(Math.max(2, Math.min(2048, Math.ceil(sampleRate / 8), signal.length))))
    : 2048;
  const hopSize = Math.max(1, windowSize / 4);
  const yin: AnyFn = Pitchfinder.YIN({ sampleRate });

  const frames: Array<{ t0: number; t1: number; freq: number | null; rms: number }> = [];

  // A 2048-sample window cannot resolve notes below about 100 Hz (YIN needs a few periods), so a frame
  // that finds no pitch is retried once with a 4096-sample window (down to about 50 Hz). Frames that fail
  // both windows (noise, silence-like content) skip the retry for the next few frames to bound the cost.
  const longWindow = windowSize * 2;
  let retryCooldown = 0;
  let frameCount = 0;
  for (let i = 0; i + windowSize <= signal.length; i += hopSize) {
    // The loop is synchronous CPU work: give the event loop and the abort signal a turn regularly.
    if (frameCount++ % 16 === 15) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      abortSignal?.throwIfAborted();
    }
    let win = signal.subarray(i, i + windowSize);
    let longSource = signal;
    let rms = computeRms(win, Meyda, sampleRate, windowSize);
    if (secondChannel) {
      const otherWin = secondChannel.subarray(i, i + windowSize);
      const otherRms = computeRms(otherWin, Meyda, sampleRate, windowSize);
      if (otherRms > rms) {
        rms = otherRms;
        win = otherWin;
        longSource = secondChannel;
      }
    }
    let freq: number | null = null;
    if (rms >= NOISE_GATE_RMS) {
      freq = detectPitch(yin, win, sampleRate);
      if (freq === null) {
        if (retryCooldown > 0) {
          retryCooldown -= 1;
        } else if (i + longWindow <= longSource.length) {
          freq = detectPitch(yin, longSource.subarray(i, i + longWindow), sampleRate);
          if (freq === null) retryCooldown = 7;
        }
      }
      // The detector reports the common period of a chord as a pitch that nobody plays.
      if (freq !== null && !isHarmonicSeries(longSource, i + windowSize / 4, sampleRate, freq)) freq = null;
    }
    frames.push({ t0: i / sampleRate, t1: (i + windowSize) / sampleRate, freq, rms });
  }

  const segments = groupSegments(frames);
  for (const seg of segments) {
    if (seg.freq === null) continue;
    const louder = secondChannel && channelEnergy(secondChannel, seg, sampleRate) > channelEnergy(signal, seg, sampleRate) ? secondChannel : signal;
    if (isBeatingCluster(louder, Math.round(seg.t0 * sampleRate), Math.min(signal.length, Math.round(seg.t1 * sampleRate)), sampleRate, seg.freq)) seg.freq = null;
  }
  const rmsValues = frames
    .map((f) => (Number.isFinite(f.rms) ? Math.max(0, Number(f.rms)) : 0))
    .filter((v) => Number.isFinite(v));
  if (source === "wav" && !rmsValues.length && signal.length) {
    rmsValues.push(Math.sqrt(signal.reduce((sum, x) => sum + x * x, 0) / signal.length));
  }
  const averageRmsRaw = rmsValues.length ? rmsValues.reduce((acc, v) => acc + v, 0) / rmsValues.length : 0;
  const maxRmsRaw = rmsValues.reduce((max, value) => Math.max(max, value), 0);
  const averageRms = rmsValues.length ? round(averageRmsRaw, 0.0001) : 0;
  const maxRms = rmsValues.length ? round(maxRmsRaw, 0.0001) : 0;

  // Map to detected notes with deviations
  const expected = readExpectedSidSource(expectedSidSource);

  const score = expected ? readScore(expected) : null;
  const analyzedVoiceSource = source === "wav" ? "host WAV" : "mixed SID output (the voices are not separated)";
  const centsOff = (hz: number) => {
    const semitone = 69 + 12 * Math.log2(hz / 440);
    return score?.pitches.length
      ? score.pitches.reduce((best, pitch) => (Math.abs(semitone - pitch) < Math.abs(best) ? semitone - pitch : best), Infinity) * 100
      : (semitone - Math.round(semitone)) * 100;
  };

  const detected_notes: DetectedNote[] = segments.map((seg) => {
    if (seg.freq == null) {
      return { note: null, frequency: null, duration_ms: Math.round(seg.duration * 1000), uncertain: true };
    }
    return {
      note: midiToName(semitoneOf(seg.freq)),
      frequency: round(seg.freq, 0.1),
      duration_ms: Math.round(seg.duration * 1000),
      deviation_cents: round(centsOff(seg.freq), 0.1),
    };
  });

  const { pitch, averageDeviation: avgDev } = judgePitch(segments, maxRms, centsOff, score?.polyphonic ?? false);

  const pause = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    abortSignal?.throwIfAborted();
  };
  const onsets = pitch.verdict === "silent" ? [] : await detectOnsets(secondChannel ? [signal, secondChannel] : [signal], sampleRate, pause);
  const speed = score && expected ? await matchSpeed(onsets, score.starts, score.seconds, pause) : null;
  const rate = noteRate(onsets);
  const tempo: TempoFinding = {
    bpm: speed === null ? null : round(speed * expected!.song.tempo, 0.1),
    ...(expected ? { score_bpm: expected.song.tempo } : {}),
    notes_per_minute: rate === null ? null : Math.round(rate),
  };

  // Without a verdict on the pitch every note is uncertain, and a long recording gives a long row of chance pitches.
  const reportedNotes = pitch.verdict === "undecided"
    ? detected_notes.slice(0, UNDECIDED_NOTES).map((note) => ({ ...note, uncertain: true }))
    : detected_notes;
  const voices: VoiceAnalysis[] = [
    { id: 0, source: analyzedVoiceSource, detected_notes: reportedNotes, ...(reportedNotes.length < detected_notes.length ? { notes_total: detected_notes.length } : {}), average_deviation: avgDev },
  ];

  return {
    sidsource: 1.0,
    analysis: {
      source,
      durationSeconds: signal.length / sampleRate,
      voices,
      pitch,
      tempo,
      global_metrics: {
        average_pitch_deviation: avgDev,
        detected_bpm: tempo.bpm,
        average_rms: rmsValues.length ? averageRms : null,
        max_rms: rmsValues.length ? maxRms : null,
      },
    },
  };
}

/** Runs YIN on one window, normalised to its peak. Returns a plausible pitch in Hz or null. */
function detectPitch(yin: AnyFn, win: Float32Array, sampleRate: number): number | null {
  try {
    // pitchfinder's YIN seeds its difference sum with 1, making low-level
    // normalized PCM produce spurious ultrasonic pitches. Normalize only
    // the detector input; RMS and the noise gate retain the original level.
    let peak = 0;
    for (const value of win) peak = Math.max(peak, Math.abs(value));
    const pitchInput = peak > 0 ? Float32Array.from(win, (value) => value / peak) : win;
    const f = yin(pitchInput);
    // The detector compares periods up to a quarter of the window. At that limit it answers for a longer
    // period too (E2 measured as F2), so a pitch there is not a measurement.
    if (f < (1.02 * 4 * sampleRate) / win.length) return null;
    if (Number.isFinite(f) && f > 20 && f < 8000) return f;
  } catch {}
  return null;
}

// Test-only helper: bypasses microphone capture and analyzes provided PCM buffer.
export async function analyzePcmForTest(
  signal: Float32Array,
  sampleRate: number,
  expectedSidSource?: unknown,
): Promise<AnalysisResult> {
  return analyzePcm(signal, sampleRate, "microphone", expectedSidSource);
}

interface PitchSegment { t0: number; t1: number; duration: number; freq: number | null; sounding: boolean; windows: number }

/** Joins neighbouring windows with the same pitch (within 35 cents), without a pitch, or silent. */
function groupSegments(frames: Array<{ t0: number; t1: number; freq: number | null; rms: number }>): PitchSegment[] {
  const groups: Array<{ t0: number; t1: number; mean: number | null; freqs: number[]; sounding: boolean; windows: number }> = [];
  for (const frame of frames) {
    const sounding = frame.rms >= NOISE_GATE_RMS;
    const last = groups[groups.length - 1];
    const same = last !== undefined && last.sounding === sounding && (frame.freq === null
      ? last.mean === null
      : last.mean !== null && Math.abs(1200 * Math.log2(frame.freq / last.mean)) <= 35);
    if (!same) {
      groups.push({ t0: frame.t0, t1: frame.t1, mean: frame.freq, freqs: frame.freq === null ? [] : [frame.freq], sounding, windows: 1 });
      continue;
    }
    last.t1 = frame.t1;
    last.windows += 1;
    if (frame.freq !== null) {
      last.freqs.push(frame.freq);
      last.mean = 0.9 * last.mean! + 0.1 * frame.freq; // follows a slow vibrato
    }
  }
  // A pitch that flashes up for a window or two inside a longer sound is a note change or a chance match in a chord.
  for (let from = 0; from < groups.length;) {
    let to = from + 1;
    while (to < groups.length && groups[from]!.sounding && groups[to]!.sounding) to += 1;
    const run = groups.slice(from, to);
    if (run.reduce((sum, group) => sum + group.windows, 0) >= 2 * HELD_WINDOWS) {
      for (const group of run) if (group.windows < HELD_WINDOWS) group.freqs = [];
    }
    from = to;
  }
  const segments: PitchSegment[] = [];
  for (const { t0, t1, freqs, sounding, windows } of groups) {
    const freq = freqs.length ? median(freqs) : null;
    const last = segments[segments.length - 1];
    // The swings of a vibrato belong to one note: its pitch is their mean.
    const sameNote = freq !== null && last?.freq && semitoneOf(freq) === semitoneOf(last.freq);
    if (last && (sameNote || (freq === null && last.freq === null && sounding === last.sounding))) {
      if (freq !== null) last.freq = Math.exp((Math.log(last.freq!) * last.windows + Math.log(freq) * windows) / (last.windows + windows));
      last.windows += windows;
      last.t1 = t1;
      last.duration = t1 - last.t0;
    } else {
      segments.push({ t0, t1, duration: t1 - t0, freq, sounding, windows });
    }
  }
  return segments.filter((segment) => segment.duration > 0.01);
}

function channelEnergy(channel: Float32Array, segment: PitchSegment, sampleRate: number): number {
  let sum = 0;
  for (let i = Math.round(segment.t0 * sampleRate); i < Math.min(channel.length, segment.t1 * sampleRate); i += 1) sum += channel[i]! * channel[i]!;
  return sum;
}

/**
 * The pitch verdict. It rests on held notes only: slides, percussion and note changes pass through pitches that no score
 * names. It is given only when most of the sound had one measurable pitch, and it never calls a score with several voices
 * wrong, because another voice can hide the notes that match.
 */
function judgePitch(
  segments: readonly PitchSegment[], maxRms: number, centsOff: (hz: number) => number, polyphonic: boolean,
): { pitch: PitchFinding; averageDeviation: number | null } {
  if (maxRms < NOISE_GATE_RMS) return { pitch: { verdict: "silent", measured_share: 0 }, averageDeviation: null };
  const count = (list: readonly PitchSegment[]) => list.reduce((sum, segment) => sum + segment.windows, 0);
  const sounding = count(segments.filter((segment) => segment.sounding));
  const pitched = segments.filter((segment) => segment.freq !== null);
  const measured_share = sounding ? round(count(pitched) / sounding, 0.01) : 0;
  // Without a verdict the deviation says nothing about the music either.
  const undecided = (reason: string, rest: Omit<PitchFinding, "verdict" | "reason">) =>
    ({ pitch: { verdict: "undecided" as const, reason, ...rest }, averageDeviation: null });
  const longest = Math.max(0, ...pitched.map((segment) => segment.windows));
  const held = pitched.filter((segment) => segment.windows >= Math.min(HELD_WINDOWS, longest));
  const total = count(held);
  const averageDeviation = total
    ? round(held.reduce((sum, segment) => sum + segment.windows * Math.abs(centsOff(segment.freq!)), 0) / total, 0.1)
    : null;
  if (measured_share < MIN_MEASURED_SHARE) {
    const reason = "no single pitch in most of the sound (several voices at once, fast arpeggios, noise or filtering)";
    return undecided(reason, { measured_share });
  }
  const near = held.filter((segment) => Math.abs(centsOff(segment.freq!)) < OTHER_NOTE_CENTS);
  // Two notes a semitone apart measure as one pitch between them until they have beaten once.
  const other = held.filter((segment) => !near.includes(segment) && segment.duration >= semitoneBeatSeconds(segment.freq!));
  const otherShare = other.length ? count(other) / (count(near) + count(other)) : 0;
  const names = [...new Set(other.map((segment) => midiToName(semitoneOf(segment.freq!))))].slice(0, 6);
  const finding = { measured_share, ...(names.length ? { not_in_score: names } : {}) };
  if (!near.length && !other.length) return undecided("the notes are too short to tell one pitch from two", { measured_share });
  if (otherShare > 0.5) {
    return polyphonic
      ? undecided("the score has several voices at once, and the measured pitches do not show each of them", finding)
      : { pitch: { verdict: "other_notes", ...finding }, averageDeviation };
  }
  if (otherShare > 0.2) return { pitch: { verdict: "partly", ...finding }, averageDeviation };
  const deviation = near.reduce((sum, segment) => sum + segment.windows * Math.abs(centsOff(segment.freq!)), 0) / count(near);
  return { pitch: { verdict: deviation < 20 ? "match" : "off_tune", measured_share }, averageDeviation };
}

/** MIDI number of the semitone nearest to a frequency. */
function semitoneOf(hz: number): number {
  return Math.round(69 + 12 * Math.log2(hz / 440));
}

function midiToName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const n = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `${names[n]}${oct}`;
}

function round(n: number, step = 1): number {
  return Math.round(n / step) * step;
}

function median(xs: number[]): number {
  const a = xs.slice().sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid]! : (a[mid - 1]! + a[mid]!) / 2;
}

interface ScoreFacts {
  /** Every pitch the score sounds, in semitones (MIDI numbers, with a fraction for a custom tuning). */
  pitches: number[];
  /** Note starts (s) of one pass of the song. */
  starts: number[];
  seconds: number;
  /** Notes of different voices sound at the same time. */
  polyphonic: boolean;
}

/** Pitches (after transposition, layer modifiers, arpeggios and wavetable steps) and note starts of the arranged song. */
function readScore(expected: ReturnType<typeof parseSidSource>): ScoreFacts | null {
  let arrangement: ReturnType<typeof arrangeSidSource>;
  try {
    arrangement = arrangeSidSource(expected);
  } catch {
    return null; // an unplayable score: report plain deviation from the nearest semitone
  }
  const clock = arrangement.system === "NTSC" ? 1_022_727 : 985_248;
  const sounds = (midi: number) => {
    const register = arrangement.tuning?.[midi - 12];
    return register ? 69 + 12 * Math.log2((register * clock) / 16_777_216 / 440) : midi;
  };
  const pitches = new Set<number>();
  const starts = new Set<number>();
  const spans: Array<{ voice: number; start: number; end: number }> = [];
  arrangement.voices.forEach((voice, index) => {
    for (const note of voice.notes) {
      if (note.hidden) continue;
      starts.add(note.start);
      spans.push({ voice: index, start: note.start, end: note.releaseFrame ?? note.end });
      pitches.add(sounds(note.midi));
      const instrument = arrangement.instruments[note.inst];
      for (const offset of [...(instrument?.arp ?? []), ...(note.chord?.offsets ?? [])]) pitches.add(sounds(note.midi + offset));
      for (const step of instrument?.wavetable ?? []) {
        // Steps with `hz` are points of a slide.
        if (typeof step.note !== "string" || step.hz !== undefined) continue;
        const midi = /^[+-]\d+$/.test(step.note) ? note.midi + Number(step.note) : noteNameToMidi(step.note);
        if (midi !== undefined) pitches.add(sounds(midi));
      }
    }
  });
  spans.sort((a, b) => a.start - b.start);
  let polyphonic = false;
  let open: { voice: number; end: number } | undefined;
  for (const span of spans) {
    if (open && span.voice !== open.voice && span.start < open.end - 1) polyphonic = true;
    if (!open || span.end > open.end) open = span;
  }
  return {
    pitches: [...pitches].sort((a, b) => a - b),
    starts: [...starts].sort((a, b) => a - b).map((frame) => frame / arrangement.fps),
    seconds: arrangement.totalFrames / arrangement.fps,
    polyphonic,
  };
}

function computeRms(win: Float32Array, Meyda: AnyFn | null, sampleRate: number, bufferSize: number): number {
  try {
    if (Meyda && typeof Meyda.extract === "function") {
      // Rectangular windows give plain sample RMS. Restore Meyda's shared setting
      // synchronously so other consumers retain their window configuration.
      const previousWindow = Meyda.windowingFunction;
      try {
        Meyda.windowingFunction = "rect";
        const features = Meyda.extract(["rms"], win, { sampleRate, bufferSize });
        const val = Number(features?.rms ?? 0);
        if (Number.isFinite(val)) return val;
      } finally {
        Meyda.windowingFunction = previousWindow;
      }
    }
  } catch {}
  // fallback
  let sum = 0;
  for (let i = 0; i < win.length; i += 1) sum += win[i]! * win[i]!;
  return Math.sqrt(sum / Math.max(1, win.length));
}
