/**
 * Follows a whole run of a program through the CPU history of VICE, instruction by instruction, with typed arrays, so that
 * hundreds of frames take less than a second. The history holds the registers before each instruction and its start cycle.
 * Together with the memory at the start this gives every store with its value and its cycle, and from the cycle the place
 * of the raster beam. So the facts below hold for every frame and are not samples.
 *
 * The replay only records; the other files of this directory say what stands out.
 */
import { OPCODES_BY_BYTE, OpcodeAddressingMode as Mode, opcodeAccess, opcodeSize } from "../../tools/translation/opcodeInventory.js";
import type { ViceRegisterMetadata } from "../../vice/viceClient.js";
import type { VideoTiming } from "../../debugger/timeline.js";
import { cyclesPerFrame } from "../../debugger/timeline.js";
import { screenLayoutFromRegisters } from "../../device.js";
import { screenCodesToAscii } from "../../petscii.js";
import { ScreenWatch } from "./screen.js";
import { Standstill } from "./standstill.js";
import type { BusyLog } from "./busyLog.js";

export interface ReplayStart {
  /** 64 KB of RAM without ROM and chips, at the first instruction. */
  readonly ram: Uint8Array;
  /** What the CPU sees with $01 = $37: BASIC and KERNAL. */
  readonly rom: Uint8Array;
  /** The chips at $D000-$DFFF. */
  readonly io: Uint8Array;
  readonly timing: VideoTiming;
  /** The beam at the first instruction. */
  readonly line: number;
  readonly cycle: number;
  /** The program as it was loaded: first address and the one behind the last. */
  readonly image?: { readonly start: number; readonly end: number };
}

/** Writes to the VIC and the SID, in growing typed arrays: a run has up to some 100,000 of them. */
export class WriteLog {
  count = 0;
  /** More writes than the log holds; the later ones are missing. */
  full = false;
  cycle = new Float64Array(4096);
  register = new Uint8Array(4096);
  value = new Uint8Array(4096);
  old = new Uint8Array(4096);
  pc = new Uint16Array(4096);
  /** Start cycle of the interrupt that the store runs in, or -1 for the main program. */
  interrupt = new Float64Array(4096);
  /** 1 for a store of the ROM. The address alone does not tell: a program can switch the ROM off and lie there. */
  system = new Uint8Array(4096);

  constructor(private readonly limit: number) {}

  add(cycle: number, register: number, value: number, old: number, pc: number, interrupt: number, system: boolean): void {
    if (this.count >= this.limit) { this.full = true; return; }
    if (this.count === this.cycle.length) this.grow();
    const index = this.count;
    this.count += 1;
    this.cycle[index] = cycle;
    this.register[index] = register;
    this.value[index] = value;
    this.old[index] = old;
    this.pc[index] = pc;
    this.interrupt[index] = interrupt;
    this.system[index] = system ? 1 : 0;
  }

  private grow(): void {
    const larger = <T extends Float64Array | Uint8Array | Uint16Array>(from: T): T => {
      const to = new (from.constructor as new (length: number) => T)(from.length * 2);
      to.set(from as never);
      return to;
    };
    this.cycle = larger(this.cycle);
    this.register = larger(this.register);
    this.value = larger(this.value);
    this.old = larger(this.old);
    this.pc = larger(this.pc);
    this.interrupt = larger(this.interrupt);
    this.system = larger(this.system);
  }
}

/** One interrupt handler, by the first instruction that is the program's own (or the KERNAL's, when it has none). */
export interface HandlerRecord {
  readonly pc: number;
  /** It is the one of the KERNAL alone. */
  readonly system: boolean;
  readonly starts: number[];
  /** When the handler gave the CPU back, by start; missing for one that is still at work. */
  readonly ends: number[];
  cycles: number;
  longest: number;
  longestAt: number;
}

/** A loop in which the main program waits, for the raster, a flag or an interrupt. */
export interface WaitRecord {
  readonly start: number;
  /** The last byte; a loop inside another one with the same start belongs to it. */
  end: number;
  /** Cycle at which the main program came to the loop the last time. */
  since: number;
  /** Cycles at which the main program left the loop, when it had come there, and its stack pointer. */
  readonly left: number[];
  readonly came: number[];
  readonly sp: number[];
  /** Cycles at which the main program came back within the raster line in which it had left, so that it did not wait. */
  readonly again: number[];
}

export interface WorkUnit {
  /** Cycle at which the main program left a wait, and the time until it came to the next one, interrupts included. */
  readonly from: number;
  readonly cycles: number;
  /** Cycles by address, without the interrupts. */
  readonly places: ReadonlyMap<number, number>;
}

/** An indexed or indirect store that hit an instruction, which was executed again afterwards. */
export interface StrayStore {
  readonly pc: number;
  readonly address: number;
  readonly value: number;
  readonly cycle: number;
  /** The first address of the loop that it belongs to. */
  readonly run: { readonly lowest: number };
}

/** A zero page address that the program stored and read again, and that the ROM changed in between. */
export interface SharedByte { readonly address: number; readonly stored: number; readonly changed: number; readonly loaded: number; readonly cycle: number }

/** What one frame left behind, for the motion of sprites and of the fine scroll. */
export interface FrameRecord {
  /** Cycles that were neither spent in a wait loop nor idle. */
  readonly busy: number;
  readonly x: Uint16Array;
  readonly y: Uint8Array;
  readonly enabled: number;
  /** Sprites whose Y position changed more than once: a multiplexer shows several objects with them. */
  readonly reused: number;
  readonly d016: number;
  /** Highest stack pointer of the frame: it falls from frame to frame when something stays on the stack. */
  readonly sp: number;
}

/** A sprite that was moved sideways while the beam was drawing it. */
export interface TornSprite { readonly sprite: number; readonly pc: number; readonly system: boolean; readonly cycle: number; readonly line: number; readonly from: number; readonly to: number }

export interface RunEnd {
  /** `reset`: the CPU came to the start of the KERNAL, from the instruction at `pc`. */
  readonly kind: "brk" | "jam" | "reset";
  readonly pc: number;
  readonly cycle: number;
  /** The program's own interrupt handler that served the BRK like an interrupt, and went on behind it. */
  readonly handler?: number;
}

/** A BRK that went to the program's own handler, while that is at work. `tested`: the handler has looked at the B flag. */
interface OwnBrk { readonly pc: number; readonly cycle: number; readonly handler: number; readonly status: number; tested: boolean }

/** Neighbouring addresses that one indexed store wrote one after the other: a loop over a buffer or a piece of code. */
interface StoreRun { last: number; cycle: number; lowest: number }

