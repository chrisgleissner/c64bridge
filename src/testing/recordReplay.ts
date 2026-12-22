/**
 * Recording a timeline: the run loop of a scenario, with the joystick ports sampled at every
 * frame-clock stop instead of assertions evaluated.
 *
 * The state read at stop N is the state that the code saw between stop N - 1 and stop N, which is
 * the state a step at frame N - 1 applies. A change seen at stop N is therefore recorded at frame
 * N - 1 (at frame 0 for stops 0 and 1). Replaying the timeline gives the program the same input at
 * the same frame. The timeline ends with assertions on the final state (picture hash, and th_frame
 * when the program has the test hook), so a replay that does not reach the same final state fails.
 */
import {
  JOY_DIRECTIONS,
  ScenarioValidationError,
  planScenario,
  type JoyDirection,
  type ScenarioDriver,
  type Step,
  type StepInput,
} from "./scenario.js";

export interface RecordOptions {
  /** Number of frames to record: stops 0 to frames - 1. */
  readonly frames: number;
  /** Input steps applied while recording (scripted capture); live input is sampled as well. */
  readonly stimulus?: readonly Step[];
  readonly symbols?: ReadonlyMap<string, number>;
  readonly signal?: AbortSignal;
  readonly onFrame?: (frame: number, lastFrame: number) => void;
}

export interface RecordResult {
  readonly timeline: Step[];
  readonly framesRun: number;
  readonly finalFrame: number;
  readonly finalHash: string;
}

/** Directions held in an active-low port byte (bits 0 to 4: up, down, left, right, fire). */
export function directionsOfByte(byte: number): JoyDirection[] {
  return JOY_DIRECTIONS.filter((_, bit) => (byte & (1 << bit)) === 0);
}

export async function recordScenario(driver: ScenarioDriver, options: RecordOptions): Promise<RecordResult> {
  const stimulus = options.stimulus ?? [];
  for (const [index, step] of stimulus.entries()) {
    if (!step.input || step.assert || step.capture) {
      throw new ScenarioValidationError(`$.timeline[${index}]: a recording stimulus holds input steps only.`, `$.timeline[${index}]`);
    }
  }
  const symbols = options.symbols ?? new Map<string, number>();
  const last = options.frames - 1;
  const plan = planScenario(stimulus, "exact", options.frames);
  const joyAddress = symbols.get("th_joy");
  const frameAddress = symbols.get("th_frame");

  const steps: Array<{ frame: number; input: { joy1?: JoyDirection[]; joy2?: JoyDirection[]; key?: string } }> = [];
  let port2 = 0xff;
  let port1 = 0xff;
  const record = (frame: number, joy2: number, joy1: number) => {
    const changed: { joy1?: JoyDirection[]; joy2?: JoyDirection[] } = {};
    if ((joy2 & 0x1f) !== (port2 & 0x1f)) changed.joy2 = directionsOfByte(joy2);
    if ((joy1 & 0x1f) !== (port1 & 0x1f)) changed.joy1 = directionsOfByte(joy1);
    port2 = joy2;
    port1 = joy1;
    if (changed.joy1 === undefined && changed.joy2 === undefined) return;
    const existing = steps.find((step) => step.frame === frame);
    if (existing) Object.assign(existing.input, changed);
    else steps.push({ frame, input: changed });
  };

  let runError: unknown;
  let finalHash = "";
  let finalFrameValue: number | undefined;
  try {
    await driver.start(plan);
    for (let frame = 0; frame <= last; frame += 1) {
      options.signal?.throwIfAborted();
      await driver.waitForFrame(frame);
      options.onFrame?.(frame, last);
      // The hook's th_joy holds the poll result; without it the CIA port registers are read.
      const sample = joyAddress !== undefined
        ? await driver.observer.readMemory(joyAddress, 2)
        : await driver.observer.readIo(0xdc00, 2);
      record(Math.max(0, frame - 1), sample[0]!, sample[1]!);
      if (frame === last) {
        finalHash = await driver.observer.frameHash();
        if (frameAddress !== undefined) {
          const bytes = await driver.observer.readMemory(frameAddress, 2);
          finalFrameValue = bytes[0]! | (bytes[1]! << 8);
        }
        break;
      }
      const actions = plan.actions.get(frame);
      if (actions?.joy1 !== undefined) await driver.applyJoystick(1, actions.joy1);
      if (actions?.joy2 !== undefined) await driver.applyJoystick(2, actions.joy2);
      for (const text of actions?.keys ?? []) {
        await driver.typeKeys(text);
        // Typed keys cannot be sampled like the joystick ports, so they are taken from the stimulus.
        const existing = steps.find((step) => step.frame === frame && step.input.key === undefined);
        if (existing) existing.input.key = text;
        else steps.push({ frame, input: { key: text } });
      }
    }
  } catch (error) {
    runError = error;
  }
  try {
    await driver.finish();
  } catch (error) {
    if (runError === undefined) runError = error;
  }
  if (runError !== undefined) throw runError;

  const timeline: Step[] = steps.map((step) => ({ frame: step.frame, input: step.input }));
  timeline.push({
    frame: last,
    assert: [
      ...(finalFrameValue === undefined ? [] : [{ memory: { at: "th_frame", type: "u16" as const, equals: finalFrameValue } }]),
      { frameHash: finalHash },
    ],
  });
  return { timeline, framesRun: options.frames, finalFrame: last, finalHash };
}

export type { StepInput };
