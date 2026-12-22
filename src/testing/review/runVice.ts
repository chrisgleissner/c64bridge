/**
 * Runs a program on VICE for a number of frames, without a gap and without a stop for each frame: the CPU executes up to
 * 60,000 instructions at a time, and the history of each stretch goes through the replay. The machine stands still only
 * between two stretches, where inputs are applied and pictures are taken, so two runs of a program are the same.
 */
import { diagnose, type Diagnosis } from "../../debugger/diagnosis.js";
import { parseChipState, type ChipState } from "../../debugger/chips.js";
import type { ProgramImage } from "../../debugger/code.js";
import { cyclesPerFrame, videoTiming } from "../../debugger/timeline.js";
import { HISTORY_RESOURCE, startFreshHistory } from "../../vice/cpuHistory.js";
import { readViceBank } from "../../vice/memoryBanks.js";
import { parseCpuHistory, type ViceRegisterMetadata } from "../../vice/viceClient.js";
import { visiblePicture, type BorderFrame } from "../borderProfile.js";
import type { CrashInput } from "../crashDiagnosis.js";
import { prgEntry, ViceScenarioDriver, type ViceScenarioMonitor, type ViceScenarioOptions } from "../scenarioRunnerVice.js";
import type { ScenarioPlan } from "../scenario.js";
import { inSystem, Replay } from "./replay.js";
import type { Input, ScriptPlayer } from "./script.js";

/** The Binary Monitor commands of a checked run; ViceClient has them, tests pass a fake. */
export interface ReviewMonitor extends ViceScenarioMonitor {
  registersAvailable(memspace?: 0): Promise<ViceRegisterMetadata[]>;
  registersGet(memspace?: 0): Promise<Array<{ readonly id: number; readonly size: number; readonly value: number }>>;
  stepInstructions(count?: number, options?: { readonly stepOver?: boolean; readonly waitForStopMs?: number }): Promise<boolean>;
  cpuHistoryFrame(count: number, memspace?: 0): Promise<Buffer>;
}

export interface RunOptions {
  readonly prg: Uint8Array;
  readonly frames: number;
  readonly player: ScriptPlayer;
  readonly bootToBasic: ViceScenarioOptions["bootToBasic"];
  /** Writes a snapshot of the machine and gives its bytes; the interrupt masks of the chips can be read in no other way. */
  readonly snapshot?: () => Promise<Uint8Array>;
  readonly symbols: ReadonlyMap<number, string>;
  readonly segments?: CrashInput["segments"];
  readonly signal?: AbortSignal;
  readonly onProgress?: (frame: number) => void;
}

export interface Picture { readonly frame: number; readonly label: string; readonly picture: BorderFrame }

export interface ReviewRun {
  readonly replay: Replay;
  readonly pictures: readonly Picture[];
  /** The verdicts of diagnose: during the run, whenever new code was executed, and at its end. */
  readonly diagnoses: ReadonlyArray<{ readonly frame: number; readonly diagnosis: Diagnosis }>;
  readonly inputs: ReadonlyArray<{ readonly frame: number; readonly label: string }>;
  readonly image: ProgramImage;
}

const STRETCH = 60_000;
/** While a text is awaited the input must follow soon: about two frames. */
const WATCH = 9_000;
const STEP_TIMEOUT_MS = 6_000;
/** VICE keeps a million entries; the drive's CPU writes there as well. */
const STRETCHES_PER_HISTORY = 6;
const MOST_PICTURES = 6;
const MOST_DIAGNOSES = 3;
/** Instructions that a diagnosis reads, as c64_debug diagnose does: one frame or two. */
const DIAGNOSED = 8192;
/** So many addresses executed for the first time are a new part of the program. */
const NEW_CODE = 40;
const SETTLE = 14;
/** The scaler of VICE's window costs three quarters of the time of a frame without a GPU, and nobody watches the run. */
const FILTER = "VICIIFilter";

