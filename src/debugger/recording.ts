/**
 * A controlled run of the CPU, the instructions that it executed, and the proof whether they are all of them. Every
 * statement about "the whole run" (a count, a first value, an address computed from the memory at the start) needs `whole`;
 * without it only the recorded part may be described. The proof is the clock: each read has to overlap the one before it,
 * and the first one has to begin with the first instruction of the run. The number of returned entries proves nothing,
 * because VICE returns at most 65,535 of them.
 *
 * The run is divided by the raster beam and not by the clock of the host: on a busy computer a delay of 10 ms lets a VICE
 * in warp mode run for ten frames more than it was asked to.
 */
import type { ControlledStop, CpuControl } from "../device.js";
import { MOST_HISTORY } from "../vice/cpuHistory.js";
import type { ViceClient, ViceCpuHistoryEntry, ViceRegisterMetadata } from "../vice/viceClient.js";
import { cpuRegisters } from "./inspect.js";
import { paced, type Pace } from "./pace.js";
import { cyclesPerFrame, type VideoTiming } from "./timeline.js";

export type RecordingMonitor = Pick<ViceClient, "checkpointCreate" | "checkpointSetCondition" | "checkpointDelete" | "cpuHistoryGet" | "registersGet">;

export interface Recorded {
  readonly entries: readonly ViceCpuHistoryEntry[];
  /** The entries are every instruction since the start of the run. */
  readonly whole: boolean;
}

/** More than this, 20 to 40 frames, is not kept, because reading it takes too long: a longer run is judged by its last instructions. */
const KEPT = 200_000;
/** No instruction takes fewer cycles. */
const SHORTEST = 2;
/** Lines in which the beam is looked for: on a bad line with eight sprites often no instruction starts. */
const WINDOW = 8;
/** A frame takes a few milliseconds; the limit only ends the wait for a CPU that a JAM or a long DMA holds. */
const FRAME_MS = 1_000;

const word = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/** VICE condition: the beam is in one of the `WINDOW` lines from `line` on. */
export function beamCondition(line: number, lines: number): string {
  const end = line + WINDOW;
  return end <= lines ? `( RL >= ${word(line)} ) && ( RL < ${word(end)} )` : `( RL >= ${word(line)} ) || ( RL < ${word(end - lines)} )`;
}

/** Create it when the history is empty and the CPU stands at the first instruction of the run; `close` it at the end. */
export class Recording {
  private first: number | undefined;
  private newest = 0;
  private kept: ViceCpuHistoryEntry[] | undefined = [];
  /** Checkpoint over the whole memory: without a condition for the first instruction, then for the beam. */
  private everywhere: number | undefined;
  private readonly pace: Pace;
  private readonly budget: number;

  constructor(
    private readonly client: RecordingMonitor, private readonly cpu: CpuControl, private readonly metadata: readonly ViceRegisterMetadata[],
    private readonly timing: VideoTiming, frames: number,
  ) {
    this.budget = frames * cyclesPerFrame(timing);
    this.pace = paced(cpu, this.budget);
  }

  /** The clock at the first instruction, once that has run. */
  get begin(): number | undefined { return this.first; }
  /** From the start of the first instruction to the start of the last one. */
  get cycles(): number { return this.first === undefined ? 0 : this.newest - this.first; }
  /** The frames that were asked for have passed. */
  get over(): boolean { return this.cycles >= this.budget; }

  /**
   * Runs on, for a frame at most while the recording is whole. The first call executes one instruction, so that the
   * clock at the start is known; it executes none when a checkpoint of somebody else stops the CPU before it.
   */
  async run(): Promise<ControlledStop> {
    if (!this.kept) {
      await this.close();
      const stop = await this.pace.run(100);
      await this.read();
      this.pace.reached(this.cycles);
      return stop;
    }
    if (this.everywhere === undefined) {
      this.everywhere = (await this.client.checkpointCreate({ start: 0, end: 0xffff, stopOnHit: true, enabled: true, temporary: false, memspace: 0, operations: { execute: true, load: false, store: false } })).id;
    } else if (this.first !== undefined) {
      const { cyclesPerLine, lines } = this.timing;
      const { line = 0 } = cpuRegisters(await this.client.registersGet(0), this.metadata);
      const ahead = Math.max(1, Math.min(lines - WINDOW, Math.ceil((this.budget - this.cycles) / cyclesPerLine)));
      await this.client.checkpointSetCondition(this.everywhere, beamCondition((line + ahead) % lines, lines));
    }
    const before = this.newest;
    const stop = await this.cpu.run(FRAME_MS);
    await this.read();
    this.pace.reached(this.cycles);
    const checkpointIds = stop.checkpointIds.filter((id) => id !== this.everywhere);
    if (checkpointIds.length === 0 && this.first !== undefined && this.newest === before) {
      // At a JAM the clock runs on, so the checkpoint is hit there, but nothing is recorded any more. Without it `run` recognizes the JAM.
      await this.close();
      return this.cpu.run(1);
    }
    return { ...stop, checkpointIds, stopped: checkpointIds.length > 0 || stop.jammed };
  }

  async close(): Promise<void> {
    if (this.everywhere !== undefined) await this.client.checkpointDelete(this.everywhere).catch(() => undefined);
    this.everywhere = undefined;
  }

  private async read(): Promise<void> {
    const [latest] = (await this.client.cpuHistoryGet(1, 0, this.metadata)).slice(-1);
    if (!latest) return;
    const before = this.newest;
    this.newest = Number(latest.cycle);
    if (this.first === undefined) {
      this.first = this.newest;
      this.kept = [latest];
      return;
    }
    if (!this.kept || this.newest <= before) return;
    const entries = await this.client.cpuHistoryGet(atMost(this.newest - before), 0, this.metadata);
    const known = entries.findIndex((entry) => Number(entry.cycle) === before);
    if (known < 0 || this.kept.length + entries.length > KEPT) this.kept = undefined;
    else for (let index = known + 1; index < entries.length; index += 1) this.kept.push(entries[index]!);
  }

  /** The last instructions of the run, `count` at most. */
  async tail(count: number): Promise<readonly ViceCpuHistoryEntry[]> {
    return this.kept ? this.kept.slice(-count) : this.ofRun(await this.client.cpuHistoryGet(count, 0, this.metadata));
  }

  /** The instructions since this many cycles after the start, or the last ones that VICE still returns. */
  async since(cycles: number): Promise<readonly ViceCpuHistoryEntry[]> {
    const cycle = (this.first ?? 0) + cycles;
    const entries = this.kept ?? await this.client.cpuHistoryGet(atMost(this.newest - cycle), 0, this.metadata);
    return entries.filter((entry) => Number(entry.cycle) >= cycle);
  }

  /** Everything that can be proved about the run. */
  async result(): Promise<Recorded> {
    if (this.kept) return { entries: this.kept, whole: this.first !== undefined };
    const entries = this.ofRun(await this.client.cpuHistoryGet(atMost(this.cycles), 0, this.metadata));
    return { entries, whole: entries.length > 0 && Number(entries[0]!.cycle) === this.first };
  }

  private ofRun(entries: readonly ViceCpuHistoryEntry[]): readonly ViceCpuHistoryEntry[] {
    const { first } = this;
    return first === undefined ? [] : entries.filter((entry) => Number(entry.cycle) >= first);
  }
}

const atMost = (cycles: number) => Math.min(MOST_HISTORY, Math.ceil(cycles / SHORTEST) + 2);
