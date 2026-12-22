/** Reads the state of a stopped CPU in one round trip and describes it the way a monitor user reads it. */
import type { ViceCheckpoint, ViceClient, ViceCpuHistoryEntry, ViceMemspace, ViceRegisterMetadata, ViceRegisterValue } from "../vice/viceClient.js";
import { endsRun } from "./code.js";
import { isSystemCode } from "./findings.js";
import { analyzeFlow, effectText, hex2, hex4, instructionAt, instructionText, isIndexed, JSR, place, registerText, type Executed } from "./flow.js";

export type Symbols = ReadonlyMap<number, string>;

/** The monitor commands that an inspection needs. */
export type InspectMonitor = Pick<ViceClient, "registersGet" | "cpuHistoryGet" | "memGet" | "checkpointGet">;

export interface CpuRegisters {
  readonly pc: number;
  readonly a: number;
  readonly x: number;
  readonly y: number;
  readonly sp: number;
  readonly p: number;
  /** `$01` as the CPU port register reads. */
  readonly port?: number;
  readonly line?: number;
  readonly cycle?: number;
}

export function cpuRegisters(values: readonly ViceRegisterValue[], metadata: readonly ViceRegisterMetadata[]): CpuRegisters {
  const byName = new Map(metadata.map((entry) => [entry.name.toUpperCase(), values.find((value) => value.id === entry.id)?.value]));
  const get = (...names: string[]) => names.map((name) => byName.get(name)).find((value) => value !== undefined);
  return {
    pc: get("PC") ?? 0, a: (get("A") ?? 0) & 0xff, x: (get("X") ?? 0) & 0xff, y: (get("Y") ?? 0) & 0xff,
    sp: (get("SP") ?? 0) & 0xff, p: (get("FL", "SR", "P") ?? 0) & 0xff,
    ...(get("01") !== undefined ? { port: get("01")! } : {}),
    ...(get("LIN") !== undefined ? { line: get("LIN")!, cycle: get("CYC") ?? 0 } : {}),
  };
}

export interface MachineView {
  readonly registers: CpuRegisters;
  /** Undefined when this VICE has no CPU history (before 3.10). */
  readonly history?: readonly ViceCpuHistoryEntry[];
  readonly historyError?: string;
  /** The 64 KB the CPU sees. */
  readonly memory: Uint8Array;
  readonly checkpoints: readonly ViceCheckpoint[];
}

/** Return address of the BASIC loop that reads a direct-mode line (JSR $A560 at $A483). */
export function atBasicPrompt(memory: Uint8Array, sp: number): boolean {
  for (let at = 0x101 + sp; at < 0x1ff; at += 1) if (memory[at] === 0x85 && memory[at + 1] === 0xa4) return true;
  return false;
}

/** Everything is requested at once, so a running CPU is held for one round trip only. */
export async function readMachine(
  client: InspectMonitor,
  metadata: readonly ViceRegisterMetadata[],
  options: { readonly history: number; readonly checkpointIds?: readonly number[] },
): Promise<MachineView> {
  const [values, history, memory, checkpoints] = await Promise.all([
    client.registersGet(0),
    options.history > 0
      ? client.cpuHistoryGet(options.history, 0, metadata).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      : Promise.resolve(undefined),
    client.memGet(0, 0xffff),
    Promise.all((options.checkpointIds ?? []).map((id) => client.checkpointGet(id).catch(() => undefined))),
  ]);
  return {
    registers: cpuRegisters(values, metadata),
    ...(Array.isArray(history) ? { history } : typeof history === "string" ? { historyError: history } : {}),
    memory: Uint8Array.from(memory),
    checkpoints: checkpoints.filter((entry): entry is ViceCheckpoint => entry !== undefined),
  };
}

export function registersLine(r: CpuRegisters): string {
  return `${registerText(r)}${r.port === undefined ? "" : ` $01=${hex2(r.port)}`}${r.line === undefined ? "" : ` line ${r.line} cycle ${r.cycle}`}`;
}

/** `C01D cb  STA buf,X  to lives ($C03D)=$00  A=00 X=08 ...`; `registers` adds the values before the instruction. */
export function stepLine(step: Executed, symbols: Symbols, registers = true): string {
  const name = place(step.pc, symbols);
  const effect = step.access && (isIndexed(step) || step.access !== "load" || step.value !== undefined) ? `; ${effectText(step, symbols)}` : "";
  return `${name}  ${instructionText(step, symbols)}${effect}${registers ? `  [${registerText(step)}]` : ""}`;
}

