/**
 * Decodes the VICE CPU history (oldest first) into executed instructions with their effective
 * address, access, value and cycles, and follows calls and interrupts through it.
 *
 * What the history holds: registers before the instruction, opcode and operand, start cycle. All
 * other fields are derived. An address or value that the history does not determine stays undefined.
 */
import { OPCODES_BY_BYTE, OPCODE_CYCLES, OpcodeAddressingMode as Mode, opcodeAccess, opcodeSize } from "../tools/translation/opcodeInventory.js";
import { nearestSymbol } from "../testing/crashDiagnosis.js";
import type { AddressNames } from "../tools/translation/symbolRegistry.js";
import type { ViceCpuHistoryEntry } from "../vice/viceClient.js";

export type Access = "load" | "store" | "rmw";
export type FrameKind = "main" | "jsr" | "irq" | "nmi" | "brk";

export interface Executed {
  readonly pc: number;
  readonly op: number;
  readonly mnemonic: string;
  readonly mode: string;
  readonly size: number;
  /** Operand value as written: byte, word or, for branches, the target. */
  readonly operand: number;
  readonly a: number;
  readonly x: number;
  readonly y: number;
  readonly sp: number;
  readonly p: number;
  readonly cycle: number;
  /** Cycles up to the next instruction, without the 7 cycles of an interrupt entry. Undefined for the last one. */
  cycles?: number;
  /** Cycles beyond the instruction's own time: the VIC-II held the bus (bad line or sprites). */
  stolen?: number;
  readonly access?: Access;
  ea?: number;
  /** Byte that was stored or loaded. */
  value?: number;
  /** The CPU port ($01) that the instruction ran with, when the history shows it. */
  port?: number;
  /** Index into `Flow.frames` of the call or interrupt the instruction ran in. */
  frame: number;
}

export interface CallFrame {
  readonly kind: FrameKind;
  /** First instruction (index into `steps`); -1 for the frame that was active when the history starts. */
  readonly entry: number;
  /** Last instruction, when the frame ended inside the history. */
  exit?: number;
  readonly target: number;
  /** Address of the JSR, or of the interrupted instruction. */
  readonly from: number;
  readonly parent: number;
  /** Stack pointer that the first instruction sees. */
  readonly sp: number;
}

/** An RTS or RTI that did not return to its caller. */
export interface OddReturn {
  readonly at: number;
  readonly target: number;
  /** Instructions that wrote the two address bytes, when they are in the history. */
  readonly writers: readonly number[];
}

export interface Flow {
  readonly steps: Executed[];
  readonly frames: CallFrame[];
  readonly oddReturns: OddReturn[];
  /** Index of the instruction that wrote each stack byte that is still in use ($0100-$01FF by low byte). */
  readonly stackWriters: ReadonlyArray<number | undefined>;
  /** The CPU port at the end: which ROMs are switched on. */
  readonly port: number;
}

const BRANCHES: Readonly<Record<number, readonly [mask: number, set: boolean]>> = {
  0x10: [0x80, false], 0x30: [0x80, true], 0x50: [0x40, false], 0x70: [0x40, true],
  0x90: [0x01, false], 0xb0: [0x01, true], 0xd0: [0x02, false], 0xf0: [0x02, true],
};
export const JSR = 0x20;
export const RTS = 0x60;
export const RTI = 0x40;
const BRK = 0x00;
const PUSHES = new Set([0x48, 0x08]);
const PULLS = new Set([0x68, 0x28]);
export const TXS = 0x9a;

export function isBranch(op: number): boolean {
  return BRANCHES[op] !== undefined;
}

export function branchTaken(step: Executed): boolean {
  const branch = BRANCHES[step.op];
  return branch !== undefined && ((step.p & branch[0]) !== 0) === branch[1];
}

function storedValue(step: Pick<Executed, "mnemonic" | "a" | "x" | "y">): number | undefined {
  switch (step.mnemonic) {
    case "STA": return step.a;
    case "STX": return step.x;
    case "STY": return step.y;
    case "SAX": return step.a & step.x;
    default: return undefined;
  }
}

