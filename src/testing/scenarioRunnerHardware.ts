/**
 * Ultimate 64 / C64 Ultimate driver for frame-synced scenarios, over REST.
 *
 * Exact mode needs the test hook (c64://gamedev/test-hook: labels th_frame, th_mode, th_tape). The
 * driver resets the machine, loads the PRG without starting it, writes the input tape into RAM,
 * sets th_mode to 1 and th_tape to the tape, then starts the program. The program replays the
 * tape itself, so input is exact. Assertions are placed by th_frame: the driver pauses the CPU,
 * reads th_frame, and evaluates the assertions of frame N only when it reads exactly N (the
 * machine then stands at the same point as at the frame-clock stop of frame N on VICE). When the
 * pause lands on a later frame, the run stops with a frame-clock failure that names both frames;
 * an exact result is never produced from a different frame.
 *
 * Tolerance mode runs without the hook: joystick input goes through REST (machine:input), frames
 * are counted from the wall clock (PAL, 50.125 Hz), and each assertion takes windowFrames.
 *
 * Not supported on hardware: frameHash assertions, captures and key input.
 */
import { screenLayoutFromRegisters } from "../device.js";
import { screenCodesToAscii } from "../petscii.js";
import type { MachineObserver } from "./assertions.js";
import { buildInputTape } from "./inputTape.js";
import { acquireOwnedPause, type OwnedPause } from "../tools/pauseGuard.js";
import {
  FrameClockTimeoutError,
  JOY_DIRECTIONS,
  ScenarioValidationError,
  type JoyDirection,
  type ResolvedMode,
  type ScenarioDriver,
  type ScenarioPlan,
} from "./scenario.js";
import { prgEntry } from "./scenarioRunnerVice.js";

/** The C64Client methods the driver uses; tests may wrap them. */
export interface HardwareMachine {
  readMemoryRaw(address: number, length: number, pinnedFacade?: unknown): Promise<Uint8Array>;
  writeMemoryRaw(address: number, bytes: Uint8Array | Buffer): Promise<void>;
  loadPrg(prg: Uint8Array | Buffer): Promise<{ success: boolean; details?: unknown }>;
  reset(): Promise<{ success: boolean; details?: unknown }>;
  injectKeyboardQueue(bytes: Uint8Array | Buffer | readonly number[]): Promise<unknown>;
  sendInputEvents(batch: { readonly events: readonly { readonly kind: "joystick"; readonly port: 1 | 2; readonly inputs: readonly string[]; readonly transition: "press" | "release" }[] }): Promise<unknown>;
}

export interface HardwareScenarioOptions {
  readonly program: Uint8Array;
  readonly symbols: ReadonlyMap<string, number>;
  /** RAM address of the input tape; default: the page after the end of the PRG. */
  readonly tapeAddress?: number;
  readonly signal?: AbortSignal;
  /** Time without progress of th_frame before a frame-clock failure. */
  readonly frameTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const PAL_FRAME_MS = 1000 / 50.125;
const DEFAULT_FRAME_TIMEOUT_MS = 5_000;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
/** Screen codes of "READY.". */
const READY_CODES = [0x12, 0x05, 0x01, 0x04, 0x19, 0x2e];
/** The tape must end below the I/O area. */
const TAPE_LIMIT = 0xd000;

export const HOOK_LABELS = ["th_frame", "th_mode", "th_tape"] as const;

export function hasTestHook(symbols: ReadonlyMap<string, number>): boolean {
  return HOOK_LABELS.every((label) => symbols.has(label));
}

export class FrameMissedError extends FrameClockTimeoutError {
  constructor(frame: number, observed: number) {
    super(frame, 0);
    this.message = `Frame ${frame} was missed: the machine was paused at th_frame ${observed}. Exact assertions are never evaluated at another frame; place the assertion later or use mode "tolerance" with windowFrames.`;
  }
}

export class HardwareScenarioDriver implements ScenarioDriver {
  readonly backend = "c64u";
  readonly modes: readonly ResolvedMode[];
  readonly observer: MachineObserver;

