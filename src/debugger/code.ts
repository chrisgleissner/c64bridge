/** The program's instructions, found by following the code from known places instead of disassembling data. */
import { decodeAt, isBranch, JSR, RTI, RTS, type Executed, type Flow } from "./flow.js";
import { interruptOf, isSystemCode } from "./findings.js";

export interface ProgramImage {
  readonly address: number;
  readonly bytes: Uint8Array;
  readonly entry: number;
  /** The program may give the memory of its start-up code to something else, so changes there are no damage. */
  readonly reusesStart?: boolean;
}

export type Code = ReadonlyMap<number, Executed>;

const BRK = 0x00;
export const JMP = 0x4c;
export const JMP_INDIRECT = 0x6c;
const LIMIT = 6000;

/** True when the instruction after this one is not reached from here. */
export const endsRun = (op: number) => op === BRK || op === RTS || op === RTI || op === JMP || op === JMP_INDIRECT;

/** Every instruction that is reachable from `seeds`, without ROM; `inside` limits it to a program image. */
export function walkCode(memory: Uint8Array, seeds: Iterable<number>, port = 0x37, inside: (address: number) => boolean = () => true): Map<number, Executed> {
  const code = new Map<number, Executed>();
  const open = [...seeds];
  while (open.length && code.size < LIMIT) {
    let address = open.pop()!;
    while (!code.has(address) && inside(address) && !isSystemCode(address, port)) {
      const step = decodeAt(memory, address);
      code.set(address, step);
      if (step.op === JSR || isBranch(step.op)) open.push(step.operand);
      if (step.op === JMP) address = step.operand;
      else if (endsRun(step.op)) break;
      else address = (address + step.size) & 0xffff;
    }
  }
  return code;
}

export interface ProgramCode {
  /** Reachable from the entry and from what the main program executed. */
  readonly main: Code;
  /** Reachable from what interrupt handlers executed. */
  readonly handlers: Code;
}

/** The program's code as it is in memory now, split by who runs it. */
export function programCode(flow: Flow, memory: Uint8Array, image: ProgramImage | undefined): ProgramCode {
  const main = new Set<number>(image && image.bytes[image.entry - image.address] === memory[image.entry] ? [image.entry] : []);
  const handlers = new Set<number>();
  for (const step of flow.steps) (interruptOf(flow, step) ? handlers : main).add(step.pc);
  return { main: walkCode(memory, main, flow.port), handlers: walkCode(memory, handlers, flow.port) };
}

/** Whether the program writes into the range: seen in the history, found in its code, or as text that it prints with the KERNAL. */
export function storesTo(flow: Flow, code: ProgramCode, ram: Uint8Array, start: number, end: number, atPrompt: boolean): boolean {
  const within = (address: number | undefined) => address !== undefined && address >= start && address <= end;
  const own = [...code.main.values(), ...code.handlers.values()];
  const stores = (step: Executed) => (step.access === "store" || step.access === "rmw");
  if (flow.steps.some((step) => stores(step) && within(step.ea) && !isSystemCode(step.pc, step.port ?? flow.port))) return true;
  // An indexed store can begin up to 255 bytes below the range.
  if (own.some((step) => stores(step) && (within(step.operand) || (step.mode.startsWith("absolute") && step.mode !== "absolute" && within(step.operand + 0xff))))) return true;
  return within(ram[0x0288]! << 8) && (atPrompt || own.some((step) => step.op === JSR && step.operand === 0xffd2));
}

/** Bytes that the KERNAL interrupt changes: clock, keyboard state and buffer. */
export const isKernalInput = (address: number) => (address >= 0x91 && address <= 0xa2) || (address >= 0xc5 && address <= 0xcb) || (address >= 0x0277 && address <= 0x028d);

/**
 * True when an interrupt handler may still write `address`, although the history shows no such store: it is part of
 * the handler's code, or the KERNAL's interrupt keeps its clock or keyboard state there.
 */
export function handlerMayChange(flow: Pick<Flow, "port">, code: Pick<ProgramCode, "handlers">, memory: Uint8Array, address: number, interruptsDisabled: boolean): boolean {
  const word = (vector: number) => memory[vector]! | (memory[vector + 1]! << 8);
  const kernal = (memory[1]! & 2) !== 0;
  const nmi = walkCode(memory, [word(kernal ? 0x0318 : 0xfffa)], flow.port);
  const irq = interruptsDisabled ? undefined : walkCode(memory, [word(kernal ? 0x0314 : 0xfffe)], flow.port);
  const writes = (steps: Code) => [...steps.values()].some((step) => step.access !== undefined && step.access !== "load" && !step.mode.startsWith("indirect")
    && (step.operand === address || (/[XY]$/.test(step.mode) && address > step.operand && address - step.operand < 0x100)));
  if (writes(nmi)) return true;
  if (!irq) return false;
  return writes(irq) || writes(code.handlers) || (kernal && isKernalInput(address));
}

/** Jumps to themselves: where a test program ends. */
export function selfJumps(code: Code): number[] {
  return [...code.values()].filter((step) => step.op === JMP && step.operand === step.pc).map((step) => step.pc);
}

/** True when the program has installed an interrupt or NMI handler of its own. */
export function hasOwnHandler(memory: Uint8Array, interruptsDisabled: boolean): boolean {
  const word = (address: number) => memory[address]! | (memory[address + 1]! << 8);
  const kernal = (memory[1]! & 2) !== 0;
  const irq = kernal ? word(0x0314) !== 0xea31 : word(0xfffe) !== 0xff48;
  const nmi = kernal ? word(0x0318) !== 0xfe47 : word(0xfffa) !== 0xfe43;
  return nmi || (irq && !interruptsDisabled);
}
