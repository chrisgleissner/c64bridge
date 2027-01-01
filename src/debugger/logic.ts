/** Mistakes in the program's logic: loops without a way out, lost flags, pointers that an interrupt changes. */
import { branchTaken, hex2, hex4, isBranch, JSR, place, type CallFrame, type Executed, type Flow } from "./flow.js";
import { at, handlerName, interruptOf, isSystemCode, type Finding, type Symbols } from "./findings.js";
import { JMP_INDIRECT, type Code, type ProgramCode, isKernalInput } from "./code.js";

const COMPARES: Readonly<Record<string, "a" | "x" | "y">> = { CMP: "a", CPX: "x", CPY: "y" };
const COUNTS: Readonly<Record<string, readonly ["x" | "y", number]>> = { INX: ["x", 1], DEX: ["x", -1], INY: ["y", 1], DEY: ["y", -1] };
const SETS_ZN = new Set(["LDA", "LDX", "LDY", "TAX", "TAY", "TXA", "TYA", "TSX", "INX", "INY", "DEX", "DEY", "INC", "DEC", "AND", "ORA", "EOR", "PLA", "ASL", "LSR", "ROL", "ROR", "ADC", "SBC", "CMP", "CPX", "CPY", "BIT", "PLP"]);
const SETS_C = new Set(["CMP", "CPX", "CPY", "CLC", "SEC", "ASL", "LSR", "ROL", "ROR", "ADC", "SBC", "PLP", "DCP", "ISC", "SLO", "RLA", "SRE", "RRA", "ANC", "ALR", "ARR", "SBX", "AXS"]);
const USES_C = new Set(["ADC", "SBC", "ROL", "ROR", "PHP", "BCC", "BCS"]);
const isChip = (address: number | undefined) => address !== undefined && address >= 0xd000 && address < 0xe000;

/** JMP ($xxFF) takes the high byte of its target from the start of the same page. */
function indirectWrap(flow: Flow, symbols: Symbols): Finding[] {
  const index = flow.steps.findIndex((step) => step.op === JMP_INDIRECT && (step.operand & 0xff) === 0xff);
  if (index < 0) return [];
  const step = flow.steps[index]!;
  const next = flow.steps[index + 1];
  return [{
    kind: "indirect_jump_wraps",
    text: `${at(step, symbols)} reads the high byte of its target from $${hex4(step.operand & 0xff00)}, not from $${hex4((step.operand + 1) & 0xffff)}: the 6502 does not cross the page there${next ? `. It went to ${place(next.pc, symbols)}` : ""}. Move the vector so that it does not start at $xxFF.`,
  }];
}

/** Whether the carry of a compare still matters on a path from `from`. */
function carryUsed(code: Code, from: number, depth = 12): boolean {
  let address = from;
  for (let count = 0; count < depth; count += 1) {
    const step = code.get(address);
    if (!step) return false;
    if (USES_C.has(step.mnemonic)) return true;
    if (SETS_C.has(step.mnemonic) || step.op === JSR) return false;
    if (isBranch(step.op) && step.operand > step.pc && carryUsed(code, step.operand, depth - count - 1)) return true;
    if (step.op === 0x4c) address = step.operand;
    else if (step.op === 0x60 || step.op === 0x40 || step.op === 0 || step.op === JMP_INDIRECT) return false;
    else address += step.size;
  }
  return false;
}