/** The last `count` entries of a history answer, as an answer of their own. */
function tail(frame: Buffer, count: number): Buffer {
  const all = frame.readUInt32LE(12);
  if (all <= count) return frame;
  const stride = frame[16]! + 1;
  const head = Buffer.from(frame.subarray(0, 16));
  head.writeUInt32LE(count, 12);
  return Buffer.concat([head, frame.subarray(16 + (all - count) * stride, 16 + all * stride)]);
}

export async function runForReview(client: ReviewMonitor, options: RunOptions): Promise<ReviewRun> {
  const { prg, player, symbols } = options;
  const info = prgEntry(prg);
  const image: ProgramImage = { address: info.load, bytes: prg.slice(2), entry: info.entry ?? info.load };
  const metadata = await client.registersAvailable(0);
  // A BASIC program begins where the interpreter comes to its first statement.
  const entry = info.entry ?? 0xa7ae;
  const driver = new ViceScenarioDriver(client, {
    source: { kind: "prg", bytes: prg }, clock: { kind: "address", address: entry, label: "the program's entry point" },
    bootToBasic: options.bootToBasic, captureDirectory: async () => { throw new Error("The check writes no files."); },
    addressSymbols: symbols, ...(options.signal ? { signal: options.signal } : {}),
  });
  const filter = await client.resourceGet(FILTER).then(({ value }) => Number(value), () => undefined);
  let depth: number | undefined;
  try {
    if (filter) await client.resourceSet(FILTER, 0);
    depth = await startFreshHistory(client);
    await driver.start({ name: "check", backends: ["vice"], steps: [], lastFrame: Number.MAX_SAFE_INTEGER } as unknown as ScenarioPlan);
    await driver.waitForFrame(0);
    await driver.disarmClock();
    return await new Runner(client, driver, metadata, image, options).run();
  } finally {
    try { await driver.finish(); } finally {
      if (filter) await client.resourceSet(FILTER, filter);
      if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth);
    }
  }
}

class Runner {
  private replay!: Replay;
  private readonly pictures: Picture[] = [];
  private readonly diagnoses: Array<{ frame: number; diagnosis: Diagnosis }> = [];
  private readonly inputs: Array<{ frame: number; label: string }> = [];
  private readonly releases: Array<{ frame: number; port: 1 | 2 }> = [];
  private wanted: Array<{ frame: number; label: string }> = [];
  private stretches = 0;
  private cyclesPerInstruction = 3.4;
  private latest: Buffer | undefined;
  private latestNew = 0;

  constructor(
    private readonly client: ReviewMonitor, private readonly driver: ViceScenarioDriver, private readonly metadata: readonly ViceRegisterMetadata[],
    private readonly image: ProgramImage, private readonly options: RunOptions,
  ) {}

  async run(): Promise<ReviewRun> {
    const { options, driver } = this;
    const { player } = options;
    this.replay = await this.startReplay();
    const { replay } = this;
    const view = { text: () => replay.screenText(), byte: (address: number) => address >= 0xd000 && address < 0xe000 ? replay.io[address - 0xd000]! : replay.ram[address]! };
    replay.onFrame = (frame) => player.frame(frame, view);
    player.frame(0, view);
    this.wanted.push({ frame: Math.min(50, options.frames - 1, player.next === undefined || player.next < 4 ? 50 : player.next - 3), label: "start" });
    let end = options.frames;
    for (;;) {
      options.signal?.throwIfAborted();
      const frame = replay.completed;
      if (this.over(frame)) break;
      if (player.inputs.length > 0) {
        // The picture of the moment before, when the last one is still to come.
        if (this.wanted.length > 0) await this.takePicture();
        for (const input of player.inputs.splice(0)) await this.apply(input);
        // What the input leads to is watched for a second at least.
        end = Math.max(end, replay.completed + 60);
      }
      while (this.releases.length > 0 && this.releases[0]!.frame <= replay.completed) {
        const { port } = this.releases.shift()!;
        if (!this.releases.some((release) => release.port === port)) await driver.applyJoystick(port, 0xff);
      }
      if (this.wanted.length > 0 && this.wanted[0]!.frame <= replay.completed) await this.takePicture();
      if (player.done && replay.completed >= end) break;
      if (!player.done) end = Math.max(end, replay.completed + 1);
      const target = Math.min(end, ...[player.next, this.releases[0]?.frame, this.wanted[0]?.frame].filter((value) => value !== undefined).map((value) => Math.max(value!, replay.completed + 1)));
      await this.advance(target, player.waiting ? WATCH : STRETCH);
    }
    await this.finish();
    return { replay, pictures: this.pictures, diagnoses: this.diagnoses, inputs: this.inputs, image: this.image };
  }

