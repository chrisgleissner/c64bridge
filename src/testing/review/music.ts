/** Music, from what the program writes to the SID: tempo, key, the notes of each voice, and where the tune starts again. */
import type { Replay } from "./replay.js";
import { median, times } from "./measurement.js";

/** One gated note; times in seconds since the start of the program. `semitone`: above C-0; missing for a drum or an effect without one pitch. */
export interface PlayedNote { readonly voice: number; readonly at: number; readonly end: number; readonly kind: "pitch" | "arpeggio" | "noise" | "sweep"; readonly semitone?: number }

export interface Music {
  readonly notes: readonly PlayedNote[];
  /** Seconds between two steps, the share of the starts that lie on one. */
  readonly grid?: { readonly step: number; readonly share: number };
  /** Seconds after which the same notes come again. */
  readonly repeat?: number;
  readonly seconds: number;
}

const CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** Fewer notes than this are sound effects, not a tune. */
const TUNE = 16;
/** Notes that have to come again before a tune counts as repeated. */
const SAME = 24;
/** A player that runs once per frame starts a note up to half a frame beside an even beat, and some more for its own run time. */
const BESIDE = 0.6;

const nameOf = (semitone: number) => `${CLASSES[((semitone % 12) + 12) % 12]}${Math.floor(semitone / 12)}`;

export function playedNotes(replay: Replay, clock: number): PlayedNote[] {
  const { sid, frameCycles } = replay;
  const notes: PlayedNote[] = [];
  const voices = [0, 1, 2].map(() => ({ frequency: 0, control: 0, since: 0, start: -1, spent: new Map<number, number>(), noise: 0 }));
  const settle = (voice: (typeof voices)[number], cycle: number) => {
    const span = cycle - voice.since;
    if (voice.start >= 0 && span > 0) {
      const wave = voice.control >> 4;
      if (wave & 8) voice.noise += span;
      else if (wave && voice.frequency > 0) {
        const semitone = Math.round(57 + 12 * Math.log2((voice.frequency * clock) / 0x1000000 / 440));
        voice.spent.set(semitone, (voice.spent.get(semitone) ?? 0) + span);
      }
    }
    voice.since = cycle;
  };
  const finish = (index: number, cycle: number) => {
    const voice = voices[index]!;
    if (voice.start < 0) return;
    const parts = [...voice.spent].sort((left, right) => right[1] - left[1]);
    const pitched = parts.reduce((sum, [, span]) => sum + span, 0);
    const total = pitched + voice.noise;
    // Less than half a frame is the player at work, not a note.
    if (total >= frameCycles / 2) {
      const place = { voice: index, at: (voice.start - replay.top) / clock, end: (cycle - replay.top) / clock };
      const [first] = parts;
      const alternating = parts.filter(([, span]) => span >= pitched * 0.15);
      if (voice.noise >= total * 0.3 || !first) notes.push({ ...place, kind: "noise" });
      else if (first[1] >= pitched * 0.6) notes.push({ ...place, kind: "pitch", semitone: first[0] });
      else if (alternating.length >= 2 && alternating.reduce((sum, [, span]) => sum + span, 0) >= pitched * 0.8) notes.push({ ...place, kind: "arpeggio", semitone: Math.min(...alternating.map(([semitone]) => semitone)) });
      else notes.push({ ...place, kind: "sweep" });
    }
    voice.start = -1;
    voice.spent.clear();
    voice.noise = 0;
  };
  for (let entry = 0; entry < sid.count; entry += 1) {
    const register = sid.register[entry]!;
    if (register >= 21) continue;
    const kind = register % 7;
    if (kind !== 0 && kind !== 1 && kind !== 4) continue;
    const index = Math.floor(register / 7);
    const voice = voices[index]!;
    const [value, cycle] = [sid.value[entry]!, sid.cycle[entry]!];
    settle(voice, cycle);
    if (kind === 0) voice.frequency = (voice.frequency & 0xff00) | value;
    else if (kind === 1) voice.frequency = (voice.frequency & 0xff) | (value << 8);
    else {
      if (value & 1 && !(voice.control & 1)) voice.start = cycle;
      else if (!(value & 1) && voice.control & 1) finish(index, cycle);
      voice.control = value;
    }
  }
  const end = sid.full ? sid.cycle[sid.count - 1]! : replay.last;
  voices.forEach((voice, index) => { settle(voice, end); finish(index, end); });
  return notes.sort((left, right) => left.at - right.at);
}

