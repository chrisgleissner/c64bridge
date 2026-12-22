/**
 * Consecutive video frames from VICE. A free-running emulator goes on for several frames between two Display Get
 * commands, so a smooth scroller would look like one that jumps.
 *
 * VICE looks for monitor commands once per video frame, at its start, when the picture of the last frame is complete.
 * The capture therefore keeps a queue of "read the picture, go on" in VICE, which works off one entry per frame and never
 * waits for this process (see viceRunAhead.ts). The cycle counter shows afterwards that no frame was left out. Where this is
 * not possible, the capture stops the CPU once per frame with the raster clock of c64_test and reads the picture there.
 */
import type { ViceBackend } from "../device.js";
import type { ViceClient } from "../vice/viceClient.js";
import { BATCH_TIMEOUT_MS, withoutRedraw } from "./viceRunAhead.js";
import { FrameClockTimeoutError } from "./scenario.js";
import type { ScenarioPlan } from "./scenario.js";
import { ViceScenarioDriver } from "./scenarioRunnerVice.js";

type Display = Awaited<ReturnType<ViceClient["displayGet"]>>;

/**
 * VICE draws into the picture while the raster moves. On this line the last frame is complete and the next one has not
 * begun to be displayed, on PAL (rows 16 to 287) and on NTSC (rows 28 to 262, then 0 to 11).
 */
export const PICTURE_COMPLETE_LINE = 13;

const FRAME_TIMEOUT_MS = 5_000;

/** The frames could not be stepped; the message says why, in a sentence for the user. */
export class FramesNotSteppedError extends Error {}

/** CPU cycles of a video frame for each value of the VICE resource MachineVideoStandard: PAL, NTSC, old NTSC, PAL-N. */
const FRAME_CYCLES: Readonly<Record<number, number>> = { 1: 312 * 63, 2: 263 * 65, 3: 262 * 64, 4: 312 * 65 };

/**
 * Frames that wait in VICE. It must not run out of them while this process does not get the processor: the last 128 take half a
 * second at the least, and a gap shows in the cycle counter. A cancelled capture has to wait for the queue.
 */
const QUEUED_FRAMES = 160;
const REFILL_FRAMES = 32;

/** The pictures of the next `count` video frames, or undefined when VICE could not be proven to have shown each of them. */
async function captureQueued(client: ViceClient, count: number, signal?: AbortSignal): Promise<Display[] | undefined> {
  if (!client.holdsBatch) return undefined;
  const cycle = async () => (await client.cpuHistoryGet(1)).pop()?.cycle;
  let frameCycles: number | undefined;
  try {
    frameCycles = FRAME_CYCLES[Number((await client.resourceGet("MachineVideoStandard")).value)];
    if (frameCycles === undefined || await cycle() === undefined) return undefined;
  } catch {
    return undefined; // VICE 3.9 has no CPU history
  }
  const cycles: Array<Promise<bigint | undefined>> = [];
  const pictures: Array<Promise<Display>> = [];
  const commands: Promise<unknown>[] = [];
  const queue = (frames: number) => client.batch(() => {
    for (let added = 0; added < frames && pictures.length < count; added += 1) {
      commands.push(client.exitMonitor());
      const picture = client.displayGet({});
      pictures.push(picture);
      commands.push(picture);
      if (pictures.length === 1 || pictures.length === count) { cycles.push(cycle()); commands.push(cycles[cycles.length - 1]!); }
    }
  }, BATCH_TIMEOUT_MS);
  const captured: Display[] = [];
  const restoreRedraw = await withoutRedraw(client);
  try {
    signal?.throwIfAborted();
    queue(QUEUED_FRAMES);
    for (let frame = 0; frame < count; frame += 1) {
      captured.push(await pictures[frame]!);
      signal?.throwIfAborted();
      if (pictures.length < count && pictures.length - frame <= QUEUED_FRAMES - REFILL_FRAMES) queue(REFILL_FRAMES);
    }
  } finally {
    // VICE works off what it has; the connection must not close before that.
    await Promise.allSettled(commands);
    await restoreRedraw();
  }
  if (captured.some((picture) => picture.pixels.length === 0)) throw new FramesNotSteppedError("VICE has not rendered a picture yet.");
  const [first, last] = [await cycles[0], await cycles[cycles.length - 1]];
  const passed = Number(last! - first!);
  return Math.abs(passed - (count - 1) * frameCycles) < frameCycles / 4 ? captured : undefined;
}

export async function captureConsecutiveViceFrames(backend: ViceBackend, count: number, signal?: AbortSignal): Promise<Display[]> {
  if (backend.debugSessionOpen()) {
    throw new FramesNotSteppedError("a debugger checkpoint is set, which a step per frame would hit.");
  }
  return await backend.withExclusiveMonitor(async (client) => {
    const queued = await captureQueued(client, count, signal);
    if (queued) return queued;
    const driver = new ViceScenarioDriver(client, {
      source: { kind: "running" },
      clock: { kind: "raster", line: PICTURE_COMPLETE_LINE },
      bootToBasic: async () => { throw new Error("A capture does not start the machine."); },
      captureDirectory: async () => { throw new Error("A capture writes no files."); },
      firstFrameTimeoutMs: FRAME_TIMEOUT_MS,
      frameTimeoutMs: FRAME_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const pictures: Display[] = [];
    let failure: unknown;
    try {
      await driver.start({} as ScenarioPlan);
      for (let frame = 0; frame < count; frame += 1) {
        await driver.waitForFrame(frame);
        const picture = await client.displayGet({});
        if (picture.pixels.length === 0) throw new FramesNotSteppedError("VICE has not rendered a picture yet.");
        pictures.push(picture);
      }
    } catch (error) {
      failure = error instanceof FrameClockTimeoutError
        ? new FramesNotSteppedError(`the CPU executed no instruction for ${FRAME_TIMEOUT_MS / 1000} s; it has probably jammed.`)
        : error;
    }
    try { await driver.finish(); } catch (error) { failure ??= error; }
    if (failure !== undefined) throw failure;
    return pictures;
  });
}
