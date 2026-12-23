/** What the judges of a replayed run have in common. */
import { place, symbolAt } from "../../debugger/flow.js";
import type { Replay } from "./replay.js";

export type Symbols = ReadonlyMap<number, string>;

export interface Finding {
  /** Lower is more serious. */
  readonly rank: number;
  readonly text: string;
}

export interface Judgement {
  readonly faults: readonly Finding[];
  /** What may be wanted: the reader decides. */
  readonly notes: readonly Finding[];
  /** What was measured, in a few words, for the line that says what is in order. */
  readonly measured?: string;
  /** Faults that are only counted, because the first ones of their kind are in the list. */
  readonly more?: number;
}

/** The order of the faults in the report. */
export const RANK = { crash: 0, expectation: 1, memory: 2, time: 3, picture: 4, sound: 5 } as const;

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

/** Runs of neighbours: 5, 6, 7, 20 are two. A fault that lasts is one fault. */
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
