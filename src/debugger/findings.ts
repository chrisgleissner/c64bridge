/**
 * Faults that the executed instructions prove or strongly suggest. Each finding names the instruction
 * that causes it, so the caller does not have to search the history. Pure functions over `Flow`.
 */
import type { ChipState } from "./chips.js";
import { walkCode, type ProgramImage } from "./code.js";
import { instructionAt, branchTaken, codePlace, effectText, hardwareName, hex2, hex4, instructionText, isBranch, JSR, place, RTI, RTS, seesChips, TXS, type CallFrame, type Executed, type Flow } from "./flow.js";

export type Symbols = ReadonlyMap<number, string>;

export interface Finding {
  readonly kind: string;
  readonly text: string;
}

const REGISTERS = ["a", "x", "y"] as const;

const isInterrupt = (frame: CallFrame | undefined) => frame !== undefined && (frame.kind === "irq" || frame.kind === "nmi");

/** The interrupt frame an instruction runs in, directly or through calls; undefined for the main program. */
export function interruptOf(flow: Flow, step: Executed): CallFrame | undefined {
  for (let index = step.frame; index > 0; index = flow.frames[index]!.parent) {
    if (isInterrupt(flow.frames[index])) return flow.frames[index];
  }
  return undefined;
}

export const at = (step: Executed, symbols: Symbols) => `${instructionText(step, symbols)} at ${place(step.pc, symbols)}`;

/** The entry point of a handler: the program's own code when the KERNAL entry at $FF48 or $FE43 jumps to it. */
function handlerStart(flow: Flow, frame: CallFrame): number {
  if (frame.entry < 0 || (frame.target !== 0xff48 && frame.target !== 0xfe43)) return frame.target;
  for (let index = frame.entry; index < Math.min(frame.entry + 12, flow.steps.length); index += 1) {
    const step = flow.steps[index]!;
    if (step.op === 0x6c) return flow.steps[index + 1]?.pc ?? frame.target;
  }
  return frame.target;
}

export function handlerName(flow: Flow, frame: CallFrame, symbols: Symbols): string {
  return `${frame.kind.toUpperCase()} handler ${place(handlerStart(flow, frame), symbols)}`;
}

/** BASIC and KERNAL ROM, where the CPU port `port` switches them on, and BASIC's two routines in the zero page (CHRGET and the jump to a function): code that the program did not write. */
export const isSystemCode = (pc: number, port = 0x37) =>
  (pc >= 0xa000 && pc < 0xc000 && (port & 3) === 3) || (pc >= 0xe000 && (port & 2) !== 0) || inBasicZeroPage(pc);

const inBasicZeroPage = (pc: number) => (pc >= 0x73 && pc < 0x8b) || (pc >= 0x54 && pc < 0x57);

function changedRegisters(flow: Flow, symbols: Symbols): Finding[] {
  const groups = new Map<string, { count: number; text: string }>();
  let handled = 0;
  for (const frame of flow.frames) {
    // A second interrupt can end the first one with it, for a stable raster: its RTI is then the one of the first.
    if (!isInterrupt(frame) || frame.exit === undefined || flow.steps[frame.exit]!.op !== RTI || flow.steps[frame.exit]!.sp !== frame.sp) continue;
    const before = flow.steps[frame.entry];
    const after = flow.steps[frame.exit + 1];
    if (!before || !after) continue;
    handled += 1;
    for (const register of REGISTERS) {
      if (before[register] === after[register]) continue;
      let cause = frame.exit;
      while (cause > frame.entry && flow.steps[cause]![register] === after[register]) cause -= 1;
      const culprit = flow.steps[cause]!;
      const key = `${register}${culprit.pc}`;
      const group = groups.get(key);
      if (group) group.count += 1;
      else {
        groups.set(key, {
          count: 1,
          text: `The ${handlerName(flow, frame, symbols)} returns with ${register.toUpperCase()} changed ($${hex2(before[register])} -> $${hex2(after[register])}): ${at(culprit, symbols)} sets it and it is not restored before RTI. The interrupted code at ${place(frame.from, symbols)} goes on with the wrong value`,
        });
      }
    }
  }
  return [...groups.values()].map(({ count, text }) => ({ kind: "irq_changes_register", text: `${text} (${count} of ${handled} interrupts).` }));
}

