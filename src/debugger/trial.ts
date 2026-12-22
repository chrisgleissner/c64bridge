/** Runs a routine, or the program for some frames, with changed registers and memory; reports what happened and puts everything back. */
import type { CpuControl } from "../device.js";
import type { TrialDiskOutcome } from "../vice/trialDisks.js";
import type { ViceClient, ViceRegisterMetadata } from "../vice/viceClient.js";
import { HISTORY_RESOURCE, startFreshHistory } from "../vice/cpuHistory.js";
import { hasOwnHandler, selfJumps, walkCode, type ProgramImage } from "./code.js";
import { diagnose } from "./diagnosis.js";
import { idleLoop, stayedIn } from "./idle.js";
import { analyzeFlow, hex2, instructionAt, place, registerText } from "./flow.js";
import type { Symbols } from "./findings.js";
import { summarizeWrites } from "./writes.js";
import { cpuRegisters, readMachine, registersLine, type MachineView } from "./inspect.js";
import { paced } from "./pace.js";
import { cyclesPerFrame, videoTiming } from "./timeline.js";
import { callRoutine, type CalledRoutine } from "./trace.js";

export interface TrialOptions {
  /** Routine to call; without it the program goes on from where it is. */
  readonly address?: number;
  readonly registers: ReadonlyMap<"A" | "X" | "Y" | "P", number>;
  /** `code`: the bytes were given as instructions. */
  readonly writes: ReadonlyArray<{ readonly address: number; readonly bytes: Uint8Array; readonly code?: boolean }>;
  readonly frames: number;
  readonly keep: boolean;
  /** The loaded program. A trial of its entry starts from these bytes, as the first start did. */
  readonly image?: ProgramImage;
  readonly signal?: AbortSignal;
}

export interface TrialReport {
  readonly outcome: string;
  readonly returned?: boolean;
  readonly cycles?: number;
  readonly regs: string;
  /** What `writes` replaced; the old bytes undo a kept patch. */
  readonly patched?: readonly string[];
  /** What the routine itself stored, per instruction. */
  readonly writes?: readonly string[];
  /** Other changes in memory: made by ROM routines, or before the recorded history. */
  readonly changed?: readonly string[];
  readonly faults?: readonly string[];
  readonly notes?: readonly string[];
  readonly loop?: string;
  readonly last?: readonly string[];
  readonly state: string;
}

type TrialMonitor = Pick<ViceClient,
  "checkpointCreate" | "checkpointSetCondition" | "checkpointDelete" | "registersGet" | "registersSet" | "cpuHistoryGet" | "memGet" | "memGetBank" | "memSet" | "banksAvailable" | "checkpointGet" | "resourceGet" | "resourceSet">;

/** Where a program that has crashed or ended arrives: BRK handler, BASIC error message, BASIC READY loop. */
const ENDS: ReadonlyMap<number, string> = new Map([
  [0xfe66, "crashed: BRK executed"], [0xa437, "ended with a BASIC error"], [0xa474, "ended at the BASIC prompt"],
]);

/** Instructions that are checked of a program that still runs after many frames: about its last 11 frames. The program's idle time is not among them, because a trial ends there. */
const HISTORY = 65535;
/**
 * A short trial and one that has ended are checked from their first instruction. VICE runs by the clock of the host, so in
 * warp mode a delay of 10 ms lets a trial of 3 frames run for 13. VICE keeps a million instructions of all its CPUs, which
 * is half as many for the C64 when a drive runs.
 */
const WHOLE = 400_000;
const SHORT_FRAMES = 12;
/** The limit of the argument frames. */
const MOST_FRAMES = 1500;
/** Instructions that show whether the program idles. */
const TAIL = 1500;
/** A wait for a key, a joystick or a raster line counts as idle when it lasts this many frames. */
const WAIT_FRAMES = 3;

/** Bytes that the KERNAL interrupt changes all the time: clock, key matrix and cursor. */
const HOUSEKEEPING = new Set([0xa0, 0xa1, 0xa2, 0xc5, 0xc6, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0x91, 0x028d, 0x028e, 0x0287]);
/** Readable VIC registers that hold what the program wrote; $D011 is masked, raster and flag registers are left out. */
const VIC_SKIP = new Set([0x12, 0x19, 0x1e, 0x1f]);

