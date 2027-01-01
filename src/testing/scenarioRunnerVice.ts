/**
 * VICE driver for frame-synced scenarios (exact mode).
 *
 * The driver owns one Binary Monitor connection for the whole run; no other monitor command
 * interleaves. Start: reset to the BASIC prompt (or restore a snapshot), copy the PRG into RAM, arm
 * the frame clock, type RUN or SYS. Each frame: let the CPU run until the frame-clock checkpoint
 * stops it; the machine is then frozen while the run loop applies joystick and keyboard input and
 * reads memory, I/O, the screen and the picture. Because input is applied only while the CPU is
 * stopped at the frame clock, the emulated machine sees the same input at the same point of every
 * frame, independent of host timing: two runs from the same start give the same values.
 *
 * VICE 3.10 has no monitor command for warp mode; the driver sets the older WarpMode resource
 * when it exists and otherwise relies on the launch option (-warp).
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { screenLayoutFromRegisters } from "../device.js";
import { screenCodesToAscii } from "../petscii.js";
import { encodeIndexedPng } from "../assets/framePng.js";
import type {
  ViceCheckpoint,
  ViceCheckpointCreateOptions,
  ViceCpuHistoryEntry,
  ViceDisplaySnapshot,
  ViceRegisterMetadata,
  ViceRegisterValue,
  ViceResourceValue,
} from "../vice/viceClient.js";
import { diagnoseBrk, diagnoseCrash, jamAt, KERNAL_BRK_HANDLER, waitsForKey, type CrashReport } from "./crashDiagnosis.js";
import type { FuzzDriver } from "./fuzz.js";
import { visiblePicture, type BorderFrame } from "./borderProfile.js";
import { unsupportedAudioFields } from "../audio/audioAssertion.js";
import type { MachineObserver } from "./assertions.js";
import { loadIntoViceRam, readViceBank } from "../vice/memoryBanks.js";
import { counterCondition, rasterCondition, type ResolvedFrameClock } from "./frameClock.js";
import { crashFrameOfRaster, MOST_STOPS, RunAhead, standsStillSince, withoutRedraw, type RunAheadMonitor, type RunOutcome } from "./viceRunAhead.js";
import { FrameClockTimeoutError, ProgramCrashError, ScenarioValidationError, type ResolvedMode, type ScenarioDriver, type ScenarioPlan } from "./scenario.js";

/** The Binary Monitor commands the driver uses; ViceClient implements it, tests pass a fake. */
export interface ViceScenarioMonitor {
  readonly cpuRunning: boolean;
  setUnsolicitedHandler(handler: (type: number, frame: Buffer) => void): void;
  decodeCheckpoint(frame: Buffer): ViceCheckpoint;
  memGet(start: number, end: number): Promise<Buffer>;
  memGetBank(start: number, end: number, bankId: number): Promise<Buffer>;
  memSet(start: number, payload: Buffer, bankId?: number): Promise<void>;
  banksAvailable(): Promise<Array<{ readonly id: number; readonly name: string }>>;
  checkpointCreate(options: ViceCheckpointCreateOptions): Promise<ViceCheckpoint>;
  checkpointDelete(id: number): Promise<void>;
  checkpointSetCondition(id: number, expression: string): Promise<void>;
  /** These four let the machine run through many frames without a wait for each stop (see viceRunAhead.ts). */
  readonly holdsBatch?: boolean;
  batch?<T>(fn: () => T, timeoutMs: number): T;
  checkpointToggle?(id: number, enabled: boolean): Promise<void>;
  decodeRegisters?(frame: Buffer): ViceRegisterValue[];
  exitMonitor(): Promise<void>;
  joyportSet(port: 1 | 2, activeLowMask: number): Promise<void>;
  keyboardFeed(text: string): Promise<void>;
  resourceGet(name: string): Promise<ViceResourceValue>;
  resourceSet(name: string, value: string | number): Promise<void>;
  displayGet(): Promise<ViceDisplaySnapshot>;
  undumpSnapshot(filename: string): Promise<number>;
  /** VICE 3.10 and later; fuzz coverage and crash diagnosis use these three. */
  cpuHistoryGet?(count: number, memspace?: 0, metadata?: readonly ViceRegisterMetadata[]): Promise<ViceCpuHistoryEntry[]>;
  registersAvailable?(memspace?: 0): Promise<ViceRegisterMetadata[]>;
  registersGet?(memspace?: 0): Promise<ViceRegisterValue[]>;
  /** 0 = soft, 1 = hard reset (power cycle: RAM is initialised again). */
  reset?(type?: 0 | 1): Promise<void>;
}