/** The register that a load leaves its byte in, read from the next instruction. */
function loadedValue(step: Executed, next: Executed | undefined): number | undefined {
  if (!next) return undefined;
  switch (step.mnemonic) {
    case "LDA": case "LAX": return next.a;
    case "LDX": return next.x;
    case "LDY": return next.y;
    default: return undefined;
  }
}

/** Stack pointer after the instruction, before a possible interrupt entry. */
function spAfter(step: Executed): number {
  const { op, sp } = step;
  if (op === JSR) return (sp - 2) & 0xff;
  if (op === RTS) return (sp + 2) & 0xff;
  if (op === RTI) return (sp + 3) & 0xff;
  if (op === BRK) return (sp - 3) & 0xff;
  if (PUSHES.has(op)) return (sp - 1) & 0xff;
  if (PULLS.has(op)) return (sp + 1) & 0xff;
  if (op === TXS) return step.x;
  return sp;
}

/** Where the instruction goes when no interrupt follows; undefined when the history does not say. */
function successor(step: Executed): number | undefined {
  if (step.op === RTS || step.op === RTI || step.op === BRK || step.mode === Mode.Ind) return undefined;
  if (step.op === JSR || step.op === 0x4c) return step.operand;
  if (isBranch(step.op) && branchTaken(step)) return step.operand;
  return (step.pc + step.size) & 0xffff;
}

function decode(entry: ViceCpuHistoryEntry): Executed {
  const op = entry.bytes[0] ?? 0;
  const info = OPCODES_BY_BYTE[op]!;
  const size = opcodeSize(info.mode);
  const low = entry.bytes[1] ?? 0;
  const word = low | ((entry.bytes[2] ?? 0) << 8);
  const operand = info.mode === Mode.Rel
    ? (entry.pc + 2 + (low << 24 >> 24)) & 0xffff
    : size === 3 ? word : size === 2 ? low : 0;
  const { a, x, y, sp } = entry;
  let ea: number | undefined;
  switch (info.mode) {
    case Mode.Zp: ea = operand; break;
    case Mode.ZpX: ea = (operand + x) & 0xff; break;
    case Mode.ZpY: ea = (operand + y) & 0xff; break;
    case Mode.Abs: ea = operand; break;
    case Mode.AbsX: ea = (operand + x) & 0xffff; break;
    case Mode.AbsY: ea = (operand + y) & 0xffff; break;
    default: break;
  }
  const memoryMode = ea !== undefined || info.mode === Mode.IndX || info.mode === Mode.IndY;
  const kind = opcodeAccess(info);
  const access: Access | undefined = !memoryMode || op === JSR || op === 0x4c ? undefined : kind === "other" ? "load" : kind;
  return {
    pc: entry.pc, op, mnemonic: info.mnemonic, mode: info.mode, size, operand, a, x, y, sp, p: entry.flags, cycle: Number(entry.cycle),
    ...(access ? { access, ...(ea !== undefined ? { ea } : {}) } : {}), frame: 0,
  };
}

/** The instruction in memory, with registers of 0: only its opcode, operand and size mean something. */
export function decodeAt(memory: Uint8Array, address: number): Executed {
  const at = (offset: number) => memory[(address + offset) & 0xffff] ?? 0;
  return decode({ pc: address, a: 0, x: 0, y: 0, sp: 0, flags: 0, cycle: 0n, bytes: [at(0), at(1), at(2)] });
}

/** Own cycles of an instruction: table value, page crossing and taken branch included. */
function ownCycles(step: Executed): number {
  const timing = OPCODE_CYCLES[step.op]!;
  if (timing.branch) {
    if (!branchTaken(step)) return timing.base;
    return timing.base + (((step.pc + 2) ^ step.operand) & 0xff00 ? 2 : 1);
  }
  if (!timing.pageCross || step.ea === undefined) return timing.base;
  const index = step.mode === Mode.AbsX ? step.x : step.y;
  return timing.base + (((step.ea - index) ^ step.ea) & 0xff00 ? 1 : 0);
}