interface Image {
  readonly view: MachineView;
  readonly ram: Uint8Array;
  readonly io: Uint8Array;
}

export async function runTrial(client: TrialMonitor, cpu: CpuControl, metadata: readonly ViceRegisterMetadata[], symbols: Symbols, options: TrialOptions): Promise<TrialReport> {
  const banks = await client.banksAvailable();
  const bank = (name: string) => banks.find((entry) => entry.name === name)?.id ?? 0;
  const read = async (history: number): Promise<Image> => {
    const [view, ram, io] = await Promise.all([
      readMachine(client, metadata, { history }), client.memGetBank(0, 0xffff, bank("ram")), client.memGetBank(0xd000, 0xdfff, bank("io")),
    ]);
    return { view, ram: Uint8Array.from(ram), io: Uint8Array.from(io) };
  };
  if (!options.keep) {
    // First of all, because a running program goes on while its drive finishes writing a sector.
    await cpu.save().catch((error: unknown) => {
      throw new Error(`try_run could not save the machine, so it could not take its changes back (${messageOf(error)}). With keep: true it runs without that.`);
    });
  }
  const before = await read(1);
  const { registers } = before.view;
  const frameCycles = cyclesPerFrame(await videoTiming(client));
  const woken = await cpu.wake();
  const created: number[] = [];
  const trap = async (address: number, condition?: string) => {
    const { id } = await client.checkpointCreate({ start: address, end: address, stopOnHit: true, enabled: true, temporary: false, memspace: 0, operations: { execute: true, load: false, store: false } });
    created.push(id);
    if (condition) await client.checkpointSetCondition(id, condition);
    return id;
  };
  let called: CalledRoutine | undefined;
  let depth: number | undefined;
  let initial: Uint8Array | undefined;
  const ends = new Map<number, string>();
  const program = options.image !== undefined && options.address === options.image.entry ? options.image : undefined;
  let report: Omit<TrialReport, "state">;
  let disks: TrialDiskOutcome | undefined;
  try {
    if (program) await client.memSet(program.address, Buffer.from(program.bytes), bank("ram"));
    for (const write of options.writes) await client.memSet(write.address, Buffer.from(write.bytes));
    const set = new Map<string, number>([...options.registers].map(([name, value]) => [name === "P" ? "FL" : name, value]));
    if (options.address !== undefined) {
      called = await callRoutine(client, registers, options.address, set, metadata, program !== undefined);
      created.push(called.trap);
    } else if (set.size) {
      await client.registersSet([...set].map(([name, value]) => ({ name, value })), { metadata });
    }
    for (const [address, text] of ENDS) ends.set(await trap(address), text);
    // The program's own idle loop would push its work out of the history, so a trial ends there.
    const from = options.address ?? registers.pc;
    initial = Uint8Array.from(await client.memGet(0, 0xffff));
    const halts = new Map<number, number>();
    for (const address of selfJumps(walkCode(initial, [from], initial[1])).filter((address) => address !== from).slice(0, 16)) halts.set(await trap(address), address);
    depth = await startFreshHistory(client);

    // At a JAM the clock ran on without a history, and after another trial the history is empty. The time then counts from
    // the first instruction of this trial.
    let startCycle = woken ? Number.NaN : Number(before.view.history?.[0]?.cycle ?? Number.NaN);
    const budget = options.frames * frameCycles;
    const pace = paced(cpu, budget);
    let cycles = 0;
    let outcome: string | undefined;
    let returned = false;
    let waitedAt = -1;
    let waitedSince = 0;
    const deadline = Date.now() + 2_000 + options.frames * 80;
    while (outcome === undefined && cycles < budget && Date.now() < deadline) {
      options.signal?.throwIfAborted();
      // Short runs find an early end; later ones cost less.
      const stop = await pace.run(cycles > 10 * frameCycles ? 100 : 21);
      const [entry] = (await client.cpuHistoryGet(1, 0, metadata)).slice(-1);
      if (Number.isNaN(startCycle)) startCycle = Number((await client.cpuHistoryGet(WHOLE, 0, metadata))[0]?.cycle ?? Number.NaN) - 1;
      cycles = Math.max(0, Number(entry?.cycle ?? startCycle) - startCycle) || 0;
      pace.reached(cycles);
      if (stop.jammed) outcome = "crashed: JAM opcode executed";
      else if (called && stop.checkpointIds.includes(called.trap)) { outcome = "returned"; returned = true; }
      else for (const id of stop.checkpointIds) {
        const halt = halts.get(id);
        if (halt === undefined) outcome ??= ends.get(id) ?? `stopped at checkpoint ${id}`;
        else if (hasOwnHandler(Uint8Array.from(await client.memGet(0, 0xffff)), (cpuRegisters(await client.registersGet(0), metadata).p & 4) !== 0)) {
          // The program's interrupts do the work from here on.
          halts.delete(id);
          await client.checkpointDelete(id);
        } else outcome ??= `ended: it jumps to itself at ${place(halt, symbols)}`;
      }
      if (outcome !== undefined || stop.stopped) continue;
      const [tail, memory] = await Promise.all([client.cpuHistoryGet(TAIL, 0, metadata), client.memGet(0, 0xffff)]);
      const idle = idleLoop(tail.filter((entry) => Number(entry.cycle) > startCycle), Uint8Array.from(memory), symbols);
      if (!idle || idle.start !== waitedAt) waitedSince = cycles;
      waitedAt = idle?.start ?? -1;
      let waits = idle !== undefined && cycles - waitedSince >= WAIT_FRAMES * frameCycles;
      if (idle && !idle.stuck && waits) {
        // A program that waits for the raster once per frame does its work in between.
        const since = startCycle + waitedSince;
        const all = await client.cpuHistoryGet(Math.min(HISTORY, Math.ceil((cycles - waitedSince) / 2) + 64), 0, metadata);
        if (!stayedIn(all.filter((entry) => Number(entry.cycle) >= since), Uint8Array.from(memory), idle)) { waits = false; waitedAt = -1; }
      }
      if (idle && (idle.stuck || waits)) outcome = `ended: it ${idle.text}`;
    }
    const reach = options.frames <= SHORT_FRAMES || outcome !== undefined ? WHOLE : HISTORY;
    const wanted = Math.min(reach, Math.ceil(cycles / 2) + 64);
    const after = await read(wanted);
    const crashed = outcome?.startsWith("crashed") ?? false;
    const history = after.view.history ?? [];
    // Only what the trial executed counts, not the program before it.
    const own = history.filter((entry) => Number(entry.cycle) > startCycle);
    // The history was empty at the start, so it is whole while VICE has fewer instructions than were asked for.
    const whole = history.length < wanted;
    const complete = whole && options.address !== undefined && own[0]?.pc === options.address;
    // The memory at the start says nothing about the first instruction of a history that begins later.
    const flow = analyzeFlow(own, after.view.memory, whole ? initial : undefined);
    const diagnosis = diagnose({ view: { ...after.view, history: own }, ram: after.ram, io: after.io, symbols, stopped: true, complete, returned, flow, frameCycles, ...(whole ? { before: initial } : {}), lines: crashed ? 10 : 6 });
    const stored = summarizeWrites(flow, symbols, { ...(whole ? { before: before.view.memory } : {}), now: after.view.memory, loops: 4, chips: 12, single: 8 });
    const recorded = own.length ? (Number(own[own.length - 1]!.cycle - own[0]!.cycle) / frameCycles).toFixed(1) : "0";
    const partial = !whole && !crashed && own.length > 0
      ? [`The history holds only the last ${recorded} frames of the trial, so writes and faults are from these; changed compares the memory before and after the whole trial. Fewer frames show what the program did first.`] : [];
    const transfer = outcome === undefined ? serialTransfer(cpuRegisters(await client.registersGet(0), metadata), after.view.memory, options.frames) : [];
    const notes = [...(crashed && options.address !== undefined ? basicLine(options.address, before.view.memory, symbols) : []), ...(diagnosis.notes ?? []), ...transfer, ...partial];
    const brk = [...own].reverse().find((entry) => entry.bytes[0] === 0);
    const changed = describeChanges(before, after, symbols, options, whole ? stored.addresses : new Set());
    report = {
      outcome: outcome ?? `still running after ${(cycles / frameCycles).toFixed(1)} frames`,
      ...(options.address === undefined ? {} : { returned }),
      ...(returned && complete ? { cycles: ownCycles(own, options.address!) } : returned ? { cycles } : {}),
      regs: outcome === ENDS.get(0xfe66) && brk ? registerText({ ...brk, p: brk.flags }) : registersLine(after.view.registers),
      ...(options.writes.length ? { patched: options.writes.map((write) => describePatch(write, before.view.memory, symbols)) } : {}),
      ...(stored.lines.length ? { writes: stored.lines } : whole ? {} : { writes: [`none in the last ${recorded} frames, which is all that the history still holds`] }),
      ...(changed.length ? { changed } : {}),
      ...(diagnosis.faults ? { faults: diagnosis.faults } : {}),
      ...(notes.length ? { notes } : {}),
      ...(diagnosis.loop && !returned && !outcome?.startsWith("ended: it jumps") ? { loop: diagnosis.loop } : {}),
      ...(!returned && !outcome?.startsWith("ended: it") && diagnosis.last ? { last: diagnosis.last } : {}),
    };
  } finally {
    for (const id of created) await client.checkpointDelete(id).catch(() => undefined);
    // After a restore the history would describe the trial and not the program.
    if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth).catch(() => undefined);
    else if (!options.keep) await startFreshHistory(client).catch(() => undefined);
    if (!options.keep) {
      disks = await cpu.restore().catch((error: unknown) => {
        throw new Error(`VICE could not load the state from before the trial and has reset the machine (${messageOf(error)}). Start the program again.`);
      });
    }
  }
  return { ...report, state: options.keep ? "The changes stay." : restoredText(disks) };
}

