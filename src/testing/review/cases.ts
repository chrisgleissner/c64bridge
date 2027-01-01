/**
 * Plays many short cases of one program, each in a machine that was switched on for it and with its own disk, in several
 * VICE at once. A case follows the screen, the keyboard buffer and the memory, not each instruction: it takes the time of
 * the emulation and little more.
 */
import type { ProgramImage } from "../../debugger/code.js";
import { MOST_HISTORY, startFreshHistory } from "../../vice/cpuHistory.js";
import { readChipsWithoutTimers } from "../../vice/ciaRead.js";
import { viceBankIds } from "../../vice/memoryBanks.js";
import { parseCpuHistory, type ViceRegisterMetadata } from "../../vice/viceClient.js";
import { visiblePicture } from "../borderProfile.js";
import { brkOrigin, formatWord, jamAt, KERNAL_BRK_HANDLER, returnAddresses } from "../crashDiagnosis.js";
import type { ScenarioPlan } from "../scenario.js";
import { ViceScenarioDriver, type ViceScenarioOptions } from "../scenarioRunnerVice.js";
import { BATCH_TIMEOUT_MS } from "../viceRunAhead.js";
import { AT_BRK, brkText, fateOfBrk, OPEN_FRAMES } from "./brk.js";
import { bootWithDisk, CaseDisk, contentText, type DiskState, type DriveControl } from "./caseDisk.js";
import { DEAD_KEYBOARD, KeyboardWatch } from "./keyboard.js";
import { inSystem, waitsForLine, itemLayout, KEY_COUNT, KEY_SCAN, screenTextOf } from "./replay.js";
import { outcomeOf } from "./outcome.js";
import { addLines } from "./report.js";
import { withRunFolder } from "./runFolder.js";
import { replayFrom, typeInto, type Picture, type ReviewMonitor } from "./runVice.js";
import { ScriptPlayer, type DiskImage, type parseScript } from "./script.js";
import { awaited, imageOf, lacksLine, LOOK_MS, noLineText, noStartText, start } from "./start.js";

/** What a file must be at the end: `true` present, `false` absent, or a text that its content has. */
export type FileTest = readonly [name: string, wanted: boolean | string];

export interface CasePlan {
  readonly name: string;
  readonly steps: ReturnType<typeof parseScript>;
  readonly disk?: DiskImage;
  readonly state: DiskState;
  /** The case whose disk this one goes on with, as it is at its end. */
  readonly from?: string;
  /** Changes the disk of `from` before the case starts, for a state such as "full". */
  readonly prepare?: (disk: DiskImage) => DiskImage;
  readonly files: readonly FileTest[];
  /** The value of VICE's MachineVideoStandard. */
  readonly standard?: number;
}

export interface CaseResult {
  readonly plan: CasePlan;
  readonly frames: number;
  /** Why the case failed, with the step; empty when it passed. */
  readonly failures: readonly string[];
  /** The screen at the failure. */
  readonly screen?: string;
  /** What the program changed on its disks. */
  readonly changes?: string;
  readonly disk?: DiskImage;
  readonly shots: readonly Picture[];
  /** Steps that found the text of waitFor on the screen as it was before the input. */
  readonly early?: readonly number[];
  /** The program ended without an error: `in frame 40 during step 3`. */
  readonly returned?: string;
  /** The program never came to its first instruction, which is the same in each case. */
  readonly noStart?: boolean;
  /** The next case needs another emulator. */
  readonly spent?: boolean;
}

export interface CaseTools {
  readonly bootToBasic: ViceScenarioOptions["bootToBasic"];
  readonly attachDisk?: DriveControl["attachDisk"];
}

export interface CaseOptions {
  readonly prg: Uint8Array;
  readonly patience: number;
  /** `label+3 (line 40)` for an address of the program. */
  readonly place: (address: number) => string;
  readonly symbols: ReadonlyMap<number, string>;
  readonly lineOf: (address: number) => string | undefined;
  readonly signal?: AbortSignal;
}