export type ViceProgramSource =
  | { readonly kind: "prg"; readonly bytes: Uint8Array }
  | { readonly kind: "snapshot"; readonly path: string }
  /** The program already runs: only arm the frame clock (profile_frame). */
  | { readonly kind: "running" };

export interface ViceScenarioOptions {
  readonly source: ViceProgramSource;
  readonly clock: ResolvedFrameClock;
  /** Resets the machine and waits for READY with the CPU left stopped; resetAndWaitForBasic in production. */
  readonly bootToBasic: () => Promise<{ promptOk: boolean; stopped?: boolean }>;
  /** Types keys instead of VICE's own keyboard feed. */
  readonly typeKeys?: (text: string) => Promise<void>;
  /** Loads a snapshot without harm to an attached disk image; ViceBackend.loadSnapshot in production. */
  readonly loadSnapshot?: (file: string) => Promise<number>;
  /** Directory for captures, created on first use. */
  readonly captureDirectory: () => Promise<string>;
  readonly signal?: AbortSignal;
  readonly firstFrameTimeoutMs?: number;
  readonly frameTimeoutMs?: number;
  /** Labels by address and the program's code range, for the crash diagnosis of a fuzz run. */
  /** Hard-reset the machine before loading the PRG, so that RAM outside the program is the same at every start. */
  readonly hardReset?: boolean;
  readonly addressSymbols?: ReadonlyMap<number, string>;
  readonly codeRange?: { readonly start: number; readonly end: number };
}

/** VICE joyport device "I/O simulation": the only device the 0xA2 joyport command drives. */
export const VICE_JOYPORT_IO_SIMULATION = 37;
/** The device VICE has on both control ports by default (JOYPORT_ID_JOYSTICK). */
const VICE_JOYPORT_JOYSTICK = 1;
const BASIC_START = 0x0801;
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 20_000;
const DEFAULT_FRAME_TIMEOUT_MS = 5_000;
/** Last raster line of an NTSC (6567R8) frame. */
const NTSC_LAST_LINE = 262;
/** VICE starts a video frame on line 0, or on NTSC up to line 20, where the border setting ends the picture; a raster clock below can be told from it. */
const FIRST_LINE_BELOW_FRAME_START = 32;
/** Zero page, stack and vectors: what the KERNAL overwrites when a BRK has led to its warm start. */
const LOW_MEMORY_END = 0x03ff;
/** NEWSTT of BASIC: the interpreter comes here before each statement of a program, first after RUN. */
const BASIC_NEXT_STATEMENT = 0xa7ae;
/** Added to the frame timeout for each frame that the machine runs through without a stop: five PAL frames without warp. */
const SKIPPED_FRAME_TIMEOUT_MS = 100;

/**
 * Where the program starts: the SYS target of the first BASIC line of a PRG at $0801, or the load
 * address of any other PRG. Undefined for a BASIC program without SYS.
 */
export function prgEntry(prg: Uint8Array): { load: number; entry?: number } {
  const load = prg[0]! | (prg[1]! << 8);
  if (load !== BASIC_START) return { load, entry: load };
  // Line: link (2 bytes), line number (2 bytes), tokens; SYS is token $9E.
  let index = 6;
  while (index < prg.length && prg[index] === 0x20) index += 1;
  if (prg[index] !== 0x9e) return { load };
  index += 1;
  while (index < prg.length && prg[index] === 0x20) index += 1;
  let digits = "";
  while (index < prg.length && prg[index]! >= 0x30 && prg[index]! <= 0x39 && digits.length < 5) digits += String.fromCharCode(prg[index++]!);
  while (index < prg.length && prg[index] === 0x20) index += 1;
  // SYS 4096*12: only BASIC knows where that is. The operators are the tokens $AA to $B3.
  if (prg[index]! >= 0xaa && prg[index]! <= 0xb3) return { load };
  const entry = Number(digits);
  return digits.length > 0 && entry <= 0xffff ? { load, entry } : { load };
}

/** SHA-256 of a picture with its size, 64 hex digits. */
export function pictureHash(picture: BorderFrame): string {
  const size = Buffer.alloc(4);
  size.writeUInt16LE(picture.width, 0);
  size.writeUInt16LE(picture.height, 2);
  return createHash("sha256").update(size).update(picture.pixels).digest("hex");
}

function whereText({ pc }: CrashReport, keyWait: boolean): string {
  const place = pc.symbol ? `${pc.symbol} (${pc.address})` : pc.address;
  return `the CPU was at ${place}${keyWait ? ", where the KERNAL waits for a key, as at the BASIC prompt after a program has returned" : ""}`;
}

