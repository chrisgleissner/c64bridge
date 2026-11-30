// Ultimate Audio sampler data (roadmap F5, convert_sample). Layout: data/ultimate/converters.md.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { hexByte } from "./output.js";
import type { WavAudio } from "./wav.js";

/** The sampler plays at 6.25 MHz / (divider + 1). */
export const SAMPLER_CLOCK = 6_250_000;
/** REU memory starts at this sampler address (data/ultimate/hardware.md). */
export const REU_BASE = 0x1000000;
export const MAX_SAMPLE_BYTES = 0xffffff;

export interface SampleOptions {
  readonly rate: number;
  readonly bits: 8 | 16;
  readonly channels: "mono" | "stereo";
  readonly reuOffset: number;
}

export interface SampleResult {
  readonly pcm: Buffer;
  readonly divider: number;
  /** Nominal playback rate of the divider; the audio was resampled to it. */
  readonly rate: number;
  readonly sourceRate: number;
  readonly sourceChannels: number;
  readonly bits: 8 | 16;
  readonly channels: 1 | 2;
  readonly frames: number;
  readonly length: number;
  readonly control: number;
  readonly startAddress: number;
  readonly clipped: number;
  readonly warnings: string[];
}

export function dividerForRate(rate: number): number {
  const divider = Math.round(SAMPLER_CLOCK / rate) - 1;
  if (divider < 0 || divider > 0xffff) throw new ToolValidationError("rate must give a divider of 0 to 65535 (96 Hz to 6.25 MHz).", { path: "$.rate" });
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
  const divider = dividerForRate(options.rate);
  const actual = SAMPLER_CLOCK / (divider + 1);
  const rate = Math.round(actual);
  const stereo = options.channels === "stereo";
  const channels = stereo ? 2 : 1;
  // A source at the rounded nominal rate is copied, not resampled by the 0.0002 % difference to the exact rate.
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
      let value = Math.round((a + (b - a) * fraction) * scale);
      if (value > scale - 1) { value = scale - 1; clipped += 1; }
      else if (value < -scale) { value = -scale; clipped += 1; }
      const at = (frame * channels + channel) * width;
      if (width === 1) pcm[at] = value & 0xff;
      else pcm.writeInt16LE(value, at);
    }
  }
  const warnings: string[] = [];
  if (audio.rate !== rate) {
    warnings.push(`Resampled from ${audio.rate} Hz to ${rate} Hz (divider ${divider}) by linear interpolation without a low-pass filter; content above ${Math.floor(Math.min(audio.rate, rate) / 2)} Hz may alias.`);
  }
  if (audio.channels > 1 && !stereo) warnings.push(`Mixed ${audio.channels} channels down to mono.`);
  if (stereo && audio.channels > 2) warnings.push(`Used channels 1 and 2 of ${audio.channels}.`);
  if (clipped > 0) warnings.push(`${clipped} sample(s) were clipped to the output range.`);
  if (stereo) warnings.push("Stereo interleaving has not been verified on hardware (data/ultimate/streaming.md).");
  // Control: bit 0 enable, bits 5-4 non-zero for 16-bit data, bit 6 interleave. Repeat and IRQ bits are the program's choice.
  const control = 0x01 | (options.bits === 16 ? 0x10 : 0) | (stereo ? 0x40 : 0);
  return { pcm, divider, rate, sourceRate: audio.rate, sourceChannels: audio.channels, bits: options.bits, channels, frames, length, control, startAddress, clipped, warnings };
}

export function sampleInclude(name: string, result: SampleResult): string {
  const lines = [
    `; ${name}: ${result.frames} frame(s), ${result.bits}-bit ${result.channels === 2 ? "stereo" : "mono"} signed PCM, ${result.rate} Hz, from convert_sample`,
    `; Ultimate Audio sampler register values for one voice (data/ultimate/converters.md). The PCM bytes are in ${name}.pcm.`,
    `${name}_divider_hi = ${hexByte(result.divider >> 8)}`,
    `${name}_divider_lo = ${hexByte(result.divider)}`,
    `${name}_length_hi = ${hexByte(result.length >> 16)}`,
    `${name}_length_mid = ${hexByte(result.length >> 8)}`,
    `${name}_length_lo = ${hexByte(result.length)}`,
    `${name}_start_top = ${hexByte(result.startAddress >> 24)}`,
    `${name}_start_hi = ${hexByte(result.startAddress >> 16)}`,
    `${name}_start_mid = ${hexByte(result.startAddress >> 8)}`,
    `${name}_start_lo = ${hexByte(result.startAddress)}`,
    `${name}_control = ${hexByte(result.control)}`,
    `${name}_bytes = ${result.length}`,
  ];
  return `${lines.join("\n")}\n`;
}