const STANDARD = "MachineVideoStandard";
/** Frames that run without a look at the machine, while a text is awaited and otherwise. */
const WATCH = 4;
const STRIDE = 8;
/** Frames after the last step, in which a crash is noticed and the drive finishes. */
const REST = 25;
const REST_WITH_DISK = 50;
/** The motor of a 1541 turns until about a second after the last access; a file that is being written is finished first. */
const LONGEST_REST = 600;
const MOTOR = 0x1c00;
/** Frames of keys after which the history of the CPU is emptied (see vice/cpuHistory.ts). */
const KEEP_HISTORY = 25;
/** Instructions of one frame at most; the entries of a frame before do no harm. */
const FRAME_INSTRUCTIONS = 9_900;
const LONGEST_CASE_MS = 120_000;
/** Frames in which a program that hangs shows it: a wait for a raster line that never comes needs 10. */
const HANGS = 12;

/**
 * Follows the reads and writes of the count of waiting keys: the program asks for a key when it has read the count since
 * it took the last one or emptied the buffer.
 */
export class KeyWatch {
  asks = false;
  /** The keyboard was read in the instructions of the last call: by the scan of the KERNAL, or at $DC01. */
  scans = false;

  feed(frame: Buffer, metadata: readonly ViceRegisterMetadata[]): void {
    const count = frame.readUInt32LE(12);
    if (count === 0) return;
    const stride = frame[16]! + 1;
    const { cycle, pc } = itemLayout(frame, 16, metadata);
    this.scans = false;
    for (let item = 16 + cycle + 9, index = 0; index < count && item + 2 < frame.length; index += 1, item += stride) {
      const op = frame[item]!;
      if (frame.readUInt16LE(item - cycle - 9 + pc) === KEY_SCAN || (frame[item + 1] === 1 && frame[item + 2] === 0xdc && (op & 0x0c) === 0x0c && op >> 5 !== 4)) this.scans = true;
      if (frame[item + 1] !== KEY_COUNT) continue;
      const page = op & 0x1f;
      // Zero page: columns 4 to 6 of the even rows; absolute: $xxC, $xxD, $xxE with a high byte of 0.
      if (!(page >= 4 && page <= 6) && !(page >= 0x0c && page <= 0x0e && frame[item + 2] === 0 && op !== 0x4c && op !== 0x6c)) continue;
      const group = op >> 5;
      // STA, STX, STY are the row $8x; INC, DEC and the shifts end in 6 or E, except LDX.
      this.asks = !(group === 4 || ((op & 3) === 2 && group !== 5));
    }
  }
}

/** Runs one case on a stopped VICE. */
export async function runCase(client: ReviewMonitor, tools: CaseTools, plan: CasePlan, options: CaseOptions, given: DiskImage | undefined = plan.disk): Promise<CaseResult> {
  return await withRunFolder((directory) => playCase(client, tools, plan, options, given, directory));
}

