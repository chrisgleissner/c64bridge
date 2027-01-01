/**
 * Runs a program on VICE for a number of frames, without a gap and without a stop for each frame: the CPU executes up to
 * 60,000 instructions at a time, and the history of each stretch goes through the replay. The machine stands still only
 * between two stretches, where inputs are applied and pictures are taken. The beam can stand at another line at the start
 * of another run, so what does not wait for it comes at another place then.
 */
import { investigate, type Findings } from "../../debugger/diagnosis.js";
import { parseChipState, type ChipState } from "../../debugger/chips.js";
import type { ProgramImage } from "../../debugger/code.js";
import { cyclesPerFrame, videoTiming } from "../../debugger/timeline.js";
import { HISTORY_RESOURCE, startFreshHistory } from "../../vice/cpuHistory.js";
import { readViceBank } from "../../vice/memoryBanks.js";
import { parseCpuHistory, type ViceRegisterMetadata } from "../../vice/viceClient.js";
import { visiblePicture, type BorderFrame } from "../borderProfile.js";
import type { CrashInput } from "../crashDiagnosis.js";
import { ViceScenarioDriver, type ViceScenarioMonitor, type ViceScenarioOptions } from "../scenarioRunnerVice.js";
import type { ScenarioPlan } from "../scenario.js";
import { BusyLog } from "./busyLog.js";
import { KEY_COUNT, Replay } from "./replay.js";
import { DEAD_KEYBOARD, KeyboardWatch } from "./keyboard.js";
import { awaited, imageOf, LOOK_MS, start, type NoStart } from "./start.js";
import type { Pilot, PilotTurn } from "./pilot.js";
import type { DiskAction, Input, ScriptPlayer } from "./script.js";
import { BATCH_TIMEOUT_MS, type RunAheadMonitor } from "../viceRunAhead.js";

/** The Binary Monitor commands of a checked run; ViceClient has them, tests pass a fake. */
export interface ReviewMonitor extends ViceScenarioMonitor {
  batch: RunAheadMonitor["batch"];
  registersAvailable(memspace?: 0): Promise<ViceRegisterMetadata[]>;
  registersGet(memspace?: 0): Promise<Array<{ readonly id: number; readonly size: number; readonly value: number }>>;
  registersSet(writes: ReadonlyArray<{ readonly name: string; readonly value: number }>, options?: { readonly metadata?: readonly ViceRegisterMetadata[] }): Promise<unknown>;
  stepInstructions(count?: number, options?: { readonly stepOver?: boolean; readonly waitForStopMs?: number }): Promise<boolean>;
  cpuHistoryFrame(count: number, memspace?: 0): Promise<Buffer>;
  /** `memspace` 1 is the memory of drive 8. */
  memGetBank(start: number, end: number, bankId: number, memspace?: 0 | 1): Promise<Buffer>;
}

export interface RunOptions {
  readonly prg: Uint8Array;
  readonly frames: number;
  readonly player: ScriptPlayer;
  /** Rules for every frame; its inputs begin when the script is over. */
  readonly pilot?: Pilot;
  /** Called for each frame of the replay with the memory at its end. */
  readonly onFrame?: (frame: number, byte: (address: number) => number) => void;
  readonly bootToBasic: ViceScenarioOptions["bootToBasic"];
  /** Writes a snapshot of the machine and gives its bytes; the interrupt masks of the chips can be read in no other way. */
  readonly snapshot?: () => Promise<Uint8Array>;
  readonly symbols: ReadonlyMap<number, string>;
  readonly segments?: CrashInput["segments"];
  readonly signal?: AbortSignal;
  readonly onProgress?: (frame: number) => void;
  readonly changeDisk?: (action: DiskAction) => Promise<void>;
  /** The run ends after this time, with what it has checked by then. */
  readonly mostMs?: number;
}

/** `asked`: the caller wants this picture. */
export interface Picture { readonly frame: number; readonly label: string; readonly picture: BorderFrame; readonly asked?: true }

