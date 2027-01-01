/*
 * Readiness utilities for VICE BM: detect BASIC init and prompt visibility.
 */
import { readViceBank, viceBankIds } from "./memoryBanks.js";
import { ViceClient } from "./viceClient.js";

export type TimingSink = (label: string, start: bigint) => void;

function nowNs(): bigint { return process.hrtime.bigint(); }
function msSince(start: bigint): number { return Number((process.hrtime.bigint() - start) / 1_000_000n); }

async function exitMonitorIfNeeded(bm: ViceClient): Promise<void> {
  try {
    await bm.exitMonitor();
  } catch {
    // Ignore errors while resuming; monitor may already be running.
  }
}

export function buildReadyPattern(): Buffer {
  // Screen-codes for "READY." in power-on uppercase
  return Buffer.from([0x12, 0x05, 0x01, 0x04, 0x19, 0x2E]);
}

export async function waitForScreenPattern(
  bm: ViceClient,
  pattern: Buffer,
  timeoutMs: number,
  tickMs = 50,
  onRead?: TimingSink,
  between?: () => Promise<void> | void,
): Promise<number> {
  const start = nowNs();
  let idx = -1;
  while (msSince(start) < timeoutMs) {
    const t = nowNs();
    const screen = await bm.memGet(0x0400, 0x0400 + 999);
    onRead?.("bm_read_screen", t);
    idx = screen.indexOf(pattern);
    if (idx >= 0) break;
    await exitMonitorIfNeeded(bm);
    if (between) await between();
    await new Promise((r) => setTimeout(r, Math.max(1, tickMs)));
  }
  await exitMonitorIfNeeded(bm);
  return idx;
}

export async function waitForStableScreenPattern(
  bm: ViceClient,
  pattern: Buffer,
  timeoutMs: number,
  tickMs = 50,
  stableReads = 2,
  onRead?: TimingSink,
  between?: () => Promise<void> | void,
): Promise<number> {
  const requiredStableReads = Math.max(1, stableReads);
  const start = nowNs();
  let idx = -1;
  let stableIdx = -1;
  let consecutiveMatches = 0;

  while (msSince(start) < timeoutMs) {
    const t = nowNs();
    const screen = await bm.memGet(0x0400, 0x0400 + 999);
    onRead?.("bm_read_screen", t);
    idx = screen.indexOf(pattern);

    if (idx >= 0) {
      if (idx === stableIdx) {
        consecutiveMatches += 1;
      } else {
        stableIdx = idx;
        consecutiveMatches = 1;
      }
      if (consecutiveMatches >= requiredStableReads) {
        break;
      }
    } else {
      stableIdx = -1;
      consecutiveMatches = 0;
    }

    await exitMonitorIfNeeded(bm);
    if (between) await between();
    await new Promise((r) => setTimeout(r, Math.max(1, tickMs)));
  }

  await exitMonitorIfNeeded(bm);
  return consecutiveMatches >= requiredStableReads ? idx : -1;
}

/** Wait until any non-blank (non-0x00/0x20) character appears on the text screen. */
export async function waitForAnyScreenText(
  bm: ViceClient,
  timeoutMs: number,
  tickMs = 50,
  onRead?: TimingSink,
  between?: () => Promise<void> | void,
): Promise<boolean> {
  const start = nowNs();
  while (msSince(start) < timeoutMs) {
    const t = nowNs();
    const screen = await bm.memGet(0x0400, 0x0400 + 999);
    onRead?.("bm_read_screen", t);
    for (let i = 0; i < screen.length; i++) {
      const b = screen[i];
      if (b !== 0x00 && b !== 0x20) {
        return true;
      }
    }
    await exitMonitorIfNeeded(bm);
    if (between) await between();
    await new Promise((r) => setTimeout(r, Math.max(1, tickMs)));
  }
  await exitMonitorIfNeeded(bm);
  return false;
}

