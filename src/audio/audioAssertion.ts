/**
 * Audio assertions for scenarios. Two sources feed the same expectation:
 * - SID register values, which VICE returns through the binary monitor (the values the program last wrote);
 * - captured audio samples, analysed here, for hardware where the registers cannot be read back.
 */

export interface AudioExpectation {
  /** SID voice 1 to 3. Only register values can tell the voices apart. */
  readonly voice?: number;
  readonly active?: boolean;
  /** Most clicks (isolated impulses) allowed. Needs captured audio. */
  readonly clicksMax?: number;
  /** Least level, 0 to 100. Registers: master volume as a percentage when a voice sounds. Samples: peak as a percentage of full scale. */
  readonly levelMin?: number;
}

export interface AudioObservation {
  readonly source: "registers" | "samples";
  readonly active: boolean;
  /** Absent when the source cannot measure it. */
  readonly level?: number;
  readonly clicks?: number;
  readonly voices?: readonly boolean[];
  /** Milliseconds of the samples that the C64 did not play; a click cannot be told from the edge of a gap then. */
  readonly filledMs?: number;
  /** Share (0 to 1) of the samples that is filled. */
  readonly filledShare?: number;
}

export interface CapturedAudio {
  /** Mono samples in the range -1 to 1. */
  readonly samples: Float32Array;
  readonly sampleRate: number;
  /** Sound that was lost over Wi-Fi and filled by the receiver. */
  readonly filledMs?: number;
}

/** Registers $D400 to $D418 (25 bytes) of one SID. */
export const SID_REGISTER_COUNT = 0x19;
const VOICE_STRIDE = 7;

/**
 * A voice sounds when its oscillator is neither frozen nor silent, it is gated, and the master volume is above zero.
 * Voice 3 is also silent when $D418 bit 7 (voice 3 off) is set, unless it is routed through the filter ($D417 bit 2).
 * Filter routing and cutoff otherwise, and a second or third SID ($D420 and up), are ignored.
 */
export function sidVoiceSounds(registers: Uint8Array, voice: number): boolean {
  const base = (voice - 1) * VOICE_STRIDE;
  const control = registers[base + 4]!;
  const frequency = registers[base]! | (registers[base + 1]! << 8);
  const waveform = (control & 0xf0) !== 0;
  const gate = (control & 0x01) !== 0;
  const test = (control & 0x08) !== 0;
  const muted = voice === 3 && (registers[0x18]! & 0x80) !== 0 && (registers[0x17]! & 0x04) === 0;
  return gate && waveform && !test && !muted && frequency > 0 && (registers[0x18]! & 0x0f) > 0;
}

export function observeRegisters(registers: Uint8Array, voice?: number): AudioObservation {
  const voices = [1, 2, 3].map((index) => sidVoiceSounds(registers, index));
  const active = voice === undefined ? voices.some(Boolean) : voices[voice - 1]!;
  const volume = registers[0x18]! & 0x0f;
  return { source: "registers", active, level: active ? Math.round((volume * 100) / 15) : 0, voices };
}

/** RMS above this (about -46 dBFS) counts as sound. */
export const ACTIVE_RMS = 0.005;
/** With more than this share of the sound lost and filled, sound that was not seen may have been in the lost part. */
export const MAX_FILLED_SHARE = 0.1;
const CLICK_MIN_STEP = 0.1;
const CLICK_RATIO = 8;
/** Half-width of the window for the local rms of sample steps. */
const CLICK_WINDOW_MS = 5;
/** Waveform edges repeat within this time down to 48 Hz. */
const CLICK_ISOLATION_MS = 21;
/** A one-sample spike is two steps; steps this close belong to one event. */
const CLICK_MERGE_MS = 0.7;

/** Maximum of `values[i + from .. i + to]` for every i (clipped to the array), in linear time. */
function slidingMax(values: Float64Array, from: number, to: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let next = 0; // next index to push
  for (let i = 0; i < n; i += 1) {
    const hi = Math.min(n - 1, i + to);
    while (next <= hi) {
      while (tail > head && values[queue[tail - 1]!]! <= values[next]!) tail -= 1;
      queue[tail++] = next;
      next += 1;
    }
    const lo = Math.max(0, i + from);
    while (tail > head && queue[head]! < lo) head += 1;
    out[i] = tail > head ? values[queue[head]!]! : 0;
  }
  return out;
}

/**
 * Counts isolated impulses in linear time. A click is a sample step above 0.1 that is also eight times
 * the rms of the steps within 5 ms, and that has no other step of at least half its size between 0.7 ms
 * and 21 ms away. Edges of a periodic waveform (a square wave down to 48 Hz) repeat within that time and
 * are not counted. Two clicks closer together than 21 ms are not told apart from a waveform edge pair and
 * are not counted. Distances are in milliseconds and scale with the sample rate.
 */
