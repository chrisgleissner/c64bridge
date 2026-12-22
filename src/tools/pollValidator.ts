/*
C64 Bridge - An MCP Server for the Commodore 64 Ultimate
Copyright (C) 2025 Christian Gleissner

Licensed under the GNU General Public License v2.0 or later.
See <https://www.gnu.org/licenses/> for details.
*/

import { randomBytes } from "node:crypto";
import type { C64Client } from "../c64Client.js";
import type { ToolLogger } from "./types.js";

/**
 * Configuration for polling behavior.
 */
export interface PollConfig {
  /** Maximum duration (in milliseconds) to continue polling after RUN appears */
  maxMs: number;
  /** Interval (in milliseconds) between consecutive screen polls */
  intervalMs: number;
  /** Stabilization window (in milliseconds) to wait after RUN detection before sampling hardware */
  stabilizeMs: number;
}

/**
 * Result of BASIC program polling.
 */
export interface BasicPollResult {
  status: "ok" | "error";
  type: "BASIC";
  message?: string;
  line?: number;
  /** The screen row that shows the error, for example `?SYNTAX  ERROR IN 10`. */
  text?: string;
  /** The last screen read: the error screen, or the screen when the poll ended. */
  screen?: string;
  /**
   * Set when status is ok. true: BASIC was observed back at the READY. prompt
   * waiting for input. false: no BASIC error appeared, but no READY. prompt was
   * observed within the window either, so the program was still running.
   */
  finished?: boolean;
  /** Set when finished is false: how long the poll watched the program. */
  observedMs?: number;
  /** Set with status error when the evidence neither shows a run nor rules it out; `message` says what is missing. */
  undecided?: boolean;
}

/**
 * Result of Assembly program polling.
 */
export interface AsmPollResult {
  /**
   * ok: the program showed signs of running (screen RAM changed, or it
   * returned to BASIC). unconfirmed: the program was loaded but nothing
   * observable changed, which is normal for a SID player, a border effect or a
   * `JMP *` loop. not_loaded: the bytes in memory are not those of the
   * assembled program, so the run request did not load it (HARD01-036).
   * not_started: the start request did not restart the machine. error: BASIC
   * reported an error after the SYS line.
   */
  status: "ok" | "unconfirmed" | "not_loaded" | "not_started" | "error";
  type: "ASM";
  reason?: string;
  loadCheck?: LoadCheck;
  /** Set with loadCheck modified: how many of the compared bytes differ. */
  modified?: { address: number; differing: number; compared: number };
  /** The last screen read, when there is one. */
  screen?: string;
  /** Set when status is not_loaded: load address and the compared bytes as hex. */
  load?: { address: number; expected: string; found: string };
}

/**
 * modified: most of the compared bytes are those of the program and some differ, as when a running program changes a
 * variable near its start.
 */
export type LoadCheck = "matched" | "modified" | "unavailable" | "skipped";

/** The first bytes of the assembled program, compared with memory after the upload. */
export interface ExpectedProgramBytes {
  readonly address: number;
  readonly bytes: Uint8Array;
}

const LOAD_CHECK_BYTES = 16;

/**
 * Evidence that a start request took effect.
 *
 * Every backend resets the machine before it loads a program, so after a start that took effect nothing on the screen is
 * older than the start: the same output as in the previous run is then new output, and text of an earlier program
 * cannot be there. VICE reports the reset in its result. The Ultimate REST API reports only success, also when a
 * firmware did nothing (HARD01-036), so a marker is written to RAM before the start. Its boot cartridge clears
 * $0200-$03FF before it loads a PRG (1541ultimate software/6502/bootcrt.tas, clone_fd50).
 */
export interface StartProbe {
  /** The marker, when it was written; $0334-$033B is not used by the KERNAL or BASIC. */
  readonly marker?: Uint8Array;
}
const MARKER_ADDRESS = 0x0334;

/** Call directly before the start. Writes the marker, except on VICE, where the start result reports the reset. */
export async function prepareStart(client: C64Client, logger: ToolLogger, platformId: string | undefined): Promise<StartProbe> {
  if (platformId === "vice" || typeof client.writeMemoryRaw !== "function") return {};
  const marker = randomBytes(4);
  marker[0] = marker[0]! | 1; // never four zero bytes, which a cleared RAM would match
  try {
    await client.writeMemoryRaw(MARKER_ADDRESS, marker);
    return { marker };
  } catch (error) {
    logger.debug("Unable to write the start marker", { error });
    return {};
  }
}