/**
 * A handler that is entered again at once in most cases, and that leaves an interrupt pending which can cause it. The
 * return alone proves nothing: a source that comes faster than the handler runs looks the same.
 */
function unacknowledged(flow: Flow, symbols: Symbols, chips: ChipState | undefined): Finding[] {
  const interrupts = flow.frames.filter((frame) => frame.kind === "irq" && frame.entry >= 0 && frame.exit !== undefined && flow.steps[frame.exit]!.op === RTI);
  const immediate = interrupts.filter((frame) => {
    const next = flow.steps[frame.exit! + 1];
    const later = flow.steps[frame.exit! + 2];
    const entered = (step: Executed | undefined) => step !== undefined && step.frame !== frame.parent && flow.frames[step.frame]!.kind === "irq" && flow.steps[flow.frames[step.frame]!.entry] === step;
    return entered(next) || entered(later);
  });
  if (immediate.length < 3 || immediate.length < interrupts.length * 0.6) return [];
  const frame = immediate[immediate.length - 1]!;
  const body = flow.steps.slice(frame.entry, frame.exit! + 1);
  const enabled = chips && { vic: chips.vicMask & 0x0f, cia: chips.cia1.mask & 0x1f };
  const touched = { vic: body.filter((step) => step.ea === 0xd019 && step.access !== "load"), cia: body.filter((step) => step.ea === 0xdc0d && step.access !== "store") };
  // An acknowledge that $01 keeps from the chip is reported with that cause (banking).
  if ([...touched.vic, ...touched.cia].some((step) => step.port !== undefined && !seesChips(step.port))) return [];
  // A read-modify-write instruction writes the bits that it has read back first.
  const cleared = touched.vic.some((step) => step.access === "rmw" || step.value === undefined || (step.value & (enabled?.vic || 0x0f)) !== 0);
  const missing = {
    vic: cleared || enabled?.vic === 0 ? undefined : touched.vic.length ? "check the value written to $D019: only bits written as 1 are cleared" : "it never writes $D019 (VIC)",
    cia: touched.cia.length || enabled?.cia === 0 ? undefined : "it never reads $DC0D (CIA 1)",
  };
  // Without the masks one missing acknowledge can be right, because only the other chip sends interrupts.
  const why = enabled ? [missing.vic, missing.cia].filter(Boolean).join(", and ")
    : missing.vic && missing.cia ? "it neither writes $D019 (VIC) nor reads $DC0D (CIA 1)" : "";
  if (!why) return [];
  return [{
    kind: "irq_not_acknowledged",
    text: `The ${handlerName(flow, frame, symbols)} is entered again right after its RTI (${immediate.length} of ${interrupts.length} times), so the main program hardly runs. The interrupt is not acknowledged: ${why}.`,
  }];
}

function oddReturns(flow: Flow, symbols: Symbols): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const odd of flow.oddReturns) {
    if (odd.writers.length < 2) continue; // the other byte was pushed before the history, perhaps on purpose as well
    const step = flow.steps[odd.at]!;
    const writers = odd.writers.map((index) => flow.steps[index]!);
    const pushes = writers.filter((writer) => writer.op !== JSR);
    // PHA, PHA, RTS is a jump through a table when both bytes were pushed right before the RTS, an interrupt aside.
    const between = (from: number, to: number) => flow.steps.slice(from, to).filter((entry) => interruptOf(flow, entry) === interruptOf(flow, step)).length;
    if (writers.every((writer) => isSystemCode(writer.pc, writer.port ?? flow.port))) continue;
    const table = pushes.length === writers.length && odd.writers.length === 2 && between(Math.min(...odd.writers), odd.at) <= 12;
    const key = `${step.pc}:${odd.target}`;
    if (table || seen.has(key)) continue;
    seen.add(key);
    findings.push({
      kind: "return_to_wrong_address",
      text: `RTS at ${place(step.pc, symbols)} returns to ${place(odd.target, symbols)}, which no JSR pushed. It took ${pushes.map((push) => `the byte of ${at(push, symbols)}`).join(" and ")} for part of the return address: that push has no pull on this path.`,
    });
  }
  return findings;
}

