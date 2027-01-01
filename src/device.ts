/*
 * Unified C64 abstraction and backend selection
 */

import axios from "axios";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import { readHostFile, resolveHostPath, DISK_IMAGE_MAX_READ_BYTES } from "./hostPaths.js";
import { sysEntryProblem } from "./prgRange.js";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { Api } from "../generated/c64/index.js";
import type { InputBatch, InputStateResponse } from "../generated/c64/index.js";
import { createLoggingHttpClient, RequestQueue } from "./loggingHttpClient.js";
import { ViceClient, viceRequestTimeoutMs, type ViceCheckpoint, type ViceRegisterMetadata, type ViceMemspace } from "./vice/viceClient.js";
import { enlargeHistory } from "./vice/cpuHistory.js";
import { loadIntoViceRam, readViceBank, type ViceBankIds } from "./vice/memoryBanks.js";
import { directoryLines, readDirectory } from "./disk/cbmDisk.js";
import { readPrgFile, ViceCartridgeSlot } from "./vice/cartridge.js";
import { attachedD81, type AttachedD81, settleD81 } from "./vice/d81Image.js";
import { assertDiskImageFile } from "./vice/diskImageCheck.js";
import { hasTrackBuffer, isD81, settleDriveImage, type SettledDriveImage } from "./vice/driveImage.js";
import { powerCyclesMachine, resourceNameProblem } from "./vice/resourcePolicy.js";
import { repairSnapshotFile } from "./vice/snapshotFile.js";
import { restoreSerialBus } from "./vice/drive1581.js";
import { TrialDisks, type TrialDiskOutcome } from "./vice/trialDisks.js";
import { TextMonitor } from "./vice/textMonitor.js";
import { jamAt, readJam } from "./testing/crashDiagnosis.js";
import { resetAndWaitForBasic, waitForBootedPrompt } from "./vice/readiness.js";
import { atFullSpeed } from "./vice/speed.js";
import { withoutRedraw } from "./testing/viceRunAhead.js";
import { screenCodesToAscii } from "./petscii.js";
import { killSpawnedViceChildrenSync, startViceProcess, type ViceProcessHandle, type ViceProcessOptions } from "./vice/process.js";
import { assertNoDotSegments, assertSafeConfigName, assertSafeDevicePath } from "./devicePathSafety.js";
import { isMissingCall, type WifiStreamOptions } from "./streamLink.js";
import { ToolExecutionError } from "./tools/errors.js";
import { loadConfig, resolveUltimateEndpoint, type ResolvedUltimateEndpoint } from "./config.js";
import { clearViceSymbols } from "./tools/translation/symbolRegistry.js";

let signalDelegate = false;

/** How long a managed VICE may take to exit by itself after the monitor quit command before it is signalled. */
const VICE_QUIT_EXIT_GRACE_MS = 5_000;

/** Stops every VICE process started by this server, synchronously, including one that is still starting. */
export function stopManagedViceProcessesSync(): void {
  ViceBackend.stopAllSupervisorsSync();
  killSpawnedViceChildrenSync();
}

/** Marks that the caller owns signal handling and process exit (see mcp-server shutdown). */
export function delegateViceSignalHandling(): void {
  signalDelegate = true;
}

export type DeviceType = "c64u" | "u2" | "vice";

/** Disk image types the Ultimate firmware mounts (OpenAPI `/v1/drives/{drive}:mount` `type`). */
export type DiskImageType = "d64" | "g64" | "d71" | "g71" | "d81";

/**
 * The long-lived VICE monitor connection and what keeps it open. `cpu` is the logical CPU
 * state: operations leave it as they found it. The session exists while the CPU is stopped,
 * an explicit pause or debugger stop is held, or a stop-on-hit checkpoint exists (closing
 * the connection with one set can wedge VICE 3.10's monitor).
 */
interface ViceSession {
  readonly client: ViceClient;
  cpu: "running" | "stopped";
  /** `c64_system pause` (or a tool's owned pause) is in effect. */
  explicitPause: boolean;
  /** The CPU was stopped by a checkpoint hit or by stepping. */
  debugStop: boolean;
  /** Ids of checkpoints with stop-on-hit set. */
  stopping: Set<number>;
  checkpointMutationPending?: boolean;
  /** An operation is running on the session client. */
  busy: boolean;
  lost: string | null;
  /** Counts debugger stops, so an operation can tell that one happened while it ran. */
  stopEvents: number;
  /** Set while a trace or trial controls the CPU: its stops are not debugger stops. */
  control?: { checkpointIds: number[]; jammed: boolean; resumed: boolean; pc?: number; onStop?: () => void };
  readonly stopCheckpointIds: Set<number>;
  jammed: boolean;
  resumedDuringExit?: boolean;
  /** Checkpoints that an operation has set for its own wait: a stop there is not a debugger stop. */
  readonly ownCheckpoints: Set<number>;
  /** Key bytes fed while the CPU was stopped and so still queued in VICE; cleared when the CPU leaves the stopped state. */
  queuedKeyBytes: number;
  readonly waiters: Set<() => void>;
}

/** Why a controlled run ended; without `stopped` the time was up and the CPU was stopped by the caller. */
export interface ControlledStop {
  readonly stopped: boolean;
  readonly checkpointIds: readonly number[];
  readonly jammed: boolean;
}

export interface CpuControl {
  /** Lets the stopped or running CPU run until a checkpoint or JAM stops it, or for `timeoutMs`; the CPU is stopped afterwards. */
  readonly run: (timeoutMs: number) => Promise<ControlledStop>;
  /** The CPU was stopped by the user when the operation began. */
  readonly wasStopped: boolean;
  /** Keeps the CPU stopped after the operation, as a debugger stop at these checkpoints. */
  readonly leaveStopped: (stop?: ControlledStop) => void;
  /** Saves the whole machine with its disks, so that `restore` can put it back. A missing save makes `restore` do nothing. */
  readonly save: () => Promise<void>;
  /** Returns what became of the disks that were written since the save. */
  readonly restore: () => Promise<TrialDiskOutcome | undefined>;
  /** Lets a CPU that a JAM has halted run again. Otherwise only a reset would, which loses the program's labels. */
  readonly wake: () => Promise<boolean>;
}

/** Runs `fn` and fails when it has not called its argument within `timeoutMs`. */
async function whenAnswered<T>(timeoutMs: number, fn: (answered: () => void) => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const silence = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs); });
  try {
    return await Promise.race([fn(() => clearTimeout(timer)), silence]);
  } finally {
    clearTimeout(timer);
  }
}

/** What withExclusiveMonitor offers besides the monitor connection. */
export interface ExclusiveMonitorTools {
  /** Puts a disk image into drive 8, or takes the disk out (""); only in a second emulator that changes disks. */
  readonly attachDisk?: (file: string) => Promise<void>;
  /**
   * Always resets, also a machine that has just booted: how long that one has run depends on the load of the computer.
   * `shortBoot` leaves the test of the RAM out; VICE then types no keys for about two seconds of the machine.
   */
  readonly bootToBasic: (options?: { readonly shortBoot?: boolean; readonly cleanMemory?: boolean }) => Promise<{ promptOk: boolean; stopped?: boolean }>;
  readonly loadSnapshot: (file: string) => Promise<number>;
}

export interface ViceStopState {
  readonly session: boolean;
  readonly stopped: boolean;
  readonly checkpointIds?: readonly number[];
  readonly jammed?: boolean;
  /** 1 to 4: a checkpoint of drive 8 to 11 stopped the machine last, so VICE steps the CPU of that drive. */
  readonly memspace?: ViceMemspace;
}

export interface ViceSessionInfo {
  readonly open: boolean;
  readonly cpu: "running" | "stopped";
  readonly explicitPause: boolean;
  readonly debugStop: boolean;
  readonly stoppingCheckpoints: number;
}

/** The monitor session was lost (connection closed or a command timed out) since the previous operation. */
export class ViceSessionLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ViceSessionLostError";
  }
}

// Register metadata (ids and names) does not change during one monitor connection, so it is read once per
// connection and memory space instead of before every register read (HARD06 PROGMEM-13).
const registerMetadataByClient = new WeakMap<object, Map<number, Promise<ViceRegisterMetadata[]>>>();

export function cachedRegisterMetadata(client: ViceClient, memspace: ViceMemspace = 0): Promise<ViceRegisterMetadata[]> {
  let perClient = registerMetadataByClient.get(client);
  if (!perClient) {
    perClient = new Map();
    registerMetadataByClient.set(client, perClient);
  }
  let pending = perClient.get(memspace);
  if (!pending) {
    pending = client.registersAvailable(memspace);
    perClient.set(memspace, pending);
    const cached = pending;
    pending.catch(() => { if (perClient!.get(memspace) === cached) perClient!.delete(memspace); });
  }
  return pending;
}

/** The program counter of a CPU that is stopped in the monitor, or undefined when it cannot be read. */
async function readProgramCounter(client: ViceClient): Promise<number | undefined> {
  try {
    const meta = await cachedRegisterMetadata(client);
    const id = meta.find((m) => m.name === "PC")?.id;
    if (id === undefined) return undefined;
    return (await client.registersGet()).find((r) => r.id === id)?.value;
  } catch {
    return undefined;
  }
}

/** Ends every VICE monitor session cleanly (stopping checkpoints deleted, CPU running). */
export function endViceSessions(timeoutMs?: number): Promise<void> {
  return ViceBackend.endAllSessions(timeoutMs);
}

/**
 * Sends the monitor quit command to every VICE this server started and waits up to `exitGraceMs` for each to exit.
 * One that does not answer within `answerMs` keeps running; the caller kills it.
 */
export function quitManagedViceProcesses(exitGraceMs: number, answerMs?: number): Promise<void> {
  return ViceBackend.quitManagedProcesses(exitGraceMs, answerMs);
}

export interface RunResult {
  success: boolean;
  details?: unknown;
}

export type MachineInputBatch = {
  readonly events: readonly (
    | { readonly kind: "keyboard"; readonly inputs: readonly string[]; readonly transition: "press" | "release" | "tap" }
    | { readonly kind: "joystick"; readonly port: 1 | 2; readonly inputs: readonly string[]; readonly transition: "press" | "release" | "tap" }
    | { readonly kind: "release_all" }
  )[];
};
export type MachineInputState = InputStateResponse;

export interface KeyboardFeedOptions {
  readonly drainTimeoutMs?: number;
  readonly signal?: AbortSignal;
  /** The keys start the program that has this entry: the wait is over when the CPU executes it. */
  readonly entry?: number;
}

export interface KeyboardFeedResult {
  readonly delivered: number;
  readonly status: "drained" | "queued" | "timeout" | "stopped";
  readonly pending: number;
  /** With status "stopped": the program counter at the stop. The CPU is left stopped there. */
  readonly stoppedAt?: number;
}

export interface ScreenState {
  readonly bytes: Uint8Array;
  readonly baseAddress: number;
  readonly charset: "upper" | "lower";
  readonly registers?: { readonly d018: number; readonly dd00: number };
  /** $D011: bit 5 shows a bitmap, bit 6 takes the background colour from bits 6-7 of the screen code. */
  readonly d011?: number;
}

/** What the text of a screen read does not show: that the VIC-II shows a bitmap instead, and the characters in reverse video. */
export function screenRemarks(bytes: Uint8Array, d011: number | undefined): { bitmap?: true; reverse?: string } {
  if (((d011 ?? 0) & 0x20) !== 0) return { bitmap: true };
  if (((d011 ?? 0) & 0x40) !== 0) return {};
  const runs: string[] = [];
  for (let row = 0; row < 25; row += 1) {
    const cells = bytes.subarray(row * 40, row * 40 + 40);
    for (let from = 0; from < cells.length; from += 1) {
      if (cells[from]! < 0x80) continue;
      let to = from;
      while (to + 1 < cells.length && cells[to + 1]! >= 0x80) to += 1;
      // A single reversed blank is the cursor.
      if (to > from || cells[from] !== 0xa0) runs.push(`${row}:${from}${to > from ? `-${to}` : ""}`);
      from = to;
    }
  }
  if (runs.length === 0) return {};
  return { reverse: runs.slice(0, MAX_REVERSE_RUNS).join(", ") + (runs.length > MAX_REVERSE_RUNS ? `, and ${runs.length - MAX_REVERSE_RUNS} more` : "") };
}
const MAX_REVERSE_RUNS = 30;

/**
 * Where the VIC-II shows the text screen: the base comes from $D018 bits 4-7 and the VIC bank
 * from $DD00 bits 0-1; $D018 bit 1 selects the lower-case set. Registers that are missing, or
 * both $00 (not a usable VIC state), give the default $0400 and the upper-case set.
 */
export function screenLayoutFromRegisters(d018: number | undefined, dd00: number | undefined): Omit<ScreenState, "bytes" | "d011"> {
  if (d018 === undefined || dd00 === undefined || (d018 === 0 && dd00 === 0)) {
    return { baseAddress: 0x0400, charset: "upper" };
  }
  return {
    baseAddress: (3 - (dd00 & 0x03)) * 0x4000 + ((d018 >> 4) & 0x0f) * 0x0400,
    charset: (d018 & 0x02) !== 0 ? "lower" : "upper",
    registers: { d018, dd00 },
  };
}

/** A named view of the memory map; see src/vice/memoryBanks.ts for which one a caller means. */
export type MemoryView = keyof ViceBankIds;

export interface C64Facade {
  readonly type: DeviceType;
  ping(): Promise<boolean>;
  // Program runners
  runPrg(prg: Uint8Array | Buffer): Promise<RunResult>;
  /** Load PRG bytes into memory without starting them. */
  loadPrg(prg: Uint8Array | Buffer): Promise<RunResult>;
  loadPrgFile(path: string): Promise<RunResult>;
  runPrgFile(path: string): Promise<RunResult>;
  runCrtFile(path: string): Promise<RunResult>;
  /** Uploads cartridge image bytes (.crt) and starts them. Optional: only the Ultimate backends have it. */
  runCrt?(crt: Uint8Array | Buffer): Promise<RunResult>;
  /** VICE only: see ViceBackend.takeRestartNotice. */
  takeRestartNotice?(): Promise<string | undefined>;
  sidplayFile(path: string, songnr?: number): Promise<RunResult>;
  sidplayAttachment(sid: Uint8Array | Buffer, options?: { songnr?: number; songlengths?: Uint8Array | Buffer }): Promise<RunResult>;
  // Memory/register access
  readMemory(address: number, length: number): Promise<Uint8Array>;
  /**
   * Reads the RAM under ROM and I/O ("ram", what the VIC-II displays) or the chip registers ("io"), whatever $01 maps
   * there. Optional: only VICE can, so a caller falls back to readMemory, which is what the CPU reads.
   */
  readMemoryView?(view: MemoryView, address: number, length: number): Promise<Uint8Array>;
  writeMemory(address: number, bytes: Uint8Array): Promise<void>;
  /**
   * Reads the VIC-II registers that place the text screen, and the screen bytes, in one backend
   * operation. Optional: a backend without it is read register by register.
   */
  readScreenState?(): Promise<ScreenState>;
  /**
   * Types PETSCII bytes through the backend's own keyboard feed and waits until the KERNAL has
   * consumed them. Optional: a backend without it is driven through the KERNAL keyboard queue in
   * memory. `status` is "drained" once consumed, "queued" when the CPU is stopped so the text
   * waits until it runs, and "timeout" when the KERNAL still had `pending` bytes at the deadline.
   */
  feedKeyboard?(bytes: Uint8Array, options?: KeyboardFeedOptions): Promise<KeyboardFeedResult>;
  writeMemoryBlocks?(blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>): Promise<void>;
  // System control
  reset(): Promise<RunResult>;
  reboot(): Promise<RunResult>;
  pause(): Promise<RunResult>;
  resume(): Promise<RunResult>;
  poweroff(): Promise<RunResult>;
  powerCycle(): Promise<RunResult>;
  menuButton(): Promise<RunResult>;
  readMenuScreen(): Promise<Uint8Array>;
  getInputState(options?: { timeoutMs?: number }): Promise<MachineInputState>;
  sendInputEvents(batch: MachineInputBatch): Promise<MachineInputState>;
  debugregRead(): Promise<{ success: boolean; value?: string; details?: unknown }>;
  debugregWrite(value: string): Promise<{ success: boolean; value?: string; details?: unknown }>;
  version(): Promise<unknown>;
  info(): Promise<unknown>;
  // Drives & files
  drivesList(): Promise<unknown>;
  /** `waitForLoad: false` returns while VICE still loads the first program of the disk; an Ultimate never loads one. */
  driveMount(drive: string, imagePath: string, options?: { type?: "d64" | "g64" | "d71" | "g71" | "d81"; mode?: "readwrite" | "readonly" | "unlinked"; waitForLoad?: boolean }): Promise<RunResult>;
  /** Uploads disk image bytes and mounts them. Optional: only the Ultimate backends have it. */
  driveMountImage?(drive: string, image: Uint8Array | Buffer, options: { type: DiskImageType; mode?: "readwrite" | "readonly" | "unlinked" }): Promise<RunResult>;
  driveRemove(drive: string): Promise<RunResult>;
  driveReset(drive: string): Promise<RunResult>;
  driveOn(drive: string): Promise<RunResult>;
  driveOff(drive: string): Promise<RunResult>;
  driveSetMode(drive: string, mode: "1541" | "1571" | "1581"): Promise<RunResult>;
  driveLoadRom(drive: string, romPath: string): Promise<RunResult>;
  streamStart(stream: "video" | "audio" | "debug", ip: string, options?: { palette?: boolean }): Promise<RunResult>;
  streamStop(stream: "video" | "audio" | "debug"): Promise<RunResult>;
  /** GET /v1/streams. Optional, like the next three: only the C64U backend has them, and older firmware answers 404 or 501. */
  streamsList?(again?: boolean): Promise<unknown>;
  streamStartWifi?(stream: "video" | "audio", ip: string, options: WifiStreamOptions): Promise<RunResult>;
  streamStopWifi?(stream: "video" | "audio"): Promise<RunResult>;
  /** The next complete VIC picture, two pixels per byte, 192 bytes per line. */
  screenshotRaw?(): Promise<Uint8Array>;
  configsList(): Promise<unknown>;
  configGet(category: string, item?: string): Promise<unknown>;
  configSet(category: string, item: string, value: string): Promise<RunResult>;
  configBatchUpdate(payload: Record<string, object>): Promise<RunResult>;
  configLoadFromFlash(category?: string): Promise<RunResult>;
  configSaveToFlash(category?: string): Promise<RunResult>;
  configResetToDefault(category?: string): Promise<RunResult>;
  filesInfo(path: string): Promise<unknown>;
  filesCreateD64(path: string, options?: { tracks?: number; diskname?: string }): Promise<RunResult>;
  filesCreateD71(path: string, options?: { diskname?: string }): Promise<RunResult>;
  filesCreateD81(path: string, options?: { diskname?: string }): Promise<RunResult>;
  filesCreateDnp(path: string, tracks: number, options?: { diskname?: string }): Promise<RunResult>;
  modplayFile?(path: string): Promise<RunResult>;
}

/** A resolved C64U/U2 endpoint; host/port/password precedence lives in config.ts. */
export type C64uEndpoint = Pick<ResolvedUltimateEndpoint, "baseUrl" | "networkPassword">;
export interface ViceConfig {
  exe?: string;
  host?: string;
  port?: number | string;
  directory?: string;
  visible?: boolean | string;
  warp?: boolean | string;
  args?: string | string[];
  prewarm?: boolean | string | number;
}
interface BackendConfig {
  /** Present when the config document configures the profile (for c64u, also legacy top-level fields). */
  c64u?: C64uEndpoint;
  u2?: C64uEndpoint;
  vice?: ViceConfig;
  /** loadConfig's endpoint per profile, including env overrides and defaults. */
  endpoints: { c64u: C64uEndpoint; u2: C64uEndpoint };
}

interface ViceLaunchResolutionOptions {
  envBinary?: string;
  configBinary?: string;
  envDirectory?: string;
  configDirectory?: string;
}

interface ViceLaunchResolutionDependencies {
  findBinary?: (binary: string) => string | null;
  isResourceDirectory?: (candidate: string) => boolean;
}

interface ManagedViceProcessOptionsInput {
  binary: string;
  directory?: string;
  host: string;
  port: number;
  warp: boolean;
  visible: boolean;
  extraArgs: string[];
}

const DEFAULT_VICE_HOST = "127.0.0.1";
const DEFAULT_VICE_PORT = 6502;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resumeViceMonitor(client: ViceClient, timeoutMs = 250): Promise<void> {
  try {
    const exitMonitor = client.exitMonitor().catch(() => {});
    await Promise.race([
      exitMonitor,
      delay(timeoutMs),
    ]);
  } catch {
    // Ignore resume failures while tearing down a monitor session.
  }
}