/**
 * The last instructions as text, newest last, with repeated loops folded into one pass. `limit`
 * counts lines.
 */
export function foldedHistory(steps: readonly Executed[], symbols: Symbols, limit: number, registers = true): string[] {
  const lines: string[] = [];
  let end = steps.length;
  while (end > 0 && lines.length < limit) {
    let period = 0;
    let passes = 1;
    for (let length = 1; length <= 24 && length * 3 <= end; length += 1) {
      let count = 1;
      while (end - (count + 1) * length >= 0 && samePath(steps, end - length, end - (count + 1) * length, length)) count += 1;
      if (count >= 3 && count * length > period * passes) { period = length; passes = count; }
    }
    if (period === 0) {
      const entry = interruptEntry(steps, end);
      if (entry > 0) {
        lines.unshift(`-- the KERNAL's interrupt entry, ${entry} instructions at $FF48-$FF58`);
        end -= entry;
        continue;
      }
      end -= 1;
      lines.unshift(stepLine(steps[end]!, symbols, registers));
      continue;
    }
    if (lines.length > 0 && lines.length + period + 1 > limit) break;
    const shown = Math.min(period, limit);
    const pass = steps.slice(end - shown, end).map((step) => stepLine(step, symbols, registers));
    lines.unshift(`-- a loop of ${period} instruction(s), ${passes} passes; ${shown < period ? `the end of the last pass` : "the last pass"}:`, ...pass);
    end -= period * passes;
  }
  return lines;
}

/** The number of instructions before `end` that are the KERNAL's way from $FF48 to JMP ($0314), which is always the same. */
function interruptEntry(steps: readonly Executed[], end: number): number {
  if (end === steps.length || steps[end - 1]!.pc !== 0xff58 || !isSystemCode(0xff58, steps[end - 1]!.port)) return 0;
  let start = end - 1;
  while (start > 0 && steps[start]!.pc > 0xff48 && steps[start - 1]!.pc >= 0xff48 && steps[start - 1]!.pc < steps[start]!.pc) start -= 1;
  return steps[start]!.pc === 0xff48 ? end - start : 0;
}

function samePath(steps: readonly Executed[], first: number, second: number, length: number): boolean {
  for (let offset = 0; offset < length; offset += 1) if (steps[first + offset]!.pc !== steps[second + offset]!.pc) return false;
  return true;
}

/**
 * True where a $20 is data and no JSR: chips, colour RAM and the screen, where $20 is a space. `memory` is what
 * the CPU sees, so the screen's place is known only while the I/O area is visible; $0400 always counts.
 */
function inPicture(address: number, memory: Uint8Array): boolean {
  const io = (memory[1]! & 4) !== 0 && (memory[1]! & 3) !== 0;
  // Bit 0 of $D018 reads as 1.
  const screen = io && memory[0xd018]! & 1 ? (3 - (memory[0xdd00]! & 3)) * 0x4000 + (memory[0xd018]! >> 4) * 0x400 : 0x0400;
  const inScreen = (start: number) => address >= start && address < start + 1000;
  return (address >= 0xd000 && address < 0xe000 && io) || inScreen(0x0400) || inScreen(screen);
}

const inRom = (address: number) => (address >= 0xa000 && address < 0xc000) || address >= 0xe000;

/**
 * Call sites of the return addresses on the stack, innermost first: only byte pairs that follow a real JSR count. The
 * BASIC and KERNAL calls below the program's own (SYS and the interpreter loop) are left out. `interrupts` are the
 * interrupts that the CPU is in, by the stack pointer that their first instruction saw.
 */
export function callChain(memory: Uint8Array, sp: number, symbols: Symbols, limit = 8, pc = 0, interrupts: ReadonlyMap<number, string> = new Map()): string[] {
  const calls: string[] = [];
  let previousInRom = false;
  for (let at = 0x101 + sp; at < 0x1ff && calls.length < limit; at += 1) {
    const interrupt = interrupts.get(at - 0x101);
    if (interrupt) {
      calls.push(`${interrupt} from ${place(memory[at + 1]! | (memory[at + 2]! << 8), symbols)}`);
      at += 2;
      continue;
    }
    const site = ((memory[at]! | (memory[at + 1]! << 8)) - 2) & 0xffff;
    if (memory[site] !== JSR || site < 0x0200 || inPicture(site, memory) || inPicture(memory[site + 1]! | (memory[site + 2]! << 8), memory)) continue;
    if ((calls.length > 0 || !inRom(pc)) && inRom(site) && !previousInRom) break;
    previousInRom = inRom(site);
    calls.push(`${instructionAt(memory, site, 0, symbols).text} at ${place(site, symbols)}`);
    at += 1;
  }
  return calls;
}