/** The largest step on which nearly all notes start. A larger one leaves notes out, a smaller one says less. */
function gridOf(starts: readonly number[], frame: number): Music["grid"] {
  const span = starts[starts.length - 1]! - starts[0]!;
  const gaps = starts.slice(1).map((start, index) => start - starts[index]!).filter((gap) => gap > frame * 1.5);
  if (gaps.length < 8) return undefined;
  const fit = (step: number) => {
    // The step is made exact from the start outwards: a small error adds up over a long tune.
    let exact = step;
    for (const part of [0.05, 0.2, 0.5, 1]) {
      const near = starts.filter((start) => start - starts[0]! <= Math.max(span * part, step * 8));
      const beats = near.map((start) => (start - starts[0]!) / exact);
      const whole = beats.map(Math.round);
      const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
      const [meanWhole, meanBeats] = [mean(whole), mean(beats)];
      // The slope of a line that need not pass through the first note, which may itself lie beside the beat.
      const square = whole.reduce((sum, value) => sum + (value - meanWhole) ** 2, 0);
      if (square > 0) exact *= whole.reduce((sum, value, index) => sum + (value - meanWhole) * (beats[index]! - meanBeats), 0) / square;
    }
    const beside = starts.map((start) => { const beats = (start - starts[0]!) / exact; return (beats - Math.round(beats)) * exact; });
    const middle = median(beside);
    return { step: exact, share: beside.filter((value) => Math.abs(value - middle) <= frame * BESIDE).length / starts.length };
  };
  const shortest = [...gaps].sort((left, right) => left - right)[Math.floor(gaps.length * 0.05)]!;
  // A step of 6.48 frames gives distances of 6 and 7: their mean is near enough to the step for a long tune.
  const meanFrom = (least: number): number => {
    const alike = gaps.filter((gap) => gap >= least && gap < least + frame * 2);
    return alike.reduce((sum, gap) => sum + gap, 0) / alike.length;
  };
  const mean = meanFrom(shortest - frame * 0.5);
  // Where few notes are short, their distances are too few for a mean; the usual distance is a multiple of the step.
  const usual = meanFrom(median(gaps) - frame);
  // A step close to the tolerance would fit any notes.
  const fits = [...[1, 2, 3, 4].flatMap((parts) => [shortest / parts, mean / parts]), ...[2, 3, 4].map((parts) => usual / parts)].filter((step) => step >= frame * 3).map(fit);
  return fits.find(({ share }) => share >= 0.95) ?? fits.filter(({ share }) => share >= 0.8).sort((left, right) => right.share - left.share)[0];
}

function repeatOf(notes: readonly PlayedNote[], frame: number): number | undefined {
  const alike = (left: PlayedNote, right: PlayedNote) => left.voice === right.voice && left.kind === right.kind && left.semitone === right.semitone;
  // Notes that start in the same frame may come in another order.
  const order = (list: readonly PlayedNote[]) => [...list].sort((left, right) => Math.round((left.at - right.at) / (frame * 2)) || left.voice - right.voice);
  const sorted = order(notes);
  for (let from = 1; from + SAME <= sorted.length; from += 1) {
    const later = sorted.length - from;
    // A short pattern that is played twice is not the whole tune: everything up to the end has to come again.
    const shift = sorted[from]!.at - sorted[0]!.at;
    if (shift < 8) continue;
    let same = 0;
    while (same < later && alike(sorted[same]!, sorted[from + same]!) && Math.abs(sorted[from + same]!.at - sorted[same]!.at - shift) <= frame * 1.5) same += 1;
    if (same >= later - 3 && same >= SAME) return shift;
  }
  return undefined;
}