export interface ReviewRun {
  readonly replay: Replay;
  readonly pictures: readonly Picture[];
  /** What diagnose found: during the run, whenever new code was executed, and at its end. */
  readonly diagnoses: ReadonlyArray<{ readonly frame: number; readonly found: Findings }>;
  /** Frame of the last input. */
  readonly played?: number;
  readonly inputs: ReadonlyArray<{ readonly frame: number; readonly label: string }>;
  readonly image: ProgramImage;
  /** The time was over before the wanted number of frames. */
  readonly late: boolean;
  /** The CPU never came to the program; the replay is empty then. */
  readonly noStart?: NoStart;
  /** Faults that only the inputs show. */
  readonly faults: readonly string[];
  /** Pictures that the script or the rules asked for and that were not taken. */
  readonly missed: readonly string[];
}

const STRETCH = 60_000;
/** While a text is awaited the input must follow soon: about two frames. */
const WATCH = 9_000;
const STEP_TIMEOUT_MS = 6_000;
const MOST_PICTURES = 6;
/** Pictures that the rules ask for come in addition. */
export const MOST_SHOTS = 6;
const MOST_DIAGNOSES = 3;
/** Instructions that a diagnosis reads, as c64_debug diagnose does: one frame or two. */
const DIAGNOSED = 8192;
/** Instructions of a diagnosis without the waiting, and how many of them there are in equal distances over the run; one more looks at its end. */
export const DIAGNOSED_BUSY = 2 * DIAGNOSED;
export const MOST_BUSY = 6;
/** What depends on how long the program waits, and how it crashed: that is for the first one to say. */
const NOT_IN_BUSY = /^(?:hang|left_program|handler_too_long|frame_counter_stopped|loop_without_end|compare_without_effect|two_interrupt_sources|code_overwritten|writes_code|ran_into_non_code|return_to_wrong_address|kernal_not_visible|vector_without_kernal|indirect_jump_wraps|brk|jam|pc_outside_code)$/;
/** So many addresses executed for the first time are a new part of the program. */
const NEW_CODE = 40;
/** Instructions of one frame at most, all of 2 cycles. */
const FRAME_INSTRUCTIONS = 9_900;
/** After so many instructions the history is emptied: it holds a million entries, and the drive's CPU writes there as well. */
const HISTORY_INSTRUCTIONS = 5 * STRETCH;
const SETTLE = 14;
/** The scaler of VICE's window costs three quarters of the time of a frame without a GPU, and nobody watches the run. */
const FILTER = "VICIIFilter";

/** The buffer of the KERNAL for keys, and its length. */
const KEY_BUFFER = 0x0277;
export const KEYS_AT_ONCE = 10;

/**
 * Puts keys where the KERNAL keeps them until the program asks. VICE does the same, but only from the clock of a complete
 * boot on, so it is asked only for what does not fit.
 */
export async function typeInto(client: ReviewMonitor, text: string, replay?: Replay): Promise<void> {
  const waiting = (await client.memGet(KEY_COUNT, KEY_COUNT))[0]!;
  if (waiting + text.length > KEYS_AT_ONCE) return await client.keyboardFeed(text);
  for (const [address, bytes] of [[KEY_BUFFER + waiting, Buffer.from(text, "latin1")], [KEY_COUNT, Buffer.of(waiting + text.length)]] as const) {
    await client.memSet(address, bytes);
    replay?.poke(address, [...bytes]);
  }
}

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
  const { prg, symbols } = options;
  const { image, entry } = imageOf(prg);
  const metadata = await client.registersAvailable(0);
  const driver = new ViceScenarioDriver(client, {
    source: { kind: "prg", bytes: prg }, clock: { kind: "address", ...awaited(image, entry), label: "the program's entry point" },
    bootToBasic: options.bootToBasic, captureDirectory: async () => { throw new Error("The check writes no files."); },
    addressSymbols: symbols, firstFrameTimeoutMs: LOOK_MS, typeKeys: (text) => typeInto(client, text), ...(options.signal ? { signal: options.signal } : {}),
  });
  const filter = await client.resourceGet(FILTER).then(({ value }) => Number(value), () => undefined);
  let depth: number | undefined;
  try {
    if (filter) await client.resourceSet(FILTER, 0);
    depth = await startFreshHistory(client);
    await driver.start({ name: "check", backends: ["vice"], steps: [], lastFrame: Number.MAX_SAFE_INTEGER } as unknown as ScenarioPlan);
    const noStart = await start(client, () => driver.waitForFrame(0), image, entry, metadata);
    await driver.disarmClock();
    const runner = new Runner(client, driver, metadata, image, options);
    return noStart ? await runner.standing(noStart) : await runner.run();
  } finally {
    try { await driver.finish(); } finally {
      if (filter) await client.resourceSet(FILTER, filter);
      if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth);
    }
  }
}

