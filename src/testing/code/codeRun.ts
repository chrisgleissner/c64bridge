/**
 * Runs a program on a VICE of its own and serves the test code of the caller (sandbox.ts). The CPU stands still while the
 * code thinks. One exchange with VICE carries the inputs, the end of the stop, and what the code sees at the next one: the
 * registers, the whole memory and the chips. To read all of it costs VICE half a millisecond.
 */
import { startFreshHistory } from "../../vice/cpuHistory.js";
import { viceBankIds } from "../../vice/memoryBanks.js";
import type { ViceRegisterMetadata } from "../../vice/viceClient.js";
import { typedKeys } from "../../tools/keyText.js";
import { visiblePicture } from "../borderProfile.js";
import { brkOrigin, jamAt, KERNAL_BRK_HANDLER } from "../crashDiagnosis.js";
import type { ScenarioPlan } from "../scenario.js";
import { prgEntry, ViceScenarioDriver } from "../scenarioRunnerVice.js";
import { BATCH_TIMEOUT_MS } from "../viceRunAhead.js";
import { bootWithDisk, CaseDisk, type DiskState } from "../review/caseDisk.js";
import { KeyWatch, problemOf, type CaseTools } from "../review/cases.js";
import { labelAddress } from "../review/labels.js";
import { usedBits } from "../review/registers.js";
import { KEY_COUNT, screenTextOf } from "../review/replay.js";
import { withRunFolder } from "../review/runFolder.js";
import { typeInto, type Picture, type ReviewMonitor } from "../review/runVice.js";
import { DISK_ACTIONS, type DiskAction, type DiskImage } from "../review/script.js";
import type { CodeAction, CodeAnswer, CodeProcess, CodeRequest, CodeState } from "./codeProcess.js";