export class ViceScenarioDriver implements FuzzDriver {
  readonly backend = "vice";
  readonly modes: readonly ResolvedMode[] = ["exact", "tolerance"];
  readonly observer: MachineObserver;
  /** The monitor takes any number of commands in one connection and answers them in order. */
  readonly readsTogether = true;

  private readonly monitor: ViceScenarioMonitor;
  private readonly options: ViceScenarioOptions;
  private readonly checkpoints: number[] = [];
  private clockCheckpoint: number | undefined;
  private entryCheckpoint: number | undefined;
  /** Stops the CPU where the KERNAL handles a BRK. */
  private brkCheckpoint: number | undefined;
  private brkHit = false;
  /** A checkpoint other than the one for BRK was hit at the last stop. */
  private otherHit = false;
  /** PC of the last stop, and of the one before. */
  private stopPc: number | undefined;
  private lastFrame = Number.POSITIVE_INFINITY;
  private stops = 0;
  /** Frame the CPU is stopped at; -1 before the first frame-clock stop. */
  private frame = -1;
  private hitPending = false;
  /** The checkpoints hit since the last stop, and the registers that VICE sent with this one. */
  private stopHits = { clock: false, brk: false };
  private stopRegisters: Buffer | undefined;
  private ahead: RunAhead | undefined;
  private wake: (() => void) | null = null;
  private readonly savedJoyport = new Map<1 | 2, number | undefined>();
  private savedWarp: number | undefined;
  private restoreRedraw: (() => Promise<void>) | undefined;
  private picture: BorderFrame | undefined;

  constructor(monitor: ViceScenarioMonitor, options: ViceScenarioOptions) {
    this.monitor = monitor;
    this.options = options;
    const driver = this;
    this.observer = {
      readMemory: (address, length) => driver.readMemory(address, length),
      readIo: (address, length) => driver.readBank("io", address, length),
      readScreenText: () => driver.readScreenText(),
      frameHash: async () => pictureHash(await driver.currentPicture()),
    };
    monitor.setUnsolicitedHandler((type, frame) => this.onEvent(type, frame));
  }

  private onEvent(type: number, frame: Buffer): void {
    if (type === 0x11) {
      let checkpoint: ViceCheckpoint;
      try { checkpoint = this.monitor.decodeCheckpoint(frame); } catch { return; }
      if (!checkpoint.hit || !this.checkpoints.includes(checkpoint.id)) return;
      this.hitPending = true;
      if (checkpoint.id === this.brkCheckpoint) this.brkHit = this.stopHits.brk = true;
      else this.otherHit = this.stopHits.clock = true;
    } else if (type === 0x31) {
      this.stopRegisters = frame;
    } else if (type === 0x62 && (this.hitPending || this.ahead)) {
      const hits = this.stopHits;
      this.stopHits = { clock: false, brk: false };
      // Header of 12 bytes, then the PC.
      this.stopPc = frame.length >= 14 ? frame.readUInt16LE(12) : undefined;
      if (this.hitPending) this.stops += 1;
      this.hitPending = false;
      this.wake?.();
      if (this.ahead) this.ahead.stopped({ ...hits, pc: this.stopPc, ...this.registersOfStop() });
    }
  }

  private registersOfStop(): { sp?: number | undefined; line?: number | undefined } {
    if (!this.stopRegisters) return {};
    const values = this.monitor.decodeRegisters!(this.stopRegisters);
    const named = (name: string) => values.find((value) => value.id === this.registerId(name))?.value;
    return { sp: named("SP"), line: named("LIN") };
  }

  private registerId(name: string): number | undefined {
    return this.registerMetadataCache?.find((register) => register.name.toUpperCase() === name)?.id;
  }