/** CMP, then an instruction that sets the same flag again, then the branch: the compare has no effect. */
function lostCompare(code: Code, executed: ReadonlySet<number>, symbols: Symbols): Finding[] {
  const findings: Finding[] = [];
  for (const compare of code.values()) {
    // An unlabelled zero-page compare is a common way to wait three cycles; a compare with a chip may be an acknowledge.
    const meant = compare.mode === "immediate" || (compare.access !== undefined && symbols.has(compare.operand) && !isChip(compare.operand));
    if (!COMPARES[compare.mnemonic] || !meant || !executed.has(compare.pc)) continue;
    let setter: Executed | undefined;
    let address = compare.pc + compare.size;
    for (let count = 0; count < 5; count += 1) {
      const step = code.get(address);
      if (!step || step.op === JSR || step.op === 0x4c) break;
      if (isBranch(step.op)) {
        const carry = step.mnemonic === "BCC" || step.mnemonic === "BCS";
        if (!setter || (carry && !SETS_C.has(setter.mnemonic)) || step.mnemonic === "BVC" || step.mnemonic === "BVS") break;
        const alive = !SETS_C.has(setter.mnemonic) && (carryUsed(code, step.operand) || carryUsed(code, step.pc + step.size));
        if (!alive) findings.push({
          kind: "compare_without_effect",
          text: `${at(compare, symbols)} has no effect: ${at(setter, symbols)} sets the flags again before ${at(step, symbols)} tests them. The branch follows the result of ${setter.mnemonic}. Put the compare directly before the branch.`,
        });
        break;
      }
      if (!setter && USES_C.has(step.mnemonic)) break;
      if (!setter && SETS_ZN.has(step.mnemonic)) setter = step;
      else if (setter && USES_C.has(step.mnemonic) && !SETS_C.has(setter.mnemonic)) break;
      else if (setter && SETS_ZN.has(step.mnemonic)) setter = step;
      address += step.size;
    }
  }
  return findings.slice(0, 2);
}

function valuesText(values: readonly number[]): string {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  if (sorted.length <= 3) return `was always ${sorted.map((value) => `$${hex2(value)}`).join(" or ")}`;
  const parity = sorted.every((value) => value % 2 === 0) ? ", all even" : sorted.every((value) => value % 2 === 1) ? ", all odd" : "";
  return `took ${sorted.length} values, $${hex2(sorted[0]!)}-$${hex2(sorted[sorted.length - 1]!)}${parity}`;
}

const NEVER: Readonly<Record<string, string>> = {
  BNE: "is never equal", BEQ: "is always equal", BCS: "is never below", BCC: "is never reached", BPL: "never gives a negative result", BMI: "always gives a negative result",
};

/** Whether `step` runs in the call `frame` or in a routine called from there. */
function calledFrom(flow: Flow, step: Executed, frame: number): boolean {
  let index = step.frame;
  while (index > frame) index = flow.frames[index]!.parent;
  return index === frame;
}

const INDEXED: Readonly<Record<"X" | "Y", ReadonlySet<string>>> = {
  X: new Set(["zeroPageX", "absoluteX", "indirectX"]), Y: new Set(["zeroPageY", "absoluteY", "indirectY"]),
};
const REGISTER_SOURCES: Readonly<Record<"X" | "Y", ReadonlySet<string>>> = { X: new Set(["LDX", "TAX", "TSX", "LAX"]), Y: new Set(["LDY", "TAY"]) };

/**
 * The instruction that gives an index register the same value in every pass of a loop, `pass` being its last one. Only
 * a plain loop over a table counts: without calls and other exits, and with an index that nothing outside changes.
 */
function setAgain(flow: Flow, code: ProgramCode, pass: readonly Executed[], name: string): Executed | undefined {
  if (name !== "X" && name !== "Y") return undefined;
  const branch = pass[pass.length - 1]!;
  const outside = (address: number) => address < branch.operand || address > branch.pc;
  if (pass.some((step) => step.op === JSR || (isBranch(step.op) && step !== branch && outside(step.operand)))) return undefined;
  if (!pass.some((step) => INDEXED[name].has(step.mode))) return undefined;
  const source = [...pass].reverse().find((step) => REGISTER_SOURCES[name].has(step.mnemonic));
  const written = (address: number | undefined) => address === undefined
    || flow.steps.some((step) => step.ea === address && step.access !== "load") || [...code.handlers.values()].some((step) => step.ea === address && step.access !== "load");
  return source && pass.some((step) => step.access === "load" && written(step.ea)) ? undefined : source;
}