/**
 * Call after the start, with the details of its result. true: the machine was restarted. false: the marker is still
 * there, so the request did nothing. undefined: no evidence either way.
 */
export async function wasRestarted(client: C64Client, logger: ToolLogger, probe: StartProbe, details: unknown): Promise<boolean | undefined> {
  const record = details as { reset?: unknown; load?: { reset?: unknown } } | null | undefined;
  if (record?.reset === true || record?.load?.reset === true) return true;
  if (!probe.marker) return undefined;
  try {
    return !buffersEqual(await client.readMemoryRaw(MARKER_ADDRESS, probe.marker.length), probe.marker);
  } catch (error) {
    logger.debug("Unable to read the start marker", { error });
    return undefined;
  }
}

/** What is known about the start, for {@link pollForProgramOutcome}. */
export interface StartEvidence {
  /** Result of {@link wasRestarted}. */
  readonly restarted?: boolean;
  /**
   * The PRG is, or may be, machine code behind a BASIC line. A cleared screen with only READY. then does not show that
   * it finished: BRK, the usual end of a crash, warm-starts BASIC with the same screen.
   */
  readonly machineCode?: boolean;
  /** The Ultimate typed RUN although the PRG does not load at $0801, so only output of the program itself counts. */
  readonly runWithoutBasic?: boolean;
  /** The bytes of the program were seen in memory before the start, so memory that the program changed later says nothing. */
  readonly loaded?: LoadEvidence;
}

const NOT_RESTARTED = `the start request did not restart the machine (a marker written to $0334 before the start is still there), so the program was not started`;

/** RAM ranges that a CPU-view read returns as written: not zero page ports, BASIC ROM, I/O or KERNAL ROM. */
const CPU_VISIBLE_RAM: ReadonlyArray<readonly [number, number]> = [[0x0002, 0x9fff], [0xc000, 0xcfff]];

export type PollResult = BasicPollResult | AsmPollResult;

/**
 * Load poll configuration from environment variables with defaults.
 */
export function loadPollConfig(): PollConfig {
  // In test environments with mock target, use shorter timeouts to avoid interfering with test screen queues
  const isTestMode = process.env.C64_TEST_TARGET === "mock" || process.env.NODE_ENV === "test";
  const defaultMaxMs = isTestMode ? 100 : 2000;
  const defaultIntervalMs = isTestMode ? 30 : 200;
  const defaultStabilizeMs = 100;
  
  const maxMs = parseInt(process.env.C64BRIDGE_POLL_MAX_MS ?? String(defaultMaxMs), 10);
  const intervalMs = parseInt(process.env.C64BRIDGE_POLL_INTERVAL_MS ?? String(defaultIntervalMs), 10);
  const stabilizeMs = parseInt(process.env.C64BRIDGE_POLL_STABILIZE_MS ?? String(defaultStabilizeMs), 10);

  return {
    maxMs: Number.isFinite(maxMs) && maxMs > 0 ? maxMs : defaultMaxMs,
    intervalMs: Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : defaultIntervalMs,
    stabilizeMs: Number.isFinite(stabilizeMs) && stabilizeMs >= 0 ? stabilizeMs : defaultStabilizeMs,
  };
}

/**
 * Wait for a specified duration.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compute fast 32-bit CRC32 checksum of buffer for change detection.
 */
