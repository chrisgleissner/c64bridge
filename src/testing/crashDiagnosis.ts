/**
 * Crash diagnosis from register samples and a 64 KB memory image as the CPU sees it.
 */
import { disassemble } from "../tools/translation/disassembler.js";
import type { AddressNames } from "../tools/translation/symbolRegistry.js";

export type CrashVerdict = "running" | "jam" | "brk" | "stuck_pc" | "pc_outside_code" | "stack_low" | "recorded_crash" | "no_record";

export interface CpuSample {
  readonly pc: number;
  readonly sp: number;
}

export interface CrashInput {
  /** Samples in time order; the last one is the one reported. */
  readonly samples: readonly CpuSample[];
  /** 65536 bytes, read while the last sample's registers were current. */
  readonly memory: Uint8Array;
  /**
   * The CPU was stopped when the last sample was taken and was not resumed: either from the start
   * (one sample) or by a stop during sampling. The PC cannot then be judged as not moving.
   */
  readonly halted?: boolean;
  /** Values of the program's frame counter at the first and the last sample. */
  readonly frameCounter?: { readonly first: number; readonly last: number };
  readonly codeRange?: { readonly start: number; readonly end: number };
  /**
   * Segments of a built project (`c64_project build`). The PC is named by its segment, and without `codeRange` a PC
   * outside every segment counts as outside the code range.
   */
  readonly segments?: ReadonlyArray<{ readonly name: string; readonly start: number; readonly end: number }>;
  /** Stack bytes to scan for return addresses. */
  readonly stackDepth: number;
  readonly symbols?: AddressNames;
}

export interface SymbolisedAddress {
  readonly address: string;
  readonly symbol?: string;
  /** Name of the project segment that contains the address. */
  readonly segment?: string;
}

export interface CrashReport {
  readonly verdict: CrashVerdict;
  readonly pc: SymbolisedAddress;
  readonly opcodeAtPc: string;
  readonly port01: string;
  readonly vectors: Readonly<Record<"irq0314" | "brk0316" | "nmi0318" | "hardwareIrq" | "hardwareNmi" | "hardwareReset", SymbolisedAddress>>;
  readonly stack: ReadonlyArray<{ readonly returnAddress: string; readonly symbol?: string }>;
  readonly notes: string[];
}

/** Undocumented opcodes that halt the NMOS 6502 until reset. */
export const JAM_OPCODES: ReadonlySet<number> = new Set([0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2]);

/** The monitor commands that {@link readJam} needs; ViceClient has them. */
export interface JamMonitor {
  registersGet(memspace?: 0): Promise<ReadonlyArray<{ readonly id: number; readonly value: number }>>;
  memGet(start: number, end: number): Promise<Uint8Array>;
}

export interface Jam {
  readonly pc: number;
  readonly opcode: number;
}

/**
 * The JAM opcode at the PC of a stopped CPU, or undefined. VICE announces a JAM only when its resource JAMAction is 0; with
 * the default 1 the CPU stays at the opcode without an event. Call it inside one monitor operation, which holds the CPU, so
 * that the PC and the byte belong together.
 */
export async function readJam(monitor: JamMonitor, metadata: ReadonlyArray<{ readonly id: number; readonly name: string }>): Promise<Jam | undefined> {
  const id = metadata.find((register) => register.name.toUpperCase() === "PC")?.id;
  const pc = (await monitor.registersGet(0)).find((register) => register.id === id)?.value;
  return pc === undefined ? undefined : jamAt(monitor, pc);
}

/** The JAM opcode at `pc` as the CPU sees it, or undefined. */
export async function jamAt(monitor: Pick<JamMonitor, "memGet">, pc: number): Promise<Jam | undefined> {
  const opcode = (await monitor.memGet(pc, pc))[0];
  return opcode !== undefined && JAM_OPCODES.has(opcode) ? { pc, opcode } : undefined;
}

/** `JAM opcode $02 at loop+3 ($0812): the CPU is halted until a reset.` */
export function jamText(jam: Jam, symbols?: ReadonlyMap<number, string>): string {
  return `JAM opcode ${formatByte(jam.opcode)} at ${label(describe(jam.pc, symbols))}: the CPU is halted until a reset.`;
}

/** Where the KERNAL sends a BRK through its default vector $0316: a warm start that clears the screen and ends at READY. */
export const KERNAL_BRK_HANDLER = 0xfe66;
const KERNAL_BRK_CODE = [0x20, 0x15, 0xfd];

