/**
 * Runs VICE through many video frames without waiting for each stop.
 *
 * VICE looks for monitor commands at the start of every video frame (monitor_vsync_hook in monitor/monitor.c), stops the
 * CPU when it has one and works through them up to an exit. A checkpoint stops the CPU in the same way. A driver that
 * answers each stop therefore waits for two processes to be scheduled at each one, several milliseconds on a busy
 * computer. Here the commands of many stops go out in one write: VICE takes one group of them at each stop, and the
 * emulation is all that remains to wait for.
 *
 * The emulated machine does not notice the stops: a frame lasts as many cycles with them as without.
 */

/** The commands of the monitor connection that a run needs. */
export interface RunAheadMonitor {
  /** Sends the commands of `fn` in one write; each of them may take up to `timeoutMs` to be answered. */
  batch<T>(fn: () => T, timeoutMs: number): T;
  exitMonitor(): Promise<void>;
}

/** Why and where the CPU stopped. A stop without a checkpoint is the start of a video frame. */
export interface RunStop {
  readonly clock: boolean;
  readonly brk: boolean;
  readonly pc?: number | undefined;
  readonly sp?: number | undefined;
  readonly line?: number | undefined;
}

export type RunOutcome = "complete" | "brk" | "timeout";

export interface RunAheadOptions {
  /** The longest time without a stop, or without a stop of the clock. */
  readonly timeoutMs: number;
  /** Only a stop of the clock shows that the program goes on; the starts of video frames do not. */
  readonly clockOnly: boolean;
  readonly signal?: AbortSignal | undefined;
}

/** Most stops of one write. The commands of a stop take about 40 bytes, so a write fits into the smallest socket buffer. */
export const MOST_STOPS = 300;
/** The commands wait in VICE until the emulation comes to them; a connection that breaks reports it by itself. */
export const BATCH_TIMEOUT_MS = 120_000;

/**
 * Keeps VICE from drawing its window again at each stop, and returns what puts the setting back. The window is drawn for
 * every stop by default (RefreshOnBreak), which takes three to four times as long as the emulation of the frame. The
 * picture that Display Get returns does not come from the window.
 */
export async function withoutRedraw(monitor: { resourceGet(name: string): Promise<{ readonly value: unknown }>; resourceSet(name: string, value: number): Promise<void> }): Promise<() => Promise<void>> {
  const name = "RefreshOnBreak";
  try {
    if (Number((await monitor.resourceGet(name)).value) !== 1) return async () => {};
    await monitor.resourceSet(name, 0);
    return () => monitor.resourceSet(name, 1);
  } catch {
    return async () => {}; // a VICE without the resource
  }
}

export class RunAhead {
  /** Every stop since the start of the run, in order. */
  readonly trail: RunStop[] = [];
  private update: (() => void) | undefined;

  /** To be called for every stopped event of VICE. */
  stopped(stop: RunStop): void {
    this.trail.push(stop);
    this.update?.();
  }

  /**
   * Sends each group and an exit; VICE executes the first one now and the others at the stops that follow. The CPU is
   * stopped at the end of a "complete" run. It runs after a "timeout", and after a "brk", which ends the wait when the
   * last exit is done, because a program that crashed does not come to the clock again.
   */
  async run(monitor: RunAheadMonitor, groups: ReadonlyArray<() => ReadonlyArray<Promise<unknown>>>, options: RunAheadOptions): Promise<RunOutcome> {
    const { signal, timeoutMs, clockOnly } = options;
    signal?.throwIfAborted();
    const sent: Promise<unknown>[] = [];
    let lastExit: Promise<void> | undefined;
    monitor.batch(() => {
      for (const group of groups) {
        sent.push(...group());
        lastExit = monitor.exitMonitor();
        sent.push(lastExit);
      }
    }, BATCH_TIMEOUT_MS);
    let cleanup = () => {};
    try {
      const outcome = await new Promise<RunOutcome>((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        let drained = false;
        let seen = 0;
        // VICE works off what it has; commands that follow the cancellation would time out behind it.
        const abort = () => void Promise.allSettled(sent).then(() => reject(signal?.reason));
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => resolve("timeout"), timeoutMs); };
        cleanup = () => { clearTimeout(timer); this.update = undefined; signal?.removeEventListener("abort", abort); };
        this.update = () => {
          const fresh = this.trail.slice(seen);
          seen = this.trail.length;
          if (fresh.some((stop) => stop.clock || !clockOnly)) arm();
          if (seen >= groups.length) resolve("complete");
          else if (drained && this.trail.some((stop) => stop.brk)) resolve("brk");
        };
        signal?.addEventListener("abort", abort, { once: true });
        arm();
        for (const command of sent) command.catch(reject);
        void lastExit?.then(() => { drained = true; this.update?.(); }, () => undefined);
        this.update();
      });
      signal?.throwIfAborted();
      return outcome;
    } finally {
      cleanup();
    }
  }
}

/** The frame that a program did not reach when it crashed at `stop`, for a raster clock at `line` that stopped last in frame `from`. */
export function crashFrameOfRaster(from: number, trail: readonly RunStop[], stop: number, line: number): number {
  const starts = trail.slice(0, stop).filter((entry) => !entry.clock && !entry.brk).length;
  // A video frame starts above the line of the clock: from the line on, the clock of this video frame has passed. (A
  // crash on the very line may have come just before the clock; it then counts as one frame later.)
  const passed = (trail[stop]?.line ?? line) >= line;
  return from + (passed ? starts + 1 : Math.max(1, starts));
}

/**
 * The first start of a video frame from which on the CPU never left the address of the last stop, counted from 1, or
 * undefined when it moved in the last frame.
 */
export function standsStillSince(trail: readonly RunStop[]): number | undefined {
  const last = trail[trail.length - 1];
  if (last?.pc === undefined) return undefined;
  let from = trail.length - 1;
  while (from > 0 && trail[from - 1]!.pc === last.pc) from -= 1;
  return from === trail.length - 1 ? undefined : from + 1;
}