async function playCase(client: ReviewMonitor, tools: CaseTools, plan: CasePlan, options: CaseOptions, given: DiskImage | undefined, directory: string): Promise<CaseResult> {
  const { prg, signal } = options;
  const disk = new CaseDisk({
    resourceGet: (name) => client.resourceGet(name), resourceSet: (name, value) => client.resourceSet(name, value),
    attachDisk: tools.attachDisk ?? (async () => { throw new Error("This VICE cannot change disks."); }),
  }, directory);
  const { image, entry } = imageOf(prg);
  const metadata = await client.registersAvailable(0);
  const driver = new ViceScenarioDriver(client, {
    source: { kind: "prg", bytes: prg }, clock: { kind: "address", ...awaited(image, entry), label: "the program's entry point" }, firstFrameTimeoutMs: LOOK_MS, hardReset: true,
    bootToBasic: given && !plan.state.removed ? bootWithDisk(tools.bootToBasic, client) : tools.bootToBasic, captureDirectory: async () => directory, typeKeys: (text) => typeInto(client, text), ...(signal ? { signal } : {}),
  });
    const run = new CaseRun(client, driver, disk, plan, options, metadata, image);
    let end: Awaited<ReturnType<CaseRun["play"]>>;
    let changes: string | undefined;
    try {
      await disk.start(given && plan.prepare ? plan.prepare(given) : given, plan.state);
      // After the drive: VICE 3.10 resets its clock with the standard, and hangs when the drive is set then and its motor still turns.
      if (plan.standard !== undefined && Number((await client.resourceGet(STANDARD)).value) !== plan.standard) await client.resourceSet(STANDARD, plan.standard);
      await driver.start({ name: "case", backends: ["vice"], steps: [], lastFrame: Number.MAX_SAFE_INTEGER } as unknown as ScenarioPlan);
      const noStart = await start(client, () => driver.waitForFrame(0), image, entry, metadata);
      await driver.disarmClock();
      end = noStart ? { frames: 0, failures: [noStartText(noStart, image, options.symbols)], shots: [], noStart: true } : await run.play();
      await run.finish();
    } catch (error) {
      // The connection may be gone; what ended the case is the message.
      await run.finish().catch(() => {});
      await disk.finish().catch(() => {});
      await driver.finish().catch(() => {});
      throw error;
    }
    // The disk first: the end of the driver lets the CPU run, and VICE takes a text command only while it stands still.
    await disk.finish();
    await driver.finish();
    changes = disk.changes();
    const files = end.failures.length > 0 ? [] : plan.files.flatMap(([name, wanted]) => fileFailure(name, wanted, disk.file(name)));
    const failures = end.noStart ? end.failures.map((text) => addLines(`${text[0]!.toLowerCase()}${text.slice(1)}`, options.lineOf)) : end.failures;
    const { image: left } = disk;
    return { plan, frames: end.frames, failures: [...failures, ...files], ...(end.noStart ? { noStart: true } : {}), shots: end.shots, early: run.early, ...(run.returned === undefined ? {} : { returned: run.returned }), ...(disk.spent ? { spent: true } : {}), ...(end.screen === undefined ? {} : { screen: end.screen }), ...(changes === undefined ? {} : { changes }), ...(left ? { disk: left } : {}) };
}

/** The case checks something of the program besides that it does not crash. */
export const expects = ({ steps, files }: CasePlan): boolean => files.length > 0 || steps.some(({ waitFor, texts, noTexts, tests }) => waitFor !== undefined || texts.length + noTexts.length + tests.length > 0);

/** The message above the last READY: `?SYNTAX ERROR IN 30`. */
function basicError(screen: string): string | undefined {
  const rows = screen.split("\n").map((row) => row.trim().replace(/\s+/g, " ")).filter((row) => row !== "");
  const above = rows[rows.lastIndexOf("READY.") - 1] ?? "";
  return /^\?.*ERROR|^BREAK/.test(above) ? above : undefined;
}

/** A connection that breaks means that the emulator has ended. */
export function problemOf(error: unknown, during: string): string {
  const text = error instanceof Error ? error.message : String(error);
  return /ECONNRESET|EPIPE|ECONNREFUSED|connection closed|not connected/i.test(text) ? `VICE has ended during the ${during} (${text.replace(/\.$/, "")})` : text;
}

function fileFailure(name: string, wanted: boolean | string, file: ReturnType<CaseDisk["file"]>): string[] {
  if (wanted === false) return file?.closed ? [`the disk has a file "${name}" at the end`] : [];
  if (!file) return [`the disk has no file "${name}" at the end`];
  if (!file.closed) return [`the file "${name}" was never closed, so its content is lost on a C64`];
  const { bytes } = file;
  if (wanted === true) return [];
  const plain = (text: string) => text.toUpperCase().replace(/\s+/g, " ");
  const content = contentText(bytes);
  return plain(content).includes(plain(wanted)) ? [] : [`the file "${name}" does not have "${wanted}"; its ${bytes.length} bytes begin with ${JSON.stringify(content.slice(0, 60))}`];
}

