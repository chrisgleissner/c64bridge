/** What the parts of a report have in common. */
import { place, symbolAt } from "../../debugger/flow.js";
import type { Replay } from "./replay.js";

export type Symbols = ReadonlyMap<number, string>;

/** Something that was measured. Whether it is wanted depends on what the program is meant to be, which only its author knows. */
export interface Observation {
  /** Higher stands out more. */
  readonly weight: number;
  readonly text: string;
}

export interface Measurement {
  readonly seen: readonly Observation[];
  /** What was looked at in this program, in a few words. */
  readonly looked: readonly string[];
  /** Values for the last line. */
  readonly values: readonly string[];
  /** Lines of their own behind it. */
  readonly more?: string;
}

export function median(values: readonly number[]): number {
  return percentile(values, 0.5);
}

export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
}

/** Numbers in groups of three digits. */
export const count = (value: number) => Math.round(value).toLocaleString("en-US");
export const times = (value: number, word: string) => `${count(value)} ${word}${value === 1 ? "" : "s"}`;
/** 0, 1, 2, 5 becomes `0 to 2, 5`. */
export function ranges(numbers: Iterable<number>): string {
  const sorted = [...new Set(numbers)].sort((left, right) => left - right);
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const first = index;
    while (sorted[index + 1] === sorted[index]! + 1) index += 1;
    parts.push(index === first ? `${sorted[first]}` : `${sorted[first]} to ${sorted[index]}`);
  }
  return parts.join(", ");
}

/** Runs of neighbours: 5, 6, 7, 20 are two. What lasts is one event. */
export function groups(numbers: readonly number[], gap = 2): number {
  let found = 0;
  let last = Number.NEGATIVE_INFINITY;
  for (const value of numbers) {
    if (value - last > gap) found += 1;
    last = value;
  }
  return found;
}

/** The label that a block of code belongs to, without its offset. */
export function routine(address: number, symbols: Symbols): string {
  const symbol = symbolAt(address, symbols);
  return symbol ? symbol.replace(/\+\d+$/, "") : place(address & 0xff00, new Map());
}

export const at = (address: number, symbols: Symbols) => place(address, symbols);

/** Frame of a cycle, for a text. */
export const frameAt = (replay: Replay, cycle: number) => Math.max(0, replay.frameOf(cycle));
