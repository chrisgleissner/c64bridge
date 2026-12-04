// Ultimate Audio sampler data (roadmap F5, convert_sample). Layout: data/ultimate/converters.md.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { hexByte } from "./output.js";
import type { WavAudio } from "./wav.js";

/** Nominal tick rate of the sampler divider. */
export const SAMPLER_CLOCK = 6_250_000;
/** REU memory starts at this sampler address (data/ultimate/hardware.md). */
export const REU_BASE = 0x1000000;
export const MAX_SAMPLE_BYTES = 0xffffff;

export type SamplerPlatform = "u64" | "c64u";
/**
 * Cost of one unprescaled fetch tick in divider ticks. The sampler counts the divider in prescaled ticks and spends
 * one (8-bit) or two (16-bit) unprescaled ticks per sample fetch (fpga/io/sampler/vhdl_source/sampler2.vhd), so
 * period = divider + 1 + fetchTicks x prescale (data/ultimate/hardware.md, sampler period table). Both values are
 * measured with 8-bit and 16-bit data at dividers 128 to 1000: U64 3/4 on an Ultimate 64 Elite (build ea0ec543,
 * which reports firmware 3.15a), C64U 1/2 on a C64 Ultimate 1.2.1 (2026-12-03; for the C64U also issue 265).
 */
export const PRESCALE: Record<SamplerPlatform, number> = { u64: 0.75, c64u: 0.5 };

export interface SampleOptions {
  readonly rate: number;
  readonly bits: 8 | 16;
  readonly channels: "mono" | "stereo";
  readonly reuOffset: number;
  readonly platform: SamplerPlatform;
}

export interface SampleResult {
  readonly pcm: Buffer;
  readonly divider: number;
  /** Expected playback rate in Hz for the divider on the platform, rounded to an integer. */
  readonly rate: number;
  /** The same, rounded to 0.1 Hz. */
  readonly expectedRate: number;
  readonly platform: SamplerPlatform;
  readonly sourceRate: number;
  readonly sourceChannels: number;
  readonly bits: 8 | 16;
  readonly channels: 1 | 2;
  readonly frames: number;
  readonly length: number;
  readonly control: number;
  /** Voice A (the only voice for mono). */
  readonly startAddress: number;
  /** Voice B of a stereo pair: one sample after voice A. */
  readonly startAddressB?: number;
  readonly clipped: number;
  readonly warnings: string[];
}

export function dividerForRate(rate: number, bits: 8 | 16, platform: SamplerPlatform): number {
  const divider = Math.round(SAMPLER_CLOCK / rate - 1 - (bits === 8 ? 1 : 2) * PRESCALE[platform]);
  if (!Number.isFinite(divider) || divider < 0 || divider > 0xffff) {
    throw new ToolValidationError("sampleRate must give a divider of 0 to 65535 (about 96 Hz to 3.5 MHz).", { path: "$.sampleRate" });
  }
  return divider;
}

/** One output channel: for mono the source mixed down, for stereo channel `index` (a mono source feeds both). */
function sourceChannel(audio: WavAudio, index: number, stereo: boolean): Float64Array {
  if (stereo) return audio.data[audio.channels === 1 ? 0 : index]!;
  if (audio.channels === 1) return audio.data[0]!;
  const mixed = new Float64Array(audio.frames);
  for (let i = 0; i < audio.frames; i += 1) {
    let sum = 0;
    for (const channel of audio.data) sum += channel[i]!;
    mixed[i] = sum / audio.channels;
  }
  return mixed;
}

