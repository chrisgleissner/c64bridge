// Minimal RIFF/WAVE reader for the sample converter: integer PCM (8, 16, 24, 32 bit), IEEE float (32, 64 bit) and
// WAVE_FORMAT_EXTENSIBLE wrappers of those. Samples are returned as floats in -1..1 per channel.
import { ToolValidationError } from "../tools/errors.js";

export interface WavAudio {
  readonly rate: number;
  readonly channels: number;
  readonly frames: number;
  /** One Float64Array per channel, values -1..1. */
  readonly data: readonly Float64Array[];
  /** The data chunk claims more bytes than the file holds. */
  readonly truncated: boolean;
}

const refuse = (message: string): never => {
  throw new ToolValidationError(message, { path: "$.inputPath" });
};

export function parseWav(bytes: Uint8Array): WavAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") refuse("inputPath is not a WAV file (no RIFF/WAVE header).");
  let format: { code: number; channels: number; rate: number; bits: number } | undefined;
  let dataStart = -1;
  let dataLength = 0;
  let truncated = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= bytes.length) {
      let code = view.getUint16(body, true);
      if (code === 0xfffe && size >= 40 && body + 26 <= bytes.length) code = view.getUint16(body + 24, true);
      format = { code, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === "data") {
      dataStart = body;
      dataLength = Math.min(size, bytes.length - body);
      truncated = size !== 0xffffffff && size > bytes.length - body;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!format) return refuse("The WAV file has no fmt chunk.");
  if (dataStart < 0) return refuse("The WAV file has no data chunk.");
  const { code, channels, rate, bits } = format;
  const integer = code === 1 && [8, 16, 24, 32].includes(bits);
  const float = code === 3 && (bits === 32 || bits === 64);
  if (!integer && !float) return refuse(`The WAV file is not PCM or float (format ${code}, ${bits} bit); convert it to PCM first.`);
  if (channels < 1 || channels > 8) return refuse(`The WAV file has ${channels} channels; 1 to 8 are supported.`);
  if (rate < 1) return refuse("The WAV file has no sample rate.");
  const width = bits / 8;
  const frames = Math.floor(dataLength / (width * channels));
  const data = Array.from({ length: channels }, () => new Float64Array(frames));
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const at = dataStart + (frame * channels + channel) * width;
      let value: number;
      if (float) value = bits === 32 ? view.getFloat32(at, true) : view.getFloat64(at, true);
      else if (bits === 8) value = (view.getUint8(at) - 128) / 128;
      else if (bits === 16) value = view.getInt16(at, true) / 32768;
      else if (bits === 24) value = (view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608;
      else value = view.getInt32(at, true) / 2147483648;
      if (!Number.isFinite(value)) return refuse(`The WAV file contains a NaN or Infinity sample (frame ${frame}, channel ${channel + 1}); samples must be finite.`);
      data[channel]![frame] = value;
    }
  }
  return { rate, channels, frames, data, truncated };
}