/** A replay that begins with the next instruction of the stopped CPU. */
export async function replayFrom(client: ReviewMonitor, image: ProgramImage, metadata: readonly ViceRegisterMetadata[]): Promise<Replay> {
  const timing = await videoTiming(client);
  const values = await client.registersGet(0);
  const named = (name: string) => {
    const id = metadata.find((register) => register.name.toUpperCase() === name)?.id;
    return values.find((value) => value.id === id)?.value ?? 0;
  };
  const [ram, seen, io] = [await readViceBank(client, "ram", 0, 0xffff), await client.memGet(0, 0xffff), await readViceBank(client, "io", 0xd000, 0xdfff)];
  // The bank "ram" holds the RAM below the CPU port, which VICE shows as 0.
  ram.set(seen.subarray(0, 2), 0);
  // The history begins with this instruction; what RUN did is dropped.
  await startFreshHistory(client);
  return new Replay({ ram, rom: seen, io, timing, line: named("LIN"), cycle: named("CYC"), image: { start: image.address, end: image.address + image.bytes.length } });
}

class Runner {
  private replay!: Replay;
  private readonly pictures: Picture[] = [];
  private readonly diagnoses: Array<{ frame: number; found: Findings }> = [];
  private readonly inputs: Array<{ frame: number; label: string }> = [];
  private readonly releases: Array<{ frame: number; port: 1 | 2 }> = [];
  private wanted: Array<{ frame: number; label: string; asked?: true }> = [];
  private shots = 0;
  private deadline = Number.POSITIVE_INFINITY;
  private readonly missed: string[] = [];
  private readonly keyboard = new KeyboardWatch();
  private keyScans = 0;
  /** The rules have ended the run. */
  private ended = false;
  /** Instructions of the last frame, and those that VICE has executed since the history was emptied. */
  private perFrame = FRAME_INSTRUCTIONS;
  private kept = 0;
  /** The replay has read further than the answer that it asked for. */
  private ahead = false;
  private cyclesPerInstruction = 3.4;
  private latest: Buffer | undefined;
  private diagnosed = 0;
  private busy = 0;
  private latestNew = 0;

  constructor(
    private readonly client: ReviewMonitor, private readonly driver: ViceScenarioDriver, private readonly metadata: readonly ViceRegisterMetadata[],
    private readonly image: ProgramImage, private readonly options: RunOptions,
  ) {}

  /** What there is of a program that did not start: the state of the machine and its picture. */
  async standing(noStart: NoStart): Promise<ReviewRun> {
    this.replay = await replayFrom(this.client, this.image, this.metadata);
    await this.keepPicture("end");
    return { replay: this.replay, pictures: this.pictures, diagnoses: [], inputs: [], image: this.image, late: false, faults: [], missed: [], noStart };
  }

