/**
 * Records every access to an address range while the program runs on, and groups the accesses by the instruction that
 * makes them. The CPU stops for about a millisecond per access; emulated time stands still meanwhile, so the program
 * itself does not notice.
 */
import type { CpuControl, ControlledStop } from "../device.js";
import type { ViceClient, ViceCpuHistoryEntry, ViceRegisterMetadata } from "../vice/viceClient.js";
import { HISTORY_RESOURCE, MOST_HISTORY, startFreshHistory } from "../vice/cpuHistory.js";
import { loadIntoViceRam } from "../vice/memoryBanks.js";
import { analyzeFlow, hex2, instructionAt, place, registerText, RTS, type Executed } from "./flow.js";
import { at, handlerName, interruptOf, isSystemCode, type Symbols } from "./findings.js";
import { paced } from "./pace.js";
import { Recording } from "./recording.js";
import { describePerFrame } from "./traceRaster.js";
import { cyclesPerFrame, videoTiming } from "./timeline.js";
import { callChain, cpuRegisters, type CpuRegisters } from "./inspect.js";

export type TraceAccess = "store" | "load" | "execute" | "access";

export interface TraceOptions {
  readonly start: number;
  readonly end: number;
  /** Several places to watch, each as long as `start` to `end`; `start` is the first of them. */
  readonly starts?: readonly number[];
  readonly access: TraceAccess;
  readonly condition?: string;
  /** Routine to call first, for accesses that happen only at the start of the program. */
  readonly entry?: number;
  /** The loaded program, which is loaded again when `entry` is its entry. */
  readonly image?: { readonly address: number; readonly bytes: Uint8Array; readonly entry: number };
  readonly frames: number;
  readonly maxHits: number;
  readonly signal?: AbortSignal;
}

export interface TraceHit {
  readonly registers: CpuRegisters;
  readonly who: string;
  readonly address?: number;
  readonly value?: number;
  readonly from?: string;
  readonly cycle: number;
  /** Which of the watched places it hit, from 0. */
  readonly place?: number;
}

export interface TraceRecord {
  readonly hits: readonly TraceHit[];
  readonly cycles: number;
  readonly frameCycles: number;
  readonly cyclesPerLine?: number;
  readonly before: number;
  readonly after: number;
  readonly ended: "frames" | "hits" | "stopped" | "time";
  /** The clock when a place had its share of the hits and was no longer watched, by place. */
  readonly unwatched?: ReadonlyMap<number, number>;
  /** A stop that the trace did not cause: the user's own checkpoint or a JAM. The CPU stays stopped there. */
  readonly stop?: ControlledStop;
  /** The routine that was called first has not returned. */
  readonly unreturned?: boolean;
}

type TraceMonitor = Pick<ViceClient, "memSet" | "registersSet" | "checkpointCreate" | "checkpointSetCondition" | "checkpointDelete" | "registersGet" | "cpuHistoryGet" | "memGet" | "resourceGet" | "resourceSet">;

const rangesOf = ({ start, end, starts = [start] }: TraceOptions) => starts.map((first) => ({ start: first, end: first + end - start }));
const watches = (options: TraceOptions, address: number) => rangesOf(options).some((range) => address >= range.start && address <= range.end);

const HISTORY = 96;
/** A trace reads the history at every hit, so it starts an empty one again before the buffer can be full. */
const FRESH_CYCLES = 786_240;

