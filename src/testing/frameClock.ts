/**
 * The frame clock of a scenario: what stops the machine once per frame.
 *
 * - `{ label }`: an exec checkpoint on the label's address. The program must execute that address
 *   once per frame (for example the first instruction of its frame interrupt).
 * - `{ rasterLine }`: an exec checkpoint over the whole address space with a VICE condition on the
 *   raster line `RL`. A frame starts at the first instruction at or after the line: the clock waits
 *   until the raster is above it (`RL < line`, a stop that is not a frame), then until `RL >= line`.
 *   `RL == line` would miss frames, because on a bad line with 8 sprites the VIC-II takes nearly all
 *   cycles and often no instruction starts there. Two stops per frame, independent of PAL or NTSC.
 */
import { ScenarioValidationError, type FrameClockSpec } from "./scenario.js";

export type ResolvedFrameClock =
  | { readonly kind: "address"; readonly address: number; readonly label: string }
  | { readonly kind: "raster"; readonly line: number };

/** Highest raster line of a PAL frame (312 lines); an NTSC frame ends at 262. */
export const MAX_RASTER_LINE = 311;

export function resolveFrameClock(spec: FrameClockSpec, symbols: ReadonlyMap<string, number>): ResolvedFrameClock {
  if ("label" in spec) {
    const address = symbols.get(spec.label);
    if (address === undefined) {
      throw new ScenarioValidationError(
        `$.frameClock.label: "${spec.label}" is not in the program's label file${symbols.size === 0 ? " (no label file was given or found)" : ""}.`,
        "$.frameClock.label",
      );
    }
    return { kind: "address", address, label: spec.label };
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

export function describeFrameClock(clock: ResolvedFrameClock): string {
  return clock.kind === "address"
    ? `${clock.label} ($${clock.address.toString(16).toUpperCase().padStart(4, "0")})`
    : `raster line ${clock.line}`;
}
