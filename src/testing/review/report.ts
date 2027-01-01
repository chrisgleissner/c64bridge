/**
 * The text about a checked run. First what became of the program; then what is wrong whatever it is meant to be; then what
 * was measured and may be wanted. The report never says that all is in order: it names what was looked at.
 */
import type { Findings } from "../../debugger/diagnosis.js";
import type { BorderFrame } from "../borderProfile.js";
import { codePlace, hex2, hex4 } from "../../debugger/flow.js";
import { lookAtMemory } from "./memory.js";
import { outcomeOf } from "./outcome.js";
import { activityOf, lookAtPace, type Activity } from "./pace.js";
import { lookAtPicture } from "./picture.js";
import type { Replay } from "./replay.js";
import { lookAtSound } from "./sound.js";
import { at, count, frameAt, times, type Observation, type Symbols } from "./measurement.js";

export interface ReportInput {
  readonly replay: Replay;
  /** What diagnose found at some moments of the run; the last one is its end. */
  readonly diagnoses: ReadonlyArray<{ readonly frame: number; readonly found: Findings }>;
  readonly pictures: ReadonlyArray<{ readonly frame: number; readonly label: string; readonly picture: BorderFrame }>;
  readonly symbols: Symbols;
  /** Source line of an address, for example `34` or `src/main.asm:34`. */
  readonly lineOf?: (address: number) => string | undefined;
  /** Expectations of the script that were not met, how many there were, and steps that were not reached. */
  readonly failures?: readonly string[];
  readonly expectations?: number;
  readonly remaining?: number;
  /** Frame of the last input; a program that ends after one may do so on purpose. */
  readonly played?: number;
  /** Why the program did not start: the first cause of everything else. */
  readonly noStart?: string;
  /** The load range of a program that lies over memory of the system. */
  readonly loads?: string;
  /** Why the run ended before the wanted number of frames. */
  readonly cut?: string;
}

export interface RunReport {
  readonly summary: string;
  /** Wrong whatever the program is meant to be. */
  readonly faults: readonly string[];
  /** Measured; what stands out most comes first. */
  readonly seen: readonly string[];
  /** What was looked at, and values. */
  readonly measured: string;
  readonly activity?: Activity;
  /** The non-blank rows of the screen of a program that has ended at the prompt. */
  readonly screen?: string;
}

const addresses = (text: string) => new Set([...text.matchAll(/\$([0-9A-F]{4})\b/g)].map((match) => match[1]!));
/** Two texts of diagnose about the same thing differ in their counts and values, and in what they say behind the first sentence. */
const kernel = (text: string) => text.split(/\.\s/)[0]!.replace(/\$[0-9A-F]{2}\b/g, "#").replace(/(?<![$\w+])\d[\d.,]*/g, "#");

/** What diagnose finds and what can be the way into a crash. */
const CAUSES = ["ran_into_non_code", "return_to_wrong_address", "kernal_not_visible", "vector_without_kernal", "indirect_jump_wraps", "brk", "jam", "pc_outside_code", "stack_drift"];
/** What diagnose finds and what the CPU shows on the way to an endless loop. */
const LOOPS = ["loop_without_end", "compare_without_effect"];
/** Other findings of diagnose are observations. These are measured better over the whole run, or follow from the end of the program. */
const ELSEWHERE = /^(?:hang|left_program|code_overwritten|writes_code|handler_too_long|frame_counter_stopped|basic_error|stuck_pc|stack_low|recorded_crash|sid_|possible_)/;
const WEIGHTS: Readonly<Record<string, number>> = { irq_not_acknowledged: 98, irq_changes_register: 97, stack_drift: 96, raster_line_unreachable: 92, nmi_not_acknowledged: 90, io_not_visible: 82, kernal_error_ignored: 72, keyboard_ports: 70, reads_past_label: 83, writes_past_label: 81, collision_read_twice: 84, pointer_without_carry: 78, carry_not_set: 76 };
const OTHER = 35;
const VIC = 60;
/** What to do about a finding is for diagnose to say; here it can be wanted. */
const withoutAdvice = (text: string) => text.split(/(?<=\.)\s+(?=[A-Z])/).filter((sentence) => !/^(?:Use|Set|Put|Move|Write|Save|Protect|Rename|Trace|LDA|Unless that is meant)\b/.test(sentence)).join(" ");

interface Diagnosed { readonly kind: string; readonly frame: number; readonly text: string }

/** What diagnose found at some moment of the run, each once. The last moment comes first: it is the state that remains. */
function diagnosed(diagnoses: ReportInput["diagnoses"]): Diagnosed[] {
  const all = new Map<string, Diagnosed>();
  for (const { frame, found } of [...diagnoses].reverse()) {
    const before = [...all.values()];
    for (const { kind, text } of [...found.faults, ...found.remarks]) {
      const key = kernel(text);
      // The same defect seen from another place, such as another ADC after the same SED. Addresses of the chips name no place.
      const places = addresses(text);
      const again = before.some((entry) => entry.kind === kind && [...addresses(entry.text)].some((address) => !/^D[0-7]/.test(address) && places.has(address)));
      if (!all.has(key) && !again) all.set(key, { kind, frame, text });
    }
  }
  return [...all.values()];
}

