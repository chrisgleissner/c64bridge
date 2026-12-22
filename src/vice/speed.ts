/**
 * VICE without warp mode runs at the speed of a C64, so a boot takes 2.5 s and a trace of 500 frames 10 s. The monitor cannot
 * switch warp mode, but it can set the speed in percent. The program does not notice, because its clock is the emulated one.
 */
import type { HistoryResourceClient } from "./cpuHistory.js";

const RESOURCE = "Speed";
/** More than any computer reaches, so VICE never waits for the time of day. */
const UNLIMITED = 100_000;

/** Runs `fn` with VICE as fast as it can, and sets the speed back afterwards. The CPU is stopped by it, as by every command. */
export async function atFullSpeed<T>(client: HistoryResourceClient & { readonly isOpen: boolean }, fn: () => Promise<T>): Promise<T> {
  let before: string | number | undefined;
  try {
    before = (await client.resourceGet(RESOURCE)).value;
    await client.resourceSet(RESOURCE, UNLIMITED);
  } catch {
    // A VICE without the resource keeps its speed.
  }
  try {
    return await fn();
  } finally {
    if (before !== undefined && client.isOpen) await client.resourceSet(RESOURCE, before).catch(() => undefined);
  }
}