interface CaseEnd { readonly frames: number; readonly failures: readonly string[]; readonly screen?: string; readonly shots: readonly Picture[]; readonly noStart?: true }

class CaseRun {
  private readonly keys = new KeyWatch();
  private readonly keyboard = new KeyboardWatch();
  private frame = 0;
  private ram: Buffer = Buffer.alloc(0x10000);
  /** $D000-$DFFF. */
  private io: Buffer = Buffer.alloc(0x1000);
  private pc = 0;
  private sp = 0xff;
  /** Frames since the history was emptied. */
  private kept = Number.POSITIVE_INFINITY;
  private crash: string | undefined;
  returned: string | undefined;
  private readonly shots: Picture[] = [];
  private readonly releases = new Map<1 | 2, number>();
  private readonly player: ScriptPlayer;
  /** Stops the CPU at each BRK. */
  private brkStop: number | undefined;

  constructor(
    private readonly client: ReviewMonitor, private readonly driver: ViceScenarioDriver, private readonly disk: CaseDisk, private readonly plan: CasePlan, private readonly options: CaseOptions,
    private readonly metadata: readonly ViceRegisterMetadata[], private readonly image: ProgramImage,
  ) {
    this.player = new ScriptPlayer(plan.steps, options.patience, false);
  }

  get early(): readonly number[] { return this.player.early; }

  async play(): Promise<CaseEnd> {
    const { client, image } = this;
    const { id } = await client.checkpointCreate({ start: 0, end: 0xffff, stopOnHit: true, enabled: true, operations: { execute: true } });
    this.brkStop = id;
    await client.checkpointSetCondition(id, AT_BRK);
    const end = await this.steps();
    if (!lacksLine(image) || (end.failures.length === 0 && this.returned === undefined) || await this.ran(image)) return end;
    this.returned = undefined;
    return { ...end, failures: [noLineText(image, this.options.symbols)], noStart: true };
  }

  /** The next case in this emulator has no use for the checkpoint. */
  async finish(): Promise<void> {
    const id = this.brkStop;
    this.brkStop = undefined;
    if (id !== undefined) await this.client.checkpointDelete(id);
  }

  /** Whether the CPU was in the program in the last frames. */
  private async ran({ address, bytes }: ProgramImage): Promise<boolean> {
    return (await this.history(MOST_HISTORY)).some(({ pc }) => pc >= address && pc < address + bytes.length);
  }

  private async history(count: number) { return parseCpuHistory(await this.client.cpuHistoryFrame(count), this.metadata); }

  private async steps(): Promise<CaseEnd> {
    const { player } = this;
    const view = {
      text: () => this.screen(), lowerCase: () => (this.io[0x18]! & 2) !== 0,
      byte: (address: number) => address >= 0xd000 && address < 0xe000 ? this.io[address - 0xd000]! : this.ram[address]!,
      asksForKey: () => this.keys.asks && this.ram[KEY_COUNT] === 0 && this.keyboard.known,
    };
    const last = Date.now() + LONGEST_CASE_MS;
    let rest: number | undefined;
    let done: number | undefined;
    await this.run(1);
    for (;;) {
      this.options.signal?.throwIfAborted();
      const { place } = player;
      if (this.crash === undefined && Date.now() > last) this.crash = `the case took more than ${LONGEST_CASE_MS / 1000} s`;
      if (this.crash === undefined) player.frame(this.frame, view);
      const failures = this.crash === undefined ? player.failures : [this.crash];
      if (failures.length > 0) {
        const hangs = this.crash === undefined ? await this.hangs() : undefined;
        return { frames: this.frame, failures: failures.slice(0, 3).map((failure, index) => index === 0 ? `${player.failedAt ?? place}: ${failure.replace(/\.$/, "")}${hangs ? `; ${hangs}` : this.where()}` : failure), screen: view.text(), shots: this.shots };
      }
      await this.apply();
      if (player.done && this.releases.size === 0) {
        done ??= this.frame;
        rest ??= this.frame + (this.disk.image ? REST_WITH_DISK : REST);
        if (this.frame >= rest && !this.keyboard.open) {
          if (this.frame > done + LONGEST_REST || !await this.driveWorks()) {
            const hangs = await this.hangs();
            return { frames: this.frame, failures: hangs ? [`after the last step ${hangs}`] : [], shots: this.shots };
          }
          rest = this.frame + STRIDE;
        }
      }
      const due = [player.next, rest, ...this.releases.values()].filter((value) => value !== undefined).map((value) => Math.max(1, value - this.frame));
      await this.run(player.types || this.keyboard.open ? 1 : Math.min(player.waiting ? WATCH : STRIDE, ...due));
    }
  }