export async function waitForBasicReady(
  bm: ViceClient,
  options?: {
    timeoutMs?: number;
    ensurePrompt?: boolean;
    onPointersRead?: TimingSink;
    onScreenRead?: TimingSink;
    onPointersSample?: (v: { tx: number; va: number; ar: number; st: number }) => void;
  },
): Promise<{ pointersOk: boolean; promptOk: boolean }> {
  const timeoutMs = Math.max(1, options?.timeoutMs ?? 2_000);
  const ptrStart = nowNs();
  let pointersOk = false;
  while (msSince(ptrStart) < timeoutMs) {
    const tPtr = nowNs();
    const ptrs = await bm.memGet(0x002B, 0x0032);
    options?.onPointersRead?.("bm_read_basic_ptrs", tPtr);
    const tx = (ptrs[0] | (ptrs[1] << 8));
    const va = (ptrs[2] | (ptrs[3] << 8));
    const ar = (ptrs[4] | (ptrs[5] << 8));
    const st = (ptrs[6] | (ptrs[7] << 8));
    options?.onPointersSample?.({ tx, va, ar, st });
    // Be tolerant: we only require TXTTAB at $0801; other pointers may lag until first input
    if (tx === 0x0801 && va >= 0x0801 && ar >= 0x0801 && st >= 0x0801) { pointersOk = true; break; }
    await exitMonitorIfNeeded(bm);
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!pointersOk) return { pointersOk: false, promptOk: false };

  if (!options?.ensurePrompt) {
    await exitMonitorIfNeeded(bm);
    return { pointersOk: true, promptOk: false };
  }

  // Coax READY. by hitting RETURN, then poll for READY.
  await bm.keyboardFeed("\r");
  await exitMonitorIfNeeded(bm);
  const promptIdx = await waitForScreenPattern(
    bm,
    buildReadyPattern(),
    timeoutMs,
    50,
    options?.onScreenRead,
    async () => { await exitMonitorIfNeeded(bm); },
  );
  return { pointersOk: true, promptOk: promptIdx >= 0 };
}

export function asciiToScreenCodes(text: string): Buffer {
  const out: number[] = [];
  for (const ch of text) {
    if (ch >= 'A' && ch <= 'Z') out.push(ch.charCodeAt(0) - 64);
    else if (ch >= '0' && ch <= '9') out.push(0x30 + (ch.charCodeAt(0) - 48));
    // Space, digits and punctuation ($20-$3F) have the same screen codes as ASCII.
    else if (ch >= ' ' && ch <= '?') out.push(ch.charCodeAt(0));
    // ignore others
  }
  return Buffer.from(out);
}

/** The KERNAL waits here for a key (LDA $C6), so a checkpoint on it stops the boot in the moment in which the prompt is ready. */
const KEY_WAIT = 0xe5cd;

/** Marker byte written before a reset; the KERNAL's RAMTAS clears $0200-$03FF, so it vanishes once the boot is under way. */
const BOOT_MARKER_ADDRESS = 0x03ff;
const BOOT_MARKER_VALUE = 0xa5;
const BASIC_STATE_START = 0x002b;
const BASIC_STATE_END = 0x07e7;
const SCREEN_OFFSET = 0x0400 - BASIC_STATE_START;

export type BootWaitOptions = {
  /** Total time to wait for the prompt. */
  timeoutMs: number;
  /** Time to leave the machine alone after the reset before the first check. */
  firstCheckMs: number;
  /** Gap after the first check; it grows by half each time up to `maxGapMs`. */
  initialGapMs?: number;
  maxGapMs?: number;
  onSample?: (v: { tx: number; va: number; ar: number; st: number }) => void;
  /**
   * Returns true once a checkpoint hit has stopped the CPU. The wait then ends at once and
   * leaves the CPU stopped, so it never resumes a machine that stopped at a breakpoint.
   */
  stopped?: () => boolean;
  /** Leaves the test of the RAM out. The clock is then below the point from which VICE types keys, so the caller has to write them itself. */
  shortBoot?: boolean;
  /** Give the RAM the values that it has after power-on, so that what an earlier program left there does not hide a missing initialisation. */
  cleanMemory?: boolean;
  /** Told each checkpoint that this wait sets itself, so that its hit does not count as a stop of the debugger. */
  onCheckpoint?: (id: number) => void;
};