  /** Whether nothing of the program is left to run. */
  private over(frame: number): boolean {
    const { replay } = this;
    if (replay.end) return true;
    if (replay.returned === undefined || frame - replay.frameOf(replay.returned) < 5) return false;
    const recent = replay.last - 5 * replay.frameCycles;
    // An interrupt handler of the program's own goes on after its return to BASIC.
    return ![...replay.handlers.values()].some(({ pc, starts }) => !inSystem(pc, 7) && starts[starts.length - 1]! > recent);
  }

  private async startReplay(): Promise<Replay> {
    const { client, image } = this;
    const timing = await videoTiming(client);
    const values = await client.registersGet(0);
    const named = (name: string) => {
      const id = this.metadata.find((register) => register.name.toUpperCase() === name)?.id;
      return values.find((value) => value.id === id)?.value ?? 0;
    };
    const [ram, seen, io] = [await readViceBank(client, "ram", 0, 0xffff), await client.memGet(0, 0xffff), await readViceBank(client, "io", 0xd000, 0xdfff)];
    // The bank "ram" holds the RAM below the CPU port, which VICE shows as 0.
    ram.set(seen.subarray(0, 2), 0);
    // The history begins with this instruction; what RUN did is dropped.
    await startFreshHistory(client);
    return new Replay({ ram, rom: seen, io, timing, line: named("LIN"), cycle: named("CYC"), image: { start: image.address, end: image.address + image.bytes.length } });
  }

  /** Lets the CPU run towards the start of frame `target`; it may stop earlier or a little later. */
  private async advance(target: number, most: number): Promise<void> {
    const { replay } = this;
    const instructions = () => Number.isNaN(replay.last) ? most : Math.ceil(replay.until(target) / this.cyclesPerInstruction);
    if (most === STRETCH && instructions() > 2 * STRETCH) return await this.stream(instructions);
    await this.step(Math.max(1, Math.min(most, instructions() + 20)));
  }

  /** Full stretches while the target is far away: VICE executes the next one while the last one is replayed. */
  private async stream(instructions: () => number): Promise<void> {
    let ready = await this.execute(STRETCH);
    while (!this.replay.end && this.replay.returned === undefined && instructions() > 2.5 * STRETCH) {
      const following = this.execute(STRETCH);
      // Handled below; a failure while the replay runs must not count as unhandled.
      following.catch(() => {});
      this.digest(ready, STRETCH);
      ready = await following;
    }
    this.digest(ready, STRETCH);
  }

  private async step(count: number): Promise<void> {
    this.digest(await this.execute(count), count);
  }

  private async execute(count: number): Promise<Buffer> {
    const { client } = this;
    this.options.signal?.throwIfAborted();
    if (this.stretches % STRETCHES_PER_HISTORY === STRETCHES_PER_HISTORY - 1) await startFreshHistory(client);
    this.stretches += 1;
    await client.stepInstructions(count, { waitForStopMs: STEP_TIMEOUT_MS });
    return await client.cpuHistoryFrame(Math.min(0xffff, count + 8));
  }

