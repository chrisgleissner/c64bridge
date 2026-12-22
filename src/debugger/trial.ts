/** Runs a routine, or the program for some frames, with changed registers and memory; reports what happened and puts everything back. */
import type { CpuControl } from "../device.js";
import type { ViceClient, ViceRegisterMetadata } from "../vice/viceClient.js";
import { hasOwnHandler, selfJumps, walkCode, type ProgramImage } from "./code.js";
import { diagnose } from "./diagnosis.js";
import { idleLoop, stayedIn } from "./idle.js";
import { analyzeFlow, hex2, instructionAt, place, registerText } from "./flow.js";
import type { Symbols } from "./findings.js";
import { summarizeWrites } from "./writes.js";
import { cpuRegisters, readMachine, registersLine, type MachineView } from "./inspect.js";
import { callRoutine, FRAME_CYCLES } from "./trace.js";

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

/** Instructions of a trial that are kept and checked: about 11 frames. The program's idle time is not among them, because a trial ends there. */
const HISTORY = 65535;
const HISTORY_RESOURCE = "MonitorChisLines";
/** Instructions that show whether the program idles. */
const TAIL = 1500;
/** A wait for a chip or a key counts as idle when it lasts this many slices of at least a frame. */
const WAIT_SLICES = 3;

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
  const before = await read(1);
  const { registers } = before.view;
  const created: number[] = [];
  const trap = async (address: number, condition?: string) => {
    const { id } = await client.checkpointCreate({ start: address, end: address, stopOnHit: true, enabled: true, temporary: false, memspace: 0, operations: { execute: true, load: false, store: false } });
    created.push(id);
    if (condition) await client.checkpointSetCondition(id, condition);
    return id;
  };
  let returnTrap: number | undefined;
  let depth: number | undefined;
  let initial: Uint8Array | undefined;
  const ends = new Map<number, string>();
  let restored = false;
  try {
    if (options.image && options.address === options.image.entry) await client.memSet(options.image.address, Buffer.from(options.image.bytes), bank("ram"));
    for (const write of options.writes) await client.memSet(write.address, Buffer.from(write.bytes));
    const set = new Map<string, number>([...options.registers].map(([name, value]) => [name === "P" ? "FL" : name, value]));
    if (options.address !== undefined) {
      // RTS returns to the interrupted code, whose address is watched, so no program memory is touched.
      await callRoutine(client, registers, options.address, set, metadata);
      returnTrap = await trap(registers.pc, `SP == $${hex2(registers.sp)}`);
    } else if (set.size) {
      await client.registersSet([...set].map(([name, value]) => ({ name, value })), { metadata });
    }
    for (const [address, text] of ENDS) ends.set(await trap(address), text);
    // The program's own idle loop would push its work out of the history, so a trial ends there.
    const from = options.address ?? registers.pc;
    initial = Uint8Array.from(await client.memGet(0, 0xffff));
    const halts = new Map<number, number>();
    for (const address of selfJumps(walkCode(initial, [from], initial[1])).filter((address) => address !== from).slice(0, 16)) halts.set(await trap(address), address);
    const lines = Number((await client.resourceGet(HISTORY_RESOURCE)).value);
    if (lines < HISTORY) {
      depth = lines;
      await client.resourceSet(HISTORY_RESOURCE, HISTORY);
    }

    const startCycle = Number(before.view.history?.[0]?.cycle ?? 0);
    const budget = options.frames * FRAME_CYCLES;
    let cycles = 0;
    let outcome: string | undefined;
    let returned = false;
    let waiting = 0;
    let waitedAt = -1;
    let waitedSince = 0;
    let slice = 21;
    const deadline = Date.now() + 2_000 + options.frames * 80;
    while (outcome === undefined && cycles < budget && Date.now() < deadline) {
      options.signal?.throwIfAborted();
      const stop = await cpu.run(Math.min(slice, Math.max(20, Math.ceil((budget - cycles) / 985))));
      const [entry] = (await client.cpuHistoryGet(1, 0, metadata)).slice(-1);
      cycles = Number(entry?.cycle ?? 0) - startCycle;
      if (stop.jammed) outcome = "crashed: JAM opcode executed";
      else if (returnTrap !== undefined && stop.checkpointIds.includes(returnTrap)) { outcome = "returned"; returned = true; }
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
      if (!idle || idle.start !== waitedAt) { waiting = 0; waitedSince = cycles; }
      waitedAt = idle?.start ?? -1;
      if (idle) waiting += 1;
      if (idle && !idle.stuck && waiting >= WAIT_SLICES) {
        // A program that waits for the raster once per frame does its work in between.
        const since = startCycle + waitedSince;
        const all = await client.cpuHistoryGet(Math.min(HISTORY, Math.ceil((cycles - waitedSince) / 2) + 64), 0, metadata);
        if (!stayedIn(all.filter((entry) => Number(entry.cycle) >= since), Uint8Array.from(memory), idle)) { waiting = 0; waitedAt = -1; }
      }
      if (idle && (idle.stuck || waiting >= WAIT_SLICES)) outcome = `ended: it ${idle.text}`;
      // Short slices find an early end; later ones cost less.
      if (cycles > 10 * FRAME_CYCLES) slice = 100;
    }
    const after = await read(Math.min(HISTORY, Math.ceil(cycles / 2) + 64));
    const crashed = outcome?.startsWith("crashed") ?? false;
    const history = after.view.history ?? [];
    // Only what the trial executed counts, not the program before it.
    const own = history.filter((entry) => Number(entry.cycle) > startCycle);
    const complete = options.address !== undefined && own[0]?.pc === options.address;
    const flow = analyzeFlow(own, after.view.memory, initial);
    const report = diagnose({ view: { ...after.view, history: own }, ram: after.ram, io: after.io, symbols, stopped: true, complete, flow, before: initial, lines: crashed ? 10 : 6 });
    const stored = summarizeWrites(flow, symbols, { before: before.view.memory, loops: 4, chips: 12, single: 8 });
    const partial = options.address !== undefined && !complete && !crashed && own.length > 0
      ? [`The history holds only the last ${(Number(own[own.length - 1]!.cycle - own[0]!.cycle) / FRAME_CYCLES).toFixed(1)} frames of the trial; fewer frames show what the program did first.`] : [];
    const notes = [...(report.notes ?? []), ...partial];
    const brk = [...own].reverse().find((entry) => entry.bytes[0] === 0);
    const changed = describeChanges(before, after, symbols, options, stored.addresses);
    if (!options.keep) {
      await restore(client, before, after, metadata, bank("ram"));
      restored = true;
    }
    return {
      outcome: outcome ?? `still running after ${(cycles / FRAME_CYCLES).toFixed(1)} frames`,
      ...(options.address === undefined ? {} : { returned }),
      ...(returned && complete ? { cycles: ownCycles(own, options.address!) } : returned ? { cycles } : {}),
      regs: outcome === ENDS.get(0xfe66) && brk ? registerText({ ...brk, p: brk.flags }) : registersLine(after.view.registers),
      ...(options.writes.length ? { patched: options.writes.map((write) => describePatch(write, before.view.memory, symbols)) } : {}),
      ...(stored.lines.length ? { writes: stored.lines } : {}),
      ...(changed.length ? { changed } : {}),
      ...(report.faults ? { faults: report.faults } : {}),
      ...(notes.length ? { notes } : {}),
      ...(report.loop && !returned && !outcome?.startsWith("ended: it jumps") ? { loop: report.loop } : {}),
      ...(!returned && !outcome?.startsWith("ended: it") && report.last ? { last: report.last } : {}),
      state: options.keep ? "The changes stay." : "Restored: RAM, colour RAM, VIC and CPU registers. Not restored: raster position, CIA timers, SID.",
    };
  } finally {
    if (depth !== undefined) await client.resourceSet(HISTORY_RESOURCE, depth).catch(() => undefined);
    for (const id of created) await client.checkpointDelete(id).catch(() => undefined);
    if (!restored && !options.keep) await restore(client, before, await read(1), metadata, bank("ram")).catch(() => undefined);
  }
}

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