function stackDrift(flow: Flow, symbols: Symbols): Finding[] {
  const visits = new Map<number, { first: Executed; last: Executed; from: number; to: number; count: number; total: number; falling: boolean; rising: boolean }>();
  const main = flow.steps.filter((step) => !interruptOf(flow, step));
  /** Bytes on the stack at each step, counted from the start of the history; it does not wrap as SP does. */
  const depth: number[] = [];
  /** How far TXS has moved SP so far. The program is on the same stack as before when this is the same. */
  const moved: number[] = [];
  for (const [index, step] of main.entries()) {
    depth.push(index === 0 ? 0 : depth[index - 1]! - ((step.sp - main[index - 1]!.sp) << 24 >> 24));
    const before = main[index - 1];
    moved.push(before === undefined ? 0 : (moved[index - 1]! + (before.op === TXS ? step.sp - before.sp : 0)) & 0xff);
    if (isSystemCode(step.pc, step.port ?? flow.port)) continue;
    const seen = visits.get(step.pc);
    if (!seen) visits.set(step.pc, { first: step, last: step, from: index, to: index, count: 1, total: 0, falling: true, rising: true });
    else {
      // SP wraps from $00 to $FF, so the shorter way round is the change.
      const change = moved[index] === moved[seen.to] ? (step.sp - seen.last.sp) << 24 >> 24 : 0;
      seen.falling &&= change < 0;
      seen.rising &&= change > 0;
      seen.total += change;
      seen.last = step;
      seen.to = index;
      seen.count += 1;
    }
  }
  const balanced = ({ from, to, count, falling }: { from: number; to: number; count: number; falling: boolean }) => {
    const [start, end] = [depth[from]!, depth[to]!];
    // Pushed and pulled again later, or pushed before and pulled here: a routine that saves several bytes.
    if (falling ? depth.slice(to).some((level) => level <= start) : depth.slice(0, from).some((level) => level <= end) || depth.slice(to).some((level) => level >= start)) return true;
    // The history ends within a short loop that has pushed only a few bytes, which may be pulled later.
    const gap = (to - from) / (count - 1);
    return gap < 16 && count <= 20 && main.length - to <= gap + 1;
  };
  const drifting = [...visits.values()].filter((visit) => visit.count >= 4 && (visit.falling || visit.rising) && !balanced(visit));
  if (drifting.length === 0) return [];
  const visit = drifting.reduce((best, entry) => (entry.count > best.count ? entry : best));
  const perPass = visit.total / (visit.count - 1);
  const live = new Map<number, number>();
  for (const index of flow.stackWriters) if (index !== undefined) live.set(flow.steps[index]!.pc, (live.get(flow.steps[index]!.pc) ?? 0) + 1);
  const [writer, bytes] = [...live].sort((a, b) => b[1] - a[1])[0] ?? [];
  const culprit = writer === undefined ? undefined : flow.steps.find((step) => step.pc === writer);
  return [{
    kind: "stack_drift",
    text: `The stack ${perPass < 0 ? "grows" : "shrinks"} by ${Math.abs(Math.round(perPass * 10) / 10)} byte(s) each time the program passes ${place(visit.first.pc, symbols)} (SP $${hex2(visit.first.sp)} -> $${hex2(visit.last.sp)} in ${visit.count} passes${Math.abs(visit.total) > 0xff ? ", around the whole stack page" : ""})${culprit && perPass < 0 && bytes! >= 3 ? `; ${bytes} bytes left there come from ${at(culprit, symbols)}` : ""}.`,
  }];
}

/** The instruction that sent the program to the run of code that ends at `index`. */
export function lastTransfer(flow: Flow, index: number): { readonly step: Executed; readonly index: number } | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const step = flow.steps[i]!;
    if (flow.steps[i + 1]!.pc !== ((step.pc + step.size) & 0xffff)) return { step, index: i };
  }
  return undefined;
}

/** Who wrote a byte last in the history before `index`. */
export function lastWriter(flow: Flow, address: number, index = flow.steps.length): Executed | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const step = flow.steps[i]!;
    if (step.ea === address && step.access !== "load") return step;
  }
  return undefined;
}

/** Places where no program runs: zero page outside BASIC's routines, and the stack. */
export const wildPlace = (pc: number) => pc < 0x0200 && !inBasicZeroPage(pc);