/** The loop at the end of the history whose closing branch is always taken although the counted values repeat. */
function endlessLoop(flow: Flow, code: ProgramCode, symbols: Symbols): Finding[] {
  const main = flow.steps.filter((step) => !interruptOf(flow, step));
  const seen = new Set<number>();
  // What an interrupt writes can still get the value that the loop waits for.
  const shared = new Set<number>();
  for (const step of flow.steps) if (step.ea !== undefined && step.access !== "load" && interruptOf(flow, step)) shared.add(step.ea);
  for (const step of code.handlers.values()) if (step.access !== undefined && step.access !== "load" && !INDIRECT.has(step.mode)) shared.add(step.operand);
  for (let end = main.length - 1; end >= Math.max(0, main.length - 300); end -= 1) {
    const branch = main[end]!;
    if (!isBranch(branch.op) || seen.has(branch.pc) || !NEVER[branch.mnemonic] || isSystemCode(branch.pc, branch.port ?? flow.port)) continue;
    seen.add(branch.pc);
    if (branch.operand >= branch.pc || !branchTaken(branch)) continue;
    const values: number[] = [];
    let source: Executed | undefined;
    let hardware = false;
    let start = end;
    for (let index = end; index > 0; index -= 1) {
      const step = main[index]!;
      // Only one uninterrupted run of the loop counts: an earlier one may have ended through another exit.
      if (!calledFrom(flow, step, branch.frame) || (step.frame === branch.frame && (step.pc < branch.operand || step.pc > branch.pc))) break;
      if (values.length === 1) start = index;
      hardware ||= step.access === "load" && step.ea !== undefined && (isChip(step.ea) || isKernalInput(step.ea) || shared.has(step.ea));
      if (step.pc !== branch.pc) continue;
      if (!branchTaken(step)) break;
      const carry = step.mnemonic === "BCC" || step.mnemonic === "BCS";
      let from = index - 1;
      while (from >= 0 && index - from < 6 && !(carry ? SETS_C : SETS_ZN).has(main[from]!.mnemonic)) from -= 1;
      const setter = main[from];
      if (!setter || (source && setter.pc !== source.pc)) break;
      source = setter;
      const count = COUNTS[setter.mnemonic];
      const register = COMPARES[setter.mnemonic];
      if (count) values.push((setter[count[0]] + count[1]) & 0xff);
      else if (register) values.push(setter[register]);
      else break;
    }
    const distinct = new Set(values).size;
    // Twice round without a hit proves it; a value read from a chip or from memory that others write can still change.
    if (!source || hardware || values.length < Math.max(16, distinct * 2)) continue;
    const limit = source.access ? source.ea : undefined;
    if (limit !== undefined && flow.steps.some((step) => step.ea === limit && step.access !== "load")) continue;
    const name = (COMPARES[source.mnemonic] ?? COUNTS[source.mnemonic]![0]).toUpperCase();
    const again = distinct < 2 ? setAgain(flow, code, main.slice(start, end + 1), name) : undefined;
    if (distinct < 2 && !again) continue;
    const what = COUNTS[source.mnemonic] && branch.mnemonic === "BNE" ? "never gives 0" : NEVER[branch.mnemonic]!;
    return [{
      kind: "loop_without_end",
      text: `${at(source, symbols)} ${what}, so ${at(branch, symbols)} never leaves the loop: ${name} ${valuesText(values)}, in ${values.length} passes.${again ? ` ${at(again, symbols)} sets ${name} again in every pass.` : ""}`,
    }];
  }
  return [];
}

const INDIRECT = new Set(["indirectX", "indirectY"]);

interface Overwrite { readonly step: Executed; readonly from: number; readonly value: number | undefined; readonly handler: CallFrame }

/** Zero-page bytes that an interrupt handler set for its own use, without having read them, and that it left changed. */
function overwrites(flow: Flow, frame: CallFrame): Map<number, Overwrite> {
  const loaded = new Set<number>();
  const stored = new Map<number, Overwrite & { reused: boolean }>();
  for (let index = frame.entry; index <= frame.exit!; index += 1) {
    const step = flow.steps[index]!;
    if (isSystemCode(step.pc, step.port ?? flow.port)) continue;
    const uses = INDIRECT.has(step.mode) ? [step.operand, (step.operand + 1) & 0xff] : step.access !== "store" && step.ea !== undefined ? [step.ea] : [];
    for (const address of uses) {
      const known = stored.get(address);
      if (known) known.reused = true;
      else loaded.add(address);
    }
    if (step.ea === undefined || step.access === "load" || step.access === undefined || step.ea < 2 || step.ea > 0xff) continue;
    const known = stored.get(step.ea);
    stored.set(step.ea, { step: known?.step ?? step, from: known?.from ?? index, reused: known?.reused ?? false, value: step.value, handler: frame });
  }
  // A byte that the handler reads first is saved and restored, or shared with the main program on purpose.
  return new Map([...stored].filter(([address, { reused }]) => reused && !loaded.has(address)));
}

