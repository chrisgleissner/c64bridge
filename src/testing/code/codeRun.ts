/**
 * Runs a program on a VICE of its own and serves the test code of the caller (sandbox.ts). The CPU stands still while the
 * code thinks. One exchange with VICE carries the inputs, the end of the stop, and what the code will see at the next one:
 * the registers and the pages of the memory that it has read lately. A page that is missing costs an exchange of its own.
 */
import { MOST_HISTORY, startFreshHistory } from "../../vice/cpuHistory.js";
import { screenLayoutFromRegisters } from "../../device.js";
import { ioVisible } from "../../vice/ciaRead.js";
import { viceBankIds } from "../../vice/memoryBanks.js";
import { parseCpuHistory, type ViceRegisterMetadata } from "../../vice/viceClient.js";
import { typedKeys } from "../../tools/keyText.js";
import { compactDisassembly, disassemble } from "../../tools/translation/disassembler.js";
import { visiblePicture } from "../borderProfile.js";
import { brkOrigin, jamAt, KERNAL_BRK_HANDLER } from "../crashDiagnosis.js";
import type { ScenarioPlan } from "../scenario.js";
import { ViceScenarioDriver } from "../scenarioRunnerVice.js";
import { BATCH_TIMEOUT_MS } from "../viceRunAhead.js";
import { AT_BRK, brkText, fateOfBrk, OPEN_FRAMES } from "../review/brk.js";
import { bootWithDisk, CaseDisk, type DiskState } from "../review/caseDisk.js";
import { KeyWatch, problemOf, type CaseTools } from "../review/cases.js";
import { labelAddress } from "../review/labels.js";
import { usedBits } from "../review/registers.js";
import { inSystem, KEY_COUNT, screenTextOf } from "../review/replay.js";
import { addLines } from "../review/report.js";
import { withRunFolder } from "../review/runFolder.js";
import { typeInto, type Picture, type ReviewMonitor } from "../review/runVice.js";
import { DISK_ACTIONS, type DiskAction, type DiskImage } from "../review/script.js";
import { awaited, imageOf, lacksLine, LOOK_MS, noLineText, noStartText, start as startProgram } from "../review/start.js";
import { CHIPS, PAGES, VIEW, type CodeAction, type CodeAnswer, type CodeProcess, type CodeRequest, type CodeState, type Part } from "./codeProcess.js";

export interface CodeRunOptions {
  readonly prg: Uint8Array;
  readonly symbols: ReadonlyMap<string, number>;
  /** `label+3 (line 40)` for an address of the program. */
  readonly place: (address: number) => string;
  readonly names: ReadonlyMap<number, string>;
  readonly lineOf: (address: number) => string | undefined;
  /** The drive has a disk that the code changes, or that the program writes to. */
  readonly disk?: { readonly disk?: DiskImage; readonly state: DiskState };
  readonly mostMs: number;
  readonly signal?: AbortSignal;
  readonly onFrame?: (frame: number) => void;
}

export interface CodeRunResult {
  readonly frames: number;
  readonly standard: "PAL" | "NTSC";
  /** What the code returned, as text. */
  readonly result?: string;
  readonly failure?: { readonly message: string; readonly line?: number; readonly frame: number };
  readonly shots: readonly Picture[];
  readonly missed: readonly string[];
  readonly changes?: string;
}

/** Frames of one exchange when the code does not look at them: a cancelled call waits for them. */
const STRIDE = 50;
const MOST_SHOTS = 12;
/** Frames that a program may take to ask for the next key: half a minute. */
const PATIENCE = 1_500;
/** After so many frames RUN has come to the program, or never does. */
const STARTED = 100;
const KEEP_HISTORY = 25;
const FRAME_INSTRUCTIONS = 9_900;
const IO = 0xd000;
/** The flag I of the CPU. */
const INTERRUPTS_WAIT = 4;
/** The key count of the KERNAL, the register of the VIC that says where the text is, and that of the bank. */
const KEYS: Part = [0, KEY_COUNT, KEY_COUNT];
const D018: Part = [CHIPS, 0x18, 0x18];
const DD00: Part = [CHIPS + 0x0d, 0, 0];
/** The type of drive 8; 0 is none. */
const DRIVE = "Drive8Type";
/** So many frames a BRK is looked for in any case: the program may switch the KERNAL off in them. */
const EARLY = 50;
/** Frames for which a page that the code has read comes along. */
const REMEMBERED = 25;
const USED = Uint8Array.from({ length: 0x1000 }, (_, index) => usedBits(IO + index));
/** The first pixel of visiblePicture: x as for sprites, y as the raster line. */
const LEFT = -8;
const TOP = { PAL: 16, NTSC: 28 } as const;

/** The end of the run with a reason that the code did not cause. */
class RunOver extends Error {}