function wildExecution(flow: Flow, symbols: Symbols): Finding[] {
  const index = flow.steps.findIndex((step) => step.op === 0x00 || wildPlace(step.pc));
  if (index < 0) return [];
  const step = flow.steps[index]!;
  const what = step.op === 0 ? `Execution ran into a $00 byte (BRK) at ${codePlace(step.pc, symbols)}` : `Execution left the program and runs at ${codePlace(step.pc, symbols)}`;
  const transfer = lastTransfer(flow, index);
  const parts = [what];
  if (transfer) {
    const start = flow.steps[transfer.index + 1]!.pc;
    const before = flow.steps[index - 1]!;
    const interrupt = flow.frames.find((frame) => frame.entry === transfer.index + 1 && isInterrupt(frame));
    if (interrupt) return [{ kind: "ran_into_non_code", text: `${what}; an ${interrupt.kind.toUpperCase()} after ${at(transfer.step, symbols)} led to ${codePlace(start, symbols)} through its vector.` }];
    // Several instructions in a row from a labelled place: the code itself is right and lacks its end.
    if (symbols.has(start) && index - transfer.index > 3) parts.push(`the program ran straight on from ${at(before, symbols)}: an RTS or JMP is missing there`);
    else parts.push(`it got there from ${at(transfer.step, symbols)}, which went to ${codePlace(start, symbols)}`);
    const writers = Array.from({ length: transfer.step.size }, (_, offset) => lastWriter(flow, transfer.step.pc + offset, transfer.index)).filter((writer): writer is Executed => writer !== undefined);
    if (writers.length) parts.push(`that instruction was modified by ${writers.map((writer) => `${at(writer, symbols)}${writer.value === undefined ? "" : ` (=$${hex2(writer.value)})`}`).join(" and ")}`);
  }
  const writer = lastWriter(flow, step.pc, index);
  if (writer) parts.push(`the byte was written by ${at(writer, symbols)}`);
  return [{ kind: "ran_into_non_code", text: `${parts.join("; ")}.` }];
}

/** Self-modifying code: often intended, so it is a remark and not a fault. */
export function codeWrites(flow: Flow, symbols: Symbols): Finding[] {
  const code = new Map<number, Executed>();
  for (const step of flow.steps) for (let offset = 0; offset < step.size; offset += 1) code.set(step.pc + offset, step);
  // One note per changed instruction: an address operand often has two or three writers.
  const targets = new Map<number, { step: Executed; count: number; writers: Set<number> }>();
  for (const step of flow.steps) {
    if (step.ea === undefined || step.access === "load" || !code.has(step.ea) || step.ea >= 0xe000 || isSystemCode(step.pc, step.port ?? flow.port)) continue;
    const { pc } = code.get(step.ea)!;
    const seen = targets.get(pc);
    targets.set(pc, { step, count: (seen?.count ?? 0) + 1, writers: (seen?.writers ?? new Set()).add(step.pc) });
  }
  return [...targets].slice(0, 2).map(([pc, { step, count, writers }]) => {
    const part = step.ea === pc ? "the opcode" : "the operand";
    const others = writers.size > 1 ? ` (and ${writers.size - 1} more)` : "";
    return { kind: "writes_code", text: `${at(step, symbols)}${others} changes ${part} of the instruction at ${place(pc, symbols)}, which runs (${count}x, last ${effectText(step, symbols)}). Self-modifying code, if intended.` };
  });
}

/** Two places of the screen that is shown (or the one after power-on) or of the colour RAM: labels there are rows and columns. */
function sameScreen(from: number, to: number, io: Uint8Array | undefined): boolean {
  const screens = [0x0400, 0xd800, ...(io ? [(3 - (io[0xd00]! & 3)) * 0x4000 + (io[0x018]! >> 4) * 0x400] : [])];
  return screens.some((start) => from >= start && to < start + 0x400);
}

/**
 * A name for a number, such as `IMG_SHARK = $8E`, is no place in memory and ends no table: a label counts when it lies in
 * the program, or when an instruction uses its address as memory.
 */
