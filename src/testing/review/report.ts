/** One short text about a checked run: what is wrong, most serious first, what may be wanted, and what was measured. */
import type { Diagnosis } from "../../debugger/diagnosis.js";
import type { BorderFrame } from "../borderProfile.js";
import { codePlace, hex4 } from "../../debugger/flow.js";
import { judgeMemory } from "./memory.js";
import { activityOf, cameToNothing, judgePace, type Activity } from "./pace.js";
import { judgePicture } from "./picture.js";
import type { Replay } from "./replay.js";
import { judgeSound, players } from "./sound.js";
import { at, count, RANK, times, type Finding, type Symbols } from "./verdict.js";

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
  /** Why the program did not start: the first cause of everything else. */
  readonly noStart?: string;
  /** The load range of a program that lies over memory of the system. */
  readonly loads?: string;
  /** Why the run ended before the wanted number of frames. */
  readonly cut?: string;
}

export interface RunReport {
  readonly summary: string;
  readonly faults: readonly string[];
  readonly notes: readonly string[];
  readonly measured: string;
  /** Faults of a kind of which others are in the list. */
  readonly more?: number;
  /** Steps of the script did not run, so the program was not checked as far as the caller wanted. */
  readonly incomplete?: boolean;
  readonly activity?: Activity;
}

const addresses = (text: string) => new Set([...text.matchAll(/\$([0-9A-F]{4})\b/g)].map((match) => match[1]!));
/** Two texts of diagnose about the same fault differ in their counts and values, and in what they say behind the first sentence. */
const kernel = (text: string) => text.split(/\.\s/)[0]!.replace(/\$[0-9A-F]{2}\b/g, "#").replace(/(?<![$\w+])\d[\d.,]*/g, "#");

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
  // The store that runs too far is the cause of the overwritten code and of the crash in it.
  const cause = ({ text }: Finding) => /the index goes \d+ byte\(s\) too far/.test(text) ? 0 : 1;
  return { faults: [...faults.values()].sort((left, right) => cause(left) - cause(right)), notes: [...notes.values()] };
}

/** Frames after which a main program that has left its memory for a place without code does not come back. */
const AWAY = 20;

/** A BRK that the program's own interrupt handler took for an interrupt: what came after it is a consequence. */
function ranInto({ replay, diagnoses, symbols }: ReportInput, pc: number, handler: number): { faults: Finding[]; notes: Finding[] } {
  const brk = replay.frameOf(replay.end!.cycle);
  const earlier = diagnosed(diagnoses.filter(({ frame }) => frame < brk));
  const address = hex4(pc);
  // It can name the place where an RTS or a JMP is missing.
  const known = diagnosed(diagnoses.slice(-1)).faults.find(({ text }) => /BRK/.test(text) && addresses(text).has(address))?.text.replace(/\.$/, "");
  const text = `${known ?? `The CPU executed BRK at ${codePlace(pc, symbols)}`}. The interrupt handler ${at(handler, symbols)} took it for an interrupt, because it does not test the B flag.`;
  return { faults: [{ rank: RANK.crash, text }, ...earlier.faults], notes: earlier.notes };
}

function oneColour({ pixels }: BorderFrame): boolean {
  return pixels.length > 0 && pixels.every((pixel) => pixel === pixels[0]);
}

function headline({ replay, remaining = 0, cut }: ReportInput): string {
  const frames = `${times(replay.completed, "frame")} (${replay.timing.name})${cut === undefined ? "" : `, ${cut}`}`;
  const left = remaining > 0 ? `; ${times(remaining, "script step")} did not run` : "";
  if (replay.instructions === 0) return `The program did not start (${replay.timing.name})${left}`;
  if (replay.end) return `The program ${replay.end.kind === "jam" ? "jammed" : "crashed with BRK"} in frame ${replay.frameOf(replay.end.cycle)}${left}`;
  if (replay.returned !== undefined) return `Checked ${frames}; the program returned to BASIC in frame ${replay.frameOf(replay.returned)}${left}`;
  return `Checked ${frames}${left}`;
}