  async start(plan: ScenarioPlan): Promise<void> {
    // profileFrames starts the driver with an empty plan.
    (plan.steps ?? []).forEach((step, index) => step.assert?.forEach((assert, assertIndex) => {
      if (!("audio" in assert)) return;
      const field = unsupportedAudioFields(assert.audio, "vice")[0];
      if (!field) return;
      const where = `$.timeline[${index}].assert[${assertIndex}].audio.${field}`;
      throw new ScenarioValidationError(`${where}: ${field} needs captured audio; VICE offers only SID register values.`, where);
    }));
    const { source, clock } = this.options;
    this.lastFrame = plan.lastFrame ?? Number.POSITIVE_INFINITY;
    if (this.monitor.holdsBatch) this.restoreRedraw = await withoutRedraw(this.monitor);
    let entry: number | undefined;
    // Input held by c64_input or stored in the snapshot would steer the run; a running program ("running") keeps its input.
    if (source.kind === "snapshot") {
      await (this.options.loadSnapshot ?? ((file) => this.monitor.undumpSnapshot(file)))(source.path);
      await this.releaseHeldJoysticks();
    } else if (source.kind === "prg") {
      const prg = source.bytes;
      if (prg.length < 3) throw new Error("The PRG is shorter than 3 bytes.");
      const info = prgEntry(prg);
      if (info.load + prg.length - 2 > 0x10000) throw new Error("The PRG runs past $FFFF.");
      await this.releaseHeldJoysticks();
      if (this.options.hardReset) await this.monitor.reset?.(1);
      const ready = await this.options.bootToBasic();
      if (ready.stopped) throw new Error("A checkpoint stopped the CPU during the reset; delete it and run the scenario again.");
      if (!ready.promptOk) throw new Error("VICE did not reach the BASIC prompt after the reset.");
      await loadIntoViceRam(this.monitor, info.load, Buffer.from(prg.subarray(2)));
      if (info.load === BASIC_START) {
        // TXTTAB, VARTAB, ARYTAB, STREND as a LOAD leaves them.
        const end = info.load + prg.length - 2;
        const pointers = Buffer.from([0x01, 0x08, end & 0xff, end >> 8, end & 0xff, end >> 8, end & 0xff, end >> 8]);
        await this.monitor.memSet(0x002b, pointers);
      }
      if (clock.kind === "raster") {
        entry = info.entry ?? BASIC_NEXT_STATEMENT;
      } else {
        // An address outside the program, such as the KERNAL interrupt, is also executed before the program starts.
        const inside = clock.address >= info.load && clock.address < info.load + prg.length - 2;
        const start = info.load === BASIC_START ? BASIC_NEXT_STATEMENT : info.entry;
        entry = inside || clock.address === start ? undefined : start;
      }
    }
    if (source.kind !== "running") await this.setWarp();
    if (entry !== undefined) {
      // The clock counts from the program's first instruction, not from what BASIC does while RUN is typed.
      this.entryCheckpoint = await this.createCheckpoint({ start: entry, end: entry });
    } else {
      await this.armClock();
    }
    if (source.kind !== "running") this.brkCheckpoint = await this.createCheckpoint({ start: KERNAL_BRK_HANDLER, end: KERNAL_BRK_HANDLER });
    if (source.kind === "prg") {
      const info = prgEntry(source.bytes);
      await this.typeKeys(info.load === BASIC_START ? "RUN\r" : `SYS${info.load}\r`);
    }
  }

  /** VICE stops at every frame clock; where it can, it runs through the frames between two calls without a wait. */
  async waitForFrame(frame: number): Promise<void> {
    this.picture = undefined;
    const { clock } = this.options;
    if (this.entryCheckpoint !== undefined) {
      // Run to the program's entry point, then arm the clock; not reaching the entry is a frame-0 clock failure.
      await this.runToStop(this.firstFrameTimeoutMs(), 0, "the program's entry point was not reached");
      await this.monitor.checkpointDelete(this.entryCheckpoint);
      this.forget(this.entryCheckpoint);
      this.entryCheckpoint = undefined;
      await this.armClock();
    }
    const counter = clock.kind === "address" ? clock.counter : undefined;
    // With a counter, only frame 0 is reached by the first stop of the clock.
    const goal = counter ? Math.min(frame, 0) : frame;
    // Frame 0 is reached by the first stop. The last step to a label is one stop, for which there is nothing to send ahead.
    while (this.frame >= 0 && goal - this.frame > (clock.kind === "raster" ? 0 : 1) && await this.canRunAhead()) {
      await this.runAhead(Math.min(goal, this.frame + MOST_STOPS));
    }
    while (this.frame < goal) {
      const next = this.frame + 1;
      const timeout = next === 0 ? this.firstFrameTimeoutMs() : this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS;
      if (clock.kind === "raster") {
        // Wait for a raster above the line first, so the next stop is the line itself and, after a frame, the next one's.
        if (next > 0) await this.monitor.checkpointSetCondition(this.clockCheckpoint!, rasterCondition(clock.line, "off-line"));
        await this.runToStop(timeout, next);
        await this.monitor.checkpointSetCondition(this.clockCheckpoint!, rasterCondition(clock.line, "on-line"));
      }
      const previousPc = this.stopPc;
      await this.runToStop(timeout, next);
      // The raster clock goes on while the CPU stays at a JAM opcode. An unchanged PC is worth the read; the last frame has no successor that would show it.
      if (clock.kind === "raster" && this.stopPc !== undefined && (this.stopPc === previousPc || next >= this.lastFrame)) await this.checkJam(next, this.stopPc);
      this.frame = next;
    }
    if (counter && this.frame < frame) await this.runToCounter(counter, frame);
  }

