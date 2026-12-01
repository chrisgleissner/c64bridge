/**
 * Ultimate 64 / C64 Ultimate driver for frame-synced scenarios, over REST.
 *
 * Exact mode needs the test hook (c64://gamedev/test-hook: labels th_frame, th_mode, th_tape,
 * th_halt). The driver resets the machine, loads the PRG without starting it, writes the input tape
 * into RAM, sets th_mode to 1, th_tape to the tape and th_halt to the first assertion frame, then
 * starts the program. The program replays the tape itself, so input is exact. Only frames with
 * assertions halt; input frames are on the tape.
 *
 * th_tick spins while th_frame equals th_halt, so the CPU stands at the start of the frame tick of
 * frame N, the same point as the frame-clock stop of frame N on VICE, while the driver reads memory.
 * th_frame reads N one frame before th_tick halts (the frame tick of frame N - 1 increments it), so
 * the driver waits two frames after it first reads N before it reads anything else. It releases the
 * CPU by writing the next assertion frame (or $FFFF) to th_halt. th_tick then waits for the raster
 * line it halted on and acknowledges the raster interrupt that latched during the halt, so the game
 * sees no extra frame tick. If th_frame is past the target when the driver reads it, the run stops
 * with a frame-clock failure naming both frames.
 *
 * Tolerance mode runs without the hook: joystick input goes through REST (machine:input), frames
 * are counted from the wall clock (PAL, 50.125 Hz), and each assertion takes windowFrames. When the
 * program has th_frame, frame 0 starts at the first change of th_frame; otherwise at the moment
 * the start command was sent, which is reported in the result notes.
 *
 * Not supported on hardware: frameHash assertions, captures and key input.
 */
import { unsupportedAudioFields, type CapturedAudio } from "../audio/audioAssertion.js";
import { screenLayoutFromRegisters } from "../device.js";
import { screenCodesToAscii } from "../petscii.js";
import type { MachineObserver } from "./assertions.js";
import { buildInputTape } from "./inputTape.js";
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
  readMemoryRaw(address: number, length: number): Promise<Uint8Array>;
  writeMemoryRaw(address: number, bytes: Uint8Array | Buffer): Promise<void>;
  loadPrg(prg: Uint8Array | Buffer): Promise<{ success: boolean; details?: unknown }>;
  reset(): Promise<{ success: boolean; details?: unknown }>;
  injectKeyboardQueue(bytes: Uint8Array | Buffer | readonly number[]): Promise<unknown>;
  sendInputEvents(batch: { readonly events: readonly { readonly kind: "joystick"; readonly port: 1 | 2; readonly inputs: readonly string[]; readonly transition: "press" | "release" }[] }): Promise<unknown>;
}

/**
 * Default address of the input tape: the second page boundary after the end of the PRG (`end` is
 * exclusive) or, when the project declares segments, after the highest segment end (inclusive).
 * Without segments it assumes that nothing uses the RAM after the PRG.
 */
export function defaultTapeAddress(end: number, reservedEnd?: number): number {
  const from = reservedEnd !== undefined ? Math.max(end, reservedEnd + 1) : end;
  return ((from + 0xff) & 0xff00) + 0x100;
}

export interface HardwareScenarioOptions {
  readonly program: Uint8Array;
  readonly symbols: ReadonlyMap<string, number>;
  /** RAM address of the input tape; default: see defaultTapeAddress. */
  readonly tapeAddress?: number;
  /** Highest address the program declares (the end of its last project segment), when known. */
  readonly reservedEnd?: number;
  readonly signal?: AbortSignal;
  /** Time without progress of th_frame before a frame-clock failure. */
  readonly frameTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  /** Captured audio of the machine (the audio stream); without it, audio assertions are rejected. */
  readonly captureAudio?: () => Promise<CapturedAudio>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Pause between two reads of th_frame; default 5 ms. */
  readonly pollMs?: number;
  /** Wait after th_frame first reads a halt frame, until th_tick has reached the halt; default two PAL frames. */
  readonly haltSettleMs?: number;
}

const PAL_FRAME_MS = 1000 / 50.125;
const DEFAULT_FRAME_TIMEOUT_MS = 5_000;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
/** Screen codes of "READY.". */
const READY_CODES = [0x12, 0x05, 0x01, 0x04, 0x19, 0x2e];
/** The tape must end below the I/O area. */
const TAPE_LIMIT = 0xd000;

export const HOOK_LABELS = ["th_frame", "th_mode", "th_tape", "th_halt"] as const;
const DEFAULT_POLL_MS = 5;
/** th_tick reaches the halt at most one frame after th_frame reads the halt frame; two PAL frames leave a margin. */
const HALT_SETTLE_MS = Math.ceil(2 * PAL_FRAME_MS);
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 20_000;
/** th_halt value that never halts; frames from $FFFF on cannot be halted at. */
const NEVER_HALT = 0xffff;
/** Address ranges of the hook labels that a tape must not overlap: label and size in bytes. */
const HOOK_RANGES: ReadonlyArray<readonly [string, number]> = [
  ["th_frame", 2], ["th_mode", 1], ["th_tape", 2], ["th_halt", 2], ["th_joy", 2], ["th_run", 3], ["th_line", 3], ["th_wait", 2],
];