  private screen(): string { return screenTextOf(this.ram, this.io[0x18]!, this.io[0xd00]!); }

  private async apply(): Promise<void> {
    const { client, driver, player } = this;
    for (const { joy, hold, key, disk, shot, label } of player.inputs.splice(0)) {
      for (const { port, mask } of joy ?? []) {
        await driver.applyJoystick(port, mask);
        if (mask === 0xff) this.releases.delete(port); else this.releases.set(port, this.frame + hold);
      }
      if (key !== undefined) { await typeInto(client, key); this.keys.asks = false; this.keyboard.key(); }
      if (disk !== undefined) await this.disk.change(disk);
      if (shot === undefined) continue;
      const { bitsPerPixel, debugWidth: width, debugHeight: height, pixels } = await client.displayGet();
      if (bitsPerPixel === 8 && pixels.length >= width * height && pixels.length > 0) this.shots.push({ frame: this.frame, label: `${this.plan.name} ${label}`, picture: visiblePicture({ width, height, pixels: Uint8Array.from(pixels) }) });
    }
    for (const [port, frame] of this.releases) if (frame <= this.frame) { await driver.applyJoystick(port, 0xff); this.releases.delete(port); }
  }

  /** Lets the machine run for `count` frames and reads what the next decision needs. VICE stops at the start of each frame. */
  private async run(count: number): Promise<void> {
    const { client, player } = this;
    const { ram, io } = await viceBankIds(client);
    const follow = player.types || this.keyboard.open;
    if (follow && this.kept > KEEP_HISTORY) { await startFreshHistory(client); this.kept = 0; }
    // Each read of a CIA timer can end a transfer of the serial bus that is under way (vice/ciaRead.ts), and a case may use the disk at any time.
    const chips = (from: number, to: number) => client.memGetBank(from, to, io);
    const readChips = () => player.readsTimers ? chips(0xd000, 0xdfff) : readChipsWithoutTimers(chips);
    const read = client.batch(() => {
      const stops = Array.from({ length: count }, () => {
        const exit = client.exitMonitor();
        return Promise.all([client.registersGet(0), client.memGet(0, 0x01ff), exit]);
      });
      const all = [Promise.all(stops), client.memGetBank(0, 0xffff, ram), readChips(), follow ? client.cpuHistoryFrame(FRAME_INSTRUCTIONS) : Promise.resolve(undefined)] as const;
      return Promise.all(all);
    }, BATCH_TIMEOUT_MS);
    const [stops, memory, registers, history] = await read;
    this.kept += count;
    this.ram = memory;
    this.io = registers;
    const named = (values: Awaited<ReturnType<ReviewMonitor["registersGet"]>>, name: string) => values.find(({ id }) => id === this.metadata.find((register) => register.name.toUpperCase() === name)?.id)?.value ?? 0;
    const atBrk = ([values, low]: (typeof stops)[number]) => { const pc = named(values, "PC"); return this.brkStop !== undefined && pc > 1 && (pc < 0x200 ? low : memory)[pc] === 0 && !inSystem(pc, low[1]!); };
    const brks = stops.filter(atBrk);
    // A BRK stops the CPU in the middle of a frame.
    this.frame += count - brks.length;
    if (!this.crash && brks[0]) await this.brkAt(named(brks[0][0], "PC"), brks[0][1], count);
    let still = 0;
    for (const [values, low] of stops) {
      const pc = named(values, "PC");
      still = pc === this.pc ? still + 1 : 0;
      this.pc = pc;
      this.sp = named(values, "SP");
      memory.set(low, 0);
      if (pc !== KERNAL_BRK_HANDLER || this.crash) continue;
      const seen = await client.memGet(0, 0xffff);
      seen.set(low, 0);
      const origin = brkOrigin(seen, this.sp);
      if (origin !== undefined) this.crash = brkText(this.options.place, origin);
    }
    if (still > 0 && !this.crash) {
      const jam = await jamAt(client, this.pc);
      if (jam) this.crash = `the CPU halted at a JAM opcode at ${this.options.place(this.pc)}`;
    }
    const [, low] = stops[stops.length - 1]!;
    if (this.returned === undefined && !this.crash && waitsForLine(low, this.sp)) {
      this.returned = `in frame ${this.frame}${player.done ? "" : ` during step ${player.step}`}`;
      const error = basicError(this.screen());
      // BASIC cannot catch every error, so a case can only ask for its message.
      if (error && !player.awaits(error)) this.crash = `the program ended with "${error}"`;
    }
    if (!history) return this.keyboard.skip();
    this.keys.feed(history, this.metadata);
    this.keyboard.frame(this.keys.scans, memory[KEY_COUNT] !== 0);
    if (this.keyboard.dead) this.crash ??= DEAD_KEYBOARD;
  }