/** The instruction on the way to the end that is another one than the program was loaded with, and the store that changed it. */
function overwritten({ replay, symbols }: ReportInput, end: number, image: { readonly start: number; readonly end: number } | undefined): string | undefined {
  const { ram, initial, writer } = replay;
  const place = [end, ...replay.recent()].find((address) => image && address >= image.start && address < image.end && ram[address] !== initial[address] && writer[address] !== 0);
  return place === undefined ? undefined : `The instruction at ${codePlace(place, symbols)} had been overwritten by ${codePlace(writer[place]! - 1, symbols)} ($${hex2(initial[place]!)} -> $${hex2(ram[place]!)}).`;
}

/** The way into a BRK or a JAM, its first cause first. */
function crash(input: ReportInput, all: readonly Diagnosed[]): string[] {
  const { replay, symbols } = input;
  const { kind, pc, handler } = replay.end!;
  const address = hex4(pc);
  const last = all.filter((entry) => entry.frame === input.diagnoses[input.diagnoses.length - 1]?.frame && CAUSES.includes(entry.kind)).sort((left, right) => CAUSES.indexOf(left.kind) - CAUSES.indexOf(right.kind));
  const known = last.find(({ text }) => addresses(text).has(address));
  const from = replay.left && `; the program left its memory at ${at(replay.left.pc, symbols)}, which went to ${codePlace(replay.left.to, symbols)}`;
  const text = known?.text ?? `${kind === "jam" ? "The CPU halted at a JAM opcode" : "The CPU executed BRK"} at ${codePlace(pc, symbols)}${from ?? ""}.`;
  const taken = handler === undefined ? "" : ` The interrupt handler ${at(handler, symbols)} took it for an interrupt, because it does not test the B flag.`;
  const others = handler === undefined ? last.filter((entry) => entry !== known && entry.kind !== kind && entry.kind !== "pc_outside_code").slice(0, 1).map((entry) => entry.text) : [];
  const changed = overwritten(input, pc, replay.image);
  return [`${text}${taken}${changed ? ` ${changed}` : ""}`, ...others];
}

function oneColour({ pixels }: BorderFrame): boolean {
  return pixels.length > 0 && pixels.every((pixel) => pixel === pixels[0]);
}

export function reportRun(input: ReportInput): RunReport {
  const { replay, symbols, remaining = 0, failures = [], pictures, loads, noStart } = input;
  const lines = (text: string) => input.lineOf ? addLines(text, input.lineOf) : text;
  const left = `${input.cut === undefined ? "" : `, ${input.cut}`}${remaining > 0 ? `; ${times(remaining, "script step")} did not run` : ""}.`;
  // Nothing of the program was executed, so there is nothing to look at.
  if (noStart !== undefined) return { summary: `The program did not start (${replay.timing.name})${left}`, faults: [lines(noStart)], seen: [], measured: "" };
  const all = diagnosed(input.diagnoses);
  const error = replay.returned && all.find(({ kind }) => kind === "basic_error")?.text;
  const outcome = outcomeOf(replay, symbols, { ...(input.played === undefined ? {} : { played: input.played }), ...(error === undefined ? {} : { error: error.split(":")[0]! }) });
  const loop = outcome.turns ? undefined : all.find(({ kind }) => outcome.cause === undefined ? LOOPS.includes(kind) : kind === outcome.cause);
  const faults = [
    ...(replay.end && replay.end.kind !== "reset" ? crash(input, all) : []),
    ...(error === undefined ? [] : [error]),
    // With its cause, diagnose says the same and why.
    ...(outcome.fault === undefined ? [] : [outcome.cause && loop ? withoutAdvice(loop.text) : `${outcome.fault}${loop && replay.returned === undefined ? ` ${withoutAdvice(loop.text)}` : ""}`]),
    ...(replay.overflow ? [`The stack is full in frame ${frameAt(replay, replay.overflow.cycle)}: the push at ${at(replay.overflow.pc, symbols)} goes over its end and overwrites the oldest entries.`] : []),
    ...failures,
  ];
  const parts = [lookAtPace(replay, symbols), lookAtMemory(replay, symbols), lookAtPicture(replay, symbols), lookAtSound(replay, symbols)];
  const drift = all.some(({ kind }) => kind === "stack_drift");
  const last = pictures[pictures.length - 1];
  // Behind a BRK that the program's handler took for an interrupt, everything is a consequence, and the machine ran on until it was seen.
  const wild = replay.end?.handler === undefined ? undefined : input.diagnoses[input.diagnoses.length - 1]?.frame;
  const observations: Observation[] = [
    ...all.filter((entry) => entry.frame !== wild && !ELSEWHERE.test(entry.kind) && entry !== loop && !faults.includes(entry.text) && (!CAUSES.includes(entry.kind) || (entry.kind === "stack_drift" && !replay.end)))
      .map(({ kind, frame, text }) => ({ weight: WEIGHTS[kind] ?? (/^(?:vic|sprite)_/.test(kind) ? VIC : OTHER), text: `${frame < replay.completed && frame > 0 ? `Frame ${frame}: ` : ""}${withoutAdvice(text)}` })),
    ...parts.flatMap(({ seen }) => seen).filter(({ text }) => !drift || !text.startsWith("The stack grows: its pointer")),
    ...(last && wild === undefined && oneColour(last.picture) ? [{ weight: 70, text: "The last picture is one colour." }] : []),
  ];
  // What a fault has named is not named again.
  const named = new Set(faults.flatMap((text) => [...addresses(text)].slice(0, 1)));
  const seen = observations.sort((one, other) => other.weight - one.weight).filter(({ text }) => !named.has([...addresses(text)][0] ?? ""));
  const met = (input.expectations ?? 0) - failures.length;
  const values = [...(replay.gap && replay.end?.kind !== "reset" ? ["some instructions were not seen"] : []), ...(loads === undefined ? [] : [loads]), ...parts.flatMap((part) => part.values), ...(met > 0 ? [`${times(met, "expectation")} met`] : [])];
  return {
    summary: lines(`${outcome.text}${left}`), faults: faults.map(lines), seen: seen.map(({ text }) => lines(text)),
    measured: `Looked at: ${parts.flatMap(({ looked }) => looked).join(", ")}.${values.length > 0 ? ` ${values[0]![0]!.toUpperCase()}${values.join("; ").slice(1)}.` : ""}${parts.flatMap(({ more }) => (more === undefined ? [] : [`\n${more}`])).join("")}`,
    activity: placed(activityOf(replay, symbols), input.lineOf),
    ...(replay.returned === undefined ? {} : { screen: replay.screenText().split("\n").map((row) => row.trim()).filter((row) => row !== "").join("\n") }),
  };
}