export function convertSample(audio: WavAudio, options: SampleOptions): SampleResult {
  const { platform } = options;
  const divider = dividerForRate(options.rate, options.bits, platform);
  const actual = SAMPLER_CLOCK / (divider + 1 + (options.bits === 8 ? 1 : 2) * PRESCALE[platform]);
  const rate = Math.round(actual);
  const stereo = options.channels === "stereo";
  const channels = stereo ? 2 : 1;
  // A source at the rounded expected rate is copied, not resampled by the sub-Hz difference to the exact rate.
  const exact = audio.rate === rate;
  const frames = exact ? audio.frames : Math.floor((audio.frames * actual) / audio.rate);
  const width = options.bits / 8;
  const length = frames * channels * width;
  if (frames < 1) throw new ToolValidationError("The WAV file holds no sample frames after conversion.", { path: "$.inputPath" });
  if (length > MAX_SAMPLE_BYTES) {
    throw new ToolValidationError(`The converted sample is ${length} bytes; the sampler length register holds at most ${MAX_SAMPLE_BYTES}.`, { path: "$.inputPath" });
  }
  if (options.reuOffset < 0) throw new ToolValidationError("reuOffset must not be negative.", { path: "$.reuOffset" });
  const startAddress = REU_BASE + options.reuOffset;
  if (options.reuOffset + length > 0x1000000) {
    throw new ToolValidationError("reuOffset plus the sample length exceeds 16 MiB of REU.", { path: "$.reuOffset" });
  }
  const sources = Array.from({ length: channels }, (_, index) => sourceChannel(audio, index, stereo));
  const pcm = Buffer.alloc(length);
  const scale = options.bits === 8 ? 128 : 32768;
  let clipped = 0;
  const step = exact ? 1 : audio.rate / actual;
  for (let frame = 0; frame < frames; frame += 1) {
    const position = frame * step;
    const index = Math.floor(position);
    const fraction = position - index;
    for (let channel = 0; channel < channels; channel += 1) {
      const source = sources[channel]!;
      const a = source[Math.min(index, audio.frames - 1)]!;
      const b = source[Math.min(index + 1, audio.frames - 1)]!;
      const raw = (a + (b - a) * fraction) * scale;
      // Only a value beyond full scale is clipping; +1.0 rounds to +128 and is limited to +127 without loss worth a warning.
      if (raw > scale || raw < -scale) clipped += 1;
      const value = Math.max(-scale, Math.min(scale - 1, Math.round(raw)));
      const at = (frame * channels + channel) * width;
      if (width === 1) pcm[at] = value & 0xff;
      else pcm.writeInt16LE(value, at);
    }
  }
  const warnings: string[] = [];
  if (audio.rate !== rate) {
    warnings.push(`Resampled from ${audio.rate} Hz to ${actual.toFixed(1)} Hz (divider ${divider}) by linear interpolation without a low-pass filter; content above ${Math.floor(Math.min(audio.rate, rate) / 2)} Hz may alias.`);
  }
  if (audio.channels > 1 && !stereo) warnings.push(`Mixed ${audio.channels} channels down to mono.`);
  if (stereo && audio.channels > 2) warnings.push(`Used channels 1 and 2 of ${audio.channels}.`);
  if (clipped > 0) warnings.push(`${clipped} sample(s) were clipped to the output range.`);
  if (audio.truncated) warnings.push("The data chunk of the WAV file is truncated: it claims more bytes than the file holds. Converted what is present.");
  // Control: bit 0 enable, bits 5-4 non-zero for 16-bit data, bit 6 interleave. Repeat and IRQ bits are the program's choice.
  const control = 0x01 | (options.bits === 16 ? 0x10 : 0) | (stereo ? 0x40 : 0);
  return {
    pcm, divider, rate, expectedRate: Math.round(actual * 10) / 10, platform, sourceRate: audio.rate, sourceChannels: audio.channels,
    bits: options.bits, channels, frames, length, control, startAddress,
    ...(stereo ? { startAddressB: startAddress + width } : {}), clipped, warnings,
  };
}

const startConstants = (label: string, address: number): string[] => [
  `${label}_top = ${hexByte(address >> 24)}`,
  `${label}_hi = ${hexByte(address >> 16)}`,
  `${label}_mid = ${hexByte(address >> 8)}`,
  `${label}_lo = ${hexByte(address)}`,
];

export function sampleInclude(name: string, result: SampleResult): string {
  const stereo = result.startAddressB !== undefined;
  const lines = [
    `; ${name}: ${result.frames} frame(s), ${result.bits}-bit ${stereo ? "stereo" : "mono"} signed PCM, expected ${result.expectedRate} Hz on the ${result.platform.toUpperCase()}, from convert_sample`,
    `; Ultimate Audio sampler register values (data/ultimate/converters.md). The PCM bytes are in ${name}.pcm.`,
    ...(stereo ? [
      "; Stereo: two voices with the same divider, length and control (interleave set). Voice A starts at _a_start with pan _pan_l,",
      "; voice B one sample later at _b_start with pan _pan_r. Write both register sets, then both control bytes back to back.",
    ] : []),
    `${name}_divider_hi = ${hexByte(result.divider >> 8)}`,
    `${name}_divider_lo = ${hexByte(result.divider)}`,
    `${name}_length_hi = ${hexByte(result.length >> 16)}`,
    `${name}_length_mid = ${hexByte(result.length >> 8)}`,
    `${name}_length_lo = ${hexByte(result.length)}`,
    ...(stereo
      ? [...startConstants(`${name}_a_start`, result.startAddress), ...startConstants(`${name}_b_start`, result.startAddressB!), `${name}_pan_l = $00`, `${name}_pan_r = $0f`]
      : startConstants(`${name}_start`, result.startAddress)),
    `${name}_control = ${hexByte(result.control)}`,
    `${name}_bytes = ${result.length}`,
  ];
  return `${lines.join("\n")}\n`;
}