const COUNTS: Readonly<Record<string, number>> = { INC: 1, ISC: 1, DEC: -1, DCP: -1 };

/** RAM with every value of the CPU port. */
const alwaysRam = (address: number) => address < 0xa000 || (address >= 0xc000 && address < 0xd000);

/** Whether the CPU sees RAM at `address` with this CPU port, and not a ROM or the chips. */
export function seesRam(address: number, port: number): boolean {
  if (alwaysRam(address)) return true;
  if (address < 0xc000) return (port & 3) !== 3;
  return address < 0xe000 ? (port & 3) === 0 : (port & 2) === 0;
}

/** Whether the CPU sees the chips at $D000-$DFFF. */
export const seesChips = (port: number) => (port & 4) !== 0 && (port & 3) !== 0;

/** The bytes that an instruction and an interrupt after it push, from the top down; a value that the history does not show is undefined. */
function pushed(step: Executed, next: Executed | undefined): Array<{ readonly address: number; readonly value?: number }> {
  const back = step.pc + 2;
  const values: Array<number | undefined> = step.op === JSR ? [(back >> 8) & 0xff, back & 0xff]
    : step.op === BRK ? [(back >> 8) & 0xff, back & 0xff, step.p | 0x30]
      : step.op === 0x48 ? [step.a] : step.op === 0x08 ? [step.p | 0x30] : [];
  const bytes = values.map((value, index) => ({ address: 0x100 | ((step.sp - index) & 0xff), ...(value === undefined ? {} : { value }) }));
  const after = spAfter(step);
  // An interrupt pushes three bytes, and another one that follows at once three more.
  const more = next ? (after - next.sp) & 0xff : 0;
  for (let index = 0; more <= 6 && index < more; index += 1) bytes.push({ address: 0x100 | ((after - index) & 0xff) });
  return bytes;
}

/**
 * Follows memory through the history: `at(address)` is the byte that the CPU would read before the current instruction,
 * and only when that is proved: by a store, a push or a load in the history, by the memory at the start when nothing was
 * stored since, or by the memory at the end when nothing is stored any more. A store to an address that is not known can
 * have changed any byte, except that it is taken not to hit the zero page: pointers would otherwise never be known.
 */
class MemoryTrack {
  private readonly known = new Map<number, { readonly value: number | undefined; readonly index: number }>();
  private readonly lastWrite = new Map<number, number>();
  /** The last store to an unknown address in the whole history, and the last one so far. */
  private lastUnknown = -1;
  private unknownSoFar = -1;

  constructor(private readonly final: Uint8Array | undefined, private readonly initial: Uint8Array | undefined, steps: readonly Executed[], addresses: ReadonlyArray<number | undefined>, pushes: ReadonlyArray<ReturnType<typeof pushed>>) {
    const counted = new Map<number, number | undefined>();
    steps.forEach((step, index) => {
      if (step.access && step.access !== "load") {
        const ea = addresses[index];
        if (ea === undefined) this.lastUnknown = index;
        else {
          this.lastWrite.set(ea, index);
          const change = COUNTS[step.mnemonic];
          const sum = counted.has(ea) ? counted.get(ea) : 0;
          counted.set(ea, change === undefined || sum === undefined ? undefined : sum + change);
        }
      }
      for (const { address } of pushes[index]!) {
        this.lastWrite.set(address, index);
        counted.set(address, undefined);
      }
    });
    // A byte that is only counted up and down had this value before the first instruction.
    if (final && !initial) for (const [address, sum] of counted) {
      if (sum !== undefined && address > 1 && alwaysRam(address) && (address < 0x100 || this.lastUnknown < 0)) this.known.set(address, { value: (final[address]! - sum) & 0xff, index: -1 });
    }
  }

  /** The CPU port before the current instruction. */
  port(index: number): number | undefined {
    return this.at(1, index);
  }