export function nextInstructions(memory: Uint8Array, pc: number, symbols: Symbols, count: number): string {
  const lines: string[] = [];
  let address = pc;
  for (let index = 0; index < count; index += 1) {
    const { text, size } = instructionAt(memory, address, 0, symbols);
    lines.push(text);
    // What follows is data or another routine.
    if (endsRun(memory[address]!)) break;
    address = (address + size) & 0xffff;
  }
  return lines.join(" / ");
}

/** `checkpoint 2 "who writes lives": store to lives ($C03D)`. */
export function describeCheckpointHit(checkpoint: ViceCheckpoint, label: string | undefined, last: Executed | undefined, symbols: Symbols): string {
  const kinds = [checkpoint.operations.execute && "execute", checkpoint.operations.load && "load", checkpoint.operations.store && "store"].filter(Boolean).join("/");
  if (checkpoint.memspace) symbols = new Map(); // the labels are those of the C64
  const range = checkpoint.end === checkpoint.start ? place(checkpoint.start, symbols) : `${place(checkpoint.start, symbols)}-$${hex4(checkpoint.end)}`;
  const hit = !checkpoint.memspace && !checkpoint.operations.execute && last?.ea !== undefined && last.ea >= checkpoint.start && last.ea <= checkpoint.end && checkpoint.end !== checkpoint.start
    ? ` at ${place(last.ea, symbols)}` : "";
  return `checkpoint ${checkpoint.id}${label ? ` "${label}"` : ""}: ${checkpoint.memspace ? `drive ${checkpoint.memspace + 7} ` : ""}${kinds} ${range}${hit}, hit ${checkpoint.hitCount}`;
}

export interface StopReport {
  readonly pc: string;
  /** Label of the PC with the address, when there is one. */
  readonly at?: string;
  readonly regs: string;
  readonly last?: readonly string[];
  readonly next: string;
  readonly calls?: readonly string[];
}

export interface DriveReport {
  readonly drive: number;
  readonly pc: string;
  readonly regs: string;
  readonly next: string;
}

/** The CPU of drive 8 to 11 (`memspace` 1 to 4) in its own memory. The labels of the program mean nothing there. */
export async function readDrive(client: Pick<ViceClient, "registersGet" | "memGetBank">, metadata: readonly ViceRegisterMetadata[], memspace: ViceMemspace): Promise<DriveReport> {
  const registers = cpuRegisters(await client.registersGet(memspace), metadata);
  const memory = new Uint8Array(0x10000);
  memory.set(await client.memGetBank(registers.pc, Math.min(0xffff, registers.pc + 8), 0, memspace), registers.pc);
  return { drive: memspace + 7, pc: `$${hex4(registers.pc)}`, regs: registerText(registers), next: nextInstructions(memory, registers.pc, new Map(), 3) };
}

/** Where the CPU is, how it got there and what it does next. */
export function describeMachine(view: MachineView, symbols: Symbols, options: { readonly last: number }): StopReport {
  const { registers, memory } = view;
  const flow = view.history?.length ? analyzeFlow(view.history.slice(-600), memory) : undefined;
  const interrupts = new Map<number, string>();
  for (let index = flow?.steps[flow.steps.length - 1]?.frame ?? 0; index > 0; index = flow!.frames[index]!.parent) {
    const { kind, sp } = flow!.frames[index]!;
    if (kind === "irq" || kind === "nmi") interrupts.set(sp, kind.toUpperCase());
  }
  const calls = callChain(memory, registers.sp, symbols, 8, registers.pc, interrupts);
  const where = place(registers.pc, symbols);
  return {
    pc: `$${hex4(registers.pc)}`,
    ...(where.startsWith("$") ? {} : { at: where }),
    regs: registersLine(registers),
    ...(flow && options.last > 0 ? { last: foldedHistory(flow.steps, symbols, options.last) } : {}),
    next: nextInstructions(memory, registers.pc, symbols, 3),
    ...(calls.length ? { calls } : {}),
  };
}