function indexOverruns(flow: Flow, symbols: Symbols, io: Uint8Array | undefined, image: ProgramImage | undefined): Finding[] {
  const groups = new Map<number, { index: number; step: Executed; label: string; other: string; start: number; maximum: number; low: number }>();
  const used = new Set(flow.steps.filter(({ access, mode }) => access !== undefined && mode !== "immediate").map(({ operand }) => operand));
  const sorted = [...symbols.keys()].filter((address) => !image || (address >= image.address && address < image.address + image.bytes.length) || used.has(address)).sort((x, y) => x - y);
  /** Whether the bytes up to `maximum` are whole tables: the one at `low` and at least two more. */
  const wholeTables = (low: number, maximum: number) => sorted.filter((address) => address > low && address <= maximum).length >= 2 && (symbols.has(maximum + 1) || sorted[sorted.length - 1]! <= maximum);
  /** A copy: just before, the same element was read from another table. */
  const copies = (step: Executed, index: number) => flow.steps.slice(Math.max(0, index - 3), index)
    .some((load) => load.access === "load" && load.ea !== undefined && load.mode === step.mode && load.ea - load.operand === step.ea! - step.operand);
  for (const [index, step] of flow.steps.entries()) {
    if ((step.mode !== "absoluteX" && step.mode !== "absoluteY") || step.ea === undefined || step.ea <= step.operand) continue;
    const label = symbols.get(step.operand);
    if (!label) continue;
    const next = sorted.find((address) => address > step.operand);
    if (next === undefined || next > step.ea || sameScreen(step.operand, step.ea, io)) continue;
    const seen = groups.get(step.pc);
    if (!seen || seen.maximum < step.ea) {
      groups.set(step.pc, { index, step, label, other: symbols.get(next)!, start: next, maximum: step.ea, low: step.operand });
    }
  }
  return [...groups.values()]
    // A label close behind the first one usually names an element of the same table (`bullet1 = active+1`).
    .filter(({ step, start, maximum, low }) => maximum - start < start - low || (step.access !== "load" && start - low >= 4))
    .sort((x, y) => Number(x.step.access === "load") - Number(y.step.access === "load"))
    .flatMap((group) => {
      const { step, index, low, maximum } = group;
      if (step.access === "load") return [{ ...group, kind: "reads_past_label" }];
      const [whole, copy] = [wholeTables(low, maximum), copies(step, index)];
      // One loop for several tables that lie one behind the other is usual.
      if (whole && copy) return [];
      return [{ ...group, kind: whole || copy ? "possible_overrun" : "writes_past_label" }];
    })
    .slice(0, 3)
    .map(({ kind, step, label, other, start, maximum, low }) => ({
      kind,
      text: `${at(step, symbols)} ${step.access === "load" ? "reads" : "writes"} up to ${label}+${maximum - low}, but ${other} ($${hex4(start)}) starts at ${label}+${start - low}: the index goes ${maximum - start + 1} byte(s) too far, unless ${other} is part of ${label}.`,
    }));
}

/** Whether the straight code from `address` on clears D before it ends. */
function clearsDecimal(memory: Uint8Array, address: number, symbols: Symbols): boolean {
  for (let count = 0; count < 64 && address < 0x10000; count += 1) {
    const op = memory[address]!;
    if (op === 0xd8) return true;
    if (op === RTS || op === RTI || op === 0x4c || op === 0x6c || op === 0) return false;
    address += instructionAt(memory, address, 0, symbols).size;
  }
  return false;
}

/** A labelled routine that some JSR calls, and that sets D and can return without clearing it: found in the code itself. */
function decimalLeftSet(memory: Uint8Array | undefined, symbols: Symbols): string | undefined {
  if (!memory) return undefined;
  for (const start of symbols.keys()) {
    let setAt: number | undefined;
    let address = start;
    for (let count = 0; count < 64 && address < 0x10000; count += 1) {
      const op = memory[address]!;
      if (op === 0xf8) setAt = address;
      if (op === 0xd8) setAt = undefined;
      if (op === RTS) {
        if (setAt === undefined || Buffer.from(memory).indexOf(Buffer.from([JSR, start & 0xff, start >> 8])) < 0) break;
        return `the routine with SED at ${place(setAt, symbols)} returns at ${place(address, symbols)} without CLD`;
      }
      if (op === RTI || op === 0x4c || op === 0x6c || op === 0) break;
      address += instructionAt(memory, address, 0, symbols).size;
    }
  }
  return undefined;
}

