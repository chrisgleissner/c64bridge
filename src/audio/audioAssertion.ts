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
}

export interface CapturedAudio {
  /** Mono samples in the range -1 to 1. */
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

/** Registers $D400 to $D418 (25 bytes) of one SID. */
export const SID_REGISTER_COUNT = 0x19;
const VOICE_STRIDE = 7;

/** A voice sounds when its oscillator is neither frozen nor silent, it is gated, and the master volume is above zero. */
export function sidVoiceSounds(registers: Uint8Array, voice: number): boolean {
  const base = (voice - 1) * VOICE_STRIDE;
  const control = registers[base + 4]!;
  const frequency = registers[base]! | (registers[base + 1]! << 8);
  const waveform = (control & 0xf0) !== 0;
  const gate = (control & 0x01) !== 0;
  const test = (control & 0x08) !== 0;
  return gate && waveform && !test && frequency > 0 && (registers[0x18]! & 0x0f) > 0;
}

export function observeRegisters(registers: Uint8Array, voice?: number): AudioObservation {
  const voices = [1, 2, 3].map((index) => sidVoiceSounds(registers, index));
  const active = voice === undefined ? voices.some(Boolean) : voices[voice - 1]!;
  const volume = registers[0x18]! & 0x0f;
  return { source: "registers", active, level: active ? Math.round((volume * 100) / 15) : 0, voices };
}

/** RMS above this (about -46 dBFS) counts as sound. */
export const ACTIVE_RMS = 0.005;
const CLICK_MIN_STEP = 0.1;
const CLICK_RATIO = 8;
const CLICK_WINDOW = 256;
/** About 21 ms at 48 kHz: one period of a 48 Hz waveform. */
const CLICK_ISOLATION = 1000;
const CLICK_MERGE = 32;

/**
 * Counts isolated impulses. A click is a sample step above 0.1 that is also eight times the rms of the
 * steps around it, and that has no other step of at least half its size between 32 samples and about 21 ms away (a one-sample spike is two steps). Edges of a
 * periodic waveform (a square wave down to 48 Hz) repeat within that time and are not counted. Two clicks
 * closer together than that are not told apart from a waveform edge pair and are not counted.
 */
export function countClicks(samples: Float32Array): number {
  const n = samples.length;
  if (n < 3) return 0;
  const step = new Float64Array(n - 1);
  const prefix = new Float64Array(n);
  for (let i = 1; i < n; i += 1) {
    const d = samples[i]! - samples[i - 1]!;
    step[i - 1] = d;
    prefix[i] = prefix[i - 1]! + d * d;
  }
  let clicks = 0;
  let last = -Infinity;
  for (let i = 0; i < step.length; i += 1) {
    const magnitude = Math.abs(step[i]!);
    if (magnitude < CLICK_MIN_STEP) continue;
    const from = Math.max(0, i - CLICK_WINDOW);
    const to = Math.min(step.length, i + CLICK_WINDOW + 1);
    const rms = Math.sqrt((prefix[to]! - prefix[from]!) / (to - from));
    if (magnitude <= CLICK_RATIO * rms) continue;
    let isolated = true;
    for (let j = Math.max(0, i - CLICK_ISOLATION); j < Math.min(step.length, i + CLICK_ISOLATION + 1) && isolated; j += 1) {
      if (Math.abs(j - i) > CLICK_MERGE && Math.abs(step[j]!) >= magnitude / 2) isolated = false;
    }
    if (!isolated) continue;
    if (i - last > CLICK_MERGE) clicks += 1;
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
  return { source: "samples", active: rms >= ACTIVE_RMS, level: Math.round(peak * 100), clicks: countClicks(samples) };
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
  let passed = true;
  const unmeasurable: string[] = [];
  if (expect.voice !== undefined && observation.source === "samples") unmeasurable.push("voice (captured audio is the mix of all voices)");
  if (expect.active !== undefined && observation.active !== expect.active) passed = false;
  if (expect.levelMin !== undefined && (observation.level ?? -1) < expect.levelMin) passed = false;
  if (expect.clicksMax !== undefined) {
    if (observation.clicks === undefined) unmeasurable.push("clicksMax (needs captured audio)");
    else if (observation.clicks > expect.clicksMax) passed = false;
  }
  if (unmeasurable.length > 0) {
    observed.unmeasurable = unmeasurable;
    passed = false;
  }
  return { passed, observed };
}