const NONE = 0, LOAD = 1, STORE = 2, RMW = 3;
const M_NONE = 0, M_ZP = 1, M_ZPX = 2, M_ZPY = 3, M_ABS = 4, M_ABSX = 5, M_ABSY = 6, M_INDX = 7, M_INDY = 8;
const MODE_CODE: Readonly<Record<string, number>> = {
  [Mode.Zp]: M_ZP, [Mode.ZpX]: M_ZPX, [Mode.ZpY]: M_ZPY, [Mode.Abs]: M_ABS, [Mode.AbsX]: M_ABSX, [Mode.AbsY]: M_ABSY, [Mode.IndX]: M_INDX, [Mode.IndY]: M_INDY,
};
export const RTI = 0x40;
export const TXS = 0x9a;
const JSR = 0x20, RTS = 0x60, BRK = 0x00, JMP = 0x4c, PHA = 0x48, PHP = 0x08;

const SIZE = Uint8Array.from(OPCODES_BY_BYTE, (entry) => opcodeSize(entry.mode));
const MODE = Uint8Array.from(OPCODES_BY_BYTE, (entry) => (entry.opcode === JSR || entry.opcode === JMP ? M_NONE : MODE_CODE[entry.mode] ?? M_NONE));
const ACCESS = Uint8Array.from(OPCODES_BY_BYTE, (entry, opcode) => {
  if (MODE[opcode] === M_NONE) return NONE;
  const kind = opcodeAccess(entry);
  return kind === "store" ? STORE : kind === "rmw" ? RMW : LOAD;
});
const JAM = Uint8Array.from(OPCODES_BY_BYTE, (entry) => (entry.mnemonic === "JAM" ? 1 : 0));
const RELATIVE = Uint8Array.from(OPCODES_BY_BYTE, (entry) => (entry.mode === Mode.Rel ? 1 : 0));
const MNEMONIC = OPCODES_BY_BYTE.map((entry) => entry.mnemonic);
/** Stack pointer after the instruction minus the one before; TXS is special. */
export const STACK = new Int8Array(256);
STACK[JSR] = -2; STACK[RTS] = 2; STACK[RTI] = 3; STACK[BRK] = -3; STACK[PHA] = -1; STACK[PHP] = -1; STACK[0x68] = 1; STACK[0x28] = 1;

/** One instruction, with the stack pointer before and behind it. */
export interface Executed { readonly op: number; readonly p1: number; readonly p2: number; readonly x: number; readonly y: number; readonly sp: number; readonly after: number }

/** Whether an instruction of an interrupt handler tells a BRK from an interrupt: it reads the status at the address `status` of the stack. */
export function tellsBrk({ op, p1, p2, x, y, after }: Executed, status: number): boolean {
  const mode = MODE[op]!;
  const absolute = p1 | (p2 << 8);
  const read = op === 0x68 || op === 0x28 ? 0x100 | after : ACCESS[op] !== LOAD ? -1 : mode === M_ABSX ? absolute + x : mode === M_ABSY ? absolute + y : mode === M_ABS ? absolute : -1;
  return read === status;
}

/**
 * Whether a handler sets the stack pointer to another stack, as one that switches between tasks. Back into its own frame it
 * goes after a second interrupt, which gives a stable raster.
 */
export const changesStack = ({ op, sp, after }: Pick<Executed, "op" | "sp" | "after">, status: number): boolean => op === TXS && !(after > sp && after < status - 0x100);

/** Instructions that a loop can hold and still only wait. */
const PASSIVE = new Set(["LDA", "LDX", "LDY", "CMP", "CPX", "CPY", "BIT", "AND", "ORA", "EOR", "NOP", "LSR", "ASL", "BCC", "BCS", "BEQ", "BNE", "BMI", "BPL", "BVC", "BVS", "JMP"]);
/** KERNAL calls that read the keyboard: a loop around them waits for a key. */
const KEY_CALLS = new Set([0xffe4, 0xff9f, 0xf13e, 0xea87]);
const LONGEST_WAIT = 24;
const LONG_UNITS = 200;
/** One instruction takes at most some 60 cycles, with an interrupt and the cycles that the VIC takes. */
const LONGEST_INSTRUCTION = 100;
/** SCNKEY of the KERNAL. */
export const KEY_SCAN = 0xea87;
/** The routines of the KERNAL for the serial bus, up to the delay of a millisecond. */
const SERIAL_BUS = 0xed09;
const SERIAL_BUS_END = 0xeebb;
/** The keys that wait in the buffer of the KERNAL. */
export const KEY_COUNT = 0xc6;
const MASK_COLOURS = 0x0f;

/**
 * Zero page through which programs and the ROM talk to each other: BASIC's calculator and text pointer, status and
 * messages, the clock, the end of a LOAD, the file, the keyboard and the cursor. A change there is a result.
 */
const TALK = new Uint8Array(256);
for (const [from, to] of [[0x00, 0x01], [0x03, 0x2a], [0x2b, 0x72], [0x73, 0x8f], [0x90, 0x91], [0x98, 0x9a], [0x9d, 0x9d], [0xa0, 0xa2], [0xac, 0xaf], [0xb7, 0xbc], [0xc1, 0xc6], [0xc7, 0xcf], [0xd0, 0xd0], [0xd3, 0xd8]] as const) TALK.fill(1, from, to + 1);

const VIC_LOG = 400_000;
const SID_LOG = 400_000;
const FRAME_RECORDS = 20_000;

/** The reset routine of the KERNAL. */
const RESET = 0xfce2;
/** Where BASIC waits for a line in direct mode: the calls at $A483 and $A562 have not returned. */
const DIRECT_MODE = [0x64, 0xa5, 0x85, 0xa4] as const;
export function waitsForLine(memory: Uint8Array, sp: number): boolean {
  for (let address = 0x101 + sp; address <= 0x1fc; address += 1) if (DIRECT_MODE.every((byte, index) => memory[address + index] === byte)) return true;
  return false;
}
/** An interrupt that is older than this, in frames, does not come back: what runs in it is the main program. */
const NO_INTERRUPT = 25;
/** After so many frames without a wait the main program may be in a loop that has no end. */
const ALONE = 3;

/** Whether `pc` is BASIC or KERNAL code: the same rule as isSystemCode of the debugger, without a call for each instruction. */
export const inSystem = (pc: number, port: number) =>
  (pc >= 0xe000 && (port & 2) !== 0) || (pc >= 0xa000 && pc < 0xc000 && (port & 3) === 3) || (pc >= 0x73 && pc < 0x8b) || (pc >= 0x54 && pc < 0x57);

const isClock = (address: number) => address === 0xd011 || address === 0xd012 || address === 0xd019 || ((address & 0xfe00) === 0xdc00 && ((address & 0xff) === 0x0d || ((address & 0xff) >= 4 && (address & 0xff) <= 7)));

