import { analyzeCycles, type CycleBlock } from "6502-toolkit/cycleAnalysis";
import { OPCODES_BY_BYTE, type OpcodeAddressingMode } from "6502-toolkit/opcodeInventory";
import type { DiagnosticsResult, ListingEntry } from "../../tools/translation/assembler.js";

/** Rule names accepted by `rules`. */
export const LINT_RULES = [
  "page-cross-branch",
  "irq-no-save",
  "irq-no-restore",
  "irq-no-ack",
  "irq-no-rti",
  "zp-shared",
  "rom-write",
  "smc-under-rom",
  "sei-no-cli",
  "kernal-banked-out",
] as const;
export type LintRule = (typeof LINT_RULES)[number];

export interface LintFinding {
  readonly rule: LintRule | "assembly-error";
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface LintBlock {
  readonly name: string | undefined;
  readonly file: string;
  readonly line: number;
  readonly minCycles: number;
  readonly maxCycles: number;
  readonly pageCrossBranches: number;
}

export interface LintResult {
  readonly findings: readonly LintFinding[];
  readonly handlers: readonly string[];
  readonly blocks: readonly LintBlock[];
  /** True when findings or blocks were cut at the caps. */
  readonly truncated: boolean;
}

export const MAX_FINDINGS = 500;
export const MAX_BLOCKS = 500;

export type LintInput = Pick<DiagnosticsResult, "listing" | "symbols">;
export interface LintOptions {
  readonly rules?: readonly LintRule[];
  /** Source text per file name, used for the `; @timed` and `; @irq` markers of lines that carry no listing entry. */
  readonly sourceLines?: (file: string, line: number) => string | undefined;
}

interface Instr {
  readonly entry: ListingEntry;
  readonly op: string;
  readonly mode: OpcodeAddressingMode;
  /** Operand address for zero-page and absolute modes, immediate value for immediate. */
  readonly operand: number | undefined;
  readonly length: number;
  readonly next: number;
  readonly index: number;
}

const VECTOR_ADDRESSES = new Set([0x0314, 0x0315, 0x0318, 0x0319, 0xfffa, 0xfffb, 0xfffe, 0xffff]);
/** NMI vectors: an NMI handler has no raster interrupt to acknowledge. */
const NMI_VECTORS = new Set([0x0318, 0x0319, 0xfffa, 0xfffb]);
const STORE_OPS = new Set(["STA", "STX", "STY"]);
const RMW_OPS = new Set(["INC", "DEC", "ASL", "LSR", "ROL", "ROR"]);
const A_WRITES = new Set(["LDA", "ADC", "SBC", "AND", "ORA", "EOR", "PLA", "TXA", "TYA"]);
const X_WRITES = new Set(["LDX", "TAX", "INX", "DEX", "TSX"]);
const Y_WRITES = new Set(["LDY", "TAY", "INY", "DEY"]);
const STACK_OPS = new Set(["PHA", "PLA", "PHP", "PLP", "TXS"]);
const BRANCHES = new Set(["BPL", "BMI", "BVC", "BVS", "BCC", "BCS", "BNE", "BEQ"]);

const NOP = 0xea;

function decode(listing: readonly ListingEntry[]): Instr[] {
  const out: Instr[] = [];
  listing.forEach((entry, index) => {
    // A run of NOPs is often written as data (`.fill 12, $ea`), and the code goes on behind it.
    if (entry.cycles === undefined && entry.bytes.length > 0 && entry.bytes.every((byte) => byte === NOP)) {
      out.push({ entry, op: "NOP", mode: "implied", operand: undefined, length: entry.byteCount, next: entry.address + entry.byteCount, index });
      return;
    }
    if (entry.cycles === undefined || entry.bytes.length === 0) return;
    const info = OPCODES_BY_BYTE[entry.bytes[0]!];
    if (!info) return;
    const b1 = entry.bytes[1] ?? 0;
    const b2 = entry.bytes[2] ?? 0;
    let operand: number | undefined;
    switch (info.mode) {
      case "immediate": case "zeroPage": case "zeroPageX": case "zeroPageY": operand = b1; break;
      case "absolute": case "absoluteX": case "absoluteY": case "indirect": operand = b1 | (b2 << 8); break;
      case "relative": operand = (entry.address + 2 + (b1 > 127 ? b1 - 256 : b1)) & 0xffff; break;
      default: operand = undefined;
    }
    out.push({ entry, op: info.mnemonic, mode: info.mode, operand, length: entry.byteCount, next: entry.address + entry.byteCount, index });
  });
  return out;
}

/** Address of a non-indexed zero-page or absolute memory operand. */
function direct(i: Instr): number | undefined {
  return (i.mode === "zeroPage" || i.mode === "absolute") ? i.operand : undefined;
}

function writesMemory(i: Instr): boolean {
  return STORE_OPS.has(i.op) || (RMW_OPS.has(i.op) && i.mode !== "accumulator");
}

const isExit = (i: Instr) => i.op === "RTI" || i.op === "RTS" || i.op === "JMP";
const hex = (n: number, width = 4) => `$${n.toString(16).toUpperCase().padStart(width, "0")}`;

const KERNAL_IRQ_TAIL = new Set([0xea31, 0xea7e, 0xea81, 0xfebc, 0xff48]);
const ROTATES = new Set(["ASL", "LSR", "ROL", "ROR"]);
const writesA = (i: Instr) => A_WRITES.has(i.op) || (ROTATES.has(i.op) && i.mode === "accumulator");
/** Zero-page or absolute operand, with a known base for indexed absolute modes. */
const target = (i: Instr): number | undefined =>
  (i.mode === "zeroPage" || i.mode === "absolute" || i.mode === "absoluteX" || i.mode === "absoluteY") ? i.operand : undefined;

/**
 * How a handler is entered. `kernal`: only through $0314, after the KERNAL has pushed A, X and Y. `direct`: only through a hardware
 * vector, $0318 (the KERNAL pushes nothing there) or a marker. `mixed`: through both, so its stack is not checked.
 */
type Entry = "kernal" | "direct" | "mixed";
interface Handler { readonly name: string; readonly start: Instr; readonly body: Instr[]; readonly entry: Entry; readonly nmiOnly: boolean }
interface Path { readonly instrs: Instr[]; readonly exit: "rti" | "rts" | "jmp" | "none"; readonly jumpTarget?: number }

function collectBody(all: readonly Instr[], from: number): Instr[] {
  const body: Instr[] = [];
  let farthest = 0;
  for (let k = from; k < all.length; k++) {
    const i = all[k]!;
    if (k > from && all[k - 1]!.next !== i.entry.address) break;
    body.push(i);
    if (BRANCHES.has(i.op) && i.operand !== undefined && i.operand > i.entry.address) farthest = Math.max(farthest, i.operand);
    if (isExit(i) && i.next > farthest) break;
  }
  return body;
}

/** The instructions of a body and of the program's own code that it calls or jumps to. */
function reachable(all: readonly Instr[], body: readonly Instr[]): Set<Instr> {
  const found = new Set(body);
  // A set visits what is added during the iteration.
  for (const i of found) {
    if ((i.op !== "JSR" && i.op !== "JMP") || i.mode !== "absolute") continue;
    const from = all.findIndex((other) => other.entry.address === i.operand);
    if (from >= 0 && !found.has(all[from]!)) for (const other of collectBody(all, from)) found.add(other);
  }
  return found;
}

const MAX_PATHS = 256;
/** Every control-flow path through a body from its first instruction to an exit; loops are cut. */
function pathsOf(body: readonly Instr[]): Path[] {
  const byAddress = new Map(body.map((i, k) => [i.entry.address, k] as const));
  const out: Path[] = [];
  const walk = (k: number, trail: Instr[], seen: Set<number>) => {
    if (out.length >= MAX_PATHS) return;
    if (k >= body.length || seen.has(k)) { out.push({ instrs: trail, exit: "none" }); return; }
    const i = body[k]!;
    const here = [...trail, i];
    const nextSeen = new Set(seen).add(k);
    if (i.op === "RTI") out.push({ instrs: here, exit: "rti" });
    else if (i.op === "RTS") out.push({ instrs: here, exit: "rts" });
    else if (i.op === "JMP") {
      const inside = i.mode === "absolute" && i.operand !== undefined ? byAddress.get(i.operand) : undefined;
      if (inside !== undefined) walk(inside, here, nextSeen);
      else out.push({ instrs: here, exit: "jmp", ...(i.mode === "absolute" && i.operand !== undefined ? { jumpTarget: i.operand } : {}) });
    } else if (BRANCHES.has(i.op)) {
      const taken = i.operand === undefined ? undefined : byAddress.get(i.operand);
      if (taken !== undefined) walk(taken, here, nextSeen); else out.push({ instrs: here, exit: "none" });
      walk(k + 1, here, nextSeen);
    } else walk(k + 1, here, nextSeen);
  };
  if (body.length > 0) walk(0, [], new Set());
  return out;
}

function findHandlers(all: readonly Instr[], symbols: ReadonlyMap<string, number>, marked: (e: ListingEntry) => boolean): Handler[] {
  const addresses = new Map<number, { name: string; entry: Entry; nmiOnly: boolean }>();
  const note = (address: number, name: string, entry: Entry | undefined, nmi: boolean) => {
    const old = addresses.get(address);
    // A marker alone does not say how the handler is entered.
    const merged = old && entry && old.entry !== entry ? "mixed" : entry ?? old?.entry ?? "direct";
    addresses.set(address, { name, entry: merged, nmiOnly: nmi && (old?.nmiOnly ?? true) });
  };
  all.forEach((i, k) => {
    if (STORE_OPS.has(i.op) && i.mode === "absolute" && i.operand !== undefined && VECTOR_ADDRESSES.has(i.operand)) {
      const entry = i.operand === 0x0314 || i.operand === 0x0315 ? "kernal" : "direct";
      const nmi = NMI_VECTORS.has(i.operand!);
      // The handler address is the operand of the most recent instruction that set the stored register
      // (LDA for STA, LDX for STX, LDY for STY), when that is an immediate #< or #> of a label.
      // One TXA or TYA is followed back to the load of X or Y.
      let writers = i.op === "STA" ? A_WRITES : i.op === "STX" ? X_WRITES : Y_WRITES;
      let followed = false;
      for (let back = k - 1; back >= Math.max(0, k - 16); back--) {
        const prev = all[back]!;
        if (!writers.has(prev.op)) continue;
        if (!followed && (prev.op === "TXA" || prev.op === "TYA")) {
          writers = prev.op === "TXA" ? X_WRITES : Y_WRITES;
          followed = true;
          continue;
        }
        const m = prev.op.startsWith("LD") ? /#\s*[<>]\s*([A-Za-z_.@][\w.@]*)/.exec(prev.entry.text) : null;
        const address = m ? symbols.get(m[1]!) : undefined;
        if (address !== undefined) note(address, m![1]!, entry, nmi);
        break;
      }
    }
    if (i.entry.labels && marked(i.entry)) note(i.entry.address, i.entry.labels[0]!, undefined, false);
  });
  const handlers: Handler[] = [];
  for (const [address, info] of addresses) {
    const from = all.findIndex((i) => i.entry.address === address);
    if (from >= 0) handlers.push({ name: info.name, start: all[from]!, body: collectBody(all, from), entry: info.entry, nmiOnly: info.nmiOnly });
  }
  return handlers;
}

type Register = "A" | "X" | "Y";
const LOADS: Readonly<Record<string, Register>> = { LDA: "A", LDX: "X", LDY: "Y" };
const STORES: Readonly<Record<string, Register>> = { STA: "A", STX: "X", STY: "Y" };
const TRANSFERS: Readonly<Record<string, readonly [Register, Register]>> = { TXA: ["X", "A"], TYA: ["Y", "A"], TAX: ["A", "X"], TAY: ["A", "Y"] };
/** Addresses whose stored value is not a copy to load back: I/O registers and the hardware vectors. */
const isDevice = (address: number) => (address >= 0xd000 && address <= 0xdfff) || address >= 0xfffa;

/**
 * The path with the program's own subroutines in place of their calls, so that a save in one of them is seen. A subroutine with
 * branches, jumps or work on the stack is left out, and with it the registers that it loads or stores: these are `unknown`.
 */
function withSubroutines(all: readonly Instr[], path: readonly Instr[], depth = 0): { instrs: Instr[]; unknown: Set<Register> } {
  const instrs: Instr[] = [];
  const unknown = new Set<Register>();
  for (const i of path) {
    const from = i.op === "JSR" ? all.findIndex((other) => other.entry.address === i.operand) : -1;
    if (from < 0) {
      if (i.op !== "JSR") instrs.push(i);
      continue;
    }
    const body = collectBody(all, from);
    const simple = depth < 4 && body[body.length - 1]!.op === "RTS" && !body.some((other) => BRANCHES.has(other.op) || other.op === "JMP" || STACK_OPS.has(other.op));
    if (!simple) {
      for (const other of reachable(all, body)) for (const register of [LOADS[other.op], STORES[other.op]]) if (register) unknown.add(register);
      continue;
    }
    const inner = withSubroutines(all, body.slice(0, -1), depth + 1);
    instrs.push(...inner.instrs);
    for (const register of inner.unknown) unknown.add(register);
  }
  return { instrs, unknown };
}

/**
 * Follows the values that A, X and Y have at the entry of a handler through registers, stack and memory along one path to RTI.
 * `missing`: registers that end with another value and were never saved. `unrestored`: a saved register ends with another value,
 * or the path pushes more or fewer bytes than it pulls. A path that sets the stack pointer can pull what another handler pushed
 * (the second interrupt of a double raster interrupt), so nothing is said about it.
 */
function checkSaves(all: readonly Instr[], path: readonly Instr[]): { missing: string[]; unrestored: boolean } {
  if (path.some((i) => i.op === "TXS")) return { missing: [], unrestored: false };
  const { instrs, unknown } = withSubroutines(all, path);
  /** The register whose entry value a register, a stack byte or an address holds; undefined for any other value. */
  type Held = Register | undefined;
  const regs: Record<Register, Held> = { A: "A", X: "X", Y: "Y" };
  const stack: Held[] = [];
  const memory = new Map<number, Held>();
  const saved = new Set<Register>();
  const save = (value: Held) => { if (value) saved.add(value); };
  for (const i of instrs) {
    const address = direct(i);
    const load = LOADS[i.op];
    const store = STORES[i.op];
    const transfer = TRANSFERS[i.op];
    if (i.op === "PHA") { stack.push(regs.A); save(regs.A); }
    else if (i.op === "PHP") stack.push(undefined);
    else if (i.op === "PLP") stack.pop();
    else if (i.op === "PLA") regs.A = stack.pop();
    else if (transfer) regs[transfer[1]] = regs[transfer[0]];
    // A save can go into the operand of the immediate load that restores the register.
    else if (load) regs[load] = i.mode === "immediate" ? memory.get(i.entry.address + 1) : address === undefined ? undefined : memory.get(address);
    else if (store) {
      if (address === undefined) continue;
      memory.set(address, regs[store]);
      if (!isDevice(address)) save(regs[store]);
    } else if (writesA(i)) regs.A = undefined;
    else if (X_WRITES.has(i.op)) regs.X = undefined;
    else if (Y_WRITES.has(i.op)) regs.Y = undefined;
    else if (RMW_OPS.has(i.op) && address !== undefined) memory.delete(address);
  }
  const lost = (["A", "X", "Y"] as const).filter((register) => regs[register] !== register && !unknown.has(register));
  const net = netPulls(path);
  return { missing: lost.filter((register) => !saved.has(register)), unrestored: net !== undefined && (net !== 0 || lost.some((register) => saved.has(register))) };
}

/**
 * Bytes that a path pulls from the stack more than it pushes, or undefined when the path does not tell: it sets the stack pointer,
 * or a loop repeats a push or a pull.
 */
function netPulls(instrs: readonly Instr[]): number | undefined {
  let net = 0;
  for (const [k, i] of instrs.entries()) {
    if (i.op === "TXS") return undefined;
    const change = i.op === "PLA" || i.op === "PLP" ? 1 : i.op === "PHA" || i.op === "PHP" ? -1 : 0;
    if (change === 0) continue;
    if (instrs.slice(k).some((b) => BRANCHES.has(b.op) && b.operand !== undefined && b.operand <= i.entry.address)) return undefined;
    net += change;
  }
  return net;
}

/**
 * Plan of the `$01` register before each instruction: the last constant the program stored there, or undefined
 * when unknown. The implicit power-on value is not used, and knowledge ends at every label that is a branch,
 * jump or call target and after RTS, RTI and JMP.
 */
function planAt(all: readonly Instr[]): (number | undefined)[] {
  const targets = new Set<number>();
  for (const i of all) if ((BRANCHES.has(i.op) || i.op === "JMP" || i.op === "JSR") && i.mode !== "indirect" && i.operand !== undefined) targets.add(i.operand);
  const plan: (number | undefined)[] = [];
  let current: number | undefined;
  const regs: Record<string, number | undefined> = {};
  for (const i of all) {
    if (targets.has(i.entry.address)) { current = undefined; regs.A = regs.X = regs.Y = undefined; }
    plan.push(current);
    if (i.mode === "immediate" && (i.op === "LDA" || i.op === "LDX" || i.op === "LDY")) regs[i.op[2]!] = i.operand;
    else if (writesA(i)) regs.A = undefined;
    else if (X_WRITES.has(i.op)) regs.X = undefined;
    else if (Y_WRITES.has(i.op)) regs.Y = undefined;
    if (STORE_OPS.has(i.op) && direct(i) === 0x01) current = regs[i.op[2]!];
    else if (RMW_OPS.has(i.op) && direct(i) === 0x01) current = undefined;
    else if (isExit(i)) current = undefined;
  }
  return plan;
}

const basicVisible = (p: number) => (p & 3) === 3;
const kernalVisible = (p: number) => (p & 2) !== 0;
const romVisible = (address: number, p: number) =>
  (address >= 0xa000 && address <= 0xbfff && basicVisible(p)) || (address >= 0xe000 && kernalVisible(p));

/** True when some path from after the SEI at `k` reaches CLI or PLP; undefined when the flow is not certain. */
function seiReleased(all: readonly Instr[], k: number): boolean | undefined {
  const byAddress = new Map(all.map((i, n) => [i.entry.address, n] as const));
  const seen = new Set<number>();
  let unsure = false;
  let reachesExit = false;
  const stack = [k + 1];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    const i = all[n];
    if (!i) { unsure = true; continue; }
    if (i.op === "CLI" || i.op === "PLP") return true;
    if (i.op === "RTS" || i.op === "RTI") { reachesExit = true; continue; }
    if (i.op === "JSR" || (i.op === "JMP" && i.mode !== "absolute")) { unsure = true; continue; }
    if (i.op === "JMP" || BRANCHES.has(i.op)) {
      const t = i.operand === undefined ? undefined : byAddress.get(i.operand);
      if (t === undefined) unsure = true; else stack.push(t);
      if (i.op === "JMP") continue;
    }
    stack.push(n + 1);
  }
  return unsure || !reachesExit ? undefined : false;
}