  private async canRunAhead(): Promise<boolean> {
    const { clock } = this.options;
    const { monitor } = this;
    if (!monitor.holdsBatch || !monitor.batch || !monitor.checkpointToggle || !monitor.decodeRegisters) return false;
    if (clock.kind === "raster" && clock.line < FIRST_LINE_BELOW_FRAME_START) return false;
    await this.registerMetadata();
    return this.registerId("LIN") !== undefined && this.registerId("SP") !== undefined;
  }

  /**
   * Runs towards frame `goal` with one write. A label clock can take fewer steps than asked for, never more: each exit
   * takes the machine to the next stop, which is the clock or the start of a video frame, and it stays at the clock when
   * the exits are used up. A raster line passes once in each video frame, so there the starts of the video frames count
   * the frames, and the clock is armed for the last one only.
   */
  private async runAhead(goal: number): Promise<void> {
    const { clock } = this.options;
    const { monitor } = this;
    const from = this.frame;
    const timeoutMs = this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS;
    const low: Promise<Buffer>[] = [];
    // A BRK passes like every other stop; what its report needs is read there.
    const passing = () => {
      if (this.brkCheckpoint === undefined) return [];
      const read = monitor.memGet(0, LOW_MEMORY_END);
      low.push(read);
      return [read];
    };
    const groups: Array<() => Promise<unknown>[]> = [() => [], ...Array.from({ length: goal - from - 1 }, () => passing)];
    if (clock.kind === "raster") {
      groups[0] = () => [monitor.checkpointToggle!(this.clockCheckpoint!, false)];
      groups.push(() => [...passing(), monitor.checkpointToggle!(this.clockCheckpoint!, true)]);
    }
    const ahead = this.ahead = new RunAhead();
    try {
      const outcome = await ahead.run(monitor as RunAheadMonitor, groups, { timeoutMs, clockOnly: clock.kind === "address", signal: this.options.signal });
      await this.settleRun(ahead, outcome, goal, low);
    } finally {
      this.ahead = undefined;
    }
  }

  /** Counts the frames of a run and finds a crash in it, with the frame and the report that a stop at each frame gives. */
  private async settleRun(ahead: RunAhead, outcome: RunOutcome, goal: number, low: ReadonlyArray<Promise<Buffer>>): Promise<void> {
    const { clock } = this.options;
    const { trail } = ahead;
    const from = this.frame;
    const passed = () => trail.filter((stop) => (clock.kind === "address" ? stop.clock : !stop.clock && !stop.brk)).length;
    const crashed = trail.findIndex((stop) => stop.brk);
    if (crashed >= 0) {
      const frame = clock.kind === "raster" ? crashFrameOfRaster(from, trail, crashed, clock.line) : from + trail.slice(0, crashed).filter((stop) => stop.clock).length + 1;
      await this.checkBrk(frame, { sp: trail[crashed]!.sp, low: await low[crashed] });
    }
    if (outcome === "timeout") {
      const next = from + (clock.kind === "address" ? passed() + 1 : Math.max(1, passed()));
      const timeoutMs = this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS;
      throw await this.clockFailure(new FrameClockTimeoutError(next, timeoutMs, this.timeoutHint()), next);
    }
    const last = trail[trail.length - 1]!;
    if (clock.kind === "raster") {
      // The run ended at the BRK handler, which is no crash: the clock is still to come.
      if (!last.clock) await this.runToStop(this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS, from + passed());
      else if (last.pc !== undefined) {
        const since = standsStillSince(trail);
        if (since !== undefined || goal >= this.lastFrame) await this.checkJam(since === undefined ? goal : from + since, last.pc);
      }
    }
    this.frame = from + passed();
  }

  /** Runs to the clock at which the program's frame counter has advanced by the frames still to go; the machine does not stop in between. */
  private async runToCounter(counter: { address: number; label: string }, frame: number): Promise<void> {
    const read = async () => { const [low, high] = await this.readMemory(counter.address, 2); return low! | (high! << 8); };
    const before = await read();
    const frames = frame - this.frame;
    const wanted = (before + frames) & 0xffff;
    await this.monitor.checkpointSetCondition(this.clockCheckpoint!, counterCondition(counter.address, wanted));
    const timeoutMs = (this.options.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS) + (frames - 1) * SKIPPED_FRAME_TIMEOUT_MS;
    try {
      await this.runToStop(timeoutMs, frame, `${counter.label} did not reach ${wanted}; it must increase by one between two executions of the clock address`);
    } catch (error) {
      if (!(error instanceof FrameClockTimeoutError)) throw error;
      // The counter tells how far the program came.
      const passed = ((await read()) - before) & 0xffff;
      const reached = passed < frames ? Math.max(1, passed) : frames;
      if (error instanceof ProgramCrashError) throw new ProgramCrashError(this.frame + reached, error.report);
      throw error.atFrame(this.frame + reached);
    }
    this.frame = frame;
  }