  async run(): Promise<ReviewRun> {
    const { options, driver } = this;
    const { player } = options;
    this.replay = await replayFrom(this.client, this.image, this.metadata);
    const { replay } = this;
    replay.busy = new BusyLog(DIAGNOSED_BUSY, (answer) => { if (this.busy < MOST_BUSY && replay.completed >= this.busy * this.options.frames / MOST_BUSY) this.diagnoseBusy(answer); });
    const view = { text: () => replay.screenText(), byte: (address: number) => address >= 0xd000 && address < 0xe000 ? replay.io[address - 0xd000]! : replay.ram[address]!, asksForKey: () => replay.asksForKey, lowerCase: () => (replay.io[0x18]! & 2) !== 0 };
    replay.onFrame = (frame) => {
      this.keyboard.frame(replay.keyScans > this.keyScans, replay.ram[KEY_COUNT] !== 0);
      this.keyScans = replay.keyScans;
      player.frame(frame, view);
      options.onFrame?.(frame, view.byte);
    };
    player.frame(0, view);
    this.wanted.push({ frame: Math.min(50, options.frames - 1, player.next === undefined || player.next < 4 ? 50 : player.next - 3), label: "start" });
    let end = options.frames;
    this.deadline = Date.now() + (options.mostMs ?? Number.POSITIVE_INFINITY);
    let late = false;
    for (;;) {
      options.signal?.throwIfAborted();
      const frame = replay.completed;
      if (this.over(frame) || this.ended) {
        if (replay.returned !== undefined) player.settle(frame, view);
        break;
      }
      if (Date.now() > this.deadline) { late = true; break; }
      if (player.inputs.length > 0) {
        // The picture of the moment before, when the last one is still to come.
        if (this.wanted.length > 0 && !player.inputs[0]!.quiet) await this.takePicture();
        for (const input of player.inputs.splice(0)) await this.apply(input);
        // What the input leads to is watched for a second at least.
        end = Math.max(end, replay.completed + 60);
      }
      while (this.releases.length > 0 && this.releases[0]!.frame <= replay.completed) {
        const { port } = this.releases.shift()!;
        if (!this.releases.some((release) => release.port === port)) await driver.applyJoystick(port, 0xff);
      }
      while (this.wanted.length > 0 && this.wanted[0]!.frame <= replay.completed) await this.takePicture();
      if (player.done && replay.completed >= end) break;
      if (!player.done) end = Math.max(end, replay.completed + 1);
      const target = Math.min(end, ...[player.next, this.releases[0]?.frame, this.wanted[0]?.frame].filter((value) => value !== undefined).map((value) => Math.max(value!, replay.completed + 1)));
      if (options.pilot) await this.fly(options.pilot, target);
      else await this.advance(target, player.waiting ? WATCH : STRETCH);
    }
    await this.finish();
    return { replay, pictures: this.pictures, diagnoses: this.diagnoses, inputs: this.inputs, ...(options.pilot ? { played: replay.completed } : this.inputs.length > 0 ? { played: this.inputs[this.inputs.length - 1]!.frame } : {}), image: this.image, late, faults: this.keyboard.dead ? [`${DEAD_KEYBOARD}.`] : [], missed: this.missed };
  }

  /** Whether nothing of the program is left to run. */
  private over(frame: number): boolean {
    const { replay } = this;
    if (replay.end) return true;
    if (replay.returned === undefined || frame - replay.frameOf(replay.returned.cycle) < 5) return false;
    const recent = replay.last - 5 * replay.frameCycles;
    // An interrupt handler of the program's own goes on after its return to BASIC.
    return ![...replay.handlers.values()].some(({ system, starts }) => !system && starts[starts.length - 1]! > recent);
  }