  /**
   * The CPU was at a BRK. With the KERNAL switched on, its handler or the program's own one behind $0316 follows, which has no
   * other use. With the KERNAL switched off the handler of the interrupts takes it.
   */
  private async brkAt(pc: number, low: Buffer, count: number): Promise<void> {
    const { client, ram } = this;
    if ((low[1]! & 2) !== 0) {
      if ((ram[0x0316]! | (ram[0x0317]! << 8)) !== KERNAL_BRK_HANDLER) await this.finish();
      return;
    }
    for (let frames = count + 1; ; frames += 1) {
      const fate = fateOfBrk(await this.history(Math.min(MOST_HISTORY, frames * FRAME_INSTRUCTIONS)), pc, ram);
      if (fate === "meant" || (fate === "open" && frames > count + OPEN_FRAMES)) return await this.finish();
      if (fate !== "open") {
        this.crash = brkText(this.options.place, pc, fate.handler);
        return;
      }
      await client.batch(() => Promise.all([client.exitMonitor(), client.registersGet(0)]), BATCH_TIMEOUT_MS);
      this.frame += 1;
    }
  }

  /** The program is in a loop that nothing can end. */
  private async hangs(): Promise<string | undefined> {
    const { client, image, metadata, options } = this;
    if (this.returned !== undefined) return undefined;
    const replay = await replayFrom(client, image, metadata);
    for (let frame = 0; frame < HANGS; frame += 1) {
      await client.batch(() => Promise.all([client.exitMonitor(), client.registersGet(0)]), BATCH_TIMEOUT_MS);
      replay.feed(await client.cpuHistoryFrame(FRAME_INSTRUCTIONS), metadata);
    }
    const { fault } = outcomeOf(replay, options.symbols);
    return fault && `the program hangs: ${addLines(`${fault[0]!.toLowerCase()}${fault.slice(1)}`, options.lineOf)}`;
  }

  private async driveWorks(): Promise<boolean> {
    // VICE does not answer a read of the memory of a drive that is off.
    return this.disk.has1541 && ((await this.client.memGetBank(MOTOR, MOTOR, 0, 1))[0]! & 4) !== 0;
  }