export function musicOf(replay: Replay, clock: number): Music | undefined {
  const notes = playedNotes(replay, clock);
  if (notes.length < TUNE || new Set(notes.flatMap(({ semitone }) => semitone ?? [])).size < 4) return undefined;
  const frame = replay.frameCycles / clock;
  const grid = gridOf(notes.map(({ at }) => at), frame);
  const repeat = repeatOf(notes, frame);
  return { notes, seconds: (replay.last - replay.top) / clock, ...(grid ? { grid } : {}), ...(repeat ? { repeat } : {}) };
}

/** The major scale, and its relative minor, that holds most of the notes. */
function keyText(notes: readonly PlayedNote[]): string | undefined {
  const pitches = notes.flatMap(({ kind, semitone }) => (kind === "pitch" ? [semitone! % 12] : []));
  if (pitches.length < 8) return undefined;
  const inside = CLASSES.map((_, root) => pitches.filter((pitch) => MAJOR.includes((pitch - root + 12) % 12)).length);
  const root = inside.indexOf(Math.max(...inside));
  const others = [...new Set(pitches.filter((pitch) => !MAJOR.includes((pitch - root + 12) % 12)))].map((pitch) => CLASSES[pitch]);
  const share = Math.floor((inside[root]! / pitches.length) * 100);
  return `${share}% of the pitches in ${CLASSES[root]} major / ${CLASSES[(root + 9) % 12]} minor${others.length > 0 ? ` (others: ${others.join(", ")})` : ""}`;
}

/** Two or three lines, or none for a program that plays no tune. */
export function musicText(music: Music): string {
  const { notes, grid, repeat, seconds } = music;
  const time = (value: number) => `${value.toFixed(1)} s`;
  const parts = [`first note at ${time(notes[0]!.at)}, last at ${time(notes[notes.length - 1]!.at)} of ${time(seconds)}`];
  if (grid) parts.push(`${Math.floor(grid.share * 100)}% of the notes start on a grid of ${(grid.step * 1000).toFixed(1)} ms (${(15 / grid.step).toFixed(1)} BPM in sixteenths, ${(30 / grid.step).toFixed(1)} in eighths)`);
  else parts.push("no even grid of note starts");
  const key = keyText(notes);
  if (key) parts.push(key);
  parts.push(repeat ? `it starts again after ${time(repeat)}` : "no repeat seen");
  const voices = [0, 1, 2].flatMap((index) => {
    const own = notes.filter(({ voice }) => voice === index);
    if (own.length === 0) return [];
    const count = (kind: PlayedNote["kind"]) => own.filter((note) => note.kind === kind).length;
    const pitched = own.flatMap(({ kind, semitone }) => (kind === "pitch" ? [semitone!] : []));
    const kinds = [
      ...(pitched.length > 0 ? [`${pitched.length} pitched ${nameOf(Math.min(...pitched))} to ${nameOf(Math.max(...pitched))}`] : []),
      ...(count("arpeggio") > 0 ? [times(count("arpeggio"), "arpeggio")] : []),
      ...(count("noise") > 0 ? [`${count("noise")} with noise`] : []),
      ...(count("sweep") > 0 ? [times(count("sweep"), "sweep")] : []),
    ];
    const gaps = own.slice(1).map((note, at) => ({ from: own[at]!.end, to: note.at })).filter(({ from, to }) => to - from >= 4);
    const rests = gaps.slice(0, 3).map(({ from, to }) => `${from.toFixed(1)}-${time(to)}`);
    return [`voice ${index + 1}: ${kinds.join(", ")}${rests.length > 0 ? `, rests ${rests.join(", ")}` : ""}`];
  });
  return `Music: ${parts.join("; ")}.\nNotes: ${voices.join("; ")}.`;
}