async function restore(client: TrialMonitor, before: Image, after: Image, metadata: readonly ViceRegisterMetadata[], ramBank: number): Promise<void> {
  const setBank = async (start: number, bytes: Uint8Array, bank: number) => client.memSet(start, Buffer.from(bytes), bank);
  for (let page = 0; page < 0x100; page += 1) {
    const old = before.ram.subarray(page * 256, page * 256 + 256);
    const now = after.ram.subarray(page * 256, page * 256 + 256);
    let low = 0;
    let high = 255;
    if (page === 0) low = 2;
    while (low <= high && old[low] === now[low]) low += 1;
    while (high >= low && old[high] === now[high]) high -= 1;
    if (low <= high) await setBank(page * 256 + low, old.subarray(low, high + 1), ramBank);
  }
  if (before.view.memory[1] !== after.view.memory[1]) await client.memSet(1, Buffer.from([before.view.memory[1]!]));
  const ioVisible = (before.view.memory[1]! & 4) !== 0 && (before.view.memory[1]! & 3) !== 0;
  if (ioVisible) {
    for (let offset = 0; offset < 0x2f; offset += 1) {
      if (VIC_SKIP.has(offset) || before.io[offset] === after.io[offset]) continue;
      if (offset === 0x11 && ((before.io[offset]! ^ after.io[offset]!) & 0x7f) === 0) continue;
      await client.memSet(0xd000 + offset, Buffer.from([before.io[offset]! & (offset === 0x11 ? 0x7f : 0xff)]));
    }
    const colours = before.io.subarray(0x800, 0xc00);
    if (colours.some((value, index) => (value & 15) !== (after.io[0x800 + index]! & 15))) await client.memSet(0xd800, Buffer.from(colours));
  }
  const { a, x, y, sp, p, pc } = before.view.registers;
  await client.registersSet([["A", a], ["X", x], ["Y", y], ["SP", sp], ["FL", p], ["PC", pc]].map(([name, value]) => ({ name: name as string, value: value as number })), { metadata });
}