  at(address: number, index: number): number | undefined {
    const stored = this.known.get(address);
    const steady = address < 0x100 || (stored?.index ?? -1) >= this.unknownSoFar;
    if (!alwaysRam(address)) {
      // RAM under a ROM or a chip: which of them the CPU reads depends on the port now, and what a picture of the memory shows on the port then.
      const port = this.port(index);
      if (port === undefined || !seesRam(address, port)) return undefined;
      if (stored) return steady ? stored.value : undefined;
      if (this.initial) return steady && seesRam(address, this.initial[1]!) ? this.initial[address] : undefined;
      if (!this.final || !seesRam(address, this.final[1]!)) return undefined;
    } else {
      if (stored && steady) return stored.value;
      if (this.initial && !stored) return steady ? this.initial[address] : undefined;
    }
    return (this.lastWrite.get(address) ?? -1) < index && (address < 0x100 || this.lastUnknown < index) ? this.final?.[address] : undefined;
  }

  set(address: number, value: number | undefined, index: number): void {
    // Bit 4 of the port is an input that reads as 1, and bits 6 and 7 do not exist.
    this.known.set(address, { value: address === 1 && value !== undefined ? (value & 0x3f) | 0x10 : value, index });
  }

  /** A store whose address is not known. */
  setAnywhere(index: number): void {
    this.unknownSoFar = index;
  }
}

/** Where the interrupted program goes on: the target of the RTI that leaves the interrupt whose handler begins at `first`. */
function resumedAt(steps: readonly Executed[], first: number): number | undefined {
  const { sp } = steps[first]!;
  for (let index = first; index < steps.length - 1; index += 1) {
    // After the RTI another interrupt can follow at once; the program goes on after the last one.
    if (steps[index]!.op === RTI && steps[index]!.sp === sp && steps[index + 1]!.sp === ((sp + 3) & 0xff)) return steps[index + 1]!.pc;
  }
  return undefined;
}

/**
 * `memory` is the 64 KB the CPU sees after the last instruction, `initial` the same before the first one, when it is
 * known. They resolve pointers and values and are optional. `vector` is the NMI vector when `memory` is not given.
 */
export function analyzeFlow(entries: readonly ViceCpuHistoryEntry[], memory?: Uint8Array, initial?: Uint8Array, vector?: number): Flow {
  const steps = entries.map(decode);
  resolveMemory(steps, memory, initial);
  const flow = follow(steps, memory, vector);
  if (flow.openReturns.length === 0) return flow;
  // The history starts inside of handlers whose entry it does not show. The first RTI leaves the innermost one.
  const begun = flow.openReturns.map((index, inner): CallFrame => {
    const { pc, sp } = steps[index]!;
    const same = flow.frames.find((frame) => frame.exit !== undefined && (frame.kind === "irq" || frame.kind === "nmi" || frame.kind === "brk") && steps[frame.exit]!.pc === pc);
    const kind = same?.kind ?? (steps.slice(inner ? flow.openReturns[inner - 1]! + 1 : 0, index).some((step) => step.ea === 0xdd0d && step.access === "load") ? "nmi" : "irq");
    return { kind, entry: -1, target: handlerVector(kind, memory) ?? same?.target ?? steps[0]!.pc, from: steps[index + 1]!.pc, parent: 0, sp };
  });
  return follow(steps, memory, vector, begun.reverse());
}

/** The handler that the vector names: behind the KERNAL's entry while its ROM is switched on. */
function handlerVector(kind: FrameKind, memory: Uint8Array | undefined): number | undefined {
  if (!memory || kind === "brk") return undefined;
  const address = (memory[1]! & 2) !== 0 ? (kind === "nmi" ? 0x0318 : 0x0314) : (kind === "nmi" ? 0xfffa : 0xfffe);
  return memory[address]! | (memory[address + 1]! << 8);
}

