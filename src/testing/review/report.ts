/** One short text about a checked run: what is wrong, most serious first, what may be wanted, and what was measured. */
import type { Diagnosis } from "../../debugger/diagnosis.js";
import type { BorderFrame } from "../borderProfile.js";
import { judgeMemory } from "./memory.js";
import { judgePace } from "./pace.js";
import { judgePicture } from "./picture.js";
import type { Replay } from "./replay.js";
import { judgeSound, players } from "./sound.js";
import { at, RANK, times, type Finding, type Symbols } from "./verdict.js";

export interface ReportInput {
  readonly replay: Replay;
  readonly diagnoses: ReadonlyArray<{ readonly frame: number; readonly diagnosis: Diagnosis }>;
  readonly pictures: ReadonlyArray<{ readonly frame: number; readonly label: string; readonly picture: BorderFrame }>;
  readonly symbols: Symbols;
  /** Source line of an address, for example `34` or `src/main.asm:34`. */
  readonly lineOf?: (address: number) => string | undefined;
  /** Expectations of the script that were not met, how many there were, and steps that were not reached. */
  readonly failures?: readonly string[];
  readonly expectations?: number;
  readonly remaining?: number;
}

export interface RunReport {
  readonly summary: string;
  readonly faults: readonly string[];
  readonly notes: readonly string[];
  readonly measured: string;
}

const addresses = (text: string) => new Set([...text.matchAll(/\$([0-9A-F]{4})\b/g)].map((match) => match[1]!));
/** Two texts of diagnose about the same fault differ in their counts. */
const kernel = (text: string) => text.replace(/\d+/g, "#");

/** Remarks of diagnose that are measured faults of a whole run, and those that say nothing about its quality. */
const FAULTY_REMARK = /took [\d.]+ frames|both enter the|failed with error/;
const HARMLESS_REMARK = /Self-modifying code|has ended|JAM opcode|An NMI of CIA2/;

/** What diagnose found at some moment of the run, each fault once. The last moment comes first: it is the state that remains. */
function diagnosed(diagnoses: ReportInput["diagnoses"]): { faults: Finding[]; notes: Finding[] } {
  const faults = new Map<string, Finding>();
  const notes = new Map<string, Finding>();
  const last = diagnoses[diagnoses.length - 1];
  for (const { frame, diagnosis } of last ? [last, ...diagnoses.slice(0, -1)] : []) {
    const remarks = diagnosis.notes ?? [];
    const add = (into: Map<string, Finding>, text: string) => {
      const key = kernel(text);
      if (!into.has(key)) into.set(key, { rank: RANK.crash, text: frame === last!.frame ? text : `Frame ${frame}: ${text}` });
    };
    for (const text of [...diagnosis.faults ?? [], ...remarks.filter((remark) => FAULTY_REMARK.test(remark))]) add(faults, text);
    for (const text of remarks) if (!FAULTY_REMARK.test(text) && !HARMLESS_REMARK.test(text)) add(notes, text);
  }
  return { faults: [...faults.values()], notes: [...notes.values()] };
}

function oneColour({ pixels }: BorderFrame): boolean {
  return pixels.length > 0 && pixels.every((pixel) => pixel === pixels[0]);
}

function headline({ replay, remaining = 0 }: ReportInput): string {
  const frames = `${times(replay.completed, "frame")} (${replay.timing.name})`;
  const left = remaining > 0 ? `; ${times(remaining, "script step")} did not run` : "";
  if (replay.end) return `The program ${replay.end.kind === "jam" ? "jammed" : "crashed with BRK"} in frame ${replay.frameOf(replay.end.cycle)}${left}`;
  if (replay.returned !== undefined) return `Checked ${frames}; the program returned to BASIC in frame ${replay.frameOf(replay.returned)}${left}`;
  return `Checked ${frames}${left}`;
}