export async function recordTrace(client: TraceMonitor, cpu: CpuControl, metadata: readonly ViceRegisterMetadata[], symbols: Symbols, options: TraceOptions): Promise<TraceRecord> {
  const { start, access } = options;
  const watched = await client.memGet(start, start);
  const timing = await videoTiming(client);
  const frameCycles = cyclesPerFrame(timing);
  const budget = options.frames * frameCycles;
  const pace = paced(cpu, budget);
  /** Checkpoints with the number of their hits. */
  const watching = new Map<number, number>();
  const placeOf = new Map<number, number>();
  const unwatched = new Map<number, number>();
  const unwatch = async (ids: Iterable<number> = [...watching.keys()]) => { for (const id of ids) { await client.checkpointDelete(id); watching.delete(id); } };
  // A place that runs all the time must not use up the hits of the others.
  const each = Math.ceil(options.maxHits / rangesOf(options).length);
  const operations = { execute: access === "execute", load: access === "load" || access === "access", store: access === "store" || access === "access" };
  const hits: TraceHit[] = [];
  const cache: CallerCache = new Map();
  let cycles = 0;
  let ended: TraceRecord["ended"] = "frames";
  let foreign: ControlledStop | undefined;
  let depth: number | undefined;
  let freshAt = 0;
  let called: CalledRoutine | undefined;
  let unreturned = false;
  let recording: Recording | undefined;
  try {
    for (const [index, range] of rangesOf(options).entries()) {
      const { id } = await client.checkpointCreate({ ...range, stopOnHit: true, enabled: true, temporary: false, memspace: 0, operations });
      watching.set(id, 0);
      placeOf.set(id, index);
      if (options.condition) await client.checkpointSetCondition(id, options.condition);
    }
    // Before the history starts, because VICE resets the CPU for a moment to wake it.
    if (options.entry !== undefined) await cpu.wake();
    depth = await startFreshHistory(client);
    if (options.entry !== undefined) {
      const program = options.image?.entry === options.entry;
      if (options.image && program) await loadIntoViceRam(client, options.image.address, Buffer.from(options.image.bytes));
      called = await callRoutine(client, cpuRegisters(await client.registersGet(0), metadata), options.entry, new Map(), metadata, program);
    }
    // The time counts from the first instruction, whatever the clock did before: it runs on at a JAM and during a trial.
    recording = new Recording(client, cpu, metadata, timing, options.frames);
    const deadline = Date.now() + 8_000 + options.frames * 80;
    while (cycles < budget && Date.now() < deadline) {
      options.signal?.throwIfAborted();
      const starts = recording.begin === undefined;
      const stop = await (starts ? recording.run() : pace.run(250));
      if (starts && recording.begin !== undefined) {
        await recording.close();
        // A hit before the first instruction was before the first entry of the history, which holds the clock.
        hits.forEach((hit, index) => { hits[index] = { ...hit, cycle: recording!.begin! }; });
        for (const place of unwatched.keys()) unwatched.set(place, recording.begin);
      }
      const [values, history, stack] = await Promise.all([client.registersGet(0), client.cpuHistoryGet(HISTORY, 0, metadata), client.memGet(0x100, 0x1ff)]);
      const registers = cpuRegisters(values, metadata);
      const newest = history[history.length - 1];
      if (newest && recording.begin !== undefined) cycles = Number(newest.cycle) - recording.begin;
      pace.reached(cycles);
      const { trap } = called ?? {};
      const back = called !== undefined && stop.checkpointIds.includes(trap!);
      const returned = back && await called!.returned(await client.cpuHistoryGet(MOST_HISTORY, 0, metadata)) !== undefined;
      // It does not return any more: what it does from here on is the program.
      if (back && !returned) { called = undefined; unreturned = true; }
      const others = stop.checkpointIds.filter((id) => !watching.has(id) && id !== trap);
      if (stop.jammed || others.length) {
        foreign = { ...stop, checkpointIds: stop.checkpointIds.filter((id) => id !== trap) };
        ended = "stopped";
      }
      if (stop.checkpointIds.some((id) => watching.has(id)) && ended !== "hits") {
        const hit = await describeHit(client, registers, history, stack, options, symbols, cache);
        if (hit) hits.push({ ...hit, place: placeOf.get(stop.checkpointIds.find((id) => watching.has(id))!)! });
        for (const id of stop.checkpointIds) if (hit && watching.has(id)) watching.set(id, watching.get(id)! + 1);
        const done = [...watching].filter(([, count]) => count >= each).map(([id]) => id);
        for (const id of done) unwatched.set(placeOf.get(id)!, hit?.cycle ?? 0);
        await unwatch(done);
        if (watching.size === 0) ended = "hits";
      }
      if (returned) {
        await called!.finish();
        called = undefined;
      }
      // After the last hit the called routine still runs to its end, where the program gets its registers back.
      if (ended === "stopped" || (ended === "hits" && !called)) break;
      if (cycles - freshAt > FRESH_CYCLES) {
        depth = (await startFreshHistory(client)) ?? depth;
        freshAt = cycles;
      }
    }
    if (ended === "frames" && cycles < budget) ended = "time";
  } finally {
    if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth).catch(() => undefined);
    await unwatch();
    await recording?.close();
    if (called) await client.checkpointDelete(called.trap).catch(() => undefined);
  }
  if (foreign) cpu.leaveStopped(foreign);
  const after = await client.memGet(start, start);
  return { hits, cycles, frameCycles, cyclesPerLine: timing.cyclesPerLine, before: watched[0]!, after: after[0]!, ended, unwatched, ...(foreign ? { stop: foreign } : {}), ...((called || unreturned) && options.entry !== options.image?.entry ? { unreturned: true } : {}) };
}

