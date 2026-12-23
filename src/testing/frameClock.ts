/**
 * The frame clock of a scenario: what stops the machine once per frame.
 *
 * - `{ label }`: an exec checkpoint on the label's address, or on an address such as `$EA31`. The program must execute
 *   that address once per frame (for example the first instruction of its frame interrupt). With `counter`, a 16-bit
 *   frame counter that the program increments between two executions, the machine runs through the frames without a step.
 * - `{ rasterLine }`: an exec checkpoint over the whole address space with a VICE condition on the
 *   raster line `RL`. A frame starts at the first instruction at or after the line: the clock waits
 *   until the raster is above it (`RL < line`, a stop that is not a frame), then until `RL >= line`.
 *   `RL == line` would miss frames, because on a bad line with 8 sprites the VIC-II takes nearly all
 *   cycles and often no instruction starts there. Two stops per frame, independent of PAL or NTSC.
 */
import { resolveAddress, UnknownLabelError } from "./assertions.js";
import { ScenarioValidationError, type FrameClockSpec } from "./scenario.js";

export type ResolvedFrameClock =
  /** `end`: the last address of a range of which any instruction counts. */
  | { readonly kind: "address"; readonly address: number; readonly end?: number; readonly label: string; readonly counter?: { readonly address: number; readonly label: string } }
  | { readonly kind: "raster"; readonly line: number };

/** Highest raster line of a PAL frame (312 lines); an NTSC frame ends at 262. */
export const MAX_RASTER_LINE = 311;

export function resolveFrameClock(spec: FrameClockSpec, symbols: ReadonlyMap<string, number>): ResolvedFrameClock {
  if ("label" in spec) {
    const resolve = (text: string, key: "label" | "counter"): number => {
      try { return resolveAddress(text, symbols, `$.frameClock.${key}`); }
      catch (error) {
        if (!(error instanceof UnknownLabelError)) throw error;
        throw new ScenarioValidationError(
          `$.frameClock.${key}: "${text}" is not in the program's label file${symbols.size === 0 ? " (no label file was given or found)" : ""} and not an address such as $EA31.`,
          `$.frameClock.${key}`,
        );
      }
    };
    return {
      kind: "address", address: resolve(spec.label, "label"), label: spec.label,
      ...(spec.counter !== undefined ? { counter: { address: resolve(spec.counter, "counter"), label: spec.counter } } : {}),
    };
  }
  if (!Number.isInteger(spec.rasterLine) || spec.rasterLine < 0 || spec.rasterLine > MAX_RASTER_LINE) {
    throw new ScenarioValidationError(`$.frameClock.rasterLine: must be an integer from 0 to ${MAX_RASTER_LINE}.`, "$.frameClock.rasterLine");
  }
  return { kind: "raster", line: spec.rasterLine };
}

export type RasterPhase = "on-line" | "off-line";

/**
 * VICE checkpoint condition of a raster phase: "on-line" stops once the line is reached, "off-line" before it in the
 * frame. No line is above line 0, so there the frame starts with line 0 itself and every other line is "off-line".
 */
export function rasterCondition(line: number, phase: RasterPhase): string {
  const value = `$${Math.max(line, 1).toString(16).toUpperCase().padStart(4, "0")}`;
  return (phase === "on-line") === (line > 0) ? `RL >= ${value}` : `RL < ${value}`;
}

/** VICE checkpoint condition: the 16-bit counter at `address` holds `value`. */
export function counterCondition(address: number, value: number): string {
  const digits = (number: number, width: number) => `$${number.toString(16).toUpperCase().padStart(width, "0")}`;
  const byte = (at: number, wanted: number) => `( @cpu:${digits(at & 0xffff, 4)} == ${digits(wanted, 2)} )`;
  return `${byte(address, value & 0xff)} && ${byte(address + 1, (value >> 8) & 0xff)}`;
}

export function describeFrameClock(clock: ResolvedFrameClock): string {
  return clock.kind === "address"
    ? `${clock.label} ($${clock.address.toString(16).toUpperCase().padStart(4, "0")})`
    : `raster line ${clock.line}`;
}