export function reportRun(input: ReportInput): RunReport {
  const { replay, symbols } = input;
  const { faults: crashed, notes: remarks } = diagnosed(input.diagnoses);
  if (replay.end && crashed.length === 0) {
    crashed.push({ rank: RANK.crash, text: `${replay.end.kind === "jam" ? "The CPU halted at a JAM opcode" : "The CPU executed BRK"} at ${at(replay.end.pc, symbols)}.` });
  }
  const known = crashed.map(({ text }) => addresses(text));
  const memory = judgeMemory(replay, symbols);
  const pace = judgePace(replay, symbols, players(replay));
  const picture = judgePicture(replay, symbols, pace.faults.length > 0);
  const sound = judgeSound(replay, symbols);
  // A fault that diagnose has explained with the same instruction needs no second text.
  const judged = [memory, pace, picture, sound].flatMap(({ faults }) => faults).filter(({ text }) => {
    const [first] = addresses(text);
    return first === undefined || !known.some((set) => set.has(first));
  });
  const last = input.pictures[input.pictures.length - 1];
  const notes = [...remarks, ...memory.notes, ...picture.notes, ...sound.notes, ...(last && oneColour(last.picture) ? [{ rank: RANK.picture, text: "The last picture is one colour." }] : [])];
  const faults = [...crashed, ...(input.failures ?? []).map((text) => ({ rank: RANK.expectation, text })), ...judged].sort((left, right) => left.rank - right.rank);
  const withLines = ({ text }: Finding) => input.lineOf ? addLines(text, input.lineOf) : text;
  const met = (input.expectations ?? 0) - (input.failures?.length ?? 0);
  return {
    summary: `${headline(input)}: ${faults.length === 0 ? "no fault" : times(faults.length, "fault")}.`,
    faults: faults.map(withLines), notes: notes.map(withLines),
    measured: [
      ...(replay.gap ? ["some instructions were not seen"] : []),
      pace.measured,
      ...(memory.faults.length === 0 ? [memory.measured] : []),
      ...(picture.faults.length === 0 ? [picture.measured] : []),
      ...(sound.faults.length === 0 ? [sound.measured] : []),
      ...(met > 0 ? [`${times(met, "expectation")} met`] : []),
    ].filter((text): text is string => text !== undefined).join("; "),
  };
}

/** `label ($C012)` becomes `label ($C012, line 34)`, the first time that an address is named. */
export function addLines(text: string, lineOf: (address: number) => string | undefined): string {
  const seen = new Set<string>();
  return text.replace(/\(\$([0-9A-F]{4})\)/g, (all, digits: string) => {
    if (seen.has(digits)) return all;
    seen.add(digits);
    const line = lineOf(parseInt(digits, 16));
    return line === undefined ? all : `($${digits}, line ${line})`;
  });
}

const LONGEST_FAULT = 330;
const clip = (text: string, length: number) => text.length <= length ? text : `${text.slice(0, length - 3).replace(/\s+\S*$/, "")}...`;

/** The report in at most `limit` characters: the first faults in full, then the measured values, then the remarks. */
export function reportText({ summary, faults, notes, measured }: RunReport, extra: readonly string[] = [], limit = 1500): string {
  const lines = [summary];
  const tail = [...(measured ? [`Measured: ${clip(measured, 420)}.`] : []), ...extra];
  let room = limit - summary.length - tail.reduce((sum, line) => sum + line.length + 1, 0);
  let left = faults.length;
  for (const [index, fault] of faults.entries()) {
    const line = `${index + 1}. ${clip(fault, LONGEST_FAULT)}`;
    if (line.length + 1 > room - (left > 1 ? 30 : 0)) break;
    lines.push(line);
    room -= line.length + 1;
    left -= 1;
  }
  if (left > 0) { const more = `${times(left, "more fault")} not shown.`; lines.push(more); room -= more.length + 1; }
  for (const note of notes) {
    const line = `Look at: ${clip(note, LONGEST_FAULT)}`;
    if (line.length + 1 > room) break;
    lines.push(line);
    room -= line.length + 1;
  }
  return [...lines, ...tail].join("\n");
}