export interface CalledRoutine {
  /** Checkpoint at the interrupted instruction, for the stack depth that the return leaves. */
  readonly trap: number;
  /**
   * The clock at the RTS when the CPU, stopped at the checkpoint, got there by the return: the last instruction outside of interrupts is the
   * RTS that took the pushed address. Undefined when the code has thrown that address away (a restart sets the stack pointer
   * itself) and came here on its own way, so it cannot return any more, and the checkpoint is removed.
   */
  readonly returned: (history: readonly ViceCpuHistoryEntry[]) => Promise<number | undefined>;
  /** After the return: gives the interrupted code its registers back and removes the checkpoint. */
  readonly finish: () => Promise<void>;
}

/** The stack pointer that a program started with SYS finds, before the return address. */
const START_SP = 0xf8;
const BASIC_READY = 0xa474;

/** Lets the stopped CPU call a routine that returns to the interrupted code. The return is watched, so no program memory is touched. */
export async function callRoutine(
  client: Pick<ViceClient, "memSet" | "registersSet" | "checkpointCreate" | "checkpointSetCondition" | "checkpointDelete">,
  registers: CpuRegisters, address: number, set: Map<string, number>, metadata: readonly ViceRegisterMetadata[], start = false,
): Promise<CalledRoutine> {
  // A program starts as after RUN: ROMs on, interrupts on, binary arithmetic, and a return goes to the BASIC prompt.
  const { a, x, y, sp, p, pc } = start ? { ...registers, sp: START_SP, p: registers.p & ~0x0c, pc: BASIC_READY } : registers;
  if (start) await client.memSet(0, Buffer.from([0x2f, 0x37]));
  const { id } = await client.checkpointCreate({ start: pc, end: pc, stopOnHit: true, enabled: true, temporary: false, memspace: 0, operations: { execute: true, load: false, store: false } });
  await client.checkpointSetCondition(id, `SP == $${hex2(sp)}`);
  const back = (pc - 1) & 0xffff;
  await client.memSet(0x100 + sp, Buffer.from([back >> 8]));
  await client.memSet(0x100 + ((sp - 1) & 0xff), Buffer.from([back & 0xff]));
  set.set("PC", address);
  set.set("SP", (sp - 2) & 0xff);
  if (!set.has("FL")) set.set("FL", p & ~0x08);
  await client.registersSet([...set].map(([name, value]) => ({ name, value })), { metadata });
  return {
    trap: id,
    async returned(history) {
      const flow = analyzeFlow(history);
      const last = [...flow.steps].reverse().find((step) => !interruptOf(flow, step));
      if (last?.op === RTS && last.sp === ((sp - 2) & 0xff)) return last.cycle;
      await client.checkpointDelete(id);
      return undefined;
    },
    async finish() {
      await client.registersSet([["A", a], ["X", x], ["Y", y], ["FL", p]].map(([name, value]) => ({ name: name as string, value: value as number })), { metadata });
      await client.checkpointDelete(id);
    },
  };
}

async function describeHit(
  client: TraceMonitor, registers: CpuRegisters, history: Parameters<typeof analyzeFlow>[0], stack: Uint8Array, options: TraceOptions, symbols: Symbols, cache: CallerCache,
): Promise<TraceHit | undefined> {
  // An execute checkpoint stops before the instruction, which the history does not hold yet.
  const { a, x, y, sp, p, pc } = registers;
  const cycleNow = (history[history.length - 1]?.cycle ?? 0n) + 1n;
  const vector = await client.memGet(0xfffa, 0xfffb);
  const flow = analyzeFlow(options.access === "execute" ? [...history, { pc, a, x, y, sp, flags: p, cycle: cycleNow, bytes: [0xea] }] : history, undefined, undefined, vector[0]! | (vector[1]! << 8));
  const step = flow.steps[flow.steps.length - 1];
  const interrupt = step && interruptOf(flow, step);
  const from = await caller(client, stack, registers.sp, symbols, cache);
  const context = interrupt ? handlerName(flow, interrupt, symbols) : from;
  const cycle = step?.cycle ?? 0;
  if (options.access === "execute") {
    const code = await client.memGet(registers.pc, Math.min(0xffff, registers.pc + 2));
    return { registers, who: `${instructionAt(code, registers.pc, registers.pc, symbols).text} at ${place(registers.pc, symbols)}`, ...(context ? { from: context } : {}), cycle };
  }
  if (!step) return { registers, who: "unknown", cycle };
  // STA table,X reads its target before it writes; that is not a use of the value.
  if (options.access === "load" && step.access === "store") return undefined;
  const address = step.ea ?? await pointedAddress(client, step);
  const inside = address !== undefined && watches(options, address);
  const value = step.value ?? (inside && step.access !== "load" ? (await client.memGet(address, address))[0] : step.access === "load" ? loaded(step, registers) : undefined);
  return { registers, who: at(step, symbols), ...(inside ? { address } : {}), ...(value === undefined ? {} : { value }), ...(context ? { from: context } : {}), cycle };
}