/** KERNAL routines that wait for a device on the serial bus. */
const SERIAL = { start: 0xed09, end: 0xeeb2 };
/** Return addresses in these routines name the call. */
const TRANSFERS = [{ name: "LOAD", start: 0xf4a5, end: 0xf5dc }, { name: "SAVE", start: 0xf5dd, end: 0xf6bb }];

/** Names the KERNAL transfer that the end of the trial has interrupted, so that nobody takes a slow drive for a hang. */
function serialTransfer({ pc, sp }: { readonly pc: number; readonly sp: number }, memory: Uint8Array, frames: number): string[] {
  if ((memory[1]! & 2) === 0) return []; // no KERNAL ROM
  const returns = Array.from({ length: Math.max(0, 0xff - sp - 1) }, (_, index) => memory[0x101 + sp + index]! | (memory[0x102 + sp + index]! << 8));
  if (![pc, ...returns.slice(0, 16)].some((address) => address >= SERIAL.start && address <= SERIAL.end)) return [];
  const call = TRANSFERS.find(({ start, end }) => returns.some((address) => address >= start && address <= end));
  const name = memory[0xbb]! | (memory[0xbc]! << 8);
  const file = String.fromCharCode(...memory.subarray(name, name + memory[0xb7]!));
  const what = call ? `${call.name}${/^[ -_]+$/.test(file) ? ` "${file}"` : ""},${memory[0xba]}` : `a transfer with device ${memory[0xba]}`;
  return [`The trial ended in the KERNAL during ${what}. A disk drive needs about a second to start and several to transfer a file: ${frames < MOST_FRAMES ? `give more frames (at most ${MOST_FRAMES}), or ` : ""}keep: true and let the program run.`];
}