/** The mistake in the text of the code, if it has one; the machine does not have to start for it. */
export async function readCode(code: CodeProcess, signal?: AbortSignal): Promise<CodeRunResult | undefined> {
  const first = await code.next(signal);
  if (first.op !== "failed") return undefined;
  const { message, line } = first;
  return { frames: 0, standard: "PAL", failure: { message, ...(line === undefined ? {} : { line }), frame: 0 }, shots: [], missed: [] };
}

/** Runs the code that readCode() has found to be without a mistake. */
export async function runCode(client: ReviewMonitor, tools: CaseTools, code: CodeProcess, options: CodeRunOptions): Promise<CodeRunResult> {
  return await withRunFolder(async (directory) => {
    const run = new CodeRun(client, tools, code, options, directory);
    try {
      return await run.play();
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof CodeFailed) return run.failed(error.message, error.line);
      return run.failed(error instanceof RunOver ? error.message : problemOf(error, "run"));
    } finally {
      await run.close();
    }
  });
}

class CodeRun {
  private readonly disk: CaseDisk;
  private driver!: ViceScenarioDriver;
  private metadata: readonly ViceRegisterMetadata[] = [];
  private banks = { ram: 0, io: 0 };
  private standard: "PAL" | "NTSC" = "PAL";
  private readonly memory: Buffer = Buffer.alloc(PAGES * 256);
  private state: CodeState = { frame: 0, pc: 0, a: 0, x: 0, y: 0, sp: 0, flags: 0, line: 0, cycle: 0 };
  private image: (NonNullable<CodeAnswer["image"]> & { readonly pixels: Uint8Array }) | undefined;
  private images = 0;
  /** The parts of `memory` that are as at this stop, by page, and what the code has read of each page lately, with the frame. */
  private readonly here = new Map<number, Part>();
  private readonly read = new Map<number, { part: Part; frame: number }>();
  /** The code has looked at the picture or the text since the last exchange, so it will do so again. */
  private wants = { picture: false, text: false };
  /** Inputs that VICE gets with the next exchange. */
  private readonly inputs: Array<() => Promise<unknown>> = [];
  private readonly joystick = new Map<1 | 2, number>();
  private readonly hooks = new Map<number, number>();
  private hit: number | undefined;
  /** Stops the CPU where a routine that the code has called comes back to. */
  private back: number | undefined;
  private returned = false;
  /** Stops in the middle of a frame that the code has not asked for. */
  private strays = 0;
  /** The CPU stands at these addresses at several stops, but goes on. */
  private readonly notJammed = new Set<number>();
  private still = 0;
  private history: KeyWatch | undefined;
  private kept = Number.POSITIVE_INFINITY;
  private frames = 0;
  private readonly shots: Picture[] = [];
  private readonly missed: string[] = [];
  private readonly last: number;
  private reported = 0;
  private diskStarted = false;
  private driveOn = true;
  /** Stops the CPU at the first instruction of code without a BASIC line, which RUN may never come to. */
  private unstarted: number | undefined;
  /** Stops the CPU at each BRK, until one has shown that the program uses it. */
  private brkStop: number | undefined;
  private brkStops = true;
  /** The port of the CPU, which switches the ROMs. */
  private port = 0;
  /** The drive of the machine, when the run has taken it out. */
  private drive: number | undefined;
  /** A BRK that the KERNAL has not taken, until the instructions behind it say what became of it. */
  private taken: { readonly pc: number; readonly frame: number; exchanges: number; readonly most: number } | undefined;

  constructor(private readonly client: ReviewMonitor, private readonly tools: CaseTools, private readonly code: CodeProcess, private readonly options: CodeRunOptions, directory: string) {
    this.last = Date.now() + options.mostMs;
    this.disk = new CaseDisk({
      resourceGet: (name) => client.resourceGet(name), resourceSet: (name, value) => client.resourceSet(name, value),
      attachDisk: tools.attachDisk ?? (async () => { throw new Error("This VICE cannot change disks."); }),
    }, directory);
  }

  async play(): Promise<CodeRunResult> {
    const { client, options } = this;
    this.metadata = await client.registersAvailable(0);
    this.banks = await viceBankIds(client);
    this.standard = Number((await client.resourceGet("MachineVideoStandard")).value) === 2 ? "NTSC" : "PAL";
    if (options.disk) {
      this.diskStarted = true;
      await this.disk.start(options.disk.disk, options.disk.state);
      this.driveOn = !options.disk.state.off;
    } else {
      // The emulation of a drive that nobody uses takes time in each frame.
      const type = await client.resourceGet(DRIVE).then(({ value }) => Number(value), () => 0);
      if (type !== 0) { await client.resourceSet(DRIVE, 0); this.drive = type; }
    }
    await this.start(false);
    this.send({ state: this.state });
    for (;;) {
      const request = await this.code.next(options.signal);
      if (request.op === "failed") { this.mustHaveStarted(); return this.failed(request.message, request.line); }
      this.note(request);
      this.apply(request.actions);
      await this.setHooks(request.actions);
      if (request.op === "done") {
        this.mustHaveStarted();
        // The last inputs of the code do not matter any more.
        const changes = await this.endDisk();
        return { ...this.summary(), ...(request.text === undefined ? {} : { result: request.text }), ...(changes === undefined ? {} : { changes }) };
      }
      await this.serve(request);
    }
  }