/** The history has no memory, so the pointer of `(zp),Y` and `(zp,X)` is read now; the instruction did not change it. */
async function pointedAddress(client: TraceMonitor, step: Executed): Promise<number | undefined> {
  if (step.mode !== "indirectX" && step.mode !== "indirectY") return undefined;
  const zero = step.mode === "indirectX" ? (step.operand + step.x) & 0xff : step.operand;
  const page = await client.memGet(0, 0xff);
  return ((page[zero]! | (page[(zero + 1) & 0xff]! << 8)) + (step.mode === "indirectY" ? step.y : 0)) & 0xffff;
}

function loaded(step: Executed, now: CpuRegisters): number | undefined {
  return step.mnemonic === "LDA" ? now.a : step.mnemonic === "LDX" ? now.x : step.mnemonic === "LDY" ? now.y : undefined;
}

/** Callers already looked up, by the stack bytes that name them. */
type CallerCache = Map<string, string | undefined>;

/** The innermost JSR whose return address is on the stack; a call from ROM (SYS) is not worth naming. */
async function caller(client: TraceMonitor, stack: Uint8Array, sp: number, symbols: Symbols, cache: CallerCache): Promise<string | undefined> {
  const key = Buffer.from(stack.subarray(sp + 1, sp + 9)).toString("hex");
  if (cache.has(key)) return cache.get(key);
  const sites: number[] = [];
  for (let offset = sp + 1; offset < Math.min(0xff, sp + 17); offset += 1) {
    const site = ((stack[offset]! | (stack[offset + 1]! << 8)) - 2) & 0xffff;
    if (site >= 0x200 && site <= 0xfffd) sites.push(site);
  }
  const code = await Promise.all(sites.map((site) => client.memGet(site, site + 2)));
  const index = code.findIndex((bytes) => bytes[0] === 0x20);
  const found = index < 0 || isSystemCode(sites[index]!) ? undefined : callChain(withCode(stack, sites[index]!, code[index]!), sp, symbols, 1)[0];
  cache.set(key, found);
  return found;
}

function withCode(stack: Uint8Array, site: number, code: Uint8Array): Uint8Array {
  const memory = new Uint8Array(0x10000);
  memory.set(stack, 0x100);
  memory.set(code, site);
  return memory;
}

export interface TraceReport {
  readonly watched: string;
  readonly frames: number;
  readonly hits: number;
  readonly by?: readonly string[];
  /** The raster position of each hit in a frame. */
  readonly perFrame?: readonly string[];
  /** Where the raster positions are in a captured picture. */
  readonly picture?: string;
  readonly first?: string;
  readonly note?: string;
}

const span = (numbers: readonly number[]) => {
  const low = Math.min(...numbers);
  const high = Math.max(...numbers);
  return low === high ? `${low}` : `${low}-${high}`;
};

/** Whether the hit is one of this place. */
function within(range: { readonly start: number; readonly end: number }, hit: TraceHit, options: TraceOptions): boolean {
  const address = options.access === "execute" ? hit.registers.pc : hit.address;
  return address !== undefined && address >= range.start && address <= range.end;
}

const PAL_FRAME = 312 * 63;
/** Measured on x64sc 3.10 with a store to $D020 (test/debuggerVice.test.mjs). */
const PICTURE = "capture_frame (PAL) shows a new colour from row = line - 1, column = 8 x cycle + 9; with area displayed: row = line - 16, column = 8 x cycle - 95";

const isVicRegister = (address: number) => address >= 0xd000 && address <= 0xd02e;

/**
 * One line per accessing instruction, the most frequent first. For several places and for registers of the VIC the
 * raster position counts, so they get one line per hit in a frame instead; an execute trace of one place gets both.
 */