export interface CodeRunOptions {
  readonly prg: Uint8Array;
  readonly symbols: ReadonlyMap<string, number>;
  /** `label+3 (line 40)` for an address of the program. */
  readonly place: (address: number) => string;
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
const KEEP_HISTORY = 25;
const FRAME_INSTRUCTIONS = 9_900;
const IO = 0xd000;
const USED = Uint8Array.from({ length: 0x1000 }, (_, index) => usedBits(IO + index));
/** The first pixel of visiblePicture: x as for sprites, y as the raster line. */
const LEFT = -8;
const TOP = { PAL: 16, NTSC: 28 } as const;

/** The end of the run with a reason that the code did not cause. */
class RunOver extends Error {}

export async function runCode(client: ReviewMonitor, tools: CaseTools, code: CodeProcess, options: CodeRunOptions): Promise<CodeRunResult> {
  // A mistake in the text of the code is told before the machine starts.
  const first = await code.next(options.signal);
  if (first.op === "failed") return { frames: 0, standard: "PAL", failure: { message: first.message, ...(first.line === undefined ? {} : { line: first.line }), frame: 0 }, shots: [], missed: [] };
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
  private readonly memory: Buffer = Buffer.alloc(0x11000);
  private state: CodeState = { frame: 0, pc: 0, a: 0, x: 0, y: 0, sp: 0, flags: 0, line: 0, cycle: 0 };
  private image: (NonNullable<CodeAnswer["image"]> & { readonly pixels: Uint8Array }) | undefined;
  private images = 0;
  /** The code has looked at the picture or the text since the last exchange, so it will do so again. */
  private wants = { picture: false, text: false };
  /** Inputs that VICE gets with the next exchange. */
  private readonly inputs: Array<() => Promise<unknown>> = [];
  private readonly joystick = new Map<1 | 2, number>();
  private readonly hooks = new Map<number, number>();
  private hit: number | undefined;
  private history: KeyWatch | undefined;
  private kept = Number.POSITIVE_INFINITY;
  private frames = 0;
  private readonly shots: Picture[] = [];
  private readonly missed: string[] = [];
  private readonly last: number;
  private reported = 0;
  private diskStarted = false;
  private driveOn = true;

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
    }
    await this.start(false);
    this.send({ state: this.state });
    for (;;) {
      const request = await this.code.next(options.signal);
      if (request.op === "failed") return this.failed(request.message, request.line);
      this.apply(request.actions);
      await this.setHooks(request.actions);
      if (request.op === "done") {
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
    for (const id of this.hooks.values()) await this.client.checkpointDelete(id).catch(() => {});
    await this.driver?.finish().catch(() => {});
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
    const { signal, prg } = options;
    const boot = options.disk && this.disk.image !== undefined && !options.disk.state.removed ? bootWithDisk(tools.bootToBasic, client) : tools.bootToBasic;
    this.driver = new ViceScenarioDriver(client, {
      source: { kind: "prg", bytes: prg }, clock: { kind: "address", address: prgEntry(prg).entry ?? 0xa7ae, label: "the program's entry point" }, hardReset: again,
      bootToBasic: boot, captureDirectory: async () => { throw new Error("The run writes no files."); }, typeKeys: (text) => typeInto(client, text), ...(signal ? { signal } : {}),
    });
    await this.driver.start({ name: "code", backends: ["vice"], steps: [], lastFrame: Number.MAX_SAFE_INTEGER } as unknown as ScenarioPlan);
    await this.driver.waitForFrame(0);
    await this.driver.disarmClock();
    client.setUnsolicitedHandler((type, frame) => {
      if (type !== 0x11) return;
      const { id, hit } = client.decodeCheckpoint(frame);
      if (!hit) return;
      for (const [address, known] of this.hooks) if (known === id) this.hit = address;
    });
    this.joystick.clear();
    this.state = { ...this.state, frame: 0 };
    this.take(await client.batch(() => this.look(), BATCH_TIMEOUT_MS), 0);
  }

  /** What the code sees at a stop. */
  private look() {
    const { client, banks } = this;
    return Promise.all([
      client.registersGet(0), client.memGet(0, 1), client.memGetBank(0, 0xffff, banks.ram), client.memGetBank(IO, IO + 0xfff, banks.io),
      this.wants.picture ? client.displayGet() : undefined, this.history ? client.cpuHistoryFrame(FRAME_INSTRUCTIONS) : undefined,
    ] as const);
  }

  private take([values, port, ram, io, display, history]: Awaited<ReturnType<CodeRun["look"]>>, frames: number): void {
    const named = (name: string) => values.find(({ id }) => id === this.metadata.find((register) => register.name.toUpperCase() === name)?.id)?.value ?? 0;
    this.memory.set(ram, 0);
    // The bank "ram" holds the RAM below the port of the CPU.
    this.memory.set(port, 0);
    for (let index = 0; index < io.length; index += 1) this.memory[0x10000 + index] = io[index]! & USED[index]!;
    this.frames += frames;
    this.state = { frame: this.state.frame + frames, pc: named("PC"), a: named("A"), x: named("X"), y: named("Y"), sp: named("SP"), flags: named("FL"), line: named("LIN"), cycle: named("CYC") };
    this.image = undefined;
    if (display) this.see(display);
    this.wants = { picture: false, text: false };
    if (history) this.history!.feed(history, this.metadata);
  }

  private see({ bitsPerPixel, debugWidth: width, debugHeight: height, pixels }: Awaited<ReturnType<ReviewMonitor["displayGet"]>>): void {
    if (bitsPerPixel !== 8 || pixels.length === 0 || pixels.length < width * height) throw new Error("VICE gave no picture.");
    const picture = visiblePicture({ width, height, pixels: Uint8Array.from(pixels) });
    this.image = { x: LEFT, y: TOP[this.standard], width: picture.width, height: picture.height, pixels: picture.pixels, id: this.images += 1 };
  }

  private send(answer: CodeAnswer, everything = true): void {
    if (!everything) return this.code.answer(answer);
    const { image } = this;
    if (!image) return this.code.answer({ ...answer, state: this.state, ...(this.text === undefined ? {} : { text: this.text }) }, this.memory);
    const { pixels, ...place } = image;
    this.code.answer({ ...answer, state: this.state, image: place, ...(this.text === undefined ? {} : { text: this.text }) }, this.memory, pixels);
  }

  private text: string | undefined;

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
          part.forEach((byte, index) => { const place = at + index; this.memory[place >= IO && place < 0xe000 ? place + 0x3000 : place] = byte; });
          from += part.length;
        }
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