/**
 * Address of the BRK that led to `KERNAL_BRK_HANDLER`, for a CPU stopped there, or undefined when the program reached the
 * address in another way: by a jump, by RESTORE, or in RAM of its own below the ROM. The interrupt entry at $FF48 leaves Y,
 * X, A, the status with the B flag and the address after the BRK on the stack.
 */
export function brkOrigin(memory: Uint8Array, sp: number): number | undefined {
  if (!KERNAL_BRK_CODE.every((byte, index) => memory[KERNAL_BRK_HANDLER + index] === byte)) return undefined;
  const pulled = (offset: number) => memory[0x100 + ((sp + offset) & 0xff)]!;
  const origin = ((pulled(5) | (pulled(6) << 8)) - 2) & 0xffff;
  return (pulled(4) & 0x10) !== 0 && memory[origin] === 0x00 ? origin : undefined;
}

/** The KERNAL loop that waits for a key: the BASIC prompt, INPUT, or a program that returned. */
const isKeyWait = (address: number): boolean => address >= 0xe5cd && address <= 0xe5d6;
/** The bytes on the stack above the interrupted address: Y, X, A, and the returns of two calls inside the handler. */
const HANDLER_STACK_BYTES = 7;

/** Whether the CPU waits for a key, also when it is just in the interrupt of the KERNAL, which runs 50 or 60 times a second. */
export function waitsForKey(memory: Uint8Array, pc: number, sp: number): boolean {
  if (isKeyWait(pc)) return true;
  const inHandler = (pc >= 0xea31 && pc < 0xeb48) || (pc >= 0xff48 && pc <= 0xff58);
  if (!inHandler || memory[0xff48] !== 0x48 || memory[0xea31] !== 0x20) return false; // PHA and JSR of the ROM
  const at = (offset: number): number => memory[0x100 + ((sp + offset) & 0xff)]!;
  // The interrupt leaves the status with a clear B flag, then the address; before the first PHA it is on top.
  return Array.from({ length: HANDLER_STACK_BYTES + 1 }, (_, i) => i + 1)
    .some((offset) => (at(offset) & 0x10) === 0 && isKeyWait(at(offset + 1) | (at(offset + 2) << 8)));
}

const JSR = 0x20;
const STACK_LOW_LIMIT = 0x10;

export function formatWord(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
}