  /**
   * Puts a joystick back on every port that still has the I/O simulation device. Its lines survive a reset, and even
   * released it reads bits 5-7 of the CIA port as low.
   */
  private async releaseHeldJoysticks(): Promise<void> {
    for (const port of [1, 2] as const) {
      const resource = `JoyPort${port}Device`;
      const device = await this.monitor.resourceGet(resource);
      if (Number(device.value) !== VICE_JOYPORT_IO_SIMULATION) continue;
      await this.monitor.joyportSet(port, 0xff);
      await this.monitor.resourceSet(resource, VICE_JOYPORT_JOYSTICK);
    }
  }

  /** Deletes the checkpoint of the clock: the caller has its frame 0 and lets the CPU run in its own way from there. */
  async disarmClock(): Promise<void> {
    const id = this.clockCheckpoint;
    if (id === undefined) return;
    this.clockCheckpoint = undefined;
    await this.monitor.checkpointDelete(id);
    this.forget(id);
  }

  /** Puts the joystick that the monitor moves on a port, if it is not there. */
  async attachJoystick(port: 1 | 2): Promise<void> {
    if (!this.savedJoyport.has(port)) {
      // Attached on first use: on port 1 the device's low bits 5-7 look like held keys to the keyboard scan.
      const resource = `JoyPort${port}Device`;
      const current = await this.monitor.resourceGet(resource);
      const id = current.type === "int" ? current.value : Number(current.value);
      this.savedJoyport.set(port, Number.isFinite(id) ? id : undefined);
      if (id !== VICE_JOYPORT_IO_SIMULATION) await this.monitor.resourceSet(resource, VICE_JOYPORT_IO_SIMULATION);
    }
  }

  async applyJoystick(port: 1 | 2, activeLow: number): Promise<void> {
    await this.attachJoystick(port);
    await this.monitor.joyportSet(port, activeLow);
  }

  async typeKeys(text: string): Promise<void> {
    await (this.options.typeKeys ? this.options.typeKeys(text) : this.monitor.keyboardFeed(text));
  }

  async capture(name: string, frame: number): Promise<string> {
    const picture = await this.currentPicture();
    const png = await encodeIndexedPng(picture.width, picture.height, picture.pixels);
    const directory = await this.options.captureDirectory();
    const file = path.join(directory, `${String(frame).padStart(6, "0")}-${name}.png`);
    await fs.writeFile(file, png);
    return file;
  }

  async finish(): Promise<void> {
    const errors: unknown[] = [];
    const attempt = async (fn: () => Promise<unknown>) => {
      try { await fn(); } catch (error) { errors.push(error); }
    };
    // A stop-on-hit checkpoint left behind when the connection closes wedges VICE 3.10, so delete them first.
    for (const id of [...this.checkpoints]) {
      await attempt(async () => { await this.monitor.checkpointDelete(id); this.forget(id); });
    }
    for (const [port, device] of this.savedJoyport) {
      await attempt(() => this.monitor.joyportSet(port, 0xff));
      if (device !== undefined && device !== VICE_JOYPORT_IO_SIMULATION) {
        await attempt(() => this.monitor.resourceSet(`JoyPort${port}Device`, device));
      }
    }
    if (this.savedWarp !== undefined) {
      const warp = this.savedWarp;
      await attempt(() => this.monitor.resourceSet("WarpMode", warp));
    }
    if (this.restoreRedraw) await attempt(this.restoreRedraw);
    this.monitor.setUnsolicitedHandler(() => {});
    if (!this.monitor.cpuRunning) await attempt(() => this.monitor.exitMonitor());
    if (errors.length > 0) throw errors[0];
  }

  /** Addresses of the last `count` executed instructions (CPU history, VICE 3.10 and later). */
  async sampleCoverage(count: number): Promise<number[]> {
    if (!this.monitor.cpuHistoryGet) throw new Error("CPU history is not available.");
    const metadata = await this.registerMetadata();
    return (await this.monitor.cpuHistoryGet(count, 0, metadata)).map((entry) => entry.pc);
  }

