/**
 * VICE without warp mode runs at the speed of a C64, so a boot takes 2.5 s and a trace of 500 frames 10 s. The monitor cannot
 * switch warp mode, but it can set the speed in percent. The program does not notice, because its clock is the emulated one.
 */
import type { HistoryResourceClient } from "./cpuHistory.js";

const RESOURCE = "Speed";
/** More than any computer reaches, so VICE never waits for the time of day. */
const UNLIMITED = 100_000;
/** The default sound device of a VICE that c64bridge starts; it plays nothing. */
const SILENT_DEVICE = "dummy";
/**
 * reSID calculates `SoundSampleRate / speed` samples per second of the C64 and refuses less than 7,803 of them on NTSC (its ring
 * buffer holds 16,384 cycles times 125 filter steps). VICE then switches the sound off until it ends.
 */
const LOWEST_SAMPLE_RATE = 8_000;

/** The highest speed in percent at which VICE keeps its sound, or unlimited when it plays none. */
async function fastest(client: HistoryResourceClient): Promise<number> {
  try {
    if ((await client.resourceGet("SoundDeviceName")).value === SILENT_DEVICE) return UNLIMITED;
    const rate = Number((await client.resourceGet("SoundSampleRate")).value);
    return Math.max(100, Math.floor((rate * 100) / LOWEST_SAMPLE_RATE));
  } catch {
    return UNLIMITED;
  }
}

/** Runs `fn` with VICE as fast as it can without losing its sound, and sets the speed back afterwards. The CPU is stopped by it, as by every command. */
export async function atFullSpeed<T>(client: HistoryResourceClient & { readonly isOpen: boolean }, fn: () => Promise<T>): Promise<T> {
  let before: string | number | undefined;
  try {
    before = (await client.resourceGet(RESOURCE)).value;
    await client.resourceSet(RESOURCE, await fastest(client));
  } catch {
    // A VICE without the resource keeps its speed.
  }
  try {
    return await fn();
  } finally {
    if (before !== undefined && client.isOpen) await client.resourceSet(RESOURCE, before).catch(() => undefined);
  }
}
