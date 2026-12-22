/** Ends a controlled run close to the frames that were asked for, although VICE runs many times faster than a C64 in warp mode. */
import type { ControlledStop, CpuControl } from "../device.js";

/** The slowest clock of a C64, PAL. */
export const CYCLES_PER_MS = 985;

export interface Pace {
  /** Runs for at most `limitMs`, and no longer than the rest of the budget takes at the speed of the last run. */
  readonly run: (limitMs: number) => Promise<ControlledStop>;
  /** Tells how many cycles have passed since the start. */
  readonly reached: (cycles: number) => void;
}

/** The first run lasts a millisecond, because the speed is not known yet. */
export function paced(cpu: CpuControl, budget: number): Pace {
  let speed = budget;
  let done = 0;
  let last = { ms: 1, whole: false };
  return {
    async run(limitMs) {
      const ms = Math.min(limitMs, Math.max(1, Math.ceil((budget - done) / speed)));
      const stop = await cpu.run(ms);
      last = { ms, whole: !stop.stopped };
      return stop;
    },
    reached(cycles) {
      if (last.whole && cycles > done) speed = (cycles - done) / last.ms;
      done = cycles;
    },
  };
}