function coalesceMemoryWriteBlocks(
  blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>,
): Array<{ address: number; bytes: Uint8Array }> {
  const merged: Array<{ address: number; bytes: Uint8Array }> = [];

  for (const block of blocks) {
    if (!Number.isInteger(block.address) || block.address < 0 || block.address > 0xffff) {
      throw new Error("Address must be within 0x0000-0xFFFF");
    }
    if (!(block.bytes instanceof Uint8Array) || block.bytes.length === 0) {
      throw new Error("Bytes must be a non-empty Uint8Array");
    }

    const previous = merged[merged.length - 1];
    const previousEnd = previous ? previous.address + previous.bytes.length : -1;
    if (previous && previousEnd === block.address) {
      const bytes = new Uint8Array(previous.bytes.length + block.bytes.length);
      bytes.set(previous.bytes, 0);
      bytes.set(block.bytes, previous.bytes.length);
      previous.bytes = bytes;
      continue;
    }

    merged.push({ address: block.address, bytes: Uint8Array.from(block.bytes) });
  }

  return merged;
}

/** All C64U/U2 endpoints come from loadConfig(), so the MCP server and every
 * backend agree on host, port and password. */
function readConfigFile(): BackendConfig {
  const config = loadConfig();
  const sections = config.backendConfig;
  // An endpoint environment variable selects that backend explicitly, like a
  // config section does, so an offline device is reported as unreachable
  // instead of silently replaced by an emulator.
  const envSelects = (prefix: "C64U_" | "U2_") => ["HOST", "PORT", "PASSWORD"]
    .some((suffix) => (process.env[`${prefix}${suffix}`] ?? "").trim() !== "");
  return {
    c64u: sections.c64u || config.legacyUltimateEndpoint || envSelects("C64U_") ? config.ultimate.c64u : undefined,
    u2: sections.u2 || envSelects("U2_") ? config.ultimate.u2 : undefined,
    vice: sections.vice as ViceConfig | undefined,
    endpoints: config.ultimate,
  };
}

/** Firmware drive ids (route_drives.h DriveToSubsys, matched case-insensitively). */
const FIRMWARE_DRIVE_IDS = new Set(["a", "b", "softiec"]);
/** GET /v1/drives reports the soft IEC drive under this name; the drive routes call it softiec. */
const SOFT_IEC_LISTING_ID = "iec drive";
/** Factory bus numbers of drives a and b, used when the drive listing is unavailable. */
const DEFAULT_DRIVE_BY_BUS_ID: Record<number, string> = { 8: "a", 9: "b" };

/** The firmware reports a mounted image as directory (image_path) plus file name (image_file). */
function driveImage(info: Record<string, unknown>): string | null {
  const file = typeof info.image_file === "string" ? info.image_file : "";
  const dir = typeof info.image_path === "string" ? info.image_path : "";
  if (file) return dir ? `${dir.replace(/\/+$/, "")}/${file}` : file;
  if (dir) return dir;
  return typeof info.image === "string" && info.image ? info.image : null;
}

const DISK_IMAGE_TYPES: ReadonlySet<string> = new Set<DiskImageType>(["d64", "g64", "d71", "g71", "d81"]);

function uploadFile(bytes: Uint8Array, name: string): File {
  return new File([Uint8Array.from(bytes)], name, { type: "application/octet-stream" });
}

/**
 * Reachability probe for an Ultimate REST endpoint: GET <baseUrl>/v1/version,
 * keeping any reverse-proxy path prefix. Any HTTP response, including 403 or
 * 404, shows that a server answers at the address; only a transport failure
 * (refused, unreachable, timeout) counts as unreachable.
 */
