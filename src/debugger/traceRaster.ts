/** The raster position of the hits of a trace, one line for each hit in a frame, so that jitter is visible at once. */
import { hex2, place } from "./flow.js";
import type { Symbols } from "./findings.js";
import type { TraceHit, TraceOptions, TraceRecord } from "./trace.js";

const MAX_LINES = 24;
/** Raster lines between two frames by which the same interrupt can be late. */
const JITTER_LINES = 8;

interface Placed { readonly hit: TraceHit; readonly frame: number; readonly position: number }

/**
 * What happens in a frame, in order of the raster position: `1x line 50 cycle 3-9: ...` is one hit per frame that came
 * between cycles 3 and 9 of line 50, over all frames. Cycles count from 0, as VICE counts them. An instruction with a
 * different number of hits in every frame gets one line for all of them. Frames after a place had its share of the hits
 * and was no longer watched do not count for it.
 */
export function describePerFrame(record: TraceRecord, options: TraceOptions, symbols: Symbols): string[] {
  const perLine = record.cyclesPerLine;
  const { placed, frameAt } = inFrames(record, options, perLine ?? 0);
  if (perLine === undefined || placed.length === 0) return [];
  const last = placed[placed.length - 1]!.frame;
  // The first and the last frame are recorded in part only. Without a whole frame between them they are taken as one.
  const whole = Array.from({ length: Math.max(0, last - 1) }, (_, index) => index + 1);
  const frames = whole.length ? whole.map((frame) => placed.filter((entry) => entry.frame === frame)) : [placed];

  const nameOf = ({ hit }: Placed) => options.access === "execute" ? place(hit.registers.pc, symbols) : hit.who;
  const names = new Map<string, Placed[][]>();
  for (const [index, frame] of frames.entries()) {
    for (const entry of frame) {
      const name = nameOf(entry);
      if (!names.has(name)) names.set(name, frames.map(() => []));
      names.get(name)![index]!.push(entry);
    }
  }
  // A place that a loop passes often gets one line, so that it does not hide the others.
  const single = options.access === "execute" ? 4 : MAX_LINES;
  const lines: { position: number; text: string }[] = [];
  const add = (count: string, entries: readonly Placed[], name: string) => {
    const positions = entries.map((entry) => entry.position);
    const [from, to] = [Math.min(...positions), Math.max(...positions)];
    lines.push({ position: from, text: `${count}x ${rasterSpan(from, to, perLine)}: ${valueText(entries)}${name}` });
  };
  /** Whole frames in which the places of these hits were all watched. */
  const watchedFrames = (entries: readonly Placed[]) => {
    const ends = entries.flatMap(({ hit }) => record.unwatched?.get(hit.place ?? 0) ?? []).map(frameAt);
    return ends.length && whole.length ? whole.filter((frame) => frame < Math.min(...ends)).length : frames.length;
  };
  for (const [name, all] of names) {
    if (whole.length === 0 && last > 0) {
      const places = joinedByPosition(all[0]!, JITTER_LINES * perLine);
      if (places.length <= single) for (const place of places) add("1", place, name);
      else add(`${places.length}`, all[0]!, name);
      continue;
    }
    const hits = all.slice(0, watchedFrames(all.flat()));
    if (hits.length === 0) names.delete(name);
    if (hits.length === 0) continue;
    const counts = hits.map((frame) => frame.length);
    const [fewest, most] = [Math.min(...counts), Math.max(...counts)];
    if (fewest === most && most <= single) for (let index = 0; index < most; index += 1) add("1", hits.map((frame) => frame[index]!), name);
    else add(fewest === most ? `${most}` : `${fewest}-${most}`, hits.flat(), name);
  }
  // Hits outside of the whole frames only, for example at the start of the program.
  for (const name of new Set(placed.map(nameOf))) {
    const entries = placed.filter((entry) => nameOf(entry) === name);
    if (!names.has(name)) add(`in all ${entries.length}`, entries, name);
  }
  lines.sort((x, y) => x.position - y.position);
  const cut = lines.length > MAX_LINES ? [`... ${lines.length - MAX_LINES} more`] : [];
  return [...lines.slice(0, MAX_LINES).map((line) => line.text), ...cut];
}

/** The hits of one place in parts of two frames: a hit in the second is the same as the nearest one in the first, when it is at most `reach` away. */
function joinedByPosition(hits: readonly Placed[], reach: number): Placed[][] {
  const first = hits.filter(({ frame }) => frame === 0).map((entry) => [entry]);
  const alone: Placed[][] = [];
  for (const entry of hits.filter(({ frame }) => frame !== 0)) {
    const distance = ([other]: Placed[]) => Math.abs(other!.position - entry.position);
    const nearest = first.filter((place) => place.length === 1 && distance(place) <= reach).sort((x, y) => distance(x) - distance(y))[0];
    if (nearest) nearest.push(entry);
    else alone.push([entry]);
  }
  return [...first, ...alone];
}

/** The hits with their raster position and the number of their frame, counted from the first hit. */
function inFrames(record: TraceRecord, options: TraceOptions, perLine: number): { readonly placed: Placed[]; readonly frameAt: (cycle: number) => number } {
  // A checkpoint on an access stops after the instruction; the access was in its last cycle.
  const late = options.access === "execute" ? 0 : 1;
  let top: number | undefined;
  const placed = record.hits.filter((hit) => hit.registers.line !== undefined).map((hit) => {
    const position = hit.registers.line! * perLine + (hit.registers.cycle ?? 0) - late;
    const start = hit.cycle - position; // off by the length of one instruction at most
    top ??= start;
    return { hit, position: Math.max(0, position), frame: Math.round((start - top) / record.frameCycles) };
  });
  return { placed, frameAt: (cycle) => Math.floor((cycle - (top ?? 0)) / record.frameCycles) };
}

function rasterSpan(from: number, to: number, perLine: number): string {
  const [line, cycle] = [Math.floor(from / perLine), from % perLine];
  if (from === to) return `line ${line} cycle ${cycle}`;
  if (Math.floor(to / perLine) === line) return `line ${line} cycle ${cycle}-${to % perLine}`;
  return `line ${line} cycle ${cycle} to line ${Math.floor(to / perLine)} cycle ${to % perLine}`;
}

function valueText(entries: readonly Placed[]): string {
  const values = [...new Set(entries.map((entry) => entry.hit.value).filter((value): value is number => value !== undefined))];
  if (values.length === 0) return "";
  return `${values.slice(0, 4).map((value) => `$${hex2(value)}`).join(" ")}${values.length > 4 ? ` ... (${values.length} different)` : ""} by `;
}