  /** Where the CPU is: in the program, or in the ROM and from where it was called. */
  private where(): string {
    if (this.crash) return ".";
    if (this.returned !== undefined) return `; the program returned to BASIC ${this.returned}.`;
    const { address: first, bytes } = this.image;
    const own = (address: number) => address >= first && address < first + bytes.length;
    if (own(this.pc)) return `; the CPU is at ${this.options.place(this.pc)}.`;
    const caller = returnAddresses(this.ram, this.sp, 12).find(own);
    return `; the CPU is at ${formatWord(this.pc)}${caller === undefined ? "" : `, called near ${this.options.place(caller)}`}.`;
  }
}

/**
 * All cases, `size` at a time. `open` starts a VICE, gives it to its function and stops it. A case that goes on with the
 * disk of another one waits for it.
 */
export async function runCases<Client extends ReviewMonitor>(plans: readonly CasePlan[], open: <T>(fn: (client: Client, tools: CaseTools) => Promise<T>) => Promise<T>, options: CaseOptions & { readonly size: number; readonly mostMs?: number; readonly onDone?: (done: number) => void }): Promise<CaseResult[]> {
  const results = new Map<CasePlan, CaseResult>();
  const waiting = [...plans];
  const source = (plan: CasePlan) => plans.find(({ name, standard }) => name === plan.from && standard === plan.standard);
  let wake: () => void = () => {};
  let changed = new Promise<void>((resolve) => { wake = resolve; });
  /** Everybody who waits looks again. The next one waits for a new promise: a fulfilled one would never let the others work. */
  const announce = () => {
    const before = wake;
    changed = new Promise<void>((resolve) => { wake = resolve; });
    before();
  };
  const finished = (result: CaseResult) => {
    results.set(result.plan, result);
    options.onDone?.(results.size);
    announce();
  };
  const last = Date.now() + (options.mostMs ?? Number.POSITIVE_INFINITY);
  /** The next case that can start now. */
  const ready = (): CasePlan | undefined => {
    if (Date.now() > last) for (const plan of waiting.splice(0)) finished({ plan, frames: 0, failures: [`not run, because the call took ${Math.round(options.mostMs! / 1000)} s`], shots: [] });
    const index = waiting.findIndex((plan) => plan.from === undefined || results.has(source(plan)!));
    return index < 0 ? undefined : waiting.splice(index, 1)[0];
  };
  const take = async (): Promise<CasePlan | undefined> => {
    for (;;) {
      const plan = ready();
      if (plan || waiting.length === 0) return plan;
      await changed;
    }
  };
  const problems: unknown[] = [];
  const worker = async (): Promise<void> => {
    let attempts = 0;
    for (let next = await take(); next; next = await take()) {
      try {
        await open(async (client, tools) => {
          // Nobody waits here for the disk of another case: an emulator without work costs a processor.
          for (; next; next = ready()) {
            const plan = next;
            const before = plan.from === undefined ? undefined : results.get(source(plan)!)!;
            if (before?.failures.length && !before.disk) {
              finished({ plan, frames: 0, failures: [`not run, because the case "${plan.from}" did not finish`], shots: [] });
              continue;
            }
            const given = before ? before.disk : plan.disk;
            let result: CaseResult;
            try {
              result = await runCase(client, tools, plan, options, given);
            } catch (error) {
              options.signal?.throwIfAborted();
              // The emulator may be in any state: the next case gets a new one.
              result = { plan, frames: 0, failures: [`not finished: ${problemOf(error, "case")}`], shots: [], spent: true };
            }
            finished(result);
            if (result.spent) return;
          }
        });
      } catch (error) {
        options.signal?.throwIfAborted();
        problems.push(error);
        if (!next || results.has(next)) continue;
        waiting.unshift(next);
        announce();
        // A computer under load can miss the start of an emulator once.
        if ((attempts += 1) > 1) return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.size, plans.length) }, worker));
  // A VICE that could not start leaves its case to the others; without any there is no result.
  if (results.size === 0) throw problems[0];
  for (const plan of waiting) finished({ plan, frames: 0, failures: [`not run: ${problems[0] instanceof Error ? problems[0].message : "VICE did not start"}`], shots: [] });
  return plans.map((plan) => results.get(plan)!);
}