  private digest(frame: Buffer, count: number): void {
    const { replay } = this;
    const before = replay.last;
    const added = replay.feed(frame, this.metadata);
    if (added === 0 && !replay.end) throw new Error("The CPU executed no instruction, or VICE keeps no CPU history: the check needs VICE 3.10 or later.");
    if (added > 100 && !Number.isNaN(before)) this.cyclesPerInstruction = Math.max(2, (replay.last - before) / added);
    this.latest = frame;
    this.latestNew += replay.fresh;
    if (this.latestNew >= NEW_CODE && count >= 2000 && !replay.end) {
      this.latestNew = 0;
      if (this.diagnoses.length < MOST_DIAGNOSES) this.diagnose();
    }
    this.options.onProgress?.(replay.completed);
  }

  private diagnose(chips?: ChipState): void {
    const { replay, options, image } = this;
    if (!this.latest) return;
    const history = parseCpuHistory(tail(this.latest, DIAGNOSED), this.metadata);
    const { registers } = replay;
    const diagnosis = diagnose({
      view: { registers: { ...registers, line: replay.lineOf(replay.last), cycle: replay.cycleOf(replay.last) } as never, memory: replay.view(), history, checkpoints: [] },
      ram: Uint8Array.from(replay.ram), io: Uint8Array.from(replay.io), image, symbols: options.symbols, stopped: false, complete: replay.instructions === history.length,
      frameCycles: cyclesPerFrame(replay.timing), lines: 0, ...(options.segments?.length ? { segments: options.segments } : {}), ...(chips ? { chips } : {}),
    });
    this.diagnoses.push({ frame: replay.completed, diagnosis });
  }

  private async finish(): Promise<void> {
    const { options, replay } = this;
    let chips: ChipState | undefined;
    try { chips = options.snapshot ? parseChipState(await options.snapshot()) : undefined; } catch { /* the diagnosis says less without it */ }
    if (this.latest && this.latest.readUInt32LE(12) < DIAGNOSED && replay.instructions > this.latest.readUInt32LE(12) && this.stretches % STRETCHES_PER_HISTORY > 1) {
      this.latest = await this.client.cpuHistoryFrame(DIAGNOSED);
    }
    this.diagnose(chips);
    this.wanted = [{ frame: replay.completed, label: "end" }];
    await this.takePicture();
  }

  private async apply(input: Input): Promise<void> {
    const { driver, replay } = this;
    const frame = replay.completed;
    for (const { port, mask } of input.joy ?? []) {
      await driver.applyJoystick(port, mask);
      for (let index = this.releases.length - 1; index >= 0; index -= 1) if (this.releases[index]!.port === port) this.releases.splice(index, 1);
      if (mask !== 0xff) this.releases.push({ frame: frame + input.hold, port });
    }
    this.releases.sort((left, right) => left.frame - right.frame);
    if (input.key !== undefined) await driver.typeKeys(input.key);
    this.inputs.push({ frame, label: input.label });
    if (this.pictures.length + this.wanted.length < MOST_PICTURES - 1) this.wanted.push({ frame: frame + input.hold + SETTLE, label: input.label });
  }

  /** Runs to the lines between two pictures, where VICE has drawn the whole last one, and reads it. */
  private async takePicture(): Promise<void> {
    const { label } = this.wanted.shift()!;
    const { replay } = this;
    const { lines, cyclesPerLine } = replay.timing;
    const ntsc = lines < 300;
    // PAL draws lines 16 to 287, NTSC 28 to 262 and then 0 to 11.
    const [from, to] = ntsc ? [12, 27] : [290, 327];
    for (let attempt = 0; attempt < 16 && !replay.end; attempt += 1) {
      const line = replay.lineOf(replay.last);
      if ((line >= from && line < to) || (line + lines >= from && line + lines < to)) break;
      const ahead = ((from + (to - from) / 2 - line + lines) % lines) * cyclesPerLine;
      await this.step(Math.max(1, Math.floor(ahead / this.cyclesPerInstruction)));
    }
    const display = await this.client.displayGet();
    if (display.bitsPerPixel !== 8 || display.pixels.length < display.debugWidth * display.debugHeight || display.pixels.length === 0) return;
    this.pictures.push({ frame: replay.completed, label, picture: visiblePicture({ width: display.debugWidth, height: display.debugHeight, pixels: Uint8Array.from(display.pixels) }) });
  }
}
