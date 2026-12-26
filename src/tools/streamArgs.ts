// Parameters that every operation with a stream of the Ultimate shares.
import { booleanSchema, listed, numberSchema, optionalSchema, stringSchema } from "./schema.js";
import { ToolValidationError } from "./errors.js";
import {
  CHANNEL_MODES, STREAM_INTERFACES, STREAM_SAMPLE_RATES,
  type ChannelMode, type StreamInterface, type StreamInterfaceChoice, type StreamOptions, type StreamSampleRate,
} from "../streamLink.js";

/** `interface` and `takeOver`, for an operation that receives a stream. */
export const streamLinkProperties = {
  interface: optionalSchema(stringSchema({
    description: "How the Ultimate sends the stream. auto: Ethernet when it reaches this host, else Wi-Fi.",
    enum: STREAM_INTERFACES,
  })),
  takeOver: optionalSchema(booleanSchema({ description: "Redirect a Wi-Fi stream that goes to another receiver; the device serves one." })),
};

const sampleRateSchema = numberSchema({ description: "Wi-Fi only: 48000 (default) or 24000 Hz.", integer: true });

/** The above and the options of sound over Wi-Fi. */
export const soundStreamProperties = {
  ...streamLinkProperties,
  channelMode: optionalSchema(stringSchema({
    description: "Wi-Fi only. auto (default): one channel while left and right are practically the same; stereo: both, bit-exact; mono: their mean.",
    enum: CHANNEL_MODES,
  })),
  sampleRate: optionalSchema(listed(sampleRateSchema, { ...sampleRateSchema.jsonSchema, enum: [...STREAM_SAMPLE_RATES] })),
};

/** The options of video over Wi-Fi. */
export const videoStreamProperties = {
  frameInterval: optionalSchema(numberSchema({ description: "Wi-Fi video only: send at most one frame in this many (default 1).", integer: true, minimum: 1, maximum: 255 })),
  palette: optionalSchema(booleanSchema({ description: "Video only: also send the VIC palette, in packets of its own." })),
};

/** Takes the stream options out of parsed arguments. */
export function streamOptionsOf(parsed: Readonly<Record<string, unknown>>): StreamOptions {
  const { sampleRate } = parsed;
  if (sampleRate !== undefined && !(STREAM_SAMPLE_RATES as readonly unknown[]).includes(sampleRate)) {
    throw new ToolValidationError(`sampleRate must be ${STREAM_SAMPLE_RATES.join(" or ")}.`, { path: "$.sampleRate", details: { received: sampleRate } });
  }
  return {
    ...(parsed.interface !== undefined ? { interface: parsed.interface as StreamInterfaceChoice } : {}),
    ...(parsed.takeOver !== undefined ? { takeOver: parsed.takeOver as boolean } : {}),
    ...(parsed.channelMode !== undefined ? { channelMode: parsed.channelMode as ChannelMode } : {}),
    ...(sampleRate !== undefined ? { sampleRate: sampleRate as StreamSampleRate } : {}),
    ...(parsed.frameInterval !== undefined ? { frameInterval: parsed.frameInterval as number } : {}),
    ...(parsed.palette !== undefined ? { palette: parsed.palette as boolean } : {}),
  };
}

/** The options as a `stream` argument; left out when the call has none. */
export function streamArgument(parsed: Readonly<Record<string, unknown>>): { stream?: StreamOptions } {
  const stream = streamOptionsOf(parsed);
  return Object.keys(stream).length > 0 ? { stream } : {};
}

/** Interface and format of a stream for a result. A screenshot and VICE have neither. */
export function linkResult(capture: { readonly interface?: StreamInterface; readonly format?: string }): { interface?: StreamInterface; streamFormat?: string } {
  return {
    ...(capture.interface ? { interface: capture.interface } : {}),
    ...(capture.format ? { streamFormat: capture.format } : {}),
  };
}