/** `begun` are the interrupts in progress before the first instruction, the outermost first. `openReturns` are RTIs that leave one that is not among them. */
function follow(steps: Executed[], memory: Uint8Array | undefined, vector: number | undefined, begun: readonly CallFrame[] = []): Flow & { readonly openReturns: number[] } {
  const frames: CallFrame[] = [{ kind: "main", entry: -1, target: steps[0]?.pc ?? 0, from: -1, parent: -1, sp: 0x1ff }];
  begun.forEach((frame, index) => frames.push({ ...frame, parent: index }));
  const openReturns: number[] = [];
  const oddReturns: OddReturn[] = [];
  const stackWriters: Array<number | undefined> = new Array(256).fill(undefined);
  const nmiVector = memory ? memory[0xfffa]! | (memory[0xfffb]! << 8) : vector;
  // Two vectors with the same target, in cleared RAM for example: an interrupt that I allowed is taken as an IRQ.
  const sameVector = memory !== undefined && nmiVector === (memory[0xfffe]! | (memory[0xffff]! << 8));
  let current = begun.length;
  const enter = (kind: FrameKind, entry: number, target: number, from: number, sp: number) => {
    frames.push({ kind, entry, target, from, parent: current, sp });
    current = frames.length - 1;
  };
  // A program with a second stack puts the first pointer back later. Until then the calls and interrupts of the first stack go on.
  const switches: Array<{ readonly back: number; readonly current: number }> = [];
  const pointers = new Map<number, number[]>();
  steps.forEach((step, index) => {
    if (step.op !== TXS || step.x === step.sp) return;
    const known = pointers.get(step.x);
    if (known) known.push(index);
    else pointers.set(step.x, [index]);
  });
  const backAt = (sp: number, index: number) => {
    const back = pointers.get(sp)?.find((later) => later > index);
    const outer = switches[switches.length - 1];
    return back === undefined || (outer && back > outer.back) ? undefined : back;
  };
  const inInterrupt = () => {
    for (let index = current; index > 0; index = frames[index]!.parent) if (frames[index]!.kind !== "jsr") return true;
    return false;
  };
  /** A handler has set the stack pointer and not put it back. It has left the interrupt when it allows interrupts again. */
  let leaving = false;
  const base = () => switches[switches.length - 1]?.current ?? 0;
  /** Ends frames whose return address is no longer on the stack. */
  const unwind = (sp: number, index: number) => {
    while (current > base()) {
      const frame = frames[current]!;
      if (sp < frame.sp + (frame.kind === "jsr" ? 2 : 3)) break;
      frame.exit = index;
      current = frame.parent;
    }
  };

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (leaving && (step.p & 4) === 0) {
      leaving = false;
      for (; current > base(); current = frames[current]!.parent) frames[current]!.exit = index - 1;
    }
    step.frame = current;
    const next = steps[index + 1];
    const after = spAfter(step);
    if (step.op === JSR || step.op === BRK || PUSHES.has(step.op)) {
      for (let at = step.sp; at !== after; at = (at - 1) & 0xff) stackWriters[at] = index;
    }
    if (!next) {
      if (after > step.sp) for (let at = step.sp + 1; at <= after; at += 1) stackWriters[at] = undefined;
      break;
    }

    // An interrupt pushes three more bytes than the instruction accounts for, and sets I.
    const interrupted = next.sp === ((after - 3) & 0xff) && (next.p & 0x04) !== 0 && next.pc !== successor(step);
    const target = interrupted ? resumedAt(steps, index + 1) : next.pc;
    if (step.op === RTS || step.op === RTI) {
      const width = step.op === RTS ? 2 : 3;
      const frame = frames[current]!;
      // Nobody in the history pushed what this RTI takes, and it leaves the stack higher than the RTI before did.
      if (step.op === RTI && current === 0 && [1, 2, 3].every((offset) => stackWriters[(step.sp + offset) & 0xff] === undefined)
        && openReturns.every((open) => steps[open]!.sp + 3 <= step.sp)) openReturns.push(index);
      const matches = current > 0 && (step.op === RTS) === (frame.kind === "jsr") && frame.sp === step.sp;
      const expected = matches && (step.op === RTI || target === undefined || target === ((frame.from + 3) & 0xffff));
      const writers = [stackWriters[(step.sp + width) & 0xff], stackWriters[(step.sp + width - 1) & 0xff]].filter((w): w is number => w !== undefined);
      if (!expected && step.op === RTS && target !== undefined && writers.some((w) => steps[w]!.op !== JSR)) {
        oddReturns.push({ at: index, target, writers: [...new Set(writers)] });
      }
      // A return proves on which stack its frame began. A history that begins on the second stack made the first one look like the second.
      while (expected && switches.length > 0 && current <= base()) switches.pop();
    }
    if (after > step.sp) for (let at = step.sp + 1; at <= after; at += 1) stackWriters[at] = undefined;
    if (step.op === TXS && after !== step.sp) {
      const back = backAt(step.sp, index);
      if (switches[switches.length - 1]?.back === index) {
        for (; current > base(); current = frames[current]!.parent) frames[current]!.exit = index;
        switches.pop();
      } else if (back !== undefined) switches.push({ back, current });
      else if (inInterrupt()) leaving = true;
      else unwind(after, index);
    } else unwind(after, index);
    if (step.op === JSR && !interrupted) enter("jsr", index + 1, next.pc, step.pc, next.sp);
    else if (step.op === JSR) enter("jsr", index + 1, step.operand, step.pc, after);
    else if (step.op === BRK && !interrupted) enter("brk", index + 1, next.pc, step.pc, next.sp);
    if (interrupted) {
      for (let at = after; at !== next.sp; at = (at - 1) & 0xff) stackWriters[at] = index;
      enter(next.pc === nmiVector && !(sameVector && (step.p & 4) === 0) ? "nmi" : "irq", index + 1, next.pc, successor(step) ?? step.pc, next.sp);
    }
    const elapsed = next.cycle - step.cycle - (interrupted ? 7 : 0);
    step.cycles = elapsed;
    step.stolen = Math.max(0, elapsed - ownCycles(step));
  }
  return { steps, frames, oddReturns, stackWriters, port: memory?.[1] ?? 0x37, openReturns };
}