export async function probeUltimateReachable(baseUrl: string, timeout: number, networkPassword?: string): Promise<boolean> {
  try {
    await axios.get(`${baseUrl.replace(/\/+$/, "")}/v1/version`, {
      timeout,
      maxContentLength: 1024 * 1024,
      signal: AbortSignal.timeout(Math.max(timeout * 5, 10_000)),
      headers: buildC64uHeaders(networkPassword),
      validateStatus: () => true,
      proxy: false,
      maxRedirects: 0, // a redirect would send X-Password to another host
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * probeUltimateReachable behind the per-device request queue, for callers that
 * are not a backend yet. C64uBackend.ping() already holds that queue around
 * probeUltimateReachable, so it must not use this variant (the queue is not
 * re-entrant).
 */
export function probeUltimateReachableQueued(baseUrl: string, timeout: number, networkPassword?: string): Promise<boolean> {
  return RequestQueue.forDevice(baseUrl).run(() => probeUltimateReachable(baseUrl, timeout, networkPassword));
}

/**
 * Resources that the VICE config inventory (configsList) advertises and that
 * snapshot/restore round-trip. They are vetted here and are not host file
 * names, so c64_config accepts them in addition to the shared c64_vice policy.
 */
const VICE_CONFIG_INVENTORY = [
  "SoundVolume", "Drive8Type", "Drive9Type", "Drive10Type", "Drive11Type",
  "VICIIBorderMode", "VICIIFullscreen", "MachineVideoStandard", "SidModel",
  // Touched by a machine profile (src/machineProfile.ts), so that snapshot and restore cover them.
  "REU", "REUsize", "SidStereo", "Sid2AddressStart", "Sid3AddressStart", "Sid4AddressStart", "Sid5AddressStart",
  "Sid6AddressStart", "Sid7AddressStart", "Sid8AddressStart", "Sid9AddressStart", "Sid10AddressStart",
] as const;

/** c64_config on VICE follows the same resource policy as c64_vice. */
function assertAllowedViceResource(name: string): void {
  if ((VICE_CONFIG_INVENTORY as readonly string[]).includes(name)) return;
  const problem = resourceNameProblem(name);
  if (problem) throw new Error(`VICE resource '${name}' is not allowed: ${problem.message}`);
}

/** The wait for the keyboard buffer to drain ends when $00C6 has not changed for this long. */
const KEYBOARD_STALL_MS = 2_000;

/** VICE's keyboard buffer queue (kbdbuf.c) holds at most this many bytes. */
const VICE_KEYBOARD_QUEUE_LIMIT = 16_384;

/** True for an HTTP 500 whose firmware error list is just "Internal Error". */
function isInternalError500(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: unknown } } | undefined)?.response;
  if (response?.status !== 500) return false;
  const errors = (response.data as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(errors) && errors.length > 0 && errors.every((entry) => /^\s*internal error\s*$/i.test(String(entry)));
}

class C64uBackend implements C64Facade {
  readonly type: "c64u" | "u2";
  private readonly baseUrl: string;
  private readonly networkPassword?: string;
  private readonly api: Api<unknown>;
  /** The device serves REST requests on one thread: all requests to it, probes included, run one at a time in arrival order. */
  private readonly requestQueue: RequestQueue;

  constructor(endpoint: C64uEndpoint, type: "c64u" | "u2" = "c64u") {
    this.type = type;
    this.baseUrl = endpoint.baseUrl;
    this.requestQueue = RequestQueue.forDevice(this.baseUrl);
    this.networkPassword = endpoint.networkPassword;
    const http = createLoggingHttpClient({
      baseURL: this.baseUrl,
      timeout: 10_000,
      headers: buildC64uHeaders(this.networkPassword),
    }, undefined, this.requestQueue);
    this.api = new Api(http);
  }

  private requireC64u(feature: string): void {
    if (this.type === "u2") {
      throw unsupported(`${feature} is unavailable on U2-family cartridges`);
    }
  }

  getBaseUrl(): string { return this.baseUrl; }

  /** Host and network password for the device's FTP server; FTP is served on the REST host. */
  getFtpEndpoint(): { host: string; password?: string } {
    return { host: new URL(this.baseUrl).hostname, password: this.networkPassword };
  }

  private actionResult(data: unknown): RunResult {
    const errors = data && typeof data === "object" && Array.isArray((data as { errors?: unknown }).errors)
      ? (data as { errors: unknown[] }).errors.filter((error) => error !== undefined && error !== null && String(error).trim() !== "")
      : [];
    return errors.length > 0
      ? { success: false, details: { response: data, errors: errors.map(String) } }
      : { success: true, details: data };
  }

  async ping(): Promise<boolean> {
    // A probe always goes out, even during the back-off period, and updates the down state.
    return this.requestQueue.run(async () => {
      const reachable = await probeUltimateReachable(this.baseUrl, 2000, this.networkPassword);
      if (reachable) this.requestQueue.markUp();
      else this.requestQueue.markDown(this.baseUrl);
      return reachable;
    });
  }

  /**
   * A U2 behind a C64U/U64 whose "Cartridge Preference" is Auto never gets control of the bus: the
   * C64 does not start the U2's boot cartridge, the U2's DMA load times out, and the runner answers
   * 500 "Internal Error". Replaces that bare error with the cause and the fix. Nothing on the host
   * C64U is changed.
   */
  private async prgRunner<T>(runner: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (this.type === "u2" && isInternalError500(error)) {
        throw Object.assign(new Error(
          `${runner} failed with HTTP 500 "Internal Error" on the U2. The C64 never started the U2's boot cartridge, so the U2 could not load the program over DMA. ` +
          `The common cause is a U2 plugged into a C64 Ultimate or Ultimate 64 whose "C64 and Cartridge Settings" > "Cartridge Preference" is Auto, which keeps the host's internal bus. ` +
          `Set Cartridge Preference to External on that host (c64_config on the C64U backend), then retry. c64bridge does not change the host's settings itself.`,
        ), { cause: error });
      }
      throw error;
    }
  }

  async runPrg(prg: Uint8Array | Buffer): Promise<RunResult> {
    const payload = Buffer.isBuffer(prg) ? prg : Buffer.from(prg);
    const res = await this.prgRunner("runners:run_prg", () => this.api.v1.runnersRunPrgCreate(":run_prg", payload as any, { headers: { "Content-Type": "application/octet-stream" } }));
    return this.actionResult(res.data);
  }
  async loadPrg(prg: Uint8Array | Buffer): Promise<RunResult> {
    const payload = Buffer.isBuffer(prg) ? prg : Buffer.from(prg);
    const res = await this.prgRunner("runners:load_prg", () => this.api.v1.runnersLoadPrgCreate(":load_prg", payload as any, { headers: { "Content-Type": "application/octet-stream" } }));
    return this.actionResult(res.data);
  }
  async loadPrgFile(pathStr: string): Promise<RunResult> {
    const res = await this.prgRunner("runners:load_prg", () => this.api.v1.runnersLoadPrgUpdate(":load_prg", { file: pathStr }));
    return this.actionResult(res.data);
  }
  async runPrgFile(pathStr: string): Promise<RunResult> {
    const res = await this.prgRunner("runners:run_prg", () => this.api.v1.runnersRunPrgUpdate(":run_prg", { file: pathStr }));
    return this.actionResult(res.data);
  }
  async runCrtFile(pathStr: string): Promise<RunResult> {
    const res = await this.api.v1.runnersRunCrtUpdate(":run_crt", { file: pathStr });
    return this.actionResult(res.data);
  }
  /**
   * POST /v1/runners:run_crt with the cartridge as a file part named upload.crt. The firmware keeps
   * the part's file name for its temporary file (attachment_writer.h), so the extension is kept.
   */
  async runCrt(crt: Uint8Array | Buffer): Promise<RunResult> {
    if (crt.length === 0) throw new Error("Cartridge image is empty");
    const form = new FormData();
    form.append("file", uploadFile(crt, "upload.crt"));
    const res = await this.api.v1.runnersRunCrtCreate(":run_crt", form as unknown as File);
    return this.actionResult(res.data);
  }
  async sidplayFile(pathStr: string, songnr?: number): Promise<RunResult> {
    const res = await this.api.v1.runnersSidplayUpdate(":sidplay", { file: pathStr, songnr });
    return this.actionResult(res.data);
  }
  async sidplayAttachment(sid: Uint8Array | Buffer, options?: { songnr?: number; songlengths?: Uint8Array | Buffer }): Promise<RunResult> {
    // The generated multipart builder JSON-encodes anything that is not a Blob,
    // so the bytes must be File parts. The firmware ignores part names and
    // takes the first file as the SID and the second as song lengths; the spec
    // names both `file`. The temp file keeps the upload name, and its extension
    // selects SID versus MUS playback.
    const file = [uploadFile(sid, "upload.sid")];
    if (options?.songlengths) file.push(uploadFile(options.songlengths, "upload.ssl"));
    const res = await this.api.v1.runnersSidplayCreate(":sidplay", { file } as any, options?.songnr !== undefined ? { songnr: options.songnr } : undefined);
    return this.actionResult(res.data);
  }
  async readMemory(address: number, length: number): Promise<Uint8Array> {
    const addrStr = address.toString(16).toUpperCase().padStart(4, "0");
    const response = await this.api.v1.machineReadmemList(
      ":readmem",
      { address: addrStr, length },
      { format: "arraybuffer", headers: { Accept: "application/octet-stream, application/json" } as any },
    );
    const contentType = (response.headers?.["content-type"] ?? "").toString().toLowerCase();
    const body = response.data as unknown;
    let bytes: Uint8Array;
    if (contentType.includes("application/json")) {
      const text = Buffer.from(body as ArrayBuffer).toString("utf8");
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      if (parsed !== undefined && typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && !("data" in parsed)) {
        const errors = (parsed as { errors?: unknown }).errors;
        throw new Error(`Memory read at $${addrStr} returned a JSON body without data${Array.isArray(errors) && errors.length > 0 ? `: ${errors.map(String).join("; ")}` : ""}`);
      }
      bytes = parsed === undefined ? extractBytes(text) : extractBytes((parsed as { data?: unknown } | null)?.data ?? parsed);
    } else {
      bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : extractBytes(body);
    }
    if (bytes.length !== length) throw new Error(`Memory read at $${addrStr} returned ${bytes.length} bytes instead of ${length}`);
    return bytes;
  }
  async writeMemory(address: number, bytes: Uint8Array): Promise<void> {
    // Firmware 3.15a writes a POST body that runs past $FFFF only up to $FFFF and still answers 200
    // (65537 bytes at $0000 wrote $0000-$FFFF), so the range is checked here, before anything is sent.
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      throw new Error("Address must be within 0x0000-0xFFFF");
    }
    if (bytes.length === 0 || address + bytes.length > 0x10000) {
      throw new Error(`A write of ${bytes.length} byte(s) at $${address.toString(16).toUpperCase().padStart(4, "0")} does not fit within $0000-$FFFF.`);
    }
    const addrStr = address.toString(16).toUpperCase().padStart(4, "0");
    if (bytes.length <= 128) {
      await this.api.v1.machineWritememUpdate(":writemem", { address: addrStr, data: Buffer.from(bytes).toString("hex").toUpperCase() });
    } else {
      await this.api.v1.machineWritememCreate(
        ":writemem",
        { address: addrStr },
        Buffer.from(bytes) as unknown as File,
        { headers: { "Content-Type": "application/octet-stream" } },
      );
    }
  }
  async writeMemoryBlocks(blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>): Promise<void> {
    const mergedBlocks = coalesceMemoryWriteBlocks(blocks);
    // Write one block at a time. With parallel writes a failed block rejected
    // while later blocks were still queued, and those writes landed after the
    // caller had been told the whole write failed.
    for (const [index, { address, bytes }] of mergedBlocks.entries()) {
      try {
        await this.writeMemory(address, bytes);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Memory write failed at block ${index + 1} of ${mergedBlocks.length} ($${address.toString(16).toUpperCase().padStart(4, "0")}, ${bytes.length} byte(s)); later blocks were not written: ${reason}`,
        );
      }
    }
  }
  async reset(): Promise<RunResult> { const res = await this.api.v1.machineResetUpdate(":reset"); return this.actionResult(res.data); }
  async reboot(): Promise<RunResult> { const res = await this.api.v1.machineRebootUpdate(":reboot"); return this.actionResult(res.data); }
  async pause(): Promise<RunResult> { const res = await this.api.v1.machinePauseUpdate(":pause"); return this.actionResult(res.data); }
  async resume(): Promise<RunResult> { const res = await this.api.v1.machineResumeUpdate(":resume"); return this.actionResult(res.data); }
  async poweroff(): Promise<RunResult> { this.requireC64u("poweroff"); const res = await this.api.v1.machinePoweroffUpdate(":poweroff"); return this.actionResult(res.data); }
  async powerCycle(): Promise<RunResult> { this.requireC64u("powerCycle"); throw unsupported("powerCycle must be coordinated by C64Client"); }
  async menuButton(): Promise<RunResult> { const res = await this.api.v1.machineMenuButtonUpdate(":menu_button"); return this.actionResult(res.data); }
  async readMenuScreen(): Promise<Uint8Array> {
    const response = await this.api.v1.machineMenuScreenList(
      ":menu_screen",
      { format: "arraybuffer", headers: { Accept: "application/octet-stream" } },
    );
    const body = response.data as unknown;
    return body instanceof ArrayBuffer ? new Uint8Array(body) : extractBytes(body);
  }
  async getInputState(options?: { timeoutMs?: number }): Promise<MachineInputState> {
    this.requireC64u("getInputState");
    const response = await this.api.v1.machineInputList(":input", options?.timeoutMs ? { timeout: options.timeoutMs } as never : {});
    return response.data;
  }
  async sendInputEvents(batch: MachineInputBatch): Promise<MachineInputState> {
    this.requireC64u("sendInputEvents");
    const response = await this.api.v1.machineInputCreate(":input", batch as InputBatch);
    return response.data;
  }
  async debugregRead(): Promise<{ success: boolean; value?: string; details?: unknown }> { this.requireC64u("debugregRead"); const res = await this.api.v1.machineDebugregList(":debugreg"); return { success: true, value: (res.data as any).value, details: res.data }; }
  async debugregWrite(value: string): Promise<{ success: boolean; value?: string; details?: unknown }> { this.requireC64u("debugregWrite"); const res = await this.api.v1.machineDebugregUpdate(":debugreg", { value }); return { success: true, value: (res.data as any).value, details: res.data }; }
  async version(): Promise<unknown> { const res = await this.api.v1.versionList(); return res.data; }
  async info(): Promise<unknown> {
    const res = await this.api.v1.infoList();
    this.requestQueue.noteFirmware((res.data as { firmware_version?: unknown } | undefined)?.firmware_version);
    return res.data;
  }
  private async driveEntries(): Promise<Array<[string, Record<string, unknown>]>> {
    const res = await this.api.v1.drivesList();
    const raw = res.data as { drives?: Array<Record<string, Record<string, unknown>>> | Record<string, Record<string, unknown>> };
    const entries = Array.isArray(raw.drives)
      ? raw.drives
      : raw.drives && typeof raw.drives === "object" ? [raw.drives] : [];
    return entries.flatMap((entry) => Object.entries(entry));
  }
  /**
   * Map a drive id to the firmware's `a`, `b` or `softiec`. Bus numbers such
   * as `drive8` or `8` are looked up by `bus_id` among drives a and b in
   * GET /v1/drives, because a drive letter's bus number is configurable; the
   * factory a=8, b=9 applies only when the listing is unavailable. The soft
   * IEC drive is reachable only by name, never by bus number.
   */
  private async resolveDriveId(drive: string): Promise<string> {
    const lower = drive.trim().toLowerCase();
    if (FIRMWARE_DRIVE_IDS.has(lower)) return lower;
    if (lower === SOFT_IEC_LISTING_ID) return "softiec";
    const match = /^(?:drive)?\s*(\d+)$/.exec(lower);
    if (!match) throw new Error(`Invalid drive '${drive}': use a, b, softiec or a bus number such as drive8`);
    const busId = Number(match[1]);
    let listed: Array<{ id: string; busId: number; enabled: boolean }> = [];
    try {
      listed = (await this.driveEntries()).flatMap(([id, info]) => {
        const listedBusId = Number(info?.bus_id);
        return (id === "a" || id === "b") && Number.isInteger(listedBusId) ? [{ id, busId: listedBusId, enabled: info?.enabled !== false }] : [];
      });
    } catch {
      listed = [];
    }
    // A disabled drive keeps its bus_id setting, so prefer the enabled drive the C64 actually sees on that bus.
    const onBus = listed.filter((entry) => entry.busId === busId);
    const resolved = listed.length > 0 ? (onBus.find((entry) => entry.enabled) ?? onBus[0])?.id : DEFAULT_DRIVE_BY_BUS_ID[busId];
    if (!resolved) {
      const known = listed.length > 0 ? listed.map((entry) => `${entry.id}=${entry.busId}`).join(", ") : "a=8, b=9";
      throw new Error(`No drive found for '${drive}' (bus IDs: ${known})`);
    }
    return encodeURIComponent(resolved);
  }
  async drivesList(): Promise<unknown> {
    const entries = await this.driveEntries();
    return entries.map(([id, info]) => ({
      id,
      power: info.enabled === true || info.enabled === "on" || info.power === "on" ? "on" : "off",
      image: driveImage(info),
      type: info.type ?? null,
      raw: info,
    }));
  }
  async driveMount(d: string, img: string, options?: { type?: "d64" | "g64" | "d71" | "g71" | "d81"; mode?: "readwrite" | "readonly" | "unlinked" }): Promise<RunResult> { assertNoDotSegments(img, "Disk image path"); const res = await this.api.v1.drivesMountUpdate(await this.resolveDriveId(d), ":mount", { image: img, type: options?.type, mode: options?.mode }); return this.actionResult(res.data); }
  /**
   * POST /v1/drives/{drive}:mount with the image as a file part named upload.<type>. The firmware
   * takes the type from the `type` query, else from the uploaded file's extension (route_drives.cc).
   */
  async driveMountImage(d: string, image: Uint8Array | Buffer, options: { type: DiskImageType; mode?: "readwrite" | "readonly" | "unlinked" }): Promise<RunResult> {
    if (!DISK_IMAGE_TYPES.has(options.type)) throw new Error(`Unknown disk image type '${options.type}': use ${[...DISK_IMAGE_TYPES].join(", ")}`);
    if (image.length === 0) throw new Error("Disk image is empty");
    const drive = await this.resolveDriveId(d);
    const form = new FormData();
    form.append("file", uploadFile(image, `upload.${options.type}`));
    const res = await this.api.v1.drivesMountCreate(drive, ":mount", form as unknown as File, { type: options.type, ...(options.mode ? { mode: options.mode } : {}) });
    return this.actionResult(res.data);
  }
  async driveRemove(d: string): Promise<RunResult> { const res = await this.api.v1.drivesRemoveUpdate(await this.resolveDriveId(d), ":remove"); return this.actionResult(res.data); }
  async driveReset(d: string): Promise<RunResult> { const res = await this.api.v1.drivesResetUpdate(await this.resolveDriveId(d), ":reset"); return this.actionResult(res.data); }
  async driveOn(d: string): Promise<RunResult> { const res = await this.api.v1.drivesOnUpdate(await this.resolveDriveId(d), ":on"); return this.actionResult(res.data); }
  async driveOff(d: string): Promise<RunResult> { const res = await this.api.v1.drivesOffUpdate(await this.resolveDriveId(d), ":off"); return this.actionResult(res.data); }
  async driveSetMode(d: string, mode: "1541" | "1571" | "1581"): Promise<RunResult> { const res = await this.api.v1.drivesSetModeUpdate(await this.resolveDriveId(d), ":set_mode", { mode }); return this.actionResult(res.data); }
  async driveLoadRom(d: string, romPath: string): Promise<RunResult> { assertNoDotSegments(romPath, "ROM path"); const res = await this.api.v1.drivesLoadRomUpdate(await this.resolveDriveId(d), ":load_rom", { file: romPath }); return this.actionResult(res.data); }
  async streamStart(s: "video" | "audio" | "debug", ip: string, options?: { palette?: boolean }): Promise<RunResult> { this.requireC64u("streamStart"); const res = await this.api.v1.streamsStartUpdate(s, ":start", { ip, ...(options?.palette ? { palette: 1 as const } : {}) }); return this.actionResult(res.data); }
  async streamStop(s: "video" | "audio" | "debug"): Promise<RunResult> { this.requireC64u("streamStop"); const res = await this.api.v1.streamsStopUpdate(s, ":stop"); return this.actionResult(res.data); }
  /** Runs a call that older firmware does not have. Its first answer stands for the next ones too, unless `again` is true. */
  private async optionalCall<T>(name: string, run: () => Promise<T>, again = false): Promise<T> {
    const missing = again ? undefined : this.requestQueue.missingCall(name);
    if (missing) throw missing.error;
    try {
      const result = await run();
      this.requestQueue.missingCalls.delete(name);
      return result;
    } catch (error) {
      if (isMissingCall(error)) this.requestQueue.noteMissing(name, error);
      throw error;
    }
  }

  /** The firmware version that answered with the list of the streams; empty while the device has not told it. */
  private streamsListedBy: string | null = null;

  async streamsList(again = false): Promise<unknown> {
    this.requireC64u("streamsList");
    const version = async () => {
      await this.info().catch(() => undefined);
      return this.requestQueue.firmwareVersion ?? "";
    };
    try {
      const { data } = await this.optionalCall("streams", () => this.api.v1.streamsList(), again);
      this.streamsListedBy ||= this.requestQueue.firmwareVersion ?? await version();
      return data;
    } catch (error) {
      if (this.streamsListedBy === null || !isMissingCall(error)) throw error;
      // Other firmware may run by now. The one that had the list has it still. A version that is not known does not show a change.
      const listedBy = this.streamsListedBy;
      this.requestQueue.missingCalls.delete("streams");
      const now = await version();
      if (!now || !listedBy || now === listedBy) {
        throw new ToolExecutionError("The device answered that it has no list of its streams, but it gave the list before. Nothing was started. Try again, and restart C64 Bridge if the firmware was replaced.", { cause: error });
      }
      this.streamsListedBy = null;
      this.requestQueue.noteMissing("streams", error);
      throw error;
    }
  }
  async streamStartWifi(s: "video" | "audio", ip: string, options: WifiStreamOptions): Promise<RunResult> {
    this.requireC64u("streamStartWifi");
    const res = await this.api.v1.streamsStartWifiUpdate(s, ":start_wifi", {
      ip,
      ...(options.channelMode !== undefined ? { channel_mode: options.channelMode } : {}),
      ...(options.sampleRate !== undefined ? { sample_rate: options.sampleRate } : {}),
      ...(options.frameInterval !== undefined ? { frame_interval: options.frameInterval } : {}),
      ...(options.palette ? { palette: 1 as const } : {}),
    });
    return this.actionResult(res.data);
  }
  async streamStopWifi(s: "video" | "audio"): Promise<RunResult> { this.requireC64u("streamStopWifi"); const res = await this.api.v1.streamsStopWifiUpdate(s, ":stop_wifi"); return this.actionResult(res.data); }
  async screenshotRaw(): Promise<Uint8Array> {
    this.requireC64u("screenshotRaw");
    const response = await this.optionalCall("screenshot", () => this.api.v1.machineScreenshotList(
      ":screenshot",
      { format: "raw" },
      { format: "arraybuffer", headers: { Accept: "application/octet-stream, application/json" } as any },
    ));
    const body = response.data as unknown;
    return body instanceof ArrayBuffer ? new Uint8Array(body) : extractBytes(body);
  }
  async configsList(): Promise<unknown> { const res = await this.api.v1.configsList(); return res.data; }
  // The generated client interpolates path parameters unencoded and the firmware
  // splits the path on "/" before decoding, so names such as "Bus Sharing - I/O1"
  // must be percent-encoded here.
  async configGet(cat: string, item?: string): Promise<unknown> { assertSafeConfigName(cat, "category"); if (item) assertSafeConfigName(item, "item"); const res = item ? await this.api.v1.configsDetail2(encodeURIComponent(cat), encodeURIComponent(item)) : await this.api.v1.configsDetail(encodeURIComponent(cat)); return res.data; }
  async configSet(cat: string, item: string, value: string): Promise<RunResult> { assertSafeConfigName(cat, "category"); assertSafeConfigName(item, "item"); const res = await this.api.v1.configsUpdate(encodeURIComponent(cat), encodeURIComponent(item), { value }); return this.actionResult(res.data); }
  async configBatchUpdate(payload: Record<string, object>): Promise<RunResult> { const res = await this.api.v1.configsCreate(payload); return this.actionResult(res.data); }
  async configLoadFromFlash(category?: string): Promise<RunResult> { const res = await this.api.v1.configsLoadFromFlashUpdate(configActionRoute(":load_from_flash", category)); return this.actionResult(res.data); }
  async configSaveToFlash(category?: string): Promise<RunResult> { const res = await this.api.v1.configsSaveToFlashUpdate(configActionRoute(":save_to_flash", category)); return this.actionResult(res.data); }
  async configResetToDefault(category?: string): Promise<RunResult> { const res = await this.api.v1.configsResetToDefaultUpdate(configActionRoute(":reset_to_default", category)); return this.actionResult(res.data); }
  async filesInfo(p: string): Promise<unknown> { const res = await this.api.v1.filesInfoDetail(encodeDevicePath(p), ":info"); return res.data; }
  async filesCreateD64(p: string, options?: { tracks?: number; diskname?: string }): Promise<RunResult> { const res = await this.api.v1.filesCreateD64Update(encodeDevicePath(p), ":create_d64", { tracks: options?.tracks, diskname: options?.diskname }); return this.actionResult(res.data); }
  async filesCreateD71(p: string, options?: { diskname?: string }): Promise<RunResult> { const res = await this.api.v1.filesCreateD71Update(encodeDevicePath(p), ":create_d71", { diskname: options?.diskname }); return this.actionResult(res.data); }
  async filesCreateD81(p: string, options?: { diskname?: string }): Promise<RunResult> { const res = await this.api.v1.filesCreateD81Update(encodeDevicePath(p), ":create_d81", { diskname: options?.diskname }); return this.actionResult(res.data); }
  async filesCreateDnp(p: string, tracks: number, options?: { diskname?: string }): Promise<RunResult> { const res = await this.api.v1.filesCreateDnpUpdate(encodeDevicePath(p), ":create_dnp", { tracks, diskname: options?.diskname }); return this.actionResult(res.data); }
  async modplayFile(pathStr: string): Promise<RunResult> { const res = await (this.api as any).v1.runnersModplayUpdate(":modplay", { file: pathStr }); return this.actionResult(res.data); }
}

/** Start of BASIC program text on the C64 (TXTTAB after a reset). */
const BASIC_START = 0x0801;
/** "CBM80" at $8004, by which the KERNAL reset routine recognises a cartridge ($FD02). */
const CARTRIDGE_SIGNATURE = Buffer.from([0xc3, 0xc2, 0xcd, 0x38, 0x30]);

function formatViceAddress(address: number): string {
  return `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** The KERNAL's buffer for keys, the number of keys in it, and how many it holds. */
const KEY_BUFFER = 0x0277;
const KEY_COUNT = 0x00c6;
const KEY_BUFFER_SIZE = 10;
/** From this cycle after a reset VICE hands over keys: one second of the machine times KBDBUF_ALARM_DELAY (c64.c). */
const KEYS_FROM_CYCLE = 1_030_000;

/** Measured on x64sc: the KERNAL boot takes about 0.5 s in warp mode and 2.5 s at normal speed. */
const BOOT_FIRST_CHECK_WARP_MS = 450;
const BOOT_FIRST_CHECK_MS = 2200;
/** The wait ends as soon as the prompt is there, so a long limit costs time only after a failure; a loaded computer can need more than 10 s. */
const resetTimeoutMs = (): number => Number(process.env.C64BRIDGE_VICE_RESET_TIMEOUT_MS) || 30_000;

export class ViceBackend implements C64Facade {
  readonly type = "vice" as const;
  private readonly exe: string;
  private readonly host: string;
  private readonly port: number;
  private readonly directory?: string;
  private readonly manageProcess: boolean;
  private readonly mockMode: boolean;
  private readonly warp: boolean;
  private readonly visible: boolean;
  private readonly extraArgs: string[];
  /** How long an autoload may sit at SEARCHING FOR before it is started again; tests shorten it. */
  private autoloadStallMs = 10_000;
  /** How long an autoload may take without progress, and how long in all; tests shorten both. */
  private autoloadTimeoutMs = 30_000;
  private autoloadLimitMs = 120_000;
  /** How long poweroff waits for VICE to exit by itself after quit; tests shorten it. */
  private quitExitGraceMs = VICE_QUIT_EXIT_GRACE_MS;
  private static readonly supervisors = new Map<string, ViceProcessHandle>();
  private static readonly supervisorStops = new Map<string, Promise<boolean>>();
  private static cleanupRegistered = false;

  static stopAllSupervisorsSync(): void {
    for (const [, handle] of ViceBackend.supervisors) {
      handle.stopSync();
    }
    ViceBackend.supervisors.clear();
  }
  private readonly debugEnabled = process.env.VICE_DEVICE_TEST_DEBUG === "1";
  /** An explicitly configured VICE binary that does not exist; thrown when a launch is needed (never a silent other emulator). */
  private binaryProblem: Error | null = null;
  /** Set when an emulator that was in use had gone and a new one is started; reported once by the next operation (decision D3). */
  private restartNotice: string | null = null;
  /** An emulator this server did not start answered a probe; cleared when a connection to it fails. */
  private externalVerified = false;
  private startupPromise: Promise<void> | null = null;
  private monitorQueue: Promise<void> = Promise.resolve();
  private lastProcessStart = 0;
  /** The number of the running operation, and of the one that has started VICE. */
  private operation = 0;
  private startedIn = -1;
  /**
   * The long-lived monitor session, or null. See ViceSession. Without one, every
   * operation connects, runs its commands, lets the CPU run (exit) and disconnects.
   */
  private session: ViceSession | null = null;
  /** Set when a session was lost; the next operation reports it once. */
  private lostNotice: string | null = null;
  private recoverStopping = false;
  private pauseClearedListener?: () => void;
  private static readonly instances = new Set<ViceBackend>();

  constructor(config: ViceConfig) {
    ViceBackend.ensureCleanupRegistration();
    ViceBackend.instances.add(this);
    const envBinary = configuredString(process.env.VICE_BINARY);
    const configBinary = config.exe !== undefined
      ? configuredString(config.exe) ?? (typeof config.exe === "string" ? config.exe : String(config.exe))
      : undefined;
    const launchOptions = {
      envBinary,
      configBinary,
      envDirectory: configuredString(process.env.VICE_DIRECTORY),
      configDirectory: configuredString(config.directory),
    };
    let resolvedLaunch: { binary: string; directory?: string };
    try {
      resolvedLaunch = resolveViceLaunch(launchOptions);
    } catch (error) {
      // An emulator that is already running needs no binary, so the problem is raised only when a launch is needed.
      this.binaryProblem = error instanceof Error ? error : new Error(String(error));
      resolvedLaunch = resolveViceLaunch({ ...launchOptions, envBinary: undefined, configBinary: undefined });
    }
    this.exe = resolvedLaunch.binary;

    const envHost = normaliseViceHost(process.env.VICE_HOST);
    const envPort = normaliseVicePort(process.env.VICE_PORT);
    this.host = firstDefined(envHost, normaliseViceHost(config.host)) ?? DEFAULT_VICE_HOST;
    this.port = firstDefined(envPort, normaliseVicePort(config.port)) ?? DEFAULT_VICE_PORT;
    this.directory = resolvedLaunch.directory;

    this.mockMode = (process.env.VICE_TEST_TARGET || "").toLowerCase() === "mock";
    const hostLower = this.host.toLowerCase();
    const isLocal = hostLower === "127.0.0.1" || hostLower === "localhost";
    this.manageProcess = !this.mockMode && isLocal;

    const warpEnv = configuredBoolean(process.env.VICE_WARP);
    const visibleEnv = configuredBoolean(process.env.VICE_VISIBLE);
    this.visible = visibleEnv ?? configuredBoolean(config.visible) ?? true;
    this.warp = warpEnv ?? configuredBoolean(config.warp) ?? !this.visible;

    this.extraArgs = resolveViceArgs(config);
  }

  private async tryPingExisting(): Promise<boolean> {
    const client = new ViceClient();
    try {
      if (this.debugEnabled) console.error("[vice-backend] probing existing VICE", this.host, this.port);
      await client.connect(this.port, this.host);
      await client.info({ timeoutMs: Math.min(3_000, viceRequestTimeoutMs(0x85)) }); // a probe: an emulator that does not answer in 3 s is not usable
      try { await client.exitMonitor(); } catch {}
      if (this.debugEnabled) console.error("[vice-backend] existing VICE is reachable");
      return true;
    } catch {
      return false;
    } finally {
      client.close();
    }
  }

  /** Connects to an emulator that has just been started, as soon as it answers. */
  private async connectResponsive(timeoutMs: number): Promise<ViceClient> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      const client = new ViceClient();
      try {
        await client.connect(this.port, this.host);
        await client.info();
        return client;
      } catch (error) {
        lastError = error;
        client.close();
        await delay(50);
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`VICE monitor at ${this.host}:${this.port} did not become responsive within ${timeoutMs}ms`);
  }

  /**
   * Nobody follows a boot or a trace in real time or in the window. Warp mode is fast already. The settings are put back
   * at the end, and VICE then draws the window, so it shows the state in which a debugger stop is left.
   */
  private async quickly<T>(client: ViceClient, fn: () => Promise<T>): Promise<T> {
    const restoreRedraw = await withoutRedraw(client);
    try {
      return await (this.warp ? fn() : atFullSpeed(client, fn));
    } finally {
      if (client.isOpen) await restoreRedraw().catch(() => undefined);
    }
  }

  /** How long a freshly reset machine is left alone before its first readiness check. */
  private bootFirstCheckMs(): number {
    return this.warp ? BOOT_FIRST_CHECK_WARP_MS : BOOT_FIRST_CHECK_MS;
  }

  /**
   * Ends an explicit pause and a debugger stop on the session, because the reset that follows ends what they held. The
   * CPU then runs when the operation is over. Checkpoints stay set, so one before the first instruction of the new
   * program still stops it. Call inside an operation, directly before the reset.
   */
  private endStopForRestart(): void {
    const s = this.session;
    if (!s || s.cpu !== "stopped") return;
    const hadExplicitPause = s.explicitPause;
    s.explicitPause = false;
    s.debugStop = false;
    s.queuedKeyBytes = 0;
    s.stopCheckpointIds.clear();
    s.jammed = false;
    s.cpu = "running";
    if (hadExplicitPause) this.pauseClearedListener?.();
  }

  /** Resets and waits for READY. with few monitor reads; the CPU is left stopped on success. */
  private async resetToBasicPrompt(client: ViceClient, timeoutMs: number): Promise<{ pointersOk: boolean; promptOk: boolean; stopped?: boolean }> {
    await this.settleAttachedImage(client); // the reset moves the drive head, which writes a pending track
    await this.detachCartridge(client);
    // The operation that has started VICE finds a machine that has just booted; a reset would only repeat that.
    if (this.startedIn === this.operation) return this.quickly(client, () => waitForBootedPrompt(client, { timeoutMs }));
    const s = this.session;
    const stopsBefore = s?.stopEvents ?? 0;
    return this.quickly(client, () => resetAndWaitForBasic(client, {
      timeoutMs,
      shortBoot: true,
      ...(s ? { stopped: () => s.stopEvents !== stopsBefore, onCheckpoint: (id: number) => { s.ownCheckpoints.add(id); } } : {}),
      firstCheckMs: this.bootFirstCheckMs(),
      ...(this.debugEnabled ? { onSample: (p) => console.error("[vice-backend] BASIC pointers", p) } : {}),
    }));
  }

  /** A freshly started emulator boots by itself: wait for its BASIC prompt instead of resetting it (a reset costs a second boot). */
  private async waitForBootedMachine(timeoutMs = 20_000): Promise<void> {
    const client = await this.connectResponsive(timeoutMs);
    try {
      const readiness = await this.quickly(client, () => waitForBootedPrompt(client, { timeoutMs }));
      // Without the resource the history keeps its built-in depth, or this VICE has none.
      try { await enlargeHistory(client); } catch {}
      try { await client.exitMonitor(); } catch {}
      if (!readiness.pointersOk || !readiness.promptOk) {
        throw new Error(`VICE machine at ${this.host}:${this.port} did not reach the BASIC prompt within ${timeoutMs}ms`);
      }
    } finally {
      client.close();
    }
  }

  private async ensureProcessInternal(): Promise<void> {
    if (!this.manageProcess) return;
    const key = `${this.host}:${this.port}`;
    const existing = ViceBackend.supervisors.get(key);
    if (existing) {
      if (this.runningSupervisor()) return;
      const died = this.emulatorDied();
      try { await existing.stop(); } catch {}
      ViceBackend.supervisors.delete(key);
      if (died) this.noteRestart("The VICE process had exited.");
    }
    if (this.externalVerified) return;
    if (await this.tryPingExisting()) {
      this.externalVerified = true; // D1: a probe that succeeded is not repeated before every operation
      return;
    }
    if (this.debugEnabled) {
      console.error("[vice-backend] starting VICE process", {
        binary: this.exe,
        host: this.host,
        port: this.port,
        warp: this.warp,
        visible: this.visible,
        extraArgs: this.extraArgs,
      });
    }
    if (this.binaryProblem) throw this.binaryProblem;
    const handle = await startViceProcess(buildManagedViceProcessOptions({
      binary: this.exe,
      directory: this.directory,
      host: this.host,
      port: this.port,
      warp: this.warp,
      visible: this.visible,
      extraArgs: this.extraArgs,
    }));
    this.lastProcessStart = Date.now();
    if (this.debugEnabled) {
      console.error("[vice-backend] VICE process started", { pid: handle.process.pid });
    }
    ViceBackend.supervisors.set(key, handle);
    await this.waitForBootedMachine(20_000);
    this.startedIn = this.operation;
  }

  private async ensureProcess(): Promise<void> {
    if (!this.manageProcess) {
      return;
    }
    if (!this.startupPromise) {
      this.startupPromise = this.ensureProcessInternal().finally(() => {
        this.startupPromise = null;
      });
    }
    await this.startupPromise;
  }

  private static ensureCleanupRegistration(): void {
    if (ViceBackend.cleanupRegistered) {
      return;
    }
    ViceBackend.cleanupRegistered = true;
    const cleanupSync = stopManagedViceProcessesSync;
    process.once("exit", cleanupSync);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.once(signal, () => {
        // When the MCP server installed its shutdown handler, it performs the
        // async cleanup, calls stopManagedViceProcessesSync and exits itself;
        // exactly one handler per signal may call process.exit.
        if (signalDelegate) {
          return;
        }
        cleanupSync();
        process.exit(signal === "SIGINT" ? 130 : 143);
      });
    }
  }

  /** Runs `fn` after every earlier monitor operation has finished; operations never overlap. */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.monitorQueue;
    let releaseQueue: () => void = () => {};
    this.monitorQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    await previous;
    this.operation += 1;
    try {
      return await fn();
    } finally {
      releaseQueue();
    }
  }

  // ---------------------------------------------------------------- monitor session

  /** Registers the callback run when an explicit pause ends for any reason other than `resume`. */
  setPauseClearedListener(listener: (() => void) | undefined): void {
    this.pauseClearedListener = listener;
  }

  /** Snapshot of the monitor session, for diagnostics and tests. */
  sessionInfo(): ViceSessionInfo {
    const s = this.session;
    if (!s) return { open: false, cpu: "running", explicitPause: false, debugStop: false, stoppingCheckpoints: 0 };
    return { open: true, cpu: s.cpu, explicitPause: s.explicitPause, debugStop: s.debugStop, stoppingCheckpoints: s.stopping.size };
  }

  /** True while the session holds the CPU stopped (explicit pause or debugger stop). */
  isCpuStopped(): boolean {
    const s = this.liveSession();
    return s !== null && s.cpu === "stopped";
  }

  /** True while a pause, a debugger stop or a stop-on-hit checkpoint is held, which withExclusiveMonitor refuses. */
  debugSessionOpen(): boolean {
    const s = this.liveSession();
    return s !== null && this.sessionNeeded(s);
  }

  private sessionNeeded(s: ViceSession): boolean {
    return s.cpu === "stopped" || s.explicitPause || s.debugStop || s.stopping.size > 0;
  }

  /** The session when its connection is still usable. A dead one is dropped and recorded as lost. */
  private liveSession(): ViceSession | null {
    const s = this.session;
    if (!s) return null;
    if (s.lost === null && !s.client.isOpen) this.markLost(s, "the monitor connection closed");
    return this.session;
  }

  private markLost(s: ViceSession, reason: string): void {
    if (s.lost !== null) return;
    s.lost = reason;
    if (this.session === s) this.session = null;
    try { s.client.close(); } catch { /* already closed */ }
    const held: string[] = [];
    if (s.explicitPause) held.push("an explicit pause");
    if (s.debugStop) held.push("a debugger stop");
    if (s.stopping.size > 0) held.push(`${s.stopping.size} stop-on-hit checkpoint${s.stopping.size === 1 ? "" : "s"}`);
    const handle = this.manageProcess ? ViceBackend.supervisors.get(this.supervisorKey()) : undefined;
    const exited = this.manageProcess && (handle
      ? handle.process.exitCode !== null || handle.process.signalCode !== null
      : !this.externalVerified);
    this.recoverStopping = !exited && (this.recoverStopping || s.checkpointMutationPending || s.stopping.size > 0);
    this.lostNotice = `The VICE debug session was lost (${reason}).`
      + (held.length > 0 ? ` It held ${held.join(", ")}.` : "")
      + " The CPU state is unknown: it may be running or stopped, and checkpoints may still exist."
      + (exited
        ? " VICE has exited; the next call starts a new instance, which resets the machine and removes all checkpoints."
        : " The next call uses a fresh monitor connection.");
    for (const wake of [...s.waiters]) wake();
    if (s.explicitPause) this.pauseClearedListener?.();
  }

  /**
   * The error to report when the connection broke during a call. When nothing listens on the port any more, VICE has
   * ended with everything it held, and the error says so instead of only naming the socket. The next call reports the
   * restart once, so the notice of the lost session is not needed as well.
   */
  private async explainBreak(client: ViceClient, error: unknown): Promise<unknown> {
    const reason = error instanceof Error ? error.message : String(error);
    if (client.isOpen || !/ECONNRESET|EPIPE|connection closed|not connected/i.test(reason) || await this.portAnswers()) return error;
    this.lostNotice = null;
    this.externalVerified = false;
    this.noteRestart("VICE had ended during an earlier call.");
    return new ViceSessionLostError(`VICE has ended during this call (${reason}). Its memory, the loaded program, attached disk images and checkpoints are gone.`
      + (this.manageProcess ? " The next call starts a new, empty machine." : ""));
  }

  /** Whether something still listens on the monitor port. A process that is ending gets a moment to close it. */
  private async portAnswers(): Promise<boolean> {
    await delay(50);
    const probe = new ViceClient();
    try {
      await probe.connect(this.port, this.host, { connectTimeoutMs: 1_000 });
      return true;
    } catch {
      return false;
    } finally {
      probe.close();
    }
  }

  /** The emulator this server started has ended on its own: an end the server causes removes its entry. */
  private emulatorDied(): boolean {
    if (!this.manageProcess) return false;
    const key = this.supervisorKey();
    return ViceBackend.supervisors.has(key) && !ViceBackend.supervisorStops.has(key) && !this.runningSupervisor();
  }

  /**
   * For a call that starts its own program and so goes on after the emulator ended: the sentence to tell the caller,
   * once. Without it the next operation fails with the restart notice.
   */
  async takeRestartNotice(): Promise<string | undefined> {
    return this.exclusive(async () => {
      this.liveSession();
      if (this.emulatorDied()) {
        const handle = ViceBackend.supervisors.get(this.supervisorKey())!;
        await ViceBackend.stopSupervisor(this.supervisorKey(), handle, 0);
        this.noteRestart("The VICE process had exited.");
      }
      if (!this.restartNotice) return undefined;
      this.restartNotice = null;
      return "VICE had ended and was started again: RAM, disks, checkpoints, a pause and labels from before are gone.";
    });
  }

  private takeLostNotice(): string | null {
    // The restart notice of the next connection says it, once.
    if (this.emulatorDied()) this.lostNotice = null;
    const notice = this.lostNotice;
    this.lostNotice = null;
    return notice;
  }

  private static withWarning(result: RunResult, warning: string | null): RunResult {
    if (!warning) return result;
    const existing = result.details && typeof result.details === "object" && !Array.isArray(result.details)
      ? (result.details as Record<string, unknown>).warning
      : undefined;
    if (typeof existing === "string" && existing) warning = `${warning} ${existing}`;
    const details = result.details && typeof result.details === "object" && !Array.isArray(result.details)
      ? { ...(result.details as Record<string, unknown>), warning }
      : result.details === undefined ? { warning } : { result: result.details, warning };
    return { ...result, details };
  }

  private wakeWaiters(s: ViceSession): void {
    for (const wake of [...s.waiters]) wake();
  }

  /** The CPU that VICE steps: the one whose checkpoint stopped last (`default_memspace` in monitor.c). It outlives the session. */
  private steppedMemspace: ViceMemspace = 0;

  private enterDebugStop(s: ViceSession): void {
    s.cpu = "stopped";
    s.debugStop = true;
    s.stopEvents += 1;
    this.wakeWaiters(s);
  }

  /** Tracks the CPU state from VICE's unsolicited events (checkpoint hits and stopped events). */
  private onSessionEvent(s: ViceSession, type: number, frame: Buffer): void {
    if (this.session !== s) return;
    if (type === 0x11) {
      try {
        const { hit, stopOnHit, memspace } = s.client.decodeCheckpoint(frame);
        if (hit && stopOnHit) this.steppedMemspace = memspace;
      } catch { /* The stop event that follows still counts. */ }
    }
    if (s.control) {
      if (type === 0x11) {
        try {
          const checkpoint = s.client.decodeCheckpoint(frame);
          if (checkpoint.hit && checkpoint.stopOnHit) s.control.checkpointIds.push(checkpoint.id);
        } catch { /* The stop event that follows still ends the run. */ }
      } else if (type === 0x63) {
        s.control.resumed = true;
      } else if ((type === 0x62 || type === 0x61) && s.control.resumed) {
        // A stop before the resume is only the monitor being entered for the exit command.
        if (type === 0x62 && frame.length >= 14) s.control.pc = frame.readUInt16LE(12);
        s.control.jammed ||= type === 0x61;
        s.control.onStop?.();
      }
      return;
    }
    if (type === 0x63) {
      s.stopCheckpointIds.clear();
      s.jammed = false;
      if (s.resumedDuringExit !== undefined) s.resumedDuringExit = true;
    } else if (type === 0x11) {
      let checkpoint: ViceCheckpoint;
      try { checkpoint = s.client.decodeCheckpoint(frame); } catch { return; }
      if (!checkpoint.hit || s.ownCheckpoints.has(checkpoint.id)) return;
      if (checkpoint.temporary) s.stopping.delete(checkpoint.id); // VICE deletes a temporary checkpoint when it is hit
      if (checkpoint.stopOnHit) {
        s.stopCheckpointIds.add(checkpoint.id);
        this.enterDebugStop(s);
      }
    } else if (type === 0x62 || type === 0x61) {
      if (type === 0x61) s.jammed = true;
      // Between operations nothing but a checkpoint, a jam or similar stops the CPU, so a stop here is a debugger stop.
      if (type === 0x61 || s.resumedDuringExit || (!s.busy && s.cpu === "running")) this.enterDebugStop(s);
      else this.wakeWaiters(s);
    }
  }

  /** The emulator that this process has started for the address, while it runs. */
  private runningSupervisor(): ViceProcessHandle | undefined {
    const handle = this.manageProcess ? ViceBackend.supervisors.get(this.supervisorKey()) : undefined;
    return handle && handle.process.exitCode === null && handle.process.signalCode === null ? handle : undefined;
  }

  private noteRestart(reason: string): void {
    this.steppedMemspace = 0;
    this.recoverStopping = false;
    this.lostNotice = null;
    clearViceSymbols(); // the labels name places in a program that is gone
    this.restartNotice = `${reason} VICE was started again: the machine was reset, and RAM, loaded programs, attached disk images, checkpoints and a pause are gone. The call was not run; repeat it.`;
  }

  /** Throws the restart notice once. A ping keeps it for the next real operation. */
  private reportRestart(client: ViceClient, report: boolean): void {
    if (!report || !this.restartNotice) return;
    const notice = this.restartNotice;
    this.restartNotice = null;
    client.close();
    throw new ViceSessionLostError(notice);
  }

  /**
   * Connects a client. When the emulator that was in use has gone away, the probe for one is repeated
   * (which starts a managed emulator when allowed) and the connection is tried once more. With `allowLaunch`
   * false (poweroff) a failed connection is only reported: nothing is started.
   */
  private async connectClient(client: ViceClient, report = true, allowLaunch = true): Promise<ViceClient> {
    let connected = client;
    try {
      await client.connect(this.port, this.host);
    } catch (error) {
      const deaf = this.runningSupervisor();
      if ((!this.externalVerified && !(deaf && (error as NodeJS.ErrnoException).code === "ECONNREFUSED")) || this.mockMode) throw error;
      this.externalVerified = false;
      if (!allowLaunch) throw error;
      // The own emulator runs, but nothing listens on the port: another server had started its emulator on it at the same
      // moment, both servers have used that one, and it has ended.
      if (deaf) await ViceBackend.stopSupervisor(this.supervisorKey(), deaf, this.quitExitGraceMs);
      this.noteRestart("The VICE emulator that was in use is gone.");
      await this.ensureProcess();
      connected = new ViceClient();
      await connected.connect(this.port, this.host);
    }
    this.reportRestart(connected, report);
    return connected;
  }

  /** Connects the long-lived session client. The CPU keeps running until the first command. Call only inside `exclusive`. */
  private async openSession(): Promise<ViceSession> {
    if (!this.mockMode) await this.ensureProcess();
    const client = await this.connectClient(new ViceClient());
    const s: ViceSession = {
      client,
      cpu: "running",
      explicitPause: false,
      debugStop: false,
      stopping: new Set<number>(),
      busy: false,
      lost: null,
      stopEvents: 0,
      stopCheckpointIds: new Set(),
      ownCheckpoints: new Set(),
      jammed: false,
      queuedKeyBytes: 0,
      waiters: new Set<() => void>(),
    };
    client.setUnsolicitedHandler((type, frame) => this.onSessionEvent(s, type, frame));
    client.setCloseHandler((error) => this.markLost(s, error ? error.message : "VICE closed the monitor connection"));
    this.session = s;
    if (this.recoverStopping) {
      s.busy = true;
      try {
        await this.recountStopping(s);
        this.recoverStopping = false;
      } catch (error) {
        if (this.session === s) this.markLost(s, "could not recover stopping checkpoints");
        throw error;
      } finally {
        s.busy = false;
      }
    }
    return s;
  }

  /** Closes a session that no reason keeps open. The CPU must be running and no stopping checkpoint may exist. */
  private endSession(s: ViceSession): void {
    if (this.session === s) this.session = null;
    s.client.close();
    this.wakeWaiters(s);
  }

  /**
   * Brings the CPU back to the state the operation found it in: stopped stays stopped
   * (re-entering the monitor if the operation sent exit), running runs again (exit), and a
   * session nothing needs any more is closed.
   */
  private async settle(s: ViceSession): Promise<void> {
    if (s.cpu === "stopped") {
      if (s.client.cpuRunning) await s.client.info();
      return;
    }
    if (!s.client.cpuRunning) await this.exitTrackingStop(s);
    if (!this.sessionNeeded(s)) this.endSession(s);
  }

  private async exitTrackingStop(s: ViceSession): Promise<void> {
    s.resumedDuringExit = false;
    try {
      await s.client.exitMonitor();
    } finally {
      s.resumedDuringExit = undefined;
    }
  }

  /** Re-reads which checkpoints stop the CPU, so the session is never closed while one exists. */
  private async recountStopping(s: ViceSession): Promise<void> {
    const list = await s.client.checkpointList();
    s.stopping = new Set(list.filter((c) => c.stopOnHit).map((c) => c.id));
  }

  /** Runs `fn` on the session client. Call only inside `exclusive`. */
  private async operate<T>(
    s: ViceSession,
    fn: (client: ViceClient) => Promise<T>,
    options?: { recount?: boolean; leaveStopped?: boolean },
  ): Promise<T> {
    s.busy = true;
    s.checkpointMutationPending = options?.recount;
    try {
      const result = await fn(s.client);
      if (options?.recount) await this.recountStopping(s);
      if (options?.leaveStopped) {
        s.cpu = "stopped";
        s.debugStop = true;
      }
      await this.settle(s);
      return result;
    } catch (error) {
      if (this.session === s) {
        if (!s.client.isOpen) this.markLost(s, error instanceof Error ? error.message : String(error));
        else await this.settle(s).catch(() => {});
      }
      throw await this.explainBreak(s.client, error);
    } finally {
      s.checkpointMutationPending = false;
      s.busy = false;
    }
  }

  /** Throws when a session was lost since the last operation; the error is reported once. */
  private throwIfSessionLost(): void {
    const notice = this.takeLostNotice();
    if (notice) throw new ViceSessionLostError(notice);
  }

  private async withClient<T>(
    fn: (client: ViceClient) => Promise<T>,
    options?: { resumeOnClose?: boolean; keepLostNotice?: boolean; noLaunch?: boolean; answerMs?: number },
  ): Promise<T> {
    return this.exclusive(async () => {
      if (options?.answerMs !== undefined) {
        const { answerMs, ...rest } = options;
        return await whenAnswered(answerMs, (answered) => this.withNewClient(async (client) => {
          await client.info();
          answered();
          return await fn(client);
        }, rest));
      }
      const session = this.liveSession();
      if (!options?.keepLostNotice) this.throwIfSessionLost();
      if (session) return await this.operate(session, fn);
      if (this.recoverStopping && options?.noLaunch !== true) return await this.operate(await this.openSession(), fn);
      return await this.withNewClient(fn, options);
    });
  }

  /**
   * Runs `fn` on the session, opening one when there is none, and leaves the CPU stopped
   * (a debugger stop) afterwards. Used by single-stepping.
   */
  async debugStopOperation<T>(fn: (client: ViceClient) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const existing = this.liveSession();
      this.throwIfSessionLost();
      const s = existing ?? await this.openSession();
      return await this.operate(s, fn, { leaveStopped: true });
    });
  }

  /** VICE runs on this machine, so files that it writes can be read here. */
  get runsHere(): boolean {
    return this.manageProcess;
  }

  /**
   * Runs `fn` with control of the CPU, for a trace or a trial run. `fn` sets and deletes its own checkpoints. Afterwards
   * the CPU runs or stays stopped as before, unless `fn` calls `leaveStopped`. A CPU that has moved on from the stop it
   * was found in no longer has that stop's reason.
   */
  async controlCpu<T>(fn: (client: ViceClient, cpu: CpuControl) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const existing = this.liveSession();
      this.throwIfSessionLost();
      const s = existing ?? await this.openSession();
      const wasStopped = s.cpu === "stopped";
      const control: NonNullable<ViceSession["control"]> = { checkpointIds: [], jammed: false, resumed: false };
      let kept: { stop?: ControlledStop } | undefined;
      let saved: string | undefined;
      let disks: TrialDisks | undefined;
      let d81: AttachedD81 | undefined;
      let moved = false;
      let halted = false;
      const run = async (timeoutMs: number): Promise<ControlledStop> => {
        moved = true;
        control.checkpointIds = [];
        control.jammed = false;
        control.resumed = false;
        control.pc = undefined;
        const stopped = new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          control.onStop = () => { clearTimeout(timer); resolve(true); };
        });
        await s.client.exitMonitor();
        const byItself = await stopped;
        control.onStop = undefined;
        // The first command stops a running CPU.
        if (!byItself) await s.client.info();
        // VICE reports a JAM only with the resource JAMAction 0; by default the CPU just stays at the opcode.
        const { pc } = control;
        if (control.checkpointIds.length === 0 && !control.jammed && pc !== undefined && await jamAt(s.client, pc)) {
          await s.client.exitMonitor();
          await delay(1);
          await s.client.info();
          control.jammed ||= control.pc === pc;
        }
        halted ||= control.jammed;
        return { stopped: control.checkpointIds.length > 0 || control.jammed, checkpointIds: [...new Set(control.checkpointIds)], jammed: control.jammed };
      };
      return await this.operate(s, async (client) => {
        s.control = control;
        try {
          return await this.quickly(client, () => client.withCiaTimers("skip", () => fn(client, {
            run, wasStopped, leaveStopped: (stop) => { kept = stop ? { stop } : {}; },
            save: async () => {
              disks = await this.readTrialDisks(client, wasStopped ? undefined : run);
              d81 = this.d81 && { ...this.d81 };
              saved = await fs.promises.mkdtemp(path.join(tmpdir(), "c64bridge-machine-"));
              await this.saveSnapshot(client, path.join(saved, "machine.vsf"));
              await repairSnapshotFile(path.join(saved, "machine.vsf"));
            },
            wake: async () => {
              if (!await readJam(client, await cachedRegisterMetadata(client, 0))) return false;
              const directory = await fs.promises.mkdtemp(path.join(tmpdir(), "c64bridge-jam-"));
              try {
                const file = path.join(directory, "machine.vsf");
                await this.saveSnapshot(client, file);
                await repairSnapshotFile(file);
                await this.loadSnapshot(client, file, { afterJam: true, savedJustNow: true });
                return true;
              } finally {
                await fs.promises.rm(directory, { recursive: true, force: true });
              }
            },
            restore: async () => {
              if (!saved || !disks) return undefined;
              if (!client.isOpen) {
                await disks.undoWithoutVice();
                return undefined;
              }
              const outcome = await disks.undo(client, await this.settleAttachedImage(client, true));
              if (outcome.undone) this.d81 = d81;
              await this.loadSnapshot(client, path.join(saved, "machine.vsf"), { afterJam: halted, savedJustNow: true });
              moved = false;
              return outcome;
            },
          })));
        } finally {
          s.control = undefined;
          if (saved) await fs.promises.rm(saved, { recursive: true, force: true });
          if (moved) {
            s.stopCheckpointIds.clear();
            s.jammed = false;
          }
          if (kept && s.client.isOpen) {
            s.stopCheckpointIds.clear();
            for (const id of kept.stop?.checkpointIds ?? []) s.stopCheckpointIds.add(id);
            s.jammed = kept.stop?.jammed ?? false;
            this.enterDebugStop(s);
          }
        }
      }, { recount: true });
    });
  }

  /**
   * Runs a checkpoint operation on the session, opening one when there is none, then
   * re-reads which checkpoints stop the CPU. The session stays open while one exists, so the
   * connection is never closed with a stopping checkpoint set.
   */
  async checkpointOperation<T>(fn: (client: ViceClient) => Promise<T>, options?: { temporary?: boolean }): Promise<T> {
    return this.exclusive(async () => {
      const existing = this.liveSession();
      this.throwIfSessionLost();
      if (options?.temporary && existing?.cpu === "stopped") {
        throw new Error("A VICE temporary checkpoint would resume the stopped CPU. Create a regular checkpoint and delete it after the hit.");
      }
      const s = existing ?? await this.openSession();
      return await this.operate(s, fn, { recount: true });
    });
  }

  /**
   * Waits until the tracked CPU state is stopped, for at most `timeoutMs`. With no session
   * nothing can stop the CPU by itself, so it returns at once with `session: false`.
   */
  async waitForStop(timeoutMs: number, signal?: AbortSignal): Promise<ViceStopState> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      signal?.throwIfAborted();
      const s = this.liveSession();
      // A wait depends on the machine as it was, so the end of the emulator is not the same as no session.
      if (!s && this.emulatorDied()) await this.withClient(async () => {});
      if (!s) return { session: false, stopped: false };
      if (s.cpu === "stopped") {
        return {
          session: true,
          stopped: true,
          ...(s.stopCheckpointIds.size ? { checkpointIds: [...s.stopCheckpointIds] } : {}),
          ...(s.jammed ? { jammed: true } : {}),
          ...(this.steppedMemspace ? { memspace: this.steppedMemspace } : {}),
        };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { session: true, stopped: false, ...(this.steppedMemspace ? { memspace: this.steppedMemspace } : {}) };
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          s.waiters.delete(wake);
          signal?.removeEventListener("abort", abort);
        };
        const wake = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException("The wait was aborted", "AbortError")); };
        const timer = setTimeout(wake, remaining);
        s.waiters.add(wake);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
  }

  private async withNewClient<T>(fn: (client: ViceClient) => Promise<T>, options?: { resumeOnClose?: boolean; noLaunch?: boolean; keepLostNotice?: boolean }): Promise<T> {
    if (!this.mockMode && options?.noLaunch !== true) await this.ensureProcess();
    if (this.debugEnabled) console.error("[vice-backend] connecting to VICE monitor", { host: this.host, port: this.port });
    const launch = options?.noLaunch !== true;
    const client = await this.connectClient(new ViceClient(), launch && options?.keepLostNotice !== true, launch);
    try {
      if (this.debugEnabled) console.error("[vice-backend] connected to VICE monitor");
      return await fn(client);
    } catch (error) {
      throw launch ? await this.explainBreak(client, error) : error;
    } finally {
      if (options?.resumeOnClose !== false) {
        await resumeViceMonitor(client);
      }
      if (this.debugEnabled) console.error("[vice-backend] closing VICE monitor connection");
      client.close();
    }
  }

  async withMonitor<T>(fn: (client: ViceClient) => Promise<T>): Promise<T> {
    return this.withClient(fn);
  }

  /**
   * Runs `fn` on a monitor connection of its own inside the operation queue, so no other monitor
   * command interleaves while it runs (c64_test run_scenario). Refused while a debug session holds a
   * pause, a debugger stop or stop-on-hit checkpoints, which would stop the CPU outside `fn`'s control.
   * `bootToBasic` resets the machine and waits for READY with the CPU left stopped; `loadSnapshot` is the method below.
   */
  async withExclusiveMonitor<T>(
    fn: (client: ViceClient, tools: ExclusiveMonitorTools) => Promise<T>,
  ): Promise<T> {
    return this.exclusive(async () => {
      const existing = this.liveSession();
      this.throwIfSessionLost();
      if (!existing && this.recoverStopping) await this.settle(await this.openSession());
      const session = this.liveSession();
      if (session && this.sessionNeeded(session)) {
        throw new Error("A VICE debug session is open (a pause, a debugger stop or stop-on-hit checkpoints). Resume and delete the checkpoints first (c64_debug continue_execution, delete_checkpoint).");
      }
      if (session) this.endSession(session);
      return await this.withNewClient((client) => fn(client, {
        loadSnapshot: (file) => this.loadSnapshot(client, file),
        bootToBasic: async (options = {}) => {
          await this.settleAttachedImage(client);
          await this.detachCartridge(client);
          return this.quickly(client, () => resetAndWaitForBasic(client, { timeoutMs: 20_000, firstCheckMs: this.bootFirstCheckMs(), ...(options.shortBoot ? { shortBoot: true } : {}), ...(options.cleanMemory ? { cleanMemory: true } : {}) }));
        },
      }));
    });
  }

  /**
   * Starts a second emulator with the settings of this one, in warp mode and without a window, and stops it after `fn`.
   * Two runs that do not depend on each other then take the time of one.
   */
  async withSecondEmulator<T>(options: { readonly args?: readonly string[]; readonly changesDisks?: boolean }, fn: (client: ViceClient, tools: ExclusiveMonitorTools) => Promise<T>): Promise<T> {
    if (!this.manageProcess) throw new Error("A second VICE can only be started where this server starts VICE itself.");
    const second = new ViceBackend({});
    const textPort = options.changesDisks ? await freeLocalPort() : undefined;
    Object.assign(second, {
      exe: this.exe, binaryProblem: this.binaryProblem, directory: this.directory, host: DEFAULT_VICE_HOST, port: await freeLocalPort(),
      warp: true, visible: false, extraArgs: [...this.extraArgs, ...options.args ?? [], ...(textPort === undefined ? [] : ["-remotemonitor", "-remotemonitoraddress", `ip4://${DEFAULT_VICE_HOST}:${textPort}`])],
    });
    try {
      return await second.withExclusiveMonitor(async (client, tools) => {
        if (textPort === undefined) return await fn(client, tools);
        const text = await TextMonitor.connect(textPort, () => client.info());
        try {
          return await fn(client, { ...tools, attachDisk: (file) => text.attach(file) });
        } finally {
          text.close();
        }
      });
    } finally {
      ViceBackend.instances.delete(second);
      const handle = ViceBackend.supervisors.get(second.supervisorKey());
      // Its disks are copies of its own, which the caller has taken out.
      if (handle) await ViceBackend.stopSupervisor(second.supervisorKey(), handle, 0);
    }
  }

  async ping(): Promise<boolean> {
    const attempts = 8;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        // A lost session is reported by the next real operation, not swallowed by the retries here.
        await this.withClient(async (client) => {
          await client.info();
        }, { keepLostNotice: true });
        return true;
      } catch (error) {
        if (this.debugEnabled) {
          console.error(`[vice-backend] ping failed (attempt ${attempt}/${attempts})`, error);
        }
        // A monitor that accepted the connection but did not answer, or whose port something else holds, will not
        // answer a repeat either: retrying it eight times took about 85 s.
        if (error instanceof Error && /timed out|already in use/i.test(error.message)) break;
        if (attempt < attempts) {
          await delay(Math.min(1_000, 200 * attempt));
        }
      }
    }
    return false;
  }

  /**
   * Reset, wait for a usable BASIC prompt, and load PRG bytes into memory.
   * `finish` decides what happens next: a genuine BASIC PRG needs its
   * pointers set and RUN typed, but machine code must never receive either
   * — RUN would misinterpret raw opcodes as tokenized BASIC text, and
   * rewriting TXTTAB/VARTAB/ARYTAB/STREND corrupts the BASIC workspace for
   * an origin that isn't BASIC program text at all.
   */
  private async loadPrgAndFinish(
    buffer: Buffer,
    finish: (client: ViceClient, loadAddress: number, programEnd: number) => Promise<void>,
  ): Promise<void> {
    if (buffer.length < 2) throw new Error("PRG data too short");
    const loadAddress = buffer.readUInt16LE(0);
    const body = buffer.subarray(2);
    if (loadAddress + body.length > 0x10000) {
      throw new Error(`PRG loads at ${formatViceAddress(loadAddress)} and is ${body.length} bytes long, which runs past $FFFF.`);
    }
    await this.withClient(async (client) => {
      // The KERNAL starts a program with the cartridge signature at $8004 on every reset, also when it lies in RAM.
      // An Ultimate loads through its own cartridge and is not affected by it.
      await this.detachCartridge(client); // first, or its ROM hides the RAM that is checked here
      const signature = await client.memGet(0x8004, 0x8008);
      if (signature.equals(CARTRIDGE_SIGNATURE)) await client.memSet(0x8004, Buffer.alloc(1));
      this.endStopForRestart();
      const readiness = await this.resetToBasicPrompt(client, resetTimeoutMs());
      if (readiness.stopped) {
        // A checkpoint stopped the CPU during the boot. Leave it there: no load, no RUN, no exit.
        throw new Error(`${await this.stoppingCheckpointText(client)} stopped the CPU during the reset; the program was not loaded. `
          + `Delete or disable it (c64_debug delete_checkpoint or toggle_checkpoint, id ${[...this.session?.stopCheckpointIds ?? []].join(", ") || "from list_checkpoints"}), run the program, then set it again.`);
      }
      if (!readiness.promptOk) {
        try { await client.exitMonitor(); } catch {}
        throw new Error("The reset before the load did not reach the BASIC prompt, so the program was not loaded or started. Use c64_system power_cycle, which also clears RAM, and start it again. A computer under heavy load can also be the reason.");
      }
      if (body.length > 0) await loadIntoViceRam(client, loadAddress, body);
      await finish(client, loadAddress, loadAddress + body.length);
      await client.exitMonitor();
    });
  }

  /** "Checkpoint 1 (store $0400)" for the checkpoint that holds the CPU. */
  private async stoppingCheckpointText(client: ViceClient): Promise<string> {
    const [id] = this.session?.stopCheckpointIds ?? [];
    if (id === undefined) return "A checkpoint";
    const { start, operations } = await client.checkpointGet(id);
    const kinds = [operations.execute && "exec", operations.load && "load", operations.store && "store"].filter(Boolean).join("/");
    return `Checkpoint ${id} (${kinds} ${formatViceAddress(start)})`;
  }

  /**
   * BASIC's program pointers: $2B/$2C TXTTAB start of BASIC text ($0801), $2D/$2E VARTAB start of variables,
   * $2F/$30 ARYTAB start of arrays, $31/$32 STREND end of arrays + 1 (Mapping the Commodore 64, zero page).
   * After a LOAD in direct mode the BASIC ROM stores the end address + 1 in VARTAB ($E1A7) and CLR copies
   * VARTAB into ARYTAB and STREND ($A66B-$A675); these bytes leave the pointers as that LOAD does.
   */
  private static basicPointerBytes(programEnd: number): Buffer {
    const ptrs = Buffer.alloc(6);
    ptrs.writeUInt16LE(programEnd, 0);
    ptrs.writeUInt16LE(programEnd, 2);
    ptrs.writeUInt16LE(programEnd, 4);
    return ptrs;
  }

  private async injectPrg(buffer: Buffer): Promise<RunResult> {
    let started = "RUN";
    let loadAddress = 0;
    const problem = buffer.length > 2 ? sysEntryProblem(buffer.readUInt16LE(0)) : undefined;
    if (problem) throw new Error(problem);
    await this.loadPrgAndFinish(buffer, async (client, address, programEnd) => {
      loadAddress = address;
      if (address === BASIC_START) {
        const txttab = Buffer.alloc(2);
        txttab.writeUInt16LE(BASIC_START, 0);
        await client.memSet(0x002b, Buffer.concat([txttab, ViceBackend.basicPointerBytes(programEnd)]));
        await this.typeKeys(client, Buffer.from("RUN\r", "ascii"));
      } else {
        // Not a BASIC program: BASIC's pointers stay as they are and the code is entered with SYS.
        started = `SYS ${address}`;
        await this.typeKeys(client, Buffer.from(`SYS${address}\r`, "ascii"));
      }
    });
    return { success: true, details: { loadAddress: formatViceAddress(loadAddress), started, reset: true } };
  }

  async runPrg(prg: Uint8Array | Buffer): Promise<RunResult> {
    const buffer = Buffer.isBuffer(prg) ? prg : Buffer.from(prg);
    return await this.injectPrg(buffer);
  }

  /** Load PRG bytes without starting them — the caller decides how to enter
   * the code (e.g. a subsequent typed `SYS <entry>` for machine code). The machine is reset first. */
  async loadPrg(prg: Uint8Array | Buffer): Promise<RunResult> {
    const buffer = Buffer.isBuffer(prg) ? prg : Buffer.from(prg);
    let loadAddress = 0;
    let programEnd = 0;
    await this.loadPrgAndFinish(buffer, async (client, address, end) => {
      loadAddress = address;
      programEnd = end;
      // A program at the BASIC start must be listable and runnable: VARTAB, ARYTAB and STREND move behind it.
      if (address === BASIC_START && end > address) await client.memSet(0x002d, ViceBackend.basicPointerBytes(end));
    });
    return {
      success: true,
      details: {
        reset: true,
        loadAddress: formatViceAddress(loadAddress),
        endAddress: formatViceAddress(programEnd),
        basicPointersSet: loadAddress === BASIC_START,
      },
    };
  }

  async loadPrgFile(prgPath: string): Promise<RunResult> {
    const data = await readPrgFile(prgPath, "$.path");
    return this.loadPrg(data);
  }

  async runPrgFile(prgPath: string): Promise<RunResult> {
    const data = await readPrgFile(prgPath, "$.path");
    return await this.injectPrg(data);
  }

  async runCrtFile(crtPath: string): Promise<RunResult> {
    return this.runCrt(await readHostFile(crtPath));
  }

  /** Attaches the cartridge and starts it with a power cycle. It stays attached until the next program start, disk mount or reset. */
  async runCrt(crt: Uint8Array | Buffer): Promise<RunResult> {
    if (!this.sharesFileSystem()) throw unsupported("runCrt with VICE on another computer; VICE reads the cartridge image from its own file system");
    const cartridge = await this.withClient(async (client) => {
      this.syncTrackedState();
      await this.settleAttachedImage(client); // the power cycle moves the drive head, which writes a pending track
      const attached = await this.cartridge.attach(client, crt);
      this.endStopForRestart();
      await client.exitMonitor();
      return attached;
    });
    return { success: true, details: { ...cartridge, reset: true } };
  }
  async sidplayFile(_p: string): Promise<RunResult> { throw unsupported("sidplayFile"); }
  async sidplayAttachment(_sid: Uint8Array | Buffer): Promise<RunResult> { throw unsupported("sidplayAttachment"); }

  async readMemory(address: number, length: number): Promise<Uint8Array> {
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      throw new Error("Address must be within 0x0000-0xFFFF");
    }
    if (!Number.isInteger(length) || length <= 0) {
      throw new Error("Length must be positive");
    }
    const end = Math.min(0xffff, address + length - 1);
    return await this.withClient(async (client) => {
      const buf = await client.withCiaTimers(this.isCpuStopped() ? "together" : "apart", () => client.memGet(address, end));
      return buf.subarray(0, Math.min(buf.length, length));
    });
  }

  async readMemoryView(view: MemoryView, address: number, length: number): Promise<Uint8Array> {
    return await this.withClient(async (client) => {
      const buf = await client.withCiaTimers(this.isCpuStopped() ? "together" : "apart", () => readViceBank(client, view, address, Math.min(0xffff, address + length - 1)));
      return Uint8Array.from(buf.subarray(0, length));
    });
  }

  /**
   * Feeds PETSCII bytes with one keyboard-feed command per 255 bytes on one monitor connection.
   * VICE moves them into the KERNAL buffer as it empties, so the 10-byte buffer limit is VICE's
   * to respect. Afterwards the CPU runs and $00C6 is polled with growing gaps until the buffer
   * has been empty on two reads about one frame apart (VICE's own queue is not visible, and it
   * refills the buffer on a timer). With the CPU stopped by a pause or debugger stop nothing can
   * be consumed, so the bytes stay queued and the CPU stays stopped.
   * With `entry` the wait also ends when the CPU has executed that address: the program that the keys start may use
   * $00C6 for its own data.
   */
  async feedKeyboard(bytes: Uint8Array, options?: KeyboardFeedOptions): Promise<KeyboardFeedResult> {
    // The monitor halts the CPU while all feed chunks are sent, even for a
    // running machine. No new bytes can drain until the whole feed completes.
    const queuedBytes = bytes.reduce((count, byte) => count + (byte === 0 ? 0 : 1), 0);
    if (queuedBytes > VICE_KEYBOARD_QUEUE_LIMIT) {
      throw new Error(`VICE keyboard feed of ${queuedBytes} byte(s) exceeds the ${VICE_KEYBOARD_QUEUE_LIMIT} byte queue limit.`);
    }
    const timeoutMs = Math.max(50, options?.drainTimeoutMs ?? Math.max(2_000, queuedBytes * 150));
    return await this.withClient(async (client) => {
      // VICE drops a whole feed silently when more than 16384 bytes are pending (kbdbuf.c); while the CPU is
      // stopped nothing is consumed, so the total queued across feeds is what counts.
      const stoppedSession = this.isCpuStopped() ? this.liveSession() : null;
      if (stoppedSession) {
        if (stoppedSession.queuedKeyBytes + queuedBytes > VICE_KEYBOARD_QUEUE_LIMIT) {
          throw new Error(`VICE keyboard queue limit: ${stoppedSession.queuedKeyBytes} byte(s) are already queued while the CPU is stopped and ${queuedBytes} more would exceed ${VICE_KEYBOARD_QUEUE_LIMIT}. Resume the CPU first.`);
        }
      }
      // The keys for a stopped machine wait in VICE.
      const delivered = this.isCpuStopped() ? await client.keyboardFeedBytes(bytes) : await this.typeKeys(client, bytes);
      if (delivered === undefined) {
        const stoppedAt = await readProgramCounter(client);
        return { delivered: 0, status: "stopped", pending: 0, ...(stoppedAt === undefined ? {} : { stoppedAt }) };
      }
      if (delivered === 0) return { delivered, status: "drained", pending: 0 };
      if (this.isCpuStopped()) {
        const queuedSession = this.liveSession();
        if (queuedSession) queuedSession.queuedKeyBytes += delivered;
        return { delivered, status: "queued", pending: queuedSession?.queuedKeyBytes ?? delivered };
      }
      const entry = options?.entry === undefined ? undefined
        // Temporary: VICE deletes it at the first hit, so a program that passes its entry often is not slowed down.
        : (await client.checkpointCreate({ start: options.entry, stopOnHit: false, temporary: true, operations: { execute: true } })).id;
      try {
        return await this.waitForTypedKeys(client, delivered, timeoutMs, entry, options?.signal);
      } finally {
        if (entry !== undefined) await client.checkpointDelete(entry).catch(() => undefined);
      }
    });
  }

  /**
   * Hands keys to the machine and returns their number; the CPU stays stopped. VICE writes keys into the KERNAL's buffer only
   * when its clock has reached the usual end of a boot (kbdbuf.c, `kernal_init_cycles`). After the short boot that would be a
   * long wait at the prompt, so the keys are written here in the same way. More than the buffer holds waits for the clock;
   * undefined then means that a checkpoint has stopped the CPU before, and nothing was typed.
   */
  private async typeKeys(client: ViceClient, bytes: Uint8Array): Promise<number | undefined> {
    const keys = Buffer.from(bytes.filter((byte) => byte !== 0));
    // A VICE that does not tell its clock has done the whole boot.
    const clock = async () => Number(await client.cpuHistoryGet(1).then((entries) => entries[entries.length - 1]?.cycle, () => undefined) ?? KEYS_FROM_CYCLE);
    if (await clock() < KEYS_FROM_CYCLE) {
      const waiting = (await client.memGet(KEY_COUNT, KEY_COUNT))[0]!;
      if (waiting + keys.length <= KEY_BUFFER_SIZE) {
        await client.memSet(KEY_BUFFER + waiting, keys);
        await client.memSet(KEY_COUNT, Buffer.of(waiting + keys.length));
        return keys.length;
      }
      do {
        await client.exitMonitor();
        if (await client.stopWithin(20)) return undefined;
      } while (await clock() < KEYS_FROM_CYCLE);
    }
    return await client.keyboardFeedBytes(keys);
  }

  private async waitForTypedKeys(client: ViceClient, delivered: number, timeoutMs: number, entry?: number, signal?: AbortSignal): Promise<KeyboardFeedResult> {
    const start = Date.now();
    const session = this.session;
    const stopsBefore = session?.stopEvents ?? 0;
    const hit = () => session !== null && session.stopEvents !== stopsBefore;
    const stoppedResult = async (pending: number): Promise<KeyboardFeedResult> => {
      const stoppedAt = await readProgramCounter(client);
      return { delivered, status: "stopped", pending, ...(stoppedAt === undefined ? {} : { stoppedAt }) };
    };
    let gap = 30;
    let emptyReads = 0;
    let pending = delivered;
    let lastPending = -1;
    let lastChange = Date.now();
    for (;;) {
      signal?.throwIfAborted();
      await client.exitMonitor();
      // An entry that is passed ends the wait at once.
      const passed = entry === undefined ? await delay(gap).then(() => false) : await client.hitWithin(entry, gap);
      signal?.throwIfAborted();
      // A checkpoint hit stopped the CPU while it ran: never resume it again.
      if (!client.cpuRunning || hit()) return await stoppedResult(pending);
      pending = (await client.memGet(0x00c6, 0x00c6))[0] ?? 0;
      if (hit()) return await stoppedResult(pending);
      if (entry !== undefined && (passed || !(await client.checkpointList()).some(({ id }) => id === entry))) return { delivered, status: "drained", pending: 0 };
      emptyReads = pending === 0 ? emptyReads + 1 : 0;
      if (emptyReads >= 2) return { delivered, status: "drained", pending: 0 };
      if (pending !== lastPending) { lastPending = pending; lastChange = Date.now(); }
      // A program that does not read the keyboard leaves $00C6 as it is: waiting longer only holds the monitor.
      if (Date.now() - lastChange >= KEYBOARD_STALL_MS) return { delivered, status: "timeout", pending };
      if (Date.now() - start >= timeoutMs) return { delivered, status: "timeout", pending };
      gap = Math.min(150, Math.ceil(gap * 1.5));
    }
  }

  /**
   * What the VIC-II shows, on one monitor connection (one CPU stop): $D011, $D018 and $DD00 from the io bank, and the screen
   * from the ram bank. The CPU's view would return ROM for a screen below $A000 or $E000, and RAM for the registers while
   * $01 banks I/O out. The registers are read alone: a block between them contains the timers of CIA 1, whose read
   * disturbs a running disk transfer (see vice/ciaRead.ts).
   */
  async readScreenState(): Promise<ScreenState> {
    return await this.withClient(async (client) => {
      let d018: number | undefined;
      let dd00: number | undefined;
      let d011: number | undefined;
      try {
        const vic = await readViceBank(client, "io", 0xd011, 0xd018);
        d011 = vic[0];
        d018 = vic[7];
        dd00 = (await readViceBank(client, "io", 0xdd00, 0xdd00))[0];
      } catch {
        // Keep the defaults when the VIC registers cannot be read.
      }
      const layout = screenLayoutFromRegisters(d018, dd00);
      const end = Math.min(0xffff, layout.baseAddress + 0x03e8 - 1);
      const bytes = await readViceBank(client, "ram", layout.baseAddress, end);
      return { ...layout, bytes: Uint8Array.from(bytes), ...(d011 !== undefined ? { d011 } : {}) };
    });
  }

  async writeMemory(address: number, bytes: Uint8Array): Promise<void> {
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      throw new Error("Address must be within 0x0000-0xFFFF");
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new Error("Bytes must be a non-empty Uint8Array");
    }
    await this.withClient(async (client) => {
      await client.memSet(address, Buffer.from(bytes));
    });
  }

  async writeMemoryBlocks(blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>): Promise<void> {
    const mergedBlocks = coalesceMemoryWriteBlocks(blocks);
    await this.withClient(async (client) => {
      for (const { address, bytes } of mergedBlocks) {
        await client.memSet(address, Buffer.from(bytes));
      }
    });
  }

  async reset(): Promise<RunResult> {
    let readiness: { pointersOk: boolean; promptOk: boolean; stopped?: boolean } | undefined;
    // Overridable only for deterministic tests of the readiness-failure path;
    // production always uses the default.
    const resetReadinessTimeoutMs = resetTimeoutMs();
    let stoppedAt: number | undefined;
    const warning = await this.endSessionBeforeRestart((client) => client.reset(), { keepCheckpoints: true });
    await this.withClient(async (client) => {
      readiness = await this.resetToBasicPrompt(client, resetReadinessTimeoutMs);
      if (readiness.stopped) {
        stoppedAt = await readProgramCounter(client);
        return; // a checkpoint stopped the CPU; leave it stopped
      }
      try { await client.exitMonitor(); } catch {}
      if (this.debugEnabled) console.error("[vice-backend] BASIC readiness result", readiness);
    });
    if (readiness?.stopped) {
      return ViceBackend.withWarning({
        success: false,
        details: { readiness, stopped: true, ...(stoppedAt === undefined ? {} : { pc: stoppedAt }), message: "A checkpoint stopped the CPU during the reset. The CPU stays stopped; resume to continue." },
      }, warning);
    }
    const ready = Boolean(readiness?.pointersOk && readiness?.promptOk);
    return ViceBackend.withWarning(ready
      ? { success: true, details: readiness }
      : { success: false, details: { readiness, message: "VICE reset completed but BASIC READY was not observed. A program in RAM can take over every reset; use power_cycle, which clears RAM." } }, warning);
  }

  async reboot(): Promise<RunResult> { return this.reset(); }

  /**
   * Stops the CPU until `resume` (explicit pause): the session client enters the monitor and
   * stays connected. Other operations run on the same connection and leave the CPU stopped.
   * A reset, reboot, power cycle or power-off ends the pause.
   */
  async pause(): Promise<RunResult> {
    return this.pauseSession(false);
  }

  /**
   * The pause a tool call takes for its own reads. When a debugger stop holds the CPU at the
   * time the pause is acquired (including one that arrived while the call waited in the monitor
   * queue), nothing is paused and `details.debugStop` is true: the caller must not resume on
   * release, because that would run the CPU past the breakpoint.
   */
  async pauseOwned(): Promise<RunResult> {
    return this.pauseSession(true);
  }

  private async pauseSession(owned: boolean): Promise<RunResult> {
    return this.exclusive(async () => {
      let s = this.liveSession();
      const warning = this.takeLostNotice();
      if (s?.explicitPause) return ViceBackend.withWarning({ success: true, details: { alreadyPaused: true } }, warning);
      if (owned && s?.debugStop) return ViceBackend.withWarning({ success: true, details: { alreadyPaused: true, debugStop: true } }, warning);
      if (!s) s = await this.openSession();
      const session = s;
      session.busy = true;
      try {
        if (session.cpu === "running" || session.client.cpuRunning) await session.client.info(); // any command enters the monitor, which stops the CPU
        session.cpu = "stopped";
        session.explicitPause = true;
      } catch (error) {
        if (this.session === session) {
          if (!session.client.isOpen) this.markLost(session, error instanceof Error ? error.message : String(error));
          else if (!this.sessionNeeded(session)) this.endSession(session);
        }
        throw await this.explainBreak(session.client, error);
      } finally {
        session.busy = false;
      }
      return ViceBackend.withWarning({ success: true, details: { paused: true, mechanism: "monitor connection held open" } }, warning);
    });
  }

  /**
   * Lets the CPU run: clears the explicit pause and any debugger stop. The session stays open
   * while a stopping checkpoint exists, and is closed otherwise.
   */
  private async resumeCpu(): Promise<{ resumed: boolean; warning: string | null; stopped?: boolean }> {
    const existing = this.liveSession();
    const warning = this.takeLostNotice();
    const s = existing ?? (!warning && (this.recoverStopping || this.emulatorDied()) ? await this.openSession() : null);
    if (!s) return { resumed: false, warning };
    const wasStopped = s.cpu === "stopped" || !s.client.cpuRunning;
    const hadExplicitPause = s.explicitPause;
    const stopEvents = s.stopEvents;
    s.busy = true;
    try {
      if (!s.client.cpuRunning) await this.exitTrackingStop(s);
      s.explicitPause = false;
      if (s.stopEvents === stopEvents) { // a checkpoint hit while exiting keeps the debugger stop
        s.cpu = "running";
        s.debugStop = false;
        s.queuedKeyBytes = 0; // the running CPU consumes what was queued
      }
      if (!this.sessionNeeded(s)) this.endSession(s);
    } catch (error) {
      if (this.session === s && !s.client.isOpen) this.markLost(s, error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      s.busy = false;
    }
    if (hadExplicitPause) this.pauseClearedListener?.();
    return { resumed: wasStopped, warning, stopped: s.cpu === "stopped" };
  }

  async resume(): Promise<RunResult> {
    return this.exclusive(async () => {
      const { resumed, warning, stopped } = await this.resumeCpu();
      const details = resumed ? { resumed: true, ...(stopped ? { stopped: true } : {}) } : { resumed: false, reason: "not paused" };
      return ViceBackend.withWarning({ success: true, details }, warning);
    });
  }

  /** `c64_debug continue_execution`: the same as `resume`, including the session rules. */
  async continueExecution(): Promise<RunResult> {
    return this.resume();
  }

  /**
   * Ends the session before an operation that restarts or stops the machine. The stopping
   * checkpoints are deleted first, so closing the connection cannot wedge VICE's monitor.
   * `whileStopped` runs on the held connection after the checkpoints are deleted and before the
   * CPU is let go, and only when the session holds the CPU stopped. A reset sent there takes effect
   * before the CPU runs again, so no instruction of the old program runs between the end of the
   * pause and the reset. Returns the notice of a session that had been lost, if any.
   */
  private async endSessionBeforeRestart(
    whileStopped?: (client: ViceClient) => Promise<void>,
    options?: { keepCheckpoints?: boolean },
  ): Promise<string | null> {
    return await this.exclusive(async () => {
      const s = this.liveSession();
      const warning = this.takeLostNotice();
      if (!s) return warning;
      const hadExplicitPause = s.explicitPause;
      s.busy = true;
      if (options?.keepCheckpoints && s.stopping.size > 0) {
        // A machine reset keeps the monitor's checkpoints (as VICE does), and the connection must stay open
        // while one stops the CPU. Only the pause and the debugger stop end.
        try {
          if (whileStopped && s.cpu === "stopped") {
            try { await whileStopped(s.client); } catch { /* the reset is repeated on the next operation */ }
          }
          try { if (!s.client.cpuRunning) await s.client.exitMonitor(); } catch { /* the next operation reports a dead connection */ }
          s.explicitPause = false;
          s.debugStop = false;
          s.cpu = "running";
          s.queuedKeyBytes = 0;
        } finally {
          s.busy = false;
        }
        if (hadExplicitPause) this.pauseClearedListener?.();
        return warning;
      }
      try {
        for (const id of s.stopping) {
          try { await s.client.checkpointDelete(id); } catch { /* already gone */ }
        }
        s.stopping.clear();
        if (whileStopped && s.cpu === "stopped") {
          try { await whileStopped(s.client); } catch { /* the reset is repeated on the next connection */ }
        }
        try { if (!s.client.cpuRunning) await s.client.exitMonitor(); } catch { /* closing resumes the CPU as well */ }
      } finally {
        s.busy = false;
        if (this.session === s) this.session = null;
        s.client.close();
        this.wakeWaiters(s);
      }
      if (hadExplicitPause) this.pauseClearedListener?.();
      return warning;
    });
  }

  /**
   * Shutdown path: deletes the stopping checkpoints, lets the CPU run and closes the session
   * without waiting for the operation that may hold the monitor queue. The commands go out on
   * the session connection next to the operation's own (requests carry ids, so they do not mix
   * up). The operation then fails with a closed connection, which is acceptable while shutting
   * down. Bounded by `timeoutMs`; the connection is closed even when VICE does not answer in time.
   */
  private async endSessionForShutdown(timeoutMs: number): Promise<void> {
    const s = this.session;
    if (!s || s.lost !== null || !s.client.isOpen) return;
    const client = s.client;
    // No checkpoint may be created after the listing below, or the close would leave it set.
    client.blockCheckpointCreates();
    const cleanup = async (): Promise<void> => {
      const ids = new Set(s.stopping);
      // The operation in flight may have created a checkpoint that was not counted yet.
      const listing = client.checkpointList().then((list) => { for (const c of list) if (c.stopOnHit) ids.add(c.id); }, () => {});
      await Promise.allSettled([...ids].map((id) => client.checkpointDelete(id)));
      await listing;
      const extra = [...ids].filter((id) => !s.stopping.has(id));
      await Promise.allSettled(extra.map((id) => client.checkpointDelete(id)));
      s.stopping.clear();
      try { await client.exitMonitor(); } catch { /* closing resumes the CPU as well */ }
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        cleanup().catch(() => {}),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (this.session === s) this.session = null;
      client.close();
      this.wakeWaiters(s);
    }
  }

  /** Ends every backend's session cleanly; used at server shutdown. Does not wait for operations in flight. */
  static async endAllSessions(timeoutMs = 1_500): Promise<void> {
    await Promise.allSettled([...ViceBackend.instances].map((backend) => backend.endSessionForShutdown(timeoutMs)));
  }
  async poweroff(): Promise<RunResult> {
    const warning = await this.endSessionBeforeRestart();
    return ViceBackend.withWarning(await this.poweroffAfterSession(), warning);
  }

  /**
   * Quits every VICE this server started and lets it exit by itself, so attached disk images are written back
   * (issue #298). Server shutdown calls it after the monitor sessions ended; whatever is still running afterwards is
   * killed by stopManagedViceProcessesSync. A VICE that does not answer a command within `answerMs` hangs and is not
   * waited for: a client may kill the server a few seconds after it has closed the connection.
   */
  static async quitManagedProcesses(exitGraceMs: number, answerMs?: number): Promise<void> {
    await Promise.allSettled([...ViceBackend.instances]
      .filter((backend) => backend.manageProcess && ViceBackend.supervisors.has(backend.supervisorKey()))
      .map((backend) => backend.poweroffAfterSession(exitGraceMs, answerMs)));
  }

  /**
   * Stops a managed VICE once per supervisor key: a second caller (server shutdown during a poweroff, or two backends
   * on one address) shares the stop in flight instead of signalling the emulator while it writes disk data back.
   * Resolves to true when the emulator exited by itself.
   */
  private static stopSupervisor(key: string, handle: ViceProcessHandle, exitGraceMs: number): Promise<boolean> {
    const pending = ViceBackend.supervisorStops.get(key);
    if (pending) return pending;
    const stop = handle.stop({ exitGraceMs })
      .catch(() => false)
      .finally(() => {
        ViceBackend.supervisorStops.delete(key);
        if (ViceBackend.supervisors.get(key) === handle) ViceBackend.supervisors.delete(key);
      });
    ViceBackend.supervisorStops.set(key, stop);
    return stop;
  }

  private async poweroffAfterSession(exitGraceMs = this.quitExitGraceMs, answerMs?: number): Promise<RunResult> {
    const key = this.supervisorKey();
    const managedHandle = this.manageProcess ? ViceBackend.supervisors.get(key) : null;
    try {
      await this.withClient(async (client) => {
        await this.settleAttachedImage(client);
        managedHandle?.expectExit?.();
        try {
          await client.quit();
        } catch {
          // VICE may close the connection before it answers quit; it is exiting either way.
        }
      }, { resumeOnClose: false, noLaunch: true, ...(answerMs === undefined ? {} : { answerMs }) });
      this.externalVerified = false;
      this.restartNotice = null; // the emulator is off on purpose: the next start is not an unnoticed restart
      // After quit, VICE detaches the drives and writes buffered disk data back before it exits (issue #298).
      const forced = managedHandle ? !(await ViceBackend.stopSupervisor(key, managedHandle, exitGraceMs)) : false;
      if (forced) {
        return {
          success: true,
          details: {
            warning: `VICE did not exit within ${exitGraceMs / 1000} s of the quit command and was terminated; writes to an attached disk image may be incomplete.`,
          },
        };
      }
      return { success: true };
    } catch (error) {
      // Nothing listens: VICE is already off. Starting one only to quit it would take seconds and open a window.
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ECONNREFUSED") {
        this.restartNotice = null;
        // A closed monitor port can also mean VICE is exiting after another caller's quit: give it the same time.
        if (managedHandle) await ViceBackend.stopSupervisor(key, managedHandle, exitGraceMs);
        return { success: true, details: { running: false, note: "VICE was not running." } };
      }
      const message = error instanceof Error ? error.message : String(error);
      if (managedHandle && answerMs === undefined) {
        // The monitor does not take the quit command, so the emulator cannot exit by itself. It is this server's own
        // child process, so stop it through its handle; without this only a restart of the server would recover.
        await ViceBackend.stopSupervisor(key, managedHandle, 0);
        this.externalVerified = false;
        this.restartNotice = null;
        return {
          success: true,
          details: { warning: `VICE did not answer on its monitor port (${message}) and was terminated; writes to an attached disk image may be incomplete.` },
        };
      }
      return { success: false, details: error instanceof Error ? { message } : error };
    }
  }
  async powerCycle(): Promise<RunResult> {
    const warning = await this.endSessionBeforeRestart();
    return ViceBackend.withWarning(await this.nuclearReset(), warning);
  }
  async nuclearReset(): Promise<RunResult> {
    if (!this.manageProcess) {
      return {
        success: false,
        details: {
          code: "UNSUPPORTED",
          message: "VICE nuclear reset requires a managed process; unmanaged instances can only be powered off.",
        },
      };
    }
    const poweroffResult = await this.poweroff();
    if (!poweroffResult.success) {
      return poweroffResult;
    }
    const details = poweroffResult.details as { warning?: unknown } | undefined;
    const warning = typeof details?.warning === "string" ? details.warning : null;
    try {
      await this.ensureProcess();
      return warning ? { success: true, details: { warning } } : { success: true };
    } catch (error) {
      const details = error instanceof Error
        ? { message: error.message }
        : error;
      return { success: false, details };
    }
  }

  async menuButton(): Promise<RunResult> { throw unsupported("menuButton"); }
  async readMenuScreen(): Promise<Uint8Array> { throw unsupported("readMenuScreen"); }
  async getInputState(): Promise<MachineInputState> { throw unsupported("getInputState"); }
  async sendInputEvents(_batch: MachineInputBatch): Promise<MachineInputState> { throw unsupported("sendInputEvents"); }
  async debugregRead(): Promise<{ success: boolean; value?: string; details?: unknown }> { throw unsupported("debugregRead"); }
  async debugregWrite(_v: string): Promise<{ success: boolean; value?: string; details?: unknown }> { throw unsupported("debugregWrite"); }
  async version(): Promise<unknown> { return { emulator: "vice", host: this.host, port: this.port }; }

  async info(): Promise<unknown> {
    return await this.withClient(async (client) => {
      await client.info();
      return { emulator: "vice", host: this.host, port: this.port };
    });
  }

  getEndpoint(): { host: string; port: number } {
    return { host: this.host, port: this.port };
  }

  // VICE has no "drive enabled" or "attached image" resource. A drive is off
  // when Drive<n>Type is 0, and images attached through this backend are
  // remembered here because VICE cannot report them.
  private readonly attachedImages = new Map<number, string>();
  /** What the bridge knows about the attached image when it is a D81. */
  private d81: AttachedD81 | undefined;
  private readonly savedDriveTypes = new Map<number, number>();
  private readonly cartridge = new ViceCartridgeSlot();
  private trackedStateProcessStart = 0;

  /** A restarted VICE has no images attached and default drive types, so forget what was tracked before. */
  private syncTrackedState(): void {
    if (this.trackedStateProcessStart !== this.lastProcessStart) {
      this.attachedImages.clear();
      this.d81 = undefined;
      this.savedDriveTypes.clear();
      this.cartridge.forget();
      this.trackedStateProcessStart = this.lastProcessStart;
    }
  }

  /** The image that this backend mounted in drive 8 of the running VICE. */
  get attachedImage(): string | undefined {
    this.syncTrackedState();
    return this.attachedImages.get(8);
  }

  /** Whether VICE runs on this computer, so that it opens the same files. */
  sharesFileSystem(): boolean {
    return /^(127\.|localhost$|::1$)/.test(this.host);
  }

  /** Removes the cartridge of run_crt, which would otherwise start again after every reset. */
  private async detachCartridge(client: ViceClient): Promise<void> {
    this.syncTrackedState();
    await this.cartridge.detach(client);
  }

  /**
   * Has VICE write what drive 8 still holds in memory to the host file, and undoes that write when the host has replaced
   * the image in the meantime (see src/vice/driveImage.ts). Called before everything that would make VICE write the
   * track by itself. Undefined when there is nothing to settle or VICE does not share this file system. The late directory
   * write of a 1581 is awaited, unless the caller has done so.
   */
  async settleAttachedImage(client: ViceClient, driveIsIdle = false): Promise<SettledDriveImage | undefined> {
    this.syncTrackedState();
    const image = this.attachedImages.get(8);
    if (image === undefined || !hasTrackBuffer(image) || !this.sharesFileSystem()) return undefined;
    try {
      const d81 = isD81(image) ? this.d81 ??= await attachedD81(image) : undefined;
      if (d81 && !driveIsIdle) await this.waitForDriveIdle(client, 1_500);
      const settled = d81 ? await settleD81(client, image, d81) : await settleDriveImage(client, image);
      if (settled.discardedWrite) console.error(`[vice-backend] ${image} was replaced on the host while VICE had it attached; the drive's late write to it was undone`);
      return settled;
    } catch (error) {
      console.error(`[vice-backend] could not settle the attached disk image ${image}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** The directory of the mounted image from the host file, once that holds everything the drive wrote. */
  private async hostDirectory(state: string): Promise<{ directory?: string[]; blocksFree?: number; moreFiles?: number }> {
    if (state !== "current" && state !== "open") return {};
    try {
      const image = this.attachedImages.get(8)!;
      const directory = readDirectory(await fs.promises.readFile(image), image);
      const lines = directoryLines(directory);
      return {
        directory: lines.slice(0, LISTED_FILES), blocksFree: directory.blocksFree,
        ...(lines.length > LISTED_FILES ? { moreFiles: lines.length - LISTED_FILES } : {}),
      };
    } catch {
      return {}; // a disk without a readable directory, for example a game with its own format
    }
  }

  /**
   * Saves the machine to a file (Binary Monitor 0x41). VICE writes a pending disk track to the host file while it saves
   * or loads a snapshot, so the image is settled first; all snapshots go through these two methods for that reason. The late
   * directory write of a 1581 is not awaited, because that would let the CPU run between the reads of an inspection, and
   * the drive goes on after the save anyway.
   */
  async saveSnapshot(client: ViceClient, file: string, options?: { readonly saveRoms?: boolean; readonly saveDisks?: boolean }): Promise<void> {
    await this.settleAttachedImage(client, true);
    await client.dumpSnapshot(file, options);
  }

  /**
   * Loads a snapshot file (Binary Monitor 0x42); returns the program counter afterwards. After a JAM, VICE records no
   * CPU history until a reset (machine_is_jammed in monitor/mon_memmap.c). The reset requested for `afterJam` clears
   * that state at once; the CPU itself never performs it, because the snapshot replaces its pending interrupts.
   * `savedJustNow` is for a snapshot of this operation: it contains the unfinished work of the drive, which is awaited
   * before any other snapshot replaces it.
   */
  async loadSnapshot(client: ViceClient, file: string, options: { readonly afterJam?: boolean; readonly savedJustNow?: boolean } = {}): Promise<number> {
    await this.settleAttachedImage(client, options.savedJustNow === true);
    if (options.afterJam) await client.reset();
    const pc = await client.undumpSnapshot(file);
    await restoreSerialBus(client, file);
    return pc;
  }

  /**
   * The disks before a trial. While the head writes a sector, the disk in VICE's memory is incomplete, and a trial could not
   * put it back; a running program gets the time to finish the sector.
   */
  private async readTrialDisks(client: ViceClient, run: ((timeoutMs: number) => Promise<ControlledStop>) | undefined): Promise<TrialDisks> {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const settled = await this.settleAttachedImage(client, true);
      const disks = await TrialDisks.read(client, this.sharesFileSystem() ? this.attachedImages.get(8) : undefined, settled);
      if (disks.writing.length === 0) return disks;
      if (!run || Date.now() > deadline || (await run(2)).stopped) {
        throw new Error(`drive ${disks.writing[0]} is writing a sector to its disk at this moment; ${run ? "try again when the program has saved its file" : "let the program run on until its file is saved"}`);
      }
    }
  }

  /**
   * Waits until drive 8 has closed its files (light off) and is not writing. "writing" means that the head is in write
   * mode, when the track in memory is incomplete; "open" that the light stays on, as it does while a file is open. A 1581
   * writes the directory about a second after the program closed its file, and its light stays on until then.
   */
  private async waitForDriveIdle(client: ViceClient, timeoutMs = 3_000): Promise<"idle" | "open" | "writing"> {
    // VIA 2 of a 1541/1571: port B bit 3 is the light, and CB2 low (PCR bits 7-5 = 110) puts the head in write mode.
    const cia1581 = isD81(this.attachedImages.get(8) ?? "");
    const state = async () => {
      // Port A of the 1581's CIA: bit 6 is the light.
      if (cia1581) return (((await client.memGetBank(0x4000, 0x4000, 0, 1))[0] ?? 0) & 0x40) !== 0 ? "open" as const : "idle" as const;
      const portB = (await client.memGetBank(0x1c00, 0x1c00, 0, 1))[0] ?? 0;
      const pcr = (await client.memGetBank(0x1c0c, 0x1c0c, 0, 1))[0] ?? 0;
      return (pcr & 0xe0) === 0xc0 ? "writing" as const : (portB & 0x08) !== 0 ? "open" as const : "idle" as const;
    };
    const s = this.session;
    const stopsBefore = s?.stopEvents ?? 0;
    const deadline = Date.now() + timeoutMs;
    let current = await state();
    while (current !== "idle" && !this.isCpuStopped() && Date.now() < deadline) {
      await client.exitMonitor();
      await delay(50);
      if (s && s.stopEvents !== stopsBefore) break; // a checkpoint stopped the CPU: leave it there
      current = await state();
    }
    return current;
  }

  /** Whether the host file of drive 8 can be read, copied or rebuilt now, after having VICE write a pending track. */
  private async hostImageState(client: ViceClient): Promise<{ state: string; note?: string } | undefined> {
    const image = this.attachedImages.get(8);
    if (image === undefined || !hasTrackBuffer(image)) return undefined;
    const drive = await this.waitForDriveIdle(client);
    if (drive === "writing") return { state: "writing", note: "The drive is writing; list the drives again before you use the file on the host." };
    const settled = await this.settleAttachedImage(client, true);
    if (!settled || settled.state === "unknown") return undefined;
    if (settled.state === "changed_on_host") return { state: "changed_on_host", note: "The file was changed on the host after the mount, and the drive still works on the old disk. Mount it again." };
    if (settled.undecided) return { state: drive === "open" ? "open" : "current", note: UNDECIDED_WRITE };
    if (drive === "open") return { state: "open", note: "The drive light is on, so a file is probably still open and its directory entry incomplete." };
    return { state: "current" };
  }

  async drivesList(): Promise<unknown> {
    this.syncTrackedState();
    return await this.withClient(async (client) => {
      const hostImage = await this.hostImageState(client).catch(() => undefined);
      const drives = [];
      for (const n of [8, 9, 10, 11]) {
        try {
          const typeRes = await client.resourceGet(`Drive${n}Type`);
          const type = typeRes.type === "int" ? typeRes.value : Number(typeRes.value);
          drives.push({
            id: `drive${n}`,
            power: type !== 0 ? "on" : "off",
            image: this.attachedImages.get(n) ?? null,
            type,
            ...(n === 8 && hostImage ? { hostImage, ...await this.hostDirectory(hostImage.state) } : {}),
          });
        } catch {
          drives.push({ id: `drive${n}`, power: "off", image: null, type: 0 });
        }
      }
      return drives;
    });
  }

  async driveMount(drive: string, imagePath: string, options?: { type?: "d64" | "g64" | "d71" | "g71" | "d81"; mode?: "readwrite" | "readonly" | "unlinked"; waitForLoad?: boolean }): Promise<RunResult> {
    const requested = options?.mode;
    if (options?.type !== undefined || (requested !== undefined && requested !== "readonly" && requested !== "readwrite")) {
      throw unsupported("driveMount type override or this attachment mode; omit these options on VICE or use readonly or readwrite");
    }
    const n = parseDriveNumber(drive);
    if (n !== 8) {
      // The Binary Monitor's only attach path is autostart, which always uses drive 8.
      throw unsupported(`driveMount on drive ${n}; VICE can attach images over the Binary Monitor only to drive 8`);
    }
    // Autostart falls back to tape, snapshot, cartridge and PRG handling when a
    // file is not a disk image, so only disk images are passed on.
    if (!VICE_DISK_IMAGE_EXTENSIONS.has(path.extname(imagePath).toLowerCase())) {
      throw new Error(`VICE can mount only disk images (${[...VICE_DISK_IMAGE_EXTENSIONS].join(", ")}): ${imagePath}`);
    }
    imagePath = resolveHostPath(imagePath, { purpose: "read", maxBytes: DISK_IMAGE_MAX_READ_BYTES });
    if (!fs.existsSync(imagePath)) {
      throw new Error(`Disk image not found on the VICE host: ${imagePath}`);
    }
    await assertDiskImageFile(imagePath);
    let readonly = false;
    let previous: SettledDriveImage | undefined;
    const outcome = await this.withClient(async (client) => {
      // Sync after withClient has started VICE, or a start here would clear this mount's record.
      this.syncTrackedState();
      await this.ensureDriveOn(client, n);
      previous = await this.settleAttachedImage(client); // before VICE detaches the old image
      await this.detachCartridge(client); // the autoload types LOAD at the BASIC prompt
      // This VICE resource controls drive 8 rather than a single image, and changing it makes
      // VICE re-attach the current image. Only an explicit readonly or readwrite request changes it;
      // otherwise the monitor cannot identify the attached image, and clearing the resource
      // would silently reopen whichever disk is attached for writing. Setting readwrite therefore
      // briefly re-attaches the old protected image writable until autostart replaces it; nothing
      // writes to the drive in that interval.
      if (requested !== undefined) {
        const wanted = requested === "readonly" ? 1 : 0;
        try {
          await client.resourceSet("AttachDevice8d0Readonly", wanted);
        } catch (error) {
          // For a deleted attached image the re-attach fails after VICE has stored the value.
          let actual: number | undefined;
          try {
            actual = Number((await client.resourceGet("AttachDevice8d0Readonly")).value);
          } catch {
            // Keep the original error below.
          }
          if (actual !== wanted) throw error;
        }
      }
      try {
        readonly = Number((await client.resourceGet("AttachDevice8d0Readonly")).value) === 1;
      } catch {
        // The mode is only reported when it can be read.
      }
      // Autoload power-cycles the machine after the autostart call returns. Wait until it finishes
      // or a checkpoint stops the CPU, so callers never write into a pending reset.
      const s = this.session;
      const stopsBefore = s?.stopEvents ?? 0;
      let outcome: AutoloadOutcome | undefined;
      // VICE 3.10 occasionally leaves the LOAD at SEARCHING FOR for good: the autostart's reset is
      // followed by a drive that never answers, and a drive reset does not help. Starting the
      // autostart again does, so a stalled attempt is repeated.
      for (let attempt = 1; outcome === undefined; attempt += 1) {
        await client.memSet(AUTOLOAD_MARKER_ADDRESS, AUTOLOAD_MARKER);
        await client.autostart(imagePath, { run: false });
        // The image is attached from here on, also when the LOAD that follows fails.
        this.attachedImages.set(n, imagePath);
        this.d81 = isD81(imagePath) ? await attachedD81(imagePath).catch(() => undefined) : undefined;
        try {
          outcome = await waitForAutoloadFinished(client, {
            timeoutMs: this.autoloadTimeoutMs,
            limitMs: this.autoloadLimitMs,
            searchStallMs: this.autoloadStallMs,
            ...(s ? { stopped: () => s.stopEvents !== stopsBefore } : {}),
            ...(options?.waitForLoad === false ? { untilLoading: true } : {}),
          });
        } catch (error) {
          if (!(error instanceof AutoloadStalledError) || attempt >= AUTOLOAD_ATTEMPTS) throw error;
          console.error(`[vice-backend] VICE autoload stalled at SEARCHING FOR; starting it again (attempt ${attempt + 1} of ${AUTOLOAD_ATTEMPTS})`);
        }
      }
      if (outcome.pointers) await this.forgetMachineCodeLoad(client, outcome.pointers).catch(() => undefined); // the image is attached either way
      return outcome;
    });
    const discardedWrite = previous?.discardedWrite === true;
    const attached = outcome.loading
      ? "VICE attaches images through autoload, which reset the machine (clearing RAM) and is still loading the first program. Starting another program or a reset ends that LOAD; until then wait for READY. before you type."
      : outcome.stopped
      ? "A checkpoint stopped the CPU while VICE was loading the disk; the CPU stays stopped there and the autoload may be unfinished."
      : outcome.loaded
      ? "VICE attaches images through autoload, which resets the machine (clearing RAM) and LOADs the first program without running it."
      : "VICE attaches images through autoload, which resets the machine (clearing RAM); the disk has no program to load.";
    const note = [
      attached,
      ...(readonly ? ["Drive 8 is write-protected and stays so on later mounts until a readwrite mount (or a managed VICE restart) clears it."] : []),
      ...(discardedWrite ? ["The image attached before was replaced on the host while mounted; the last track that the drive still wanted to write was discarded."] : []),
      ...(previous?.undecided ? [`The image attached before: ${UNDECIDED_WRITE}`] : []),
      ...(!readonly && hasTrackBuffer(imagePath) ? ["VICE writes the last track late: list the drives before you read, copy or rebuild the image on the host."] : []),
    ].join(" ");
    return {
      success: true,
      details: {
        drive,
        image: imagePath,
        ...(readonly ? { mode: "readonly" } : {}),
        loadedFirstProgram: outcome.loaded,
        ...(outcome.loading ? { loading: true } : {}),
        ...(outcome.stopped ? { stopped: true, ...(outcome.pc !== undefined ? { pc: `$${outcome.pc.toString(16).toUpperCase().padStart(4, "0")}` } : {}) } : {}),
        ...(discardedWrite ? { discardedDriveWrite: true } : {}),
        note,
      },
    };
  }

  /**
   * The autoload's LOAD leaves BASIC's end-of-program pointer behind the file it loaded. After machine code outside the
   * BASIC area the next LOAD would fail with ?OUT OF MEMORY, so restore the empty program that attaching a disk leaves.
   */
  private async forgetMachineCodeLoad(client: ViceClient, pointers: Buffer): Promise<void> {
    const vartab = pointers.readUInt16LE(0);
    const memsiz = pointers.readUInt16LE(0x37 - 0x2d);
    if (memsiz === 0 || (vartab >= BASIC_START + 2 && vartab <= memsiz)) return;
    const link = await client.memGet(BASIC_START, BASIC_START + 1);
    if (link[0] !== 0 || link[1] !== 0) return; // a BASIC program is there, for example a stub with code behind it
    await client.memSet(0x002d, ViceBackend.basicPointerBytes(BASIC_START + 2));
  }

  async driveRemove(_drive: string): Promise<RunResult> {
    throw unsupported("driveRemove; the VICE Binary Monitor has no command to detach a disk image");
  }

  async driveReset(drive: string): Promise<RunResult> {
    const n = parseDriveNumber(drive);
    await this.withClient(async (client) => {
      if (n === 8) await this.settleAttachedImage(client);
      await client.resetDrive(n as 8 | 9 | 10 | 11);
    });
    return { success: true, details: { drive } };
  }

  async driveOn(drive: string): Promise<RunResult> {
    const n = parseDriveNumber(drive);
    await this.withClient(async (client) => {
      await this.ensureDriveOn(client, n);
    });
    return { success: true, details: { drive, power: "on" } };
  }

  async driveOff(drive: string): Promise<RunResult> {
    const n = parseDriveNumber(drive);
    this.syncTrackedState();
    await this.withClient(async (client) => {
      const current = await client.resourceGet(`Drive${n}Type`);
      const type = current.type === "int" ? current.value : Number(current.value);
      if (type !== 0) this.savedDriveTypes.set(n, type);
      if (n === 8) await this.settleAttachedImage(client);
      await client.resourceSet(`Drive${n}Type`, 0);
    });
    return { success: true, details: { drive, power: "off" } };
  }

  /** Switch a drive on by giving it a type again: the one it had before driveOff, or a 1541. */
  private async ensureDriveOn(client: ViceClient, n: number): Promise<void> {
    const current = await client.resourceGet(`Drive${n}Type`);
    const type = current.type === "int" ? current.value : Number(current.value);
    if (type === 0) {
      await client.resourceSet(`Drive${n}Type`, this.savedDriveTypes.get(n) ?? 1541);
    }
  }

  async driveSetMode(drive: string, mode: "1541" | "1571" | "1581"): Promise<RunResult> {
    const n = parseDriveNumber(drive);
    // Drive<n>Type takes the model number itself (DRIVE_TYPE_1541 = 1541 in VICE's drive.h).
    const DRIVE_TYPE: Record<string, number> = { "1541": 1541, "1571": 1571, "1581": 1581 };
    const typeNum = DRIVE_TYPE[mode];
    if (typeNum === undefined) throw new Error(`Unknown drive mode: ${mode}`);
    await this.withClient(async (client) => {
      if (n === 8) await this.settleAttachedImage(client);
      await client.resourceSet(`Drive${n}Type`, typeNum);
    });
    return { success: true, details: { drive, mode } };
  }

  async driveLoadRom(): Promise<RunResult> { throw unsupported("driveLoadRom"); }
  async streamStart(): Promise<RunResult> { throw unsupported("streamStart"); }
  async streamStop(): Promise<RunResult> { throw unsupported("streamStop"); }

  async configsList(): Promise<unknown> {
    return {
      categories: [
        {
          name: "VICE",
          // Resources of VICE 3.11; configGet reports the ones an older VICE lacks as unavailable.
          // VICE has no warp, drive-enable or attached-image resources.
          items: [...VICE_CONFIG_INVENTORY],
        },
      ],
    };
  }

  async configGet(_category: string, item?: string): Promise<unknown> {
    if (!item) {
      if (_category !== "VICE") throw new Error(`Unknown VICE configuration category '${_category}'; the only one is 'VICE'`);
      const inventory = await this.configsList() as { categories: Array<{ items: string[] }> };
      return this.withClient(async (client) => {
        const values: Record<string, string | number> = {};
        const unavailable: string[] = [];
        for (const name of inventory.categories[0]!.items) {
          // A VICE build can lack a resource (for example Sid5AddressStart): skip it and say so.
          try {
            values[name] = (await client.resourceGet(name)).value;
          } catch {
            unavailable.push(name);
          }
        }
        return unavailable.length > 0 ? { ...values, _unavailable: unavailable } : values;
      });
    }
    assertAllowedViceResource(item);
    return await this.withClient(async (client) => {
      const res = await client.resourceGet(item as string);
      return { category: _category, item, value: res.value, type: res.type };
    });
  }

  /**
   * Sets a VICE resource. A new type or write protection of drive 8 makes VICE detach the image, and a new video standard
   * power-cycles the machine with its drives: both write a pending track, so the image is settled first.
   * `machineReset` is set when the write power-cycled the machine.
   */
  async setResource(client: ViceClient, name: string, value: string | number): Promise<{ machineReset?: true }> {
    const powerCycle = powerCyclesMachine(name) && String((await client.resourceGet(name)).value) !== String(value);
    if (powerCycle || /^(Drive8|AttachDevice8)/i.test(name)) await this.settleAttachedImage(client);
    await client.resourceSet(name, value);
    return powerCycle ? { machineReset: true } : {};
  }

  async configSet(_category: string, item: string, value: string): Promise<RunResult> {
    assertAllowedViceResource(item);
    return await this.withClient(async (client) => {
      const current = await client.resourceGet(item);
      const parsed = parseViceConfigValue(value, current.type, item);
      return { success: true, details: { item, value: parsed, ...await this.setResource(client, item, parsed) } };
    });
  }

  async configBatchUpdate(payload: Record<string, object>): Promise<RunResult> {
    const results: Array<{ item: string; success: boolean; error?: string }> = [];
    let effect: { machineReset?: true } = {};
    await this.withClient(async (client) => {
      for (const [category, items] of Object.entries(payload)) {
        for (const [item, value] of Object.entries(items as Record<string, unknown>)) {
          try {
            assertAllowedViceResource(item);
            const current = await client.resourceGet(item);
            const parsed = parseViceConfigValue(value, current.type, item);
            effect = { ...effect, ...await this.setResource(client, item, parsed) };
            results.push({ item: `${category}/${item}`, success: true });
          } catch (err) {
            results.push({ item: `${category}/${item}`, success: false, error: err instanceof Error ? err.message : String(err) });
          }
        }
      }
    });
    return { success: results.every((r) => r.success), details: { results, ...effect } };
  }

  async configLoadFromFlash(): Promise<RunResult> { throw unsupported("configLoadFromFlash"); }
  async configSaveToFlash(): Promise<RunResult> { throw unsupported("configSaveToFlash"); }
  async configResetToDefault(): Promise<RunResult> { throw unsupported("configResetToDefault"); }
  async filesInfo(): Promise<unknown> { throw unsupported("filesInfo"); }
  async filesCreateD64(): Promise<RunResult> { throw unsupported("filesCreateD64"); }
  async filesCreateD71(): Promise<RunResult> { throw unsupported("filesCreateD71"); }
  async filesCreateD81(): Promise<RunResult> { throw unsupported("filesCreateD81"); }
  async filesCreateDnp(): Promise<RunResult> { throw unsupported("filesCreateDnp"); }
  private supervisorKey(): string {
    return `${this.host}:${this.port}`;
  }
}

function parseViceConfigValue(value: unknown, type: string, item: string): string | number {
  if (type !== "int") return String(value ?? "");
  const parsed = value === true || value === "true" ? 1
    : value === false || value === "false" ? 0 : Number(value);
  if (!Number.isInteger(parsed) || parsed < -0x80000000 || parsed > 0x7fffffff) {
    throw new Error(`VICE resource '${item}' requires a 32-bit integer value`);
  }
  return parsed;
}

function unsupported(name: string): Error { const err = new Error(`Operation '${name}' is not supported by the VICE backend`); (err as any).code = "UNSUPPORTED"; return err; }

/** Whole-device route suffix, or `/{category}:action` for one category (the generated client prefixes `/v1/configs`). */
function configActionRoute(action: string, category?: string): string {
  if (category === undefined) return action;
  assertSafeConfigName(category, "category");
  return `/${encodeURIComponent(category)}${action}`;
}

/** Ultimate file APIs treat slash as a path separator. Encode each name once,
 * preserving leading and nested separators for firmware routing. */
function encodeDevicePath(value: string): string {
  assertSafeDevicePath(value);
  return value.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}

/** Disk image types VICE's drive 8 can attach (autostart would treat anything else as tape, cartridge or PRG). */
const VICE_DISK_IMAGE_EXTENSIONS = new Set([".d64", ".g64", ".d71", ".g71", ".d81", ".d80", ".d82", ".x64", ".p64", ".d1m", ".d2m", ".d4m"]);

/**
 * Bytes written to unused RAM ($02A7-$02AA) before an autoload. The autoload's
 * power cycle clears them, which shows that the reset has happened.
 */
const AUTOLOAD_MARKER_ADDRESS = 0x02a7;
const AUTOLOAD_MARKER = Buffer.from([0xc6, 0x4b, 0x1d, 0x9e]);

/** The autoload's LOAD sat at SEARCHING FOR without the drive answering. */
class AutoloadStalledError extends Error {
  constructor() { super("VICE autoload stalled: the drive did not answer the LOAD"); }
}
const AUTOLOAD_ATTEMPTS = 3;

/** Files of the mounted image that list_drives names; c64_disk read_image names all. */
const LISTED_FILES = 40;

/** For a D81 whose late write was kept without proof that the drive made the other changes of the file. */
const UNDECIDED_WRITE = "The drive wrote a track after the file had changed, and nothing shows whether the host or the drive had changed it. The write of the drive was kept. If you rebuilt the file after the mount, build it again and mount it.";

interface AutoloadOutcome {
  readonly loaded: boolean;
  /** The LOAD has started and goes on; only with `untilLoading`. */
  readonly loading?: boolean;
  readonly stopped?: boolean;
  readonly pc?: number;
  /** BASIC's pointers $2D-$38 after the LOAD. */
  readonly pointers?: Buffer;
}

/**
 * Wait until VICE's autoload has reset the machine and its LOAD has finished.
 * Completion is the LOAD"/READY. text on screen, or, when the loaded program
 * covers screen RAM, BASIC initialised (TXTTAB $0801) with its end-of-program
 * pointer (VARTAB) moved off the reset value $0803 and an empty keyboard buffer.
 *
 * The wait ends with an error after `timeoutMs` without progress of the LOAD, whose KERNAL routine counts its address up
 * at $AE/$AF, and after `limitMs` in any case. With `untilLoading` it ends when the drive has found the file.
 */
async function waitForAutoloadFinished(
  client: ViceClient,
  { timeoutMs, limitMs, searchStallMs, stopped, untilLoading }: {
    readonly timeoutMs: number; readonly limitMs: number; readonly searchStallMs: number;
    readonly stopped?: () => boolean; readonly untilLoading?: boolean;
  },
): Promise<AutoloadOutcome> {
  const limit = Date.now() + limitMs;
  let deadline = Date.now() + timeoutMs;
  let loadAddress: number | undefined;
  let searchingSince: number | null = null;
  let loadedEnd: number | null = null;
  // A checkpoint hit leaves the CPU stopped: end the wait without resuming it, and report where it stopped.
  const stoppedOutcome = async (): Promise<{ loaded: boolean; stopped: true; pc?: number }> => {
    try {
      const [metadata, values] = await Promise.all([cachedRegisterMetadata(client, 0), client.registersGet(0)]);
      const pcId = metadata.find((m) => m.name.toUpperCase() === "PC")?.id;
      const pc = pcId === undefined ? undefined : values.find((v) => v.id === pcId)?.value;
      return pc === undefined ? { loaded: false, stopped: true } : { loaded: false, stopped: true, pc };
    } catch {
      return { loaded: false, stopped: true };
    }
  };
  while (Date.now() < Math.min(deadline, limit)) {
    if (stopped?.()) return await stoppedOutcome();
    await client.exitMonitor();
    await delay(250);
    if (stopped?.()) return await stoppedOutcome();
    // One read serves every check below: $002B-$07E7 holds the BASIC pointers, $00C6, the marker at $02A7 and the screen.
    const state = await client.memGet(0x002b, 0x07e7);
    const at = (address: number, length: number) => state.subarray(address - 0x002b, address - 0x002b + length);
    if (Buffer.from(at(AUTOLOAD_MARKER_ADDRESS, AUTOLOAD_MARKER.length)).equals(AUTOLOAD_MARKER)) continue; // not reset yet
    const screen = screenCodesToAscii(at(0x0400, 1000));
    const load = screen.lastIndexOf('LOAD"');
    if (load >= 0) {
      const after = screen.slice(load);
      // An empty disk is still attached; it just has no program for the autoload to load.
      if (/\?FILE NOT FOUND/.test(after)) return { loaded: false };
      const error = /\?([A-Z ]+ERROR|DEVICE NOT PRESENT)/.exec(after);
      if (error) throw new Error(`VICE autoload failed: ?${error[1]}`);
      if (after.includes("READY.")) return { loaded: true, pointers: Buffer.from(at(0x002d, 12)) };
      // The drive found a file once the KERNAL prints LOADING; SEARCHING FOR alone means it has not answered yet.
      const loading = /LOADING/.test(after);
      if (loading) {
        if (untilLoading) return { loaded: false, loading: true };
        const address = at(0x00ae, 2).readUInt16LE(0);
        if (address !== loadAddress) deadline = Date.now() + timeoutMs;
        loadAddress = address;
      }
      if (/SEARCHING FOR/.test(after) && !loading) {
        searchingSince ??= Date.now();
        if (Date.now() - searchingSince >= searchStallMs) throw new AutoloadStalledError();
      } else {
        searchingSince = null;
      }
    } else {
      searchingSince = null;
    }
    // TXTTAB = $0801 shows BASIC has initialised (right after the power cycle RAM
    // holds VICE's init pattern); VARTAB off $0803 then shows the LOAD has ended.
    const pointers = at(0x002b, 4);
    const keyboardQueue = at(0x00c6, 1);
    const txttab = (pointers[0] ?? 0) | ((pointers[1] ?? 0) << 8);
    const vartab = (pointers[2] ?? 0) | ((pointers[3] ?? 0) << 8);
    // BASIC's cold start sets TXTTAB before VARTAB, so require the same end
    // pointer on two consecutive polls before trusting it.
    const candidate = txttab === 0x0801 && vartab !== 0x0803 && keyboardQueue[0] === 0 ? vartab : null;
    if (candidate !== null && candidate === loadedEnd) return { loaded: true, pointers: Buffer.from(at(0x002d, 12)) };
    loadedEnd = candidate;
  }
  throw new Error(loadAddress === undefined
    ? "The image is attached, but the LOAD of its first program did not start within the time limit"
    : Date.now() >= limit
    ? `The image is attached, but the LOAD of its first program did not finish within ${limitMs / 1000} s. It is still running and has reached ${formatViceAddress(loadAddress)}: wait for READY., or start another program`
    : `The image is attached, but the LOAD of its first program stopped at ${formatViceAddress(loadAddress)} and made no progress for ${timeoutMs / 1000} s`);
}

/** C64U drive letters with their factory bus numbers, so one drive id works on both backends. */
const VICE_DRIVE_LETTERS: Record<string, number> = { a: 8, b: 9 };

function parseDriveNumber(drive: string): number {
  const key = drive.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(VICE_DRIVE_LETTERS, key)) return VICE_DRIVE_LETTERS[key]!;
  const match = /\d+/.exec(drive);
  const n = match ? parseInt(match[0], 10) : NaN;
  if (isNaN(n) || n < 8 || n > 11) throw new Error(`Invalid drive specification: ${drive}`);
  return n;
}

function extractBytes(data: unknown): Uint8Array {
  if (!data) return new Uint8Array();
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Buffer.isBuffer(data)) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  if (typeof data === "string") { try { return Uint8Array.from(Buffer.from(data, "base64")); } catch { return Uint8Array.from(Buffer.from(data, "hex")); } }
  if (Array.isArray((data as any)?.data)) return Uint8Array.from(((data as any).data) ?? []);
  if (Array.isArray(data)) return Uint8Array.from(data as number[]);
  if (typeof data === "object" && data !== null) {
    const maybe = (data as Record<string, unknown>).data;
    if (typeof maybe === "string") return Uint8Array.from(Buffer.from(maybe, "base64"));
    if (Array.isArray(maybe)) return Uint8Array.from(maybe as number[]);
  }
  return new Uint8Array();
}

function which(binary: string): string | null {
  const hasSep = binary.includes("/") || binary.includes("\\");
  if (hasSep) { try { if (fs.existsSync(binary)) return binary; } catch {} return null; }
  const envPath = process.env.PATH || "";
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    try { if (fs.existsSync(candidate)) return candidate; } catch {}
  }
  return null;
}

function resolveViceBinary(
  options: { envBinary?: string; configBinary?: string },
  findBinary: (binary: string) => string | null = which,
): string {
  const explicit = firstDefined(options.envBinary, options.configBinary);
  if (explicit) {
    const resolvedExplicit = findBinary(explicit);
    if (resolvedExplicit) {
      return resolvedExplicit;
    }
    const source = options.envBinary !== undefined ? "VICE_BINARY" : "the vice.exe configuration";
    throw new Error(`The VICE binary '${explicit}' from ${source} was not found. Fix the path or remove it to use x64sc from PATH.`);
  }

  for (const candidate of ["/usr/local/bin/x64sc", "/usr/local/bin/x64"]) {
    if (findBinary(candidate)) {
      return candidate;
    }
  }

  return findBinary("x64sc") ?? findBinary("x64") ?? "x64sc";
}

function resolveViceLaunch(
  options: ViceLaunchResolutionOptions,
  dependencies: ViceLaunchResolutionDependencies = {},
): { binary: string; directory?: string } {
  const findBinary = dependencies.findBinary ?? which;
  const isResourceDirectory = dependencies.isResourceDirectory ?? isViceResourceDirectory;
  const explicitBinary = firstDefined(options.envBinary, options.configBinary);
  const explicitDirectory = firstDefined(
    resolveViceDirectoryWithValidator(options.envDirectory, isResourceDirectory),
    resolveViceDirectoryWithValidator(options.configDirectory, isResourceDirectory),
  );

  let binary = resolveViceBinary(
    { envBinary: options.envBinary, configBinary: options.configBinary },
    findBinary,
  );

  if (explicitDirectory) {
    return { binary, directory: explicitDirectory };
  }

  const adjacentDirectory = findViceResourceDirectory(binary, {
    allowGlobalFallback: false,
    isResourceDirectory,
  });
  if (adjacentDirectory) {
    return { binary, directory: adjacentDirectory };
  }

  if (explicitBinary) {
    return {
      binary,
      directory: findViceResourceDirectory(binary, {
        allowGlobalFallback: true,
        isResourceDirectory,
      }),
    };
  }

  return {
    binary,
    directory: findViceResourceDirectory(binary, {
      allowGlobalFallback: true,
      isResourceDirectory,
    }),
  };
}

/** A port of 127.0.0.1 on which nothing listens now. */
function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function buildManagedViceProcessOptions(input: ManagedViceProcessOptionsInput): ViceProcessOptions {
  return {
    binary: input.binary,
    directory: input.directory,
    host: input.host,
    port: input.port,
    warp: input.warp,
    visible: input.visible,
    extraArgs: input.extraArgs.length > 0 ? input.extraArgs : undefined,
  };
}

export function __resolveViceBinaryForTests(
  options: { envBinary?: string; configBinary?: string },
  findBinary?: (binary: string) => string | null,
): string {
  return resolveViceBinary(options, findBinary ?? which);
}

export function __resolveViceLaunchForTests(
  options: ViceLaunchResolutionOptions,
  dependencies?: ViceLaunchResolutionDependencies,
): { binary: string; directory?: string } {
  return resolveViceLaunch(options, dependencies);
}

export function __buildViceProcessOptionsForTests(input: ManagedViceProcessOptionsInput): ViceProcessOptions {
  return buildManagedViceProcessOptions(input);
}

export interface FacadeSelection { facade: C64Facade; selected: DeviceType; reason: string; details?: Record<string, unknown> }

export interface FacadeOptions {
  preferredC64uBaseUrl?: string;
  preferredC64uNetworkPassword?: string;
}

export interface AllFacadesResult {
  primary: FacadeSelection;
  facades: ReadonlyMap<DeviceType, C64Facade>;
}

export async function createFacade(logger?: { info: (...a: any[]) => void }, options?: FacadeOptions): Promise<FacadeSelection> {
  const envMode = (process.env.C64_MODE || "").toLowerCase().trim();
  // Caller-forced preference: use c64u with provided base URL (used by tests and server wiring)
  if (options?.preferredC64uBaseUrl) {
    const type = envMode === "u2" ? "u2" : "c64u";
    const backend = new C64uBackend(resolveUltimateEndpoint(type, {
      baseUrl: options.preferredC64uBaseUrl,
      networkPassword: options.preferredC64uNetworkPassword,
    }), type);
    logger?.info?.(`Active backend: ${type} (forced by caller)`);
    return { facade: backend, selected: type, reason: "forced by caller", details: { baseUrl: options.preferredC64uBaseUrl } };
  }
  const cfg = readConfigFile();
  const hasC64u = Boolean(cfg.c64u);
  const hasU2 = Boolean(cfg.u2);
  const hasVice = Boolean(cfg.vice);

  if (envMode === "c64u") {
    const backend = new C64uBackend(cfg.endpoints.c64u);
    logger?.info?.("Active backend: c64u (from env override)");
    return { facade: backend, selected: "c64u", reason: "env override", details: { baseUrl: backend.getBaseUrl?.() } };
  }
  if (envMode === "u2") {
    const backend = new C64uBackend(cfg.endpoints.u2, "u2");
    logger?.info?.("Active backend: u2 (from env override)");
    return { facade: backend, selected: "u2", reason: "env override", details: { baseUrl: backend.getBaseUrl?.() } };
  }
  if (envMode === "vice") {
    const backend = new ViceBackend(cfg.vice ?? {});
    logger?.info?.("Active backend: vice (from env override)");
    const endpoint = backend.getEndpoint();
    return { facade: backend, selected: "vice", reason: "env override", details: { host: endpoint.host, port: endpoint.port } };
  }

  if (hasC64u) {
    const backend = new C64uBackend(cfg.c64u!);
    logger?.info?.("Active backend: c64u (from config)");
    return { facade: backend, selected: "c64u", reason: hasVice ? "both defined (prefer c64u)" : "config only", details: { baseUrl: backend.getBaseUrl?.() } };
  }
  if (hasU2) {
    const backend = new C64uBackend(cfg.u2!, "u2");
    logger?.info?.("Active backend: u2 (from config)");
    return { facade: backend, selected: "u2", reason: "config only", details: { baseUrl: backend.getBaseUrl?.() } };
  }
  if (hasVice) {
    const backend = new ViceBackend(cfg.vice!);
    logger?.info?.("Active backend: vice (from config)");
    const endpoint = backend.getEndpoint();
    return { facade: backend, selected: "vice", reason: "config only", details: { host: endpoint.host, port: endpoint.port } };
  }
  // No configuration
  const probeBase = cfg.endpoints.c64u.baseUrl;
  if (await probeUltimateReachableQueued(probeBase, 1500, cfg.endpoints.c64u.networkPassword)) {
    const backend = new C64uBackend(cfg.endpoints.c64u);
    logger?.info?.("Active backend: c64u (fallback – hardware reachable)");
    return { facade: backend, selected: "c64u", reason: "fallback (reachable)", details: { baseUrl: probeBase } };
  }
  const backend = new ViceBackend(cfg.vice ?? {});
  logger?.info?.("Active backend: vice (fallback – hardware unavailable)");
  const endpoint = backend.getEndpoint();
  return { facade: backend, selected: "vice", reason: "fallback (hardware unavailable)", details: { host: endpoint.host, port: endpoint.port } };
}

export async function createAllFacades(
  logger?: { info: (...a: any[]) => void },
  options?: FacadeOptions,
): Promise<AllFacadesResult> {
  // C64U/VICE preserve config-file selection semantics. U2 needs the
  // caller-provided endpoint because it is selected through C64_MODE=u2.
  const primary = await createFacade(
    logger,
    process.env.C64_MODE?.toLowerCase().trim() === "u2" ? options : undefined,
  );
  const config = readConfigFile();
  const facades = new Map<DeviceType, C64Facade>([[primary.selected, primary.facade]]);
  if (config.c64u && primary.selected !== "c64u") {
    facades.set("c64u", new C64uBackend(config.c64u));
  }
  if (config.u2 && primary.selected !== "u2") {
    facades.set("u2", new C64uBackend(config.u2, "u2"));
  }
  if (config.vice && primary.selected !== "vice") {
    facades.set("vice", new ViceBackend(config.vice));
  }
  // Reached only without a configured c64u profile, so the caller's endpoint applies.
  if (!facades.has("c64u") && !config.u2 && shouldProvisionSecondaryC64u(config, options) && primary.selected !== "u2") {
    facades.set("c64u", new C64uBackend(resolveUltimateEndpoint("c64u", {
      baseUrl: options?.preferredC64uBaseUrl,
      networkPassword: options?.preferredC64uNetworkPassword,
    })));
  }
  return { primary, facades };
}

function shouldProvisionSecondaryC64u(config: BackendConfig, options?: FacadeOptions): boolean {
  return Boolean(
    config.c64u
    || options?.preferredC64uBaseUrl
    || configuredString(process.env.C64U_HOST)
    || configuredPort(process.env.C64U_PORT)
    || configuredString(process.env.C64U_PASSWORD),
  );
}

function configuredString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function configuredBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  const input = configuredString(value);
  if (!input) return undefined;
  const normalised = input.toLowerCase();
  if (normalised === "1" || normalised === "true" || normalised === "yes" || normalised === "on") {
    return true;
  }
  if (normalised === "0" || normalised === "false" || normalised === "no" || normalised === "off") {
    return false;
  }
  return undefined;
}

function resolveViceArgs(config: ViceConfig): string[] {
  const argsEnv = configuredString(process.env.VICE_ARGS);
  if (argsEnv) {
    return parseArgsList(argsEnv);
  }
  if (Array.isArray(config.args)) {
    return config.args
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }
  if (typeof config.args === "string") {
    return parseArgsList(config.args);
  }
  return [];
}

/** The extra VICE arguments a managed launch uses: `VICE_ARGS` when set, else the `args` of the `vice` profile. */
export function effectiveViceArgs(config: { args?: unknown } = {}): string[] {
  return resolveViceArgs(config as ViceConfig);
}

function resolveViceDirectory(value?: string): string | undefined {
  const input = configuredString(value);
  if (!input) {
    return undefined;
  }
  return isViceResourceDirectory(input) ? input : undefined;
}

function resolveViceDirectoryWithValidator(
  value: string | undefined,
  isResourceDirectory: (candidate: string) => boolean,
): string | undefined {
  const input = configuredString(value);
  if (!input) {
    return undefined;
  }
  return isResourceDirectory(input) ? input : undefined;
}

function findViceResourceDirectory(
  binaryPath: string,
  options: { allowGlobalFallback?: boolean; isResourceDirectory?: (candidate: string) => boolean } = {},
): string | undefined {
  const isResourceDirectory = options.isResourceDirectory ?? isViceResourceDirectory;
  const candidates = new Set<string>();
  const resolvedBinary = configuredString(binaryPath);
  if (resolvedBinary) {
    const binaryDir = path.dirname(resolvedBinary);
    candidates.add(path.resolve(binaryDir, "..", "share", "vice"));
    candidates.add(path.resolve(binaryDir, "..", "..", "share", "vice"));
  }
  if (options.allowGlobalFallback !== false) {
    candidates.add("/usr/local/share/vice");
    candidates.add("/usr/share/vice");
    candidates.add("/opt/homebrew/share/vice");
    candidates.add("/opt/local/share/vice");
  }

  for (const candidate of candidates) {
    if (isResourceDirectory(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isViceResourceDirectory(candidate: string): boolean {
  const normalized = configuredString(candidate);
  if (!normalized) {
    return false;
  }
  const requiredFiles = [
    path.join(normalized, "C64", "kernal-901227-03.bin"),
    path.join(normalized, "C64", "basic-901226-01.bin"),
    path.join(normalized, "C64", "chargen-901225-01.bin"),
  ];
  return requiredFiles.every((filePath) => {
    try {
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  });
}

function configuredPort(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return undefined;
}

function buildC64uHeaders(networkPassword?: string): Record<string, string> | undefined {
  return networkPassword ? { "X-Password": networkPassword } : undefined;
}

function parseArgsList(input: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    const value = match[1] ?? match[2] ?? match[3] ?? "";
    args.push(value.replace(/\\(["'\\])/g, "$1"));
  }
  return args;
}

function firstDefined<T>(...values: Array<T | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function normaliseViceHost(input?: string): string | undefined {
  const trimmed = configuredString(input);
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function normaliseVicePort(value?: string | number): number | undefined {
  return configuredPort(value);
}