/**
 * ADC and SBC of the program in decimal mode, where the history proves that the routine did not ask for it: an interrupt
 * handler took D over from the interrupted program, or a routine returned with D set and nothing clears it afterwards.
 * D=1 alone proves nothing: a history can begin between SED and CLD. The ROMs use only the carry, which D does not change.
 */
function inheritedDecimal(flow: Flow, symbols: Symbols, memory: Uint8Array | undefined): Finding[] {
  // The program and each interrupt have their own D. `undefined` is the program.
  const setters = new Map<CallFrame | undefined, Executed>();
  const cleared = new Set<CallFrame | undefined>();
  for (let index = 0; index < flow.steps.length; index += 1) {
    const step = flow.steps[index]!;
    const context = interruptOf(flow, step);
    if (!(step.p & 0x08)) {
      setters.delete(context);
      cleared.add(context);
    }
    if (step.mnemonic === "SED") setters.set(context, step);
    if ((step.mnemonic !== "ADC" && step.mnemonic !== "SBC") || !(step.p & 0x08) || isSystemCode(step.pc, step.port ?? flow.port)) continue;
    const setter = setters.get(context);
    let source: string;
    if (context && !setter) {
      // Only a handler whose entry is recorded, and that never had D=0, is known to have it from the interrupted program.
      if (context.entry < 0 || cleared.has(context)) continue;
      const outer = context.parent > 0 ? interruptOf(flow, { ...step, frame: context.parent }) : undefined;
      const by = setters.get(outer);
      source = `${by ? `${at(by, symbols)} set it` : "it was set in the interrupted program"}, and an interrupt does not clear it: the handler needs CLD`;
    } else {
      const exit = setter && flow.frames[setter.frame]!.exit;
      if (setter && (exit === undefined || index <= exit)) continue;
      const next = flow.steps.slice(index).find((later) => (later.mnemonic === "SED" || later.mnemonic === "CLD") && interruptOf(flow, later) === context);
      if (next?.mnemonic === "CLD" || (memory && clearsDecimal(memory, step.pc, symbols))) continue;
      const known = setter ? `${at(setter, symbols)} set it and returned without CLD` : decimalLeftSet(memory, symbols);
      if (!known) continue;
      source = known;
    }
    return [{ kind: "decimal_mode", text: `${at(step, symbols)} calculates in decimal mode (D=1): ${source}.` }];
  }
  return [];
}

function banking(flow: Flow, symbols: Symbols): Finding[] {
  let setter: Executed | undefined;
  const findings = new Map<number, Finding>();
  for (const step of flow.steps) {
    const { port } = step;
    if (step.ea === 1 && step.access !== "load") setter = step;
    if (port === undefined || findings.size >= 3 || findings.has(step.pc)) continue;
    const by = setter ? `, set by ${at(setter, symbols)}` : "";
    // With bit 2 of $01 clear the CPU reads the character ROM there, which programs copy.
    const characterRom = (port & 7) >= 1 && (port & 7) <= 3 && step.access === "load";
    if (!seesChips(port) && !characterRom && step.mode === "absolute" && step.access && step.operand >= 0xd000 && step.operand < 0xe000) {
      const name = hardwareName(step.operand);
      findings.set(step.pc, { kind: "io_not_visible", text: `${at(step, symbols)} ${step.access === "load" ? "reads" : "writes"} RAM and not the chip${name ? ` (${name})` : ""}: $01 is $${hex2(port)}${by}, which hides the I/O area.` });
    } else if (!(port & 2) && (step.op === JSR || step.op === 0x4c) && step.operand >= 0xff81 && step.operand <= 0xfff3) {
      findings.set(step.pc, { kind: "kernal_not_visible", text: `${at(step, symbols)} calls the KERNAL while its ROM is switched out: $01 is $${hex2(port)}${by}.` });
    }
  }
  return [...findings.values()];
}

const RELOADS = new Set(["LDA", "LDX", "LDY", "PLA", "TXA", "TYA"]);