/**
 * Evaluates one read of $002B-$07E7: the BASIC pointers, the boot marker and the text screen.
 * The prompt counts only when the marker is gone (the reset has really run) and the screen shows
 * READY., so a screen left over from before the reset is never mistaken for the new boot.
 */
export function evaluateBootState(state: Uint8Array): { pointersOk: boolean; promptOk: boolean; pointers?: { tx: number; va: number; ar: number; st: number } } {
  if (state.length < BASIC_STATE_END - BASIC_STATE_START + 1) return { pointersOk: false, promptOk: false };
  const word = (i: number) => state[i] | (state[i + 1] << 8);
  const pointers = { tx: word(0), va: word(2), ar: word(4), st: word(6) };
  const pointersOk = pointers.tx === 0x0801 && pointers.va >= 0x0801 && pointers.ar >= 0x0801 && pointers.st >= 0x0801;
  const booted = state[BOOT_MARKER_ADDRESS - BASIC_STATE_START] !== BOOT_MARKER_VALUE;
  const screen = Buffer.from(state.subarray(SCREEN_OFFSET, SCREEN_OFFSET + 1000));
  const promptOk = pointersOk && booted && screen.indexOf(buildReadyPattern()) >= 0;
  return { pointersOk: pointersOk && booted, promptOk, pointers };
}

/**
 * The test of the RAM takes 94 % of the boot ($FD50 in the KERNAL, RAMTAS). It changes nothing: every byte gets its value back.
 * It counts the pages in $C2, here at the start of a page, and ends at the first one that is not RAM, $A000.
 */
const RAM_TEST = 0xfd6c;
const RAM_TEST_CODE = Buffer.from("e6c2b1c1aaa95591c1d1c1d00f2a91c1d1c1d0088a91c1c8d0e8f0e4", "hex");
const RAM_TEST_PAGE = 0xc2;
const FIRST_PAGE = 3;
const LAST_PAGE = 0x9f;
/** Where the ROM of a 1541 waits for work. */
const DRIVE_IDLE = { start: 0xebe7, end: 0xecff } as const;

/**
 * With the CPU stopped at `RAM_TEST`: lets the test go on behind the RAM. Everything is as after the whole test, except the
 * time that has passed. A drive that is busy may need that time, and with a cartridge at $8000 or another KERNAL the test ends elsewhere,
 * so in these cases the test runs as usual.
 */
async function skipRamTest(bm: ViceClient): Promise<"skipped" | "drive busy" | "kept"> {
  const { ram } = await viceBankIds(bm);
  if (ram === 0) return "kept";
  const [code, page, seen, below, registers, drive, driveType] = await Promise.all([
    bm.memGet(RAM_TEST, RAM_TEST + RAM_TEST_CODE.length - 1), bm.memGet(RAM_TEST_PAGE, RAM_TEST_PAGE),
    bm.memGet(0x8000, 0x9fff), readViceBank(bm, "ram", 0x8000, 0x9fff),
    bm.registersAvailable(1), bm.registersGet(1), bm.resourceGet("Drive8Type").then(({ value }) => Number(value), () => undefined),
    bm.cpuHistoryGet(1), // without the clock, nobody could tell later that VICE does not type yet
  ]);
  const counter = registers.find(({ name }) => name === "PC")?.id;
  const at = drive.find(({ id }) => id === counter)?.value ?? 0;
  if (!code.equals(RAM_TEST_CODE) || page[0]! < FIRST_PAGE || page[0]! >= LAST_PAGE || !seen.equals(below)) return "kept";
  // The registers of a drive that is switched off keep the values of the moment in which that was done.
  if (driveType !== 0 && (at < DRIVE_IDLE.start || at > DRIVE_IDLE.end)) return "drive busy";
  await bm.memSet(RAM_TEST_PAGE, Buffer.from([LAST_PAGE]));
  return "skipped";
}