export function hasTestHook(symbols: ReadonlyMap<string, number>): boolean {
  return HOOK_LABELS.every((label) => symbols.has(label));
}

export class FrameMissedError extends FrameClockTimeoutError {
  constructor(frame: number, observed: number) {
    super(frame, 0);
    this.message = `Frame ${frame} was missed: th_frame already reads ${observed}. Exact assertions are never evaluated at another frame; check that th_tick halts on th_halt (c64://gamedev/test-hook) or use mode "tolerance" with windowFrames.`;
  }
}

export class HardwareScenarioDriver implements ScenarioDriver {
  readonly backend = "c64u";
  readonly modes: readonly ResolvedMode[];
  readonly observer: MachineObserver;

  private readonly machine: HardwareMachine;
  private readonly options: HardwareScenarioOptions;
  private mode: ResolvedMode = "tolerance";
  /** Assertion frames of an exact run, ascending; the CPU halts at each in turn. */
  private targets: number[] = [];
  /** Frame the CPU is halted at (th_halt equals th_frame), until release(). */
  private halted: number | undefined;
  private exactStarted = false;
  private startedAt = 0;
  /** Facts about how frames were counted, for the result. */
  readonly notes: string[] = [];
  private readonly held: Record<1 | 2, Set<JoyDirection>> = { 1: new Set(), 2: new Set() };
  private usedInput = false;
  private progressed = false;

  constructor(machine: HardwareMachine, options: HardwareScenarioOptions) {
    this.machine = machine;
    this.options = options;
    this.modes = hasTestHook(options.symbols) ? ["exact", "tolerance"] : ["tolerance"];
    const driver = this;
    this.observer = {
      readMemory: (address, length) => driver.read(address, length),
      readIo: (address, length) => driver.read(address, length),
      readScreenText: () => driver.readScreenText(),
      frameHash: () => Promise.reject(new ScenarioValidationError("frameHash assertions need the vice backend.", "$.timeline")),
      ...(options.captureAudio ? { captureAudio: options.captureAudio } : {}),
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
        if ("audio" in assert) {
          const where = `$.timeline[${index}].assert[${assertIndex}].audio`;
          if (!this.options.captureAudio) throw new ScenarioValidationError(`${where}: audio assertions need captured audio, which is not available.`, where);
          const field = unsupportedAudioFields(assert.audio, "hardware")[0];
          if (field) throw new ScenarioValidationError(`${where}.${field}: ${field} cannot be measured on hardware (the captured audio is the mix of all voices).`, `${where}.${field}`);
        }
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
      this.targets = [...new Set(plan.asserts.map((entry) => entry.frame))].sort((a, b) => a - b);
      const beyond = this.targets.find((frame) => frame >= NEVER_HALT);
      if (beyond !== undefined) {
        throw new ScenarioValidationError(`Exact mode on hardware halts at frames up to ${NEVER_HALT - 1}; an assertion is at frame ${beyond}.`, "$.timeline");
      }
      tape = buildInputTape(plan.actions, plan.lastFrame);
      tapeAddress = this.options.tapeAddress ?? defaultTapeAddress(end, this.options.reservedEnd);
      this.checkTape(tapeAddress, tape.length, info.load, end, this.options.tapeAddress !== undefined);
    }
    const reset = await this.machine.reset();
    if (!reset.success) throw new Error(`The machine could not be reset: ${JSON.stringify(reset.details)}`);
    await this.waitForReady();
    const loaded = await this.machine.loadPrg(program);
    if (!loaded.success) throw new Error(`The PRG could not be loaded: ${JSON.stringify(loaded.details)}`);
    const hasFrame = symbols.has("th_frame");
    if (tape) {
      this.exactStarted = true;
      await this.machine.writeMemoryRaw(tapeAddress, tape);
      await this.machine.writeMemoryRaw(symbols.get("th_tape")!, Uint8Array.of(tapeAddress & 0xff, tapeAddress >> 8));
      await this.machine.writeMemoryRaw(symbols.get("th_frame")!, Uint8Array.of(0, 0));
      await this.writeHalt(this.targets[0] ?? NEVER_HALT);
      await this.machine.writeMemoryRaw(symbols.get("th_mode")!, Uint8Array.of(1));
    } else if (hasFrame) {
      await this.machine.writeMemoryRaw(symbols.get("th_frame")!, Uint8Array.of(0, 0));
    }
    const typed = info.load === 0x0801 ? "RUN\r" : `SYS${info.load}\r`;
    await this.machine.injectKeyboardQueue(Buffer.from(typed, "ascii"));
    this.startedAt = this.now();
    if (plan.mode === "tolerance") {
      if (hasFrame) {
        // Frame 0 starts at the first frame tick, not at the start command.
        await this.waitForFrameChange();
        this.startedAt = this.now();
      } else {
        this.notes.push("Frames are counted from the moment the start command was sent; the program starts some frames later (BASIC RUN or SYS, about 2 to 30 frames), so give assertions a windowFrames of at least that.");
      }
    }
  }