/** The start address of most programs holds a BASIC line with SYS, which the CPU cannot execute. */
function basicLine(address: number, memory: Uint8Array, symbols: Symbols): string[] {
  const next = memory[address]! | (memory[address + 1]! << 8);
  if (next <= address + 5 || next > address + 0x50 || memory[address + 4] !== 0x9e) return [];
  const target = Number(/^ *\(? *(\d{1,5})/.exec(String.fromCharCode(...memory.subarray(address + 5, next)))?.[1]);
  return [`${place(address, symbols)} holds a BASIC line, not machine code.${target < 0x10000 ? ` Its SYS starts the program at ${place(target, symbols)}: call that address.` : ""}`];
}

function restoredText(disks: TrialDiskOutcome | undefined): string {
  const machine = "Restored: memory, registers, chips and drives";
  return [`${machine}${disks?.undone ? `, and the disk image ${disks.undone}, to which the trial had written` : ""}.`, ...disks?.kept ?? []].join(" ");
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function ownCycles(history: NonNullable<MachineView["history"]>, address: number): number {
  const first = history.find((entry) => entry.pc === address) ?? history[0];
  const last = history[history.length - 1];
  // The last instruction is the RTS, 6 cycles.
  return first && last ? Number(last.cycle - first.cycle) + 6 : 0;
}

function describePatch(write: TrialOptions["writes"][number], memory: Uint8Array, symbols: Symbols): string {
  const bytes = (values: Uint8Array) => Array.from(values.subarray(0, 12), hex2).join(" ") + (values.length > 12 ? " .." : "");
  const { address } = write;
  if (!write.code) return `${place(address, symbols)}: ${bytes(memory.subarray(address, address + write.bytes.length))} -> ${bytes(write.bytes)}`;
  const old: string[] = [];
  let size = 0;
  while (size < write.bytes.length) {
    const instruction = instructionAt(memory, address + size, 0, symbols);
    old.push(instruction.text);
    size += instruction.size;
  }
  const rest = size - write.bytes.length;
  return `${place(address, symbols)}: ${old.join(" / ")} (${bytes(memory.subarray(address, address + size))}) -> ${bytes(write.bytes)}${rest
    ? `; leaves ${rest} byte${rest > 1 ? "s" : ""} of the old instruction (${bytes(memory.subarray(address + size - rest, address + size))}) in place: fill it with NOP` : ""}`;
}

/** Contiguous runs of changed bytes, `label+n ($C042) 03 -> 00`. */
function describeChanges(before: Image, after: Image, symbols: Symbols, options: TrialOptions, stored: ReadonlySet<number>): string[] {
  const given = new Set(options.writes.flatMap((write) => Array.from(write.bytes, (_, index) => write.address + index)));
  const differs: Array<{ address: number; old: number; now: number }> = [];
  for (let address = 2; address < 0x10000; address += 1) {
    if (address >= 0x100 && address < 0x200) continue;
    if (before.ram[address] === after.ram[address] || HOUSEKEEPING.has(address) || given.has(address) || stored.has(address)) continue;
    differs.push({ address, old: before.ram[address]!, now: after.ram[address]! });
  }
  for (let offset = 0; offset < 0xc00; offset += 1) {
    if (offset >= 0x2f && offset < 0x800) continue;
    const mask = offset >= 0x800 || (offset >= 0x20 && offset < 0x2f) ? 0x0f : offset === 0x11 ? 0x7f : 0xff;
    const [old, now] = [before.io[offset]! & mask, after.io[offset]! & mask];
    if (old === now || (offset < 0x2f && VIC_SKIP.has(offset)) || given.has(0xd000 + offset) || stored.has(0xd000 + offset)) continue;
    differs.push({ address: 0xd000 + offset, old, now });
  }
  const runs: Array<typeof differs> = [];
  for (const entry of differs) {
    const run = runs[runs.length - 1];
    if (run && entry.address - run[run.length - 1]!.address === 1 && !symbols.has(entry.address)) run.push(entry);
    else runs.push([entry]);
  }
  const lines = runs.slice(0, 16).map((run) => {
    const bytes = (values: number[]) => `${values.slice(0, 6).map(hex2).join(" ")}${values.length > 6 ? " .." : ""}`;
    return `${place(run[0]!.address, symbols)}${run.length > 1 ? ` ${run.length} bytes` : ""}: ${bytes(run.map((entry) => entry.old))} -> ${bytes(run.map((entry) => entry.now))}`;
  });
  return runs.length > 16 ? [...lines, `... and ${runs.length - 16} more places`] : lines;
}