/** The main program loads a variable, changes it and stores it back while an interrupt handler also writes it. */
function races(flow: Flow, symbols: Symbols): Finding[] {
  const handlers = new Map<number, Executed>();
  /** Per interrupt and address: the byte that it found, and the one that it left. */
  const visits = new Map<CallFrame, Map<number, { found: number | undefined; last: Executed }>>();
  for (const step of flow.steps) {
    if (step.ea === undefined || !step.access || step.ea < 2 || step.ea >= 0xd000 || (step.ea >= 0x100 && step.ea <= 0x1ff)) continue;
    const frame = interruptOf(flow, step);
    if (!frame) continue;
    const places = visits.get(frame) ?? new Map<number, { found: number | undefined; last: Executed }>();
    visits.set(frame, places);
    const visit = places.get(step.ea);
    if (!visit) places.set(step.ea, { found: step.access === "load" ? step.value : undefined, last: step });
    else if (step.access !== "load") visit.last = step;
  }
  // A handler that saves a variable, uses it and puts the old value back disturbs nobody.
  for (const { found, last } of [...visits.values()].flatMap((places) => [...places.values()])) {
    if (last.access !== "load" && (found === undefined || found !== last.value)) handlers.set(last.ea!, last);
  }
  if (handlers.size === 0) return [];
  const findings = new Map<number, { finding: Finding; lost: boolean }>();
  const main = flow.steps.map((step, index) => ({ step, index })).filter(({ step }) => !interruptOf(flow, step));
  for (let i = 0; i < main.length; i += 1) {
    const { step: load, index: from } = main[i]!;
    if (load.access !== "load" || load.ea === undefined || !handlers.has(load.ea) || (load.p & 4)) continue;
    for (let j = i + 1; j < Math.min(i + 13, main.length); j += 1) {
      const { step: store, index: to } = main[j]!;
      // A new value in the register: the store resets a flag and does not write back what was loaded.
      if (RELOADS.has(store.mnemonic)) break;
      if (store.ea === load.ea && store.access === "load") break;
      if (store.ea !== load.ea || store.access !== "store") continue;
      const between = flow.steps.slice(from + 1, to).find((step) => step.ea === load.ea && step.access !== "load" && interruptOf(flow, step));
      const known = findings.get(load.ea);
      if (known && (known.lost || !between)) break;
      const handler = between ?? handlers.get(load.ea)!;
      findings.set(load.ea, {
        lost: between !== undefined,
        finding: {
          kind: between ? "lost_update" : "possible_race",
          text: `${place(load.ea, symbols)} is changed by the main program in several steps (${at(load, symbols)} ... ${at(store, symbols)}) with interrupts enabled, and by ${at(handler, symbols)} in an interrupt. ${between ? "The history shows an interrupt between the load and the store: its change was overwritten." : "That did not go wrong in the history, but an interrupt between the two would lose one change."} Protect it with SEI/CLI or use one INC/DEC.`,
        },
      });
      break;
    }
  }
  return [...findings.values()].sort((x, y) => Number(y.lost) - Number(x.lost)).slice(0, 2).map(({ finding }) => finding);
}

export interface HotLoop {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly passes: number;
  /** The loop only waits for memory that nothing in the history writes. */
  readonly hang?: string;
}