export class Replay {
  readonly ram: Uint8Array;
  readonly io: Uint8Array;
  readonly timing: VideoTiming;
  readonly frameCycles: number;
  readonly vic = new WriteLog(VIC_LOG);
  readonly sid = new WriteLog(SID_LOG);
  /** Bit 0: an opcode was executed here, bit 1: an operand byte of an executed instruction. */
  readonly executed = new Uint8Array(0x10000);
  readonly handlers = new Map<number, HandlerRecord>();
  readonly waits = new Map<number, WaitRecord>();
  readonly strays = new Map<number, StrayStore>();
  readonly frames: FrameRecord[] = [];
  readonly torn: TornSprite[] = [];
  readonly shared = new Map<number, SharedByte>();
  /** $F5 and $F6 between a store and a read of the program, while the KERNAL looked for a key: with a key down it changes them. */
  readonly keyed = new Map<number, { readonly address: number; readonly stored: number; readonly loaded: number }>();
  readonly screen: ScreenWatch;
  /** Work of the main program between two waits: the longest one, and those that fill a frame, the first ones of them. */
  worst: WorkUnit | undefined;
  readonly long: WorkUnit[] = [];
  end: RunEnd | undefined;
  /** When the program had come back to the BASIC prompt, and its last own instruction; an interrupt handler of its own may go on. */
  returned: { readonly cycle: number; readonly from: number } | undefined;
  /** The search for a loop without an end, while the main program waits for nothing. */
  standstill: Standstill | undefined;
  /** When the main program executed each of its instructions last. */
  readonly lastRun = new Float64Array(0x10000).fill(Number.NEGATIVE_INFINITY);
  /** Memory that an interrupt has changed. */
  readonly byInterrupt = new Uint8Array(0x10000);
  /** The store that wrote each byte last, plus 1, and the memory as it was at the start. */
  readonly writer = new Uint32Array(0x10000);
  readonly initial: Uint8Array;
  /** The last instructions of the program itself, in a ring. */
  private readonly path = new Uint16Array(32);
  private steps = 0;
  /** The stack pointer went over the end of its page by a push, in a program that never sets it: when, and from where. */
  overflow: { readonly pc: number; readonly cycle: number } | undefined;
  private setsStack = false;
  /** So many of the interrupts in progress never came back. */
  private base = 0;
  /** The instructions without the waiting, for a diagnosis. */
  busy: BusyLog | undefined;
  /** The last finished instruction belonged to a wait that goes on. */
  private waited = false;
  /** Instructions replayed, and those of them whose address had not been executed before the current call of `feed`. */
  instructions = 0;
  fresh = 0;
  /** The history had a gap: some instructions were not seen. */
  gap = false;
  /** Called after each complete frame with its number, counted from 0 at the first instruction. */
  onFrame: ((frame: number) => void) | undefined;

  /** Cycle of the first instruction, and of the top of its frame. */
  first = Number.NaN;
  private top = 0;
  /** Start cycle of the last instruction, which is replayed when its successor is known. */
  last = Number.NaN;
  private nextFrame = 0;
  private frame = 0;
  private readonly rom: Uint8Array;
  private readonly beam: number;

  /** Frames in which the KERNAL talked to a drive or a printer. */
  readonly serial = new Set<number>();
  /** The program reads the oscillator or the envelope of voice 3: for random numbers, and not to be heard. */
  readsVoice3 = false;
  /** How often the program read something that shows the time: the beam, a timer or the clock of the KERNAL. */
  clockReads = 0;
  /** The main program is outside the memory that was loaded, since this instruction. `unknown`: nothing ever wrote where it went. */
  left: { readonly pc: number; readonly to: number; readonly cycle: number; readonly unknown: boolean } | undefined;
  private readonly runs = new Map<number, StoreRun>();
  private brk: OwnBrk | undefined;

  private pending = false;
  private asked = false;
  private pc = 0; private op = 0; private p1 = 0; private p2 = 0; private a = 0; private x = 0; private y = 0; private sp = 0; private flags = 0;

  /** Interrupts in progress: stack pointer that the handler sees, start cycle, the handler's record once it is known. */
  private readonly inside: Array<{ sp: number; start: number; kernal: number; record?: HandlerRecord; turn?: number }> = [];
  /** Per backward jump: 1 = not a wait loop, else the start of the loop + 2. */
  private readonly loops = new Int32Array(0x10000);
  /** An interrupt set the stack pointer to another stack. */
  private switches = false;
  /** The main program is back at its wait within a raster line. */
  private soon = false;
  private waitStart = -1; private waitEnd = -1; private waitsForKey = false;
  private wait: WaitRecord | undefined;
  private unitFrom = Number.NaN;
  private readonly spent = new Uint32Array(0x10000);
  private touched: number[] = [];
  private idle = 0;
  private readonly yChanges = new Uint8Array(8);
  /** Bytes of instructions that a stray store has changed, until one of them is executed. */
  private readonly marked = new Map<number, StrayStore>();
  private readonly strayCount = new Map<number, number>();
  readonly image: { readonly start: number; readonly end: number } | undefined;
  private spTop = 0;
  /** By zero page address: the program's last store there, and the ROM's store after it; address of the instruction + 1. */
  private readonly owner = new Uint32Array(256);
  private readonly spoiled = new Uint32Array(256);
  private scans = 0;
  /** How often the keyboard was read, by the KERNAL or at $DC01. */
  keyScans = 0;

  constructor(start: ReplayStart) {
    this.ram = Uint8Array.from(start.ram);
    this.initial = start.ram;
    this.io = Uint8Array.from(start.io);
    this.rom = start.rom;
    this.timing = start.timing;
    this.frameCycles = cyclesPerFrame(start.timing);
    this.image = start.image;
    this.screen = new ScreenWatch(this.ram, this.io, start.timing.cyclesPerLine, this.frameCycles);
    this.beam = start.line * start.timing.cyclesPerLine + start.cycle;
  }

  /** Bits 0 to 2 of the CPU port as the memory logic sees them: an input reads as 1. */
  get port(): number { return (this.ram[1]! | ~this.ram[0]!) & 7; }

  frameOf(cycle: number): number { return Math.floor((cycle - this.top) / this.frameCycles); }
  lineOf(cycle: number): number { return Math.floor(this.position(cycle) / this.timing.cyclesPerLine); }
  /** Cycle within the raster line, from 0. */
  cycleOf(cycle: number): number { return this.position(cycle) % this.timing.cyclesPerLine; }
  private position(cycle: number): number { const at = (cycle - this.top) % this.frameCycles; return at < 0 ? at + this.frameCycles : at; }
  /** The address of the last instruction, or where the main program goes on when that is in an interrupt. */
  get at(): number {
    const first = this.inside[this.base];
    return first ? this.ram[0x100 | ((first.sp + 2) & 0xff)]! | (this.ram[0x100 | ((first.sp + 3) & 0xff)]! << 8) : this.pc;
  }
  /** The interrupt handler in which the program stays since then, if so. */
  get stays(): { readonly pc: number; readonly cycle: number } | undefined {
    const last = this.inside[this.base - 1];
    return last && { pc: last.record?.pc ?? last.kernal, cycle: last.start };
  }
  /** The last instructions of the program, the latest first. */
  *recent(): Generator<number> { for (let index = this.steps - 1; index >= Math.max(0, this.steps - this.path.length); index -= 1) yield this.path[index % this.path.length]!; }
  /** Interrupts are disabled. */
  get masked(): boolean { return (this.flags & 4) !== 0; }
  /** Frames that are complete. */
  get completed(): number { return this.frame; }
  /** Cycles from `last` to the start of frame `frame`. */
  until(frame: number): number { return this.top + frame * this.frameCycles - this.last; }