export function reportRun(input: ReportInput): RunReport {
  const { replay, symbols } = input;
  const withLines = ({ text }: Finding) => input.lineOf ? addLines(text, input.lineOf) : text;
  const noStart = input.noStart === undefined ? [] : [{ rank: RANK.crash, text: input.noStart }];
  // Nothing of the program was executed, so there is nothing to judge.
  if (replay.instructions === 0) return { summary: `${headline(input)}: ${times(noStart.length, "fault")}.`, faults: noStart.map(withLines), notes: [], measured: "", ...((input.remaining ?? 0) > 0 ? { incomplete: true } : {}) };
  const found = replay.end?.handler === undefined ? diagnosed(input.diagnoses) : ranInto(input, replay.end.pc, replay.end.handler);
  // Diagnose sees only that instructions are others than at the start. A program that goes on with them changed them on purpose.
  const patched = ({ text }: Finding, how: (loop: boolean | undefined) => boolean) => text.startsWith("The program's code was overwritten") && [...addresses(text)].every((address) => how(replay.patched.get(parseInt(address, 16))));
  // What BASIC made of code that never ran is a consequence.
  const [crashed, remarks] = noStart.length > 0 ? [[], []] : [found.faults.filter((fault) => replay.end || !patched(fault, (loop) => loop !== undefined)), found.notes.filter((note) => !patched(note, (loop) => loop === true))];
  if (replay.end && crashed.length === 0) {
    const from = replay.left && `; the program left its memory at ${at(replay.left.pc, symbols)}, which went to ${codePlace(replay.left.to, symbols)}`;
    crashed.push({ rank: RANK.crash, text: `${replay.end.kind === "jam" ? "The CPU halted at a JAM opcode" : "The CPU executed BRK"} at ${codePlace(replay.end.pc, symbols)}${from ?? ""}.` });
  } else if (!replay.end && replay.left?.unknown && replay.last - replay.left.cycle > AWAY * replay.frameCycles) {
    const { pc, to, cycle } = replay.left;
    crashed.unshift({ rank: RANK.crash, text: `The program left its memory in frame ${replay.frameOf(cycle)} and never came back: ${at(pc, symbols)} went to ${codePlace(to, symbols)}, where nothing was loaded or written.` });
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
  const faults = [...noStart, ...crashed, ...(input.failures ?? []).map((text) => ({ rank: RANK.expectation, text })), ...judged].sort((left, right) => left.rank - right.rank);
  const met = (input.expectations ?? 0) - (input.failures?.length ?? 0);
  const more = [memory, picture, sound].reduce((sum, judgement) => sum + (judgement.more ?? 0), 0);
  const remaining = (input.remaining ?? 0) > 0;
  // An expectation that was met shows that the program did something.
  const nothing = faults.length === 0 && !remaining && met <= 0 && replay.returned === undefined && cameToNothing(replay);
  // The one colour of a display that is off follows from it.
  if (nothing) notes.splice(0, notes.length, { rank: RANK.time, text: `No main loop ran: in ${times(replay.completed, "frame")} the program never waited for a frame, a key or an interrupt, and its display stayed off. At the end it was at ${codePlace(replay.at, symbols)}. The start-up takes longer than this run, or never ends.` }, ...notes.filter(({ text }) => !/one colour/.test(text)));
  const incomplete = remaining || nothing;
  const none = remaining ? "not checked to the end" : nothing ? "not judged, because no main loop ran" : "no fault";
  return {
    ...(more > 0 ? { more } : {}), ...(incomplete ? { incomplete } : {}),
    summary: `${headline(input)}: ${faults.length === 0 ? none : times(faults.length, "fault")}${more > 0 ? ` and ${count(more)} more like them` : ""}.`,
    activity: placed(activityOf(replay, symbols), input.lineOf),
    faults: faults.map(withLines), notes: notes.map(withLines),
    measured: [
      ...(replay.gap ? ["some instructions were not seen"] : []),
      input.loads,
      pace.measured,
      ...(memory.faults.length === 0 ? [memory.measured] : []),
      picture.measured,
      ...(sound.faults.length === 0 ? [sound.measured] : []),
      ...(met > 0 ? [`${times(met, "expectation")} met`] : []),
    ].filter((text): text is string => text !== undefined).join("; "),
  };
}

/** The places with their source lines. */
function placed(activity: Activity, lineOf: ReportInput["lineOf"]): Activity {
  const named = <T extends { readonly place: string }>(entry: T | undefined) => entry && { ...entry, place: lineOf ? addLines(entry.place, lineOf) : entry.place };
  return { ...activity, loop: named(activity.loop), handler: named(activity.handler), waits: named(activity.waits) };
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
/** `label+3 ($C012, line 34)` */
const PLACE = /[^\s(]+ \(\$[0-9A-F]{4}(?:, line [^)]+)?\)/;

/** At most about `length` characters, but always with the first place that the text names. */
export function shorten(text: string, length: number): string {
  const place = PLACE.exec(text);
  if (text.length <= length || !place) return clip(text, length);
  const end = place.index + place[0].length;
  if (end <= length - 3) return clip(text, length);
  return end <= length + 60 ? `${text.slice(0, end)}...` : `${clip(text, length)} ${place[0]}`;
}

/** A fault in a few words. */
const brief = (text: string) => shorten(text.replace(/^Frame \d+: /, ""), 85).replace(/(?<!\.)[.:]$/, "");
const all = (texts: readonly string[]) => `${texts.map(brief).join("; ")}.`.replace(/\.{4}$/, "...");
/** The same fault of another run of the program: its numbers and addresses may differ. */
const sameFault = (text: string) => text.replace(/^Frame \d+: /, "").replace(/\b(Sprite|Voice) (\d)/g, (_all, part: string, number: string) => `${part} ${"ABCDEFGH"[Number(number)]}`).replace(/\$[0-9A-F]+|line \d+|[\d.,]+/g, "#").slice(0, 90);

/**
 * The report in about `limit` characters: the first faults in full, the others in a few words, then the measured values and
 * the remarks. `known` has the faults of earlier reports about this program, which need no second explanation; the new ones
 * are added.
 */
export function reportText({ summary, faults, notes, measured }: RunReport, extra: readonly string[] = [], { limit = 1500, known = new Set<string>() }: { readonly limit?: number; readonly known?: Set<string> } = {}): string {
  const lines = [summary];
  const tail = [...(measured ? [`Measured: ${clip(measured, 420)}.`] : []), ...extra];
  let room = limit - summary.length - tail.reduce((sum, line) => sum + line.length + 1, 0);
  const fresh = faults.filter((fault) => !known.has(sameFault(fault)));
  const before = faults.filter((fault) => known.has(sameFault(fault)));
  const add = (line: string) => { lines.push(line); room -= line.length + 1; };
  let shown = 0;
  for (const fault of fresh) {
    const line = `${shown + 1}. ${shorten(fault, LONGEST_FAULT)}`;
    // Two faults are always explained, however long the rest is.
    if (shown >= 2 && line.length + 1 > room - 90 * (faults.length - shown - 1)) break;
    add(line);
    shown += 1;
  }
  const rest = fresh.slice(shown);
  if (rest.length > 0) add(`In short: ${all(rest)}`);
  if (before.length > 0) add(`As before: ${all(before)}`);
  for (const fault of fresh.slice(0, shown)) known.add(sameFault(fault));
  const seen = notes.filter((note) => known.has(sameFault(note)));
  if (seen.length > 0) add(`Look at, as before: ${all(seen)}`);
  for (const note of notes) {
    if (seen.includes(note)) continue;
    const line = `Look at: ${shorten(note, LONGEST_FAULT)}`;
    if (line.length + 1 > room) break;
    add(line);
    known.add(sameFault(note));
  }
  return [...lines, ...tail].join("\n");
}