/**
 * An interrupt handler uses a zero-page pointer or temporary of the main program and does not put it back. It is a fault
 * when the history shows that the main program set a pointer, the handler changed it and the main program used it. What
 * the history only makes possible, and a plain byte, which may be a message from the handler, is a remark.
 */
function handlerClash(flow: Flow, symbols: Symbols): { readonly faults: Finding[]; readonly remarks: Finding[] } {
  const byExit = new Map<number, Map<number, Overwrite>>();
  const everywhere = new Map<number, Overwrite>();
  for (const frame of flow.frames) {
    if ((frame.kind !== "irq" && frame.kind !== "nmi") || frame.entry < 0 || frame.exit === undefined) continue;
    const changed = overwrites(flow, frame);
    byExit.set(frame.exit, changed);
    for (const [address, entry] of changed) if (!everywhere.has(address)) everywhere.set(address, entry);
  }
  if (everywhere.size === 0) return { faults: [], remarks: [] };

  const faults = new Map<number, Finding>();
  const remarks = new Map<number, Finding>();
  /** Last store of the main program, how many there were, and what a handler has written over it since. */
  const own = new Map<number, { setter: Executed; count: number; value: number | undefined; clash?: Overwrite }>();
  const report = (into: Map<number, Finding>, base: number, text: string) => { if (!into.has(base)) into.set(base, { kind: "handler_changes_main_data", text }); };
  for (const [index, step] of flow.steps.entries()) {
    for (const [address, entry] of byExit.get(index) ?? []) {
      const known = own.get(address);
      if (known && entry.value !== undefined && known.value !== undefined && entry.value !== known.value) known.clash = entry;
      else if (known) known.clash = undefined;
    }
    if (interruptOf(flow, step) || isSystemCode(step.pc, step.port ?? flow.port)) continue;
    const pointer = INDIRECT.has(step.mode);
    for (const address of pointer ? [step.operand, (step.operand + 1) & 0xff] : step.access !== "store" && step.ea !== undefined ? [step.ea] : []) {
      const known = own.get(address);
      const entry = everywhere.get(address);
      if (!known || !entry) continue;
      const base = pointer ? step.operand : address;
      const start = (by: Overwrite) => `The ${handlerName(flow, by.handler, symbols)} overwrites ${place(address, symbols)} (${at(by.step, symbols)}), which the main program sets with ${at(known.setter, symbols)}`;
      const advice = `Use another address than $${hex2(base)} in the handler, or save and restore it.`;
      if (pointer && known.clash) report(faults, base, `${start(known.clash)} and uses as a pointer in ${at(step, symbols)}. After an interrupt between the two the main program went on with the handler's value. ${advice}`);
      else if (known.clash && known.count > 1) report(remarks, base, `${start(known.clash)} and reads again with ${at(step, symbols)}. After an interrupt between the two it got the handler's value. If that is not meant as a message to the main program: ${advice}`);
      // The handler was already active, and the interrupt can come here.
      else if (pointer && index > entry.from && (step.p & 4) === 0) report(remarks, base, `${start(entry)} and uses as a pointer in ${at(step, symbols)}. No interrupt came between the two in the history, but it can. ${advice}`);
    }
    if (step.ea !== undefined && step.ea < 0x100 && step.access !== "load" && step.access !== undefined) {
      const known = own.get(step.ea);
      own.set(step.ea, step.access === "store" || !known ? { setter: step, count: (known?.count ?? 0) + 1, value: step.value } : { ...known, value: step.value });
    }
  }
  for (const base of faults.keys()) remarks.delete(base);
  return { faults: [...faults.values()].slice(0, 2), remarks: [...remarks.values()].slice(0, 2) };
}

const COMPARE_ENDS = new Set(["BCC", "BCS", "BMI", "BPL", "BVC", "BVS"]);