export function describeTrace(record: TraceRecord, options: TraceOptions, symbols: Symbols): TraceReport {
  const { hits } = record;
  const several = options.starts !== undefined && options.starts.length > 1;
  const effect = several || (isVicRegister(options.start) && isVicRegister(options.end));
  // Only a register of the VIC shows in the picture at the moment of the access.
  const colours = rangesOf(options).every((entry) => isVicRegister(entry.start));
  const perFrame = effect || options.access === "execute" ? describePerFrame(record, options, symbols) : [];
  const groups = new Map<string, TraceHit[]>();
  for (const hit of hits) {
    const key = `${hit.who}|${hit.from ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), hit]);
  }
  const verb = { store: "stores to", load: "loads from", execute: "execution of", access: "accesses to" }[options.access];
  const nameOf = (from: number, to: number) => to === from ? place(from, symbols) : `${place(from, symbols)}-$${to.toString(16).toUpperCase().padStart(4, "0")}`;
  const range = rangesOf(options).map((entry) => nameOf(entry.start, entry.end)).join(", ");
  const missed = several && hits.length ? rangesOf(options).filter((entry) => !hits.some((hit) => within(entry, hit, options))) : [];
  const frames = Math.round(record.cycles / record.frameCycles * 10) / 10;
  const each = Math.ceil(options.maxHits / rangesOf(options).length);
  const busy = record.ended === "hits" ? [] : rangesOf(options).filter((entry) => hits.filter((hit) => within(entry, hit, options)).length >= each).map((entry) => nameOf(entry.start, entry.end));
  const by = [...groups.values()].sort((x, y) => y.length - x.length).slice(0, 12).map((group) => {
    const last = group[group.length - 1]!;
    const values = [...new Set(group.map((hit) => hit.value).filter((value): value is number => value !== undefined))];
    const targets = [...new Set(group.map((hit) => hit.address).filter((address): address is number => address !== undefined))];
    const lines = group.map((hit) => hit.registers.line).filter((line): line is number => line !== undefined);
    return [
      `${group.length}x ${last.who}`,
      options.end > options.start && targets.length ? `to ${targets.length === 1 ? place(targets[0]!, symbols) : `${targets.length} addresses, last ${place(targets[targets.length - 1]!, symbols)}`}` : "",
      values.length ? `value ${values.slice(0, 6).map((value) => `$${hex2(value)}`).join(" ")}${values.length > 6 ? ` ... (${values.length} different)` : ""}` : "",
      last.from ? `${last.from.startsWith("JSR") ? "via" : "in"} ${last.from}` : "",
      lines.length ? `raster line ${span(lines)}` : "",
      `last ${registerText(last.registers)}`,
    ].filter(Boolean).join("; ");
  });
  const order = groups.size > 1 && perFrame.length === 0 ? hits.slice(0, 8).map((hit) => `${hit.who.replace(/ \(\$[0-9A-F]{4}\)/, "")}${hit.value === undefined ? "" : `=$${hex2(hit.value)}`}`).join(", ") : undefined;
  const notes = [
    record.ended === "hits" ? `Ended at maxHits=${options.maxHits} after ${frames} frames.` : "",
    several && busy.length ? `Watched only for the first ${each} hits: ${busy.join(", ")}.` : "",
    record.ended === "time" ? `Ended after ${frames} of ${options.frames} frames, because the many hits took too long. Watch fewer places or give maxHits.` : "",
    record.ended === "stopped" ? "Ended early: the CPU stopped at another checkpoint or a JAM and stays stopped." : "",
    record.unreturned ? "The called routine had not returned; the program goes on with the registers that it returns with." : "",
    missed.length ? `Without a hit: ${missed.map((entry) => nameOf(entry.start, entry.end)).join(", ")}.` : "",
    hits.length === 0 ? `No ${verb} ${range} in ${frames} frames. If it happens rarely, give more frames; if only at the start of the program, give its label as entry.` : "",
  ].filter(Boolean).join(" ");
  return {
    watched: `${verb} ${range}${options.end === options.start && !several && options.access !== "execute" ? `, $${hex2(record.before)} -> $${hex2(record.after)}` : ""}`,
    frames, hits: hits.length, ...(perFrame.length ? { perFrame } : {}), ...(colours && perFrame.length && record.frameCycles === PAL_FRAME ? { picture: PICTURE } : {}), ...(effect && perFrame.length ? {} : { by }), ...(order ? { first: order } : {}), ...(notes ? { note: notes } : {}),
  };
}