  /** The 64 KB as the CPU sees them now. */
  view(): Uint8Array {
    const memory = Uint8Array.from(this.ram);
    const { port } = this;
    if ((port & 3) === 3) memory.set(this.rom.subarray(0xa000, 0xc000), 0xa000);
    if (port & 2) memory.set(this.rom.subarray(0xe000, 0x10000), 0xe000);
    if (port & 4 && port & 3) memory.set(this.io, 0xd000);
    return memory;
  }

  get registers() { return { pc: this.pc, a: this.a, x: this.x, y: this.y, sp: this.sp, p: this.flags, port: this.ram[1]! }; }

  /** The program has looked for a key since it took the last one, and there is none. */
  get asksForKey(): boolean { return this.asked && this.ram[KEY_COUNT] === 0; }

  screenText(): string {
    return screenTextOf(this.ram, this.io[0x18]!, this.io[0xd00]!);
  }

  /** Whether the answer to CPU History Get goes on where the replay is; if not, it has too few entries. */
  follows(frame: Buffer, metadata: readonly ViceRegisterMetadata[]): boolean {
    if (Number.isNaN(this.last) || frame.readUInt32LE(12) === 0) return true;
    return cycleAt(frame, 16 + itemLayout(frame, 16, metadata).cycle) - this.last <= LONGEST_INSTRUCTION;
  }

  /** Memory that was changed from outside, while the machine stood still. */
  poke(address: number, bytes: readonly number[]): void {
    this.ram.set(bytes, address);
    if (address <= KEY_COUNT && address + bytes.length > KEY_COUNT) this.asked = false;
  }

