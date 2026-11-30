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
  reason: "mismatch" | "cycles" | "stack" | "error";
  message: string;
  differences?: UnitDifference[];
  cycles?: number;
}

export interface UnitResult {
  passed: boolean;
  total: number;
  failedCount: number;
  /** At most `maxFailures` failing cases, in order. */
  failures: UnitFailure[];
  /** Cycles of the cases that returned: minimum and maximum. */
  cycles: { min: number; max: number } | null;
  /** Largest stack use in bytes over the cases that returned, the return address included. */
  stackMax: number | null;
}

export interface UnitRun {
  /** PRG bytes: little-endian load address followed by the program. */
  prg: Uint8Array;
  entry: number;
  cases: readonly UnitCase[];
  defaultMaxCycles: number;
  maxFailures?: number;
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

/**
 * Runs each case as a subroutine call on a fresh 64 KiB RAM image: every case starts from the loaded program with
 * the stack pointer at $FD. There is no I/O, ROM or banking: $01 is an ordinary byte.
 */
export function runUnitCases(run: UnitRun): UnitResult {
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
  const ram = new Uint8Array(0x10000);

  for (const [index, testCase] of run.cases.entries()) {
    if (run.signal?.aborted) {
      const error = new Error("The unit run was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    ram.set(base);
    const input = testCase.in ?? {};
    for (const entry of input.memory ?? []) ram.set(entry.bytes, entry.at);
    const cpu = new Cpu6502(ram);
    for (const key of FLAG_KEYS) {
      const value = input.flags?.[key];
      if (value !== undefined) cpu[key] = value ? 1 : 0;
    }
    const limit = testCase.maxCycles ?? run.defaultMaxCycles;
    const fail = (failure: Omit<UnitFailure, "index" | "name">): void => {
      failedCount += 1;
      if (failures.length < maxFailures) failures.push({ index, ...(testCase.name ? { name: testCase.name } : {}), ...failure });
    };

    let cycles: number;
    try {
      cycles = cpu.call(run.entry, { a: input.a ?? 0, x: input.x ?? 0, y: input.y ?? 0 }, limit);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(message.includes("did not return")
        ? { reason: "error", message: `The routine did not return within ${limit} cycles (${message}).` }
        : { reason: "error", message });
      continue;
    }
    minCycles = Math.min(minCycles, cycles);
    maxCycles = Math.max(maxCycles, cycles);
    stackMax = Math.max(stackMax, cpu.lastStackDepth);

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
    if (differences.length > 0) {
      const first = differences[0]!;
      fail({
        reason: "mismatch",
        message: `${first.what} is ${first.actual}, expected ${first.expected}${differences.length > 1 ? ` (${differences.length} differences)` : ""}.`,
        differences: differences.slice(0, 16),
        cycles,
      });
    } else if (cycles > limit) {
      fail({ reason: "cycles", message: `The routine took ${cycles} cycles; the limit is ${limit}.`, cycles });
    } else if (testCase.maxStack !== undefined && cpu.lastStackDepth > testCase.maxStack) {
      fail({ reason: "stack", message: `The routine used ${cpu.lastStackDepth} stack bytes; the limit is ${testCase.maxStack}.`, cycles });
    }
  }

  return {
    passed: failedCount === 0,
    total: run.cases.length,
    failedCount,
    failures,
    cycles: Number.isFinite(minCycles) ? { min: minCycles, max: maxCycles } : null,
    stackMax: stackMax >= 0 ? stackMax : null,
  };
}