  /** The tape must lie in RAM above the system areas and overlap neither the PRG nor a hook label. */
  private checkTape(address: number, length: number, load: number, end: number, explicit: boolean): void {
    const where = "$.program.tapeAddress";
    const hex = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
    const fail = (message: string): never => { throw new ScenarioValidationError(`${where}: ${message}`, where); };
    const tapeEnd = address + length;
    if (address < 0x0400) fail(`${hex(address)} is in the zero page, stack or KERNAL work area; use $0400 or above.`);
    if (tapeEnd > TAPE_LIMIT) fail(`the input tape (${length} bytes at ${hex(address)}) does not fit below $D000; pass program.tapeAddress.`);
    const overlaps = (from: number, to: number) => address < to && from < tapeEnd;
    if (overlaps(load, end)) fail(`the input tape at ${hex(address)}-${hex(tapeEnd - 1)} overlaps the PRG at ${hex(load)}-${hex(end - 1)}.`);
    const reserved = this.options.reservedEnd;
    if (reserved !== undefined && overlaps(load, reserved + 1)) {
      fail(`the input tape at ${hex(address)}-${hex(tapeEnd - 1)} overlaps the project segments at ${hex(load)}-${hex(reserved)}.`);
    }
    for (const [label, size] of HOOK_RANGES) {
      const at = this.options.symbols.get(label);
      if (at !== undefined && overlaps(at, at + size)) fail(`the input tape at ${hex(address)}-${hex(tapeEnd - 1)} overlaps ${label} (${hex(at)}).${explicit ? "" : " Pass program.tapeAddress."}`);
    }
  }

  private async writeHalt(frame: number): Promise<void> {
    await this.machine.writeMemoryRaw(this.options.symbols.get("th_halt")!, Uint8Array.of(frame & 0xff, frame >> 8));
  }

  /** Waits for th_frame to leave 0: the first frame tick of the program. */
  private async waitForFrameChange(): Promise<void> {
    const deadline = this.now() + DEFAULT_FIRST_FRAME_TIMEOUT_MS;
    while ((await this.readFrame()) === 0) {
      this.options.signal?.throwIfAborted();
      if (this.now() > deadline) throw new FrameClockTimeoutError(0, DEFAULT_FIRST_FRAME_TIMEOUT_MS, "th_frame does not advance; the program must call th_tick once per frame");
      await this.sleep(this.options.pollMs ?? DEFAULT_POLL_MS);
    }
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
    return this.machine.readMemoryRaw(address, length);
  }

  private async readFrame(): Promise<number> {
    const bytes = await this.read(this.options.symbols.get("th_frame")!, 2);
    return bytes[0]! | (bytes[1]! << 8);
  }

  /** Lets the CPU go on from the frame it is halted at: th_halt becomes the next assertion frame, or never. */
  private async release(): Promise<void> {
    const at = this.halted;
    if (at === undefined) return;
    this.halted = undefined;
    await this.writeHalt(this.targets.find((frame) => frame > at) ?? NEVER_HALT);
  }

  async waitForFrame(frame: number): Promise<void> {
    if (this.mode === "tolerance") {
      const wait = this.startedAt + frame * PAL_FRAME_MS - this.now();
      if (wait > 0) await this.sleep(wait);
      return;
    }
    await this.release();
    // Frames without assertions do not halt; their input is on the tape.
    if (!this.targets.includes(frame)) return;
    const timeout = this.progressed ? this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS : DEFAULT_FIRST_FRAME_TIMEOUT_MS;
    let progressAt = this.now();
    let seen = -1;
    for (;;) {
      this.options.signal?.throwIfAborted();
      const observed = await this.readFrame();
      if (observed === frame) {
        // th_frame reads N from the frame tick of frame N - 1 on, while the game logic of frame N - 1
        // may still run. th_tick halts in the next frame tick, at most one frame later.
        await this.sleep(this.options.haltSettleMs ?? HALT_SETTLE_MS);
        const settled = await this.readFrame();
        if (settled !== frame) throw new FrameMissedError(frame, settled);
        // th_tick spins at this frame: memory read now is the state that frames 0 to frame - 1 produced.
        this.halted = frame;
        this.progressed = true;
        return;
      }
      if (observed > frame) throw new FrameMissedError(frame, observed);
      if (observed !== seen) { seen = observed; progressAt = this.now(); this.progressed = this.progressed || observed > 0; }
      if (this.now() - progressAt > timeout) {
        throw new FrameClockTimeoutError(frame, timeout, "th_frame does not advance; the program must call th_tick once per frame");
      }
      await this.sleep(this.options.pollMs ?? DEFAULT_POLL_MS);
    }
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
    // The CPU must never stay halted: th_halt goes back to "never".
    if (this.exactStarted) {
      try { await this.writeHalt(NEVER_HALT); } catch (error) { errors.push(error); }
    }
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