/** The next instruction of the program, past an interrupt that came in between. */
function nextInProgram(flow: Flow, index: number): Executed | undefined {
  for (let next = index + 1; next < flow.steps.length; next += 1) if (!interruptOf(flow, flow.steps[next]!)) return flow.steps[next];
  return undefined;
}

const SHIFTS = new Set(["ASL", "LSR", "ROL", "ROR"]);

/** ADC or SBC with a carry that nothing in the program has prepared. */
function strayCarry(flow: Flow, symbols: Symbols, complete: boolean): Finding[] {
  let setter: Executed | undefined;
  let known = !complete;
  let tested = false;
  for (const [index, step] of flow.steps.entries()) {
    if (interruptOf(flow, step)) continue;
    if (isSystemCode(step.pc, step.port ?? flow.port)) { known = true; setter = undefined; continue; }
    if (step.mnemonic === "BCC" || step.mnemonic === "BCS") tested = true;
    if (step.mnemonic === "ADC" || step.mnemonic === "SBC") {
      const add = step.mnemonic === "ADC";
      const wrong = ((step.p & 1) !== 0) === add;
      const remedy = add ? "CLC" : "SEC";
      if (!known) return [{ kind: "carry_not_set", text: `${at(step, symbols)} uses the carry as it was before the program started: there is no ${remedy} before it, so the result can be 1 off.` }];
      // CMP low, SBC high and a branch is the 16-bit compare; it needs the carry of the CMP.
      const next = step.mnemonic === "SBC" ? nextInProgram(flow, index) : undefined;
      const compares = step.mnemonic === "SBC" && (!next || COMPARE_ENDS.has(next.mnemonic));
      // What a shift in another routine leaves is a leftover, unless the operand 0 shows that only the carry is to be added.
      const leftover = setter && (COMPARES[setter.mnemonic] || (SHIFTS.has(setter.mnemonic) && setter.frame !== step.frame && !(step.mode === "immediate" && step.operand === 0)));
      if (setter && leftover && wrong && !tested && !compares) return [{ kind: "carry_not_set", text: `${at(step, symbols)} uses the carry that ${at(setter, symbols)} left (C=${step.p & 1}): the result is 1 off unless that is meant. Use ${remedy} before it.` }];
    }
    if (SETS_C.has(step.mnemonic)) { setter = step; known = true; tested = false; }
  }
  return [];
}

/** A pointer whose low byte ran over while the high byte stayed: `INC ptr` without `BNE / INC ptr+1`. */
function pointerWrap(flow: Flow, symbols: Symbols): Finding[] {
  const wrapped = new Map<number, Executed>();
  const steps = flow.steps;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (interruptOf(flow, step) || isSystemCode(step.pc, step.port ?? flow.port)) continue;
    if (step.ea !== undefined && step.access !== undefined && step.access !== "load") {
      wrapped.delete(step.ea);
      wrapped.delete(step.ea - 1);
      const after = steps[index + 1];
      if (step.mnemonic === "INC" && step.ea < 0xff && after !== undefined && after.frame === step.frame && (after.p & 2) !== 0) wrapped.set(step.ea, step);
    }
    const increment = step.mode === "indirectY" ? wrapped.get(step.operand) : undefined;
    if (increment) {
      return [{ kind: "pointer_without_carry", text: `${at(increment, symbols)} went from $FF to $00, but $${hex4(increment.ea! + 1)} did not change before ${at(step, symbols)} used the pointer: it starts again in the same page. Unless that is meant, add BNE and INC $${hex2(increment.ea! + 1)} after it.` }];
    }
  }
  return [];
}

/**
 * The low byte of a pointer gets a sum that carried, or a difference that borrowed, and the pointer is used before the
 * high byte changes. A program that tests the carry, or that writes the high byte first, has thought of it.
 */
