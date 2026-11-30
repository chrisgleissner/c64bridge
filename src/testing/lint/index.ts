import { analyzeCycles, type CycleBlock } from "6502-toolkit/cycleAnalysis";
import { OPCODES_BY_BYTE, type OpcodeAddressingMode } from "6502-toolkit/opcodeInventory";
import type { DiagnosticsResult, ListingEntry } from "6502-toolkit/assembler";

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
  readonly rule: LintRule;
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
}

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
const STORE_OPS = new Set(["STA", "STX", "STY"]);
const RMW_OPS = new Set(["INC", "DEC", "ASL", "LSR", "ROL", "ROR"]);
const A_WRITES = new Set(["LDA", "ADC", "SBC", "AND", "ORA", "EOR", "PLA", "TXA", "TYA"]);
const X_WRITES = new Set(["LDX", "TAX", "INX", "DEX", "TSX"]);
const Y_WRITES = new Set(["LDY", "TAY", "INY", "DEY"]);
const BRANCHES = new Set(["BPL", "BMI", "BVC", "BVS", "BCC", "BCS", "BNE", "BEQ"]);

function decode(listing: readonly ListingEntry[]): Instr[] {
  const out: Instr[] = [];
  listing.forEach((entry, index) => {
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

interface Handler { readonly name: string; readonly start: Instr; readonly body: Instr[]; readonly exit: "rti" | "jmp" | "rts" | "none" }

function collectHandler(all: readonly Instr[], from: number, name: string): Handler {
  const body: Instr[] = [];
  let farthest = 0;
  let exit: Handler["exit"] = "none";
  for (let k = from; k < all.length; k++) {
    const i = all[k]!;
    if (k > from && all[k - 1]!.next !== i.entry.address) break;
    body.push(i);
    if (BRANCHES.has(i.op) && i.operand !== undefined && i.operand > i.entry.address) farthest = Math.max(farthest, i.operand);
    if (isExit(i) && i.next > farthest) {
      exit = i.op === "RTI" ? "rti" : i.op === "RTS" ? "rts" : "jmp";
      break;
    }
  }
  return { name, start: all[from]!, body, exit };
}

function findHandlers(all: readonly Instr[], symbols: ReadonlyMap<string, number>, marked: (e: ListingEntry) => boolean): Handler[] {
  const names = new Map<number, string>();
  for (const [name, address] of symbols) if (!names.has(address)) names.set(address, name);
  const addresses = new Map<number, string>();
  all.forEach((i, k) => {
    if (STORE_OPS.has(i.op) && i.mode === "absolute" && i.operand !== undefined && VECTOR_ADDRESSES.has(i.operand)) {
      for (let back = Math.max(0, k - 6); back < k; back++) {
        const m = /#\s*[<>]\s*([A-Za-z_.@][\w.@]*)/.exec(all[back]!.entry.text);
        const address = m ? symbols.get(m[1]!) : undefined;
        if (address !== undefined) addresses.set(address, m![1]!);
      }
    }
    if (i.entry.labels && marked(i.entry)) addresses.set(i.entry.address, i.entry.labels[0]!);
  });
  const handlers: Handler[] = [];
  for (const [address, name] of addresses) {
    const from = all.findIndex((i) => i.entry.address === address);
    if (from >= 0) handlers.push(collectHandler(all, from, names.get(address) ?? name));
  }
  return handlers;
}

function checkSaves(handler: Handler): { missing: string[]; unrestored: boolean } {
  const saved = new Set<string>();
  const missing = new Set<string>();
  let copyOf: "X" | "Y" | undefined;
  let pushes = 0;
  let pulls = 0;
  const savedTo: { reg: string; address: number }[] = [];
  const restored = new Set<string>();
  for (const i of handler.body) {
    if (i.op === "PHA") { pushes++; if (!missing.has(copyOf ?? "A")) saved.add(copyOf ?? "A"); }
    if (i.op === "PLA") pulls++;
    if (i.op === "STA" || i.op === "STX" || i.op === "STY") {
      const reg = i.op === "STA" ? (copyOf ?? "A") : i.op === "STX" ? "X" : "Y";
      if (!missing.has(reg)) {
        saved.add(reg);
        const a = direct(i);
        if (a !== undefined) savedTo.push({ reg, address: a });
      }
    }
    if ((i.op === "LDA" || i.op === "LDX" || i.op === "LDY") && direct(i) !== undefined) {
      const reg = i.op === "LDA" ? "A" : i.op === "LDX" ? "X" : "Y";
      for (const s of savedTo) if (s.address === direct(i) && (s.reg === reg || (reg === "A" && (s.reg === "X" || s.reg === "Y")))) restored.add(`${s.reg}@${s.address}`);
    }
    const aWrite = A_WRITES.has(i.op) || ((i.op === "ASL" || i.op === "LSR" || i.op === "ROL" || i.op === "ROR") && i.mode === "accumulator");
    if (aWrite && !saved.has("A")) missing.add("A");
    if (X_WRITES.has(i.op) && !saved.has("X")) missing.add("X");
    if (Y_WRITES.has(i.op) && !saved.has("Y")) missing.add("Y");
    if (aWrite) copyOf = i.op === "TXA" ? "X" : i.op === "TYA" ? "Y" : undefined;
  }
  const memoryUnrestored = savedTo.some((s) => !restored.has(`${s.reg}@${s.address}`));
  return { missing: [...missing], unrestored: pushes !== pulls || memoryUnrestored };
}

/** Plan tracking for the `$01` register: the last constant stored, or undefined when unknown. */
function planAt(all: readonly Instr[]): (number | undefined)[] {
  const plan: (number | undefined)[] = [];
  let current: number | undefined = 0x37;
  const regs: Record<string, number | undefined> = {};
  for (const i of all) {
    plan.push(current);
    if (i.mode === "immediate" && (i.op === "LDA" || i.op === "LDX" || i.op === "LDY")) regs[i.op[2]!] = i.operand;
    else if (A_WRITES.has(i.op)) regs.A = undefined;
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

/** Lints an assembled listing. The listing and symbols come from `assembleWithDiagnostics`. */
export function lintListing(input: LintInput, options: LintOptions = {}): LintResult {
  const enabled = new Set<LintRule>(options.rules ?? LINT_RULES);
  const findings: LintFinding[] = [];
  const add = (rule: LintRule, entry: ListingEntry, message: string) => {
    if (enabled.has(rule)) findings.push({ rule, file: entry.file, line: entry.line, message });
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
    if (h.exit === "rts" || h.exit === "none") {
      const last = h.body[h.body.length - 1]!;
      add("irq-no-rti", last.entry, `Interrupt handler ${h.name} ends ${h.exit === "rts" ? "with RTS" : "without RTI or a jump"}; an interrupt must end with RTI or a chain jump.`);
    }
    if (h.exit === "rti") {
      const saves = checkSaves(h);
      if (saves.missing.length > 0) add("irq-no-save", h.start.entry, `Interrupt handler ${h.name} changes ${saves.missing.join(", ")} without saving ${saves.missing.length > 1 ? "them" : "it"}.`);
      if (saves.unrestored) add("irq-no-restore", h.body[h.body.length - 1]!.entry, `Interrupt handler ${h.name} saves registers but does not restore all of them before RTI.`);
    }
    const acks = h.body.some((i) => {
      const a = direct(i);
      return a === 0xd019 || ((a === 0xdc0d || a === 0xdd0d) && i.mode === "absolute");
    });
    if (!acks && enablesVicIrq) {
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

  // ROM writes, self-modifying code under ROM, KERNAL calls with the KERNAL banked out.
  all.forEach((i, k) => {
    const a = direct(i);
    const p = plan[k];
    if (writesMemory(i) && a !== undefined && p !== undefined && romVisible(a, p)) {
      if (ownCode.has(a)) add("smc-under-rom", i.entry, `Code at ${hex(a)} is modified, but the ROM is banked in ($01 = ${hex(p, 2)}), so the patched byte is never executed.`);
      else add("rom-write", i.entry, `Write to ${hex(a)} while the ROM is banked in ($01 = ${hex(p, 2)}); the value goes to the RAM under the ROM and reads return the ROM.`);
    }
    if ((i.op === "JSR" || i.op === "JMP") && i.mode === "absolute" && i.operand !== undefined && i.operand >= 0xe000 && !ownCode.has(i.operand) && p !== undefined && !kernalVisible(p)) {
      add("kernal-banked-out", i.entry, `Call to KERNAL address ${hex(i.operand)} while the KERNAL is banked out ($01 = ${hex(p, 2)}).`);
    }
  });

  // SEI without a later CLI or PLP.
  const lastRelease = all.reduce((max, i, k) => (!inHandler.has(i) && (i.op === "CLI" || i.op === "PLP") ? k : max), -1);
  let lastSei = -1;
  all.forEach((i, k) => { if (i.op === "SEI" && !inHandler.has(i) && k > lastRelease) lastSei = k; });
  if (lastSei >= 0) add("sei-no-cli", all[lastSei]!.entry, "SEI is not followed by CLI or PLP; interrupts stay disabled.");

  const blocks = analysis.blocks.map((b) => ({
    name: b.name, file: b.file, line: b.line, minCycles: b.minCycles, maxCycles: b.maxCycles, pageCrossBranches: b.pageCrossingBranches,
  }));
  findings.sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line || x.rule.localeCompare(y.rule));
  return { findings, handlers: handlers.map((h) => h.name), blocks };
}