  failed(message: string, line?: number): CodeRunResult {
    return { ...this.summary(), failure: { message, ...(line === undefined ? {} : { line }), frame: this.state.frame } };
  }

  /** The machine as it was before, with the disk out. The connection may be gone. */
  async close(): Promise<void> {
    await this.endDisk().catch(() => {});
    for (const id of [...this.hooks.values(), this.unstarted, this.brkStop]) if (id !== undefined) await this.client.checkpointDelete(id).catch(() => {});
    await this.driver?.finish().catch(() => {});
    if (this.drive !== undefined) await this.client.resourceSet(DRIVE, this.drive).catch(() => {});
  }

  private summary(): Pick<CodeRunResult, "frames" | "standard" | "shots" | "missed"> {
    return { frames: this.frames, standard: this.standard, shots: this.shots, missed: this.missed };
  }

  private async endDisk(): Promise<string | undefined> {
    if (!this.diskStarted) return undefined;
    this.diskStarted = false;
    await this.disk.finish();
    return this.disk.changes();
  }

  /** Switches the machine on and lets it run to the first instruction of the program. */
  private async start(again: boolean): Promise<void> {
    const { client, tools, options } = this;
    const { signal, prg, names, lineOf } = options;
    const { image, entry } = imageOf(prg);
    const boot = options.disk && this.disk.image !== undefined && !options.disk.state.removed ? bootWithDisk(tools.bootToBasic, client) : tools.bootToBasic;
    this.driver = new ViceScenarioDriver(client, {
      source: { kind: "prg", bytes: prg }, clock: { kind: "address", ...awaited(image, entry), label: "the program's entry point" }, firstFrameTimeoutMs: LOOK_MS, hardReset: again,
      bootToBasic: boot, captureDirectory: async () => { throw new Error("The run writes no files."); }, typeKeys: (text) => typeInto(client, text), ...(signal ? { signal } : {}),
    });
    await this.driver.start({ name: "code", backends: ["vice"], steps: [], lastFrame: Number.MAX_SAFE_INTEGER } as unknown as ScenarioPlan);
    const noStart = await startProgram(client, () => this.driver.waitForFrame(0), image, entry, this.metadata);
    await this.driver.disarmClock();
    if (noStart) throw new RunOver(addLines(noStartText(noStart, image, names), lineOf));
    client.setUnsolicitedHandler((type, frame) => {
      if (type === 0x31) this.stopped = frame;
      if (type !== 0x11) return;
      const { id, hit } = client.decodeCheckpoint(frame);
      if (!hit) return;
      if (id === this.back) { this.returned = true; return; }
      const own = [...this.hooks].find(([, known]) => known === id);
      if (own) { [this.hit] = own; return; }
      // The checkpoint of the driver in the BRK handler of the KERNAL, or the first instruction of the program.
      this.strays += 1;
      if (id === this.unstarted) this.started = true;
    });
    this.started = false;
    const { id } = await client.checkpointCreate({ start: 0, end: 0xffff, stopOnHit: true, enabled: true, operations: { execute: true } });
    this.brkStop = id;
    this.brkStops = true;
    this.taken = undefined;
    await client.checkpointSetCondition(id, AT_BRK);
    if (lacksLine(image)) this.unstarted = (await client.checkpointCreate({ start: image.address, end: image.address + image.bytes.length - 1, stopOnHit: true, enabled: true, operations: { execute: true } })).id;
    this.joystick.clear();
    this.wants = { picture: false, text: false };
    this.text = undefined;
    this.state = { ...this.state, frame: 0 };
    this.take(await client.batch(() => this.look(), BATCH_TIMEOUT_MS), 0);
  }

  private started = false;

  /** What the code found in a machine that has not executed the program says nothing about the program. */
  private mustHaveStarted(): void {
    const { names, lineOf, prg } = this.options;
    if (this.unstarted !== undefined) throw new RunOver(addLines(noLineText(imageOf(prg).image, names), lineOf));
  }

  private async watchStart(): Promise<void> {
    if (this.unstarted === undefined) return;
    if (!this.started) { if (this.state.frame >= STARTED) this.mustHaveStarted(); return; }
    const id = this.unstarted;
    this.unstarted = undefined;
    await this.client.checkpointDelete(id);
  }

  /** The registers, which VICE tells at each stop unasked. */
  private stopped: Buffer | undefined;