/** The address of an indirect access, and which stores hit which bytes, depend on each other: repeated until nothing changes. */
function resolveMemory(steps: Executed[], memory: Uint8Array | undefined, initial: Uint8Array | undefined): void {
  const direct = steps.map((step) => step.ea);
  const pushes = steps.map((step, index) => pushed(step, steps[index + 1]));
  const indirect = steps.some((step) => step.access !== undefined && step.access !== "load" && step.ea === undefined);
  // The first pass takes the indirect stores to hit no pointer.
  let addresses: ReadonlyArray<number | undefined> = steps.map((step, index) => direct[index] ?? (step.access && step.access !== "load" ? -1 : undefined));
  for (let pass = 0; pass < 6; pass += 1) {
    const track = new MemoryTrack(memory, initial, steps, addresses, pushes);
    steps.forEach((step, index) => {
      step.ea = direct[index];
      step.value = undefined;
      resolveStep(track, step, index, steps[index + 1]);
      for (const { address, value } of pushes[index]!) track.set(address, value, index);
    });
    const found = steps.map((step) => step.ea);
    const settled = !indirect || steps.every((step, index) => step.access === undefined || step.access === "load" || found[index] === addresses[index]);
    addresses = found;
    if (settled) return;
  }
  steps.forEach((step, index) => { if (direct[index] === undefined) { step.ea = undefined; step.value = undefined; } });
}

