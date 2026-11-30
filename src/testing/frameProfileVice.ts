/**
 * VICE driver of profile_frame: stops the running program at the frame clock N + 2 times and feeds
 * the CPU history of each stop to the pure attribution in frameProfile.ts.
 */
import type { ViceCpuHistoryEntry, ViceRegisterMetadata } from "../vice/viceClient.js";
import { FrameProfileError, FrameProfiler, type FrameProfileReport, type RoutineRange } from "./frameProfile.js";
import type { ResolvedFrameClock } from "./frameClock.js";
import { ViceScenarioDriver, type ViceScenarioMonitor } from "./scenarioRunnerVice.js";
import type { ScenarioPlan } from "./scenario.js";

export interface ViceProfileMonitor extends ViceScenarioMonitor {
  cpuHistoryGet(count: number, memspace?: 0, metadata?: readonly ViceRegisterMetadata[]): Promise<ViceCpuHistoryEntry[]>;
  registersAvailable(memspace?: 0): Promise<ViceRegisterMetadata[]>;
}

/** VICE resource for the number of instructions the CPU history keeps (default 8192). */
export const HISTORY_RESOURCE = "MonitorChisLines";
/** One PAL frame holds at most 9,828 instructions of 2 cycles; the default 8192 can be too small. */
export const HISTORY_LINES = 16384;

export interface ProfileFramesOptions {
  readonly clock: ResolvedFrameClock;
  readonly frames: number;
  readonly routines: readonly RoutineRange[];
  readonly mainLoop?: number;
  readonly signal?: AbortSignal;
  readonly frameTimeoutMs?: number;
}

export async function profileFrames(monitor: ViceProfileMonitor, options: ProfileFramesOptions): Promise<FrameProfileReport> {
  const driver = new ViceScenarioDriver(monitor, {
    source: { kind: "running" },
    clock: options.clock,
    bootToBasic: async () => ({ promptOk: true }),
    captureDirectory: async () => { throw new Error("profile_frame takes no captures."); },
    ...(options.signal ? { signal: options.signal } : {}),
    firstFrameTimeoutMs: options.frameTimeoutMs ?? 5_000,
    ...(options.frameTimeoutMs ? { frameTimeoutMs: options.frameTimeoutMs } : {}),
  });
  let savedLines: number | undefined;
  let failure: unknown;
  let profiler: FrameProfiler | undefined;
  try {
    try {
      const current = await monitor.resourceGet(HISTORY_RESOURCE);
      const value = current.type === "int" ? current.value : Number(current.value);
      if (value < HISTORY_LINES) {
        await monitor.resourceSet(HISTORY_RESOURCE, HISTORY_LINES);
        savedLines = value;
      }
    } catch {
      // Without the resource the history keeps its built-in depth; a short history is reported as truncated frames.
    }
    const metadata = await monitor.registersAvailable(0);
    await driver.start({} as ScenarioPlan);
    profiler = new FrameProfiler(options.routines, options.mainLoop);
    let previousCount = HISTORY_LINES;
    for (let stop = 0; stop <= options.frames + 1; stop += 1) {
      await driver.waitForFrame(stop);
      let history: ViceCpuHistoryEntry[];
      try {
        history = await monitor.cpuHistoryGet(previousCount, 0, metadata);
      } catch (error) {
        throw new FrameProfileError(
          `The CPU history (Binary Monitor command 0x86) is not available: ${error instanceof Error ? error.message : String(error)}. profile_frame needs VICE 3.10 or later.`,
        );
      }
      if (!profiler.reaches(history) && previousCount < HISTORY_LINES) {
        history = await monitor.cpuHistoryGet(HISTORY_LINES, 0, metadata);
      }
      profiler.addStop(history);
      // Read about twice the instructions of this frame next time; a gap makes the next stop read the full depth.
      previousCount = Math.min(HISTORY_LINES, Math.max(512, (profiler.lastFrameInstructions || HISTORY_LINES / 2) * 2));
    }
  } catch (error) {
    failure = error;
  }
  // Both cleanup steps run even when the first fails.
  if (savedLines !== undefined) {
    try { await monitor.resourceSet(HISTORY_RESOURCE, savedLines); } catch (error) { failure ??= error; }
  }
  try { await driver.finish(); } catch (error) { failure ??= error; }
  if (failure) throw failure;
  return profiler!.report();
}
