/** Mistakes in how a program shares the machine with the KERNAL and the chips. */
import type { ChipState } from "./chips.js";
import type { ProgramCode } from "./code.js";
import { decodeAt, hex2, hex4, isBranch, place, type CallFrame, type Executed, type Flow } from "./flow.js";
import { at, handlerName, interruptOf, isSystemCode, type Finding, type Symbols } from "./findings.js";

/** Keys and cursor flags of the KERNAL that programs change on purpose. */
const SHARED = new Set([0xc6, 0xcc, 0xcd, 0xce, 0xcf]);
const isStore = (step: Executed) => step.access === "store" || step.access === "rmw";

/** A counter or a pointer of the main program at an address that the KERNAL's interrupt writes as well. */
function kernalCollision(flow: Flow, code: ProgramCode, symbols: Symbols): Finding[] {
  const steps = [...code.main.values()].filter((step) => step.access !== undefined);
  const stored = new Set(steps.filter((step) => isStore(step) && !step.mode.startsWith("indirect")).map((step) => step.operand));
  const uses = new Map<number, Executed>();
  for (const step of steps) {
    if (step.access === "rmw" && (step.mode === "zeroPage" || step.mode === "absolute")) uses.set(step.operand, step);
    if (step.mode === "indirectY" && stored.has(step.operand)) for (const address of [step.operand, step.operand + 1]) if (!uses.has(address)) uses.set(address, step);
  }
  for (const step of flow.steps) {
    const use = step.ea === undefined || step.ea > 0x3ff || SHARED.has(step.ea) || !isStore(step) ? undefined : uses.get(step.ea);
    if (!use || !isSystemCode(step.pc, flow.port) || !interruptOf(flow, step)) continue;
    const role = use.access === "rmw" ? "counts in" : "uses as a pointer";
    return [{ kind: "kernal_changes_main_data", text: `The KERNAL's interrupt writes ${place(step.ea!, symbols)} (${at(step, symbols)}), which the main program ${role} (${at(use, symbols)}). Use another address, for example $02 or $FB-$FE.` }];
  }
  return [];
}

/** `$01` hides the KERNAL, and the vector in the RAM below it leads to no code. */
function vectorWithoutKernal(flow: Flow, memory: Uint8Array, crashed: boolean, chips: ChipState | undefined): Finding[] {
  if (memory[1]! & 2 || !chips || !((chips.vicMask & 0x0f) | (chips.cia1.mask & 0x1f))) return [];
  const target = memory[0xfffe]! | (memory[0xffff]! << 8);
  const { mnemonic } = decodeAt(memory, target);
  if (target >= 0x0200 && mnemonic !== "BRK" && mnemonic !== "JAM") return [];
  // While interrupts stay off, nothing reads the vector.
  const entered = crashed || flow.steps.some((step) => step.mnemonic === "BRK");
  if (!entered && (flow.steps[flow.steps.length - 1]!.p & 4) !== 0) return [];
  return [{ kind: "vector_without_kernal", text: `$01 is $${hex2(memory[1]!)}, which hides the KERNAL, and the interrupt vector $FFFE holds $${hex4(target)}, where there is no code: the next interrupt crashes. Set $FFFE/$FFFF to a handler first, or keep interrupts off (SEI, and LDA #$7F / STA $DC0D).` }];
}

/** Two interrupt sources in one handler that does not ask which one it was, and a handler that takes over a frame. */
function interruptLoad(flow: Flow, symbols: Symbols, chips: ChipState | undefined, frameCycles: number): Finding[] {
  const last = flow.steps[flow.steps.length - 1]!;
  const own = flow.frames.filter((frame) => frame.kind === "irq" && frame.entry >= 0 && !handlerName(flow, frame, symbols).includes("KERNAL"));
  const findings: Finding[] = [];
  const cycles = (frame: CallFrame) => (frame.exit === undefined ? last : flow.steps[frame.exit]!).cycle - flow.steps[frame.entry]!.cycle;
  const long = own.find((frame) => cycles(frame) > frameCycles);
  if (long) findings.push({ kind: "handler_too_long", text: `The ${handlerName(flow, long, symbols)} took ${(cycles(long) / frameCycles).toFixed(1)} frames: interrupts are lost and the main program hardly runs.` });
  if (own.length && chips && chips.vicMask & 1 && chips.cia1.mask & 3) {
    const asks = flow.steps.some((step) => step.access === "load" && (step.ea === 0xd019 || step.ea === 0xdc0d) && !isSystemCode(step.pc, flow.port) && interruptOf(flow, step)?.kind === "irq");
    if (!asks) findings.push({ kind: "two_interrupt_sources", text: `The VIC raster and the CIA 1 timer both enter the ${handlerName(flow, own[own.length - 1]!, symbols)}, which reads neither $D019 nor $DC0D to tell them apart, so it runs more than once per frame. LDA #$7F / STA $DC0D switches the timer off.` });
  }
  return findings;
}