function formatByte(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** A label further below an address than this says nothing about it (for example a ROM address after a program label). */
const MAX_SYMBOL_OFFSET = 0x1000;

/** `label` or `label+offset` of the nearest label at or below the address. A constant names only its own address. */
export function nearestSymbol(address: number, symbols: AddressNames | undefined): string | undefined {
  let best = -1;
  for (const candidate of symbols?.keys() ?? []) {
    if (candidate <= address && candidate > best && (candidate === address || !symbols!.exactOnly?.has(candidate))) best = candidate;
  }
  if (best < 0 || address - best >= MAX_SYMBOL_OFFSET) return undefined;
  const name = symbols!.get(best)!;
  return best === address ? name : `${name}+${address - best}`;
}

function describe(address: number, symbols: ReadonlyMap<number, string> | undefined, segments?: CrashInput["segments"]): SymbolisedAddress {
  // What the CPU executes is no variable: a constant such as `lives = $02` is not the name of this place.
  const symbol = (symbols as AddressNames | undefined)?.exactOnly?.has(address) ? undefined : nearestSymbol(address, symbols);
  const segment = segments?.find((s) => address >= s.start && address <= s.end)?.name;
  return { address: formatWord(address), ...(symbol ? { symbol } : {}), ...(segment ? { segment } : {}) };
}

function label(entry: SymbolisedAddress): string {
  const text = entry.symbol ? `${entry.symbol} (${entry.address})` : entry.address;
  return entry.segment ? `${text} in segment ${entry.segment}` : text;
}

/**
 * Return addresses on the stack. JSR pushes the address of its own third byte, so a byte pair
 * counts only when a JSR opcode stands two bytes before the address it holds.
 */
export function returnAddresses(memory: Uint8Array, sp: number, depth: number): number[] {
  const found: number[] = [];
  const end = Math.min(0x1ff, 0x100 + sp + depth);
  for (let at = 0x101 + sp; at < end; at += 1) {
    const pushed = memory[at]! | (memory[at + 1]! << 8);
    if (memory[(pushed - 2) & 0xffff] === JSR) {
      found.push((pushed + 1) & 0xffff);
      at += 1;
    }
  }
  return found;
}

/** Report for a CPU stopped at `KERNAL_BRK_HANDLER`; the PC is the address of the BRK. Undefined when no BRK led there. */
export function diagnoseBrk(input: Omit<CrashInput, "samples" | "halted">, sp: number): CrashReport | undefined {
  const origin = brkOrigin(input.memory, sp);
  if (origin === undefined) return undefined;
  const report = diagnoseCrash({ ...input, samples: [{ pc: origin, sp: (sp + 6) & 0xff }], halted: true });
  return { ...report, verdict: "brk", notes: [`BRK at ${label(report.pc)}: the KERNAL cleared the screen and returned to BASIC.`] };
}

export function diagnoseCrash(input: CrashInput): CrashReport {
  const { samples, memory, symbols, codeRange, segments } = input;
  const last = samples[samples.length - 1]!;
  const word = (address: number) => memory[address]! | (memory[(address + 1) & 0xffff]! << 8);
  const opcode = memory[last.pc]!;
  const samePc = samples.every((sample) => sample.pc === last.pc);
  // BASIC and KERNAL ROM are code the program did not write; they count as known when banked in according to $01.
  const port01 = memory[0x01]!;
  const inRom = (pc: number) => (pc >= 0xa000 && pc <= 0xbfff && (port01 & 3) === 3) || (pc >= 0xe000 && (port01 & 2) !== 0);
  const hasSegments = segments !== undefined && segments.length > 0;
  const outside = (pc: number) => codeRange !== undefined
    ? pc < codeRange.start || pc > codeRange.end
    : hasSegments && !segments.some((s) => pc >= s.start && pc <= s.end) && !inRom(pc);
  const pc = describe(last.pc, symbols, segments);
  const returns = returnAddresses(memory, last.sp, input.stackDepth);
  const notes: string[] = [];
  if (input.halted) {
    notes.push(samples.length === 1
      ? "The CPU was already stopped and was not resumed: one sample was taken, so a PC that does not move cannot be detected."
      : `The CPU stopped during sampling (checkpoint, step or pause) and was not resumed: ${samples.length} samples were taken, and a PC that does not move cannot be detected.`);
  }
  const counting = input.frameCounter !== undefined && input.frameCounter.first !== input.frameCounter.last;

  let verdict: CrashVerdict = "running";
  if (JAM_OPCODES.has(opcode) && samePc) {
    verdict = "jam";
    notes.push(`JAM opcode ${formatByte(opcode)} at ${label(pc)}: the CPU is halted until a reset.`);
  } else if (samples.every((sample) => outside(sample.pc))) {
    verdict = "pc_outside_code";
    const caller = returns[0] === undefined ? undefined : describe((returns[0] - 3) & 0xffff, symbols, segments);
    notes.push(`PC at ${label(pc)}, outside the code range ${codeRange ? `${formatWord(codeRange.start)}-${formatWord(codeRange.end)}` : "(the project segments)"}${caller ? `, called from ${label(caller)}` : "; no return address was found on the stack"}.`);
    if (counting) {
      notes.push("The frame counter changed, so the program still runs. VICE takes the samples at frame boundaries, where a ROM routine or an interrupt handler outside the code range can be sampled every time.");
    }
  } else if (last.sp < STACK_LOW_LIMIT) {
    verdict = "stack_low";
    notes.push(`SP is ${formatByte(last.sp)}: the stack is close to overflowing.`);
  } else if (samePc && !input.halted && samples.length > 1 && counting) {
    notes.push(`Every sample had the PC at ${label(pc)}, but the frame counter changed, so the program is running. VICE takes the samples at frame boundaries, where a wait loop can show the same PC.`);
  } else if (samePc && !input.halted && samples.length > 1) {
    verdict = "stuck_pc";
    const [line] = disassemble(memory.subarray(last.pc, Math.min(last.pc + 3, 0x10000)), last.pc, 1, symbols);
    if (line) notes.push(`The PC did not move: ${`${line.mnemonic} ${line.operandLabel ?? line.operand}`.trim()} at ${label(pc)}.`);
    notes.push("VICE takes the samples at frame boundaries; pass frameCounter to tell a frame wait loop from a hang.");
  } else if (outside(last.pc)) {
    notes.push(`The PC of the last sample, ${label(pc)}, is outside the code range, but not every sample is: this can be an interrupt or a ROM call.`);
  }

  return {
    verdict,
    pc,
    opcodeAtPc: formatByte(opcode),
    port01: formatByte(memory[0x01]!),
    vectors: {
      irq0314: describe(word(0x0314), symbols),
      brk0316: describe(word(0x0316), symbols),
      nmi0318: describe(word(0x0318), symbols),
      hardwareIrq: describe(word(0xfffe), symbols),
      hardwareNmi: describe(word(0xfffa), symbols),
      hardwareReset: describe(word(0xfffc), symbols),
    },
    stack: returns.map((address) => {
      const symbol = nearestSymbol(address, symbols);
      return { returnAddress: formatWord(address), ...(symbol ? { symbol } : {}) };
    }),
    notes,
  };
}

/** Size of the `crash_record` block, version 1 (roadmap section 3.1). */
export const CRASH_RECORD_SIZE = 16;
const CRASH_RECORD_MAGIC = [0xc6, 0x52] as const;
const CRASH_REASONS = ["none", "BRK", "NMI", "watchdog"] as const;

export interface CrashRecord {
  readonly reason: number;
  readonly reasonName: string;
  readonly a: number;
  readonly x: number;
  readonly y: number;
  readonly sp: number;
  /** Processor status register. */
  readonly p: number;
  /** For BRK the address of the BRK opcode; for NMI and the watchdog the interrupted address. */
  readonly pc: number;
  /** Value of `$01` when the record was written. */
  readonly port01: number;
  /** Value of `th_frame` when the record was written. */
  readonly frame: number;
}

/**
 * Decodes the 16-byte block: magic `$C6 $52`, reason, A, X, Y, SP, P, PC low, PC high, `$01`,
 * frame low, frame high, three reserved bytes. Returns undefined when the magic is missing, which is
 * the case for memory the program never wrote (and for a block that a power cycle cleared).
 */
export function decodeCrashRecord(bytes: Uint8Array): CrashRecord | undefined {
  if (bytes.length < CRASH_RECORD_SIZE || bytes[0] !== CRASH_RECORD_MAGIC[0] || bytes[1] !== CRASH_RECORD_MAGIC[1]) return undefined;
  const reason = bytes[2]!;
  return {
    reason,
    reasonName: CRASH_REASONS[reason] ?? `unknown (${reason})`,
    a: bytes[3]!, x: bytes[4]!, y: bytes[5]!, sp: bytes[6]!, p: bytes[7]!,
    pc: bytes[8]! | (bytes[9]! << 8),
    port01: bytes[10]!,
    frame: bytes[11]! | (bytes[12]! << 8),
  };
}

export interface RecordedCrashInput {
  readonly record: CrashRecord;
  /** 65536 bytes read while the machine was paused (the I/O area may be zero). */
  readonly memory: Uint8Array;
  readonly codeRange?: { readonly start: number; readonly end: number };
  readonly segments?: CrashInput["segments"];
  readonly stackDepth: number;
  readonly symbols?: ReadonlyMap<number, string>;
}

/**
 * Report for a crash that the program recorded itself. The hardware has no register read, so the PC
 * and SP come from the record. The verdict is the one of `diagnoseCrash` for that single halted
 * sample (JAM, PC outside the code range, low stack), or `recorded_crash` when none of these applies.
 */
export function diagnoseRecordedCrash(input: RecordedCrashInput): CrashReport {
  const { record, symbols } = input;
  const report = diagnoseCrash({
    samples: [{ pc: record.pc, sp: record.sp }],
    memory: input.memory,
    halted: true,
    ...(input.codeRange ? { codeRange: input.codeRange } : {}),
    ...(input.segments ? { segments: input.segments } : {}),
    stackDepth: input.stackDepth,
    ...(symbols ? { symbols } : {}),
  });
  const notes = report.notes.filter((note) => !note.startsWith("The CPU was already stopped"));
  notes.unshift(`Crash record: ${record.reasonName} at ${label(report.pc)}, frame ${record.frame}.`);
  return { ...report, verdict: report.verdict === "running" ? "recorded_crash" : report.verdict, port01: formatByte(record.port01), notes };
}
