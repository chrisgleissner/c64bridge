import { Cpu6502 } from "6502-toolkit/cpu6502";

/** Registers and memory that a case sets before the call. Flags are set when listed. */
export interface UnitInput {
  a?: number;
  x?: number;
  y?: number;
  flags?: UnitFlags;
  memory?: readonly UnitMemory[];
}

export interface UnitExpect {
  a?: number;
  x?: number;
  y?: number;
  flags?: UnitFlags;
  memory?: readonly UnitMemory[];
}

export interface UnitFlags {
  c?: boolean;
  z?: boolean;
  n?: boolean;
  v?: boolean;
  d?: boolean;
  i?: boolean;
}

export interface UnitMemory {
  at: number;
  bytes: readonly number[];
}

export interface UnitCase {
  name?: string;
  in?: UnitInput;
  expect?: UnitExpect;
  maxCycles?: number;
  maxStack?: number;
}

export interface UnitDifference {
  /** `a`, `x`, `y`, a flag name such as `flag.c`, or an address such as `$C000`. */
  what: string;
  expected: string;
  actual: string;
}

export interface UnitFailure {
  /** Index of the case in `cases` (0-based). */
  index: number;
  name?: string;
  /** The first problem; `reasons` lists all of them. */
  reason: "mismatch" | "cycles" | "stack" | "error";
  reasons: Array<"mismatch" | "cycles" | "stack" | "error">;
  message: string;
  differences?: UnitDifference[];
  cycles?: number;
  /** Where the CPU was when the case was stopped. */
  pc?: string;
}

export interface UnitResult {
  passed: boolean;
  total: number;
  /** Cases executed; less than `total` when the cycle budget ran out. */
  ran: number;
  failedCount: number;
  /** At most `maxFailures` failing cases, in order. */
  failures: UnitFailure[];
  /** Cycles of the cases that returned: minimum and maximum. */
  cycles: { min: number; max: number } | null;
  /** Largest stack use in bytes over the cases that returned, the return address included. */
  stackMax: number | null;
  budgetExhausted?: true;
}

export interface UnitRun {
  /** PRG bytes: little-endian load address followed by the program. */
  prg: Uint8Array;
  entry: number;
  cases: readonly UnitCase[];
  defaultMaxCycles: number;
  maxFailures?: number;
  /** Total cycles for all cases; defaults to TOTAL_CYCLE_BUDGET. */
  cycleBudget?: number;
  signal?: AbortSignal;
}

const FLAG_KEYS = ["c", "z", "n", "v", "d", "i"] as const;

export function hex2(value: number): string {
  return `$${(value & 0xff).toString(16).toUpperCase().padStart(2, "0")}`;
}