function resolveStep(track: MemoryTrack, step: Executed, index: number, next: Executed | undefined): void {
  const port = track.port(index);
  if (port !== undefined) step.port = port;
  if (!step.access) return;
  if (step.ea === undefined) {
    const zero = step.mode === Mode.IndX ? (step.operand + step.x) & 0xff : step.operand;
    const low = track.at(zero, index);
    const high = track.at((zero + 1) & 0xff, index);
    if (low !== undefined && high !== undefined) step.ea = ((low | (high << 8)) + (step.mode === Mode.IndY ? step.y : 0)) & 0xffff;
  }
  const { ea } = step;
  if (ea === undefined) {
    if (step.access === "load") step.value = loadedValue(step, next);
    else {
      step.value = step.access === "store" ? storedValue(step) : undefined;
      track.setAnywhere(index);
    }
    return;
  }
  // The chips at $D000 read back differently, and so does a ROM.
  const ram = alwaysRam(ea) || (port !== undefined && seesRam(ea, port));
  if (step.access === "load") {
    step.value = loadedValue(step, next);
    if (step.value !== undefined && ram && ea > 1) track.set(ea, step.value, index);
    return;
  }
  const before = track.at(ea, index);
  const change = COUNTS[step.mnemonic];
  step.value = step.access === "store" ? storedValue(step) : before === undefined || change === undefined ? undefined : (before + change) & 0xff;
  // Where the chips are, or can be, the byte in the RAM below them stays as it was.
  if (ea < 0xd000 || ea >= 0xe000 || (port !== undefined && !seesChips(port))) track.set(ea, step.value, index);
  else if (port === undefined) track.set(ea, undefined, index);
}

export const hex2 = (value: number) => value.toString(16).toUpperCase().padStart(2, "0");
export const hex4 = (value: number) => value.toString(16).toUpperCase().padStart(4, "0");

/** Registers a C64 programmer knows by name. */
const HARDWARE: ReadonlyMap<number, string> = new Map([
  [0x0000, "port DDR"], [0x0001, "port"], [0xd010, "sprite X MSB"], [0xd011, "VIC control 1"], [0xd012, "raster"], [0xd015, "sprite enable"],
  [0xd016, "VIC control 2"], [0xd017, "sprite Y expand"], [0xd018, "VIC memory"], [0xd019, "VIC IRQ flags"], [0xd01a, "VIC IRQ mask"],
  [0xd01b, "sprite priority"], [0xd01c, "sprite multicolour"], [0xd01d, "sprite X expand"], [0xd01e, "sprite-sprite hit"], [0xd01f, "sprite-data hit"],
  [0xd020, "border"], [0xd021, "background"], [0xd418, "SID volume"], [0xdc00, "CIA1 port A"], [0xdc01, "CIA1 port B"], [0xdc0d, "CIA1 ICR"],
  [0xdc0e, "CIA1 CRA"], [0xdc0f, "CIA1 CRB"], [0xdd00, "CIA2 port A"], [0xdd0d, "CIA2 ICR"], [0xdd0e, "CIA2 CRA"], [0xdd0f, "CIA2 CRB"],
  [0x0314, "IRQ vector"], [0x0315, "IRQ vector+1"], [0x0316, "BRK vector"], [0x0318, "NMI vector"], [0xea31, "KERNAL IRQ"], [0xea81, "KERNAL IRQ exit"],
  [0xff48, "KERNAL IRQ entry"], [0xfe66, "KERNAL BRK"], [0xfe43, "KERNAL NMI entry"], [0xfffe, "hardware IRQ vector"],
]);

export function hardwareName(address: number): string | undefined {
  return HARDWARE.get(address);
}

/** The nearest label; for chips and ROM only a label on the address itself, because a program label below says nothing there. */
export function symbolAt(address: number, symbols: ReadonlyMap<number, string>): string | undefined {
  const system = address < 2 || (address >= 0xd000 && address < 0xe000) || HARDWARE.has(address);
  if (system) return symbols.get(address);
  const near = nearestSymbol(address, symbols);
  const offset = near && !symbols.has(address) ? Number(near.slice(near.lastIndexOf("+") + 1)) : 0;
  // Nor does a zero page label name the pages above it.
  return offset >= 1024 || (address > 0xff && address - offset <= 0xff) ? undefined : near;
}

/** `label+n ($C010)`, `$D012 raster` or `$C010`. */
export function place(address: number, symbols: ReadonlyMap<number, string>): string {
  const symbol = symbolAt(address, symbols);
  if (symbol) return `${symbol} ($${hex4(address)})`;
  const hardware = HARDWARE.get(address);
  return `$${hex4(address)}${hardware ? ` ${hardware}` : ""}`;
}

