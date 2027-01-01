/** One answer to "what is wrong": the faults found in the CPU history, in the VIC set-up and in the BASIC program. */
import { handlerMayChange, programCode, storesTo, type ProgramImage } from "./code.js";
import { analyzeFlow, hex2, JSR, place, type Flow } from "./flow.js";
import { findLogicFaults } from "./logic.js";
import { findSetupFaults } from "./setup.js";
import { summarizeWrites } from "./writes.js";
import { readBasic, type BasicReport } from "./basic.js";
import { codeWrites, damagedCode, findFaults, handlerName, hotLoop, interruptOf, isPossibleOnly, isSystemCode, type Finding, type Symbols } from "./findings.js";
import { atBasicPrompt, describeMachine, type MachineView, type StopReport } from "./inspect.js";
import { cyclesPerFrame, NTSC, PAL } from "./timeline.js";
import { findHints } from "./hints.js";
import { describeVic } from "./vic.js";
import { interruptSources, pendingInterrupts, type ChipState } from "./chips.js";
import { diagnoseCrash, type CrashInput, type CrashVerdict } from "../testing/crashDiagnosis.js";

export type DiagnosisVerdict = CrashVerdict | "stopped_at_checkpoint" | "fault_found" | "not_running" | "ended";

export interface DiagnosisInput {
  readonly view: MachineView;
  /** 64 KB of RAM without ROM and I/O. */
  readonly ram: Uint8Array;
  /** The I/O area at $D000-$DFFF, also when $01 hides it from the CPU. */
  readonly io: Uint8Array;
  /** Interrupt sources, when a snapshot could be read. */
  readonly chips?: ChipState;
  /** The program as it was loaded. */
  readonly image?: ProgramImage;
  /** The history starts with the first instruction of the program or routine. */
  readonly complete?: boolean;
  /** Memory before the first instruction of the history, and the history's analysis, when the caller has them. */
  readonly before?: Uint8Array;
  readonly flow?: Flow;
  readonly symbols: Symbols;
  readonly stopped: boolean;
  /** Text of the checkpoint hit that holds the CPU. */
  readonly reason?: string;
  /** A checkpoint holds the CPU before the instruction at the PC, which has not been executed. */
  readonly atCheckpoint?: boolean;
  readonly codeRange?: CrashInput["codeRange"];
  readonly segments?: CrashInput["segments"];
  /** A counter that the program increments once per frame. */
  readonly frameCounter?: number;
  /** Cycles of a video frame; PAL when it is not given. */
  readonly frameCycles?: number;
  /** A trial has returned: the CPU stands where the trial began, which says nothing about the routine. */
  readonly returned?: boolean;
  readonly lines: number;
  /** The caller asked for the instructions, so they are shown although the loop repeats them. */
  readonly showLast?: boolean;
}

export interface Diagnosis extends Partial<StopReport> {
  readonly verdict: DiagnosisVerdict;
  /** What is wrong, most important first. */
  readonly faults?: readonly string[];
  /** What is not a fault: a normal end, self-modifying code, a doubtful carry. */
  readonly notes?: readonly string[];
  readonly loop?: string;
  /** What the program stored, per instruction; left out when faults were found. */
  readonly writes?: readonly string[];
  readonly irq: string;
  readonly vic: string;
  readonly basic?: Omit<BasicReport, "findings">;
  readonly frameCounter?: string;
  readonly seen: string;
}

/** The KERNAL loop that waits for a key at the BASIC prompt or in INPUT. */
const isInputLoop = (pc: number) => pc >= 0xe5cd && pc <= 0xe5d6;

/** What diagnose() finds, with the kind of each finding, for a caller that weighs them itself. */
export interface Findings { readonly faults: readonly Finding[]; readonly remarks: readonly Finding[] }

export function diagnose(input: DiagnosisInput): Diagnosis {
  return investigate(input).diagnosis;
}