/**
 * So often a reset is repeated when the drive is at work: a long boot leaves the timers at another phase than a short one, and
 * a program that reads them would then behave differently from run to run. An idle drive is in its timer interrupt for a part of the time.
 * VICE lets the drive catch up only at the end of a frame, so the machine runs for DRIVE_GAP_MS before the next look.
 */
const DRIVE_LOOKS = 6;
const DRIVE_GAP_MS = 15;

/** $00 and $01 are the port of the CPU. */
const FIRST_RAM = 2;
/**
 * The pattern of VICE for a C64: four bytes $00 and four bytes $FF, shifted by two and inverted every 16 KB. A power-on of
 * VICE also flips a few random bits, so runs would differ, and it resets the drive, which takes longer than the boot.
 */
const POWER_ON_RAM = Buffer.from(Array.from({ length: 0x10000 - FIRST_RAM }, (_, index) => ((index + FIRST_RAM + 2) & 4 ? 0xff : 0) ^ ((index + FIRST_RAM) & 0x4000 ? 0xff : 0)));

/** The CPU runs from here on. */
async function markAndReset(bm: ViceClient, cleanMemory: boolean): Promise<void> {
  if (cleanMemory) {
    const { ram } = await viceBankIds(bm);
    // Without the bank the bytes would go into the chips.
    if (ram !== 0) await bm.memSet(FIRST_RAM, POWER_ON_RAM, ram);
  }
  await bm.memSet(BOOT_MARKER_ADDRESS, Buffer.from([BOOT_MARKER_VALUE]));
  await bm.reset();
}

/**
 * Checkpoints for the time of a wait: at the prompt and, for a short boot, at the test of the RAM. A stop at `KEY_WAIT` that does
 * not show the prompt ends them, and the wait goes on by polling.
 */
class BootStops {
  private repeats = 0;

  private constructor(private readonly bm: ViceClient, private readonly ids: Set<number>, private ramTest: number | undefined, private readonly stopAt: (start: number) => Promise<number>, private readonly cleanMemory: boolean) {}

  static async set(bm: ViceClient, options: { shortBoot?: boolean; cleanMemory?: boolean; onCheckpoint?: (id: number) => void } = {}): Promise<BootStops> {
    const stopAt = async (start: number) => {
      const { id } = await bm.checkpointCreate({ start, stopOnHit: true, operations: { execute: true } });
      options.onCheckpoint?.(id);
      return id;
    };
    const prompt = await stopAt(KEY_WAIT);
    const ramTest = options.shortBoot ? await stopAt(RAM_TEST) : undefined;
    return new BootStops(bm, new Set(ramTest === undefined ? [prompt] : [prompt, ramTest]), ramTest, stopAt, options.cleanMemory === true);
  }

  /** Lets the time pass; "own" when only the checkpoint at the prompt has stopped the CPU, "other" for any other stop. */
  async wait(ms: number): Promise<"own" | "other" | undefined> {
    for (;;) {
      const hits = await this.bm.stopWithin(ms);
      if (!hits) return undefined;
      if (hits.length === 0 || hits.some((id) => !this.ids.has(id))) return "other";
      const { ramTest } = this;
      if (ramTest === undefined || !hits.includes(ramTest)) return "own";
      await this.remove(ramTest);
      const driveBusy = await skipRamTest(this.bm).then((result) => result === "drive busy", () => false);
      if (driveBusy && this.repeats < DRIVE_LOOKS) {
        this.repeats += 1;
        await exitMonitorIfNeeded(this.bm);
        const other = await this.bm.stopWithin(DRIVE_GAP_MS);
        if (other?.some((id) => !this.ids.has(id))) return "other";
        this.ramTest = await this.stopAt(RAM_TEST);
        this.ids.add(this.ramTest);
        await markAndReset(this.bm, this.cleanMemory);
        continue;
      }
      await exitMonitorIfNeeded(this.bm);
    }
  }