  /**
   * Replays the answer to CPU History Get. It may begin with instructions that are known already. Returns the number of new
   * ones. The items of VICE 3.10 have one size, which is checked.
   */
  feed(frame: Buffer, metadata: readonly ViceRegisterMetadata[]): number {
    this.fresh = 0;
    const count = frame.readUInt32LE(12);
    if (count === 0) return 0;
    const base = 16;
    const stride = frame[base]! + 1;
    if (frame.length < base + count * stride) throw new Error("The CPU history of VICE is truncated or has items of different sizes.");
    const at = itemLayout(frame, base, metadata);
    // The first item that is new: cycles rise from item to item.
    let low = 0;
    if (!Number.isNaN(this.last)) {
      let high = count;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (cycleAt(frame, base + middle * stride + at.cycle) <= this.last) low = middle + 1; else high = middle;
      }
      if (low === 0 && cycleAt(frame, base + at.cycle) - this.last > LONGEST_INSTRUCTION) this.gap = true;
    }
    const { busy } = this;
    for (let index = low; index < count && !this.end; index += 1) {
      const item = base + index * stride;
      if (frame[item] !== stride - 1) throw new Error("The CPU history of VICE has items of different sizes.");
      const bytes = item + at.cycle + 9;
      // The step shows what the instruction before it did, which may have been in the last answer.
      const before = this.pc;
      const known = this.pending;
      this.step(
        frame[item + at.pc]! | (frame[item + at.pc + 1]! << 8), frame[item + at.a]!, frame[item + at.x]!, frame[item + at.y]!, frame[item + at.sp]!, frame[item + at.flags]!,
        cycleAt(frame, item + at.cycle), frame[bytes]!, frame[bytes + 1]!, frame[bytes + 2]!,
      );
      if (busy && known) busy.finished(this.waited, before === this.waitStart);
      busy?.add(frame, item, stride);
    }
    busy?.keep();
    return count - low;
  }

  /** The next instruction: its registers show what the one before did. */
  step(pc: number, a: number, x: number, y: number, sp: number, flags: number, cycle: number, op: number, p1: number, p2: number): void {
    if (this.pending) this.finish(pc, sp, flags, cycle);
    else {
      this.first = cycle;
      this.top = cycle - this.beam;
      this.frame = 0;
      this.nextFrame = this.top + this.frameCycles;
      this.screen.startFrame(this.top);
    }
    if (sp > this.spTop) this.spTop = sp;
    this.pending = true;
    this.instructions += 1;
    this.last = cycle;
    this.pc = pc; this.a = a; this.x = x; this.y = y; this.sp = sp; this.flags = flags; this.op = op; this.p1 = p1; this.p2 = p2;
    if (this.executed[pc] === 0 || (this.executed[pc]! & 1) === 0) this.fresh += 1;
    this.executed[pc]! |= 1;
    if (JAM[op]) this.end = { kind: "jam", pc, cycle };
    if (this.marked.size > 0) this.checkMarked(pc, op);
  }

  private checkMarked(pc: number, op: number): void {
    for (let offset = 0; offset < SIZE[op]!; offset += 1) {
      const store = this.marked.get(pc + offset);
      if (!store) continue;
      this.marked.delete(pc + offset);
      // A loop that writes only there copies code on purpose.
      if (this.executed[store.run.lowest] !== 0) continue;
      if (!this.strays.has(store.pc)) this.strays.set(store.pc, store);
    }
  }

  /**
   * Whether the main program only goes round in a wait that it has gone round before: then time passes and nothing else
   * happens. A game spends most of its instructions there.
   */
  private onlyWaited(nextPc: number, nextSp: number, nextCycle: number): boolean {
    const { pc, p1, op } = this;
    if (pc < this.waitStart || pc > this.waitEnd || (pc >= 0xa000 && inSystem(pc, this.port)) || nextPc < this.waitStart || nextPc > this.waitEnd || nextSp !== this.sp) return false;
    if (nextCycle >= this.nextFrame || nextCycle > this.screen.next || this.standstill || this.brk || this.waitsForKey || this.inside.length !== this.base) return false;
    const mode = MODE[op]!;
    // A key, a byte that the ROM has changed and the keyboard are looked at each time; the clock is counted.
    if (mode === M_ZP && (p1 === KEY_COUNT || this.spoiled[p1] !== 0 || this.scans !== 0)) return false;
    if (mode === M_ABS && (this.p2 === 0 || this.p2 === 0xdc)) return false;
    if (mode === M_ABS ? isClock(p1 | (this.p2 << 8)) : mode === M_ZP && p1 >= 0xa0 && p1 <= 0xa2) this.clockReads += 1;
    this.path[this.steps++ % this.path.length] = pc;
    this.lastRun[pc] = this.last;
    this.idle += nextCycle - this.last;
    return true;
  }

  private finish(nextPc: number, nextSp: number, nextFlags: number, nextCycle: number): void {
    this.waited = this.onlyWaited(nextPc, nextSp, nextCycle);
    if (this.waited) return;
    const { op, pc, sp, ram } = this;
    const size = SIZE[op]!;
    if (size > 1) this.executed[pc + 1]! |= 2;
    if (size > 2) this.executed[pc + 2]! |= 2;
    const after = op === TXS ? this.x : (sp + STACK[op]!) & 0xff;
    const pushedMore = (after - nextSp) & 0xff;
    const interrupted = (pushedMore === 3 || pushedMore === 6) && (nextFlags & 4) !== 0;
    const elapsed = nextCycle - this.last;
    const { port } = this;
    const system = inSystem(pc, port);
    const main = this.inside.length === this.base;
    if (!system) {
      this.path[this.steps++ % this.path.length] = pc;
      if (main) this.lastRun[pc] = this.last;
    }
    if (main) this.standstill?.next(pc, this.a, this.x, this.y, sp, this.flags, this.last, system);
    if (nextPc === RESET && inSystem(nextPc, port) && pc !== RESET) { this.end = { kind: "reset", pc, cycle: this.last }; return; }
    if (op === TXS && !system && this.x < 0xf0) this.setsStack = true;
    if (STACK[op]! < 0 && after > sp && !this.setsStack && !system) this.overflow ??= { pc, cycle: this.last };

    // Pushes.
    if (op === JSR) { ram[0x100 | sp] = (pc + 2) >> 8; ram[0x100 | ((sp - 1) & 0xff)] = (pc + 2) & 0xff; }
    else if (op === PHA) ram[0x100 | sp] = this.a;
    else if (op === PHP) ram[0x100 | sp] = this.flags | 0x30;
    else if (op === BRK) this.executedBrk(nextPc);
    if (this.brk && op !== BRK) this.servesBrk(this.brk, op, after);

    if (pc >= SERIAL_BUS && pc < SERIAL_BUS_END && system) this.serial.add(this.frame);
    if (pc === KEY_SCAN && system) this.scans |= (this.owner[0xf5] ? 1 : 0) | (this.owner[0xf6] ? 2 : 0);
    const kind = ACCESS[op]!;
    if (pc === KEY_SCAN || (this.p1 === 0x01 && this.p2 === 0xdc && MODE[op] === M_ABS && kind < STORE)) this.keyScans += 1;
    if (this.p1 === KEY_COUNT && (MODE[op] === M_ZP || (MODE[op] === M_ABS && this.p2 === 0))) this.asked = kind < STORE;
    if (kind >= STORE) this.write(kind, nextFlags, nextCycle - (interrupted ? 8 : 1), system, port);
    if (main && this.standstill && kind !== NONE && kind !== STORE) this.reads(this.standstill, port);
    if (!system) {
      const mode = MODE[op]!;
      if (kind === LOAD && this.p2 === 0xd4 && (this.p1 === 0x1b || this.p1 === 0x1c) && mode >= M_ABS && mode <= M_ABSY) this.readsVoice3 = true;
      if (kind === LOAD && (mode === M_ZP ? this.p1 >= 0xa0 && this.p1 <= 0xa2 : mode === M_ABS && isClock(this.p1 | (this.p2 << 8)))) this.clockReads += 1;
      if (mode === M_INDY) { this.readsShared(this.p1); this.readsShared((this.p1 + 1) & 0xff); }
      else if (kind === LOAD && mode === M_ZP) this.readsShared(this.p1);
    }
    while (nextCycle > this.screen.next) this.screen.read(this.frame);

    this.account(elapsed, nextPc, nextCycle, system, interrupted);
    if (this.image && !interrupted && main) this.crosses(this.image, nextPc);

    // Interrupts: left with RTI, or because the handler gave up its place on the stack.
    const { inside } = this;
    if (inside.length > 0) {
      if (op === TXS && inside.length > this.base && changesStack({ op, sp, after }, 0x101 + inside[this.base]!.sp)) this.switches = true;
      const top = inside[inside.length - 1]!;
      if ((op === RTI && sp === top.sp) || (after > top.sp + 2 && STACK[op]! >= 0)) {
        inside.pop();
        if (inside.length < this.base) this.comesTo(inside.length);
        const { record } = top;
        if (record && top.turn !== undefined) {
          const took = nextCycle - (interrupted ? 7 : 0) - top.start;
          record.cycles += took;
          record.ends[top.turn] = top.start + took;
          if (took > record.longest) { record.longest = took; record.longestAt = top.start; }
        }
      }
    }
    if (interrupted) {
      if (pushedMore === 3 && op !== RTI && op !== RTS) {
        // Where the program goes on, for a handler that looks at the stack.
        const back = op === JSR || op === JMP ? this.p1 | (this.p2 << 8) : (pc + size) & 0xffff;
        ram[0x100 | after] = back >> 8;
        ram[0x100 | ((after - 1) & 0xff)] = back & 0xff;
        ram[0x100 | ((after - 2) & 0xff)] = nextFlags & 0xef;
      }
      inside.push({ sp: nextSp, start: nextCycle - 7, kernal: nextPc });
      const { brk } = this;
      if (brk && brk.status < 0 && !brk.tested && brk.handler === nextPc) this.end = { kind: "brk", pc: brk.pc, cycle: brk.cycle, handler: nextPc };
    }

    if (nextCycle >= this.nextFrame) this.closeFrames(nextCycle);
  }

  /** The main program is another one from here on: an interrupt handler that never ended, or the program that it had stopped. */
  private comesTo(base: number): void {
    this.base = base;
    this.waitStart = this.waitEnd = -1;
    this.waitsForKey = false;
    this.unitFrom = Number.NaN;
    this.clearSpent();
  }

  /** What the present instruction reads, for the search for a loop without an end. */
  private reads(standstill: Standstill, port: number): void {
    const { p1, p2, x, y, ram } = this;
    const mode = MODE[this.op]!;
    const absolute = p1 | (p2 << 8);
    const zero = (address: number) => ram[address & 0xff]! | (ram[(address + 1) & 0xff]! << 8);
    const address = (mode === M_ZP ? p1 : mode === M_ZPX ? (p1 + x) & 0xff : mode === M_ZPY ? (p1 + y) & 0xff : mode === M_ABS ? absolute : mode === M_ABSX ? absolute + x
      : mode === M_ABSY ? absolute + y : mode === M_INDX ? zero(p1 + x) : zero(p1) + y) & 0xffff;
    if (address >= 0xd000 && address < 0xe000 && (port & 4) !== 0 && (port & 3) !== 0) {
      // Colours, positions and the like stay as they were written.
      if (address >= 0xd400 || (address & 0x3f) === 0x11 || (address & 0x3f) === 0x12 || (address & 0x3f) === 0x19 || (address & 0x3e) === 0x1e) standstill.spoil();
    } else standstill.reads.add(address);
  }

  /** Notes where the main program leaves the memory that was loaded; a return makes it forgotten. */
  private crosses({ start, end }: { readonly start: number; readonly end: number }, nextPc: number): void {
    if (nextPc >= start && nextPc < end) this.left = undefined;
    // A BRK leads into the KERNAL; the program did not choose that way.
    else if (this.op !== BRK && this.pc >= start && this.pc < end) this.left = { pc: this.pc, to: nextPc, cycle: this.last, unknown: !inSystem(nextPc, this.port) && this.writer[nextPc] === 0 };
  }

  private executedBrk(nextPc: number): void {
    // Without a handler of the program's own the KERNAL starts BASIC again.
    const { ram, sp, pc, last: cycle } = this;
    const own = (this.port & 2) === 0;
    if (own ? nextPc < 0x0200 || ram[nextPc] === 0 : (ram[0x0316]! | (ram[0x0317]! << 8)) === 0xfe66) this.end = { kind: "brk", pc, cycle };
    else if (own && !this.brk) this.brk = { pc, cycle, handler: nextPc, status: 0x100 | ((sp - 2) & 0xff), tested: false };
  }

  /**
   * Follows the program's handler of a BRK. One that reads the pushed status tells a BRK from an interrupt. One that does
   * not, and that hardware interrupts enter as well, was not made for a BRK: the program ran into it. One that switches
   * between tasks does so in an interrupt as well; one whose second interrupt finds the pointer lost does so only then.
   */
  private servesBrk(brk: OwnBrk, op: number, after: number): void {
    if (brk.status < 0) return;
    // It did not come back: a handler that starts the program again, for example.
    if (this.last - brk.cycle > 2 * this.frameCycles) { this.brk = undefined; return; }
    const { p1, p2, x, y } = this;
    const step = { op, p1, p2, x, y, sp: this.sp, after };
    const known = this.handlers.has(brk.handler);
    const lost = !brk.tested && known && !this.switches && changesStack(step, brk.status);
    if (tellsBrk(step, brk.status) || (!lost && changesStack(step, brk.status))) brk.tested = true;
    if (lost) this.end = { kind: "brk", pc: brk.pc, cycle: brk.cycle, handler: brk.handler };
    if (lost || op !== RTI || 0x101 + this.sp !== brk.status) return;
    if (brk.tested) this.brk = undefined;
    else if (known) this.end = { kind: "brk", pc: brk.pc, cycle: brk.cycle, handler: brk.handler };
    // Whether interrupts use the handler is seen later.
    else this.brk = { ...brk, status: -1 };
  }

  // ------------------------------------------------------------------------------------- memory

  private write(kind: number, nextFlags: number, cycle: number, system: boolean, port: number): void {
    const { op, p1, ram, x, y, a } = this;
    const mode = MODE[op]!;
    let ea = 0;
    let base = 0;
    switch (mode) {
      case M_ZP: ea = base = p1; break;
      case M_ZPX: base = p1; ea = (p1 + x) & 0xff; break;
      case M_ZPY: base = p1; ea = (p1 + y) & 0xff; break;
      case M_ABS: ea = base = p1 | (this.p2 << 8); break;
      case M_ABSX: base = p1 | (this.p2 << 8); ea = (base + x) & 0xffff; break;
      case M_ABSY: base = p1 | (this.p2 << 8); ea = (base + y) & 0xffff; break;
      case M_INDX: { const zero = (p1 + x) & 0xff; ea = base = ram[zero]! | (ram[(zero + 1) & 0xff]! << 8); break; }
      default: base = ram[p1]! | (ram[(p1 + 1) & 0xff]! << 8); ea = (base + y) & 0xffff;
    }
    const chips = ea >= 0xd000 && ea < 0xe000 && (port & 4) !== 0 && (port & 3) !== 0;
    const before = chips ? this.io[ea - 0xd000]! : ram[ea]!;
    let value: number;
    if (kind === STORE) {
      const name = MNEMONIC[op]!;
      value = name === "STA" ? a : name === "STX" ? x : name === "STY" ? y : name === "SAX" ? a & x : name === "SHY" ? y & ((base >> 8) + 1) : name === "SHX" ? x & ((base >> 8) + 1) : a & x & ((base >> 8) + 1);
    } else value = this.modified(before, nextFlags);
    if (chips) {
      if (this.standstill && this.inside.length === this.base && value !== before) this.standstill.spoil();
      this.chip(ea - 0xd000, value, cycle, system);
      return;
    }
    if (value !== before) {
      if (this.inside.length > this.base) {
        this.byInterrupt[ea] = 1;
        if (this.standstill?.reads.has(ea)) this.standstill.spoil();
      } else if (this.standstill) {
        if (ea < 0x200) this.standstill.changed(ea, value - before); else this.standstill.spoil();
      }
    }
    if (!system && ea >= 0x200) {
      const run = mode === M_ABS ? undefined : this.runOf(ea, cycle);
      if (value !== before && this.executed[ea] !== 0) this.hitsCode(mode, base, ea, value, cycle, run);
    }
    if (ea < 0x100) this.zeroPage(ea, kind, value !== before, system);
    else if (ea >= this.screen.base && ea < this.screen.base + 1000) this.screen.write(ea, before, value, cycle, this.frame, system ? -1 : this.pc);
    ram[ea] = value;
    this.writer[ea] = this.pc + 1;
  }

  private zeroPage(address: number, kind: number, changed: boolean, system: boolean): void {
    if (system) {
      if (changed && this.owner[address] !== 0) this.spoiled[address] = this.pc + 1;
      return;
    }
    if (kind === RMW) this.readsShared(address);
    this.owner[address] = this.pc + 1;
    this.spoiled[address] = 0;
    if (address === 0xf5 || address === 0xf6) this.scans &= ~(address - 0xf4);
  }

  private readsShared(address: number): void {
    if (this.scans !== 0 && (address === 0xf5 || address === 0xf6) && (this.scans & (address - 0xf4)) !== 0 && !this.keyed.has(address)) {
      this.keyed.set(address, { address, stored: this.owner[address]! - 1, loaded: this.pc });
    }
    const changed = this.spoiled[address]!;
    if (changed === 0 || TALK[address] !== 0) return;
    this.spoiled[address] = 0;
    if (!this.shared.has(address)) this.shared.set(address, { address, stored: this.owner[address]! - 1, changed: changed - 1, loaded: this.pc, cycle: this.last });
  }

  private modified(before: number, nextFlags: number): number {
    const carry = this.flags & 1;
    switch (MNEMONIC[this.op]!) {
      case "INC": case "ISC": return (before + 1) & 0xff;
      case "DEC": case "DCP": return (before - 1) & 0xff;
      case "ASL": case "SLO": return (before << 1) & 0xff;
      case "ROL": case "RLA": return ((before << 1) | carry) & 0xff;
      case "LSR": case "SRE": return before >> 1;
      case "ROR": case "RRA": return (before >> 1) | (carry << 7);
      default: return nextFlags & 0; // no other instruction reads and writes a byte
    }
  }

  /**
   * An index or a pointer that begins in data and ends in code. A store with a fixed address, or with a base that lies in
   * the code itself, is self-modifying code; an instruction that replaces many bytes copies another piece of code there.
   * A loop that counts down to 1 has its base one byte before the code, so what counts at the end is where it has written.
   */
  private hitsCode(mode: number, base: number, ea: number, value: number, cycle: number, run: StoreRun | undefined): void {
    const { pc, executed } = this;
    if (!run || (mode !== M_ABSX && mode !== M_ABSY && mode !== M_INDY) || executed[base] !== 0 || (mode !== M_INDY && this.insideCode(base))) return;
    if (mode === M_INDY && (executed[ea]! & 1) === 0) return;
    const count = (this.strayCount.get(pc) ?? 0) + 1;
    this.strayCount.set(pc, count);
    if (count > 32) {
      for (const [address, store] of this.marked) if (store.pc === pc) this.marked.delete(address);
      return;
    }
    if (!this.marked.has(ea)) this.marked.set(ea, { pc, address: ea, value, cycle, run });
  }

  /** Whether the byte before is executed code that goes on here; data can begin behind an RTS or a JMP. */
  private insideCode(address: number): boolean {
    const { executed, ram } = this;
    if (address < 3 || executed[address - 1] === 0) return false;
    if ((executed[address - 1]! & 1) !== 0) return ram[address - 1] !== RTS && ram[address - 1] !== RTI;
    return (executed[address - 3]! & 1) === 0 || (ram[address - 3] !== JMP && ram[address - 3] !== 0x6c);
  }

  /** The loop that the present store belongs to: its address is next to the one before. */
  private runOf(ea: number, cycle: number): StoreRun {
    let run = this.runs.get(this.pc);
    if (run && Math.abs(ea - run.last) <= 8 && cycle - run.cycle < this.frameCycles) {
      if (ea < run.lowest) run.lowest = ea;
    } else this.runs.set(this.pc, run = { last: ea, cycle, lowest: ea });
    run.last = ea;
    run.cycle = cycle;
    return run;
  }

  private chip(offset: number, value: number, cycle: number, system: boolean): void {
    const { io, pc } = this;
    const interrupt = this.inside.length > 0 ? this.inside[this.inside.length - 1]!.start : -1;
    if (offset < 0x400) {
      const register = offset & 0x3f;
      if (register > 0x2e) return;
      const colour = register >= 0x20;
      const old = colour ? io[register]! & MASK_COLOURS : io[register]!;
      const now = colour ? value & MASK_COLOURS : value;
      if (old !== now && register !== 0x12 && register !== 0x19) {
        if (register < 0x11) this.moveSprite(register, now, cycle, system);
        this.vic.add(cycle, register, now, old, pc, interrupt, system);
      }
      // $D019 is cleared by writing, and $D011/$D012 read back the beam: the shadow holds what was written.
      if (register !== 0x19) io[register] = value;
      if (register === 0x18) this.screen.moved();
      return;
    }
    if (offset < 0x800) {
      const register = offset & 0x1f;
      // Every store counts: a player that writes the same value again keeps its time.
      if (offset < 0x420 && register < 0x19) this.sid.add(cycle, register, value, io[0x400 + register]!, pc, interrupt, system);
      io[offset] = value;
      return;
    }
    io[offset] = offset < 0xc00 ? value & 0x0f : value;
    if (offset === 0xd00) this.screen.moved();
  }

  // ------------------------------------------------------------------------------------- sprites

  private spriteX(sprite: number): number { return this.io[sprite * 2]! | ((this.io[0x10]! >> sprite) & 1) << 8; }

  private moveSprite(register: number, value: number, cycle: number, system: boolean): void {
    const { io } = this;
    if (register < 0x10 && register & 1) { this.yChanges[register >> 1]! += 1; return; }
    if ((io[0x11]! & 0x10) === 0 || this.torn.length >= 2000) return;
    const line = this.lineOf(cycle);
    const sprites = register === 0x10 ? [0, 1, 2, 3, 4, 5, 6, 7].filter((sprite) => ((io[0x10]! ^ value) >> sprite) & 1) : [register >> 1];
    for (const sprite of sprites) {
      if (((io[0x15]! >> sprite) & 1) === 0) continue;
      const expand = (io[0x17]! >> sprite) & 1 ? 2 : 1;
      const row = Math.floor((line - io[sprite * 2 + 1]! - 1) / expand);
      if (row < 0 || row >= 20) continue;
      const from = this.spriteX(sprite);
      const to = register === 0x10 ? from ^ 0x100 : (from & 0x100) | value;
      if ((from === 0 || from >= 344) && (to === 0 || to >= 344)) continue;
      if (line < 51 || line > 249 || !this.spriteHasRows(sprite, row) || !this.spriteHasRows(sprite, 0, row + 1)) continue;
      this.torn.push({ sprite, pc: this.pc, system, cycle, line, from, to });
    }
  }

  /** Whether the sprite has a pixel below row `from` (or in the rows up to `to`). */
  private spriteHasRows(sprite: number, from: number, to?: number): boolean {
    const { io, ram } = this;
    const bank = (3 - (io[0xd00]! & 3)) * 0x4000;
    const data = bank + ram[bank + (io[0x18]! >> 4) * 0x400 + 0x3f8 + sprite]! * 64;
    const [first, end] = to === undefined ? [from + 1, 21] : [0, to];
    for (let address = data + first * 3; address < data + end * 3; address += 1) if (ram[address] !== 0) return true;
    return false;
  }

  // ------------------------------------------------------------------------------------- time

  private account(elapsed: number, nextPc: number, nextCycle: number, system: boolean, interrupted: boolean): void {
    const { pc, op, inside } = this;
    if (inside.length > this.base) {
      const top = inside[inside.length - 1]!;
      if (!top.record && (!system || op === RTI)) {
        const handler = system ? top.kernal : pc;
        let record = this.handlers.get(handler);
        if (!record) { record = { pc: handler, system, starts: [], ends: [], cycles: 0, longest: 0, longestAt: 0 }; this.handlers.set(handler, record); }
        if (record.starts.length < 100_000) { top.turn = record.starts.length; record.starts.push(top.start); }
        top.record = record;
      }
      return;
    }
    if (pc >= 0xe5cd && pc <= 0xe5d6 && system) {
      // The KERNAL waits for a key: at the prompt in direct mode the program has ended. A program can wait here as well, in CHRIN.
      this.idle += elapsed;
      if (this.returned === undefined && waitsForLine(this.ram, this.sp)) this.returned = { cycle: this.last, from: this.path[(this.steps - 1) % this.path.length] ?? 0 };
      return;
    }
    const waiting = pc >= this.waitStart && pc <= this.waitEnd;
    if (waiting || (this.waitsForKey && system)) {
      this.idle += elapsed;
      // After an interrupt the wait goes on, or it ends with the next instruction.
      if (waiting && !interrupted && (nextPc < this.waitStart || nextPc > this.waitEnd) && !(this.waitsForKey && op === JSR)) this.leaveWait(nextCycle);
      return;
    }
    if (this.waitStart >= 0) this.leaveWait(this.last);
    const known = this.waits.get(pc);
    if (known) {
      this.soon = known.left.length > 0 && known.again.length < 10_000 && this.last - known.left[known.left.length - 1]! < this.timing.cyclesPerLine;
      if (this.soon) known.again.push(this.last);
    }
    if (!Number.isNaN(this.unitFrom)) {
      if (this.spent[pc] === 0) this.touched.push(pc);
      this.spent[pc]! += elapsed;
    }
    if ((RELATIVE[op] || op === JMP) && nextPc <= pc && pc - nextPc <= LONGEST_WAIT && nextPc === this.target()) this.meetLoop(nextPc);
  }

  /** Whether an instruction from `start` to before `end` was executed. */
  ran(start: number, end: number): boolean {
    return this.executed.subarray(start, end).some((mark) => (mark & 1) !== 0);
  }

  /** Where a branch or a JMP goes; a branch that is not taken goes on behind it, which is never backward. */
  private target(): number {
    return this.op === JMP ? this.p1 | (this.p2 << 8) : (this.pc + 2 + (this.p1 << 24 >> 24)) & 0xffff;
  }

  private meetLoop(start: number): void {
    const { pc } = this;
    let known = this.loops[pc]!;
    if (known === 0) {
      known = this.onlyWaits(start, pc) ? start + 2 : 1;
      this.loops[pc] = known;
    }
    if (known !== start + 2) return;
    this.waitStart = start;
    this.waitsForKey = this.ram[start] === JSR;
    let wait = this.waits.get(start);
    if (!wait) { wait = { start, end: 0, since: 0, left: [], came: [], sp: [], again: [] }; this.waits.set(start, wait); }
    // This time it waits, so the awaited moment was over when the program came back.
    if (this.soon) wait.again.pop();
    this.soon = false;
    // `BIT $D011, BPL w, LDA $D012, CMP #44, BNE w` is one wait with two jumps to its start.
    wait.end = this.waitEnd = Math.max(wait.end, pc + SIZE[this.op]! - 1);
    wait.since = this.last;
    this.wait = wait;
    this.closeUnit();
  }

  /** Whether the instructions from `start` to `end` only read and compare. A loop without a load is a delay and counts as work. */
  private onlyWaits(start: number, end: number): boolean {
    const { ram } = this;
    if (start === end) return true;
    let reads = false;
    for (let address = start; address <= end;) {
      const op = ram[address]!;
      const mode = MODE[op]!;
      const operand = ram[address + 1]! | (ram[address + 2]! << 8);
      if (op === JSR && address === start && KEY_CALLS.has(operand)) reads = true;
      else if (!PASSIVE.has(MNEMONIC[op]!) || ACCESS[op] === RMW || mode === M_ABSX || mode === M_ABSY || mode === M_INDY || mode === M_ZPX) return false;
      if (ACCESS[op] === LOAD) reads = true;
      address += SIZE[op]!;
    }
    return reads;
  }

  /** The wait in which the main program is at the end of the run. */
  get waitsAt(): WaitRecord | undefined { return this.waitStart >= 0 ? this.wait : undefined; }

  /** The addresses that the instructions of a wait read. */
  readsOf({ start, end }: WaitRecord): Set<number> {
    const { ram } = this;
    const found = new Set<number>();
    for (let address = start; address <= end; address += SIZE[ram[address]!]!) {
      const op = ram[address]!;
      if (ACCESS[op] === LOAD) found.add(MODE[op] === M_ZP ? ram[address + 1]! : ram[address + 1]! | (ram[address + 2]! << 8));
    }
    return found;
  }

  private leaveWait(cycle: number): void {
    const { wait } = this;
    this.waitStart = this.waitEnd = -1;
    this.waitsForKey = false;
    if (wait && wait.left.length < 100_000) {
      wait.left.push(cycle);
      wait.came.push(wait.since);
      wait.sp.push(this.sp);
    }
    this.unitFrom = cycle;
    this.clearSpent();
  }

  private clearSpent(): void {
    for (const address of this.touched) this.spent[address] = 0;
    this.touched = [];
  }

  /** The main program has come to a wait. */
  private closeUnit(): void {
    if (Number.isNaN(this.unitFrom)) return;
    const cycles = this.last - this.unitFrom;
    const longest = cycles > (this.worst?.cycles ?? 0);
    const long = cycles > this.frameCycles * 0.6 && this.long.length < LONG_UNITS;
    if (longest || long) {
      const unit = { from: this.unitFrom, cycles, places: new Map(this.touched.map((address) => [address, this.spent[address]!])) };
      if (longest) this.worst = unit;
      if (long) this.long.push(unit);
    }
    this.unitFrom = Number.NaN;
    this.clearSpent();
  }

  private closeFrames(cycle: number): void {
    while (cycle >= this.nextFrame) {
      const { io } = this;
      if (this.frames.length < FRAME_RECORDS) {
        let reused = 0;
        for (let sprite = 0; sprite < 8; sprite += 1) if (this.yChanges[sprite]! > 1) reused |= 1 << sprite;
        this.frames.push({
          busy: Math.max(0, this.frameCycles - this.idle), x: Uint16Array.from({ length: 8 }, (_, sprite) => this.spriteX(sprite)),
          y: Uint8Array.from({ length: 8 }, (_, sprite) => io[sprite * 2 + 1]!), enabled: io[0x15]!, reused, d016: io[0x16]!, sp: this.spTop,
        });
      }
      this.yChanges.fill(0);
      this.idle = 0;
      while (this.inside.length > this.base && cycle - this.inside[this.base]!.start > NO_INTERRUPT * this.frameCycles) this.comesTo(this.base + 1);
      const left = this.wait && this.wait.left[this.wait.left.length - 1];
      if (this.frame >= ALONE && (left === undefined || cycle - left > ALONE * this.frameCycles)) this.standstill ??= new Standstill(); else this.standstill = undefined;
      this.spTop = 0;
      this.onFrame?.(this.frame);
      this.frame += 1;
      this.screen.startFrame(this.nextFrame);
      this.nextFrame += this.frameCycles;
    }
  }
}