  /** Runs to the next stop of the clock or the entry point; throws when the program executed a BRK, or a JAM before a clock that never came. */
  private async runToStop(timeoutMs: number, frame: number, reason?: string): Promise<void> {
    for (;;) {
      this.brkHit = false;
      this.otherHit = false;
      try {
        await this.resumeUntilStop(timeoutMs, frame, reason);
      } catch (error) {
        throw error instanceof FrameClockTimeoutError ? await this.clockFailure(error, frame) : error;
      }
      if (!this.brkHit) return;
      await this.checkBrk(frame);
      if (this.otherHit) return;
    }
  }

  /** The error of a clock that did not come: a JAM, or the timeout with the place where the CPU was. */
  private async clockFailure(error: FrameClockTimeoutError, frame: number): Promise<Error> {
    if (this.options.source.kind === "running") return error;
    const found = await this.diagnoseStopped().catch(() => undefined);
    const report = found?.report;
    if (report?.verdict === "jam") return new ProgramCrashError(frame, report);
    return report ? new FrameClockTimeoutError(frame, error.waitedMs, [error.hint, whereText(report, found!.keyWait)].filter(Boolean).join("; ")) : error;
  }

  /**
   * Throws when a BRK led to the KERNAL's handler, where the CPU is or, with `stop`, has been: SP and the low memory are
   * then those of that stop.
   */
  private async checkBrk(frame: number, stop?: { sp: number | undefined; low: Buffer | undefined }): Promise<void> {
    const state = await this.cpuState();
    if (state && stop?.low) state.memory.set(stop.low, 0);
    const report = state && diagnoseBrk({ memory: state.memory, ...this.crashContext() }, stop?.sp ?? state.sp);
    if (report) throw new ProgramCrashError(frame, report);
    // The program came here in another way: it is not a crash, and the checkpoint would stop it again.
    const id = this.brkCheckpoint!;
    this.brkCheckpoint = undefined;
    await this.monitor.checkpointDelete(id);
    this.forget(id);
  }

  private async checkJam(frame: number, pc: number): Promise<void> {
    if (this.options.source.kind === "running" || !await jamAt(this.monitor, pc)) return;
    const report = await this.diagnoseCrash();
    if (report?.verdict === "jam") throw new ProgramCrashError(frame, report);
  }

  private crashContext() {
    return {
      stackDepth: 16,
      ...(this.options.codeRange ? { codeRange: this.options.codeRange } : {}),
      ...(this.options.addressSymbols ? { symbols: this.options.addressSymbols } : {}),
    };
  }

  /** PC, SP and the 64 KB the CPU sees. Every monitor command stops the CPU, so they belong to one stopped state. */
  private async cpuState(): Promise<{ pc: number; sp: number; memory: Uint8Array } | undefined> {
    if (!this.monitor.registersGet) return undefined;
    const metadata = await this.registerMetadata();
    const values = await this.monitor.registersGet(0);
    const named = (name: string) => {
      const id = metadata?.find((register) => register.name.toUpperCase() === name)?.id;
      return values.find((value) => value.id === id)?.value;
    };
    const pc = named("PC");
    const sp = named("SP");
    if (pc === undefined || sp === undefined) return undefined;
    return { pc, sp: sp & 0xff, memory: Uint8Array.from(await this.monitor.memGet(0, 0xffff)) };
  }

  /** Verdict for the machine after the frame clock stopped: PC, stack and memory as the CPU sees them. */
  async diagnoseCrash(): Promise<CrashReport | undefined> {
    return (await this.diagnoseStopped())?.report;
  }

  private async diagnoseStopped(): Promise<{ report: CrashReport; keyWait: boolean } | undefined> {
    const state = await this.cpuState();
    if (!state) return undefined;
    const report = diagnoseCrash({ samples: [{ pc: state.pc, sp: state.sp }], memory: state.memory, halted: true, ...this.crashContext() });
    // The single sample is the machine as the frame clock left it; the "not resumed" note says nothing about a crash.
    const notes = report.notes.filter((note) => !note.startsWith("The CPU was already stopped"));
    // The frame clock stopping says only that it was not reached; name a cause only when the opcode is a JAM.
    // A JAM is decoded by diagnoseCrash; a BRK through the default vector has stopped the run before (runToStop).
    if (report.verdict !== "jam") {
      const label = report.pc.symbol ? `${report.pc.symbol} (${report.pc.address})` : report.pc.address;
      notes.unshift(`frame clock not reached at PC=${label}; cause unknown.`);
    }
    return { report: { ...report, notes }, keyWait: waitsForKey(state.memory, state.pc, state.sp) };
  }