/** The places with their source lines. */
function placed(activity: Activity, lineOf: ReportInput["lineOf"]): Activity {
  const named = <T extends { readonly place: string }>(entry: T | undefined) => entry && { ...entry, place: lineOf ? addLines(entry.place, lineOf) : entry.place };
  return { ...activity, loop: named(activity.loop), handler: named(activity.handler) };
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

const LONGEST_SCREEN = 600;

/** The screen with a line that names it; of a long one the last rows, where the prompt and the last output are. */
export function screenLines({ screen }: RunReport, where = ""): string[] {
  if (!screen) return [];
  const rows = screen.split("\n");
  let kept = rows.length;
  while (rows.slice(-kept).join("\n").length > LONGEST_SCREEN) kept -= 1;
  return [`Screen at the end${where}${kept < rows.length ? ` (the last ${kept} rows)` : ""}:`, ...rows.slice(-kept)];
}

/** A finding in a few words. */
const brief = (text: string) => shorten(text.replace(/^Frame \d+: /, ""), 85).replace(/(?<!\.)[.:]$/, "");
/** The same finding of another run of the program: its numbers and addresses may differ. */
export const sameText = (text: string) => text.replace(/^Frame \d+: /, "").replace(/\b(Sprite|Voice) (\d)/g, (_all, part: string, number: string) => `${part} ${"ABCDEFGH"[Number(number)]}`).replace(/\$[0-9A-F]+|line \d+|[\d.,]+/g, "#").slice(0, 90);

const MOST_FAULTS = 4;
const MOST_SEEN = 5;

/**
 * The report: the first line, the faults, what stands out most of the rest, and what was looked at. `known` has the texts of
 * earlier reports about this program, which need no second explanation; the new ones are added.
 */
export function reportText(report: RunReport, extra: readonly string[] = [], known = new Set<string>()): string {
  const { summary, faults, seen, measured } = report;
  const earlier = new Set(known);
  const line = (head: string) => (text: string) => {
    known.add(sameText(text));
    return earlier.has(sameText(text)) ? `${head}as before: ${brief(text)}.`.replace(/\.{4}$/, "...") : `${head}${shorten(text, LONGEST_FAULT)}`;
  };
  const more = (all: readonly string[], most: number) => all.length > most ? [`And ${count(all.length - most)} more.`] : [];
  return [
    summary, ...faults.slice(0, MOST_FAULTS).map(line("Fault: ")), ...more(faults, MOST_FAULTS),
    ...(seen.length > 0 ? ["May be wanted:", ...seen.slice(0, MOST_SEEN).map(line("- ")), ...more(seen, MOST_SEEN)] : []),
    ...(measured ? [measured] : []), ...screenLines(report), ...extra,
  ].join("\n");
}