/** Sprite X above 255 needs a bit in $D010, which the program never writes. */
function spriteWithoutHighBit(flow: Flow, code: ProgramCode, symbols: Symbols): Finding[] {
  const all = [...code.main.values(), ...code.handlers.values()];
  // STA $D000,X may reach $D010 as well.
  if (all.some((step) => isStore(step) && (step.operand === 0xd010 || (step.mode.startsWith("absolute") && step.mode !== "absolute" && step.operand > 0xcf10 && step.operand <= 0xd010)))) return [];
  const isX = (address: number | undefined) => address !== undefined && address >= 0xd000 && address <= 0xd00e && address % 2 === 0;
  const text = (register: number, why: string) => [{ kind: "sprite_high_bit", text: `Sprite ${(register - 0xd000) / 2}: ${why}, but the program never writes $D010, which holds bit 8 of X. Beyond 255 the sprite jumps to the left edge.` }];
  const seen = new Map<number, number>();
  for (const step of flow.steps) {
    if (!isX(step.ea) || step.access !== "store" || step.value === undefined) continue;
    const before = seen.get(step.pc * 0x10000 + step.ea!);
    if (before !== undefined && ((before >= 0xf8 && step.value < 8) || (before < 8 && step.value >= 0xf8))) return text(step.ea!, `X went from $${hex2(before)} to $${hex2(step.value)} (${at(step, symbols)})`);
    seen.set(step.pc * 0x10000 + step.ea!, step.value);
  }
  for (const part of [code.main, code.handlers]) {
    for (const load of part.values()) {
      const store = part.get(load.pc + load.size);
      if (load.mnemonic !== "LDA" || !store || store.access !== "store" || !isX(store.operand) || !/^(absolute|zeroPage)$/.test(load.mode)) continue;
      if (all.some((step) => countsHighByte(step, load.operand, part))) return text(store.operand, `X comes from ${place(load.operand, symbols)}, which the program counts in 16 bits`);
    }
  }
  return [];
}

/** `STA low / BCC over / INC high`, or `STA low / LDA high / ADC #0 / STA high`. */
function countsHighByte(step: Executed, low: number, code: ProgramCode["main"]): boolean {
  if (step.mnemonic !== "STA" || step.operand !== low) return false;
  const next = code.get(step.pc + step.size);
  const after = next && code.get(next.pc + next.size);
  if (!next || !after) return false;
  if (isBranch(next.op)) return next.mnemonic === "BCC" && after.mnemonic === "INC" && after.operand === low + 1;
  return next.mnemonic === "LDA" && next.operand === low + 1 && after.mnemonic === "ADC";
}

/** KERNAL calls that report a failure in the carry, and their error numbers. */
const FILE_CALLS: ReadonlyMap<number, string> = new Map([[0xffc0, "OPEN"], [0xffc6, "CHKIN"], [0xffc9, "CHKOUT"], [0xffd5, "LOAD"], [0xffd8, "SAVE"]]);
const ERRORS = ["break key", "too many files", "file already open", "file not open", "file not found", "device not present", "not input file", "not output file", "missing file name", "illegal device number"];

/** A KERNAL file call that failed, and a program that goes on without a look at the carry. */
function ignoredError(flow: Flow, symbols: Symbols): Finding[] {
  for (const frame of flow.frames) {
    const name = FILE_CALLS.get(frame.target);
    if (!name || frame.kind !== "jsr" || frame.exit === undefined || isSystemCode(frame.from, flow.port)) continue;
    const after = flow.steps.slice(frame.exit + 1, frame.exit + 200).filter((step) => interruptOf(flow, step) === undefined).slice(0, 8);
    const [first] = after;
    if (!first || !(first.p & 1) || first.a >= ERRORS.length || after.length < 8) continue;
    if (after.some((step) => ["BCS", "BCC", "ROL", "ROR", "PHP"].includes(step.mnemonic) || step.mnemonic === "RTS" || step.operand === 0xffb7 || step.operand === 0x90)) continue;
    return [{ kind: "kernal_error_ignored", text: `${name} at ${place(frame.from, symbols)} failed with error ${first.a} (${ERRORS[first.a]}), and the program goes on without a test of the carry (BCS).` }];
  }
  return [];
}

export interface Hints {
  readonly faults: readonly Finding[];
  readonly remarks: readonly Finding[];
}

export function findHints(flow: Flow, code: ProgramCode, symbols: Symbols, memory: Uint8Array, state: { readonly crashed: boolean; readonly chips?: ChipState; readonly frameCycles: number }): Hints {
  if (flow.steps.length === 0) return { faults: [], remarks: [] };
  return {
    faults: [...vectorWithoutKernal(flow, memory, state.crashed, state.chips), ...kernalCollision(flow, code, symbols)],
    remarks: [...ignoredError(flow, symbols), ...interruptLoad(flow, symbols, state.chips, state.frameCycles), ...spriteWithoutHighBit(flow, code, symbols)],
  };
}