/** The place of an instruction. A constant such as `lives = $02` names a variable or a number, and no code. */
export function codePlace(address: number, symbols: AddressNames): string {
  return place(address, symbols.exactOnly?.has(address) ? NO_NAMES : symbols);
}
const NO_NAMES: ReadonlyMap<number, string> = new Map();

/** Short name: the label when there is one, otherwise the hex address. */
export function shortPlace(address: number, symbols: ReadonlyMap<number, string>): string {
  return symbolAt(address, symbols) ?? `$${hex4(address)}`;
}

/** A label on the operand or just below it: `jump+2` is a patched operand, a distant label says nothing. */
function operandName(address: number, symbols: ReadonlyMap<number, string>): string | undefined {
  const exact = symbols.get(address);
  if (exact || address < 2 || (address >= 0xd000 && address < 0xe000)) return exact;
  const near = symbolAt(address, symbols);
  return near && Number(near.slice(near.lastIndexOf("+") + 1)) <= 8 ? near : undefined;
}

function operandText(step: Pick<Executed, "mode" | "operand" | "size">, symbols: ReadonlyMap<number, string>): string {
  const digits = step.size === 3 || step.mode === Mode.Rel ? 4 : 2;
  const name = step.mode === Mode.Imm ? undefined : operandName(step.operand, symbols);
  const base = name ?? `$${step.operand.toString(16).toUpperCase().padStart(digits, "0")}`;
  switch (step.mode) {
    case Mode.Imp: return "";
    case Mode.Acc: return "A";
    case Mode.Imm: return `#${base}`;
    case Mode.ZpX: case Mode.AbsX: return `${base},X`;
    case Mode.ZpY: case Mode.AbsY: return `${base},Y`;
    case Mode.ZpS: return `${base},S`;
    case Mode.Ind: return `(${base})`;
    case Mode.IndX: return `(${base},X)`;
    case Mode.IndY: return `(${base}),Y`;
    default: return base;
  }
}

/** The instruction as an assembler listing shows it: `STA buf,X`. */
export function instructionText(step: Pick<Executed, "mnemonic" | "mode" | "operand" | "size">, symbols: ReadonlyMap<number, string>): string {
  return `${step.mnemonic} ${operandText(step, symbols)}`.trim();
}

/** Text of the instruction at `address` in a memory image that starts at `base`. */
export function instructionAt(bytes: Uint8Array, address: number, base: number, symbols: ReadonlyMap<number, string>): { text: string; size: number } {
  const at = (offset: number) => bytes[address - base + offset] ?? 0;
  const step = decode({ pc: address, a: 0, x: 0, y: 0, sp: 0, flags: 0, cycle: 0n, bytes: [at(0), at(1), at(2)] });
  return { text: instructionText(step, symbols), size: step.size };
}

/** What the instruction did to memory: `lives ($C03D)=$00`. Empty for one without a memory access. */
export function effectText(step: Executed, symbols: ReadonlyMap<number, string>): string {
  if (!step.access) return "";
  if (step.ea === undefined) return "address unknown";
  const value = step.value === undefined ? "" : `=$${hex2(step.value)}`;
  return `${step.access === "load" ? "from" : "to"} ${place(step.ea, symbols)}${value}`;
}

/** True when the operand alone does not show the address: indexed and indirect modes. */
export function isIndexed(step: Executed): boolean {
  return step.access !== undefined && step.mode !== Mode.Abs && step.mode !== Mode.Zp;
}

const FLAG_NAMES = "NV-BDIZC";

/** `nv-bdIzc`: capital letters are set flags. */
export function flagsText(p: number): string {
  return [...FLAG_NAMES].map((name, index) => (name === "-" ? "" : (p >> (7 - index)) & 1 ? name : name.toLowerCase())).join("");
}

export function registerText(r: { a: number; x: number; y: number; sp: number; p: number }): string {
  return `A=${hex2(r.a)} X=${hex2(r.x)} Y=${hex2(r.y)} SP=${hex2(r.sp)} ${flagsText(r.p)}`;
}
