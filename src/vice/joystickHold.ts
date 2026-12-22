/** Holds joystick lines of VICE for a number of C64 frames, so that the program sees the same press at any speed of the emulator. */
import type { ControlledStop, CpuControl } from "../device.js";
import { cyclesPerFrame, videoTiming, type VideoTiming } from "../debugger/timeline.js";
import { rasterCondition } from "../testing/frameClock.js";
import type { ViceClient } from "./viceClient.js";

export interface JoystickHold {
  /** Whole frames between press and release, counted by the raster line of the C64. */
  readonly frames: number;
  /** The same as time on the C64; in warp mode much more than the time that has passed here. */
  readonly heldMs: number;
  readonly standard: string;
  /** Why the hold ended before `durationMs`. */
  readonly interrupted?: "checkpoint" | "jam";
}

type HoldMonitor = Pick<ViceClient, "checkpointCreate" | "checkpointSetCondition" | "checkpointDelete" | "registersAvailable" | "registersGet" | "resourceGet">;

/** Half a frame takes 10 ms without warp; a busy computer needs longer. */
const HALF_FRAME_TIMEOUT_MS = 5_000;
/** Distance of the counted line from the start and the end of the frame, so that an instruction starts on both sides of it. */
const EDGE_LINES = 8;

const frameMs = (timing: VideoTiming): number => cyclesPerFrame(timing) / (timing.name === "PAL" ? 985.248 : 1022.727);

/** `press` and `release` drive the control port; `release` runs in any case. The frames count from the raster line of the press. */
export async function holdJoystick(
  client: HoldMonitor, cpu: CpuControl, durationMs: number, press: () => Promise<unknown>, release: () => Promise<unknown>, signal?: AbortSignal,
): Promise<JoystickHold> {
  const timing = await videoTiming(client);
  const wanted = Math.max(1, Math.round(durationMs / frameMs(timing)));
  const lineRegister = (await client.registersAvailable(0)).find((register) => register.name.toUpperCase() === "LIN")?.id;
  const current = (await client.registersGet(0)).find((register) => register.id === lineRegister)?.value ?? 0;
  const line = Math.min(timing.lines - EDGE_LINES, Math.max(EDGE_LINES, current));
  const { id } = await client.checkpointCreate({ start: 0x0000, end: 0xffff, stopOnHit: true, enabled: true, operations: { execute: true } });
  let frames = 0;
  let interrupted: { by: "checkpoint" | "jam"; stop: ControlledStop } | undefined;
  /** Runs to the next instruction in this part of the frame; false when something else stopped the CPU. */
  const reach = async (part: "off-line" | "on-line"): Promise<boolean> => {
    signal?.throwIfAborted();
    await client.checkpointSetCondition(id, rasterCondition(line, part));
    const stop = await cpu.run(HALF_FRAME_TIMEOUT_MS);
    const others = stop.checkpointIds.filter((other) => other !== id);
    if (others.length > 0 || stop.jammed) interrupted = { by: stop.jammed ? "jam" : "checkpoint", stop: { ...stop, checkpointIds: others } };
    else if (!stop.stopped) throw new Error(`VICE did not finish a frame within ${HALF_FRAME_TIMEOUT_MS / 1000} seconds; the joystick was released after ${frames} frame(s).`);
    return interrupted === undefined;
  };
  try {
    await press();
    while (frames < wanted && await reach("off-line") && await reach("on-line")) frames += 1;
  } finally {
    await client.checkpointDelete(id).finally(release);
  }
  if (interrupted?.by === "checkpoint") cpu.leaveStopped(interrupted.stop);
  return { frames, heldMs: Math.round(frames * frameMs(timing)), standard: timing.name, ...(interrupted ? { interrupted: interrupted.by } : {}) };
}