/** The 25 rows of the text screen that the VIC-II shows. */
export function screenTextOf(ram: Uint8Array, d018: number, dd00: number): string {
  const layout = screenLayoutFromRegisters(d018, dd00);
  return screenCodesToAscii(ram.subarray(layout.baseAddress, Math.min(0x10000, layout.baseAddress + 1000)), { columns: 40, rows: 25, charset: layout.charset });
}

const cycleAt = (frame: Buffer, at: number) => frame.readUInt32LE(at) + frame.readUInt32LE(at + 4) * 0x1_0000_0000;

export interface ItemLayout { readonly pc: number; readonly a: number; readonly x: number; readonly y: number; readonly sp: number; readonly flags: number; readonly cycle: number }

/** Where the fields of an item are, from the first one: length, count of registers, then size, id and value of each, the cycle, the bytes. */
export function itemLayout(frame: Buffer, item: number, metadata: readonly ViceRegisterMetadata[]): ItemLayout {
  const places = new Map<number, number>();
  let at = item + 3;
  for (let count = frame.readUInt16LE(item + 1); count > 0; count -= 1) {
    places.set(frame[at + 1]!, at + 2 - item);
    at += 1 + frame[at]!;
  }
  const of = (...names: string[]) => {
    const id = metadata.find((register) => names.includes(register.name.toUpperCase()))?.id;
    const place = id === undefined ? undefined : places.get(id);
    if (place === undefined) throw new Error(`The CPU history of VICE has no register ${names[0]}.`);
    return place;
  };
  return { pc: of("PC"), a: of("A"), x: of("X"), y: of("Y"), sp: of("SP"), flags: of("FL", "SR", "ST"), cycle: at - item };
}