/** Lints an assembled listing. The listing and symbols come from `assembleWithDiagnostics`. */
export function lintListing(input: LintInput, options: LintOptions = {}): LintResult {
  const enabled = new Set<LintRule>(options.rules ?? LINT_RULES);
  const findings: LintFinding[] = [];
  let truncated = false;
  const add = (rule: LintRule, entry: ListingEntry, message: string) => {
    if (!enabled.has(rule)) return;
    if (findings.length >= MAX_FINDINGS) { truncated = true; return; }
    findings.push({ rule, file: entry.file, line: entry.line, message });
  };
  const sourceAt = (file: string, line: number) => options.sourceLines?.(file, line) ?? "";
  const hasMarker = (marker: string, file: string, line: number, text: string) =>
    text.includes(marker) || sourceAt(file, line - 1).includes(marker);

  const all = decode(input.listing);
  const symbols = input.symbols ?? new Map<string, number>();
  const handlers = findHandlers(all, symbols, (e) => hasMarker("@irq", e.file, e.line, e.text));
  const inHandler = new Set<Instr>();
  for (const h of handlers) for (const i of h.body) inHandler.add(i);
  const ownCode = new Set<number>();
  for (const i of all) for (let a = i.entry.address; a < i.next; a++) ownCode.add(a);
  const plan = planAt(all);

  // Cycle analysis: blocks and page-crossing branches in `; @timed` blocks.
  const analysis = analyzeCycles(input.listing);
  const timed = (b: CycleBlock) => hasMarker("@timed", b.file, b.line, input.listing.find((e) => e.file === b.file && e.line === b.line)?.text ?? "");
  const timedRanges: { start: number; end: number }[] = [];
  let open: { start: number; end: number } | undefined;
  for (const b of analysis.blocks) {
    const local = b.labels.length > 0 && b.labels.every((l) => l.startsWith("."));
    if (timed(b)) { open = { start: b.start, end: b.end }; timedRanges.push(open); }
    else if (open && local) open.end = b.end;
    else open = undefined;
  }
  for (const branch of analysis.pageCrossBranches) {
    if (!timedRanges.some((r) => branch.address >= r.start && branch.address <= r.end)) continue;
    const entry = input.listing.find((e) => e.file === branch.file && e.line === branch.line && e.address === branch.address);
    if (entry) add("page-cross-branch", entry, `Branch at ${hex(branch.address)} crosses a page to ${hex(branch.target)} in a timed block${branch.block ? ` (${branch.block})` : ""}: it takes ${branch.takenCycles} cycles when taken, not 3.`);
  }

  // Interrupt handlers.
  const enablesVicIrq = all.some((i) => writesMemory(i) && direct(i) === 0xd01a);
  for (const h of handlers) {
    const paths = pathsOf(h.body);
    const rtiPaths = paths.filter((p) => p.exit === "rti");
    const reachesExit = paths.some((p) => p.exit === "rti" || p.exit === "jmp");
    if (!reachesExit && paths.some((p) => p.exit === "rts" || p.exit === "none")) {
      add("irq-no-rti", h.body[h.body.length - 1]!.entry, `Interrupt handler ${h.name} ends without RTI or a jump; an interrupt must end with RTI or a chain jump.`);
    }
    if (h.entry === "kernal") {
      // The KERNAL has saved the registers; its exit pulls them, and a path with an RTI of its own has to do the same.
      const bad = rtiPaths.find((p) => ![3, undefined].includes(netPulls(p.instrs)));
      if (bad) add("irq-no-restore", bad.instrs[bad.instrs.length - 1]!.entry, `Interrupt handler ${h.name} ends with RTI, but the KERNAL pushed A, X and Y before it jumped through $0314: end with JMP $EA81, or with PLA TAY PLA TAX PLA RTI.`);
    } else if (h.entry === "direct") {
      const bad = rtiPaths.map((p) => ({ p, c: checkSaves(all, p.instrs) }));
      const noSave = bad.find((b) => b.c.missing.length > 0);
      if (noSave) add("irq-no-save", h.start.entry, `Interrupt handler ${h.name} changes ${noSave.c.missing.join(", ")} without saving ${noSave.c.missing.length > 1 ? "them" : "it"} on a path to RTI.`);
      const noRestore = bad.find((b) => b.c.unrestored);
      if (noRestore) add("irq-no-restore", noRestore.p.instrs[noRestore.p.instrs.length - 1]!.entry, `Interrupt handler ${h.name} saves registers but does not restore all of them on a path to RTI.`);
    }
    const acks = [...reachable(all, h.body)].some((i) => {
      const a = direct(i);
      if (a === 0xd019) return writesMemory(i);
      return (a === 0xdc0d || a === 0xdd0d) && i.mode === "absolute";
    });
    if (!acks && enablesVicIrq && !h.nmiOnly) {
      add("irq-no-ack", h.start.entry, `Interrupt handler ${h.name} does not acknowledge the raster interrupt (no write to $D019).`);
    }
  }

  // Zero page written by an interrupt handler and by main code.
  const handlerWrites = new Map<number, Instr>();
  for (const i of all) {
    const a = direct(i);
    if (inHandler.has(i) && writesMemory(i) && a !== undefined && a > 1 && a < 0x100 && !handlerWrites.has(a)) handlerWrites.set(a, i);
  }
  const reported = new Set<number>();
  for (const i of all) {
    const a = direct(i);
    if (inHandler.has(i) || !writesMemory(i) || a === undefined || reported.has(a)) continue;
    const other = handlerWrites.get(a);
    if (other) {
      reported.add(a);
      add("zp-shared", i.entry, `Zero-page address ${hex(a, 2)} is written here and by the interrupt handler at line ${other.entry.line}.`);
    }
  }

  // ROM writes, self-modifying code under ROM, KERNAL calls: only with a `$01` plan that the program set itself.
  all.forEach((i, k) => {
    const a = target(i);
    const p = plan[k];
    if (writesMemory(i) && a !== undefined && p !== undefined && romVisible(a, p)) {
      if (ownCode.has(a)) add("smc-under-rom", i.entry, `Code at ${hex(a)} is modified, but the ROM is banked in ($01 = ${hex(p, 2)}), so the patched byte is never executed.`);
      else add("rom-write", i.entry, `Write to ${hex(a)} while the ROM is banked in ($01 = ${hex(p, 2)}); the value goes to the RAM under the ROM and reads return the ROM.`);
    }
    if ((i.op === "JSR" || i.op === "JMP") && i.mode === "absolute" && i.operand !== undefined && i.operand >= 0xe000 && !ownCode.has(i.operand) && p !== undefined && !kernalVisible(p)) {
      add("kernal-banked-out", i.entry, `Call to KERNAL address ${hex(i.operand)} while the KERNAL is banked out ($01 = ${hex(p, 2)}).`);
    }
  });

  // SEI that no path releases before RTS or RTI.
  all.forEach((i, k) => {
    if (i.op === "SEI" && !inHandler.has(i) && seiReleased(all, k) === false) add("sei-no-cli", i.entry, "SEI is not followed by CLI or PLP on any path before RTS or RTI; interrupts stay disabled.");
  });

  if (analysis.blocks.length > MAX_BLOCKS) truncated = true;
  const blocks = analysis.blocks.slice(0, MAX_BLOCKS).map((b) => ({
    name: b.name, file: b.file, line: b.line, minCycles: b.minCycles, maxCycles: b.maxCycles, pageCrossBranches: b.pageCrossingBranches,
  }));
  findings.sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line || x.rule.localeCompare(y.rule));
  return { findings, handlers: handlers.map((h) => h.name), blocks, truncated };
}