  /**
   * What the code sees at a stop. VICE stops at the end of a frame because a command waits, so there is always one: the registers
   * are asked for where VICE does not tell them, and where nothing else is read.
   */
  private look(told = false) {
    const { client } = this;
    const parts = [...this.read.values()].filter(({ frame }) => this.frames - frame <= REMEMBERED).map(({ part }) => part);
    return Promise.all([
      told && parts.length > 0 ? undefined : client.registersGet(0), this.fetch(parts),
      this.wants.picture ? client.displayGet() : undefined, this.history ? client.cpuHistoryFrame(FRAME_INSTRUCTIONS) : undefined,
    ] as const);
  }

  /** Parts of the memory, together where they lie together. */
  private fetch(parts: readonly Part[]): Promise<ReadonlyArray<{ readonly parts: readonly Part[]; readonly from: number; readonly bytes: Buffer; readonly port?: Buffer }>> {
    const { client, banks } = this;
    const spans: Array<{ parts: Part[]; from: number; to: number }> = [];
    for (const part of [...parts].sort((left, right) => left[0] - right[0])) {
      const [page, first, last] = part;
      const before = spans[spans.length - 1];
      const [from, to] = [page * 256 + first, page * 256 + last];
      // Two commands cost more than a few pages that nobody needs. The reading of a timer has an effect, so that of a CIA stays alone.
      if (before && regionOf(from) === regionOf(before.from) && from <= before.to + 0x300 && !isCia(from) && !isCia(before.to)) { before.parts.push(part); before.to = to; }
      else spans.push({ parts: [part], from, to });
    }
    return Promise.all(spans.map(async ({ parts, from, to }) => {
      const [bank, at] = from >= VIEW * 256 ? [0, from - VIEW * 256] : from >= CHIPS * 256 ? [banks.io, from - CHIPS * 256 + IO] : [banks.ram, from];
      // The bank "ram" holds the RAM below the port of the CPU.
      const [bytes, port] = await Promise.all([client.memGetBank(at, at + to - from, bank), from < 2 ? client.memGet(0, 1) : undefined]);
      return { parts, from, bytes, ...(port ? { port } : {}) };
    }));
  }

  private store(spans: Awaited<ReturnType<CodeRun["fetch"]>>): void {
    const { memory } = this;
    for (const { parts, from, bytes, port } of spans) {
      memory.set(bytes, from);
      if (port) memory.set(port.subarray(from), from);
      const chips = from >= VIEW * 256 ? ioVisible(this.port) ? VIEW * 256 + IO : Number.POSITIVE_INFINITY : CHIPS * 256;
      for (let at = Math.max(from, chips); at < Math.min(from + bytes.length, chips + USED.length); at += 1) memory[at]! &= USED[at - chips]!;
      for (const part of parts) this.here.set(part[0], part);
    }
  }

  /**
   * For what is not at hand: the inputs of the code since the stop are not in VICE yet, so they go into it first. Of the RAM the whole
   * page is read, because the code often goes on with the bytes beside; the next stops read only what it has used.
   */
  private async need(parts: readonly Part[]): Promise<void> {
    this.note({ pages: parts });
    const missing: Part[] = [];
    for (const [page] of parts) {
      const [wanted, have] = [this.read.get(page)?.part, this.here.get(page)];
      if (wanted && (!have || wanted[1] < have[1] || wanted[2] > have[2])) missing.push(page < CHIPS ? [page, 0, 255] : wanted);
    }
    if (missing.length === 0) return;
    await this.flush();
    this.store(await this.fetch(missing));
  }

  private async flush(): Promise<void> {
    for (const port of this.joystick.keys()) if (!this.attached.has(port)) { await this.driver.attachJoystick(port); this.attached.add(port); }
    for (const input of this.inputs.splice(0)) await input();
  }

  private take([asked, spans, display, history]: Awaited<ReturnType<CodeRun["look"]>>, frames: number): void {
    const values = asked ?? this.client.decodeRegisters!(this.stopped!);
    const named = (name: string) => this.named(values, name);
    this.here.clear();
    this.port = named("01");
    this.store(spans);
    this.frames += frames;
    this.state = { frame: this.state.frame + frames, pc: named("PC"), a: named("A"), x: named("X"), y: named("Y"), sp: named("SP"), flags: named("FL"), line: named("LIN"), cycle: named("CYC") };
    this.image = undefined;
    if (display) this.see(display);
    this.wants = { picture: false, text: false };
    if (history) this.history!.feed(history, this.metadata);
  }

  private named(values: Awaited<ReturnType<ReviewMonitor["registersGet"]>>, name: string): number {
    return values.find(({ id }) => id === this.metadata.find((register) => register.name.toUpperCase() === name)?.id)?.value ?? 0;
  }

  private see({ bitsPerPixel, debugWidth: width, debugHeight: height, pixels }: Awaited<ReturnType<ReviewMonitor["displayGet"]>>): void {
    if (bitsPerPixel !== 8 || pixels.length === 0 || pixels.length < width * height) throw new Error("VICE gave no picture.");
    const picture = visiblePicture({ width, height, pixels: Uint8Array.from(pixels) });
    this.image = { x: LEFT, y: TOP[this.standard], width: picture.width, height: picture.height, pixels: picture.pixels, id: this.images += 1 };
  }