  /** Lets the machine run for `count` frames, or to an address with a function, and reads what the code sees there. */
  private async exchange(count: number): Promise<void> {
    const { client, options } = this;
    options.signal?.throwIfAborted();
    if (Date.now() > this.last) throw new RunOver(`the run took longer than ${options.mostMs / 1000} s`);
    if (this.history && this.kept > KEEP_HISTORY) { await startFreshHistory(client); this.kept = 0; }
    // To put the joystick on a port takes an answer of VICE.
    if (this.inputs.length > 0 && [...this.joystick.keys()].some((port) => !this.attached.has(port))) {
      for (const port of this.joystick.keys()) { await this.driver.attachJoystick(port); this.attached.add(port); }
    }
    const text = this.wants.text;
    this.hit = undefined;
    const inputs = this.inputs.splice(0);
    const { pc } = this.state;
    const seen = await client.batch(() => {
      const sent = inputs.map((input) => input());
      const stops = Array.from({ length: count }, () => client.exitMonitor());
      return Promise.all([this.look(), ...sent, ...stops]);
    }, BATCH_TIMEOUT_MS);
    this.take(seen[0], this.hit === undefined ? count : 0);
    this.kept += count;
    this.text = text ? this.screen() : undefined;
    await this.checkCpu(pc);
    if (this.frames - this.reported >= STRIDE) { this.reported = this.frames; options.onFrame?.(this.frames); }
  }

  private readonly attached = new Set<1 | 2>();

  private screen(): string { return screenTextOf(this.memory, this.memory[0x10000 + 0x018]!, this.memory[0x10000 + 0xd00]!); }

  private async checkCpu(before: number): Promise<void> {
    const { client, options, state: { pc, sp, frame } } = this;
    if (this.hit !== undefined) return;
    if (pc === KERNAL_BRK_HANDLER) {
      const origin = brkOrigin(await client.memGet(0, 0xffff), sp);
      if (origin !== undefined) throw new RunOver(`the program crashed in frame ${frame}: BRK at ${options.place(origin)}`);
    }
    if (pc === before && await jamAt(client, pc)) throw new RunOver(`the program crashed in frame ${frame}: the CPU halted at a JAM opcode at ${options.place(pc)}`);
  }

  /** Frames for the code; the functions of its addresses are called on the way. True when one of them ends the run. */
  private async advance(count: number): Promise<boolean> {
    for (let left = count; left > 0;) {
      const frames = this.hooks.size > 0 || this.history ? 1 : Math.min(left, STRIDE);
      await this.exchange(frames);
      if (this.hit === undefined) { left -= frames; continue; }
      this.send({ hit: this.hit });
      for (;;) {
        const request = await this.code.next(this.options.signal);
        if (request.op === "failed") throw new CodeFailed(request.message, request.line);
        this.apply(request.actions);
        await this.setHooks(request.actions);
        if (request.op === "go") { if (request.stop) return true; break; }
        await this.serve(request);
      }
    }
    return false;
  }

  private async serve(request: Exclude<CodeRequest, { op: "failed" }>): Promise<void> {
    const { client, disk } = this;
    switch (request.op) {
      case "run": {
        const stopped = await this.advance(request.count);
        return this.send(stopped ? { stopped } : {});
      }
      case "label": {
        let answer: CodeAnswer;
        try { answer = { address: addressOf(request.name, this.options.symbols) }; } catch (error) { answer = { error: error instanceof Error ? error.message.replace(/^\$: /, "") : String(error) }; }
        return this.send(answer, false);
      }
      case "screen":
        this.wants.text = true;
        this.text = this.screen();
        return this.send({ text: this.text }, false);
      case "picture":
        if (!this.image) this.see(await client.displayGet());
        this.wants.picture = true;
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
        try { await disk.change(request.action as DiskAction); } catch (error) { return this.send({ error: `disk: ${error instanceof Error ? error.message : String(error)}` }, false); }
        if (request.action === "off" || request.action === "on") this.driveOn = request.action === "on";
        return this.send({}, false);
      }
      case "reset": {
        if (!this.driveOn) return this.send({ error: 'reset: switch the drive on before, with disk("on")' }, false);
        for (const id of this.hooks.values()) await client.checkpointDelete(id);
        this.hooks.clear();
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

/** `label`, `label+2`, `$C000` or `0xC000`. */
function addressOf(name: string, symbols: ReadonlyMap<string, number>): number {
  const text = name.trim();
  if (symbols.has(text)) return symbols.get(text)!;
  const [, base = text, sign, offset] = /^(.+?)\s*([+-])\s*(\$[0-9a-f]+|0x[0-9a-f]+|\d+)$/i.exec(text) ?? [];
  const by = offset === undefined ? 0 : Number(offset.replace(/^\$/, "0x"));
  return (labelAddress(base, symbols, "$") + (sign === "-" ? -by : by)) & 0xffff;
}