  /** Call it with the CPU stopped, because the command stops a running one. */
  async remove(...ids: readonly number[]): Promise<void> {
    for (const id of ids.length > 0 ? ids : [...this.ids]) {
      if (this.ids.delete(id) && this.bm.isOpen) await this.bm.checkpointDelete(id).catch(() => undefined);
    }
  }
}

/**
 * Resets the machine and waits for the BASIC prompt. A checkpoint where the KERNAL waits for a key ends the wait; a machine
 * that never comes there, for example with another KERNAL, is looked at after `firstCheckMs` and then in growing gaps, with
 * one memory read each, because every monitor command stops the CPU. On success the CPU is left stopped in the monitor, so
 * the caller can continue without another stop.
 */
export async function resetAndWaitForBasic(
  bm: ViceClient,
  options: BootWaitOptions,
): Promise<{ pointersOk: boolean; promptOk: boolean; stopped?: boolean }> {
  const timeoutMs = Math.max(1, options.timeoutMs);
  const maxGapMs = Math.max(1, options.maxGapMs ?? 400);
  const stops = await BootStops.set(bm, { ...(options.shortBoot ? { shortBoot: true } : {}), ...(options.cleanMemory ? { cleanMemory: true } : {}), ...(options.onCheckpoint ? { onCheckpoint: options.onCheckpoint } : {}) });
  let last: { pointersOk: boolean; promptOk: boolean } = { pointersOk: false, promptOk: false };
  try {
    await markAndReset(bm, options.cleanMemory === true);
    const start = nowNs();
    let gap = Math.max(1, options.firstCheckMs);
    let nextGapMs = Math.max(1, options.initialGapMs ?? 120);
    for (;;) {
      const stop = await stops.wait(gap);
      // The CPU stopped while it ran: another checkpoint was hit. Resuming would run past it.
      if (stop === "other" || options.stopped?.()) return { ...last, stopped: true };
      const state = await bm.memGet(BASIC_STATE_START, BASIC_STATE_END);
      if (options.stopped?.()) return { ...last, stopped: true };
      const result = evaluateBootState(state);
      if (result.pointers) options.onSample?.(result.pointers);
      last = { pointersOk: result.pointersOk, promptOk: result.promptOk };
      if (result.promptOk) return last;
      if (stop) await stops.remove();
      if (msSince(start) >= timeoutMs) break;
      await exitMonitorIfNeeded(bm);
      gap = Math.min(nextGapMs, Math.max(1, timeoutMs - msSince(start)));
      nextGapMs = Math.min(maxGapMs, Math.ceil(nextGapMs * 1.5));
    }
  } finally {
    await stops.remove();
  }
  await exitMonitorIfNeeded(bm);
  return last;
}

/**
 * Waits for the BASIC prompt of a machine that has just booted by itself, without resetting it: the same wait as after a
 * reset, minus the marker. On success the CPU is left stopped in the monitor.
 */
export async function waitForBootedPrompt(
  bm: ViceClient,
  options: { timeoutMs: number; gapMs?: number },
): Promise<{ pointersOk: boolean; promptOk: boolean }> {
  const start = nowNs();
  const gap = Math.max(1, options.gapMs ?? 250);
  const stops = await BootStops.set(bm);
  try {
    for (let stop: "own" | "other" | undefined; ;) {
      const { pointersOk, promptOk } = evaluateBootState(await bm.memGet(BASIC_STATE_START, BASIC_STATE_END));
      if (promptOk || msSince(start) >= options.timeoutMs) return { pointersOk, promptOk };
      if (stop) await stops.remove(); // the KERNAL waits for a key without the prompt and would stop here all the time
      await exitMonitorIfNeeded(bm);
      stop = await stops.wait(gap);
    }
  } finally {
    await stops.remove();
  }
}