export function investigate(input: DiagnosisInput): { readonly diagnosis: Diagnosis; readonly found: Findings } {
  const { view, symbols, ram } = input;
  const { memory, registers } = view;
  const frameCycles = input.frameCycles ?? cyclesPerFrame(PAL);
  const flow = input.flow ?? analyzeFlow(view.history ?? [], memory);
  const main = flow.steps.filter((step) => !interruptOf(flow, step));
  const idle = main.length > 0 && main.slice(-8).every((step) => isInputLoop(step.pc));
  const crash = diagnoseCrash({
    samples: [{ pc: registers.pc, sp: registers.sp }], memory, halted: true, stackDepth: 16, symbols,
    ...(input.codeRange ? { codeRange: input.codeRange } : {}), ...(input.segments?.length ? { segments: input.segments } : {}),
  });
  const code = programCode(flow, memory, input.image);
  const loop = idle ? undefined : hotLoop(flow, symbols, (address, disabled) => handlerMayChange(flow, code, memory, address, disabled));
  const vic = describeVic(input.io, ram, (start, end) => storesTo(flow, code, ram, start, end, idle));
  const basic = readBasic(ram, idle && atBasicPrompt(memory, registers.sp));
  const cycles = flow.steps.length > 1 ? flow.steps[flow.steps.length - 1]!.cycle - flow.steps[0]!.cycle : 0;
  // A JAM that a checkpoint holds back has not halted anything.
  const unexecuted = crash.verdict === "jam" && (input.reason !== undefined || input.atCheckpoint === true);
  const outside = unexecuted || input.returned === true || crash.verdict === "pc_outside_code" && (idle || interruptOf(flow, flow.steps[flow.steps.length - 1]!) !== undefined || (view.history?.some((entry) => inRange(entry.pc, input)) ?? false));
  const logic = findLogicFaults(flow, code, symbols, input.complete ?? false);
  const hints = findHints(flow, code, symbols, memory, { crashed: crash.verdict !== "running" && !outside, frameCycles, ...(input.chips ? { chips: input.chips } : {}) });
  const found = findFaults(flow, symbols, memory, input);
  const faults: Finding[] = [
    ...hints.faults,
    ...(crash.verdict !== "running" && !outside ? crash.notes.filter((note) => !note.startsWith("The CPU was already stopped")).map((text) => ({ kind: crash.verdict, text })) : []),
    ...(basic?.findings ?? []),
    ...logic.faults,
    ...found.filter((finding) => !isPossibleOnly(finding)),
    ...findSetupFaults(input.io, flow, code, symbols, input.complete ?? false),
    ...vic.findings,
  ];
  const stuck = loop !== undefined && loop.start === loop.end;
  // The CPU may have stopped inside a handler, where I is always set.
  const disabled = ((main[main.length - 1] ?? registers).p & 4) !== 0;
  // An interrupt handler of the program's own may do all the work.
  const driven = flow.frames.some((frame) => (frame.kind === "nmi" || (!disabled && frame.kind !== "main" && frame.kind !== "jsr")) && !handlerName(flow, frame, symbols).includes("KERNAL"));
  // A jump to itself is the usual end of a test program and no fault.
  const ended = stuck && !driven;
  const sources = input.chips ? interruptSources(input.chips) : undefined;
  if (loop?.hang && !stuck) {
    const silent = sources?.irq.length === 0 && sources.nmi.length === 0 ? " No interrupt source is enabled in the VIC or the CIAs." : "";
    faults.unshift({ kind: "hang", text: loop.hang + silent });
  }
  const { lines } = frameCycles === cyclesPerFrame(NTSC) ? NTSC : PAL;
  if (input.chips && input.chips.vicMask & 1 && input.chips.rasterLine >= lines) {
    faults.push({ kind: "raster_line_unreachable", text: `The raster interrupt waits for line ${input.chips.rasterLine}, which does not exist${lines === NTSC.lines ? " on NTSC" : ""} ($D012 and bit 7 of $D011): it never comes.` });
  }
  const nmiPending = input.chips !== undefined && (input.chips.cia2.mask & input.chips.cia2.pending) !== 0 && !flow.frames.some((frame) => frame.kind === "nmi");
  const vector = memory[1]! & 2 ? 0x0318 : 0xfffa;
  // A handler that is only RTI leaves the NMI pending on purpose, so that RESTORE does nothing.
  const lockedOut = nmiPending && memory[memory[vector]! | (memory[vector + 1]! << 8)] === 0x40;
  if (nmiPending && !lockedOut) {
    faults.push({ kind: "nmi_not_acknowledged", text: `The NMI of CIA2 stays pending, so no further NMI comes: the handler ${place(memory[vector]! | (memory[vector + 1]! << 8), symbols)} must read $DD0D to acknowledge it.` });
  }
  const { image } = input;
  // A KERNAL routine that the program called, LOAD for example, can run for many frames.
  const called = image !== undefined && Array.from({ length: Math.max(0, 0xfe - registers.sp) }, (_, offset) => 0x101 + registers.sp + offset)
    .map((address) => ((memory[address]! | (memory[address + 1]! << 8)) - 2) & 0xffff)
    .some((site) => site >= image.address && site < image.address + image.bytes.length && memory[site] === JSR);
  if (image && !called && !idle && !basic && flow.steps.length >= 1000 && flow.steps.every((step) => isSystemCode(step.pc, step.port ?? flow.port))) {
    faults.push({ kind: "left_program", text: `None of the last ${flow.steps.length} instructions belongs to the program (${place(image.address, new Map())}-${place(image.address + image.bytes.length - 1, new Map())}); only ROM code runs. The program returned or crashed: try_run with its start address shows where.` });
  }
  const counter = input.frameCounter;
  const counted = counter === undefined ? 0 : flow.steps.filter((step) => step.ea === counter && step.access !== "load").length;
  if (counter !== undefined && counted === 0 && cycles > frameCycles * 1.2) {
    faults.push({ kind: "frame_counter_stopped", text: `Nothing wrote the frame counter ${place(counter, symbols)} in the last ${(cycles / frameCycles).toFixed(1)} frames: the main loop or its interrupt does not run.` });
  }
  // A running program may change its own opcodes on purpose; one that ended or fails probably did not.
  const damage = input.image ? damagedCode(input.image, ram, symbols, new Set(main.map((step) => step.pc))) : [];
  const failed = faults.length > 0 || (idle && basic === undefined);
  if (failed) faults.unshift(...damage);
  const verdict: DiagnosisVerdict = input.reason ? "stopped_at_checkpoint"
    : crash.verdict !== "running" && !outside ? crash.verdict
      : faults.length ? "fault_found" : ended ? "ended" : idle ? "not_running" : "running";
  const entry = image ? symbols.get(image.entry) ?? `$${image.entry.toString(16).toUpperCase()}` : undefined;
  const notes = [
    ...(unexecuted ? [`The next instruction is a JAM opcode ($${hex2(memory[registers.pc]!)} at ${place(registers.pc, symbols)}): the CPU halts when it executes it.`] : []),
    ...(ended && !input.complete ? [`The program has ended: it jumps to itself at ${place(loop.start, symbols)}.${disabled ? " Interrupts are disabled, so if this is not its normal end, it is a trap." : ""}${!entry ? "" : ` try_run with address "${entry}" shows what it did.`}`] : []),
    ...[...hints.remarks, ...logic.remarks, ...found.filter(isPossibleOnly)].map((note) => note.text),
    ...(failed ? [] : [...damage, ...codeWrites(flow, symbols)].map((note) => note.text)),
    ...(lockedOut ? ["An NMI of CIA2 stays pending and its handler is only RTI: RESTORE has no effect, which many programs do on purpose."] : []),
    ...(input.io[0x11]! & 0x10 ? [] : ["The display is switched off (DEN, bit 4 of $D011, is 0): only the border colour shows."]),
  ];
  const remarks = [...hints.remarks, ...logic.remarks, ...found.filter(isPossibleOnly)];
  const word = (address: number) => memory[address]! | (memory[address + 1]! << 8);
  // The ROM's own steps say nothing about a BASIC program or an idle machine.
  const rom = (idle || basic !== undefined) && !input.stopped && isSystemCode(registers.pc, registers.port ?? flow.port);
  const { last, next, calls, ...where } = describeMachine({ ...view, history: withoutBrkEntry(view.history ?? []) }, symbols, { last: rom ? 0 : input.lines });
  // The loop line already holds what a folded loop would repeat.
  const repeats = !input.showLast && loop !== undefined && (!input.stopped || input.flow !== undefined) && last?.some((line) => line.startsWith("-- a loop of")) === true;
  const writes = faults.length ? [] : summarizeWrites(flow, symbols, { now: memory, loops: 3, chips: 6, single: 5 }).lines;
  const handlers = flow.frames.filter((frame) => frame.kind === "irq" || frame.kind === "nmi").length;
  const diagnosis: Diagnosis = {
    verdict,
    ...(faults.length ? { faults: faults.slice(0, 5).map((fault) => fault.text) } : {}),
    ...(notes.length ? { notes } : {}),
    ...(loop && !ended ? { loop: loop.text } : {}),
    ...(writes.length ? { writes } : {}),
    ...where,
    ...(rom ? {} : { next, ...(calls ? { calls } : {}), ...(last && !repeats ? { last } : {}) }),
    irq: `${registers.p & 4 ? "disabled (I=1)" : "enabled"}, ${handlers} in the history${sources ? `; sources: ${[...sources.irq, ...sources.nmi.map((source) => `NMI ${source}`)].join(", ") || "none"}` : ""}${input.chips && registers.p & 4 && pendingInterrupts(input.chips).length ? `; waiting: ${pendingInterrupts(input.chips).join(", ")}` : ""}; ${memory[1]! & 2 ? `$0314 ${place(word(0x0314), symbols)}` : `$FFFE ${place(word(0xfffe), symbols)}`}${word(0x0318) === 0xfe47 ? "" : `, NMI $0318 ${place(word(0x0318), symbols)}`}`,
    vic: vic.summary.replace(/^VIC: /, ""),
    ...(basic ? { basic: { state: basic.state, ...(basic.line ? { line: basic.line } : {}), ...(basic.variables ? { variables: basic.variables } : {}) } } : {}),
    ...(counter === undefined ? {} : { frameCounter: `${place(counter, symbols)}=${word(counter)}, written ${counted}x in the history` }),
    seen: idle && !basic
      ? "The program is not running: BASIC waits for a key. If it crashed or returned, the history no longer shows why; run it again with try_run" + (entry ? ` and address "${entry}".` : ".")
      : `Checked the last ${flow.steps.length} instructions (${(cycles / frameCycles).toFixed(1)} frames)${faults.length ? "" : "; no fault pattern in them"}.${faults.length || remarks.length || input.stopped ? "" : " For a fault at another time, c64_program run_and_check plays the program from its start."}`,
  };
  return { diagnosis, found: { faults, remarks } };
}

/** After a BRK only the program's side is of interest, not the KERNAL's way to the BRK vector. */
function withoutBrkEntry(history: NonNullable<MachineView["history"]>): NonNullable<MachineView["history"]> {
  for (let index = history.length - 1; index >= Math.max(0, history.length - 40); index -= 1) {
    if (history[index]!.bytes[0] === 0) return history.slice(0, index + 1);
    if (!isSystemCode(history[index]!.pc)) break;
  }
  return history;
}

const inRange = (pc: number, input: DiagnosisInput) => input.codeRange
  ? pc >= input.codeRange.start && pc <= input.codeRange.end
  : input.segments?.some((segment) => pc >= segment.start && pc <= segment.end) ?? true;

