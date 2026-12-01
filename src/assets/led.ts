// LED effect tables for the C64 Ultimate case light and keyboard (roadmap F5, convert_led).
// Register path from data/ultimate/hardware.md ("Case light and keyboard LEDs"): NOT VERIFIED ON HARDWARE here.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { byteLines, hexByte } from "./output.js";

export type LedTarget = "case" | "keyboard";
export type LedEffect = "fixed" | "gradient" | "rainbow" | "chase" | "pulse";
export type Rgb = readonly [number, number, number];

export const LED_TARGETS: Record<LedTarget, { leds: number; window: number; order: "rgb" | "grb" }> = {
  case: { leds: 84, window: 0xd200, order: "rgb" },
  keyboard: { leds: 71, window: 0xd300, order: "grb" },
};
export const DEFAULT_INTENSITY = 0x30;
export const MAX_LED_FRAMES = 256;

export function parseColor(text: string): Rgb {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (!match) throw new ToolValidationError(`Colour "${text}" is not #rrggbb.`, { path: "$.colors" });
  return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)];
}

const BLACK: Rgb = [0, 0, 0];

/** Hue 0..1535 around the colour wheel at full saturation and value. */
function hueColor(hue: number): Rgb {
  const segment = Math.floor(hue / 256) % 6;
  const x = hue % 256;
  switch (segment) {
    case 0: return [255, x, 0];
    case 1: return [255 - x, 255, 0];
    case 2: return [0, 255, x];
    case 3: return [0, 255 - x, 255];
    case 4: return [x, 0, 255];
    default: return [255, 0, 255 - x];
  }
}

function gradientColor(colors: readonly Rgb[], position: number): Rgb {
  if (colors.length === 1) return colors[0]!;
  const scaled = position * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  const a = colors[index]!;
  const b = colors[index + 1]!;
  return [0, 1, 2].map((channel) => Math.round(a[channel]! + (b[channel]! - a[channel]!) * fraction)) as unknown as Rgb;
}

export interface LedOptions {
  readonly target: LedTarget;
  readonly effect: LedEffect;
  readonly colors: readonly Rgb[];
  readonly frames: number;
  readonly intensity: number;
}

export interface LedResult {
  readonly leds: number;
  readonly window: number;
  readonly frames: number;
  readonly frameBytes: number;
  readonly intensity: number;
  readonly order: "rgb" | "grb";
  /** frames * frameBytes bytes: per frame, LED n at offset 3n in the byte order of the target. */
  readonly data: Buffer;
}

export function convertLed(options: LedOptions): LedResult {
  const { target, effect, colors, frames, intensity } = options;
  const { leds, window, order } = LED_TARGETS[target];
  if (!Number.isInteger(frames) || frames < 1 || frames > MAX_LED_FRAMES) throw new ToolValidationError(`frames must be 1 to ${MAX_LED_FRAMES}.`, { path: "$.frames" });
  if (!Number.isInteger(intensity) || intensity < 0 || intensity > 255) throw new ToolValidationError("intensity must be 0 to 255.", { path: "$.intensity" });
  if (effect === "pulse" && frames < 2) throw new ToolValidationError("effect pulse needs frames of 2 or more.", { path: "$.frames" });
  if (effect !== "rainbow" && colors.length < 1) throw new ToolValidationError(`effect ${effect} needs at least one colour in colors.`, { path: "$.colors" });
  const frameBytes = leds * 3;
  const data = Buffer.alloc(frames * frameBytes);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let led = 0; led < leds; led += 1) {
      let color: Rgb;
      switch (effect) {
        case "fixed": color = colors[0]!; break;
        case "rainbow": color = hueColor((Math.floor((led * 1536) / leds) + Math.floor((frame * 1536) / frames)) % 1536); break;
        case "gradient": {
          const shifted = (led + Math.floor((frame * leds) / frames)) % leds;
          color = gradientColor(colors, leds === 1 ? 0 : shifted / (leds - 1));
          break;
        }
        case "chase": color = led === Math.floor((frame * leds) / frames) ? colors[0]! : (colors[1] ?? BLACK); break;
        default: {
          const level = Math.floor((255 * (frames - Math.abs(2 * frame - frames))) / frames);
          const base = colors[0]!;
          color = [Math.floor((base[0] * level) / 255), Math.floor((base[1] * level) / 255), Math.floor((base[2] * level) / 255)];
        }
      }
      const [r, g, b] = color;
      const bytes = order === "rgb" ? [r, g, b] : [g, r, b];
      data.set(bytes, frame * frameBytes + led * 3);
    }
  }
  return { leds, window, frames, frameBytes, intensity, order, data };
}

export function ledInclude(name: string, result: LedResult, target: LedTarget): string {
  const lines = [
    `; ${name}: ${result.frames} frame(s) of ${result.leds} ${target} LEDs from convert_led, byte order ${result.order.toUpperCase()}`,
    "; Register path from data/ultimate/hardware.md; not verified on hardware by this converter.",
    "; Write $11 to $D037 first. Per frame copy the frame bytes to the window, write the intensity to window+$FE,",
    "; write 0 to the start-offset register window+$FD, then any value to window+$FF (latch). The firmware always writes $FD before $FF.",
    "; Intensity is a 0-31 configuration value shifted left by 2 (at most $7C); $30 is 12.",
    `${name}_window = ${`$${result.window.toString(16)}`}`,
    `${name}_leds = ${result.leds}`,
    `${name}_frames = ${result.frames}`,
    `${name}_frame_bytes = ${result.frameBytes}`,
    `${name}_intensity = ${hexByte(result.intensity)}`,
    `${name}_data:`,
    ...byteLines(result.data, 16),
  ];
  return `${lines.join("\n")}\n`;
}