  private send(answer: CodeAnswer, everything = true): void {
    if (!everything) return this.code.answer(answer);
    const { image } = this;
    const pages = [...this.here.values()];
    const bytes = pages.map(([page, first, last]) => this.memory.subarray(page * 256 + first, page * 256 + last + 1));
    const { pixels, ...place } = image ?? {};
    this.code.answer({ ...answer, state: this.state, pages, ...(image ? { image: place as Omit<typeof image, "pixels"> } : {}), ...this.textOnce() }, ...bytes, ...(pixels ? [pixels] : []));
  }

  /** The text for the code, which has the last one still. */
  private textOnce(): Pick<CodeAnswer, "text" | "sameText"> {
    const { text } = this;
    if (text === undefined) return {};
    if (text === this.sent) return { sameText: true };
    this.sent = text;
    return { text };
  }

  /** What the code has read comes with the next stops as well. */
  private note({ pages = [], looked = {} }: Pick<CodeRequest, "pages" | "looked">): void {
    for (const [page, first, last] of pages) {
      if (![page, first, last].every(Number.isInteger) || page < 0 || page >= PAGES || first < 0 || last > 255 || first > last) continue;
      const known = this.read.get(page);
      if (!known || this.frames - known.frame > REMEMBERED) this.read.set(page, { part: [page, first, last], frame: this.frames });
      else {
        known.frame = this.frames;
        if (first < known.part[1] || last > known.part[2]) known.part = [page, Math.min(first, known.part[1]), Math.max(last, known.part[2])];
      }
    }
    if (looked.text) this.wants.text = true;
    if (looked.picture) this.wants.picture = true;
  }

  private text: string | undefined;
  private sent: string | undefined;
  /** The bytes that `shown` was made of. */
  private codes: Buffer = Buffer.alloc(0);
  private shown = "";

  private apply(actions: readonly CodeAction[] = []): void {
    const { client, inputs } = this;
    for (const action of actions) {
      if ("joy" in action) {
        const { joy: port, mask } = action;
        if ((this.joystick.get(port) ?? 0xff) === mask) continue;
        this.joystick.set(port, mask);
        inputs.push(() => client.joyportSet(port, mask));
      } else if ("poke" in action) {
        const { poke: address, bytes } = action;
        const data = Buffer.from(bytes);
        for (let from = 0; from < data.length;) {
          const at = address + from;
          const bank = at < 2 ? 0 : at >= IO && at < 0xe000 ? this.banks.io : this.banks.ram;
          const end = at < 2 ? 2 : at < IO ? IO : at < 0xe000 ? 0xe000 : 0x10000;
          const part = data.subarray(from, from + Math.min(data.length - from, end - at));
          inputs.push(() => client.memSet(at, part, bank));
          // What a chip, or the port of the CPU, makes of a byte is read again; the other pages are up to date with it.
          part.forEach((byte, index) => {
            const place = at + index >= IO && at + index < 0xe000 ? at + index + 0x3000 : at + index;
            this.memory[place] = byte;
            if (place > 0xffff || place < 2) this.here.delete(place >> 8);
          });
          from += part.length;
        }
        for (const page of this.here.keys()) if (page >= VIEW) this.here.delete(page);
      }
    }
  }

  private async setHooks(actions: readonly CodeAction[] = []): Promise<void> {
    for (const action of actions) {
      if (!("at" in action)) continue;
      const known = this.hooks.get(action.at);
      if (action.on && known === undefined) this.hooks.set(action.at, (await this.client.checkpointCreate({ start: action.at, end: action.at, stopOnHit: true, enabled: true, operations: { execute: true } })).id);
      else if (!action.on && known !== undefined) { this.hooks.delete(action.at); await this.client.checkpointDelete(known); }
    }
  }