  private readonly machine: HardwareMachine;
  private readonly options: HardwareScenarioOptions;
  private readonly client: unknown;
  private mode: ResolvedMode = "tolerance";
  private pause: OwnedPause | undefined;
  private facade: unknown;
  private startedAt = 0;
  private readonly held: Record<1 | 2, Set<JoyDirection>> = { 1: new Set(), 2: new Set() };
  private usedInput = false;
  private lastRawFrame = 0;
  private wraps = 0;

  constructor(machine: HardwareMachine, options: HardwareScenarioOptions) {
    this.machine = machine;
    this.client = machine;
    this.options = options;
    this.modes = hasTestHook(options.symbols) ? ["exact", "tolerance"] : ["tolerance"];
    const driver = this;
    this.observer = {
      readMemory: (address, length) => driver.read(address, length),
      readIo: (address, length) => driver.read(address, length),
      readScreenText: () => driver.readScreenText(),
      frameHash: () => Promise.reject(new ScenarioValidationError("frameHash assertions need the vice backend.", "$.timeline")),
    };
  }

  private now(): number { return (this.options.now ?? Date.now)(); }
  private sleep(ms: number): Promise<void> { return (this.options.sleep ?? ((delay) => new Promise<void>((resolve) => setTimeout(resolve, delay))))(ms); }

  async start(plan: ScenarioPlan): Promise<void> {
    this.mode = plan.mode;
    if (plan.steps.some((step) => step.capture)) throw new ScenarioValidationError("captures need the vice backend.", "$.timeline");
    plan.steps.forEach((step, index) => {
      if (step.input?.key !== undefined) throw new ScenarioValidationError(`$.timeline[${index}].input.key: key input is not supported on hardware yet.`, `$.timeline[${index}].input.key`);
      step.assert?.forEach((assert, assertIndex) => {
        if ("frameHash" in assert) throw new ScenarioValidationError(`$.timeline[${index}].assert[${assertIndex}].frameHash: frameHash assertions need the vice backend.`, `$.timeline[${index}].assert[${assertIndex}].frameHash`);
      });
    });
    const { program, symbols } = this.options;
    if (program.length < 3) throw new Error("The PRG is shorter than 3 bytes.");
    const info = prgEntry(program);
    const end = info.load + program.length - 2;
    if (end > 0x10000) throw new Error("The PRG runs past $FFFF.");
    let tape: Uint8Array | undefined;
    let tapeAddress = 0;
    if (plan.mode === "exact") {
      tape = buildInputTape(plan.actions, plan.lastFrame);
      tapeAddress = this.options.tapeAddress ?? ((end + 0xff) & 0xff00) + 0x100;
      if (tapeAddress + tape.length > TAPE_LIMIT) {
        throw new ScenarioValidationError(
          `The input tape (${tape.length} bytes at $${tapeAddress.toString(16).toUpperCase()}) does not fit below $D000; pass program.tapeAddress.`,
          "$.program.tapeAddress",
        );
      }
    }
    const reset = await this.machine.reset();
    if (!reset.success) throw new Error(`The machine could not be reset: ${JSON.stringify(reset.details)}`);
    await this.waitForReady();
    const loaded = await this.machine.loadPrg(program);
    if (!loaded.success) throw new Error(`The PRG could not be loaded: ${JSON.stringify(loaded.details)}`);
    if (tape) {
      await this.machine.writeMemoryRaw(tapeAddress, tape);
      await this.machine.writeMemoryRaw(symbols.get("th_tape")!, Uint8Array.of(tapeAddress & 0xff, tapeAddress >> 8));
      await this.machine.writeMemoryRaw(symbols.get("th_frame")!, Uint8Array.of(0, 0));
      await this.machine.writeMemoryRaw(symbols.get("th_mode")!, Uint8Array.of(1));
    }
    const typed = info.load === 0x0801 ? "RUN\r" : `SYS${info.load}\r`;
    await this.machine.injectKeyboardQueue(Buffer.from(typed, "ascii"));
    this.startedAt = this.now();
  }