export function countClicks(samples: Float32Array, sampleRate: number): number {
  const n = samples.length;
  if (n < 3) return 0;
  const toSamples = (ms: number) => Math.max(1, Math.round((ms * sampleRate) / 1000));
  const window = toSamples(CLICK_WINDOW_MS);
  const isolation = toSamples(CLICK_ISOLATION_MS);
  const merge = toSamples(CLICK_MERGE_MS);
  const magnitude = new Float64Array(n - 1);
  const prefix = new Float64Array(n);
  for (let i = 1; i < n; i += 1) {
    const d = samples[i]! - samples[i - 1]!;
    magnitude[i - 1] = Math.abs(d);
    prefix[i] = prefix[i - 1]! + d * d;
  }
  const before = isolation > merge ? slidingMax(magnitude, -isolation, -merge - 1) : new Float64Array(n - 1);
  const after = isolation > merge ? slidingMax(magnitude, merge + 1, isolation) : new Float64Array(n - 1);
  let clicks = 0;
  let last = -Infinity;
  for (let i = 0; i < magnitude.length; i += 1) {
    const size = magnitude[i]!;
    if (size < CLICK_MIN_STEP) continue;
    const from = Math.max(0, i - window);
    const to = Math.min(magnitude.length, i + window + 1);
    const rms = Math.sqrt((prefix[to]! - prefix[from]!) / (to - from));
    if (size <= CLICK_RATIO * rms) continue;
    if (before[i]! >= size / 2 || after[i]! >= size / 2) continue;
    if (i - last > merge) clicks += 1;
    last = i;
  }
  return clicks;
}

export function analyzeCapturedAudio(audio: CapturedAudio): AudioObservation {
  const { samples } = audio;
  let sum = 0;
  let peak = 0;
  for (const value of samples) {
    sum += value * value;
    peak = Math.max(peak, Math.abs(value));
  }
  const rms = samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
  return { source: "samples", active: rms >= ACTIVE_RMS, level: Math.round(peak * 100), ...(audio.filledMs ? { filledMs: audio.filledMs, filledShare: Math.min(1, (audio.filledMs * audio.sampleRate) / (1000 * Math.max(1, samples.length))) } : { clicks: countClicks(samples, audio.sampleRate) }) };
}

export interface AudioVerdict {
  readonly passed: boolean;
  readonly observed: unknown;
}

export function judgeAudio(expect: AudioExpectation, observation: AudioObservation): AudioVerdict {
  const observed: Record<string, unknown> = { source: observation.source, active: observation.active };
  if (observation.level !== undefined) observed.level = observation.level;
  if (observation.clicks !== undefined) observed.clicks = observation.clicks;
  if (observation.voices !== undefined) observed.voices = observation.voices;
  if (observation.filledMs !== undefined) observed.filledMs = observation.filledMs;
  let passed = true;
  const unmeasurable: string[] = [];
  if (expect.voice !== undefined && observation.source === "samples") unmeasurable.push("voice (captured audio is the mix of all voices)");
  // A fill repeats sound that the C64 played, so sound that was seen counts. Sound that was not seen can be in the lost part.
  const share = observation.filledShare ?? 0;
  const unseen = (field: string): boolean => {
    if (share <= MAX_FILLED_SHARE) return false;
    unmeasurable.push(`${field} (${Math.round(share * 100)} % of the sound was lost over Wi-Fi; run again, or use Ethernet)`);
    return true;
  };
  if (expect.active !== undefined && !(observation.active === false && unseen("active")) && observation.active !== expect.active) passed = false;
  if (expect.levelMin !== undefined && (observation.level ?? -1) < expect.levelMin && !unseen("levelMin")) passed = false;
  if (expect.clicksMax !== undefined) {
    if (observation.clicks === undefined) unmeasurable.push(observation.filledMs ? "clicksMax (sound was lost over Wi-Fi; run again, or use Ethernet)" : "clicksMax (needs captured audio)");
    else if (observation.clicks > expect.clicksMax) passed = false;
  }
  if (unmeasurable.length > 0) {
    observed.unmeasurable = unmeasurable;
    passed = false;
  }
  return { passed, observed };
}

/** Fields of an audio expectation that a backend cannot evaluate. */
export function unsupportedAudioFields(expect: AudioExpectation, backend: "vice" | "hardware"): Array<"voice" | "clicksMax"> {
  if (backend === "vice") return expect.clicksMax !== undefined ? ["clicksMax"] : [];
  return expect.voice !== undefined ? ["voice"] : [];
}