  /** Lets the machine run for `count` frames, or to an address with a function, and reads what the code sees there. Gives the frames that passed. */
  private async exchange(count: number): Promise<number> {
    const { client, options } = this;
    options.signal?.throwIfAborted();
    if (Date.now() > this.last) throw new RunOver(`the run took longer than ${options.mostMs / 1000} s`);
    if (this.history && this.kept > KEEP_HISTORY) { await startFreshHistory(client); this.kept = 0; }
    // To put the joystick on a port takes an answer of VICE.
    if ([...this.joystick.keys()].some((port) => !this.attached.has(port))) await this.flush();
    const text = this.wants.text;
    if (text) this.note({ pages: this.textPages() });
    if (this.history) this.note({ pages: [KEYS, D018] });
    // The condition is tested before each instruction. It is needed only for a program without the KERNAL, whose own handler stops the CPU at $FE66.
    const id = this.brkStop;
    const stops = count > 1 || this.state.frame < EARLY || (this.port & 2) === 0 || this.taken !== undefined;
    if (id !== undefined && stops !== this.brkStops) { this.inputs.push(() => client.checkpointToggle!(id, stops)); this.brkStops = stops; }
    this.hit = undefined;
    this.returned = false;
    this.strays = 0;
    this.stopped = undefined;
    const inputs = this.inputs.splice(0);
    const told = client.decodeRegisters !== undefined;
    const { pc, frame } = this.state;
    const [seen, passing] = await client.batch(() => {
      const sent = inputs.map((input) => input());
      const on = Array.from({ length: count }, (_, index) => Promise.all([client.exitMonitor(), index + 1 < count ? client.registersGet(0) : undefined, index + 1 < count ? client.memGet(0, 0x1ff) : undefined]));
      return Promise.all([this.look(told), Promise.all(on), ...sent]);
    }, BATCH_TIMEOUT_MS);
    if (told && !this.stopped) seen[0] = await client.registersGet(0);
    const passed = Math.max(0, count - this.strays - (this.hit === undefined && !this.returned ? 0 : 1));
    this.take(seen, passed);
    this.kept += count;
    this.text = text ? await this.screen() : undefined;
    await this.watchStart();
    if (this.strays > 0) {
      const memory = await client.memGet(0, 0xffff);
      const last = { pc: this.state.pc, sp: this.state.sp, low: memory.subarray(0, 0x200) };
      const all = [...passing.flatMap(([, values, low]) => values && low ? [{ pc: this.named(values, "PC"), sp: this.named(values, "SP"), low }] : []), last];
      let within = 0;
      for (const [index, stop] of all.entries()) {
        const at = frame + Math.min(index + 1, count) - within;
        if (stop.pc === KERNAL_BRK_HANDLER) {
          // An earlier BRK that a handler took may have led to this one.
          if (this.taken) await this.fate();
          this.checkBrk(stop, at, memory);
        }
        else if (this.brkStop !== undefined && (stop.pc < 0x200 ? stop.low : memory)[stop.pc] === 0 && !inSystem(stop.pc, stop.low[1]!)) { within += 1; await this.atBrk(stop, at, count, memory); }
      }
    }
    if (this.taken) await this.fate();
    this.still = this.hit === undefined && !this.returned && this.state.pc === pc ? this.still + 1 : 0;
    // The opcode there can become another one later.
    if (this.still > 0 && (!this.notJammed.has(pc) || this.still % STRIDE === 0)) {
      if (await jamAt(client, pc)) throw new RunOver(`the program crashed: the CPU halted at a JAM opcode at ${options.place(pc)}`);
      this.notJammed.add(pc);
    }
    if (this.frames - this.reported >= STRIDE) { this.reported = this.frames; options.onFrame?.(this.frames); }
    return passed;
  }

  private readonly attached = new Set<1 | 2>();

  /** The registers that say where the text is, and its pages by what they say now. */
  private textPages(): Part[] {
    const { baseAddress } = screenLayoutFromRegisters(this.memory[0x10018]!, this.memory[0x10d00]!);
    return [D018, DD00, ...[0, 1, 2, 3].map((page): Part => [(baseAddress >> 8) + page, 0, page === 3 ? 0xe7 : 255])];
  }

  private async screen(): Promise<string> {
    await this.need([D018, DD00]);
    await this.need(this.textPages());
    const { memory } = this;
    const [d018, dd00] = [memory[0x10018]!, memory[0x10d00]!];
    const { baseAddress } = screenLayoutFromRegisters(d018, dd00);
    const codes = Buffer.concat([memory.subarray(baseAddress, baseAddress + 1000), Buffer.of(d018)]);
    if (codes.equals(this.codes)) return this.shown;
    const rows = screenTextOf(memory, d018, dd00).split("\n");
    this.codes = codes;
    // The code counts rows and columns.
    return this.shown = Array.from({ length: 25 }, (_, row) => (rows[row] ?? "").padEnd(40)).join("\n");
  }

  /** The KERNAL may have started BASIC again since, but the stack is that of the stop, and a BRK of the program stays where it is. */
  private checkBrk({ sp, low }: { readonly sp: number; readonly low: Uint8Array }, frame: number, memory: Buffer): void {
    const seen = Buffer.from(memory);
    seen.set(low);
    const origin = brkOrigin(seen, sp);
    if (origin !== undefined) this.crashed(frame, origin);
  }

  private crashed(frame: number, pc: number, handler?: number): never {
    this.frames -= this.state.frame - frame;
    this.state = { ...this.state, frame };
    throw new RunOver(brkText(this.options.place, pc, handler));
  }

  /**
   * The CPU was at a BRK. With the KERNAL switched on, its handler or the program's own one behind $0316 follows, which has no
   * other use. With the KERNAL switched off the handler of the interrupts takes it.
   */
  private async atBrk({ pc, low }: { readonly pc: number; readonly low: Uint8Array }, frame: number, count: number, memory: Buffer): Promise<void> {
    if ((low[1]! & 2) === 0) this.taken ??= { pc, frame, exchanges: 0, most: count + OPEN_FRAMES };
    else if (memory.readUInt16LE(0x0316) !== KERNAL_BRK_HANDLER) await this.usesBrk();
  }