  private registerMetadataCache: ViceRegisterMetadata[] | undefined;

  private async registerMetadata(): Promise<ViceRegisterMetadata[] | undefined> {
    if (!this.monitor.registersAvailable) return undefined;
    return (this.registerMetadataCache ??= await this.monitor.registersAvailable(0));
  }

  // ------------------------------------------------------------------------------------ internals

  private firstFrameTimeoutMs(): number {
    return this.options.firstFrameTimeoutMs ?? DEFAULT_FIRST_FRAME_TIMEOUT_MS;
  }

  private async createCheckpoint(range: { start: number; end: number }): Promise<number> {
    const checkpoint = await this.monitor.checkpointCreate({ ...range, stopOnHit: true, enabled: true, operations: { execute: true } });
    this.checkpoints.push(checkpoint.id);
    return checkpoint.id;
  }

  private forget(id: number): void {
    const index = this.checkpoints.indexOf(id);
    if (index >= 0) this.checkpoints.splice(index, 1);
  }

  private async armClock(): Promise<void> {
    const { clock } = this.options;
    if (clock.kind === "address") {
      this.clockCheckpoint = await this.createCheckpoint({ start: clock.address, end: clock.end ?? clock.address });
      return;
    }
    this.clockCheckpoint = await this.createCheckpoint({ start: 0x0000, end: 0xffff });
    await this.monitor.checkpointSetCondition(this.clockCheckpoint, rasterCondition(clock.line, "off-line"));
  }

  private async setWarp(): Promise<void> {
    try {
      const current = await this.monitor.resourceGet("WarpMode");
      const value = current.type === "int" ? current.value : Number(current.value);
      if (value !== 1) {
        await this.monitor.resourceSet("WarpMode", 1);
        this.savedWarp = value;
      }
    } catch {
      // VICE 3.10 has no WarpMode resource; warp comes from the launch option.
    }
  }

  /** Lets the CPU run until one of the run's checkpoints stops it. */
  private async resumeUntilStop(timeoutMs: number, frame: number, reason?: string): Promise<void> {
    const target = this.stops + 1;
    const signal = this.options.signal;
    signal?.throwIfAborted();
    let cleanup = () => {};
    const stopped = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new FrameClockTimeoutError(frame, timeoutMs, reason ?? this.timeoutHint())); }, timeoutMs);
      const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException("The scenario was cancelled", "AbortError")); };
      cleanup = () => {
        clearTimeout(timer);
        this.wake = null;
        signal?.removeEventListener("abort", abort);
      };
      this.wake = () => { if (this.stops >= target) { cleanup(); resolve(); } };
      signal?.addEventListener("abort", abort, { once: true });
    });
    stopped.catch(() => {});
    try {
      await this.monitor.exitMonitor();
    } catch (error) {
      cleanup();
      throw error;
    }
    await stopped;
  }

  private timeoutHint(): string | undefined {
    const { clock } = this.options;
    if (clock.kind === "raster" && clock.line > NTSC_LAST_LINE) {
      return `raster line ${clock.line} exists only on PAL (NTSC frames end at line ${NTSC_LAST_LINE})`;
    }
    return clock.kind === "address" ? `${clock.label} must execute once per frame` : undefined;
  }

  private async readMemory(address: number, length: number): Promise<Uint8Array> {
    return Uint8Array.from(await this.monitor.memGet(address, address + length - 1));
  }

  private async readBank(bank: "ram" | "io", address: number, length: number): Promise<Uint8Array> {
    return Uint8Array.from(await readViceBank(this.monitor, bank, address, address + length - 1));
  }

  private async readScreenText(): Promise<string> {
    const d018 = (await this.readBank("io", 0xd018, 1))[0];
    const dd00 = (await this.readBank("io", 0xdd00, 1))[0];
    const layout = screenLayoutFromRegisters(d018, dd00);
    const bytes = await this.readBank("ram", layout.baseAddress, Math.min(1000, 0x10000 - layout.baseAddress));
    return screenCodesToAscii(bytes, { columns: 40, rows: 25, charset: layout.charset });
  }

  private async currentPicture(): Promise<BorderFrame> {
    if (this.picture) return this.picture;
    const display = await this.monitor.displayGet();
    if (display.bitsPerPixel !== 8 || display.pixels.length < display.debugWidth * display.debugHeight) {
      throw new Error(`VICE returned a ${display.bitsPerPixel}-bit display; frameHash and capture need 8-bit indexed pixels.`);
    }
    this.picture = visiblePicture({ width: display.debugWidth, height: display.debugHeight, pixels: Uint8Array.from(display.pixels) });
    return this.picture;
  }
}