function computeCrc32(buffer: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Compare two Uint8Arrays for equality.
 */
function buffersEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Extract BASIC error information from screen text.
 * Looks for patterns like "?SYNTAX ERROR" or "SYNTAX ERROR IN 120".
 */
function extractBasicError(screen: string): { message?: string; line?: number; text?: string } | null {
  const errorMatch = /(?:^|\n)\s*\?([A-Z'\s]+?)\s+ERROR(?:\s+IN\s+(\d+))?(?=\s|$)/im.exec(screen); // A real error has a leading "?"; ordinary output like "0 ERRORS FOUND" must never match. The apostrophe covers UNDEF'D STATEMENT, REDIM'D ARRAY and CAN'T CONTINUE.
  
  if (errorMatch) {
    const errorType = errorMatch[1]?.trim().replace(/\s+/g, " ");
    const lineStr = errorMatch[2];
    const line = lineStr ? parseInt(lineStr, 10) : undefined;
    
    const matchedRow = screen.slice(errorMatch.index).trimStart().split("\n")[0]?.trim();
    return {
      message: errorType,
      line: Number.isFinite(line) ? line : undefined,
      ...(matchedRow ? { text: matchedRow } : {}),
    };
  }
  
  return null;
}

const START_ROW = /^(?:RUN|SYS\s*\d+)$/i;
/** Rows that BASIC and the loader print before any instruction of the program runs. */
const LAUNCH_ROW = /^(?:READY\.|RUN|SYS\s*\d+|LOAD\s*".*|SEARCHING FOR .+|LOADING)$/i;
/** Rows of the start-up banner, which appear when the start resets the machine (stock KERNAL and JiffyDOS). */
const BANNER_ROW = /\bBASIC V\d|\bBYTES FREE\b|^JIFFYDOS\b/i;

const screenRows = (screen: string): string[] => screen.split("\n").map((line) => line.trim()).filter((line) => line !== "");

function normaliseScreen(screen: string): string {
  return screen.split("\n").map((line) => line.trimEnd()).join("\n").trim();
}

/** What a screen says about the program that was started last. */
interface ScreenReading {
  /** The RUN or SYS line that started the program is visible. */
  startRow: boolean;
  /** The start-up banner is visible, so nothing has cleared the screen or scrolled it away since the reset. */
  banner: boolean;
  /** Rows that neither BASIC nor the loader printed. */
  output: string[];
  /** READY. appears below the start line. */
  returned: boolean;
  /** A BASIC error between the start line and READY. */
  error?: string;
  /** READY. is the only text. */
  onlyReady: boolean;
  blank: boolean;
}

function readScreenEvidence(screen: string): ScreenReading {
  const rows = screenRows(screen);
  let start = -1;
  rows.forEach((row, index) => { if (START_ROW.test(row)) start = index; });
  const below = start < 0 ? [] : rows.slice(start + 1);
  const ready = below.findIndex((row) => row.toUpperCase() === "READY.");
  const error = ready < 0 ? null : extractBasicError(below.slice(0, ready).join("\n"));
  return {
    startRow: start >= 0,
    banner: rows.some((row) => BANNER_ROW.test(row)),
    output: rows.filter((row) => !LAUNCH_ROW.test(row) && !BANNER_ROW.test(row) && !extractBasicError(row)),
    returned: ready >= 0,
    ...(error ? { error: error.text ?? `?${error.message ?? ""} ERROR` } : {}),
    onlyReady: rows.length === 1 && rows[0]!.toUpperCase() === "READY.",
    blank: rows.length === 0,
  };
}

export const ONLY_READY = "the screen was cleared and shows only READY.: a program that clears the screen and returns looks like this, and so does a crash that ends in BRK";

/** True when the last non-blank screen line is the READY. prompt, i.e. BASIC is waiting for input. */
function endsAtReadyPrompt(screen: string): boolean {
  const lines = screen.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.length > 0 && lines[lines.length - 1]!.toUpperCase() === "READY.";
}

/**
 * True when the KERNAL screen editor is waiting for a key with an empty
 * keyboard buffer, which is where BASIC sits at the READY. prompt.
 *
 * The wait loop at $E5CD copies the keyboard buffer count $C6 into the cursor
 * enable flag $CC on every pass ($E5CD LDA $C6, $E5CF STA $CC), so $CC is $00
 * only while that loop runs with no key queued. The only other write is CINT
 * at $E542, which stores $0C. Once RUN arrives through the keyboard buffer,
 * $CC keeps a non-zero value while the program runs and returns to $00 when
 * BASIC waits for the next direct line (source: mist64/c64ref ROM disassembly).
 *
 * CURLIN high byte $3A is not used: BASIC sets it to $FF only after a direct
 * line has been entered ($A490 LDX #$FF, $A492 STX $3A). END ($A831) and the
 * warm start keep the last line's high byte, measured as $3A = $00 after a
 * finished program on an Ultimate 64 Elite (firmware 3.15a, 2026-11-20).
 *
 * Returns undefined when memory cannot be read, so the caller can fall back to
 * screen evidence.
 */
async function waitingForInput(client: C64Client): Promise<boolean | undefined> {
  try {
    const bytes = await client.readMemoryRaw(0xcc, 1);
    return bytes[0] === undefined ? undefined : bytes[0] === 0x00;
  } catch {
    return undefined;
  }
}

/**
 * Poll for the outcome of a BASIC run.
 *
 * Evidence that the program ran: the machine was restarted (see
 * {@link StartProbe}) and the screen shows RUN or an error, or no longer shows
 * the start-up banner (a program that clears the screen removes the RUN echo).
 * When it is not known whether the machine was restarted, the screen must also
 * differ from the one captured before the run; when it does not, the result is
 * undecided. A BASIC error returns immediately. Once
 * there is evidence, the screen ends at the READY. prompt and BASIC is waiting
 * for input (cursor enable $CC = $00; without memory access, the same
 * READY. screen on two consecutive polls), the program has finished without an
 * error and the poll returns at once with finished: true. A program that is
 * still running (no prompt) is watched for errors for the full window and is
 * then reported with finished: false.
 */
async function pollBasicOutcome(
  client: C64Client,
  logger: ToolLogger,
  config: PollConfig,
  baselineScreen?: string,
  program?: ExpectedProgramBytes,
  start: StartEvidence = {},
): Promise<BasicPollResult> {
  if (start.restarted === false) {
    return { status: "error", type: "BASIC", message: `No execution activity detected: ${NOT_RESTARTED}.` };
  }
  let loadMismatch: string | undefined;
  if (program) {
    // This read happens after RUN: a BASIC program may already have changed its
    // own tokenized body. A mismatch needs corroboration from absent execution.
    const check = await checkProgramLoaded(client, logger, program);
    if (check.load) {
      loadMismatch = `Program was not loaded: memory at $${check.load.address.toString(16).toUpperCase().padStart(4, "0")} does not contain the uploaded BASIC program (expected ${check.load.expected}, found ${check.load.found}).`;
    }
  }
  const startTime = Date.now();
  let pollCount = 0;
  let runDetected = false;
  let previousReadyScreen: string | undefined;
  let lastScreen: string | undefined;
  const baseline = baselineScreen === undefined ? undefined : normaliseScreen(baselineScreen);

  logger.debug("Starting BASIC outcome polling", { maxMs: config.maxMs, intervalMs: config.intervalMs });

  while (Date.now() - startTime < config.maxMs) {
    pollCount++;

    try {
      const screen = await client.readScreen();
      lastScreen = screen;
      const upperScreen = screen.toUpperCase();

      // Without evidence of a restart, an error that was on the screen before the start may belong to an earlier program.
      const stale = !start.restarted && baseline !== undefined && normaliseScreen(screen) === baseline;
      const errorInfo = stale ? null : extractBasicError(screen);
      if (errorInfo) {
        logger.debug("BASIC error detected", { errorInfo, pollCount, elapsed: Date.now() - startTime });
        return {
          status: "error",
          type: "BASIC",
          message: errorInfo.message,
          line: errorInfo.line,
          ...(errorInfo.text ? { text: errorInfo.text } : {}),
          screen,
        };
      }

      const reading = readScreenEvidence(screen);
      if (!runDetected) {
        const started = reading.startRow || !reading.banner;
        let evidence: boolean;
        if (start.restarted) {
          // Nothing on the screen is older than this start. When the program is not in memory, RUN alone proves nothing.
          evidence = started && (!loadMismatch || reading.output.length > 0);
        } else if (baseline !== undefined) {
          // Text that was already on the screen (RUN left by an earlier run) is no evidence of this run; only a change is.
          evidence = started && normaliseScreen(screen) !== baseline;
        } else {
          evidence = !loadMismatch && (upperScreen.includes("RUN") || upperScreen.includes("ERROR") || reading.blank);
        }
        if (evidence) {
          runDetected = true;
          logger.debug("Program execution detected", { pollCount, elapsed: Date.now() - startTime });
        }
      }

      if (runDetected && endsAtReadyPrompt(screen)) {
        // A program can print READY. itself and keep running, so the prompt alone is not proof that it finished.
        const direct = await waitingForInput(client);
        const settled = direct === undefined
          ? previousReadyScreen !== undefined && previousReadyScreen === normaliseScreen(screen)
          : direct;
        if (settled && start.machineCode && reading.onlyReady) {
          return { status: "error", type: "BASIC", undecided: true, message: ONLY_READY, screen };
        }
        if (settled) {
          logger.debug("BASIC program finished without an error", { pollCount, elapsed: Date.now() - startTime, direct });
          return { status: "ok", type: "BASIC", screen, finished: true };
        }
        previousReadyScreen = normaliseScreen(screen);
      } else {
        previousReadyScreen = undefined;
      }
    } catch (error) {
      logger.debug("Failed to read screen during BASIC polling", { error, pollCount });
    }
    await delay(config.intervalMs);
  }
  if (!runDetected) { // No sign of execution for the whole window: the firmware reported success, but nothing changed on screen (HARD01-011/036).
    logger.debug("BASIC polling completed without observing execution or an error", { pollCount, elapsed: Date.now() - startTime });
    const undecided = !loadMismatch && (start.restarted === true || baseline !== undefined);
    return {
      status: "error",
      type: "BASIC",
      ...(undecided ? { undecided } : {}),
      message: loadMismatch ?? (start.restarted
        ? `The program was loaded, but RUN did not appear on the screen within ${config.maxMs} ms, so it is not known whether it started.`
        : baseline !== undefined
          ? "No execution activity detected: the screen is the same as before the start and there is no evidence that the machine was restarted, so it is not known whether the program ran."
          : "No execution activity detected: the firmware reported success, but the program does not appear to have run."),
      ...(lastScreen !== undefined ? { screen: lastScreen } : {}),
    };
  }
  logger.debug("BASIC polling ended without an error and without a READY. prompt", { pollCount, elapsed: Date.now() - startTime });
  return {
    status: "ok",
    type: "BASIC",
    finished: false,
    observedMs: Date.now() - startTime,
    ...(lastScreen !== undefined ? { screen: lastScreen } : {}),
  };
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

type LoadEvidence = Pick<AsmPollResult, "loadCheck" | "load" | "modified">;

/** Up to 16 program bytes in RAM that a CPU-view read returns as written, from the start or from the end of the program. */
function loadWindow(program: ExpectedProgramBytes, from: "start" | "end"): { address: number; expected: Uint8Array } | undefined {
  // Under BASIC/KERNAL ROM and I/O a CPU-view read returns ROM or registers, not the loaded bytes.
  const programEnd = Math.min(program.address + program.bytes.length, 0x10000) - 1;
  const ranges = CPU_VISIBLE_RAM.map(([lo, hi]) => [Math.max(program.address, lo), Math.min(programEnd, hi)] as const).filter(([lo, hi]) => lo <= hi);
  const range = from === "start" ? ranges[0] : ranges[ranges.length - 1];
  if (!range) return undefined;
  const length = Math.min(LOAD_CHECK_BYTES, range[1] - range[0] + 1);
  const address = from === "start" ? range[0] : range[1] - length + 1;
  return { address, expected: program.bytes.subarray(address - program.address, address - program.address + length) };
}

/**
 * True when at least half of the program bytes that are not zero are in place. Zero bytes do not count, because empty
 * memory holds them as well. Memory without the program does not match by chance, and a running program that changes
 * variables or patches its code leaves most bytes.
 */
function mostlyLoaded(expected: Uint8Array, found: Uint8Array): boolean {
  let present = 0;
  let total = 0;
  expected.forEach((byte, index) => {
    if (byte === 0) return;
    total += 1;
    if (found[index] === byte) present += 1;
  });
  return total > 0 && present * 2 >= total;
}

/**
 * Reads back up to 16 bytes at the load address and compares them with the
 * program. A U2-family firmware answers run_prg with success without
 * loading anything, so this is the evidence that the program reached memory.
 * The program is running by then and may have changed some of its bytes, so
 * a few differences are reported as modified. When most bytes differ, the end
 * of the program decides: a program may reuse the memory of its start-up code.
 * Needs confirmation on U2 hardware; it is exercised against mocks only.
 */
async function checkProgramLoaded(
  client: C64Client,
  logger: ToolLogger,
  program: ExpectedProgramBytes,
): Promise<LoadEvidence> {
  const first = loadWindow(program, "start");
  if (!first) return { loadCheck: "skipped" };
  const compare = async (window: { address: number; expected: Uint8Array }): Promise<{ found: Uint8Array; evidence?: LoadEvidence }> => {
    const { address, expected } = window;
    const found = (await client.readMemoryRaw(address, expected.length)).subarray(0, expected.length);
    if (buffersEqual(found, expected)) return { found, evidence: { loadCheck: "matched" } };
    if (!mostlyLoaded(expected, found)) return { found };
    const differing = expected.reduce((count, byte, index) => count + (found[index] === byte ? 0 : 1), 0);
    return { found, evidence: { loadCheck: "modified", modified: { address, differing, compared: expected.length } } };
  };
  try {
    const start = await compare(first);
    if (start.evidence) return start.evidence;
    const last = loadWindow(program, "end")!;
    if (last.address >= first.address + first.expected.length) {
      const end = await compare(last);
      // An all-zero end of the program proves nothing.
      if (end.evidence && last.expected.some((byte) => byte !== 0)) {
        const differing = first.expected.reduce((count, byte, index) => count + (start.found[index] === byte ? 0 : 1), 0);
        return { loadCheck: "modified", modified: { address: first.address, differing, compared: first.expected.length } };
      }
    }
    return { loadCheck: "matched", load: { address: first.address, expected: toHex(first.expected), found: toHex(start.found) } };
  } catch (error) {
    logger.debug("Unable to read back the loaded program", { error });
    return { loadCheck: "unavailable" };
  }
}

/**
 * The load evidence alone, without waiting for signs of execution: used when the caller did not ask
 * for verification. One memory read.
 */
export async function checkAsmProgramLoaded(
  client: C64Client,
  logger: ToolLogger,
  program: ExpectedProgramBytes,
): Promise<LoadEvidence> {
  return checkProgramLoaded(client, logger, program);
}

/**
 * Poll for the outcome of a program entered with SYS.
 *
 * ok needs a sign that only the program can give: READY. below the SYS line without a BASIC error, output, or a screen
 * that something cleared after the start. The banner and the lines that loading and typing SYS print are no signs, and
 * neither is a cleared screen with only READY. (see ONLY_READY). When it is not known whether the machine was restarted,
 * text that was on the screen before the start does not count either. A program that shows nothing stays unconfirmed.
 */
async function pollAsmOutcome(
  client: C64Client,
  logger: ToolLogger,
  config: PollConfig,
  program?: ExpectedProgramBytes,
  baselineScreen?: string,
  start: StartEvidence = {},
): Promise<AsmPollResult> {
  if (start.restarted === false) return { status: "not_started", type: "ASM", reason: NOT_RESTARTED };
  let load: LoadEvidence = start.loaded ?? { loadCheck: "skipped" };
  if (program && !start.loaded) {
    load = await checkProgramLoaded(client, logger, program);
    if (load.load) {
      return {
        status: "not_loaded",
        type: "ASM",
        reason: `memory at $${load.load.address.toString(16).toUpperCase().padStart(4, "0")} does not contain the assembled program`,
        ...load,
      };
    }
  }
  const startTime = Date.now();
  const baseline = start.restarted || baselineScreen === undefined ? undefined : normaliseScreen(baselineScreen);
  const baselineOutput = new Set(baseline === undefined ? [] : readScreenEvidence(baseline).output);
  // With readScreenDetailed one read per poll covers all checks and follows the screen the VIC-II
  // shows (a program may move it away from $0400). Without it, screen RAM at $0400 is read directly.
  const detailedClient = client as C64Client & { readScreenDetailed?: () => Promise<{ text: string }> };
  const detailed = typeof detailedClient.readScreenDetailed === "function";

  logger.debug("Starting ASM outcome polling", { maxMs: config.maxMs, intervalMs: config.intervalMs, restarted: start.restarted });

  let pollCount = 0;
  let lastScreen: string | undefined;
  let last: ScreenReading | undefined;
  let previousSignature: number | null = null; // Only stable RAM: reading I/O can ack CIA interrupts on Ultimate, and raster/timer values aren't evidence of liveness.
  const result = (status: AsmPollResult["status"], reason?: string): AsmPollResult => {
    logger.debug("ASM outcome", { status, reason, pollCount, elapsed: Date.now() - startTime });
    return { status, type: "ASM", ...(reason ? { reason } : {}), ...load, ...(lastScreen !== undefined ? { screen: lastScreen } : {}) };
  };
  const deadline = startTime + config.stabilizeMs + config.maxMs;
  while (Date.now() < deadline) {
    pollCount += 1;
    try {
      const screen = detailed ? (await detailedClient.readScreenDetailed!()).text : await client.readScreen();
      lastScreen = screen;
      last = readScreenEvidence(screen);
      const stale = baseline !== undefined && normaliseScreen(screen) === baseline;
      if (!stale) {
        if (last.error !== undefined) return result("error", `BASIC reported ${last.error} after the start`);
        if (last.returned && !start.runWithoutBasic) return result("ok");
        const fresh = start.restarted === true || baseline !== undefined;
        if (fresh && last.output.some((row) => !baselineOutput.has(row))) return result("ok");
        if (start.restarted && last.blank) return result("ok");
      }
    } catch (error) {
      logger.debug("Failed to read screen during ASM polling", { error, pollCount });
    }

    // Without evidence of a restart, a screen that changes between two polls is the remaining sign of a running program.
    // A change to a bare READY. is not: a crash ends there too.
    if (!start.restarted && !(detailed && last?.onlyReady) && !start.runWithoutBasic) {
      try {
        if (detailed && lastScreen === undefined) throw new Error("screen read failed");
        const screenRam = detailed ? new TextEncoder().encode(lastScreen) : await client.readMemoryRaw(0x0400, 0x03e8);
        const signature = computeCrc32(screenRam);
        if (previousSignature !== null && signature !== previousSignature) return result("ok");
        previousSignature = signature;
      } catch (error) {
        logger.debug("Failed to read memory during ASM polling", { error, pollCount });
      }
    }
    await delay(config.intervalMs);
  }

  if (start.restarted && last?.onlyReady) return result("unconfirmed", ONLY_READY);
  // No screen change: the program may be running silently, so this is not evidence of a crash.
  return result("unconfirmed", "no program-visible screen progression within window");
}

/**
 * Main polling function that polls for program outcome.
 * 
 * @param type - Type of program (BASIC or ASM)
 * @param client - C64 client for screen reading
 * @param logger - Logger for debug output
 * @param config - Optional poll configuration (uses environment defaults if not provided)
 * @param program - Program bytes to compare with memory
 * @param baselineScreen - Screen before the start, used when it is not known whether the machine was restarted
 * @param start - Evidence about the start request itself
 * @returns Promise resolving to poll result
 */
export async function pollForProgramOutcome(
  type: "BASIC" | "ASM",
  client: C64Client,
  logger: ToolLogger,
  config?: Partial<PollConfig>,
  program?: ExpectedProgramBytes,
  baselineScreen?: string,
  start?: StartEvidence,
): Promise<PollResult> {
  const defaults = loadPollConfig();
  const pollConfig: PollConfig = {
    maxMs: config?.maxMs ?? defaults.maxMs,
    intervalMs: config?.intervalMs ?? defaults.intervalMs,
    stabilizeMs: config?.stabilizeMs ?? defaults.stabilizeMs,
  };
  
  logger.debug("Starting program outcome polling", {
    type,
    maxMs: pollConfig.maxMs,
    intervalMs: pollConfig.intervalMs,
    stabilizeMs: pollConfig.stabilizeMs,
  });
  
  // Poll for program outcome based on type
  if (type === "BASIC") {
    return pollBasicOutcome(client, logger, pollConfig, baselineScreen, program, start);
  }
  
  return pollAsmOutcome(client, logger, pollConfig, program, baselineScreen, start);
}