  private async usesBrk(): Promise<void> {
    const id = this.brkStop;
    this.brkStop = undefined;
    this.taken = undefined;
    if (id !== undefined) await this.client.checkpointDelete(id);
  }

  private async fate(): Promise<void> {
    const { client, taken } = this;
    taken!.exchanges += 1;
    const history = parseCpuHistory(await client.cpuHistoryFrame(Math.min(MOST_HISTORY, (taken!.most + 1) * FRAME_INSTRUCTIONS)), this.metadata);
    const fate = fateOfBrk(history, taken!.pc, await client.memGet(0, 0xffff));
    if (fate === "meant" || (fate === "open" && taken!.exchanges > OPEN_FRAMES)) return await this.usesBrk();
    if (fate !== "open") this.crashed(taken!.frame, taken!.pc, fate.handler);
  }

  /** Frames for the code; the functions of its addresses are called on the way. True when one of them ends the run. */
  private async advance(count: number): Promise<boolean> {
    for (let left = count; left > 0;) {
      const frames = this.hooks.size > 0 || this.back !== undefined || this.history || this.taken ? 1 : Math.min(left, STRIDE);
      left -= await this.exchange(frames);
      if (this.returned) return false;
      if (this.hit === undefined) continue;
      this.send({ hit: this.hit });
      for (;;) {
        const request = await this.code.next(this.options.signal);
        if (request.op === "failed") throw new CodeFailed(request.message, request.line);
        this.note(request);
        this.apply(request.actions);
        await this.setHooks(request.actions);
        if (request.op === "go") { if (request.stop) return true; break; }
        await this.serve(request);
      }
    }
    return false;
  }

  /**
   * Calls a routine as an interrupt would, between two instructions of the program: the CPU gets its registers back afterwards.
   * Interrupts wait, unless the routine lets them in.
   */
  private async callRoutine({ address, name, count, registers }: Extract<CodeRequest, { op: "call" }>): Promise<CodeAnswer> {
    const { client, metadata, options } = this;
    await this.flush();
    const { pc, a, x, y, sp, flags, line, cycle } = this.state;
    const set = (values: Readonly<Record<string, number>>) => client.registersSet(Object.entries(values).map(([register, value]) => ({ name: register, value })), { metadata });
    // RTS adds 1 to the address on the stack.
    const from = (pc - 1) & 0xffff;
    await client.memSet(0x100 + sp, Buffer.of(from >> 8), this.banks.ram);
    await client.memSet(0x100 + ((sp - 1) & 0xff), Buffer.of(from & 0xff), this.banks.ram);
    this.here.delete(1);
    const { id } = await client.checkpointCreate({ start: pc, end: pc, stopOnHit: true, enabled: true, operations: { execute: true } });
    this.back = id;
    try {
      // The routine may come through the same address itself, with more on the stack.
      await client.checkpointSetCondition(id, `SP == $${sp.toString(16)}`);
      const before = await this.clock();
      await set({ PC: address, A: registers.a ?? a, X: registers.x ?? x, Y: registers.y ?? y, SP: (sp - 2) & 0xff, FL: flags | INTERRUPTS_WAIT });
      const stopped = await this.advance(count);
      if (stopped) return { error: `call: a function of at() ended the call of ${name}` };
      if (!this.returned) return { error: `call: ${name} did not return within ${count} frames; the CPU is at ${options.place(this.state.pc)}` };
      const about = (await this.clock()) - before;
      const { state } = this;
      // The history has the cycle in which an instruction began, so it is a few cycles off; the beam says the exact number within a frame.
      const [lines, perLine] = this.standard === "PAL" ? [312, 63] : [263, 65];
      const beam = (state.line - line) * perLine + state.cycle - cycle;
      const cycles = beam + Math.round((about - beam) / (lines * perLine)) * lines * perLine;
      const result = { cycles, a: state.a, x: state.x, y: state.y, flags: state.flags };
      await set({ PC: pc, A: a, X: x, Y: y, SP: sp, FL: flags });
      this.state = { ...state, pc, a, x, y, sp, flags };
      return { result };
    } finally {
      this.back = undefined;
      this.returned = false;
      await client.checkpointDelete(id);
    }
  }

  /** The cycle in which the last instruction began. */
  private async clock(): Promise<number> {
    return Number(parseCpuHistory(await this.client.cpuHistoryFrame(1), this.metadata)[0]?.cycle ?? 0);
  }