/** The loop in which the main program has spent the end of the history, or undefined. */
export function hotLoop(flow: Flow, symbols: Symbols, mayChange: (address: number, interruptsDisabled: boolean) => boolean = () => false): HotLoop | undefined {
  const main = flow.steps.filter((step) => !interruptOf(flow, step)).slice(-240);
  if (main.length < 24) return undefined;
  const latest = new Map<number, Executed>();
  for (const step of main) if (!latest.has(step.pc) || step.value !== undefined || !step.access) latest.set(step.pc, step);
  const distinct = [...latest.values()].sort((x, y) => x.pc - y.pc);
  if (distinct.length > 10) return undefined;
  const branch = [...main].reverse().find((step) => (isBranch(step.op) && branchTaken(step)) || step.op === 0x4c);
  if (!branch) return undefined;
  const last = flow.steps[flow.steps.length - 1]!;
  const passes = flow.steps.filter((step) => step.pc === branch.pc).length;
  const loads = distinct.filter((step) => step.access === "load" && step.ea !== undefined && !isIndexedRead(step));
  const writes = new Set(flow.steps.filter((step) => step.access !== "load" && step.ea !== undefined).map((step) => step.ea));
  const waits = loads.map((step) => {
    const hardware = step.ea! >= 0xd000 && step.ea! < 0xe000;
    const never = !hardware && !writes.has(step.ea) ? `; nothing in the recorded history writes it${last.p & 4 ? " and interrupts are disabled (I=1)" : ""}` : "";
    return `${place(step.ea!, symbols)}${step.value === undefined || hardware ? "" : `=$${hex2(step.value)}`}${never}`;
  });
  const waiting = passes >= 200 && loads.length > 0 && distinct.length <= 6 && distinct.every((step) => !step.access || step.access === "load") &&
    loads.every((step) => (step.ea! < 0xd000 || step.ea! >= 0xe000) && !writes.has(step.ea) && step.ea !== 0xc6 && !mayChange(step.ea!, (last.p & 4) !== 0));
  const handlers = flow.frames.filter(isInterrupt).length;
  const hang = !waiting ? undefined
    : `The program waits in ${place(distinct[0]!.pc, symbols)} for ${loads.map((step) => place(step.ea!, symbols)).join(", ")} to change, but ${last.p & 4 ? "interrupts are disabled (I=1), so no handler can write it" : handlers ? `none of the ${handlers} interrupt(s) in the history writes it` : "no interrupt ran in the history"}.`;
  const code = distinct.map((step) => instructionText(step, symbols)).join(" / ");
  return {
    start: distinct[0]!.pc, end: distinct[distinct.length - 1]!.pc, passes, ...(hang ? { hang } : {}),
    text: `${place(distinct[0]!.pc, symbols)}: ${code} (${passes} passes)${waits.length ? `. It reads ${[...new Set(waits)].join(", ")}` : ""}.`,
  };
}

const isIndexedRead = (step: Executed) => step.mode === "absoluteX" || step.mode === "absoluteY" || step.mode === "indirectY" || step.mode === "indirectX";

/**
 * Instructions of the loaded program that no longer hold their opcode, found by following the code from its entry, or
 * from `running` (places of the program that it executed) when it may have given up the memory of its start-up code.
 */
export function damagedCode(image: ProgramImage, memory: Uint8Array, symbols: Symbols, running: Iterable<number> = []): Finding[] {
  const original = new Uint8Array(0x10000);
  original.set(image.bytes, image.address);
  const end = image.address + image.bytes.length;
  const inside = (address: number) => address >= image.address && address < end;
  const seeds = image.reusesStart ? [...running].filter((address) => inside(address) && memory[address] === original[address]) : [image.entry];
  const seen = walkCode(original, seeds, 0x30, inside).keys();
  const changed = [...seen].filter((address) => memory[address] !== original[address]).sort((a, b) => a - b);
  if (changed.length === 0) return [];
  const first = changed[0]!;
  return [{
    kind: "code_overwritten",
    text: `The program's code was overwritten: ${changed.length} of its instructions no longer have their opcode, the first at ${place(first, symbols)} ($${hex2(original[first]!)} -> $${hex2(memory[first]!)}), the last at ${place(changed[changed.length - 1]!, symbols)}. Trace stores to this range with entry set to the program's start to see who does it.`,
  }];
}

/** What can go wrong but did not in the history. */
export const isPossibleOnly = ({ kind }: Finding) => kind === "possible_race" || kind === "possible_overrun";

/** All faults in the order in which they usually matter; see isPossibleOnly for those that are only possible. */
export function findFaults(flow: Flow, symbols: Symbols, memory?: Uint8Array, hardware: { readonly io?: Uint8Array; readonly chips?: ChipState; readonly image?: ProgramImage | undefined } = {}): Finding[] {
  return [
    ...oddReturns(flow, symbols),
    ...wildExecution(flow, symbols),
    ...unacknowledged(flow, symbols, hardware.chips),
    ...changedRegisters(flow, symbols),
    ...stackDrift(flow, symbols),
    ...banking(flow, symbols),
    ...inheritedDecimal(flow, symbols, memory),
    ...indexOverruns(flow, symbols, hardware.io, hardware.image),
    ...races(flow, symbols),
  ];
}
