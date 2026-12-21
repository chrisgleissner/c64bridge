/**
 * Consecutive video frames from VICE. A free-running emulator goes on for several frames between two Display Get
 * commands, so a smooth scroller would look like one that jumps. This capture stops the CPU once per frame with the
 * raster clock of c64_test and reads the picture there.
 */
import type { ViceBackend } from "../device.js";
import type { ViceClient } from "../vice/viceClient.js";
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

export async function captureConsecutiveViceFrames(backend: ViceBackend, count: number, signal?: AbortSignal): Promise<Display[]> {
  if (backend.debugSessionOpen()) {
    throw new FramesNotSteppedError("a debugger checkpoint is set, which a step per frame would hit.");
  }
  return await backend.withExclusiveMonitor(async (client) => {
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