export function hex4(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Builds the 64 KiB RAM image of a PRG. Throws when the program does not fit. */
export function prgToRam(prg: Uint8Array): Uint8Array {
  if (prg.length < 2) throw new Error("The PRG has no load address.");
  const load = prg[0]! | (prg[1]! << 8);
  const size = prg.length - 2;
  if (load + size > 0x10000) throw new Error(`The PRG at ${hex4(load)} with ${size} bytes does not fit in 64 KiB.`);
  const ram = new Uint8Array(0x10000);
  ram.set(prg.subarray(2), load);
  return ram;
}

function checkMemory(label: string, entries: readonly UnitMemory[] | undefined): void {
  for (const [index, entry] of (entries ?? []).entries()) {
    if (entry.at + entry.bytes.length > 0x10000) {
      throw new Error(`${label}[${index}] at ${hex4(entry.at)} with ${entry.bytes.length} bytes passes $FFFF.`);
    }
  }
}

/** Addresses where a C64 has BASIC and KERNAL; here they hold only what the program or the case put there. */
const isRomAddress = (address: number) => (address >= 0xa000 && address < 0xc000) || address >= 0xe000;

/** Address the toolkit's CPU uses as the return trap of a call; it cannot be an entry. */
export const RETURN_TRAP = 0xfff0;
/** Cycles all cases of one run may use together. */
export const TOTAL_CYCLE_BUDGET = 200_000_000;

/**
 * Runs each case as a subroutine call on a fresh 64 KiB RAM image: every case starts from the loaded program with
 * the stack pointer at $FD and the CPU's reset flags (I set, C Z N V D clear) except the flags the case lists. There is
 * no I/O, ROM or banking: $01 is an ordinary byte. `maxCycles` is enforced in cycles: a case that exceeds it stops there.
 * Cycle, stack and register, flag and memory violations of one case are all reported. `cycles` and `stackMax`
 * cover the cases that returned. When all cases together would use more than TOTAL_CYCLE_BUDGET cycles the run stops
 * with `budgetExhausted` set and `ran` cases executed.
 */
export function runUnitCases(run: UnitRun): UnitResult {
  if (run.entry === RETURN_TRAP) throw new Error(`The entry ${hex4(RETURN_TRAP)} is the return address used by the test harness.`);
  const base = prgToRam(run.prg);
  run.cases.forEach((testCase, index) => {
    checkMemory(`cases[${index}].in.memory`, testCase.in?.memory);
    checkMemory(`cases[${index}].expect.memory`, testCase.expect?.memory);
  });
  const maxFailures = run.maxFailures ?? 20;
  const failures: UnitFailure[] = [];
  let failedCount = 0;
  let minCycles = Infinity;
  let maxCycles = -Infinity;
  let stackMax = -1;
  let spent = 0;
  let ran = 0;
  let budgetExhausted = false;
  const ram = new Uint8Array(0x10000);
  const aborted = (): never => {
    const error = new Error("The unit run was cancelled.");
    error.name = "AbortError";
    throw error;
  };

  for (const [index, testCase] of run.cases.entries()) {
    if (run.signal?.aborted) aborted();
    ram.set(base);
    const input = testCase.in ?? {};
    for (const entry of input.memory ?? []) ram.set(entry.bytes, entry.at);
    const cpu = new Cpu6502(ram);
    for (const key of FLAG_KEYS) {
      const value = input.flags?.[key];
      if (value !== undefined) cpu[key] = value ? 1 : 0;
    }
    cpu.a = input.a ?? 0;
    cpu.x = input.x ?? 0;
    cpu.y = input.y ?? 0;
    const limit = Math.min(testCase.maxCycles ?? run.defaultMaxCycles, (run.cycleBudget ?? TOTAL_CYCLE_BUDGET) - spent);
    const caseLimit = testCase.maxCycles ?? run.defaultMaxCycles;
    const fail = (failure: Omit<UnitFailure, "index" | "name">): void => {
      failedCount += 1;
      if (failures.length < maxFailures) failures.push({ index, ...(testCase.name ? { name: testCase.name } : {}), ...failure });
    };

    // The return address is harness setup and is not counted.
    cpu.push((RETURN_TRAP - 1) >> 8);
    cpu.push((RETURN_TRAP - 1) & 0xff);
    const baseSp = (cpu.sp + 2) & 0xff;
    cpu.minSp = cpu.sp;
    cpu.pc = run.entry;
    const startCycles = cpu.cycles;
    let steps = 0;
    let romCall: { from: number; to: number } | undefined;
    let outcome: "returned" | "limit" | "jam" = "returned";
    while (!(cpu.pc === RETURN_TRAP && cpu.sp === baseSp)) {
      const from = cpu.pc;
      cpu.step();
      // A BRK in unused memory is what a call of a ROM routine meets here.
      if (romCall === undefined && isRomAddress(cpu.pc) && !isRomAddress(from) && cpu.pc !== RETURN_TRAP && ram[cpu.pc] === 0) romCall = { from, to: cpu.pc };
      if (cpu.jammed) { outcome = "jam"; break; }
      if (cpu.cycles - startCycles > limit) { outcome = "limit"; break; }
      if ((++steps & 0xfff) === 0 && run.signal?.aborted) aborted();
    }
    const cycles = cpu.cycles - startCycles;
    spent += cycles;
    const romNote = romCall ? ` The routine went to ${hex4(romCall.to)} from ${hex4(romCall.from)}, and there is no ROM in unit: put a stand-in there with in.memory, or use run_scenario.` : "";
    if (outcome === "jam") {
      fail({ reason: "error", reasons: ["error"], message: `The CPU jammed on opcode ${hex2(cpu.jamOpcode)} at ${hex4(cpu.pc)}.${romNote}`, cycles });
      ran += 1;
      continue;
    }
    if (outcome === "limit") {
      if (limit < caseLimit) {
        budgetExhausted = true;
        break;
      }
      fail({ reason: "cycles", reasons: ["cycles"], message: `The routine used more than ${caseLimit} cycles without returning; the CPU was at ${hex4(cpu.pc)}.${romNote}`, cycles, pc: hex4(cpu.pc) });
      ran += 1;
      continue;
    }
    ran += 1;
    const stack = baseSp - cpu.minSp;
    cpu.lastStackDepth = stack;
    minCycles = Math.min(minCycles, cycles);
    maxCycles = Math.max(maxCycles, cycles);
    stackMax = Math.max(stackMax, stack);

    const differences: UnitDifference[] = [];
    const expected = testCase.expect ?? {};
    for (const register of ["a", "x", "y"] as const) {
      const want = expected[register];
      if (want !== undefined && cpu[register] !== want) differences.push({ what: register, expected: hex2(want), actual: hex2(cpu[register]) });
    }
    for (const key of FLAG_KEYS) {
      const want = expected.flags?.[key];
      if (want !== undefined && cpu[key] !== (want ? 1 : 0)) {
        differences.push({ what: `flag.${key}`, expected: want ? "1" : "0", actual: String(cpu[key]) });
      }
    }
    for (const entry of expected.memory ?? []) {
      for (const [offset, want] of entry.bytes.entries()) {
        const address = entry.at + offset;
        if (ram[address] !== want) differences.push({ what: hex4(address), expected: hex2(want), actual: hex2(ram[address]!) });
      }
    }
    const reasons: UnitFailure["reason"][] = [];
    const messages: string[] = [];
    if (differences.length > 0) {
      const first = differences[0]!;
      reasons.push("mismatch");
      messages.push(`${first.what} is ${first.actual}, expected ${first.expected}${differences.length > 1 ? ` (${differences.length} differences)` : ""}.`);
    }
    if (testCase.maxStack !== undefined && stack > testCase.maxStack) {
      reasons.push("stack");
      messages.push(`The routine used ${stack} stack bytes; the limit is ${testCase.maxStack}.`);
    }
    if (reasons.length > 0) {
      fail({ reason: reasons[0]!, reasons, message: messages.join(" "), ...(differences.length > 0 ? { differences: differences.slice(0, 16) } : {}), cycles });
    }
  }

  return {
    passed: failedCount === 0 && !budgetExhausted,
    total: run.cases.length,
    ran,
    failedCount,
    failures,
    cycles: Number.isFinite(minCycles) ? { min: minCycles, max: maxCycles } : null,
    stackMax: stackMax >= 0 ? stackMax : null,
    ...(budgetExhausted ? { budgetExhausted: true } : {}),
  };
}