  /**
   * Frame by frame to `target`, with a stop at the start of each one: VICE takes the commands of the monitor there. The
   * memory that the rules read comes first, so the next frame runs while the last one is replayed. It ends earlier when
   * the run loop has something to do.
   */
  private async fly(pilot: Pilot, target: number): Promise<void> {
    const { client, replay, options } = this;
    const { player } = options;
    const next = (joy: PilotTurn["joy"]) => client.batch(() => {
      const joysticks = joy.map(({ port, mask }) => client.joyportSet(port, mask));
      const exit = client.exitMonitor();
      const memory = Promise.all(pilot.reads.map(({ from, to }) => client.memGet(from, to)));
      const history = client.cpuHistoryFrame(Math.min(FRAME_INSTRUCTIONS, Math.ceil(this.perFrame * 1.3) + 300));
      const sent = Promise.all([...joysticks, exit, memory, history]);
      sent.catch(() => {}); // a failure is seen where its answer is awaited
      return { memory, history };
    }, BATCH_TIMEOUT_MS);
    if (this.kept > HISTORY_INSTRUCTIONS) { await startFreshHistory(client); this.kept = 0; }
    let frame = replay.completed + 1;
    let running = next([]);
    for (;;) {
      options.signal?.throwIfAborted();
      const memory = await running.memory;
      const byte = (address: number) => {
        const index = pilot.reads.findIndex(({ from, to }) => address >= from && address <= to);
        return index < 0 ? 0 : memory[index]![address - pilot.reads[index]!.from]!;
      };
      const turn = pilot.frame({ frame, byte }, player.done && this.releases.length === 0);
      for (const { port } of turn.joy) await this.driver.attachJoystick(port);
      const pause = turn.end || turn.shots.length > 0 || turn.stores.length > 0 || turn.keys.length > 0 || player.inputs.length > 0
        || frame >= target || this.kept > HISTORY_INSTRUCTIONS || this.over(replay.completed);
      const done = running;
      if (!pause) running = next(turn.joy);
      await this.follow(done.history);
      if (pause) return await this.obey(turn, frame);
      frame += 1;
      if (replay.end) { await this.follow(running.history); return; }
    }
  }

  /** What the rules want while the machine stands still. */
  private async obey({ joy, keys, shots, stores, end }: PilotTurn, frame: number): Promise<void> {
    const { client, replay } = this;
    for (const { port, mask } of joy) await client.joyportSet(port, mask);
    for (const { address, bytes } of stores) {
      await client.memSet(address, Buffer.from(bytes));
      replay.poke(address, bytes);
    }
    for (const key of keys) await this.type(key);
    for (const label of shots) this.shoot(frame, label);
    if (!end) return;
    this.ended = true;
    // Over the start of the next frame, so that the values at the end of this one are seen.
    if (!replay.end) await this.step(20);
  }