  private async waitForReady(): Promise<void> {
    const deadline = this.now() + (this.options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
    for (;;) {
      this.options.signal?.throwIfAborted();
      const screen = await this.machine.readMemoryRaw(0x0400, 1000);
      for (let row = 0; row < 25; row += 1) {
        const line = screen.subarray(row * 40, row * 40 + 40);
        if (READY_CODES.every((code, offset) => line[offset] === code)) return;
      }
      if (this.now() > deadline) throw new Error("The machine did not show the BASIC prompt after the reset.");
      await this.sleep(100);
    }
  }

  private async read(address: number, length: number): Promise<Uint8Array> {
    return this.machine.readMemoryRaw(address, length, this.facade);
  }

  /** th_frame, extended over the 16-bit wrap. */
  private async readFrame(): Promise<number> {
    const bytes = await this.read(this.options.symbols.get("th_frame")!, 2);
    const raw = bytes[0]! | (bytes[1]! << 8);
    if (raw < this.lastRawFrame - 0x8000) this.wraps += 1;
    this.lastRawFrame = raw;
    return this.wraps * 0x10000 + raw;
  }

  async waitForFrame(frame: number): Promise<void> {
    if (this.mode === "tolerance") {
      const wait = this.startedAt + frame * PAL_FRAME_MS - this.now();
      if (wait > 0) await this.sleep(wait);
      return;
    }
    await this.releasePause();
    const timeout = this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS;
    let progressAt = this.now();
    let seen = -1;
    for (;;) {
      this.options.signal?.throwIfAborted();
      const polled = await this.readFrame();
      if (polled !== seen) { seen = polled; progressAt = this.now(); }
      if (polled >= frame - 1) {
        // Hold the CPU: the frame counter read under the pause is the frame of the assertions.
        const held = await acquireOwnedPause(this.client);
        if (!held.result.success) throw new Error(`The machine could not be paused: ${JSON.stringify(held.result.details)}`);
        this.pause = held;
        this.facade = held.facade;
        const observed = await this.readFrame();
        if (observed === frame) return;
        await this.releasePause();
        if (observed > frame) throw new FrameMissedError(frame, observed);
      }
      if (this.now() - progressAt > timeout) {
        throw new FrameClockTimeoutError(frame, timeout, "th_frame does not advance; the program must call th_tick once per frame");
      }
    }
  }

  private async releasePause(): Promise<void> {
    const held = this.pause;
    if (!held) return;
    this.pause = undefined;
    this.facade = undefined;
    const released = await held.release();
    if (!released.success) throw new Error(`The machine could not be resumed: ${JSON.stringify(released.details)}`);
  }

  async applyJoystick(port: 1 | 2, activeLow: number): Promise<void> {
    // Exact mode: the tape written at the start already holds this input.
    if (this.mode === "exact") return;
    this.usedInput = true;
    const wanted = new Set(JOY_DIRECTIONS.filter((_, bit) => (activeLow & (1 << bit)) === 0));
    const current = this.held[port];
    const release = [...current].filter((direction) => !wanted.has(direction));
    const press = [...wanted].filter((direction) => !current.has(direction));
    const events = [
      ...(release.length ? [{ kind: "joystick" as const, port, inputs: release, transition: "release" as const }] : []),
      ...(press.length ? [{ kind: "joystick" as const, port, inputs: press, transition: "press" as const }] : []),
    ];
    if (events.length > 0) await this.machine.sendInputEvents({ events });
    this.held[port] = wanted;
  }

  async typeKeys(_text: string): Promise<void> {
    throw new ScenarioValidationError("key input is not supported on hardware yet.", "$.timeline");
  }

  async capture(): Promise<string> {
    throw new ScenarioValidationError("captures need the vice backend.", "$.timeline");
  }

  async finish(): Promise<void> {
    const errors: unknown[] = [];
    try { await this.releasePause(); } catch (error) { errors.push(error); }
    for (const port of [1, 2] as const) {
      if (!this.usedInput || this.held[port].size === 0) continue;
      try {
        await this.machine.sendInputEvents({ events: [{ kind: "joystick", port, inputs: [...this.held[port]], transition: "release" }] });
      } catch (error) { errors.push(error); }
    }
    if (errors.length > 0) throw errors[0];
  }

  private async readScreenText(): Promise<string> {
    const d018 = (await this.read(0xd018, 1))[0];
    const dd00 = (await this.read(0xdd00, 1))[0];
    const layout = screenLayoutFromRegisters(d018, dd00);
    const bytes = await this.read(layout.baseAddress, Math.min(1000, 0x10000 - layout.baseAddress));
    return screenCodesToAscii(bytes, { columns: 40, rows: 25, charset: layout.charset });
  }
}
