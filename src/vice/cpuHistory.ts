/*
 * VICE 3.10 keeps the CPU history of all CPUs in one ring buffer of MonitorChisLines * 5 + 1 entries. When the newest
 * entry lies in the last slot of that buffer, CPU History Get never answers and VICE hangs: mon_cpuhistory_next
 * (monitor/mon_memmap.c) wraps to the first slot without checking that it has reached the end. The position cannot be
 * read, so two measures keep a request away from it: a buffer that is large enough to make the case one in a million
 * for a single request, and an empty buffer at the start of an operation that sends many.
 */
import type { ViceResourceValue } from "./viceClient.js";

/** VICE 3.10 keeps the count of CPU History Get in 16 bits (monitor_binary.c:1457), so a request for more returns the rest of the division by 65,536. */
export const MOST_HISTORY = 0xffff;

export const HISTORY_RESOURCE = "MonitorChisLines";
/** 1,000,001 entries of 24 bytes. At 2 cycles per instruction, the C64 and one 1541 fill them in 50 frames at the earliest. */
export const SAFE_HISTORY_LINES = 200_000;

export interface HistoryResourceClient {
  resourceGet(name: string): Promise<ViceResourceValue>;
  resourceSet(name: string, value: string | number): Promise<unknown>;
}

/** Raises the depth of a VICE that this server started; the history is lost, so it belongs at the start of the machine. */
export async function enlargeHistory(client: HistoryResourceClient): Promise<void> {
  if (Number((await client.resourceGet(HISTORY_RESOURCE)).value) < SAFE_HISTORY_LINES) await client.resourceSet(HISTORY_RESOURCE, SAFE_HISTORY_LINES);
}

/**
 * Empties the history and makes it large enough for many requests. Returns the depth to set again afterwards, or
 * undefined when the history was large already and stays as it is. VICE empties the buffer only when its size changes.
 */
export async function startFreshHistory(client: HistoryResourceClient): Promise<number | undefined> {
  const lines = Number((await client.resourceGet(HISTORY_RESOURCE)).value);
  await client.resourceSet(HISTORY_RESOURCE, lines === SAFE_HISTORY_LINES ? SAFE_HISTORY_LINES + 1 : SAFE_HISTORY_LINES);
  return lines < SAFE_HISTORY_LINES ? lines : undefined;
}