  /** The replay of one frame. An answer that begins too late is read again with all that VICE gives. */
  private async follow(history: Promise<Buffer>): Promise<void> {
    const { client, replay } = this;
    let frame = await history;
    const known = this.ahead;
    this.ahead = !replay.follows(frame, this.metadata);
    // VICE may have run the next frame already, whose own answer then brings nothing new.
    if (this.ahead) frame = await client.cpuHistoryFrame(0xffff);
    const before = replay.instructions;
    this.digest(frame, FRAME_INSTRUCTIONS, known);
    const added = replay.instructions - before;
    this.perFrame = Math.max(added, this.perFrame * 0.9);
    this.kept += added;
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
    while (!this.replay.end && this.replay.returned === undefined && instructions() > 2.5 * STRETCH && Date.now() <= this.deadline) {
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
    if (this.kept + count > HISTORY_INSTRUCTIONS) { await startFreshHistory(client); this.kept = 0; }
    this.kept += count;
    await client.stepInstructions(count, { waitForStopMs: STEP_TIMEOUT_MS });
    return await client.cpuHistoryFrame(Math.min(0xffff, count + 8));
  }

  private digest(frame: Buffer, count: number, known = false): void {
    const { replay } = this;
    const before = replay.last;
    const added = replay.feed(frame, this.metadata);
    if (added === 0 && !replay.end && !known) throw new Error("The CPU executed no instruction, or VICE keeps no CPU history: the check needs VICE 3.10 or later.");
    if (added > 100 && !Number.isNaN(before)) this.cyclesPerInstruction = Math.max(2, (replay.last - before) / added);
    this.latest = frame;
    this.latestNew += replay.fresh;
    if (this.latestNew >= NEW_CODE && count >= 2000 && !replay.end) {
      this.latestNew = 0;
      if (this.diagnosed < MOST_DIAGNOSES) this.diagnose();
    }
    this.options.onProgress?.(replay.completed);
  }

  private diagnose(chips?: ChipState): void {
    if (!this.latest) return;
    this.diagnosed += 1;
    const { replay } = this;
    this.diagnoses.push({ frame: replay.completed, found: this.look(tail(this.latest, DIAGNOSED), (count) => replay.instructions === count, chips) });
  }

  /** The same for a piece of the run without its waiting. */
  private diagnoseBusy(answer: Buffer): void {
    if (answer.readUInt32LE(12) === 0) return;
    this.busy += 1;
    const { faults, remarks } = this.look(answer, () => this.busy === 1);
    const known = ({ kind }: { readonly kind: string }) => !NOT_IN_BUSY.test(kind);
    this.diagnoses.push({ frame: this.replay.completed, found: { faults: faults.filter(known), remarks: remarks.filter(known) } });
  }

  private look(answer: Buffer, complete: (count: number) => boolean, chips?: ChipState): Findings {
    const { replay, options, image } = this;
    const history = parseCpuHistory(answer, this.metadata);
    const { registers } = replay;
    return investigate({
      view: { registers: { ...registers, line: replay.lineOf(replay.last), cycle: replay.cycleOf(replay.last) } as never, memory: replay.view(), history, checkpoints: [] },
      ram: Uint8Array.from(replay.ram), io: Uint8Array.from(replay.io), image, symbols: options.symbols, stopped: false, complete: complete(history.length),
      frameCycles: cyclesPerFrame(replay.timing), lines: 0, ...(options.segments?.length ? { segments: options.segments } : {}), ...(chips ? { chips } : {}),
    }).found;
  }

  private async finish(): Promise<void> {
    const { options, replay } = this;
    let chips: ChipState | undefined;
    try { chips = options.snapshot ? parseChipState(await options.snapshot()) : undefined; } catch { /* the diagnosis says less without it */ }
    if (this.latest && this.latest.readUInt32LE(12) < DIAGNOSED && replay.instructions > this.latest.readUInt32LE(12) && this.kept > DIAGNOSED) {
      this.latest = await this.client.cpuHistoryFrame(DIAGNOSED);
    }
    // The one of the last moment comes last: it is the state that remains.
    if (replay.busy) this.diagnoseBusy(replay.busy.take());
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
    if (input.key !== undefined) await this.type(input.key);
    if (input.disk !== undefined) await this.options.changeDisk!(input.disk);
    if (input.quiet) return;
    this.inputs.push({ frame, label: input.label });
    if (input.shot !== undefined) this.shoot(frame, input.shot);
    else if (this.pictures.length + this.wanted.length < MOST_PICTURES - 1) this.wanted.push({ frame: frame + input.hold + SETTLE, label: input.label });
  }

  private async type(text: string): Promise<void> {
    await typeInto(this.client, text, this.replay);
    this.keyboard.key();
  }

  /** A picture that somebody asked for. */
  private shoot(frame: number, label: string): void {
    if (this.shots >= MOST_SHOTS) { this.missed.push(label); return; }
    this.shots += 1;
    this.wanted.unshift({ frame, label, asked: true });
  }

  /** Runs to the lines between two pictures, where VICE has drawn the whole last one, and reads it. */
  private async takePicture(): Promise<void> {
    const { label, asked } = this.wanted.shift()!;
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
    await this.keepPicture(label, asked);
  }

  private async keepPicture(label: string, asked?: true): Promise<void> {
    const display = await this.client.displayGet();
    if (display.bitsPerPixel !== 8 || display.pixels.length < display.debugWidth * display.debugHeight || display.pixels.length === 0) return;
    this.pictures.push({ frame: this.replay.completed, label, ...(asked ? { asked } : {}), picture: visiblePicture({ width: display.debugWidth, height: display.debugHeight, pixels: Uint8Array.from(display.pixels) }) });
  }
}