  private async serve(request: Exclude<CodeRequest, { op: "failed" }>): Promise<void> {
    const { client, disk } = this;
    switch (request.op) {
      case "run": {
        const stopped = await this.advance(request.count);
        return this.send(stopped ? { stopped } : {});
      }
      case "call":
        return this.send(await this.callRoutine(request));
      case "label": {
        let answer: CodeAnswer;
        try { answer = { address: addressOf(request.name, this.options.symbols) }; } catch (error) { answer = { error: error instanceof Error ? error.message.replace(/^\$: /, "") : String(error) }; }
        return this.send(answer, false);
      }
      case "disassemble":
        return this.send({ listing: compactDisassembly(disassemble(Uint8Array.from(request.bytes), request.address, request.count, this.options.names)) }, false);
      case "memory":
        await this.need(request.pages ?? []);
        return this.send({});
      case "screen":
        this.text = await this.screen();
        return this.send(this.textOnce(), false);
      case "picture":
        if (!this.image) this.see(await client.displayGet());
        return this.send({});
      case "shot": {
        if (this.shots.length >= MOST_SHOTS) this.missed.push(request.name);
        else {
          if (!this.image) this.see(await client.displayGet());
          const { width, height, pixels } = this.image!;
          this.shots.push({ frame: this.state.frame, label: request.name, picture: { width, height, pixels } });
        }
        return this.send({}, false);
      }
      case "type": {
        const problem = await this.type(request.text);
        return this.send(problem === undefined ? {} : { error: problem });
      }
      case "disk": {
        if (!(DISK_ACTIONS as readonly string[]).includes(request.action)) return this.send({ error: `disk: "${request.action}" is not ${DISK_ACTIONS.join(", ")}` }, false);
        if (!this.diskStarted) return this.send({ error: 'disk: this run has no drive; give the argument disk, for example {files: []}' }, false);
        try { await disk.change(request.action as DiskAction); } catch (error) { return this.send({ error: `disk: ${error instanceof Error ? error.message : String(error)}` }, false); }
        if (request.action === "off" || request.action === "on") this.driveOn = request.action === "on";
        return this.send({}, false);
      }
      case "reset": {
        if (!this.driveOn) return this.send({ error: 'reset: switch the drive on before, with disk("on")' }, false);
        for (const id of this.hooks.values()) await client.checkpointDelete(id);
        this.hooks.clear();
        for (const id of [this.unstarted, this.brkStop]) if (id !== undefined) await client.checkpointDelete(id);
        this.unstarted = this.brkStop = undefined;
        this.inputs.length = 0;
        this.attached.clear();
        await this.driver.finish();
        await this.start(true);
        return this.send({});
      }
      default:
        throw new RunOver("the test code sent an unknown request");
    }
  }

  /** Each key when the program asks the KERNAL for one, so none is lost while it works. */
  private async type(text: string): Promise<string | undefined> {
    let keys: ReturnType<typeof typedKeys>;
    try { keys = typedKeys(text, "type"); } catch (error) { return error instanceof Error ? error.message : String(error); }
    this.history = new KeyWatch();
    this.kept = Number.POSITIVE_INFINITY;
    try {
      for (const [index, { code, shifted, name }] of keys.entries()) {
        const free = () => this.memory[KEY_COUNT] === 0;
        for (let waited = 0; !(this.history.asks && free()); waited += 1) {
          if (waited >= PATIENCE) return `type: the program did not ask for key ${index + 1} of ${keys.length} (${name}) within ${PATIENCE} frames; a program that reads $DC01 or $CB itself gets no typed keys`;
          await this.advance(1);
        }
        const lowerCase = (this.memory[0x10000 + 0x018]! & 2) !== 0;
        await typeInto(this.client, String.fromCharCode(lowerCase ? shifted ?? code : code));
        this.memory[KEY_COUNT] = 1;
        this.history.asks = false;
      }
      for (let waited = 0; this.memory[KEY_COUNT] !== 0 && waited < PATIENCE; waited += 1) await this.advance(1);
      return undefined;
    } finally {
      this.history = undefined;
    }
  }
}

/** A mistake of the code in a function of at(), below several calls of this file. */
export class CodeFailed extends Error {
  constructor(message: string, readonly line: number | undefined) { super(message); }
}

/** RAM, chips, or what the CPU sees. */
const regionOf = (place: number) => (place >= VIEW * 256 ? 2 : place >= CHIPS * 256 ? 1 : 0);
const isCia = (place: number) => { const page = place >> 8; return [CHIPS + 0x0c, CHIPS + 0x0d, VIEW + 0xdc, VIEW + 0xdd].includes(page); };

/** `label`, `label+2`, `$C000` or `0xC000`. */
function addressOf(name: string, symbols: ReadonlyMap<string, number>): number {
  const text = name.trim();
  if (symbols.has(text)) return symbols.get(text)!;
  const [, base = text, sign, offset] = /^(.+?)\s*([+-])\s*(\$[0-9a-f]+|0x[0-9a-f]+|\d+)$/i.exec(text) ?? [];
  const by = offset === undefined ? 0 : Number(offset.replace(/^\$/, "0x"));
  return (labelAddress(base, symbols, "$") + (sign === "-" ? -by : by)) & 0xffff;
}