function pointerCarry(flow: Flow, symbols: Symbols): Finding[] {
  /** The sum in A, and the instruction whose carry is the present one. */
  let sum: { readonly step: Executed; readonly stored: Set<number> } | undefined;
  let carry: Executed | undefined;
  const short = new Map<number, { readonly store: Executed; readonly sum: Executed }>();
  for (const step of flow.steps) {
    if (interruptOf(flow, step)) continue;
    if (isSystemCode(step.pc, step.port ?? flow.port)) { sum = carry = undefined; continue; }
    if (step.mnemonic === "BCC" || step.mnemonic === "BCS") {
      for (const [address, entry] of short) if (entry.sum === carry) short.delete(address);
      sum = undefined;
    }
    if (step.ea !== undefined && step.access !== undefined && step.access !== "load") {
      short.delete(step.ea);
      short.delete(step.ea - 1);
      const over = sum && (step.p & 1) === (sum.step.mnemonic === "ADC" ? 1 : 0);
      if (sum && over && step.mnemonic === "STA" && step.ea < 0xff && !sum.stored.has(step.ea + 1)) short.set(step.ea, { store: step, sum: sum.step });
      sum?.stored.add(step.ea);
    }
    const found = step.mode === "indirectY" ? short.get(step.operand) : undefined;
    if (found) {
      const add = found.sum.mnemonic === "ADC";
      return [{ kind: "pointer_without_carry", text: `${at(found.store, symbols)} stores the low byte of a ${add ? "sum that carried" : "difference that borrowed"} (${at(found.sum, symbols)}), but $${hex4(found.store.ea! + 1)} did not change before ${at(step, symbols)} used the pointer: it is 256 too ${add ? "low" : "high"} unless that is meant. Use ${found.sum.mnemonic} #0 on the high byte as well.` }];
    }
    if (step.mnemonic === "ADC" || step.mnemonic === "SBC") { sum = { step, stored: new Set() }; carry = step; }
    else if (SETS_C.has(step.mnemonic)) sum = carry = undefined;
    else if (LOADS_A.has(step.mnemonic)) sum = undefined;
  }
  return [];
}

/** What puts something else than the sum into A. The carry of the sum stays, but the next store is not of its low byte. */
const LOADS_A = new Set(["LDA", "TXA", "TYA", "PLA", "AND", "ORA", "EOR"]);

/** The latches of the sprite collisions are cleared by reading: a second read soon after a hit gets 0. */
function collisionReadTwice(flow: Flow, symbols: Symbols): Finding[] {
  const before = new Map<number, { readonly step: Executed; readonly value: number }>();
  for (const [index, step] of flow.steps.entries()) {
    if (step.access !== "load" || (step.ea !== 0xd01e && step.ea !== 0xd01f)) continue;
    const register = COLLISION_LOADS[step.mnemonic];
    const next = flow.steps[index + 1];
    const value = register && next && next.pc === step.pc + step.size ? next[register] : undefined;
    const first = before.get(step.ea);
    if (first && first.step.pc !== step.pc && first.value !== 0 && (value === undefined || value === 0) && step.cycle - first.step.cycle < SOON) {
      return [{ kind: "collision_read_twice", text: `$${hex4(step.ea)} is read twice for one look at the collisions, and reading clears it: ${at(first.step, symbols)} got $${hex2(first.value)}, ${at(step, symbols)} ${step.cycle - first.step.cycle} cycles later gets 0. Use one read per frame and keep its value.` }];
    }
    if (value === undefined) before.delete(step.ea); else before.set(step.ea, { step, value });
  }
  return [];
}

const COLLISION_LOADS: Readonly<Record<string, "a" | "x" | "y">> = { LDA: "a", LDX: "x", LDY: "y" };
/** Cycles within which a second read belongs to the same look at the collisions: ten lines, less than a sprite is high. */
const SOON = 630;

export interface LogicFindings {
  readonly faults: readonly Finding[];
  /** Often a mistake, sometimes intended. */
  readonly remarks: readonly Finding[];
}

export function findLogicFaults(flow: Flow, code: ProgramCode, symbols: Symbols, complete: boolean): LogicFindings {
  const executed = new Set(flow.steps.map((step) => step.pc));
  const clash = handlerClash(flow, symbols);
  return {
    faults: [
      ...indirectWrap(flow, symbols),
      ...clash.faults,
      ...endlessLoop(flow, code, symbols),
      ...lostCompare(new Map([...code.handlers, ...code.main]), executed, symbols),
    ],
    remarks: [...clash.remarks, ...strayCarry(flow, symbols, complete), ...pointerWrap(flow, symbols), ...pointerCarry(flow, symbols), ...collisionReadTwice(flow, symbols)],
  };
}
