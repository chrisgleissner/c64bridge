/*
C64 Bridge - An MCP Server for the Commodore 64 Ultimate
Copyright (C) 2025 Christian Gleissner

Licensed under the GNU General Public License v2.0 or later.
See <https://www.gnu.org/licenses/> for details.
*/

import { buildViewerPrg } from "./assets/viewerPrg.js";
import { vicSeesCharRom } from "./ioRange.js";
import { PETSCII_DONE_ADDRESS, PETSCII_DONE_VALUE } from "./petsciiArt.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createSocket, type Socket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import axios from "axios";
import { basicToPrg } from "./tools/translation/basicTokenizer.js";
import { sysEntryProblem } from "./prgRange.js";
import { assemblyToPrgDetailed, prgEntryAddress } from "./tools/translation/assembler.js";
import { stripHexByteSeparators } from "./tools/hex.js";
import { SIDSOURCE_PLAYER, isSidSourceIrqHandler, type CompileResult } from "sidsource/compiler";
import type { ParsedSidSource } from "sidsource/sidsource";
import { BASIC_IRQ, basicReady, dmaStartSidSource, irqVector, isSidSourceIrq, keyboardIdle, loadedPlayerOwnsMachine, ownsMachine } from "./sidsourceUltimateStart.js";
import { clearUltimateSidWindows, readUltimateSidWindows, prepareSidSourceSetup, sidsourceNeedsMap, type SidSourceSetup } from "./sidsourcePlaybackConfig.js";
import { screenCodesToAscii } from "./petscii.js";
import { menuMatrixIncludes, selectedMenuRowIncludes } from "./menuScreen.js";
import { resolveAddressSymbol } from "./knowledge.js";
import { assertNotBareHex, parseNumericLiteral } from "./numericArg.js";
import { ToolExecutionError, ToolValidationError } from "./tools/errors.js";
import { openFtpSession, type FtpEndpoint } from "./deviceFtp.js";
import type { FtpSession } from "./deviceUpload.js";
import { getAccessMode, isEffectAllowed } from "./tools/access.js";
import {
  DEFAULT_VIDEO_GROUP,
  DEFAULT_VIDEO_PORT,
  DEFAULT_VIDEO_TARGET,
  VIDEO_LISTEN_WINDOW_MS,
  VideoListener,
  openUnicastSource,
  type ListenedFrame,
  type OpenDatagramSource,
} from "./videoListener.js";
import {
  C64Facade,
  createAllFacades,
  createFacade,
  type DeviceType,
  type MachineInputBatch,
  type MachineInputState,
  type MemoryView,
  ViceBackend,
  type ViceStopState,
  type CpuControl,
  type ExclusiveMonitorTools,
  cachedRegisterMetadata,
  screenLayoutFromRegisters,
  screenRemarks,
} from "./device.js";
import { captureConsecutiveViceFrames, FramesNotSteppedError } from "./testing/viceFrameCapture.js";
import { Api, HttpClient } from "../generated/c64/index.js";
import { createLoggingHttpClient, DEVICE_DOWN_BACKOFF_MS, DeviceUnreachableError, isTransportFailure, isUnsentRequest, RequestQueue } from "./loggingHttpClient.js";
import { withDiagnosticSpan, writeDiagnosticEvent } from "./diagnostics.js";
import {
  analyzeStereoStream,
  normalizeAudioDuration,
  recordAndAnalyzeAudio,
  analyzeViceSound,
  type AnalysisResult,
  type RecordAndAnalyzeParams,
} from "./audio/record_and_analyze_audio.js";
import { recordViceSound, wavFile } from "./vice/soundRecording.js";
import type {
  ViceClient,
  ViceCheckpoint,
  ViceCheckpointCreateOptions,
  ViceMemspace,
  ViceRegisterMetadata,
  ViceCpuHistoryEntry,
  ViceRegisterValue,
  ViceRegisterWrite,
  ViceResourceValue,
} from "./vice/viceClient.js";
import { holdJoystick, type JoystickHold } from "./vice/joystickHold.js";
import { MAX_FILLED_SHARE } from "./audio/audioAssertion.js";
import { SoundGate } from "./soundGate.js";
import { currentMcpSession } from "./mcp/httpCancellation.js";
import { forgetUserStream, streamRecords, withStreamLock } from "./streamTargets.js";
import {
  WIFI_LOSS_HINT,
  isMissingCall,
  listRunningStreams,
  logProblems,
  lostStreamText,
  openStream,
  restartUnlisted,
  settleStream,
  stopOwnStream,
  stopStreams,
  streamFailure,
  streamFormat,
  withProblems,
  type OpenStreamRequest,
  type RunningStream,
  type StartResult,
  type StartRunner,
  type StopOutcome,
  type StreamInterface,
  type StreamKind,
  type StreamLink,
  type StreamNote,
  type StreamOptions,
} from "./streamLink.js";
import { WIFI_PICTURE_LINES, WIFI_PICTURE_WIDTH, WifiSoundRecorder, soundLossReport, type SoundLoss } from "./wifiStream.js";
import {
  AUDIO_STREAM_HEADER_BYTES,
  C64U_NTSC_AUDIO_SAMPLE_RATE,
  C64U_PAL_AUDIO_SAMPLE_RATE,
  MAX_AUDIO_CAPTURE_PAIRS,
  VideoFrameAssembler,
  parseVideoPacket,
  type CapturedFrame,
  enlargeReceiveBuffer,
} from "./streamCapture.js";
import {
  buildVicBitmapRegisters,
  resolveVicBitmapMemoryLayout,
  type PreparedVicBitmap,
} from "./vicBitmap.js";

export interface RunBasicResult {
  success: boolean;
  details?: unknown;
}

export interface MemoryReadResult {
  success: boolean;
  data?: string;
  details?: unknown;
}

export interface C64ClientOptions {
  networkPassword?: string;
  forceC64uFacade?: boolean;
  /** Defaults for the video and audio streams; a call can set others. */
  streamDefaults?: StreamOptions;
  /** Replaces the multicast socket used to listen for a running video stream (tests). */
  openVideoSource?: OpenDatagramSource;
  /** Replaces the monotonic clock (milliseconds) that stamps received video frames (tests). */
  clock?: () => number;
}

/** Raised when the KERNAL keyboard buffer did not drain before another chunk
 * could safely be queued. Callers must report this as partial delivery.
 * `delivered` counts the bytes handed to the keyboard queue, including the
 * `pending` ones still waiting there; only the bytes after `delivered` need
 * to be sent again. */
export class KeyboardQueueDrainTimeoutError extends Error {
  readonly delivered: number;
  readonly requested: number;
  readonly timeoutMs: number;
  readonly pending: number | undefined;

  constructor(delivered: number, requested: number, timeoutMs: number, pending?: number) {
    const queued = pending === undefined || pending <= 0
      ? ""
      : delivered === 0
        ? ` The keyboard queue still holds ${pending} byte(s) from earlier input, so nothing was queued.`
        // More than this call queued: keys that were typed at the machine meanwhile.
        : ` ${pending > delivered ? `The queue holds ${pending} byte(s), keys from another source included; they` : `${pending} of them`} are still queued and are typed when the machine reads the keyboard; do not send them again.`;
    const rest = requested - delivered;
    super(`Keyboard queue did not drain after ${timeoutMs}ms; delivered ${delivered} of ${requested} byte(s).${queued} ${rest > 0 ? `Resume the machine, then send only the remaining ${rest} byte(s).` : "There is nothing left to send; resume the machine if it is paused."}`);
    this.name = "KeyboardQueueDrainTimeoutError";
    this.delivered = delivered;
    this.requested = requested;
    this.timeoutMs = timeoutMs;
    this.pending = pending;
  }
}

export type NativeEndpointAvailability = "available" | "unavailable" | "unknown";

export interface NativeEndpointCapabilities {
  readonly machineInput: NativeEndpointAvailability;
  /** Menu-screen support cannot be probed without an active Ultimate menu. */
  readonly machineMenuScreen: NativeEndpointAvailability;
}

export interface FrameCaptureResult {
  readonly backend: "c64u" | "vice";
  readonly frames: readonly CapturedFrame[];
  /** Non-fatal problems, for example a failed stream stop after a successful capture. */
  readonly warnings?: readonly string[];
  /**
   * Where the frames came from: "stream" (a stream that was already running, received without
   * touching the device), "started" (a stream this call started and stopped), "screenshot" (the
   * screenshot call of the firmware, without a stream) or "emulator" (VICE).
   */
  readonly source?: "stream" | "started" | "screenshot" | "emulator";
  /** Interface that carried the stream (c64u only, absent for a screenshot). */
  readonly interface?: StreamInterface;
  /** What the device sent, in words (c64u only, absent for a screenshot). */
  readonly format?: string;
  /** Age of each frame in milliseconds when the result was produced (c64u only). */
  readonly frameAgesMs?: readonly number[];
  /** Multicast group and port the frames were received on, when source is "stream". */
  readonly stream?: string;
}

/** One frame of a recording and its time since the first recorded frame. */
export interface RecordedFrame {
  readonly frame: CapturedFrame;
  readonly atMs: number;
}

export interface VideoRecording {
  readonly backend: "c64u";
  readonly source: "stream" | "started";
  readonly interface: StreamInterface;
  readonly format: string;
  readonly stream?: string;
  readonly frames: readonly RecordedFrame[];
  /** Time from the first to the last recorded frame. */
  readonly durationMs: number;
  readonly warnings?: readonly string[];
}

export interface VideoRecordingOptions {
  readonly durationMs: number;
  readonly fps: number;
  /** The recording ends when it holds this many frames, whatever the duration. */
  readonly maxFrames?: number;
  /** A stream that delivers no frame for this long ends the recording (default 2 s, at least four frame intervals). */
  readonly stallMs?: number;
  readonly stream?: StreamOptions;
  readonly signal?: AbortSignal;
  readonly onProgress?: (elapsedMs: number, totalMs: number) => void;
}

export interface VideoStreamStatus {
  readonly stream: string;
  /** True when video packets from the device arrived and the newest one is younger than VIDEO_STOPPED_AGE_MS. */
  readonly running: boolean;
  readonly framesPerSecond: number | null;
  readonly newestPacketAgeMs: number | null;
  readonly sourceAddress: string | null;
  readonly listenMs: number;
  readonly note?: string;
  /** Every stream the device sends, on Ethernet and Wi-Fi. Absent when the firmware has no such list. */
  readonly streams?: readonly RunningStream[];
}

/** A stream whose newest packet is older than this has stopped (the firmware sends a packet every few milliseconds). */
export const VIDEO_STOPPED_AGE_MS = 200;

interface AudioCaptureOptions {
  readonly timeoutMs?: number;
  /** Rate of the sound over Ethernet; read from the device when absent. */
  readonly sampleRateHz?: number;
  readonly acceptPartial?: boolean;
  readonly signal?: AbortSignal;
  readonly stream?: StreamOptions;
  /** Asks for stereo at 48 kHz over Wi-Fi, whatever the configuration says. */
  readonly exact?: boolean;
}

export interface SampleCaptureResult {
  readonly backend: "c64u";
  readonly channels: 2;
  readonly sampleRateHz: number;
  readonly samplePairs: number;
  readonly samples: Int16Array;
  readonly interface: StreamInterface;
  readonly format: string;
  /** Sound that was lost on the way and what stands in its place. Over Ethernet only when something is missing. */
  readonly loss?: SoundLoss;
  /** Non-fatal notes, for example that a stream started with c64_stream was restarted. */
  readonly warnings?: readonly string[];
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || h.startsWith("127.");
}

/** JOYPORT_ID_IO_SIMULATION in joyport.h (the same in VICE 3.9 and 3.10). */
const VICE_JOYPORT_IO_SIMULATION = 37;
/** Active-low lines of a control port on which nothing is pressed. */
const JOYSTICK_IDLE = 0xff;
const C64U_SYSTEM_MODE_CATEGORY = "U64 Specific Settings";
const C64U_SYSTEM_MODE_ITEM = "System Mode";
// System Mode values that run the machine clock at the NTSC frequency
// (VIDEO_FMT_NTSC_FREQ in the firmware colour timings); the other values use the PAL clock.
const NTSC_CLOCK_SYSTEM_MODES = new Set(["NTSC", "PAL-60", "PAL-60/L"]);

/**
 * Reads the current System Mode from a config response. The firmware answers
 * `{ "<category>": { "<item>": { "current": "PAL", ... } } }`; a bare `{ value }` is also accepted.
 */
export function readSystemMode(response: unknown): string | null {
  const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const category = record(record(response)?.[C64U_SYSTEM_MODE_CATEGORY]);
  const node = category?.[C64U_SYSTEM_MODE_ITEM] ?? response;
  const raw = typeof node === "string" ? node : record(node)?.current ?? record(node)?.value;
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
}

/** The clock that a System Mode gives the CPU and the SID, or null for an unknown one. */
export function clockOfSystemMode(mode: string | null): "PAL" | "NTSC" | null {
  if (mode === null || !/^(PAL|NTSC)(-|$)/i.test(mode)) return null;
  return NTSC_CLOCK_SYSTEM_MODES.has(mode.toUpperCase()) ? "NTSC" : "PAL";
}

export function audioSampleRateForSystemMode(mode: string | null): number {
  return mode !== null && NTSC_CLOCK_SYSTEM_MODES.has(mode.toUpperCase())
    ? C64U_NTSC_AUDIO_SAMPLE_RATE
    : C64U_PAL_AUDIO_SAMPLE_RATE;
}

/** Longest wait for the first audio datagram after the stream started. */
const AUDIO_FIRST_DATAGRAM_TIMEOUT_MS = 1_500;

/**
 * Time allowed for an audio capture: three times its duration at the stream's sample rate plus
 * 1.5 s for the stream to start. (The stream delivers about 48,000 pairs per second.)
 */
export function audioCaptureTimeoutMs(samplePairs: number, sampleRateHz: number): number {
  return Math.ceil((samplePairs / sampleRateHz) * 3_000) + 1_500;
}

// A partial capture must still hold one analysis window (2048 stereo frames).
const MIN_PARTIAL_AUDIO_VALUES = 2048 * 2;
const STREAM_HOST_RESOLVE_ERROR = "Network Host Resolve Error";
const NEIGHBOR_PRIME_TIMEOUT_MS = 4_000;

/**
 * The Ultimate firmware resolves a unicast stream target through its ARP cache
 * and answers 404 "Network Host Resolve Error" immediately when the client is
 * not cached. Accepts both a thrown HTTP error and an unsuccessful result.
 */
function isStreamHostResolveFailure(failure: unknown): boolean {
  const body = axios.isAxiosError(failure) ? failure.response?.data : failure;
  if (body === undefined || body === null) {
    return false;
  }
  try {
    return JSON.stringify(body).includes(STREAM_HOST_RESOLVE_ERROR);
  } catch {
    return false;
  }
}

/** Hostnames come from configuration; accept only plain host or address characters so they cannot act as ping options. */
export function pingableHost(hostname: string): string | null {
  const host = hostname.replace(/^\[(.*)\]$/, "$1");
  return /^[A-Za-z0-9][A-Za-z0-9._:%-]*$/.test(host) ? host : null;
}

/** True when `host` is an address of one of this machine's network interfaces. */
export function isLocalAddress(host: string): boolean {
  const wanted = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return Object.values(networkInterfaces()).some((entries) =>
    (entries ?? []).some((entry) => entry.address.toLowerCase() === wanted),
  );
}

/** Host part of a `host:port` stream target, or null when it cannot be split. */
export function streamTargetHost(target: string): string | null {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(target);
  if (bracketed) {
    return bracketed[1]!;
  }
  const colon = target.indexOf(":");
  if (colon === -1) {
    return target.length > 0 ? target : null;
  }
  // Exactly one colon separates host and port; several colons are a bare IPv6 address.
  if (colon !== target.lastIndexOf(":")) {
    return target;
  }
  return colon > 0 ? target.slice(0, colon) : null;
}

function neighborPrimeArgs(host: string): string[] {
  switch (process.platform) {
    case "win32":
      return ["-n", "1", "-w", "2000", host];
    case "darwin":
      return ["-c", "1", "-t", "2", host];
    default:
      return ["-c", "1", "-W", "2", host];
  }
}

function isMissingEndpoint(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

/** So many starts of sound captures in a row have different ports. */
const REMEMBERED_SOUND_PORTS = 10;

type CaptureStreamHooks = Pick<OpenStreamRequest, "onAttempt" | "openPort" | "onUnlisted" | "onSource" | "packetArrived" | "strangePackets" | "signal">;

/** A stream that a capture on this host started. */
interface CaptureStream {
  readonly link: StreamLink;
  /**
   * Stops the stream and starts again what it replaced, unless `restoreUser` is false and that is the stream of the user. What
   * there is to say goes to the result. It returns the error of a stop that failed and does not throw.
   */
  readonly end: (restoreUser?: boolean) => Promise<unknown>;
  /** The error of a capture that failed, or a better one when the device sends the stream elsewhere or not at all. */
  readonly explain: (error: unknown) => Promise<unknown>;
}

interface C64uVideoCaptureSession {
  readonly facade: C64Facade;
  readonly socket: Socket;
  readonly bindAddress: string;
  /** The running stream; set once the start succeeded. */
  capture: CaptureStream | null;
  /** What the start has to say, for the first capture that uses the session. */
  notes: StreamNote[];
  /** Frames being assembled; holds at most VIDEO_SESSION_MAX_PACKETS packets of incomplete frames. */
  readonly assembler: VideoFrameAssembler;
  /** The most recent complete frames, at most VIDEO_SESSION_MAX_FRAMES or what a waiter asked for. */
  readonly frames: Array<{ readonly frame: CapturedFrame; readonly firstPacketIndex: number }>;
  readonly waiters: Array<{
    count: number;
    /** Index of the first packet this waiter may use: a frame qualifies when its first packet is at or after it. */
    startIndex: number;
    resolve: (frames: readonly CapturedFrame[]) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>;
  stopTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
  error: Error | null;
}

/**
 * Packets a reusable video capture session keeps. A frame is 68 packets at the firmware geometry
 * (at most 512 for one-line packets), so this covers several requested frames; older packets can
 * no longer complete a frame a waiter needs, and the stream must not grow memory while it stays open.
 */
export const VIDEO_SESSION_MAX_PACKETS = 4096;

/** Complete frames a reusable session keeps for the next capture. A waiter for more keeps as many as it asked for. */
const VIDEO_SESSION_MAX_FRAMES = 64;

/** Shortest interval between two diagnostic records about ignored video datagrams. */
const IGNORED_VIDEO_REPORT_INTERVAL_MS = 10_000;

const KERNAL_IRQ_HANDLER = 0xEA31;
/** Free RAM in page 2 that the KERNAL clears at reset and neither BASIC nor the KERNAL uses. */
const CURSOR_HOLD_ADDRESS = 0x02A7;
/** LDA $D011 : AND #$20 : BEQ +2 : STA $CC : JMP $EA31 */
const CURSOR_HOLD_CODE = [0xAD, 0x11, 0xD0, 0x29, 0x20, 0xF0, 0x02, 0x85, 0xCC, 0x4C, 0x31, 0xEA] as const;

export interface BitmapDisplayResult {
  readonly mode: "hires" | "multicolor";
  readonly bank: number;
  readonly bitmapAddress: string;
  readonly screenAddress: string;
  readonly colorRamAddress: string;
  readonly registers: {
    readonly dd00: number;
    readonly d011: number;
    readonly d016: number;
    readonly d018: number;
    readonly d020: number;
    readonly d021: number;
  };
  /** How the BASIC cursor was kept from changing the picture; absent when the cursor was off. */
  readonly cursorHold?: string;
  readonly warnings?: readonly string[];
  readonly bitmapBytes: number;
  readonly screenBytes: number;
  readonly colorRamBytes: number;
}

export interface SpriteDisplayResult {
  /** VIC bank in use (0-3, bank n starts at n * $4000); the sprite is placed in it. */
  readonly bank: number;
  readonly spriteAddress: string;
  readonly screenAddress: string;
  readonly pointerAddress: string;
  readonly pointerValue: number;
  /** Sprite registers after the write; the VIC bank and screen mode registers are left as they were. */
  readonly registers: {
    readonly dd00: number;
    readonly d011: number;
    readonly d018: number;
    readonly d010: number;
    readonly d015: number;
    readonly d01c: number;
  };
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly color: number;
  readonly multicolour: boolean;
  readonly spriteByteLength: number;
  readonly warnings?: readonly string[];
}

const TEXT_SCREEN_COLUMNS = 40;
const TEXT_SCREEN_ROWS = 25;
const TEXT_SCREEN_SIZE = TEXT_SCREEN_COLUMNS * TEXT_SCREEN_ROWS;
const TEXT_SCREEN_ADDRESS = 0x0400;
const TEXT_COLOR_RAM_ADDRESS = 0xD800;
const SPRITE_DATA_BASE_ADDRESS = 0x2000;
const DEFAULT_TEXT_FOREGROUND = 1;
const DEFAULT_BORDER_COLOR = 6;
const DEFAULT_BACKGROUND_COLOR = 0;
const SPACE_SCREEN_CODE = 0x20;

function validateMemoryRange(address: number, length: number): void {
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
    throw new Error("Address must be within 0x0000 - 0xFFFF");
  }
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error("Length must be greater than zero");
  }
  if (address + length - 1 > 0xffff) {
    throw new Error("Memory range must stay within 0x0000 - 0xFFFF");
  }
}

/** Capability probes use a short timeout so an offline device does not hold the request queue for a full request timeout. */
const CAPABILITY_PROBE_TIMEOUT_MS = 2_000;

/** How a running player was stopped: its interrupt was detached, or the machine was reset because only that stops it. */
type PlayerStop = "detached" | "reset";

interface SidSourceSession {
  compiled: CompileResult;
  bases: number[];
  setup?: SidSourceSetup;
  attachment: boolean;
  stopped: boolean;
  needsMute?: boolean;
}

/**
 * Part of the VICE canvas that a frame covers: the inner area (320 x 200 on a C64, the default), the displayed area (the size
 * of the C64U video stream) or the whole canvas.
 */
export type ViceFrameArea = "inner" | "displayed" | "canvas";

// x64sc 3.10 PAL Display Get (test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.11.json): a 504 x 312 canvas, the displayed
// area (384 x 272) at (104, 15). VICE reports the inner area at YO 51, but its first row is buffer row 50 (monitor_binary.c:1192 and :1270).
const VICE_PAL_CANVAS = { width: 504, height: 312 } as const;
const VICE_PAL_DISPLAYED_AREA = { x: 104, y: 15, width: 384, height: 272 } as const;
const VICE_PAL_INNER_ROW_SHIFT = 1;

/** SID filter mode (bits 4-7) and master volume (bits 0-3). */
const SID_VOLUME_REGISTER = 0xd418;

/** The backend one tool call works on; see C64Client.runOnSelectedBackend. */
interface CallSelection {
  readonly client: C64Client;
  facade: Promise<C64Facade>;
}

const callSelection = new AsyncLocalStorage<CallSelection>();

export class C64Client {
  private readonly baseUrl: string;
  private readonly openVideoSource: OpenDatagramSource | undefined;
  private readonly streamDefaults: StreamOptions;
  /** Group the device streams video to by default, read from its configuration once per facade. */
  private videoGroupCache: { facade: C64Facade; value: { group: string; port: number } } | undefined;
  /** Incremented by every configuration write; a lookup that started before a write must not be cached. */
  private configGeneration = 0;
  /** Why the last attempt to listen for a running video stream failed, or null. */
  private lastVideoListenFailure: string | null = null;
  private readonly clock: (() => number) | undefined;
  private readonly http: HttpClient<unknown>;
  private readonly api: Api<unknown>;
  private readonly allFacades = new Map<DeviceType, Promise<C64Facade>>();
  private readonly warmupPromises = new Map<DeviceType, Promise<boolean>>();
  private readonly greetingDd00Cache = new Map<DeviceType, number>();
  private readonly greetingDd00Warmups = new Map<DeviceType, Promise<number>>();
  private readonly machineInputCapabilityProbes = new Map<DeviceType, Promise<NativeEndpointAvailability>>();
  private c64uVideoCaptureSession: C64uVideoCaptureSession | null = null;
  /** Notes of the call that holds the lock of the stream. */
  private readonly streamNotes: Record<StreamKind, StreamNote[]> = { video: [], audio: [], debug: [] };
  private readonly shutdown = new AbortController();
  /** VICE joyport device ids to restore when a joystick press ends. */
  private readonly viceJoyportSavedDevice = new Map<1 | 2, number>();
  /** Lines that a press holds on a VICE control port, active low; a port without an entry is idle. */
  private readonly viceJoystickLines = new Map<1 | 2, number>();
  private readonly initPromise: Promise<void>;
  private activeType: DeviceType = "c64u";
  /** Backend selected for new tool calls. */
  private selectedFacade!: Promise<C64Facade>;
  private readonly sidsourceSessions = new Map<C64Facade, SidSourceSession>();
  private readonly sidsourceQueue = new WeakMap<C64Facade, Promise<unknown>>();
  private pendingSidSource = 0;
  private sidsourceSwitch?: Promise<void>;

  constructor(baseUrl: string, options: C64ClientOptions = {}) {
    this.baseUrl = baseUrl;
    this.openVideoSource = options.openVideoSource;
    this.streamDefaults = options.streamDefaults ?? {};
    this.clock = options.clock;
    const headers = options.networkPassword ? { "X-Password": options.networkPassword } : undefined;
    // Shares the device queue with the C64U backend: the fallback REST calls made through this client must not overlap its requests.
    this.http = createLoggingHttpClient({ baseURL: baseUrl, timeout: 10_000, headers }, undefined, RequestQueue.forDevice(baseUrl));
    this.api = new Api(this.http);
    const forceC64uFacade = options.forceC64uFacade ?? true;
    if (forceC64uFacade) {
      this.facadePromise = createFacade(undefined, {
        preferredC64uBaseUrl: baseUrl,
        preferredC64uNetworkPassword: options.networkPassword,
      }).then((sel) => sel.facade);
      this.allFacades.set("c64u", this.facadePromise);
      this.initPromise = Promise.resolve();
      return;
    }

    const allFacadesPromise = createAllFacades(undefined, {
      preferredC64uBaseUrl: baseUrl,
      preferredC64uNetworkPassword: options.networkPassword,
    });
    this.facadePromise = allFacadesPromise.then(({ primary }) => primary.facade);
    this.initPromise = allFacadesPromise.then(({ primary, facades }) => {
      const primaryPromise = Promise.resolve(primary.facade);
      this.activeType = primary.selected;
      this.facadePromise = primaryPromise;
      this.allFacades.set(primary.selected, primaryPromise);
      for (const [type, facade] of facades) {
        if (type !== primary.selected) {
          this.allFacades.set(type, Promise.resolve(facade));
        }
      }
    });
  }

  /** Reads give the backend of the running tool call, or the selected one outside a call; writes change the selected one. */
  private get facadePromise(): Promise<C64Facade> {
    return this.currentCallSelection()?.facade ?? this.selectedFacade;
  }

  private set facadePromise(facade: Promise<C64Facade>) {
    this.selectedFacade = facade;
  }

  private currentCallSelection(): CallSelection | undefined {
    const selection = callSelection.getStore();
    return selection?.client === this ? selection : undefined;
  }

  /**
   * Runs one tool call on the backend that is selected now. Every step of the call, including work it awaits
   * later, uses that backend, so a `switchBackend` made by another call cannot retarget it. A switch made
   * inside the call moves the call along.
   */
  runOnSelectedBackend<T>(operation: () => Promise<T>): Promise<T> {
    return callSelection.run({ client: this, facade: this.selectedFacade }, operation);
  }

  /** Moves the running tool call to the selected backend, for a call that selects the backend which is already selected. */
  followSelectedBackend(): void {
    const selection = this.currentCallSelection();
    if (selection) selection.facade = this.selectedFacade;
  }

  private async requireViceBackend(): Promise<ViceBackend> {
    const facade = await this.facadePromise;
    if (facade.type !== "vice") {
      throw new Error("VICE-specific operation requested while connected to Ultimate hardware");
    }
    return facade as ViceBackend;
  }

  async getBackendType(): Promise<DeviceType> {
    return this.getActiveBackendType();
  }

  /**
   * Snapshot the facade currently active for this invocation. A multi-step
   * flow (pause/read/write/resume, or repeated polling) must resolve the
   * facade once and reuse that same instance for every step, so a concurrent
   * `switchBackend` cannot retarget an operation already underway. Calls made
   * through the tool registry are bound as a whole (`runOnSelectedBackend`);
   * pin when the work outlives the call or runs without the registry.
   */
  /** After VICE ended on its own: the sentence for a call that starts its own program, once. */
  async takeViceRestartNotice(): Promise<string | undefined> {
    return (await this.facadePromise).takeRestartNotice?.();
  }

  async pinFacade(): Promise<C64Facade> {
    return this.facadePromise;
  }

  async getActiveBackendType(): Promise<DeviceType> {
    await this.initPromise;
    const selection = this.currentCallSelection();
    return (selection && (await selection.facade).type) ?? this.activeType;
  }

  /** The backend selected for new calls, for callers that have already awaited client initialization. */
  getSelectedBackendType(): DeviceType {
    return this.activeType;
  }

  /**
   * Discover native endpoint availability without changing machine state.
   * `machine:input` has a safe GET probe; `machine:menu_screen` is only
   * distinguishable from an inactive menu once a menu is visible.
   */
  async getNativeEndpointCapabilities(): Promise<NativeEndpointCapabilities> {
    const facade = await this.facadePromise;
    if (facade.type === "vice") {
      return { machineInput: "unavailable", machineMenuScreen: "unavailable" };
    }
    if (facade.type === "u2") {
      return { machineInput: "unavailable", machineMenuScreen: "unknown" };
    }

    let probe = this.machineInputCapabilityProbes.get(facade.type);
    if (!probe) {
      probe = facade.getInputState({ timeoutMs: CAPABILITY_PROBE_TIMEOUT_MS })
        .then(() => "available" as const)
        .catch((error) => isMissingEndpoint(error) ? "unavailable" as const : "unknown" as const);
      this.machineInputCapabilityProbes.set(facade.type, probe);
      // A transport error is not a capability result. Keep confirmed states,
      // but make a later resource read retry rather than poisoning the cache.
      void probe.then((result) => {
        if (result === "unknown" && this.machineInputCapabilityProbes.get(facade.type) === probe) {
          this.machineInputCapabilityProbes.delete(facade.type);
        }
      });
    }
    return { machineInput: await probe, machineMenuScreen: "unknown" };
  }

  getAvailableBackends(): DeviceType[] {
    return Array.from(this.allFacades.keys());
  }

  async prewarmBackends(types?: readonly DeviceType[]): Promise<Record<string, boolean>> {
    return withDiagnosticSpan("client", "prewarm_backends", { types: types ?? null }, async () => {
      await this.initPromise;
      const targets = (types && types.length > 0 ? [...types] : this.getAvailableBackends()).filter(
        (type, index, all) => all.indexOf(type) === index,
      );
      const entries = await Promise.all(targets.map(async (type) => {
        let warmup = this.warmupPromises.get(type);
        if (!warmup) {
          const facadePromise = this.allFacades.get(type);
          if (!facadePromise) {
            throw new Error(`Backend '${type}' is not configured`);
          }
          warmup = facadePromise.then((facade) => facade.ping()).catch(() => false);
          this.warmupPromises.set(type, warmup);
        }
        return [type, await warmup] as const;
      }));
      return Object.fromEntries(entries);
    });
  }

  switchBackend(type: DeviceType, beforeSwitch?: (active: DeviceType) => void): void | Promise<void> {
    const nextFacade = this.allFacades.get(type);
    if (!nextFacade) throw new Error(`Backend '${type}' is not configured`);
    const select = () => {
      if (type !== this.activeType) beforeSwitch?.(this.activeType);
      // Platform state is owned by the caller, which updates global routing.
      this.selectedFacade = nextFacade;
      this.activeType = type;
      this.followSelectedBackend();
      if (type !== "c64u" && this.c64uVideoCaptureSession) {
        void this.releaseVideoCapture().catch(() => {});
      }
      writeDiagnosticEvent("client_switch_backend", { backend: type });
    };
    if (this.sidsourceSwitch || (type !== this.activeType && (this.pendingSidSource || this.sidsourceSessions.size))) {
      const previous = this.sidsourceSwitch;
      const switching = (async () => {
        await previous?.catch(() => {});
        if (type !== this.activeType) {
          const facade = await this.selectedFacade;
          await this.withSidSourceQueue(facade, async () => {
            await this.releaseManagedSidSource(facade);
            select();
          });
        } else {
          this.followSelectedBackend();
        }
      })();
      this.sidsourceSwitch = switching;
      return switching.finally(() => {
        if (this.sidsourceSwitch === switching) this.sidsourceSwitch = undefined;
      });
    }
    select();
  }

  private async withSidSourceQueue<T>(facade: C64Facade, operation: () => Promise<T>): Promise<T> {
    const previous = this.sidsourceQueue.get(facade);
    const running = (previous ?? Promise.resolve()).catch(() => {}).then(operation);
    this.sidsourceQueue.set(facade, running);
    try {
      return await running;
    } finally {
      if (this.sidsourceQueue.get(facade) === running) this.sidsourceQueue.delete(facade);
    }
  }

  private async replaceSidSource<T>(facade: C64Facade, operation: () => Promise<T>): Promise<T> {
    return this.withSidSourceQueue(facade, async () => {
      await this.releaseManagedSidSource(facade);
      try {
        return await operation();
      } finally {
        this.forgetSidState(facade);
      }
    });
  }

  async playSidSource(
    doc: ParsedSidSource, compiled: CompileResult,
    options: { configure?: boolean; sid?: Uint8Array; facade?: C64Facade } = {},
  ): Promise<RunBasicResult> {
    this.pendingSidSource++;
    try {
      // Pin before queuing; a completed concurrent switch must not retarget a score.
      const selected = this.selectedFacade;
      const facade = options.facade ?? await this.facadePromise;
      if (this.sidsourceSwitch || selected !== this.selectedFacade || facade !== await selected) {
        throw new Error("The backend changed before SIDSOURCE playback could start");
      }
      return await this.withSidSourceQueue(facade, async () => {
        const ultimatePrg = facade.type !== "vice" && !options.sid;
        const oldSession = this.sidsourceSessions.get(facade);
        const start = ultimatePrg ? await this.sidsourceStartKind(facade, oldSession) : "reset";
        await this.releaseManagedSidSource(facade);
        if (start === "legacy") await facade.writeMemory(0x0314, Uint8Array.of(0x31, 0xea));
        if (doc.cpu === "turbo" && compiled.requiresTurbo && facade.type === "vice") {
          throw new Error("This SIDSOURCE score needs Ultimate turbo. VICE runs the player at stock CPU speed.");
        }
        if (compiled.requiresTurbo && options.sid) {
          throw new Error("This SIDSOURCE score needs turbo. Use PRG playback to enable the turbo register.");
        }
        const setup = await prepareSidSourceSetup(facade, doc, options.configure === true);
        const session: SidSourceSession = {
          compiled, setup, bases: doc.sids.map((sid) => sid.address), attachment: !!options.sid, stopped: true,
        };
        const managed = ultimatePrg || setup || sidsourceNeedsMap(doc) || doc.cpu || doc.samples;
        if (managed) this.sidsourceSessions.set(facade, session);
        this.forgetSidState(facade);
        try {
          await setup?.apply();
          session.stopped = false;
          const result = options.sid ? await facade.sidplayAttachment(options.sid)
            : start === "reset" ? await facade.runPrg(compiled.prg)
            : await this.withKeyboardLock(facade, async () => {
                if (!await keyboardIdle(facade)) return facade.runPrg(compiled.prg);
                if (!setup?.clearsUltimateSidWindows) {
                  const mapped = await readUltimateSidWindows(facade);
                  await clearUltimateSidWindows(facade, [...mapped, ...(oldSession?.bases ?? []), ...session.bases]);
                }
                await dmaStartSidSource(facade, compiled.prg, compiled.entryAddress);
                return { success: true, details: { launch: "dma_sys" } };
              });
          if (!result.success) await this.releaseManagedSidSource(facade);
          return result;
        } catch (error) {
          try {
            await this.releaseManagedSidSource(facade);
          } catch (cleanup) {
            throw new Error(`${(error as Error).message}; SIDSOURCE cleanup failed: ${(cleanup as Error).message}`);
          }
          throw error;
        }
      });
    } finally {
      this.pendingSidSource--;
    }
  }

  private async sidsourceStartKind(facade: C64Facade, session?: SidSourceSession): Promise<"reset" | "ready" | "owned" | "legacy"> {
    if (this.pauseStates.get(facade)?.explicit) return "reset";
    try {
      const handler = await irqVector(facade);
      if (handler === BASIC_IRQ) return await basicReady(facade) ? "ready" : "reset";
      if (!await keyboardIdle(facade)) return "reset";
      // Such a player goes on until the machine is reset, so no program may be written over it.
      if (await loadedPlayerOwnsMachine(facade)) return "reset";
      if (session && !session.stopped && !session.attachment && handler === session.compiled.irqAddress) return "owned";
      // An unmanaged digi player could still own CIA2. Only recognize the legacy
      // IRQ stub when no custom NMI vector needs to be detached.
      if (await isSidSourceIrq(facade, handler)) {
        const nmi = await facade.readMemory(0x0318, 2);
        if (nmi[0] === 0x47 && nmi[1] === 0xfe) return "legacy";
      }
    } catch {
      // A missing or unreadable editor state cannot establish a safe DMA launch.
    }
    return "reset";
  }

  /** One monitor connection for a whole scenario run, with nothing else interleaved (see ViceBackend.withExclusiveMonitor). */
  async viceExclusiveMonitor<T>(
    fn: (client: ViceClient, tools: ExclusiveMonitorTools) => Promise<T>,
  ): Promise<T> {
    const backend = await this.requireViceBackend();
    return backend.withExclusiveMonitor(fn);
  }

  /** Runs `fn` on a VICE of its own that is stopped afterwards; see ViceBackend.withSecondEmulator. */
  async viceSecondEmulator<T>(options: { readonly args?: readonly string[]; readonly changesDisks?: boolean }, fn: (client: ViceClient, tools: ExclusiveMonitorTools) => Promise<T>): Promise<T> {
    return (await this.requireViceBackend()).withSecondEmulator(options, fn);
  }

  /** Runs several monitor commands in one stop of the CPU; the CPU is left as it was found. */
  async viceInspect<T>(fn: (client: ViceClient, saveSnapshot: (file: string) => Promise<void>) => Promise<T>): Promise<T> {
    const backend = await this.requireViceBackend();
    return backend.withMonitor((client) => client.withCiaTimers("skip", () => fn(client, (file) => backend.saveSnapshot(client, file))));
  }

  /** VICE runs on this machine, so a snapshot file that it writes can be read here. */
  async viceRunsHere(): Promise<boolean> {
    return (await this.requireViceBackend()).runsHere;
  }

  /** Runs `fn` with control of the CPU (a trace or a trial run); see ViceBackend.controlCpu. */
  async viceControlCpu<T>(fn: (client: ViceClient, cpu: CpuControl) => Promise<T>): Promise<T> {
    return (await this.requireViceBackend()).controlCpu(fn);
  }

  private async withViceMonitor<T>(fn: (client: ViceClient) => Promise<T>): Promise<T> {
    const backend = await this.requireViceBackend();
    return backend.withMonitor(fn);
  }

  /**
   * Generate a BASIC program that opens the printer (device 4), prints the provided text,
   * and closes the channel. Assumes Commodore MPS (PETSCII) by default.
   */
  async printTextOnPrinterAndRun(options: {
    text: string;
    target?: "commodore" | "epson"; // default: commodore
    secondaryAddress?: 0 | 7; // MPS only; 0 = upper/graphics, 7 = lower/upper
    formFeed?: boolean; // if true, send FF (CHR$(12)) at end
  }): Promise<RunBasicResult> {
    const program = buildPrinterBasicProgram(options);
    return this.uploadAndRunBasic(program);
  }

  /**
   * Generate and run a Commodore MPS Bit Image Mode (BIM) program for one bitmap row,
   * optionally repeated.
   */
  async printBitmapOnCommodoreAndRun(options: {
    columns: number[];
    repeats?: number;
    useSubRepeat?: number; // if provided, uses BIM SUB to repeat next byte
    secondaryAddress?: 0 | 7;
    ensureMsb?: boolean; // default true (set bit7)
    formFeed?: boolean; // default true: the form feed writes the page of PNG output
  }): Promise<RunBasicResult> {
    const program = buildCommodoreBitmapBasicProgram(options);
    return this.uploadAndRunBasic(program);
  }

  /**
   * Generate and run an Epson FX ESC/P bitmap program for one row (repeated lines).
   */
  async printBitmapOnEpsonAndRun(options: {
    columns: number[];
    mode?: "K" | "L" | "Y" | "Z" | "*";
    density?: number; // used with '*'
    repeats?: number;
    timesPerLine?: number;
    formFeed?: boolean; // default true: the form feed writes the page of PNG output
  }): Promise<RunBasicResult> {
    const program = buildEpsonBitmapBasicProgram(options);
    return this.uploadAndRunBasic(program);
  }

  /**
   * Generate and run a Commodore MPS DLL (custom characters) program. On emulator this
   * is ignored but we still verify generation and transmission.
   */
  async defineCustomCharsOnCommodoreAndRun(options: {
    firstChar: number; // 33..126
    chars: Array<{ a?: 0 | 1; columns: number[] }>; // 11 columns per char
    secondaryAddress?: 0 | 7;
    formFeed?: boolean; // default true: the form feed writes the page of PNG output
  }): Promise<RunBasicResult> {
    const program = buildCommodoreDllBasicProgram(options);
    return this.uploadAndRunBasic(program);
  }

  async uploadAndRunBasic(program: string): Promise<RunBasicResult> {
    return withDiagnosticSpan("client", "upload_run_basic", { programLength: program.length }, async () => {
      const prg = basicToPrg(program);
      return this.runPrg(prg);
    });
  }

  /**
   * Render a sprite directly by writing sprite data, screen memory, and VIC-II registers.
   */
  async generateAndRunSpritePrg(options: {
    spriteBytes: Uint8Array | Buffer;
    spriteIndex?: number;
    x?: number;
    y?: number;
    color?: number;
    multicolour?: boolean;
    dataAddress?: number;
  }): Promise<RunBasicResult> {
    return this.displaySprite(options);
  }

  /**
   * Build a BASIC program that draws a PETSCII screen (optionally set border/bg colours),
   * then upload and run it.
   */
  async renderPetsciiScreenAndRun(options: {
    text: string;
    borderColor?: number;
    backgroundColor?: number;
  }): Promise<RunBasicResult> {
    const program = buildPetsciiScreenBasic(options);
    return this.uploadAndRunBasic(program);
  }

  async renderGreetingScreen(options: {
    readonly message: string;
    readonly borderColor?: number;
    readonly backgroundColor?: number;
  }): Promise<RunBasicResult> {
    return withDiagnosticSpan("client", "render_greeting_screen", { messageLength: options.message.length }, async () => {
      try {
        const facade = await this.facadePromise;
        const currentDd00 = await this.getGreetingDd00(facade.type, facade);
        const textRegisters = buildVicTextRegisters({
          currentDd00,
          borderColor: options.borderColor ?? DEFAULT_BORDER_COLOR,
          backgroundColor: options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR,
        });
        const { screenRam, rows, warnings } = buildGreetingScreenRam(options.message);
        const colorRam = new Uint8Array(TEXT_SCREEN_SIZE).fill(DEFAULT_TEXT_FOREGROUND);

        const writes = [
          { address: TEXT_SCREEN_ADDRESS, bytes: screenRam },
          { address: TEXT_COLOR_RAM_ADDRESS, bytes: colorRam },
          { address: 0xDD00, bytes: Uint8Array.of(textRegisters.dd00) },
          { address: 0xD011, bytes: Uint8Array.of(textRegisters.d011) },
          { address: 0xD016, bytes: Uint8Array.of(textRegisters.d016) },
          { address: 0xD018, bytes: Uint8Array.of(textRegisters.d018) },
          { address: 0xD020, bytes: Uint8Array.of(textRegisters.d020) },
          { address: 0xD021, bytes: Uint8Array.of(textRegisters.d021) },
        ] as const;

        if (typeof facade.writeMemoryBlocks === "function") {
          await facade.writeMemoryBlocks(writes);
        } else {
          for (const write of writes) {
            await facade.writeMemory(write.address, write.bytes);
          }
        }

        return {
          success: true,
          details: {
            mode: "direct_screen_write",
            screenAddress: `$${this.formatAddress(TEXT_SCREEN_ADDRESS)}`,
            colorRamAddress: `$${this.formatAddress(TEXT_COLOR_RAM_ADDRESS)}`,
            registers: textRegisters,
            message: options.message,
            rows,
            ...(warnings.length > 0 ? { warnings } : {}),
          },
        };
      } catch (error) {
        return {
          success: false,
          details: this.normaliseError(error),
        };
      }
    });
  }

  /**
   * Shows a sprite in the VIC bank and screen mode the machine currently uses: it writes the
   * 64-byte sprite block, its pointer and the sprite's own registers, and leaves $DD00, $D011,
   * $D016, $D018 and the colours alone. `dataAddress` (a multiple of 64 inside the current bank)
   * chooses where the block goes; by default it goes to bank + $2000, $3000 or $0800 (+ 64 per
   * sprite index), the first one clear of the screen, character set and bitmap in use.
   */
  async displaySprite(options: {
    readonly spriteBytes: Uint8Array | Buffer;
    readonly spriteIndex?: number;
    readonly x?: number;
    readonly y?: number;
    readonly color?: number;
    readonly multicolour?: boolean;
    readonly dataAddress?: number;
  }): Promise<RunBasicResult & { details?: SpriteDisplayResult | unknown }> {
    try {
      const index = Math.max(0, Math.min(7, Math.floor(options.spriteIndex ?? 0)));
      const x = Math.max(0, Math.min(511, Math.floor(options.x ?? 100)));
      const y = Math.max(0, Math.min(255, Math.floor(options.y ?? 100)));
      const color = normaliseColorNibble(options.color ?? 1);
      const multicolour = options.multicolour === true;
      const spriteBytes = Buffer.from(options.spriteBytes);
      if (spriteBytes.length !== 63) {
        throw new Error("spriteBytes must be exactly 63 bytes");
      }

      const spriteSlot = Buffer.alloc(64, 0x00);
      spriteBytes.copy(spriteSlot, 0, 0, 63);

      const facade = await this.facadePromise;
      const warnings: string[] = [];
      // $D010-$D01C in one read; it stops before the collision registers $D01E/$D01F, which clear when read.
      let vic: Uint8Array | undefined;
      let dd00: number | undefined;
      try {
        dd00 = (await this.readMemoryRaw(0xDD00, 1, facade, "io"))[0];
        vic = await this.readMemoryRaw(0xD010, 13, facade, "io");
      } catch (error) {
        warnings.push(`The VIC registers could not be read (${error instanceof Error ? error.message : String(error)}); the default screen at $0400 in bank 0 was assumed.`);
      }
      const reg = (address: number): number => vic?.[address - 0xD010] ?? 0;
      const layout = screenLayoutFromRegisters(vic ? reg(0xD018) : undefined, dd00);
      const screenAddress = layout.baseAddress;
      const bankBase = screenAddress & 0xC000;
      const bank = bankBase >> 14;
      const d011 = reg(0xD011);
      const d018 = layout.registers ? reg(0xD018) : 0x14;

      const spriteAddress = options.dataAddress === undefined
        ? defaultSpriteDataAddress(bankBase, index, { screenAddress, d011, d018 })
        : checkedSpriteDataAddress(options.dataAddress, bankBase);
      const pointerAddress = screenAddress + 0x03F8 + index;
      if (pointerAddress >= 0xD000 && pointerAddress <= 0xDFFF) {
        throw new Error(`The screen at $${hex4(screenAddress)} lies under the I/O area, so its sprite pointer at $${hex4(pointerAddress)} cannot be written.`);
      }
      const pointerValue = (spriteAddress & 0x3FFF) >> 6;
      const bitMask = 1 << index;
      const d010 = (reg(0xD010) & ~bitMask) | (x > 0xFF ? bitMask : 0);
      const d015 = reg(0xD015) | bitMask;
      const d01c = (reg(0xD01C) & ~bitMask) | (multicolour ? bitMask : 0);

      await this.writeBlocks(facade, [
        { address: spriteAddress, bytes: spriteSlot },
        { address: pointerAddress, bytes: Uint8Array.of(pointerValue) },
        { address: 0xD000 + index * 2, bytes: Uint8Array.of(x & 0xFF, y) },
        { address: 0xD010, bytes: Uint8Array.of(d010) },
        { address: 0xD015, bytes: Uint8Array.of(d015) },
        { address: 0xD01C, bytes: Uint8Array.of(d01c) },
        { address: 0xD027 + index, bytes: Uint8Array.of(color) },
      ]);

      return {
        success: true,
        details: {
          bank,
          spriteAddress: `$${this.formatAddress(spriteAddress)}`,
          screenAddress: `$${this.formatAddress(screenAddress)}`,
          pointerAddress: `$${this.formatAddress(pointerAddress)}`,
          pointerValue,
          registers: { dd00: dd00 ?? 0, d011, d018, d010, d015, d01c },
          index,
          x,
          y,
          color,
          multicolour,
          spriteByteLength: spriteBytes.length,
          ...(warnings.length > 0 ? { warnings } : {}),
        } satisfies SpriteDisplayResult,
      };
    } catch (error) {
      return {
        success: false,
        details: this.normaliseError(error),
      };
    }
  }

  /** Writes blocks in order: one call when the backend can batch them, else one write per block. */
  private async writeBlocks(facade: C64Facade, blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>): Promise<void> {
    if (typeof facade.writeMemoryBlocks === "function") {
      await facade.writeMemoryBlocks(blocks);
      return;
    }
    for (const block of blocks) {
      await facade.writeMemory(block.address, block.bytes);
    }
  }

  async displayBitmap(bitmap: PreparedVicBitmap, options?: {
    readonly bitmapAddress?: number;
    readonly screenAddress?: number;
  }): Promise<RunBasicResult & { details?: BitmapDisplayResult | unknown }> {
    try {
      // An FLI picture lives only while a program switches the screen RAM on every raster line, so that program is run.
      if (bitmap.fli || (bitmap.mode !== "hires" && bitmap.mode !== "multicolor")) {
        const run = await this.runPrg(buildViewerPrg(bitmap));
        return { ...run, details: run.success ? { mode: bitmap.mode } : run.details };
      }
      const mode = bitmap.mode;
      const layout = resolveVicBitmapMemoryLayout(
        options?.bitmapAddress ?? 0x2000,
        options?.screenAddress ?? 0x0400,
      );
      const facade = await this.facadePromise;
      let currentDd00 = 0;
      try {
        const dd00 = await this.readMemoryRaw(0xDD00, 1, facade, "io");
        currentDd00 = dd00[0] ?? 0;
      } catch {
        currentDd00 = 0;
      }

      const registers = buildVicBitmapRegisters(layout, {
        mode,
        backgroundColor: bitmap.backgroundColor,
        borderColor: bitmap.borderColor,
        currentDd00,
      });

      const cursor = await this.bitmapCursorHold(facade, mode, layout);
      const cells = [
        { address: layout.screenAddress, bytes: bitmap.screenRam },
        { address: layout.colorRamAddress, bytes: bitmap.colorRam },
      ];
      const d011 = { address: 0xD011, bytes: Uint8Array.of(registers.d011) };
      // Data first, then the registers that make the VIC-II show it. The cursor hold works only while $D011 selects
      // bitmap mode, so with it the cells that the cursor can change follow the hold and $D011.
      await this.writeBlocks(facade, [
        { address: layout.bitmapAddress, bytes: bitmap.bitmapData },
        ...(cursor.blocks.length > 0 ? [...cursor.blocks, d011, ...cells] : cells),
        { address: 0xDD00, bytes: Uint8Array.of(registers.dd00) },
        ...(cursor.blocks.length > 0 ? [] : [d011]),
        { address: 0xD016, bytes: Uint8Array.of(registers.d016) },
        { address: 0xD018, bytes: Uint8Array.of(registers.d018) },
        { address: 0xD020, bytes: Uint8Array.of(registers.d020, registers.d021) },
      ]);

      return {
        success: true,
        details: {
          mode: bitmap.mode,
          bank: layout.bank,
          bitmapAddress: `$${this.formatAddress(layout.bitmapAddress)}`,
          screenAddress: `$${this.formatAddress(layout.screenAddress)}`,
          colorRamAddress: `$${this.formatAddress(layout.colorRamAddress)}`,
          registers,
          bitmapBytes: bitmap.bitmapData.length,
          screenBytes: bitmap.screenRam.length,
          colorRamBytes: bitmap.colorRam.length,
          ...(cursor.note !== undefined ? { cursorHold: cursor.note } : {}),
          ...(cursor.warning !== undefined ? { warnings: [cursor.warning] } : {}),
        } satisfies BitmapDisplayResult,
      };
    } catch (error) {
      return {
        success: false,
        details: this.normaliseError(error),
      };
    }
  }

  /**
   * At the READY prompt (and in INPUT) the KERNAL interrupt handler blinks the cursor: it inverts the screen code at the
   * cursor and writes the colour RAM below it. In bitmap mode those bytes are the colours of an 8x8 cell. The editor
   * loop rewrites the blink switch $CC on every pass, so a write to $CC does not last; instead a short handler in front
   * of $EA31 sets $CC in every interrupt while $D011 selects bitmap mode. In text mode the cursor blinks as before.
   */
  private async bitmapCursorHold(facade: C64Facade, mode: PreparedVicBitmap["mode"], layout: { readonly screenAddress: number }): Promise<{
    readonly blocks: ReadonlyArray<{ address: number; bytes: Uint8Array }>;
    readonly note?: string;
    readonly warning?: string;
  }> {
    try {
      if ((await facade.readMemory(0x00CC, 1))[0] !== 0) return { blocks: [] };
      const editorScreen = (await facade.readMemory(0x0288, 1))[0]! << 8;
      if (mode === "hires" && editorScreen !== layout.screenAddress) return { blocks: [] };
      const vector = await facade.readMemory(0x0314, 2);
      const irq = vector[0]! | (vector[1]! << 8);
      const code = await facade.readMemory(CURSOR_HOLD_ADDRESS, CURSOR_HOLD_CODE.length);
      const present = CURSOR_HOLD_CODE.every((byte, index) => code[index] === byte);
      const note = `The cursor does not blink while bitmap mode is on, because it would change the picture: the interrupt vector $0314 points to a short handler at $${hex4(CURSOR_HOLD_ADDRESS)}. A reset or RUN/STOP+RESTORE removes it.`;
      if (irq === CURSOR_HOLD_ADDRESS && present) return { blocks: [], note };
      if (irq === KERNAL_IRQ_HANDLER && (present || code.every((byte) => byte === 0))) {
        return {
          blocks: [
            { address: CURSOR_HOLD_ADDRESS, bytes: Uint8Array.from(CURSOR_HOLD_CODE) },
            { address: 0x0314, bytes: Uint8Array.of(CURSOR_HOLD_ADDRESS & 0xFF, CURSOR_HOLD_ADDRESS >> 8) },
          ],
          note,
        };
      }
    } catch {
      return { blocks: [] };
    }
    return {
      blocks: [],
      warning: `The cursor is on, and its blinking may change the colours of one 8x8 cell of the picture. It was not stopped, because the interrupt vector $0314 or the memory at $${hex4(CURSOR_HOLD_ADDRESS)} is in use. Run a program that does not wait for input before render_bitmap to avoid it.`,
    };
  }

  /**
   * Assemble, load, and execute a pure machine-code program. Loading a PRG
   * with LOAD+RUN (the generic path used by {@link runPrg}) is only correct
   * for tokenized BASIC text: RUN misinterprets raw 6510 opcodes as BASIC
   * tokens, and setting BASIC's TXTTAB/VARTAB/ARYTAB/STREND to the code
   * range corrupts the workspace. Instead this loads the assembled bytes
   * without running them, then types `SYS <entry>` to transfer control
   * to the entry point: the target of a leading SYS stub at $0801, or else
   * the first assembled instruction.
   */
  async uploadAndRunAsm(
    program: string,
    assembledProgram?: ReturnType<typeof assemblyToPrgDetailed>,
    /** Called when the program is in memory and has not started yet: what is read here, the program cannot have changed. */
    onLoaded?: () => Promise<void>,
  ): Promise<RunBasicResult> {
    try {
      const assembled = assembledProgram ?? assemblyToPrgDetailed(program);
      const prg = Buffer.from(assembled.prg);
      if (prg.length < 2) {
        return { success: false, details: { message: "Assembled program produced no output" } };
      }
      const entryAddress = assembled.entryAddress;
      if (prg.readUInt16LE(0) === 0x0801 && prgEntryAddress(prg) === 0x0801) {
        // Loading makes BASIC relink $0801 as program lines, which overwrites raw code there.
        return {
          success: false,
          details: {
            message: "Machine code at $0801 is overwritten when BASIC relinks the loaded program. Omit the origin to get a BASIC SYS stub automatically, start the code with a BASIC SYS line, or assemble at another address such as $C000.",
          },
        };
      }
      const problem = sysEntryProblem(entryAddress);
      if (problem) return { success: false, details: { message: problem } };
      const facade = await this.facadePromise;
      const loadResult = await this.replaceSidSource(facade, () => facade.loadPrg(prg));
      if (!loadResult.success) {
        return { success: false, details: loadResult.details };
      }
      await onLoaded?.();
      const sysCommand = Buffer.from(`SYS${entryAddress}\r`, "ascii");
      const injectResult = await this.injectKeyboardQueue(sysCommand, { pinnedFacade: facade, entry: entryAddress });
      const keyboard = injectResult.status === undefined
        ? undefined
        : {
            status: injectResult.status,
            ...(injectResult.pending === undefined ? {} : { pending: injectResult.pending }),
            ...(injectResult.stoppedAt === undefined ? {} : { stoppedAt: injectResult.stoppedAt }),
          };
      if (injectResult.status === "stopped") {
        // A checkpoint hit while SYS was typed: the program is loaded but was not started.
        return {
          success: false,
          details: {
            message: `The program was loaded, but typing SYS${entryAddress} was stopped by a checkpoint${injectResult.stoppedAt === undefined ? "" : ` at $${injectResult.stoppedAt.toString(16).toUpperCase().padStart(4, "0")}`}; it was not started.`,
            started: false,
            load: loadResult.details,
            entryAddress,
            delivered: injectResult.delivered,
            keyboard,
          },
        };
      }
      return {
        success: true,
        details: { load: loadResult.details, entryAddress, delivered: injectResult.delivered, ...(keyboard ? { keyboard } : {}) },
      };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async runPrg(prg: Uint8Array | Buffer, pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.runPrg(prg));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async loadPrg(prg: Uint8Array | Buffer): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.loadPrg(prg));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  /** Upload a SID binary and instruct firmware to play it (attachment mode). */
  async sidplayAttachment(sid: Uint8Array | Buffer, options?: { songnr?: number; songlengths?: Uint8Array | Buffer }): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.sidplayAttachment(sid, options));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async loadPrgFile(path: string): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.loadPrgFile(path));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async runPrgFile(path: string): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.runPrgFile(path));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async runCrtFile(path: string): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.runCrtFile(path));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  /** Uploads a cartridge image and runs it. */
  async runCrt(crt: Uint8Array | Buffer): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      if (!facade.runCrt) throw new Error("Uploading a CRT image is not supported by the selected backend");
      const res = await this.replaceSidSource(facade, () => facade.runCrt!(crt));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async sidplayFile(path: string, songnr?: number): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.sidplayFile(path, songnr));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async modplayFile(path: string): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      if (!facade.modplayFile) throw new Error("modplay not supported by selected backend");
      const res = await this.replaceSidSource(facade, () => facade.modplayFile!(path));
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async readScreen(): Promise<string> {
    return (await this.readScreenDetailed()).text;
  }

  /**
   * Reads the text screen where the VIC-II currently shows it: the screen
   * base comes from $D018 bits 4-7 and the VIC bank from $DD00 bits 0-1, and
   * $D018 bit 1 selects the lower-case character set. Reads of both registers
   * that fail, or that both return $00 (not a usable VIC state), fall back to
   * the default $0400 and the upper-case set.
   */
  async readScreenDetailed(): Promise<{ text: string; baseAddress: number; charset: "upper" | "lower"; registers?: { d018: number; dd00: number }; bitmap?: true; reverse?: string }> {
    return withDiagnosticSpan("client", "read_screen", {}, async () => {
      const facade = await this.facadePromise;
      if (facade.readScreenState) {
        const state = await facade.readScreenState();
        const text = screenCodesToAscii(state.bytes, { columns: 40, rows: 25, charset: state.charset });
        return { text, baseAddress: state.baseAddress, charset: state.charset, ...(state.registers ? { registers: { ...state.registers } } : {}), ...screenRemarks(state.bytes, state.d011) };
      }
      let baseAddress = 0x0400;
      let charset: "upper" | "lower" = "upper";
      let registers: { d018: number; dd00: number } | undefined;
      let d011: number | undefined;
      try {
        d011 = (await this.readMemoryRaw(0xd011, 1, facade))[0];
        const d018 = (await this.readMemoryRaw(0xd018, 1, facade))[0];
        const dd00 = (await this.readMemoryRaw(0xdd00, 1, facade))[0];
        const layout = screenLayoutFromRegisters(d018, dd00);
        baseAddress = layout.baseAddress;
        charset = layout.charset;
        if (layout.registers) registers = { ...layout.registers };
      } catch {
        // Keep the defaults when the VIC registers cannot be read.
      }
      const length = Math.min(0x03e8, 0x10000 - baseAddress);
      // All reads use the facade resolved above, so a backend switch cannot mix two machines.
      const bytes = await this.readMemoryRaw(baseAddress, length, facade);
      const text = screenCodesToAscii(bytes, { columns: 40, rows: 25, charset });
      return { text, baseAddress, charset, ...(registers ? { registers } : {}), ...screenRemarks(bytes, d011) };
    });
  }

  /** Whether the VIC-II shows a bitmap at this moment ($D011 bit 5), so that the text screen is not visible. */
  async showsBitmap(): Promise<boolean> {
    const facade = await this.facadePromise;
    const bytes = facade.readMemoryView ? await facade.readMemoryView("io", 0xd011, 1) : await this.readMemoryRaw(0xd011, 1, facade);
    return (bytes[0]! & 0x20) !== 0;
  }

  async reset(): Promise<{ success: boolean; details?: unknown }> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.reset());
      if (!res.success) return { success: res.success, details: res.details };
      if (facade.type === "vice" || !this.pauseStateFor(facade).explicit) {
        this.clearExplicitPause(facade);
        return { success: res.success, details: res.details };
      }
      return await this.resumeAfterUltimateReset(facade, res);
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  /**
   * On Ultimate hardware a reset issued while the machine is paused leaves the
   * CPU stopped until a resume is sent (a reboot does not). Send the resume so
   * the machine runs again, then clear the explicit-pause flag. If a running
   * tool call still holds an owned pause, the machine stays paused for that
   * call and its release sends the resume. If the resume fails, the explicit
   * pause stays recorded because the CPU is still stopped, and the result
   * carries a warning.
   */
  private async resumeAfterUltimateReset(facade: C64Facade, res: RunBasicResult): Promise<{ success: boolean; details?: unknown }> {
    const state = this.pauseStateFor(facade);
    if (state.depth > 0) {
      state.explicit = false;
      return { success: res.success, details: res.details };
    }
    // Pause acquisition and explicit pause wait on resetResume, so no pause can be skipped
    // against the explicit flag while this resume is pending and then lose it when the flag clears.
    const pendingResume = facade.resume().catch((error): RunBasicResult => ({ success: false, details: this.normaliseError(error) }));
    state.resetResume = pendingResume;
    let resumed: RunBasicResult;
    try { resumed = await pendingResume; } finally { if (state.resetResume === pendingResume) state.resetResume = undefined; }
    if (resumed.success) {
      state.explicit = false;
      return { success: res.success, details: res.details };
    }
    const base = res.details && typeof res.details === "object" && !Array.isArray(res.details) ? res.details as Record<string, unknown> : { response: res.details };
    return {
      success: res.success,
      details: {
        ...base,
        warning: "The reset succeeded, but the machine was paused and could not be resumed afterwards, so the CPU may still be stopped. Run c64_system resume.",
        resumeError: resumed.details,
      },
    };
  }

  async reboot(): Promise<{ success: boolean; details?: unknown }> {
    try {
      const facade = await this.facadePromise;
      const res = await this.replaceSidSource(facade, () => facade.reboot());
      if (res.success) this.clearExplicitPause(facade);
      return { success: res.success, details: res.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async readMemory(addressInput: string, lengthInput: string, pinnedFacade?: C64Facade, view?: MemoryView): Promise<MemoryReadResult> {
    try {
      const resolved = resolveAddressSymbol(addressInput);
      const address = resolved ?? this.parseNumeric(addressInput);
      const length = this.parseNumeric(lengthInput);
      validateMemoryRange(address, length);

      const rawBytes = await this.readMemoryRaw(address, length, pinnedFacade, view);
      const bytes = rawBytes.slice(0, length);

      return {
        success: true,
        data: this.bytesToHex(bytes),
        details: {
          address: this.formatAddress(address),
          length,
        },
      };
    } catch (error) {
      return {
        success: false,
        details: this.normaliseError(error),
      };
    }
  }

  async writeMemory(addressInput: string, bytesInput: string, pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const resolved = resolveAddressSymbol(addressInput);
      const address = resolved ?? this.parseNumeric(addressInput);
      const dataBuffer = this.hexStringToBuffer(bytesInput);
      validateMemoryRange(address, dataBuffer.length);

      // Prefer PUT with hex data for up to 128 bytes; fall back to POST binary for larger writes
      const addrStr = this.formatAddress(address);
      try {
        const facade = pinnedFacade ?? await this.facadePromise;
        await facade.writeMemory(address, dataBuffer);
        const volumeByte = dataBuffer[SID_VOLUME_REGISTER - address];
        if (volumeByte !== undefined) this.sidVolume.set(facade, volumeByte);
        return {
          success: true,
          details: {
            address: addrStr,
            bytes: this.bytesToHex(dataBuffer),
          },
        };
      } catch (facadeError) {
        if (!(facadeError instanceof Error) || (facadeError as any).code !== "UNSUPPORTED") {
          throw facadeError;
        }
      }

      let response: unknown;
      if (dataBuffer.length <= 128) {
        const put = await this.api.v1.machineWritememUpdate(":writemem", {
          address: addrStr,
          data: this.bytesToHex(dataBuffer, false),
        });
        response = put.data;
      } else {
        const post = await this.api.v1.machineWritememCreate(
          ":writemem",
          { address: addrStr },
          Buffer.from(dataBuffer) as unknown as File,
          { headers: { "Content-Type": "application/octet-stream" } },
        );
        response = post.data;
      }

      return {
        success: true,
        details: {
          address: addrStr,
          bytes: this.bytesToHex(dataBuffer),
          response,
        },
      };
    } catch (error) {
      return {
        success: false,
        details: this.normaliseError(error),
      };
    }
  }

  // --- SID/Music helpers ---

  /**
   * Writes $D418. Its low nibble is the volume; bits 4-6 select the low-, band- and high-pass
   * filter and bit 7 turns voice 3 off. The register is write-only, so the upper bits cannot be
   * kept: they are `filterMode` (0-15, bit 0 = low-pass ... bit 3 = voice 3 off), or 0, which
   * switches the filter modes off. The result states the value written.
   */
  async sidSetVolume(volume: number, pinnedFacade?: C64Facade, options?: { readonly filterMode?: number }): Promise<RunBasicResult> {
    const clamped = Math.max(0, Math.min(15, Math.floor(volume)));
    const filterMode = options?.filterMode === undefined ? undefined : Math.max(0, Math.min(15, Math.floor(options.filterMode)));
    const value = ((filterMode ?? 0) << 4) | clamped;
    const result = await this.writeMemory("$D418", this.bytesToHex(Uint8Array.of(value)), pinnedFacade);
    if (!result.success) return result;
    this.sidVolume.set(pinnedFacade ?? await this.facadePromise, value);
    const details = (result.details && typeof result.details === "object" ? result.details : {}) as Record<string, unknown>;
    return {
      ...result,
      details: {
        ...details,
        value,
        ...(filterMode === undefined
          ? { notice: "$D418 is write-only, so its filter mode bits 4-7 were set to 0: a low-, band- or high-pass filter in use is now off and voice 3 is on." }
          : {}),
      },
    };
  }

  async sidReset(hard = false): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      // Unhooking a running SIDSOURCE player is best-effort: a failed read must not stop the SID being silenced.
      const stop = await this.withSidSourceQueue(facade, async () =>
        await this.releaseManagedSidSource(facade) ?? await this.stopSidSourceIrqPlayer(facade).catch(() => undefined));
      const stopped = stop ? { details: { stoppedSidSourcePlayer: true, ...(stop === "reset" ? { machineReset: true } : {}) } } : {};
      this.sidControl.delete(facade);
      if (hard) {
        const span = 0x19;
        await this.writeBlocks(facade, [
          { address: 0xd400, bytes: Buffer.alloc(span, 0xff) },
          { address: 0xd400, bytes: Buffer.alloc(span, 0x00) },
        ]);
        this.sidVolume.set(facade, 0);
        return { success: true, ...stopped };
      }
      // Gate and waveform off on all three voices, then volume 0, in one batch.
      await this.writeBlocks(facade, [
        { address: 0xd404, bytes: Uint8Array.of(0x00) },
        { address: 0xd40b, bytes: Uint8Array.of(0x00) },
        { address: 0xd412, bytes: Uint8Array.of(0x00) },
        { address: 0xd418, bytes: Uint8Array.of(0x00) },
      ]);
      this.sidVolume.set(facade, 0);
      return { success: true, ...stopped };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  /**
   * A SIDSOURCE PRG keeps playing from the IRQ after the SID is silenced. Its
   * IRQ handler is "JSR play / JMP $EA31", and its play vector at $0813 is
   * "JMP play". When $0314 points at such a handler, point it back at the
   * KERNAL handler so silencing sticks; other programs' IRQ handlers are left
   * alone. Both vector bytes go in one write. A player that keeps the CPU needs a reset (see ownsMachine).
   */
  private async stopSidSourceIrqPlayer(facade: C64Facade): Promise<PlayerStop | undefined> {
    const vector = await facade.readMemory(0x0314, 2);
    const handler = (vector[0] ?? 0) | ((vector[1] ?? 0) << 8);
    // A handler too close to $FFFF cannot hold the 6-byte SIDSOURCE handler (and the read would cross $FFFF).
    if (handler === 0xea31 || handler > 0xfffa) return undefined;
    const code = await facade.readMemory(handler, SIDSOURCE_PLAYER.irqHandler.length);
    const playVector = await facade.readMemory(SIDSOURCE_PLAYER.playAddress, SIDSOURCE_PLAYER.playVectorLength);
    if (!isSidSourceIrqHandler(code, playVector)) return undefined;
    if (await loadedPlayerOwnsMachine(facade)) {
      await this.resetPlayer(facade);
      return "reset";
    }
    await facade.writeMemory(0x0314, Uint8Array.of(0x31, 0xea));
    return "detached";
  }

  /** Stops a player that only a reset of the machine can stop. */
  private async resetPlayer(facade: C64Facade): Promise<void> {
    const reset = await facade.reset();
    if (!reset.success) throw new Error("Could not reset the machine to stop the music player");
  }

  private async releaseManagedSidSource(facade: C64Facade): Promise<PlayerStop | undefined> {
    const session = this.sidsourceSessions.get(facade);
    if (!session) return undefined;
    let stop: PlayerStop = "detached";
    if (!session.stopped) {
      if (session.attachment) {
        // Ultimate's attachment player has no separate stop operation.
        await this.resetPlayer(facade);
        stop = "reset";
      } else {
        const { prg, irqAddress, digiNmiAddress, digiChainAddress } = session.compiled;
        const vectorAt = async (address: number) => {
          const bytes = await facade.readMemory(address, 2);
          return (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8);
        };
        const irqOwned = await vectorAt(0x0314) === irqAddress;
        if (irqOwned && ownsMachine(prg.subarray(2))) {
          await this.resetPlayer(facade);
          stop = "reset";
        } else {
          const nmiOwned = digiNmiAddress !== undefined && await vectorAt(0x0318) === digiNmiAddress;
          session.needsMute ||= irqOwned || nmiOwned;
          if (irqOwned) await facade.writeMemory(0x0314, Uint8Array.of(0x31, 0xea));
          if (nmiOwned && digiChainAddress !== undefined) {
            const chain = await facade.readMemory(digiChainAddress + 1, 2);
            await this.writeBlocks(facade, [
              { address: 0xdd0d, bytes: Uint8Array.of(1) },
              { address: 0xdd0e, bytes: Uint8Array.of(0) },
              { address: 0x0318, bytes: chain },
            ]);
          }
          if (session.needsMute) {
            await this.writeBlocks(facade, session.bases.flatMap((base) =>
              [4, 11, 18, 23, 24].map((offset) => ({ address: base + offset, bytes: Uint8Array.of(0) }))));
          }
        }
      }
      session.stopped = true;
    }
    await session.setup?.restore();
    this.sidsourceSessions.delete(facade);
    this.forgetSidState(facade);
    return stop;
  }

  async stopManagedSidSourcePlayback(): Promise<void> {
    const facade = await this.facadePromise;
    await this.withSidSourceQueue(facade, () => this.releaseManagedSidSource(facade));
  }

  /** Release a SIDSOURCE player when another operation needs the SID or its memory. */
  async stopSidSourcePlayback(pinnedFacade?: C64Facade): Promise<void> {
    const facade = pinnedFacade ?? await this.facadePromise;
    await this.withSidSourceQueue(facade, async () => {
      if (await this.releaseManagedSidSource(facade)) return;
      if (!await this.stopSidSourceIrqPlayer(facade)) return;
      this.sidControl.delete(facade);
      await this.writeBlocks(facade, [0xd404, 0xd40b, 0xd412, 0xd417].map((address) => ({ address, bytes: Uint8Array.of(0) })));
    });
  }

  async sidNoteOn(options: {
    voice?: 1 | 2 | 3;
    note?: string; // e.g. "A4", "C#5", "Bb3"
    frequencyHz?: number;
    system?: "PAL" | "NTSC";
    waveform?: "pulse" | "saw" | "tri" | "noise";
    pulseWidth?: number; // 0..4095 (12-bit)
    attack?: number; // 0..15
    decay?: number; // 0..15
    sustain?: number; // 0..15
    release?: number; // 0..15
  }, pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    const voice = options.voice ?? 1;
    if (voice < 1 || voice > 3) {
      return { success: false, details: { message: "Voice must be 1..3" } };
    }
    const system = options.system ?? "PAL";
    // The tool schema documents that a note name overrides frequencyHz.
    const hz = options.note ? this.noteNameToHz(options.note) : options.frequencyHz ?? 440;
    // The 16-bit frequency register tops out at about 3848 Hz on PAL and 3995 Hz
    // on NTSC (B7 is already above the PAL limit); report it instead of clamping.
    const maxHz = (0xffff * (system === "PAL" ? 985_248 : 1_022_727)) / 16_777_216;
    if (hz > maxHz + 0.5) {
      return {
        success: false,
        details: { message: `${options.note ?? `${hz} Hz`} (${hz.toFixed(1)} Hz) is above the SID's highest ${system} frequency of ${maxHz.toFixed(1)} Hz` },
      };
    }
    const freq16 = this.hzToSidFrequency(hz, system);
    const freqLo = freq16 & 0xff;
    const freqHi = (freq16 >> 8) & 0xff;

    const pulseWidth = Math.max(0, Math.min(0x0fff, Math.floor(options.pulseWidth ?? 0x0800)));
    const pwLo = pulseWidth & 0xff;
    const pwHi = (pulseWidth >> 8) & 0x0f; // upper 4 bits used

    const waveform = options.waveform ?? "pulse";
    let ctrl = 0x00;
    if (waveform === "tri") ctrl |= 1 << 4;
    else if (waveform === "saw") ctrl |= 1 << 5;
    else if (waveform === "pulse") ctrl |= 1 << 6;
    else if (waveform === "noise") ctrl |= 1 << 7;
    ctrl |= 1 << 0; // GATE on

    const attack = Math.max(0, Math.min(15, Math.floor(options.attack ?? 0x1)));
    const decay = Math.max(0, Math.min(15, Math.floor(options.decay ?? 0x1)));
    const sustain = Math.max(0, Math.min(15, Math.floor(options.sustain ?? 0xf)));
    const release = Math.max(0, Math.min(15, Math.floor(options.release ?? 0x3)));
    const ad = (attack << 4) | decay;
    const sr = (sustain << 4) | release;

    const base = 0xd400 + (voice - 1) * 7;
    const bytes = Buffer.from([freqLo, freqHi, pwLo, pwHi, ctrl, ad, sr]);
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const mode = await this.sidModeAndVolume(facade);
      const muted = ((mode ?? 0) & 0x0f) === 0;
      if (muted) {
        const volumeResult = await this.sidSetVolume(15, facade, { filterMode: (mode ?? 0) >> 4 });
        if (!volumeResult.success) return volumeResult;
      }
      await facade.writeMemory(base, bytes);
      this.sidControlFor(facade)[voice - 1] = ctrl;
      return { success: true, ...(muted ? { details: { volumeSet: 15, volumeBefore: mode === undefined ? "unknown" : 0 } } : {}) };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async sidNoteOff(voice: 1 | 2 | 3, pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    if (voice < 1 || voice > 3) {
      return { success: false, details: { message: "Voice must be 1..3" } };
    }
    const ctrlAddr = 0xd400 + (voice - 1) * 7 + 4;
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      // Clearing only the gate bit starts the release phase with the waveform still sounding.
      // The SID registers are write-only, so the control byte is the one note_on last wrote.
      const last = this.sidControlFor(facade)[voice - 1];
      const control = last === undefined ? 0x00 : last & 0xfe;
      await facade.writeMemory(ctrlAddr, Uint8Array.of(control));
      if (last === undefined) {
        return { success: true, details: { control, notice: "No note_on was sent to this voice through this server, so the waveform is unknown; the control register was set to $00, which ends the note without a release." } };
      }
      this.sidControlFor(facade)[voice - 1] = control;
      return { success: true, details: { control } };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  /** Control register values ($D404, $D40B, $D412) last written by sidNoteOn/sidNoteOff, per backend. */
  private readonly sidControl = new WeakMap<C64Facade, Array<number | undefined>>();
  /** $D418 is write-only; track values written through this client instead of trusting open-bus reads. */
  private readonly sidVolume = new WeakMap<C64Facade, number>();

  /** A reset, a power cycle or a program start changes the SID registers behind this client's back. */
  private forgetSidState(facade: C64Facade): void {
    this.sidControl.delete(facade);
    this.sidVolume.delete(facade);
  }

  /** The value in $D418: from the emulated chip on VICE, elsewhere the last value written here, or undefined when unknown. */
  private async sidModeAndVolume(facade: C64Facade): Promise<number | undefined> {
    if (facade.type === "vice") {
      const value = await facade.readMemory(SID_VOLUME_REGISTER, 1).then((bytes) => bytes[0], () => undefined);
      if (value !== undefined) return value;
    }
    return this.sidVolume.get(facade);
  }

  private sidControlFor(facade: C64Facade): Array<number | undefined> {
    let control = this.sidControl.get(facade);
    if (!control) {
      control = [undefined, undefined, undefined];
      this.sidControl.set(facade, control);
    }
    return control;
  }

  async sidSilenceAll(): Promise<RunBasicResult> {
    return this.sidReset(false);
  }

  // --- Additional API wrappers to cover full REST surface ---

  async version(): Promise<unknown> {
    const facade = await this.facadePromise;
    return facade.version();
  }

  async info(): Promise<unknown> {
    const facade = await this.facadePromise;
    return facade.info();
  }

  async pause(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      return await facade.pause();
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async resume(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise; return await facade.resume();
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /**
   * Pause bookkeeping per facade. Tools that pause for their own purpose
   * (acquirePause/releasePause) share one device pause: it is sent when the
   * owned depth goes 0 -> 1 and the machine is not already explicitly paused,
   * and the device resume is sent only when the depth returns to 0 and no
   * explicit `c64_system pause` is in effect. An explicit pause is cleared
   * only by an explicit resume.
   */
  private readonly pauseStates = new WeakMap<C64Facade, { depth: number; explicit: boolean; devicePause?: Promise<RunBasicResult>; skippedDevicePause?: boolean; resetResume?: Promise<unknown> }>();

  private pauseStateFor(facade: C64Facade) {
    let state = this.pauseStates.get(facade);
    if (!state) {
      const created: { depth: number; explicit: boolean; devicePause?: Promise<RunBasicResult>; skippedDevicePause?: boolean; resetResume?: Promise<unknown> } = { depth: 0, explicit: false };
      state = created;
      this.pauseStates.set(facade, state);
      // The VICE session can end the pause by itself (c64_debug continue_execution, a lost
      // session, a restart); the explicit flag must follow or tools would skip their own pause.
      if (facade instanceof ViceBackend) facade.setPauseClearedListener(() => { created.explicit = false; });
    }
    return state;
  }

  /** A failed resume leaves the CPU possibly paused: keep that visible as an explicit pause so later tools do not assume a running machine, and warn. */
  private afterResume(state: { explicit: boolean }, result: RunBasicResult): RunBasicResult {
    if (result.success) return result;
    state.explicit = true;
    const details = (result.details && typeof result.details === "object" ? result.details : { message: String(result.details ?? "") }) as Record<string, unknown>;
    return { ...result, details: { ...details, warning: "The resume failed; the machine may still be paused. Call c64_system resume once the device is reachable." } };
  }

  /** Owned pause for one tool call. Pass the facade pinned at call start; pair with releasePause. A failed result holds no pause and needs no release. */
  async acquirePause(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const state = this.pauseStateFor(facade);
      // A reset's post-reset resume decides the explicit flag; wait for it so the pause below is sent when needed.
      while (state.resetResume) await state.resetResume;
      state.depth += 1;
      if (state.depth === 1 && !state.explicit) {
        // A debugger stop already holds the CPU; the tool call must neither add a pause nor end that stop on release.
        state.skippedDevicePause = facade instanceof ViceBackend && facade.isCpuStopped();
        if (!state.skippedDevicePause) {
          const request = facade instanceof ViceBackend ? facade.pauseOwned() : facade.pause();
          const pending = request.catch((error): RunBasicResult => ({ success: false, details: this.normaliseError(error) })).then((result) => {
            // A debugger stop arrived while the pause waited its turn: it is that stop that holds the CPU, so release must not resume.
            if (result.success && (result.details as { debugStop?: boolean } | undefined)?.debugStop === true) state.skippedDevicePause = true;
            return result;
          });
          state.devicePause = pending;
        }
      }
      const result = state.devicePause ? await state.devicePause : { success: true } as RunBasicResult;
      if (!result.success) {
        state.depth -= 1;
        if (state.depth === 0) state.devicePause = undefined;
        return result;
      }
      return result;
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** Release one owned pause. The device resume is sent only by the last release and not while an explicit pause is in effect. */
  async releasePause(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const state = this.pauseStateFor(facade);
      if (state.depth === 0) return { success: true, details: { resumed: false, reason: "no owned pause" } };
      state.depth -= 1;
      if (state.depth > 0) return { success: true, details: { resumed: false, reason: "pause still held by another call" } };
      state.devicePause = undefined;
      if (state.skippedDevicePause) {
        state.skippedDevicePause = false;
        return { success: true, details: { resumed: false, reason: "the CPU was already stopped by the debugger" } };
      }
      if (state.explicit) return { success: true, details: { resumed: false, reason: "machine was paused explicitly" } };
      return this.afterResume(state, await facade.resume());
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** `c64_system pause`: stays in effect until an explicit resume, whatever tools acquire or release meanwhile. */
  async explicitPause(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const state = this.pauseStateFor(facade);
      while (state.resetResume) await state.resetResume;
      if (state.depth > 0 && !state.explicit && state.devicePause) {
        // Wait for the tool call's own pause: it may still fail, and then nothing holds the CPU.
        const devicePause = state.devicePause;
        const pending = await devicePause;
        // The owning call may have released (and resumed) while this call waited; then pause the device here.
        if (pending.success && state.depth > 0 && state.devicePause === devicePause) {
          state.explicit = true;
          return { success: true, details: { alreadyPaused: true } };
        }
      } else if (state.depth > 0 && !state.explicit) {
        state.explicit = true; // a debugger stop already holds the CPU
        return { success: true, details: { alreadyPaused: true } };
      }
      const result = await facade.pause();
      if (result.success) state.explicit = true;
      return result;
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** `c64_system resume`: clears the explicit pause. While a tool call still holds an owned pause, the device resume is left to its release. */
  async explicitResume(pinnedFacade?: C64Facade): Promise<RunBasicResult> {
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const state = this.pauseStateFor(facade);
      state.explicit = false;
      if (state.depth > 0) return { success: true, details: { resumed: false, reason: "a running tool call still holds a pause; it resumes the machine when it finishes" } };
      return this.afterResume(state, await facade.resume());
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async poweroff(): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      const result = await facade.poweroff();
      this.forgetSidState(facade);
      if (result.success) this.clearExplicitPause(facade);
      return result;
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /**
   * A reset, reboot, power-off or power cycle restarts the CPU, so an explicit
   * `c64_system pause` no longer holds. Without clearing the flag, later tool
   * calls would skip their own pause and read or write a running machine.
   */
  private clearExplicitPause(facade: C64Facade): void {
    this.pauseStateFor(facade).explicit = false;
  }

  /**
   * Start from a clean machine state. C64U/U64 firmware exposes this only in
   * the Tool Menu; U2-family firmware uses its equivalent REST reboot and
   * VICE is restarted when it is managed by c64bridge.
   */
  async powerCycle(): Promise<RunBasicResult> {
    let facade: C64Facade | undefined;
    try { facade = await this.facadePromise; } catch { facade = undefined; }
    const result = await this.powerCycleActiveBackend();
    if (facade) this.forgetSidState(facade);
    if (result.success && facade) this.clearExplicitPause(facade);
    return result;
  }

  private async powerCycleActiveBackend(): Promise<RunBasicResult> {
    let menuOpened = false;
    let cleanup: RunBasicResult | undefined;
    let pinnedFacade: C64Facade | undefined;
    try {
      const facade = await this.facadePromise;
      pinnedFacade = facade;
      if (facade.type === "u2") {
        const result = await facade.reboot();
        return { ...result, details: { strategy: "reboot", result: result.details } };
      }
      if (facade.type === "vice") {
        const result = await facade.powerCycle();
        return { ...result, details: { strategy: "fresh_start", result: result.details } };
      }

      const endpoints = await this.getNativeEndpointCapabilities();
      if (endpoints.machineInput !== "available") {
        return {
          success: false,
          details: {
            code: "native_input_unavailable",
            message: "C64U/U64 Power Cycle requires machine:input and machine:menu_screen, which this firmware does not currently expose.",
            fallback: "Use c64_system reboot if a firmware reboot is acceptable, or power cycle from the device itself.",
          },
        };
      }

      const menuResult = await facade.menuButton();
      if (!menuResult.success) {
        throw new Error("Unable to open the Ultimate menu for power cycling");
      }
      menuOpened = true;
      const initial = await this.readVerifiedMenuScreen(facade, "open Ultimate menu");
      await this.requirePowerCycleInput(facade, ["f1"]);
      await this.readVerifiedMenuScreen(facade, "open Tool Menu", "TOOL MENU", initial);
      await this.requirePowerCycleInput(facade, ["return"]);
      let current = await this.readVerifiedMenuScreen(facade, "enter Tool Menu", "POWER CYCLE");
      for (let index = 0; index < 4; index += 1) {
        await this.requirePowerCycleInput(facade, ["cursor_up_down"]);
        current = await this.readVerifiedMenuScreen(
          facade,
          `move to Power Cycle (${index + 1}/4)`,
          "POWER CYCLE",
          current,
        );
      }
      if (!selectedMenuRowIncludes(current, "POWER CYCLE")) {
        throw new Error("Unable to verify that POWER CYCLE is the selected Tool Menu item; final RETURN was not sent.");
      }
      await this.requirePowerCycleInput(facade, ["return"]);
      return { success: true, details: { strategy: "tool_menu", verifiedMenu: "Tool Menu", selectedItem: "Power Cycle" } };
    } catch (error) {
      if (menuOpened) {
        try { cleanup = await pinnedFacade?.menuButton() ?? { success: false, details: "No facade available for menu cleanup" }; } catch (cleanupError) { cleanup = { success: false, details: this.normaliseError(cleanupError) }; }
      }
      if (isMissingEndpoint(error)) {
        return {
          success: false,
          details: {
            code: "native_menu_screen_unavailable",
            message: "C64U/U64 Power Cycle could not verify Tool Menu navigation because machine:menu_screen is unavailable.",
            fallback: "Use c64_system reboot if a firmware reboot is acceptable, or power cycle from the device itself.",
          },
        };
      }
      return { success: false, details: { error: this.normaliseError(error), cleanup: cleanup ?? { success: false, details: "menu cleanup was not attempted" } } };
    }
  }

  private async requirePowerCycleInput(facade: C64Facade, inputs: readonly string[]): Promise<void> {
    await facade.sendInputEvents({ events: [{ kind: "keyboard", inputs, transition: "tap" }] });
  }

  private async readVerifiedMenuScreen(
    facade: C64Facade,
    phase: string,
    requiredText?: string,
    previous?: Uint8Array,
  ): Promise<Uint8Array> {
    const matrix = await facade.readMenuScreen();
    if (matrix.length === 0) {
      throw new Error(`Unable to ${phase}: machine:menu_screen returned an empty matrix`);
    }
    if (previous && Buffer.compare(Buffer.from(previous), Buffer.from(matrix)) === 0) {
      throw new Error(`Unable to ${phase}: machine:menu_screen did not change after menu input`);
    }
    if (requiredText && !menuMatrixIncludes(matrix, requiredText)) {
      throw new Error(`Unable to ${phase}: machine:menu_screen did not contain '${requiredText}'`);
    }
    return matrix;
  }

  async menuButton(): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise; return await facade.menuButton();
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async readMenuScreen(): Promise<Uint8Array> {
    const facade = await this.facadePromise;
    return facade.readMenuScreen();
  }

  async getInputState(): Promise<MachineInputState> {
    const facade = await this.facadePromise;
    return facade.getInputState();
  }

  async sendInputEvents(batch: MachineInputBatch): Promise<MachineInputState> {
    const facade = await this.facadePromise;
    return facade.sendInputEvents(batch);
  }

  async debugregRead(): Promise<{ success: boolean; value?: string; details?: unknown }> {
    try {
      const facade = await this.facadePromise; return await facade.debugregRead();
    } catch (error) { return { success: false, details: this.normaliseError(error) } as any; }
  }

  async debugregWrite(value: string): Promise<{ success: boolean; value?: string; details?: unknown }> {
    try {
      const facade = await this.facadePromise; return await facade.debugregWrite(value);
    } catch (error) { return { success: false, details: this.normaliseError(error) } as any; }
  }

  async drivesList(): Promise<unknown> {
    const facade = await this.facadePromise; return facade.drivesList();
  }

  /** The image that this server mounted in drive 8 of a VICE on this host; undefined without one. Starts no emulator. */
  async viceAttachedImage(): Promise<string | undefined> {
    const backend = await this.requireViceBackend();
    return backend.runsHere ? backend.attachedImage : undefined;
  }

  async driveMount(
    drive: string,
    imagePath: string,
    options?: { type?: "d64" | "g64" | "d71" | "g71" | "d81"; mode?: "readwrite" | "readonly" | "unlinked"; waitForLoad?: boolean },
  ): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveMount(drive, imagePath, options); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** Uploads a disk image and mounts it (Ultimate only). */
  async driveMountImage(
    drive: string,
    image: Uint8Array | Buffer,
    options: { type: "d64" | "g64" | "d71" | "g71" | "d81"; mode?: "readwrite" | "readonly" | "unlinked" },
  ): Promise<RunBasicResult> {
    try {
      const facade = await this.facadePromise;
      if (!facade.driveMountImage) throw new Error("Uploading a disk image is not supported by the selected backend");
      return await facade.driveMountImage(drive, image, options);
    } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async driveRemove(drive: string): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveRemove(drive); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async driveReset(drive: string): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveReset(drive); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async driveOn(drive: string): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveOn(drive); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async driveOff(drive: string): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveOff(drive); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async driveLoadRom(drive: string, path: string): Promise<RunBasicResult> {
    try {
      if (!drive || !path) throw new Error("Drive and path are required");
      const facade = await this.facadePromise;
      const result = await facade.driveLoadRom(drive, path);
      return { success: result.success, details: result.details };
    } catch (error) {
      return { success: false, details: this.normaliseError(error) };
    }
  }

  async driveSetMode(drive: string, mode: "1541" | "1571" | "1581"): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.driveSetMode(drive, mode); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** Starts a stream toward `target`. The result names the interface that carries it. */
  async streamStart(stream: StreamKind, target: string, options: StreamOptions = {}): Promise<RunBasicResult & { readonly link?: Omit<StreamLink, "notes"> & { readonly notes: readonly string[] } }> {
    try {
      const facade = await this.facadePromise;
      return await this.withStreamNotes(stream, undefined, async () => {
        if (stream === "video") await this.stopC64uVideoCaptureSession(false);
        const link = await this.openStreamLink(facade, stream, target, options, this.streamDefaults, {}, true);
        return { success: true, link, warnings: undefined };
      }).then(({ warnings, ...result }) => ({ ...result, link: { ...result.link, notes: warnings ?? [] } }));
    } catch (error) {
      if (error instanceof ToolValidationError) throw error;
      return { success: false, details: error instanceof ToolExecutionError && error.details ? error.details : this.normaliseError(error) };
    }
  }

  /**
   * Stops the streams that this server started, or those that go to `target`. `outcomes` has one entry for each interface
   * on which such a stream runs; one of another client goes on. Firmware without the stream list gives none.
   */
  async streamStop(stream: StreamKind, link?: StreamInterface, target?: string): Promise<RunBasicResult & { readonly outcomes?: readonly StopOutcome[]; readonly warnings?: readonly string[] }> {
    try {
      const facade = await this.facadePromise;
      return await this.withStreamNotes(stream, undefined, async () => {
        if (!(await listRunningStreams(facade, link === "wifi"))) return this.stopUnlistedStream(facade, stream, link);
        if (stream === "video") await this.stopC64uVideoCaptureSession(false);
        await this.settle(facade, stream);
        const outcomes = await stopStreams(facade, stream, (await listRunningStreams(facade)) ?? [], link, target);
        const failed = outcomes.find((outcome) => outcome.result === "failed");
        return {
          success: !failed,
          ...(failed ? { details: failed.error instanceof Error ? this.normaliseError(failed.error) : failed.error } : {}),
          outcomes,
        };
      });
    } catch (error) {
      if (error instanceof ToolValidationError) throw error;
      return { success: false, details: this.normaliseError(error) };
    }
  }

  private async stopUnlistedStream(facade: C64Facade, stream: StreamKind, link?: StreamInterface): Promise<RunBasicResult> {
    if (link === "wifi") throw new ToolExecutionError("This firmware has no streams over Wi-Fi, so there is none to stop.");
    if (stream === "video") await this.stopC64uVideoCaptureSession(false);
    const result = await facade.streamStop(stream);
    if (result.success) forgetUserStream(stream, "ethernet");
    return result;
  }

  /** Runs `task` alone on a stream. The notes about streams go to its result, and the problems among them to its error. */
  private async withStreamNotes<T extends object>(stream: StreamKind, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T & { readonly warnings?: readonly string[] }> {
    return withStreamLock(stream, async () => {
      const notes = this.streamNotes[stream];
      notes.length = 0;
      try {
        const result: T & { readonly warnings?: readonly string[] } = await task();
        const warnings = [...new Set(notes.map((note) => note.text).concat(result.warnings ?? []))];
        return warnings.length > 0 ? { ...result, warnings } : result;
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
          logProblems(notes);
          throw error;
        }
        throw withProblems(error, notes);
      }
    }, signal);
  }

  private readonly resolvingStart: StartRunner = (run, kind, target) => this.startStreamResolvingHost(run, kind, target);

  /** Ends the streams that captures left. */
  private async settle(facade: C64Facade, stream: StreamKind): Promise<void> {
    if (!streamRecords(stream).some((record) => !record.user)) return;
    try {
      this.streamNotes[stream].push(...(await settleStream(facade, stream, this.resolvingStart)));
    } catch (error) {
      writeDiagnosticEvent("stream_settle_failed", { stream, error: this.normaliseError(error) });
    }
  }

  /** Cancels every capture and waits until the device is as it was before them. For the end of the process. */
  async endCaptures(): Promise<void> {
    this.shutdown.abort(new DOMException("The server is shutting down", "AbortError"));
    const facade = await this.facadePromise;
    await Promise.all((["video", "audio"] as const).map((stream) => withStreamLock(stream, async () => {
      if (stream === "video") await this.stopC64uVideoCaptureSession().catch(() => undefined);
      await this.settle(facade, stream);
    })));
  }

  private captureSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
  }

  /** Opens the stream that a following capture reuses. A single frame needs none where the firmware takes screenshots. */
  async prepareVideoCapture(options?: { readonly keepAliveMs?: number; readonly count?: number; readonly stream?: StreamOptions }): Promise<void> {
    const keepAliveMs = Math.max(0, Math.trunc(options?.keepAliveMs ?? 1_000));
    const facade = await this.facadePromise;
    if (facade.type !== "c64u") {
      throw new Error("Reusable video capture is only available on C64 Ultimate");
    }
    await this.withStreamNotes("video", undefined, async () => {
      // A live session of this server is reused as it is, like in captureC64uVideoFrames: no listen window.
      const live = this.c64uVideoCaptureSession;
      if (!(live && this.canReuseSession(live, facade, options?.stream))) {
        if (options?.count === 1 && "frame" in (await this.takeScreenshot(facade))) return {};
        // A stream that already runs is captured passively later; no session is needed and the device stays untouched.
        const running = await this.listenForRunningVideoStream(facade, options?.stream);
        if (running) {
          running.listener.close();
          return {};
        }
        this.assertStreamStartAllowed("video");
      }
      const session = await this.ensureC64uVideoCaptureSession(facade, options?.stream);
      session.notes.push(...this.streamNotes.video.splice(0));
      this.scheduleC64uVideoCaptureStop(keepAliveMs);
      return {};
    });
  }

  /** Ends the session of a capture. Returns what there is to say about it. */
  async releaseVideoCapture(): Promise<readonly string[]> {
    return withStreamLock("video", async () => {
      const notes = this.streamNotes.video;
      notes.length = 0;
      await this.stopC64uVideoCaptureSession();
      return [...new Set(notes.map((note) => note.text))];
    });
  }

  /**
   * Captures video frames. On VICE a frame is by default cropped to the inner screen area VICE reports
   * (offset and size from Display Get). `area: "canvas"` (or `includeBorder: true`) returns the whole canvas VICE renders;
   * `area: "displayed"` returns the displayed area, which has the size of the C64U video stream.
   */
  async captureFrames(options?: { readonly count?: number; readonly reuseSession?: boolean; readonly keepAliveMs?: number; readonly includeBorder?: boolean; readonly area?: ViceFrameArea; readonly sequence?: boolean; readonly stream?: StreamOptions; readonly signal?: AbortSignal }): Promise<FrameCaptureResult> {
    return withDiagnosticSpan("client", "capture_frames", { count: options?.count ?? 1, reuseSession: options?.reuseSession === true }, async () => {
      const requestedCount = Math.max(1, Math.min(options?.sequence === true ? 2000 : 32, Math.trunc(options?.count ?? 1)));
      const facade = await this.facadePromise;
      if (facade.type === "vice") {
        const area: ViceFrameArea = options?.area ?? (options?.includeBorder === true ? "canvas" : "inner");
        const result = await this.captureViceFrames(facade as ViceBackend, requestedCount, area, options?.signal);
        const ignored = ignoredStreamOptions(options?.stream, "vice");
        return ignored ? { ...result, warnings: [...(result.warnings ?? []), ignored] } : result;
      }

      if (facade.type !== "c64u") {
        throw new Error("Video frame capture is only available on C64U/U64 and VICE; U2 has no video stream");
      }
      return this.captureC64uVideoFrames(facade, requestedCount, {
        reuseSession: options?.reuseSession === true,
        keepAliveMs: Math.max(0, Math.trunc(options?.keepAliveMs ?? 0)),
        sequence: options?.sequence === true,
        stream: options?.stream,
        signal: this.captureSignal(options?.signal),
      });
    });
  }

  /**
   * Captures sound as stereo samples of 16 bits. `exact` refuses everything that is not the sound of the C64
   * bit by bit: over Wi-Fi it asks for stereo at 48 kHz and fails when a packet was lost.
   */
  async captureSamples(options?: { readonly count?: number; readonly exact?: boolean; readonly stream?: StreamOptions; readonly signal?: AbortSignal }): Promise<SampleCaptureResult> {
    options?.signal?.throwIfAborted();
    const requestedPairs = Math.trunc(options?.count ?? 256);
    if (!Number.isFinite(requestedPairs) || requestedPairs < 1 || requestedPairs > MAX_AUDIO_CAPTURE_PAIRS) {
      // A request is refused rather than shortened, so a result never holds less audio than was asked for without saying so.
      const seconds = (MAX_AUDIO_CAPTURE_PAIRS / C64U_PAL_AUDIO_SAMPLE_RATE).toFixed(2);
      throw new Error(`Audio sample capture takes 1 to ${MAX_AUDIO_CAPTURE_PAIRS} stereo sample pairs (at most about ${seconds} s at ${Math.round(C64U_PAL_AUDIO_SAMPLE_RATE)} Hz); ${options?.count} was requested. Capture longer audio in several requests.`);
    }
    const facade = await this.facadePromise;
    if (facade.type !== "c64u") {
      throw new Error("Audio sample capture is only available on C64 Ultimate");
    }
    const exact = options?.exact === true;
    if (exact && ((options?.stream?.channelMode ?? "stereo") !== "stereo" || (options?.stream?.sampleRate ?? 48000) !== 48000)) {
      throw new ToolValidationError("exact needs channelMode stereo and sampleRate 48000; leave both out.", { path: "$.exact" });
    }
    const stream: StreamOptions = options?.stream ?? {};
    const capture = await this.captureC64uAudioSamples(facade, () => requestedPairs, { signal: options?.signal, stream, exact });
    if (exact && capture.loss && (capture.loss.filledPairs > 0 || capture.loss.restarts > 0)) {
      throw new ToolExecutionError(`${capture.loss.packetsLost} sound packet(s) were lost over Wi-Fi, so the capture is not exact. Capture again, or use interface "ethernet". ${WIFI_LOSS_HINT}`);
    }
    return capture;
  }

  /**
   * Records and analyzes audio. On the C64 Ultimate the PCM comes from the
   * device audio stream and VICE records its own output; the Ultimate II has neither, so the host microphone is used.
   */
  async recordAndAnalyzeAudio(params: RecordAndAnalyzeParams): Promise<AnalysisResult> {
    params.signal?.throwIfAborted();
    const durationSeconds = normalizeAudioDuration(params.durationSeconds);
    const facade = await this.facadePromise;
    if (facade.type === "vice") {
      const vice = facade as ViceBackend;
      // The queue of the backend keeps every other command away, which would stop the CPU during the recording.
      const recording = await vice.withExclusiveMonitor((client) => recordViceSound(client, { seconds: durationSeconds, ...(params.signal ? { signal: params.signal } : {}) }));
      const result = await analyzeViceSound(recording.samples, recording.channels, params.expectedSidSource, params.signal);
      const ignored = ignoredStreamOptions(params.stream, "vice");
      const outputPath = await params.saveWav?.(wavFile(recording));
      return ignored || outputPath
        ? { ...result, capture: { ...(outputPath ? { outputPath } : {}), ...(ignored ? { warnings: [ignored] } : {}) } }
        : result;
    }
    if (facade.type !== "c64u") {
      const { stream, saveWav, ...local } = params;
      if (saveWav) throw new ToolValidationError("outputPath needs the vice backend.", { path: "$.outputPath" });
      const ignored = ignoredStreamOptions(stream, facade.type);
      const result = await recordAndAnalyzeAudio(local);
      return ignored ? { ...result, capture: { ...result.capture, warnings: [ignored] } } : result;
    }

    const sampleRateHz = await this.getC64uAudioSampleRate(facade);
    const capture = await this.captureC64uAudioSamples(facade, (rate) => Math.ceil((durationSeconds * sampleRateHz * rate) / 48000), {
      timeoutMs: Math.ceil(durationSeconds * 1_500) + 2_000,
      sampleRateHz,
      acceptPartial: true,
      signal: params.signal,
      stream: params.stream,
    });
    const result = await analyzeStereoStream(capture.samples, capture.sampleRateHz, params.expectedSidSource);
    const warnings = [...(capture.warnings ?? [])];
    const seconds = capture.samplePairs / capture.sampleRateHz;
    const missingMs = Math.round((durationSeconds - seconds) * 1000);
    if (missingMs > 0) warnings.push(`The recording is ${seconds.toFixed(2)} s long instead of ${durationSeconds} s, because sound packets stayed away.`);
    const filled = (capture.loss?.filledPairs ?? 0) / Math.max(1, capture.samplePairs);
    // A fill repeats the sound before the gap, so it can hide notes and pauses.
    if (filled > MAX_FILLED_SHARE && result.analysis.pitch) {
      const silent = result.analysis.pitch.verdict === "silent";
      result.analysis.pitch.verdict = "undecided";
      result.analysis.pitch.reason = `${silent ? "no sound was detected in what arrived, but " : ""}${Math.round(filled * 100)} % of the sound was lost over Wi-Fi`;
      result.analysis.global_metrics.average_pitch_deviation = null;
    }
    return {
      ...result,
      capture: {
        interface: capture.interface, streamFormat: capture.format,
        ...(capture.loss ? soundLossReport(capture.loss, capture.sampleRateHz) : {}),
        ...(missingMs > 0 ? { missingMs } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      },
    };
  }

  async configsList(): Promise<unknown> {
    const facade = await this.facadePromise;
    return facade.configsList();
  }

  async configGet(category: string, item?: string): Promise<unknown> {
    const facade = await this.facadePromise;
    return facade.configGet(category, item);
  }

  async configSet(category: string, item: string, value: string): Promise<RunBasicResult> {
    this.configGeneration += 1;
    this.videoGroupCache = undefined;
    try { const facade = await this.facadePromise; return await facade.configSet(category, item, value); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async configBatchUpdate(payload: Record<string, object>): Promise<RunBasicResult> {
    this.configGeneration += 1;
    this.videoGroupCache = undefined;
    try { const facade = await this.facadePromise; return await facade.configBatchUpdate(payload); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async configLoadFromFlash(category?: string): Promise<RunBasicResult> {
    this.configGeneration += 1;
    this.videoGroupCache = undefined;
    try { const facade = await this.facadePromise; return await facade.configLoadFromFlash(category); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async configSaveToFlash(category?: string): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.configSaveToFlash(category); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async configResetToDefault(category?: string): Promise<RunBasicResult> {
    this.configGeneration += 1;
    this.videoGroupCache = undefined;
    try { const facade = await this.facadePromise; return await facade.configResetToDefault(category); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  /** Opens an FTP session to the active Ultimate (c64u or u2). VICE has no FTP server. */
  async openFtpSession(): Promise<FtpSession> {
    const facade = await this.facadePromise;
    const endpoint = facade.type === "vice" ? undefined : (facade as { getFtpEndpoint?: () => FtpEndpoint }).getFtpEndpoint?.();
    if (!endpoint) {
      throw new Error(`The ${facade.type} backend has no FTP server.`);
    }
    return openFtpSession(endpoint);
  }

  async filesInfo(path: string): Promise<unknown> {
    const facade = await this.facadePromise; return facade.filesInfo(path);
  }

  async filesCreateD64(path: string, options?: { tracks?: number; diskname?: string }): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.filesCreateD64(path, options); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async filesCreateD71(path: string, options?: { diskname?: string }): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.filesCreateD71(path, options); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async filesCreateD81(path: string, options?: { diskname?: string }): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.filesCreateD81(path, options); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  async filesCreateDnp(path: string, tracks: number, options?: { diskname?: string }): Promise<RunBasicResult> {
    try { const facade = await this.facadePromise; return await facade.filesCreateDnp(path, tracks, options); } catch (error) { return { success: false, details: this.normaliseError(error) }; }
  }

  private extractBytes(data: unknown): Uint8Array {
    if (!data) {
      return new Uint8Array();
    }

    // Raw binary (ArrayBuffer) response
    if (data instanceof ArrayBuffer) {
      return new Uint8Array(data);
    }

    // Node.js Buffer
    if (Buffer.isBuffer(data)) {
      return new Uint8Array(data);
    }

    // Already a Uint8Array
    if (data instanceof Uint8Array) {
      return data;
    }

    if (typeof data === "string") {
      try {
        return Uint8Array.from(Buffer.from(data, "base64"));
      } catch {
        return Uint8Array.from(Buffer.from(data, "hex"));
      }
    }

    if (Array.isArray((data as { data?: unknown }).data)) {
      return Uint8Array.from(((data as { data?: number[] }).data) ?? []);
    }

    if (Array.isArray(data)) {
      return Uint8Array.from(data as number[]);
    }

    if (typeof data === "object" && data !== null) {
      const maybe = (data as Record<string, unknown>).data;
      if (typeof maybe === "string") {
        return Uint8Array.from(Buffer.from(maybe, "base64"));
      }
      if (Array.isArray(maybe)) {
        return Uint8Array.from(maybe as number[]);
      }
    }

    return new Uint8Array();
  }

  private async captureC64uVideoFrames(
    facade: C64Facade,
    count: number,
    options: { readonly reuseSession?: boolean; readonly keepAliveMs?: number; readonly sequence?: boolean; readonly stream?: StreamOptions; readonly signal?: AbortSignal } = {},
  ): Promise<FrameCaptureResult> {
    const signal = options.signal ?? this.shutdown.signal;
    return this.withStreamNotes("video", signal, async () => {
      const liveSession = this.c64uVideoCaptureSession;
      const reusable = options.reuseSession === true && !!liveSession && this.canReuseSession(liveSession, facade, options.stream);
      let screenshotProblem: string | undefined;
      let unreachable: unknown;
      if (!reusable) {
        // One picture needs no stream where the firmware takes screenshots. Whoever names an interface wants the stream.
        if (count === 1 && !options.sequence && (options.stream?.interface ?? "auto") === "auto") {
          const shot = await this.takeScreenshot(facade);
          if ("frame" in shot) return { backend: "c64u", frames: [shot.frame], source: "screenshot" };
          screenshotProblem = shot.problem;
          unreachable = shot.unreachable;
        }
        // Listen first: a stream somebody already started is received without touching the device.
        const passive = await this.capturePassively(facade, count, options.stream, signal);
        if (passive) return passive;
        signal.throwIfAborted();
        if (unreachable !== undefined) throw unreachable;
        // Starting a stream changes device state, so it needs the access a write operation needs.
        this.assertStreamStartAllowed("video", screenshotProblem);
      }
      if (options.reuseSession) {
        try {
          const session = await this.ensureC64uVideoCaptureSession(facade, options.stream, signal);
          this.streamNotes.video.push(...session.notes.splice(0));
          const lostBefore = session.assembler.packedPacketsLost;
          const frames = await this.collectFramesFromC64uVideoCaptureSession(session, count, { fresh: true, signal });
          this.scheduleC64uVideoCaptureStop(options.keepAliveMs ?? 0);
          const { link } = session.capture!;
          const warnings = [...videoLossWarnings(session.assembler.packedPacketsLost - lostBefore)];
          return { backend: "c64u", frames, source: "started", interface: link.interface, format: link.format, ...(warnings.length > 0 ? { warnings } : {}) };
        } catch (error) {
          const reason = (await this.c64uVideoCaptureSession?.capture?.explain(error)) ?? error;
          // ensureSession cancelled the keepalive timer. A failed collection
          // must close that session rather than leaving its stream alive forever.
          try { await this.stopC64uVideoCaptureSession(); }
          catch (cleanupError) {
            writeDiagnosticEvent("video_capture_stop_failed", { error: this.normaliseError(cleanupError) });
          }
          throw reason;
        }
      }
      // A one-shot stream replaces the reusable socket's target. Invalidate that
      // session first so the next reusable capture starts a live stream again.
      await this.stopC64uVideoCaptureSession(false);
      return this.captureC64uVideoFramesOnce(facade, count, options.stream, signal);
    });
  }

  /** One picture from the screenshot call, or why there is none. A firmware without the call is no problem worth a word. */
  private async takeScreenshot(facade: C64Facade): Promise<{ readonly frame: CapturedFrame } | { readonly problem?: string; readonly unreachable?: unknown }> {
    if (!facade.screenshotRaw) return {};
    try {
      return { frame: screenshotFrame(await facade.screenshotRaw()) };
    } catch (error) {
      if (isMissingCall(error)) return {};
      const problem = streamFailure(error).text;
      writeDiagnosticEvent("screenshot_failed", { error: this.normaliseError(error) });
      return { problem, ...(isTransportFailure(error) || isUnsentRequest(error) ? { unreachable: error } : {}) };
    }
  }

  private canReuseSession(session: C64uVideoCaptureSession, facade: C64Facade, stream?: StreamOptions): boolean {
    const wanted = stream?.interface ?? "auto";
    return !session.closed && session.facade === facade && (wanted === "auto" || session.capture?.link.interface === wanted);
  }

  /** Throws when the access mode does not allow the write that starting a device stream is. */
  private assertStreamStartAllowed(stream: "video" | "audio", screenshotProblem?: string): void {
    const mode = getAccessMode();
    if (isEffectAllowed(mode, "write")) return;
    if (stream === "audio") {
      // There is no passive audio path, so starting a stream beforehand would not help.
      throw new ToolValidationError(
        `Audio capture always starts the audio stream on the device, and the access mode is "${mode}", which does not allow that. `
          + "Use C64BRIDGE_ACCESS=full or no-destructive for audio capture.",
        { path: "$.op", details: { stream, accessMode: mode, effect: "write" } },
      );
    }
    const target = DEFAULT_VIDEO_TARGET;
    const listenNote = this.lastVideoListenFailure ? ` Listening for one failed: ${this.lastVideoListenFailure}.` : "";
    const shotNote = screenshotProblem ? ` The screenshot call failed: ${screenshotProblem}.` : "";
    throw new ToolValidationError(
      `No running video stream was found on ${target}, and the access mode is "${mode}", which does not allow starting one.${listenNote}${shotNote} `
        + `Start a stream with c64_stream {"op":"start","stream":"video","target":"${target}"} in a mode that allows writes (C64BRIDGE_ACCESS=full or no-destructive), then capture again.`,
      { path: "$.op", details: { stream, target, accessMode: mode, effect: "write", ...(this.lastVideoListenFailure ? { listenFailure: this.lastVideoListenFailure } : {}) } },
    );
  }

  /**
   * The group a running video stream is sent to by default: the device's "Stream VIC to" setting
   * when that names a multicast address, else the firmware default.
   */
  private async resolveVideoGroup(facade: C64Facade, options: { readonly refresh?: boolean } = {}): Promise<{ group: string; port: number; cached: boolean }> {
    // Only a successful lookup is cached, per facade. A configuration write through this client clears it;
    // a change made elsewhere (device menu, web UI, another process) is found by reading again after a miss.
    if (!options.refresh && this.videoGroupCache?.facade === facade) return { ...this.videoGroupCache.value, cached: true };
    const generation = this.configGeneration;
    let value = { group: DEFAULT_VIDEO_GROUP, port: DEFAULT_VIDEO_PORT };
    try {
      const response = await facade.configGet("Data Streams", "Stream VIC to");
      const item = (response as { "Data Streams"?: Record<string, unknown> } | null)?.["Data Streams"]?.["Stream VIC to"];
      const current = typeof item === "string" ? item : (item as { current?: unknown } | undefined)?.current;
      const match = typeof current === "string" ? /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?\s*$/.exec(current) : null;
      if (match) {
        const octets = match.slice(1, 5).map(Number);
        const port = match[5] ? Number(match[5]) : DEFAULT_VIDEO_PORT;
        if (octets.every((octet) => octet <= 255) && octets[0]! >= 224 && octets[0]! <= 239 && port >= 1 && port <= 65535) {
          value = { group: octets.join("."), port };
        }
      }
      if (generation === this.configGeneration) this.videoGroupCache = { facade, value };
    } catch (error) {
      writeDiagnosticEvent("video_group_lookup_failed", { error: this.normaliseError(error) });
    }
    return { ...value, cached: false };
  }

  /** Joins the video group on the interface that reaches the device. Throws when that is impossible. */
  private async openVideoGroupListener(facade: C64Facade): Promise<{ listener: VideoListener; target: string }> {
    const host = new URL(this.baseUrl).hostname;
    const { bindAddress, acceptsSource } = await this.resolveCaptureEndpoint(host, await this.runningStreamSources(facade));
    const { group, port } = await this.resolveVideoGroup(facade);
    const listener = await VideoListener.open({ group, port, interfaceAddress: bindAddress, acceptsSource, open: this.openVideoSource, now: this.clock });
    return { listener, target: `${group}:${port}` };
  }

  /** A device on this host cannot send to a group this host joins; only an injected source can hear it. */
  private cannotListenOnGroup(): boolean {
    return isLoopbackHost(new URL(this.baseUrl).hostname) && !this.openVideoSource;
  }

  /**
   * Opens a listener on the video group and waits briefly for the first packet. Returns null (with
   * the listener closed) when nothing arrives or the group cannot be joined.
   */
  private async listenForRunningVideoStream(facade: C64Facade, stream?: StreamOptions): Promise<{ listener: VideoListener; target: string } | null> {
    // Only the wired port sends to a multicast group. A stream over Wi-Fi has one receiver.
    if (this.cannotListenOnGroup() || (stream?.interface ?? this.streamDefaults.interface) === "wifi") return null;
    let opened: { listener: VideoListener; target: string } | undefined;
    this.lastVideoListenFailure = null;
    try {
      const { bindAddress, acceptsSource } = await this.resolveCaptureEndpoint(new URL(this.baseUrl).hostname, await this.runningStreamSources(facade));
      let resolved = await this.resolveVideoGroup(facade);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { group, port } = resolved;
        const listener = await VideoListener.open({ group, port, interfaceAddress: bindAddress, acceptsSource, open: this.openVideoSource, now: this.clock });
        opened = { listener, target: `${group}:${port}` };
        if (await listener.waitForFirstPacket(VIDEO_LISTEN_WINDOW_MS)) return opened;
        listener.close();
        opened = undefined;
        // Nothing arrived on a group read earlier: the setting may have changed outside this client, so read it once more.
        if (!resolved.cached) break;
        const refreshed = await this.resolveVideoGroup(facade, { refresh: true });
        if (refreshed.group === group && refreshed.port === port) break;
        resolved = refreshed;
      }
    } catch (error) {
      // Typically no multicast route (container, VM, no interface): the caller falls back as if nothing arrived.
      this.lastVideoListenFailure = error instanceof Error ? error.message : String(error);
      writeDiagnosticEvent("video_listen_failed", { error: this.lastVideoListenFailure });
    }
    opened?.listener.close();
    return null;
  }

  /** Captures frames from a stream that is already running, or returns null when none is. */
  private async capturePassively(facade: C64Facade, count: number, stream: StreamOptions | undefined, signal: AbortSignal): Promise<FrameCaptureResult | null> {
    const found = await this.listenForRunningVideoStream(facade, stream);
    if (!found) return null;
    const { listener, target } = found;
    const onAbort = () => listener.close();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      signal.throwIfAborted();
      const entries = await listener.waitForFrames(count, Math.max(1_500, count * 750));
      return {
        backend: "c64u",
        frames: entries.map((entry) => entry.frame),
        source: "stream",
        interface: "ethernet",
        format: streamFormat("video", "ethernet"),
        stream: target,
        frameAgesMs: entries.map((entry) => listener.ageMs(entry)),
      };
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
      listener.close();
    }
  }

  /**
   * Records the screen for `durationMs`, sampled at `fps`. Listens first and uses a running stream
   * without touching the device; only when none runs does it start (and afterwards stop) a stream,
   * which read-only mode refuses.
   */
  async recordVideo(request: VideoRecordingOptions): Promise<VideoRecording> {
    const facade = await this.facadePromise;
    if (facade.type !== "c64u") throw new Error("Video recording is only available on C64 Ultimate and Ultimate 64");
    const options = { ...request, signal: this.captureSignal(request.signal) };
    options.signal.throwIfAborted();
    return this.withStreamNotes("video", options.signal, async () => {
      const found = await this.listenForRunningVideoStream(facade, options.stream);
      if (found) {
        try {
          return {
            ...(await this.recordFromListener(found.listener, options)),
            source: "stream" as const, interface: "ethernet" as const, format: streamFormat("video", "ethernet"), stream: found.target,
          };
        } finally {
          found.listener.close();
        }
      }
      // A cancel during the listen window must not start a stream.
      options.signal?.throwIfAborted();
      this.assertStreamStartAllowed("video");
      await this.stopC64uVideoCaptureSession(false);
      const { bindAddress, acceptsSource, addSource } = await this.resolveCaptureEndpoint(new URL(this.baseUrl).hostname);
      let port = 0;
      const listener = await VideoListener.open({
        group: DEFAULT_VIDEO_GROUP,
        port: 0,
        interfaceAddress: bindAddress,
        acceptsSource,
        // An injected source (tests) serves the unicast fallback as well; the request then carries port 0.
        open: this.openVideoSource ?? openUnicastSource(bindAddress, (bound) => { port = bound; }),
        now: this.clock,
      });
      let capture: CaptureStream | undefined;
      let recording: Omit<VideoRecording, "source" | "stream" | "interface" | "format"> | undefined;
      try {
        options.signal?.throwIfAborted();
        capture = await this.startCaptureStream(facade, "video", `${bindAddress}:${port}`, options.stream, {
          onSource: addSource, packetArrived: () => listener.packetCount > 0, signal: options.signal,
        }, { after: "recording" });
        recording = await this.recordFromListener(listener, options);
      } catch (error) {
        throw capture ? await capture.explain(error) : error;
      } finally {
        await capture?.end().finally(() => listener.close());
        listener.close();
      }
      const { link } = capture;
      const warnings = [...(recording.warnings ?? []), ...videoLossWarnings(listener.packedPacketsLost)];
      return { ...recording, source: "started" as const, interface: link.interface, format: link.format, ...(warnings.length > 0 ? { warnings } : {}) };
    });
  }

  /**
   * Takes frames from a running listener at `fps` until `durationMs` of stream time (frame arrival
   * times) have passed. A stream that stops delivering ends the recording with what was captured.
   */
  private recordFromListener(listener: VideoListener, options: VideoRecordingOptions): Promise<Omit<VideoRecording, "source" | "stream" | "interface" | "format">> {
    const intervalMs = 1000 / options.fps;
    const stallMs = options.stallMs ?? Math.max(2_000, intervalMs * 4);
    return new Promise((resolve, reject) => {
      const frames: RecordedFrame[] = [];
      let firstAt: number | null = null;
      let nextDueMs = 0;
      let settled = false;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: () => void = () => {};
      const finish = (error?: Error, warning?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(stallTimer);
        clearTimeout(hardTimer);
        unsubscribe();
        options.signal?.removeEventListener("abort", onAbort);
        if (error) { reject(error); return; }
        const last = frames[frames.length - 1];
        resolve({ backend: "c64u", frames, durationMs: last ? Math.round(last.atMs) : 0, ...(warning ? { warnings: [warning] } : {}) });
      };
      const onAbort = () => finish(options.signal?.reason instanceof Error ? options.signal.reason : new DOMException("Recording was cancelled", "AbortError"));
      const armStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          if (frames.length === 0) finish(new Error(`No video frame arrived for ${stallMs} ms while recording; the stream stopped or UDP from the device does not reach this host.`));
          else finish(undefined, `The stream stopped delivering frames after ${Math.round(frames[frames.length - 1]!.atMs)} ms; the recording is shorter than requested.`);
        }, stallMs);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) { onAbort(); return; }
      // Stream time normally ends the recording; this bound covers a stream that keeps sending but never completes a frame.
      hardTimer = setTimeout(() => finish(undefined, "Recording stopped at its time limit before the requested duration was reached."), options.durationMs + stallMs + 1_000);
      armStall();
      unsubscribe = listener.onFrame((entry: ListenedFrame) => {
        armStall();
        firstAt ??= entry.receivedAtMs;
        const atMs = entry.receivedAtMs - firstAt;
        if (atMs > options.durationMs) { finish(); return; }
        if (atMs + 1e-6 < nextDueMs) return;
        frames.push({ frame: entry.frame, atMs });
        nextDueMs = Math.max(nextDueMs + intervalMs, atMs);
        options.onProgress?.(Math.min(atMs, options.durationMs), options.durationMs);
        if (options.maxFrames !== undefined && frames.length >= options.maxFrames) finish(undefined, `Recording stopped at the limit of ${options.maxFrames} frames.`);
      });
    });
  }

  /**
   * Listens on the video group for `listenMs` and reports whether a stream is running. Changes
   * nothing on the device.
   */
  async videoStreamStatus(options: { readonly listenMs: number; readonly signal?: AbortSignal }): Promise<VideoStreamStatus> {
    const facade = await this.facadePromise;
    if (facade.type !== "c64u") throw new Error("Stream status is only available on C64 Ultimate and Ultimate 64");
    const { group, port } = await this.resolveVideoGroup(facade);
    const stream = `${group}:${port}`;
    // Null: the firmware has no list. A refusal, a server error and no answer go to the caller.
    const streams = await listRunningStreams(facade);
    const listed = streams ? { streams } : {};
    const elsewhere = streams?.filter((entry) => entry.stream === "video") ?? [];
    const empty = { ...listed, stream, framesPerSecond: null, newestPacketAgeMs: null, sourceAddress: null, listenMs: options.listenMs } as const;
    if (this.cannotListenOnGroup()) {
      return { ...empty, running: false, note: "The device is on this host, so it cannot send to a multicast group this host joins." };
    }
    let opened: { listener: VideoListener; target: string };
    try {
      opened = await this.openVideoGroupListener(facade);
    } catch (error) {
      return { ...empty, running: false, note: `Cannot join ${stream} (${this.normaliseError(error)}). Multicast may not reach this host (WSL2 NAT, Docker bridge, macOS without Local Network permission); the stream may still run.` };
    }
    const { listener } = opened;
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, options.listenMs);
        function done() { clearTimeout(timer); options.signal?.removeEventListener("abort", done); resolve(); }
        options.signal?.addEventListener("abort", done, { once: true });
      });
      options.signal?.throwIfAborted();
      const age = listener.packetAgeMs();
      const entries = listener.frames;
      const spanMs = entries.length >= 2 ? entries[entries.length - 1]!.receivedAtMs - entries[0]!.receivedAtMs : 0;
      const framesPerSecond = spanMs > 0 ? Math.round(((entries.length - 1) * 1000 / spanMs) * 10) / 10 : null;
      const running = age !== null && age < VIDEO_STOPPED_AGE_MS;
      return {
        ...listed,
        stream,
        running,
        framesPerSecond: running ? framesPerSecond : null,
        newestPacketAgeMs: age === null ? null : Math.round(age),
        sourceAddress: listener.sourceAddress,
        listenMs: options.listenMs,
        ...(running ? {} : { note: elsewhere.length > 0 && age === null
          ? `The device sends video to ${elsewhere.map((entry) => `${entry.receiver} over ${entry.interface === "wifi" ? "Wi-Fi" : "Ethernet"}`).join(" and ")}, and nothing arrived here on ${stream}.`
          : age === null
          ? `No video packet from the device arrived on ${stream} within ${options.listenMs} ms. Start one with c64_stream start to ${stream}; if a stream started elsewhere runs, multicast may not reach this host.`
          : `The newest video packet is ${Math.round(age)} ms old, so the stream has stopped.` }),
      };
    } finally {
      listener.close();
    }
  }

  /** Starts a stream on the interface that the options, the configuration or the device select. */
  private async openStreamLink(
    facade: C64Facade,
    stream: StreamKind,
    target: string,
    options: StreamOptions = {},
    defaults: StreamOptions = this.streamDefaults,
    hooks: CaptureStreamHooks = {},
    user = false,
  ): Promise<StreamLink> {
    const notes = this.streamNotes[stream];
    // A device that is off says so before the wait for a stop that is still due.
    if (streamRecords(stream).some((record) => !record.user)) await listRunningStreams(facade);
    await this.settle(facade, stream);
    const link = await openStream({ device: facade, stream, target, options, defaults, user, session: currentMcpSession(), start: this.resolvingStart, ...hooks });
    notes.push(...link.notes);
    return link;
  }

  /** Starts a stream for a capture on this host. `session`: the stream of a session that did not start needs no stop. */
  private async startCaptureStream(
    facade: C64Facade,
    stream: "video" | "audio",
    target: string,
    options: StreamOptions | undefined,
    hooks: CaptureStreamHooks,
    { exact = false, session = false, after = "capture" }: { readonly exact?: boolean; readonly session?: boolean; readonly after?: string } = {},
  ): Promise<CaptureStream> {
    // A capture takes every picture; leaving some out is for viewers of a running stream.
    const fixed: StreamOptions = stream === "video" ? { frameInterval: 1, palette: false } : exact ? { channelMode: "stereo", sampleRate: 48000 } : {};
    const endUnlisted = async (restoreUser = true): Promise<unknown> => {
      let failure: unknown;
      try { await this.ensureStreamSuccess(await facade.streamStop(stream), `stop ${stream} stream`); }
      catch (error) {
        failure = error;
        writeDiagnosticEvent(`${stream}_capture_stop_failed`, { error: this.normaliseError(error) });
        if (stream === "video" && !session) this.streamNotes.video.push({ text: `Video stream stop failed after the ${after}: ${error instanceof Error ? error.message : String(error)}` });
      }
      const notes = restoreUser ? await restartUnlisted(facade, stream, this.resolvingStart) : [];
      if (!session) this.streamNotes[stream].push(...notes);
      return failure;
    };
    let unlisted = false;
    let link: StreamLink;
    try {
      link = await this.openStreamLink(facade, stream, target, options, { ...this.streamDefaults, ...fixed }, { ...hooks, onUnlisted: () => { unlisted = true; hooks.onUnlisted?.(); } });
    } catch (error) {
      if (unlisted && !session) await endUnlisted();
      throw error;
    }
    return {
      link,
      end: async (restoreUser) => {
        if (link.unlisted) return endUnlisted(restoreUser);
        await this.settle(facade, stream);
        return stream === "audio" && streamRecords(stream).some((record) => !record.user && record.interface === link.interface)
          ? new ToolExecutionError("The sound was captured, but its stream still runs.") : undefined;
      },
      explain: async (error) => {
        if (link.unlisted || error instanceof ToolValidationError || (error instanceof Error && error.name === "AbortError") || hooks.signal?.aborted) return error;
        const reason = await lostStreamText(facade, stream, link.interface);
        return reason ? new ToolExecutionError(`The capture failed. ${reason}`, { cause: error }) : error;
      },
    };
  }

  /** Addresses that the running streams come from. They differ from the configured host when that is the other interface. */
  private async runningStreamSources(facade: C64Facade): Promise<string[]> {
    const running = await listRunningStreams(facade).catch(() => null);
    return running?.map((entry) => entry.source) ?? [];
  }

  private async captureC64uVideoFramesOnce(facade: C64Facade, count: number, stream: StreamOptions | undefined, signal: AbortSignal): Promise<FrameCaptureResult> {
    const host = new URL(this.baseUrl).hostname;
    const { bindAddress, acceptsSource, addSource } = await this.resolveCaptureEndpoint(host);
    const socket = createSocket("udp4");
    const assembler = new VideoFrameAssembler(VIDEO_SESSION_MAX_PACKETS);
    const completed: CapturedFrame[] = [];
    let failure: Error | null = null;
    let notify: () => void = () => {};
    // The device can send before its answer to the start arrives, so the socket collects from the beginning.
    socket.on("message", (msg, rinfo) => {
      if (completed.length >= count || !acceptsSource(rinfo.address)) return;
      const packet = this.parseVideoPacketOrNull(Buffer.from(msg));
      if (!packet) return;
      try {
        const assembled = assembler.add(packet);
        if (!assembled) return;
        completed.push(assembled.frame);
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
      }
      notify();
    });
    socket.on("error", (error) => {
      failure ??= error;
      notify();
    });

    const onAbort = () => {
      failure ??= new DOMException("Video capture was cancelled", "AbortError");
      notify();
    };
    signal.addEventListener("abort", onAbort, { once: true });

    let capture: CaptureStream | undefined;
    try {
      signal.throwIfAborted();
      await this.bindCaptureSocket(socket, bindAddress);
      const target = this.socketEndpoint(socket, bindAddress);
      capture = await this.startCaptureStream(facade, "video", target, stream, { onSource: addSource, packetArrived: () => assembler.packetsSeen > 0, signal });
      const { link } = capture;
      await new Promise<void>((resolve, reject) => {
        const timeoutMs = Math.max(1_500, count * 750);
        const timer = setTimeout(() => {
          reject(new Error(`Timed out after ${timeoutMs}ms while capturing ${count} video frame(s)${videoTimeoutHint(link, assembler, completed.length)}`));
        }, timeoutMs);
        notify = () => {
          if (failure) reject(failure);
          else if (completed.length >= count) resolve();
          else return;
          clearTimeout(timer);
        };
        notify();
      });
      const warnings = [...videoLossWarnings(assembler.packedPacketsLost)];
      return { backend: "c64u", frames: completed.slice(0, count), source: "started", interface: link.interface, format: link.format, ...(warnings.length > 0 ? { warnings } : {}) };
    } catch (error) {
      throw capture ? await capture.explain(error) : error;
    } finally {
      notify = () => {};
      signal.removeEventListener("abort", onAbort);
      await capture?.end().finally(() => closeQuietly(socket));
      closeQuietly(socket);
    }
  }

  private async ensureC64uVideoCaptureSession(facade: C64Facade, stream?: StreamOptions, signal: AbortSignal = this.shutdown.signal): Promise<C64uVideoCaptureSession> {
    const existing = this.c64uVideoCaptureSession;
    if (existing && this.canReuseSession(existing, facade, stream)) {
      if (existing.stopTimer) {
        clearTimeout(existing.stopTimer);
        existing.stopTimer = null;
      }
      if (existing.error) {
        throw existing.error;
      }
      return existing;
    }

    await this.stopC64uVideoCaptureSession();

    const host = new URL(this.baseUrl).hostname;
    const { bindAddress, acceptsSource, addSource } = await this.resolveCaptureEndpoint(host);
    const socket = createSocket("udp4");
    let target: string;
    try {
      await this.bindCaptureSocket(socket, bindAddress);
      target = this.socketEndpoint(socket, bindAddress);
    } catch (error) {
      // A socket whose bind failed still holds a handle under Node; close it so it does not leak.
      closeQuietly(socket);
      throw error;
    }

    const session: C64uVideoCaptureSession = {
      facade,
      socket,
      bindAddress,
      capture: null,
      notes: [],
      assembler: new VideoFrameAssembler(VIDEO_SESSION_MAX_PACKETS),
      frames: [],
      waiters: [],
      stopTimer: null,
      closed: false,
      error: null,
    };

    socket.on("message", (msg, rinfo) => {
      if (session.closed || !acceptsSource(rinfo.address)) {
        return;
      }
      const packet = this.parseVideoPacketOrNull(Buffer.from(msg));
      if (!packet) {
        return;
      }
      try {
        const assembled = session.assembler.add(packet);
        if (!assembled) {
          return;
        }
        session.frames.push(assembled);
        const kept = Math.max(VIDEO_SESSION_MAX_FRAMES, ...session.waiters.map((waiter) => waiter.count));
        if (session.frames.length > kept) session.frames.splice(0, session.frames.length - kept);
        this.flushC64uVideoCaptureWaiters(session);
      } catch (error) {
        this.rejectC64uVideoCaptureWaiters(session, error instanceof Error ? error : new Error(String(error)));
      }
    });

    socket.on("error", (error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      session.error = err;
      this.rejectC64uVideoCaptureWaiters(session, err);
    });

    try {
      session.capture = await this.startCaptureStream(facade, "video", target, stream, { onSource: addSource, packetArrived: () => session.assembler.packetsSeen > 0, signal }, { session: true });
      session.notes.push(...this.streamNotes.video.splice(0));
    } catch (error) {
      session.closed = true;
      socket.close();
      throw error;
    }

    this.c64uVideoCaptureSession = session;
    return session;
  }

  private async collectFramesFromC64uVideoCaptureSession(
    session: C64uVideoCaptureSession,
    count: number,
    options: { readonly fresh?: boolean; readonly signal?: AbortSignal } = {},
  ): Promise<readonly CapturedFrame[]> {
    if (session.error) {
      throw session.error;
    }
    const startIndex = options.fresh ? session.assembler.packetsSeen : 0;
    const existingFrames = this.sessionFramesFrom(session, startIndex, count);
    if (existingFrames.length >= count) {
      return existingFrames;
    }

    options.signal?.throwIfAborted();
    const onAbort = () => this.rejectC64uVideoCaptureWaiters(session, new DOMException("Video capture was cancelled", "AbortError"));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    return await new Promise<readonly CapturedFrame[]>((resolve, reject) => {
      const timeoutMs = Math.max(1_500, count * 750);
      const timer = setTimeout(() => {
        const waiterIndex = session.waiters.indexOf(waiter);
        if (waiterIndex >= 0) {
          session.waiters.splice(waiterIndex, 1);
        }
        const received = this.sessionFramesFrom(session, startIndex, count).length;
        reject(new Error(`Timed out after ${timeoutMs}ms while capturing ${count} video frame(s)${session.capture ? videoTimeoutHint(session.capture.link, session.assembler, received) : ""}`));
      }, timeoutMs);

      const waiter = {
        count,
        startIndex,
        resolve: (frames: readonly CapturedFrame[]) => {
          clearTimeout(timer);
          resolve(frames);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
        timer,
      };

      session.waiters.push(waiter);
      this.flushC64uVideoCaptureWaiters(session);
    }).finally(() => options.signal?.removeEventListener("abort", onAbort));
  }

  private flushC64uVideoCaptureWaiters(session: C64uVideoCaptureSession): void {
    for (let index = session.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = session.waiters[index];
      const frames = this.sessionFramesFrom(session, waiter.startIndex, waiter.count);
      if (frames.length >= waiter.count) {
        session.waiters.splice(index, 1);
        waiter.resolve(frames);
      }
    }
  }

  /** The first `count` complete frames of the session whose packets all arrived at or after `startIndex`. */
  private sessionFramesFrom(session: C64uVideoCaptureSession, startIndex: number, count: number): CapturedFrame[] {
    const frames: CapturedFrame[] = [];
    for (const entry of session.frames) {
      if (entry.firstPacketIndex < startIndex) continue;
      frames.push(entry.frame);
      if (frames.length >= count) break;
    }
    return frames;
  }

  private rejectC64uVideoCaptureWaiters(session: C64uVideoCaptureSession, error: Error): void {
    while (session.waiters.length > 0) {
      const waiter = session.waiters.pop();
      if (waiter) {
        waiter.reject(error);
      }
    }
  }

  private scheduleC64uVideoCaptureStop(keepAliveMs: number): void {
    const session = this.c64uVideoCaptureSession;
    if (!session || session.closed) {
      return;
    }
    if (session.stopTimer) {
      clearTimeout(session.stopTimer);
      session.stopTimer = null;
    }
    const timer = setTimeout(() => {
      void withStreamLock("video", async () => {
        // The timer may have expired while another capture held the lock and
        // subsequently extended the session. Do not close its renewed stream.
        if (this.c64uVideoCaptureSession === session && session.stopTimer === timer) {
          this.streamNotes.video.length = 0;
          await this.stopC64uVideoCaptureSession();
          logProblems(this.streamNotes.video);
        }
      }).catch(() => {});
    }, Math.max(0, keepAliveMs));
    session.stopTimer = timer;
  }

  /** Ends the session and its stream. What the stream replaced runs again, but not the stream of the user when `restoreUser` is false. */
  private async stopC64uVideoCaptureSession(restoreUser = true): Promise<void> {
    const session = this.c64uVideoCaptureSession;
    // The socket stays open until the device has stopped sending to it.
    const error = await this.closeC64uVideoCaptureSession()?.end(restoreUser).finally(() => session?.socket.close());
    if (session && !session.capture) session.socket.close();
    if (error !== undefined && session?.capture?.link.unlisted) throw error;
  }

  /** Closes the session on this side and returns its stream, which still runs. */
  private closeC64uVideoCaptureSession(): CaptureStream | null {
    const session = this.c64uVideoCaptureSession;
    if (!session) return null;
    this.c64uVideoCaptureSession = null;
    session.closed = true;
    if (session.stopTimer) {
      clearTimeout(session.stopTimer);
      session.stopTimer = null;
    }
    this.streamNotes.video.push(...session.notes.splice(0).filter((note) => note.problem));
    this.rejectC64uVideoCaptureWaiters(session, new Error("Video capture session closed"));
    return session.capture;
  }

  /**
   * Several pictures are taken one video frame apart, by stopping the CPU once per frame. When that is not possible
   * they are taken while the CPU runs, which skips frames; they then carry no frame number, and a warning says so.
   */
  private async captureViceFrames(viceFacade: ViceBackend, count: number, area: ViceFrameArea, signal?: AbortSignal): Promise<FrameCaptureResult> {
    const frames: CapturedFrame[] = [];
    const warnings = new Set<string>();
    if (count > 1 && !viceFacade.isCpuStopped()) {
      try {
        const snapshots = await captureConsecutiveViceFrames(viceFacade, count, signal);
        for (const [index, snapshot] of snapshots.entries()) {
          const { frame, warning } = this.normaliseViceDisplaySnapshot(snapshot, area);
          frames.push({ ...frame, frameNumber: index });
          if (warning) warnings.add(warning);
        }
        return { backend: "vice", frames, source: "emulator", ...(warnings.size > 0 ? { warnings: [...warnings] } : {}) };
      } catch (error) {
        if (!(error instanceof FramesNotSteppedError)) throw error;
        warnings.add(`The pictures are not consecutive video frames: ${error.message} VICE ran on between them, so they do not show the speed or the smoothness of a movement.`);
      }
    }
    for (let index = 0; index < count; index += 1) {
      signal?.throwIfAborted();
      const snapshot = await this.captureViceDisplaySnapshot(viceFacade);
      const { frame, warning } = this.normaliseViceDisplaySnapshot(snapshot, area);
      frames.push(frame);
      if (warning) warnings.add(warning);
    }
    // Checked after the capture, so that a checkpoint hit between two frames is reported too.
    if (count > 1 && viceFacade.isCpuStopped?.()) {
      warnings.add("The CPU is stopped, so VICE renders no new frames: frames captured after the stop show the same picture.");
    }

    return { backend: "vice", frames, source: "emulator", ...(warnings.size > 0 ? { warnings: [...warnings] } : {}) };
  }

  /**
   * Reads the VICE display. Only an empty frame (VICE has not rendered one yet) is retried; a
   * monitor error, a timeout or a lost session is reported at once.
   */
  private async captureViceDisplaySnapshot(viceFacade: ViceBackend): Promise<{
    readonly debugWidth: number;
    readonly debugHeight: number;
    readonly offsetX?: number;
    readonly offsetY?: number;
    readonly innerWidth?: number;
    readonly innerHeight?: number;
    readonly bitsPerPixel: number;
    readonly pixels: Uint8Array | Buffer;
  }> {
    const attempts = 8;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const snapshot = await viceFacade.withMonitor((client) => client.displayGet({}));
      if (snapshot.pixels.length > 0) {
        return snapshot;
      }
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, 150 * attempt)));
      }
    }
    throw new Error(`VICE display capture returned an empty frame ${attempts} times`);
  }

  private async captureC64uAudioSamples(facade: C64Facade, pairsAt: (sampleRate: number) => number, options: AudioCaptureOptions): Promise<SampleCaptureResult> {
    // There is no passive audio capture: it always starts a stream, which needs write access.
    this.assertStreamStartAllowed("audio");
    const signal = this.captureSignal(options.signal);
    return this.withStreamNotes("audio", signal, () => this.captureC64uAudioSamplesOnce(facade, pairsAt, { ...options, signal }));
  }

  /** `pairsAt` gives the number of stereo pairs to collect at 48000 or 24000 Hz; the interface decides which rate it is. */
  /** Where the last starts of sound captures sent their packets. */
  private soundEndpoints: string[] = [];

  private async captureC64uAudioSamplesOnce(facade: C64Facade, pairsAt: (sampleRate: number) => number, options: AudioCaptureOptions): Promise<SampleCaptureResult> {
    options.signal?.throwIfAborted();
    const host = new URL(this.baseUrl).hostname;
    const { bindAddress, acceptsSource } = await this.resolveCaptureEndpoint(host);
    let socket: Socket | undefined;
    // The address of the interface that sends the stream. Firmware without the list has one interface with streams.
    let source: string | null = null;
    let unlisted = false;
    let stranger: string | undefined;
    let chunks: Int16Array[] = [];
    let collectedPairs = 0;
    let samplePairs = pairsAt(48000);
    let recorder: WifiSoundRecorder | undefined;
    let captureError: Error | null = null;
    let captureSettled = false;
    let notifyCapture: () => void = () => {};
    let datagramSeen = false;
    let nextNumber: number | undefined;
    let wiredPacketsMissing = 0;
    let gate = new SoundGate("ethernet");

    // The firmware can emit UDP before its REST response reaches us. Listen
    // before starting, and cap collection even while start/config/stop requests are pending.
    const onMessage = (msg: Buffer, rinfo: { address: string }) => {
      // The device sends a datagram of 2 bytes to learn the address of this host before it starts a stream.
      if (msg.length <= AUDIO_STREAM_HEADER_BYTES) return;
      const address = rinfo.address.replace(/^::ffff:/i, "");
      // Accept sound only from the device.
      if (unlisted ? !acceptsSource(address) : address !== source) {
        if (source !== null) stranger = address;
        return;
      }
      datagramSeen = true;
      if (captureSettled || captureError || collectedPairs >= samplePairs) return;
      try {
        const packets = gate.take(msg);
        if (gate.unknownFormat !== null) {
          throw new Error(`The device sends sound in format ${gate.unknownFormat}, which this version of C64 Bridge does not know. Update C64 Bridge, or use interface "ethernet".`);
        }
        for (const packet of packets) {
          if (recorder) {
            recorder.add(packet.packed!);
            collectedPairs = recorder.pairs;
          } else {
            if (nextNumber !== undefined) wiredPacketsMissing += (packet.number - nextNumber) & 0xffff;
            nextNumber = (packet.number + 1) & 0xffff;
            const samples = packet.samples.subarray(0, 2 * (samplePairs - collectedPairs));
            chunks.push(samples);
            collectedPairs += samples.length / 2;
          }
        }
      } catch (error) {
        captureError = error instanceof Error ? error : new Error(String(error));
      }
      notifyCapture();
    };
    const onError = (error: Error) => {
      captureError = error;
      notifyCapture();
    };
    const onAbort = () => {
      captureError = new DOMException("Audio capture was cancelled by the client", "AbortError");
      notifyCapture();
    };
    // Every start has its own port so late packets from earlier starts stay out of the capture.
    const closePort = () => {
      if (!socket) return;
      socket.off("message", onMessage);
      closeQuietly(socket);
    };
    const openPort = async (used: readonly string[]) => {
      closePort();
      const open = async () => {
        socket = createSocket("udp4");
        socket.on("message", onMessage);
        socket.on("error", onError);
        await this.bindCaptureSocket(socket, bindAddress);
        return this.socketEndpoint(socket, bindAddress);
      };
      // The system can give a port again that packets still go to. It stays taken until there is another one.
      const known: Socket[] = [];
      try {
        for (;;) {
          const endpoint = await open();
          if (!this.soundEndpoints.includes(endpoint) && !used.includes(endpoint)) {
            this.soundEndpoints = [...this.soundEndpoints, endpoint].slice(-REMEMBERED_SOUND_PORTS);
            return endpoint;
          }
          socket!.off("message", onMessage);
          known.push(socket!);
          if (known.length > 2 * REMEMBERED_SOUND_PORTS) throw new Error("The system gives no free UDP port for the capture.");
        }
      } finally {
        known.forEach(closeQuietly);
      }
    };
    const strangePackets = () => (stranger !== undefined
      ? `Ignored sound packets from ${stranger}. The device lists ${source} as the source of this stream.`
      : gate.rejected > 0 ? `${gate.rejected} packet(s) arrived that cannot be read as sound of this stream, so none of them is used. ${WIFI_LOSS_HINT}` : undefined);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    let capture: CaptureStream | undefined;
    let result: SampleCaptureResult | undefined;
    let stopError: unknown;
    try {
      capture = await this.startCaptureStream(facade, "audio", bindAddress, options.stream, {
        openPort,
        strangePackets,
        onUnlisted: () => { unlisted = true; },
        onAttempt: (link, sampleRate) => {
          samplePairs = pairsAt(sampleRate);
          chunks = [];
          collectedPairs = 0;
          nextNumber = undefined;
          wiredPacketsMissing = 0;
          gate = new SoundGate(link);
          source = null;
          stranger = undefined;
          recorder = link === "wifi" ? new WifiSoundRecorder(samplePairs, sampleRate) : undefined;
        },
        onSource: (address) => { source = address; },
        packetArrived: () => gate.recognised > 0 || captureError !== null,
        signal: options.signal,
      }, { exact: options.exact });
      const { link } = capture;

      await new Promise<void>((resolve, reject) => {
        const sampleRateHz = ((options.sampleRateHz ?? C64U_NTSC_AUDIO_SAMPLE_RATE) * link.sampleRate) / 48000;
        const timeoutMs = options.timeoutMs ?? audioCaptureTimeoutMs(samplePairs, sampleRateHz);
        // The stream sends a datagram every few milliseconds; none at all means UDP from the device does not arrive.
        const silenceTimer = setTimeout(() => {
          if (captureSettled || datagramSeen) return;
          captureSettled = true;
          clearTimeout(timer);
          reject(new Error(strangePackets() ?? `No audio datagram arrived within ${AUDIO_FIRST_DATAGRAM_TIMEOUT_MS}ms after the audio stream started. Check that UDP from the device reaches this host (firewall, network route).`));
        }, Math.min(AUDIO_FIRST_DATAGRAM_TIMEOUT_MS, timeoutMs));
        const timer = setTimeout(() => {
          clearTimeout(silenceTimer);
          captureSettled = true;
          // UDP drops packets, so a count-based capture can fall short. Analysis accepts what arrived.
          if (options.acceptPartial && collectedPairs * 2 >= MIN_PARTIAL_AUDIO_VALUES) {
            resolve();
            return;
          }
          const hint = link.interface === "wifi" ? ` over Wi-Fi; ${collectedPairs} arrived. ${WIFI_LOSS_HINT}` : "";
          const strange = gate.rejected > 0 ? `; ${gate.rejected} packet(s) were left out, because they are not sound of this stream` : "";
          reject(new Error(`Timed out after ${timeoutMs}ms while capturing ${samplePairs} audio sample pair(s)${strange}${hint}`));
        }, timeoutMs);

        notifyCapture = () => {
          if (captureSettled) return;
          if (captureError || collectedPairs >= samplePairs) {
            captureSettled = true;
            clearTimeout(timer);
            clearTimeout(silenceTimer);
            if (captureError) reject(captureError);
            else resolve();
          }
        };
        notifyCapture();
      });

      if (options.exact && wiredPacketsMissing > 0) {
        throw new ToolExecutionError(`${wiredPacketsMissing} sound packet(s) were lost over Ethernet or came late, so the capture is not exact. Capture again.`);
      }
      const samples = recorder?.samples() ?? new Int16Array(collectedPairs * 2);
      if (!recorder) {
        let offset = 0;
        for (const chunk of chunks) {
          samples.set(chunk, offset);
          offset += chunk.length;
        }
      }
      const loss: SoundLoss | undefined = recorder ? { ...recorder.loss, packetsRejected: gate.rejected }
        : wiredPacketsMissing > 0 || gate.rejected > 0
          ? { packetsReceived: gate.recognised, packetsLost: wiredPacketsMissing, packetsRejected: gate.rejected, filledPairs: 0, restarts: 0, positions: [] } : undefined;
      const baseRateHz = options.sampleRateHz ?? await this.getC64uAudioSampleRate(facade);
      const notes = [...(loss ? soundLossWarnings(loss, link.interface) : [])];
      result = {
        backend: "c64u",
        channels: 2,
        sampleRateHz: (baseRateHz * link.sampleRate) / 48000,
        samplePairs: collectedPairs,
        samples,
        interface: link.interface,
        format: link.format,
        ...(loss ? { loss } : {}),
        ...(notes.length > 0 ? { warnings: notes } : {}),
      };
    } catch (error) {
      throw capture ? await capture.explain(error) : error;
    } finally {
      captureSettled = true;
      notifyCapture = () => {};
      options.signal?.removeEventListener("abort", onAbort);
      // Also after a failed bind: the socket still holds a handle under Node.
      stopError = await capture?.end().finally(closePort);
      closePort();
    }
    if (stopError !== undefined) throw stopError;
    return result;
  }

  /** System Mode of a C64U or Ultimate 64 and the clock it gives; null for other backends and when it cannot be read. */
  async readClockSystem(pinnedFacade?: C64Facade): Promise<{ readonly mode: string; readonly system: "PAL" | "NTSC" } | null> {
    const facade = pinnedFacade ?? await this.facadePromise;
    if (facade.type !== "c64u") return null;
    try {
      const mode = readSystemMode(await facade.configGet(C64U_SYSTEM_MODE_CATEGORY, C64U_SYSTEM_MODE_ITEM));
      const system = clockOfSystemMode(mode);
      return mode && system ? { mode, system } : null;
    } catch {
      return null;
    }
  }

  private async getC64uAudioSampleRate(facade: C64Facade): Promise<number> {
    try {
      const response = await facade.configGet(C64U_SYSTEM_MODE_CATEGORY, C64U_SYSTEM_MODE_ITEM);
      return audioSampleRateForSystemMode(readSystemMode(response));
    } catch {
      // Fall back to PAL below.
    }
    return C64U_PAL_AUDIO_SAMPLE_RATE;
  }

  /**
   * Local address to bind the capture socket to, and a filter that accepts UDP
   * packets only from the device. The device host is resolved once here; `moreSources` and `addSource`
   * take further addresses of the device, which sends from the interface that carries the stream. A
   * device on loopback (the mock) is reached and heard on loopback.
   */
  private async resolveCaptureEndpoint(
    remoteHost: string,
    moreSources: readonly string[] = [],
  ): Promise<{ bindAddress: string; acceptsSource: (address: string) => boolean; addSource: (address: string) => void }> {
    const loopback = isLoopbackHost(remoteHost);
    let deviceAddresses: string[];
    try {
      const resolved = await lookup(remoteHost, { all: true, family: 4 });
      deviceAddresses = resolved.map((entry) => entry.address);
    } catch (error) {
      if (!loopback) {
        throw new Error(`Cannot resolve the device host '${remoteHost}' to an IPv4 address for stream capture: ${error instanceof Error ? error.message : String(error)}`);
      }
      deviceAddresses = ["127.0.0.1"];
    }
    const deviceIsLoopback = loopback || deviceAddresses.every((address) => address.startsWith("127."));
    const acceptsSource = (address: string) => deviceIsLoopback
      ? address.startsWith("127.")
      : deviceAddresses.includes(address.replace(/^::ffff:/i, ""));
    const addSource = (address: string) => { deviceAddresses.push(address); };
    moreSources.forEach(addSource);
    return { bindAddress: await this.resolveLocalCaptureAddress(remoteHost, deviceIsLoopback), acceptsSource, addSource };
  }

  private async resolveLocalCaptureAddress(remoteHost: string, deviceIsLoopback = isLoopbackHost(remoteHost)): Promise<string> {
    const socket = createSocket("udp4");
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.connect(64, remoteHost, () => {
          socket.off("error", reject);
          resolve();
        });
      });
      const address = socket.address();
      if (typeof address === "object" && address.address) {
        return address.address;
      }
    } catch {
      // Handled below.
    } finally {
      socket.close();
    }
    // Falling back to loopback would tell the device to stream to itself, and
    // the caller would only see a capture timeout.
    if (deviceIsLoopback) return "127.0.0.1";
    throw new Error(`Cannot find a local network address that reaches the device at ${remoteHost}; the stream target must be an address the device can send to. Check the network route to the device.`);
  }

  private async bindCaptureSocket(socket: Socket, bindAddress: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, bindAddress, () => {
        socket.off("error", reject);
        resolve();
      });
    });
    enlargeReceiveBuffer(socket);
  }

  private socketEndpoint(socket: Socket, bindAddress: string): string {
    const address = socket.address();
    if (!address || typeof address === "string") {
      throw new Error("Unable to determine UDP capture socket endpoint");
    }
    return `${bindAddress}:${address.port}`;
  }

  /**
   * Starts a stream. When the device answers "Network Host Resolve Error", sends
   * one ICMP echo to the device so it has to address a reply to this host, then
   * retries the start once.
   */
  private async startStreamResolvingHost(
    start: () => Promise<StartResult>,
    stream: StreamKind,
    target: string,
  ): Promise<StartResult> {
    let firstResult: StartResult | undefined;
    let firstError: unknown;
    try {
      const result = await start();
      if (result.success || !isStreamHostResolveFailure(result.details)) {
        return result;
      }
      firstResult = result;
    } catch (error) {
      if (!isStreamHostResolveFailure(error)) {
        throw error;
      }
      firstError = error;
    }

    // A ping from this host only helps when the stream target is this host: the device then has to
    // address the echo reply to it and learns its address. Any other target stays unresolvable.
    const targetHost = streamTargetHost(target);
    if (targetHost === null || !isLocalAddress(targetHost)) {
      if (firstResult) {
        return firstResult;
      }
      throw firstError;
    }

    const host = new URL(this.baseUrl).hostname;
    writeDiagnosticEvent("stream_start_host_resolve_retry", { stream, target, host });
    await this.primeDeviceNeighborCache(host);

    try {
      const retry = await start();
      if (retry.success || !isStreamHostResolveFailure(retry.details)) {
        return retry;
      }
    } catch (error) {
      if (!isStreamHostResolveFailure(error)) {
        throw error;
      }
    }
    throw new Error(
      `The Ultimate at ${host} could not resolve stream target ${target} (${STREAM_HOST_RESOLVE_ERROR}) even after pinging it from this host. ` +
        "Check that this host is on the same network as the device, or use a multicast target.",
    );
  }

  /** Best effort: ping failure (missing binary, blocked ICMP) is ignored and the caller retries anyway. */
  private async primeDeviceNeighborCache(host: string): Promise<void> {
    const pingHost = pingableHost(host);
    if (!pingHost) {
      writeDiagnosticEvent("stream_start_ping_failed", { host, message: "host is not a plain hostname or address" });
      return;
    }
    await new Promise<void>((resolve) => {
      execFile("ping", neighborPrimeArgs(pingHost), { timeout: NEIGHBOR_PRIME_TIMEOUT_MS, windowsHide: true }, (error) => {
        if (error) {
          writeDiagnosticEvent("stream_start_ping_failed", { host, message: error.message });
        }
        resolve();
      });
    });
  }

  private async ensureStreamSuccess(result: RunBasicResult, action: string): Promise<void> {
    if (result.success) {
      return;
    }
    throw new Error(`Failed to ${action}: ${JSON.stringify(result.details ?? null)}`);
  }

  /** Ignored video datagrams not yet reported, and when the last report was written. */
  private ignoredVideoPackets = 0;
  private ignoredVideoReportAt = 0;

  private parseVideoPacketOrNull(payload: Buffer): ReturnType<typeof parseVideoPacket> | null {
    try {
      return parseVideoPacket(payload);
    } catch (error) {
      // A hostile stream can send thousands of bad datagrams per second: report at most one record
      // per interval, carrying the number ignored since the previous record and the latest reason.
      this.ignoredVideoPackets += 1;
      const now = Date.now();
      if (now - this.ignoredVideoReportAt >= IGNORED_VIDEO_REPORT_INTERVAL_MS) {
        writeDiagnosticEvent("capture_video_packet_ignored", {
          message: error instanceof Error ? error.message : String(error),
          bytes: payload.length,
          ignoredPackets: this.ignoredVideoPackets,
        });
        this.ignoredVideoPackets = 0;
        this.ignoredVideoReportAt = now;
      }
      return null;
    }
  }

  /**
   * Crops a VICE display snapshot to the inner area VICE reports (XO, YO, IW, IH of Display Get),
   * so the geometry does not depend on what the screen shows. With `area` "canvas", or when the
   * snapshot cannot be cropped, the whole canvas is returned; an unusable inner area is reported.
   * On the x64sc PAL canvas (504 x 312) the inner area starts one row above the reported YO, see `VICE_PAL_*`.
   * `area` "displayed" returns the 384 x 272 displayed area, which is known only for that canvas.
   */
  private normaliseViceDisplaySnapshot(snapshot: {
    readonly debugWidth: number;
    readonly debugHeight: number;
    readonly offsetX?: number;
    readonly offsetY?: number;
    readonly innerWidth?: number;
    readonly innerHeight?: number;
    readonly bitsPerPixel: number;
    readonly pixels: Uint8Array | Buffer;
  }, area: ViceFrameArea = "inner"): { frame: CapturedFrame; warning?: string } {
    const bytesPerPixel = snapshot.bitsPerPixel > 0 && snapshot.bitsPerPixel % 8 === 0
      ? snapshot.bitsPerPixel / 8
      : 0;
    const pixels = Uint8Array.from(snapshot.pixels);
    const whole: CapturedFrame = {
      frameNumber: null,
      width: snapshot.debugWidth,
      height: snapshot.debugHeight,
      bitsPerPixel: snapshot.bitsPerPixel,
      pixels,
      complete: true,
    };
    const canCrop = bytesPerPixel > 0
      && snapshot.debugWidth > 0
      && snapshot.debugHeight > 0
      && pixels.length >= snapshot.debugWidth * snapshot.debugHeight * bytesPerPixel;
    if (area === "canvas" || !canCrop) {
      return { frame: whole };
    }

    let left = snapshot.offsetX ?? 0;
    let top = snapshot.offsetY ?? 0;
    let width = snapshot.innerWidth ?? 0;
    let height = snapshot.innerHeight ?? 0;
    const pal = snapshot.debugWidth === VICE_PAL_CANVAS.width && snapshot.debugHeight === VICE_PAL_CANVAS.height;
    if (area === "displayed") {
      if (!pal) {
        return {
          frame: whole,
          warning: `The displayed area is known only for a ${VICE_PAL_CANVAS.width} x ${VICE_PAL_CANVAS.height} canvas (x64sc PAL); VICE rendered ${snapshot.debugWidth} x ${snapshot.debugHeight}, so the whole canvas was returned.`,
        };
      }
      ({ x: left, y: top, width, height } = VICE_PAL_DISPLAYED_AREA);
    } else if (pal && top > 0) {
      top -= VICE_PAL_INNER_ROW_SHIFT;
    }
    if (width <= 0 || height <= 0 || left + width > snapshot.debugWidth || top + height > snapshot.debugHeight) {
      return {
        frame: whole,
        warning: `VICE reported an inner screen area (${width} x ${height} at ${left},${top}) outside its ${snapshot.debugWidth} x ${snapshot.debugHeight} canvas; the whole canvas was returned.`,
      };
    }

    const rowStride = snapshot.debugWidth * bytesPerPixel;
    const croppedRowStride = width * bytesPerPixel;
    const cropped = new Uint8Array(croppedRowStride * height);
    for (let row = 0; row < height; row += 1) {
      const sourceStart = ((top + row) * rowStride) + (left * bytesPerPixel);
      cropped.set(pixels.subarray(sourceStart, sourceStart + croppedRowStride), row * croppedRowStride);
    }

    return {
      frame: {
        frameNumber: null,
        width,
        height,
        bitsPerPixel: snapshot.bitsPerPixel,
        pixels: cropped,
        complete: true,
      },
    };
  }

  /**
   * Low-level memory read that transparently handles devices returning either
   * raw binary bytes or JSON with a base64 payload.
   * Public to allow advanced polling and monitoring use cases. Without `view` it returns what the CPU reads. A caller
   * that means the chip registers passes "io" and one that means what the VIC-II displays passes "ram"; only VICE can
   * tell them apart, and the Ultimate answers with the CPU's view.
   */
  async readMemoryRaw(address: number, length: number, pinnedFacade?: C64Facade, view?: MemoryView): Promise<Uint8Array> {
    validateMemoryRange(address, length);
    try {
      const facade = pinnedFacade ?? await this.facadePromise;
      const bytes = view && facade.readMemoryView
        ? await facade.readMemoryView(view, address, length)
        : await facade.readMemory(address, length);
      if (bytes.length !== length) {
        throw new Error(`Memory read at ${this.formatAddress(address)} returned ${bytes.length} bytes instead of ${length}`);
      }
      return bytes;
    } catch (facadeError) {
      if (!(facadeError instanceof Error) || (facadeError as any).code !== "UNSUPPORTED") {
        throw facadeError;
      }
    }

    const addrStr = this.formatAddress(address);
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
        throw new Error(`Memory read at ${addrStr} returned a JSON body without data${Array.isArray(errors) && errors.length > 0 ? `: ${errors.map(String).join("; ")}` : ""}`);
      }
      bytes = parsed === undefined ? this.extractBytes(text) : this.extractBytes((parsed as { data?: unknown } | null)?.data ?? parsed);
    } else {
      bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : this.extractBytes(body);
    }
    if (bytes.length !== length) {
      throw new Error(`Memory read at ${addrStr} returned ${bytes.length} bytes instead of ${length}`);
    }
    return bytes;
  }

  /**
   * Low-level memory write that delegates to the active backend's facade.
   * Public so tools that need to drive cross-platform machine state (e.g.
   * keyboard-buffer injection) can avoid backend-specific paths.
   */
  async writeMemoryRaw(address: number, bytes: Uint8Array | Buffer, pinnedFacade?: C64Facade): Promise<void> {
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      throw new Error("Address must be within 0x0000 - 0xFFFF");
    }
    const facade = pinnedFacade ?? await this.facadePromise;
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    validateMemoryRange(address, buf.length);
    await facade.writeMemory(address, buf);
  }

  /**
   * Inject a sequence of PETSCII byte values into the KERNAL keyboard buffer
   * using shared memory writes. Works on both C64U and VICE because both
   * backends expose `writeMemory`/`readMemory` against the C64 zero-page and
   * the keyboard queue at $0277.
   *
   * The KERNAL buffer ($0277-$0280) holds 10 bytes; $00C6 (NDX) tracks the
   * number of pending characters. We chunk the input, then poll NDX until
   * the kernel has consumed each chunk before queueing the next one.
   *
   * @param bytes      Raw PETSCII bytes (already token-expanded by caller)
   * @param options    Optional knobs for chunk size, drain timing, and total
   *                   timeout. The defaults mirror KERNAL behavior.
   */
  async injectKeyboardQueue(
    bytes: Uint8Array | Buffer | readonly number[],
    options?: {
      readonly chunkSize?: number;
      readonly drainPollMs?: number;
      readonly drainTimeoutMs?: number;
      readonly pinnedFacade?: C64Facade;
      /** Stops waiting for the queue to drain (and aborts the VICE feed) when the request is cancelled. */
      readonly signal?: AbortSignal;
      /** The keys start the program with this entry. It may use $00C6 for its own data, so a value there is no waiting key. */
      readonly entry?: number;
    },
  ): Promise<{ delivered: number; status?: "drained" | "queued" | "stopped"; pending?: number; stoppedAt?: number }> {
    const data = Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
    if (data.length === 0) {
      return { delivered: 0 };
    }
    const chunkSize = Math.max(1, Math.min(10, options?.chunkSize ?? 10));
    const pollMs = Math.max(1, options?.drainPollMs ?? 8);

    const facade = options?.pinnedFacade ?? await this.facadePromise;
    // One injection per machine at a time: two calls writing the queue in turn would mix or drop each other's bytes.
    return this.withKeyboardLock(facade, async () => {
      if (facade.feedKeyboard) {
        // VICE counts the bytes it queues (a NUL is dropped) and needs about 150 ms per key at least.
        const queuedBytes = data.reduce((count, byte) => count + (byte === 0 ? 0 : 1), 0);
        const timeoutMs = Math.max(50, options?.drainTimeoutMs ?? Math.max(2_000, queuedBytes * 150));
        const fed = await facade.feedKeyboard(data, { drainTimeoutMs: timeoutMs, ...(options?.signal ? { signal: options.signal } : {}), ...(options?.entry === undefined ? {} : { entry: options.entry }) });
        if (fed.status === "timeout") {
          throw new KeyboardQueueDrainTimeoutError(fed.delivered, data.length, timeoutMs, fed.pending);
        }
        return {
          delivered: fed.delivered,
          status: fed.status,
          pending: fed.pending,
          ...(fed.stoppedAt === undefined ? {} : { stoppedAt: fed.stoppedAt }),
        };
      }
      const totalTimeoutMs = Math.max(50, options?.drainTimeoutMs ?? 2000);
      const KEYD = 0x0277; // KERNAL keyboard buffer base
      const NDX = 0x00C6;  // pending byte count

      /** Waits until NDX is 0 and returns 0, or returns the count still pending at the timeout. */
      const waitForEmptyQueue = async (): Promise<number> => {
        const drainStart = Date.now();
        for (;;) {
          options?.signal?.throwIfAborted();
          const ndx = (await facade.readMemory(NDX, 1))[0] ?? 0;
          if (ndx === 0) return 0;
          if (Date.now() - drainStart >= totalTimeoutMs) return ndx;
          await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
        }
      };

      // Bytes still queued from earlier input (a keypress, a call that timed out) must not be overwritten.
      let pending = await waitForEmptyQueue();
      if (pending > 0) {
        throw new KeyboardQueueDrainTimeoutError(0, data.length, totalTimeoutMs, pending);
      }
      let delivered = 0;
      for (let offset = 0; offset < data.length; offset += chunkSize) {
        const slice = data.subarray(offset, Math.min(data.length, offset + chunkSize));
        // Write the bytes into the queue first so KERNAL never reads a stale
        // length+old-byte combination.
        await facade.writeMemory(KEYD, Buffer.from(slice));
        await facade.writeMemory(NDX, Buffer.from([slice.length]));
        delivered += slice.length;

        // Drain before another write. Overwriting a non-empty KERNAL queue loses
        // user input, so a timeout is an explicit partial-delivery failure.
        pending = await waitForEmptyQueue();
        if (pending > 0 && options?.entry !== undefined && delivered === data.length) {
          // The KERNAL moves the queue down for each key that it reads. When the queue is no longer as it was written, the
          // keys were read, and the program that they started has changed $00C6.
          const queue = await facade.readMemory(KEYD, slice.length);
          if (!slice.equals(queue)) return { delivered };
        }
        if (pending > 0) {
          throw new KeyboardQueueDrainTimeoutError(delivered, data.length, totalTimeoutMs, pending);
        }
      }
      return { delivered };
    });
  }

  /** Keyboard injections per facade, chained so each starts after the previous one ended. */
  private readonly keyboardLocks = new WeakMap<C64Facade, Promise<unknown>>();

  private async withKeyboardLock<T>(facade: C64Facade, fn: () => Promise<T>): Promise<T> {
    const previous = this.keyboardLocks.get(facade) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    const settled = run.catch(() => undefined);
    this.keyboardLocks.set(facade, settled);
    try {
      return await run;
    } finally {
      if (this.keyboardLocks.get(facade) === settled) this.keyboardLocks.delete(facade);
    }
  }

    /** `continue_execution`: lets the CPU run and ends the explicit pause and any debugger stop. */
    async viceExitMonitor(): Promise<{ resumed?: boolean; stopped?: boolean }> {
      const backend = await this.requireViceBackend();
      const result = await backend.continueExecution();
      const details = result.details as { warning?: string; resumed?: boolean; stopped?: boolean } | undefined;
      if (details?.warning) throw new Error(details.warning);
      return { resumed: details?.resumed, stopped: details?.stopped };
    }

    /** Waits until the VICE session tracks the CPU as stopped (a checkpoint hit or step). */
    async viceWaitForStop(timeoutMs: number, signal?: AbortSignal): Promise<ViceStopState> {
      const backend = await this.requireViceBackend();
      return backend.waitForStop(timeoutMs, signal);
    }

    async viceKeyboardFeed(text: string): Promise<void> {
      await this.withViceMonitor((client) => client.keyboardFeed(text));
    }

    async viceMemSet(address: number, bytes: Uint8Array | Buffer): Promise<void> {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      await this.withViceMonitor((client) => client.memSet(address, buf));
    }

    /** Whether a pause or a debugger stop holds the CPU of the active VICE. */
    async viceCpuStopped(): Promise<boolean> {
      return (await this.requireViceBackend()).isCpuStopped();
    }

    async viceJoyportSet(port: 1 | 2, activeLowMask: number): Promise<void> {
      await this.withViceMonitor((client) => client.joyportSet(port, activeLowMask));
    }

    /**
     * Hold joystick lines on a VICE control port. Binary Monitor command 0xA2
     * only drives VICE's "I/O simulation" joyport device, so that device is
     * attached for the duration of the press and the previous device is
     * restored on release. Before VICE 3.11 the device reads bits 5-7 as low,
     * which the keyboard scan sees as extra keys, so it must not stay attached.
     *
     * While a press is held: on port 1 the keyboard scan sees phantom keys
     * (for example SHIFT+C=, which toggles the character set); on port 2
     * before VICE 3.11, $DC00 reads with bits 5-7 clear (up = $1E), so
     * programs that compare the whole byte do not see the input.
     *
     * The controls join those that are held already. Returns the held lines, active low.
     */
    async viceJoystickPress(port: 1 | 2, activeLowMask: number): Promise<number> {
      return this.withViceMonitor(async (client) => this.driveViceJoystick(client, port, await this.heldViceJoystick(client, port) & activeLowMask));
    }

    /**
     * Releases the controls of `activeLowMask`, all of them by default. When none is held any more, the port gets the joyport
     * device back that it had before the press. Returns the lines that stay held, active low, like `viceJoystickPress`.
     */
    async viceJoystickRelease(port: 1 | 2, activeLowMask = 0x00): Promise<number> {
      return this.withViceMonitor(async (client) => this.driveViceJoystick(client, port, await this.heldViceJoystick(client, port) | (~activeLowMask & 0xff)));
    }

    /**
     * Press and release with whole C64 frames in between: VICE can run many times faster than a C64. Controls that are held
     * stay so during and after the tap; `held` has their lines, active low.
     */
    async viceJoystickTap(port: 1 | 2, activeLowMask: number, durationMs: number, signal?: AbortSignal): Promise<JoystickHold & { readonly held?: number }> {
      return this.viceControlCpu(async (client, cpu) => {
        const held = await this.heldViceJoystick(client, port);
        const tap = await holdJoystick(
          client, cpu, durationMs, () => this.driveViceJoystick(client, port, held & activeLowMask), () => this.driveViceJoystick(client, port, held), signal,
        );
        return { ...tap, ...(held === JOYSTICK_IDLE ? {} : { held }) };
      });
    }

    /** The lines that a press holds. A port without the simulation device holds nothing, for example after a restart of VICE. */
    private async heldViceJoystick(client: ViceClient, port: 1 | 2): Promise<number> {
      return await this.viceJoyportDevice(client, port) === VICE_JOYPORT_IO_SIMULATION ? this.viceJoystickLines.get(port) ?? JOYSTICK_IDLE : JOYSTICK_IDLE;
    }

    private async viceJoyportDevice(client: ViceClient, port: 1 | 2): Promise<number> {
      return Number((await client.resourceGet(`JoyPort${port}Device`)).value);
    }

    /** Sets the lines of a port and returns them. The simulation device is attached for as long as a line is held. */
    private async driveViceJoystick(client: ViceClient, port: 1 | 2, lines: number): Promise<number> {
      const resource = `JoyPort${port}Device`;
      if (lines !== JOYSTICK_IDLE) {
        // Read the device every time: after a VICE restart the saved state is stale.
        const current = await this.viceJoyportDevice(client, port);
        if (current !== VICE_JOYPORT_IO_SIMULATION) {
          this.viceJoyportSavedDevice.set(port, current);
          await client.resourceSet(resource, VICE_JOYPORT_IO_SIMULATION);
        }
        this.viceJoystickLines.set(port, lines);
      }
      // Attaching the device clears its lines to 0 (everything pressed), so set them in the same monitor session.
      await client.joyportSet(port, lines);
      if (lines === JOYSTICK_IDLE) {
        this.viceJoystickLines.delete(port);
        const saved = this.viceJoyportSavedDevice.get(port);
        if (saved !== undefined) {
          await client.resourceSet(resource, saved);
          this.viceJoyportSavedDevice.delete(port);
        }
      }
      return lines;
    }

    async viceMemGet(address: number, length: number): Promise<Buffer> {
      const end = (address + length - 1) & 0xffff;
      return this.withViceMonitor((client) => client.memGet(address, end));
    }

    async viceNuclearReset(): Promise<{ success: boolean; details?: unknown }> {
      const backend = await this.requireViceBackend();
      return await backend.nuclearReset();
    }

    async viceCheckpointList(): Promise<ViceCheckpoint[]> {
      return this.withViceMonitor((client) => client.checkpointList());
    }

    async viceCheckpointGet(id: number): Promise<ViceCheckpoint> {
      return this.withViceMonitor((client) => client.checkpointGet(id));
    }

    /**
     * With `condition` the checkpoint exists only when VICE accepts the condition. VICE lets the CPU run on as soon as a
     * temporary checkpoint is created, so the checkpoint stays disabled until it has its condition.
     */
    async viceCheckpointCreate(options: ViceCheckpointCreateOptions, condition?: string): Promise<ViceCheckpoint> {
      const payload: ViceCheckpointCreateOptions =
        options.memspace === undefined
          ? options
          : { ...options, memspace: this.normaliseMemspace(options.memspace) };
      return (await this.requireViceBackend()).checkpointOperation(async (client) => {
        if (condition === undefined) return client.checkpointCreate(payload);
        const enabled = payload.enabled ?? true;
        const created = await client.checkpointCreate({ ...payload, enabled: false });
        try {
          await client.checkpointSetCondition(created.id, condition);
          if (enabled) await client.checkpointToggle(created.id, true);
        } catch (error) {
          // The error that matters is the first one; VICE may have deleted the checkpoint already.
          await client.checkpointDelete(created.id).catch(() => {});
          throw error;
        }
        return { ...created, enabled, hasCondition: true };
      }, { temporary: payload.temporary });
    }

    async viceCheckpointDelete(id: number): Promise<void> {
      await (await this.requireViceBackend()).checkpointOperation((client) => client.checkpointDelete(id));
    }

    async viceCheckpointToggle(id: number, enabled: boolean): Promise<void> {
      await (await this.requireViceBackend()).checkpointOperation((client) => client.checkpointToggle(id, enabled));
    }

    async viceCheckpointSetCondition(id: number, expression: string): Promise<void> {
      await (await this.requireViceBackend()).checkpointOperation((client) => client.checkpointSetCondition(id, expression));
    }

    async viceRegistersAvailable(memspace: number = 0): Promise<ViceRegisterMetadata[]> {
      const space = this.normaliseMemspace(memspace);
      return this.withViceMonitor((client) => cachedRegisterMetadata(client, space));
    }

    /** The last `count` executed instructions (VICE 3.10 CPU history), oldest first. */
    async viceCpuHistoryGet(count: number): Promise<ViceCpuHistoryEntry[]> {
      return this.withViceMonitor(async (client) => client.cpuHistoryGet(count, 0, await cachedRegisterMetadata(client, 0)));
    }

    async viceRegistersGet(memspace: number = 0): Promise<ViceRegisterValue[]> {
      const space = this.normaliseMemspace(memspace);
      return this.withViceMonitor((client) => client.registersGet(space));
    }

    async viceRegistersSet(
      writes: readonly ViceRegisterWrite[],
      options?: { readonly memspace?: number; readonly metadata?: readonly ViceRegisterMetadata[] },
    ): Promise<ViceRegisterValue[]> {
      let payload: { readonly memspace?: ViceMemspace; readonly metadata?: readonly ViceRegisterMetadata[] } | undefined;
      if (options) {
        payload = {
          ...(options.metadata ? { metadata: options.metadata } : {}),
          ...(options.memspace !== undefined ? { memspace: this.normaliseMemspace(options.memspace) } : {}),
        };
      }
      return this.withViceMonitor(async (client) => {
        // Resolve register names from the per-connection cache instead of asking the emulator on every write.
        const metadata = payload?.metadata ?? await cachedRegisterMetadata(client, payload?.memspace ?? 0);
        return client.registersSet(writes, { ...payload, metadata });
      });
    }

    async viceStepInstructions(count = 1, options?: { readonly stepOver?: boolean }) {
      return this.viceStep((client) => client.stepInstructions(count, { ...options, waitForStopMs: 2_000 }));
    }

    async viceStepReturn() {
      return this.viceStep((client) => client.stepReturn({ waitForStopMs: 2_000 }));
    }

    private async viceStep(execute: (client: ViceClient) => Promise<boolean>): Promise<{
      stopped: boolean;
      pc?: number;
      checkpointIds?: readonly number[];
      jammed?: boolean;
      memspace?: ViceMemspace;
    }> {
      const backend = await this.requireViceBackend();
      const state = await backend.debugStopOperation(async (client) => {
        const stopped = await execute(client);
        const { checkpointIds, jammed, memspace } = await backend.waitForStop(0);
        if (!stopped) return { stopped, memspace };
        return { stopped, checkpointIds, jammed, memspace };
      });
      if (state.stopped) return state;

      // The wait timed out and the session stopped the CPU. Report where it is now.
      try {
        const [metadata, values] = await Promise.all([this.viceRegistersAvailable(0), this.viceRegistersGet(0)]);
        const pcId = metadata.find((m) => m.name.toUpperCase() === "PC")?.id;
        const pc = pcId === undefined ? undefined : values.find((v) => v.id === pcId)?.value;
        return pc === undefined ? state : { ...state, pc };
      } catch {
        return state;
      }
    }

    async viceResourceGet(name: string): Promise<ViceResourceValue> {
      return this.withViceMonitor((client) => client.resourceGet(name));
    }

    async viceResourceSet(name: string, value: string | number): Promise<{ machineReset?: true }> {
      const backend = await this.requireViceBackend();
      return await backend.withMonitor((client) => backend.setResource(client, name, value));
    }

    /** Saves the emulator state to a snapshot file (Binary Monitor 0x41). The path is a path on the VICE host. */
    async viceSnapshotSave(path: string, options?: { readonly saveRoms?: boolean; readonly saveDisks?: boolean }): Promise<void> {
      const backend = await this.requireViceBackend();
      await backend.withMonitor((client) => backend.saveSnapshot(client, path, options));
    }

    /** Whether VICE reads and writes the files that this server sees. */
    async viceSharesFileSystem(): Promise<boolean> {
      return (await this.requireViceBackend()).sharesFileSystem();
    }

    /** Restores a snapshot file (Binary Monitor 0x42); returns the program counter afterwards. */
    async viceSnapshotRestore(path: string): Promise<number> {
      const backend = await this.requireViceBackend();
      return backend.withMonitor((client) => backend.loadSnapshot(client, path));
    }

    async viceVersionInfo(): Promise<{ readonly version: string; readonly svnRevision: number }> {
      return this.withViceMonitor((client) => client.versionInfo());
    }

    /** Bank ids and names as the running VICE reports them (Binary Monitor 0x82). */
    async viceBanksAvailable(): Promise<Array<{ readonly id: number; readonly name: string }>> {
      return this.withViceMonitor((client) => client.banksAvailable());
    }

    /**
     * Reads memory of a named VICE bank. The name is matched (case-insensitive) against the banks the
     * running VICE reports; an unknown name is an error that lists the valid names.
     */
    async readMemoryBank(address: number, length: number, bank: string): Promise<{ readonly bytes: Uint8Array; readonly bank: string; readonly bankId: number }> {
      validateMemoryRange(address, length);
      return this.withViceMonitor(async (client) => {
        const banks = await client.banksAvailable();
        const wanted = bank.trim().toLowerCase();
        const found = banks.find((entry) => entry.name.toLowerCase() === wanted);
        if (!found) {
          throw new Error(`Unknown VICE memory bank "${bank}". Available banks: ${banks.map((entry) => entry.name).join(", ") || "none reported"}.`);
        }
        const data = await client.memGetBank(address, address + length - 1, found.id);
        return { bytes: Uint8Array.from(data.subarray(0, length)), bank: found.name, bankId: found.id };
      });
    }

    private normaliseMemspace(value: number | undefined): ViceMemspace {
      const allowed: readonly ViceMemspace[] = [0, 1, 2, 3, 4];
      if (value === undefined) {
        return 0;
      }
      const numeric = Number(value);
      if (allowed.includes(numeric as ViceMemspace)) {
        return numeric as ViceMemspace;
      }
      return 0;
    }

  private normaliseError(error: unknown): unknown {
    if (axios.isAxiosError(error)) {
      return {
        message: error.message,
        status: error.response?.status,
        data: error.response?.data,
        // No response arrived, and the HTTP client sends nothing more to the device for this long.
        ...(isTransportFailure(error) ? { retryInMs: DEVICE_DOWN_BACKOFF_MS } : {}),
      };
    }

    if (error instanceof DeviceUnreachableError) {
      return { message: error.message, retryInMs: error.retryInMs };
    }

    if (error instanceof Error) {
      return { message: error.message };
    }

    return error;
  }

  private async readRegisterOrDefault(facade: C64Facade, address: number, fallback: number): Promise<number> {
    try {
      const bytes = await this.readMemoryRaw(address, 1, facade, "io");
      return bytes[0] ?? fallback;
    } catch {
      return fallback;
    }
  }

  private async getGreetingDd00(type: DeviceType, facade: C64Facade): Promise<number> {
    const cached = this.greetingDd00Cache.get(type);
    if (cached !== undefined) {
      return cached;
    }

    let warmup = this.greetingDd00Warmups.get(type);
    if (!warmup) {
      warmup = this.readRegisterOrDefault(facade, 0xDD00, 0).then((value) => {
        this.greetingDd00Cache.set(type, value);
        return value;
      }).finally(() => {
        this.greetingDd00Warmups.delete(type);
      });
      this.greetingDd00Warmups.set(type, warmup);
    }

    return warmup;
  }

  private async primeGreetingDd00Cache(types?: readonly DeviceType[]): Promise<void> {
    await this.initPromise;
    const targets = (types && types.length > 0 ? [...types] : this.getAvailableBackends()).filter(
      (type, index, all) => all.indexOf(type) === index,
    );
    await Promise.all(targets.map(async (type) => {
      const facadePromise = this.allFacades.get(type);
      if (!facadePromise) {
        return;
      }
      try {
        const facade = await facadePromise;
        await this.getGreetingDd00(type, facade);
      } catch {
        // Keep greeting prewarm best-effort; renderGreetingScreen still falls back safely.
      }
    }));
  }

  private parseNumeric(value: string): number {
    if (typeof value !== "string") {
      throw new Error("Expected string input");
    }
    if (value.trim().length === 0) {
      throw new Error("Empty numeric value");
    }
    const parsed = parseNumericLiteral(value);
    if (parsed === undefined) {
      assertNotBareHex(value);
      throw new ToolValidationError(`Unable to parse numeric value "${value}"`);
    }
    return parsed;
  }

  private formatAddress(address: number): string {
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      throw new Error("Address must be within 0x0000 - 0xFFFF");
    }
    return address.toString(16).toUpperCase().padStart(4, "0");
  }

  private bytesToHex(bytes: Uint8Array | Buffer, withPrefix = true): string {
    const hex = Buffer.from(bytes).toString("hex").toUpperCase();
    return withPrefix ? `$${hex}` : hex;
  }

  private hexStringToBuffer(input: string): Buffer {
    if (typeof input !== "string") {
      throw new Error("Expected byte string");
    }
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      throw new Error("Expected non-empty byte string");
    }

    const cleaned = stripHexByteSeparators(trimmed).toLowerCase();

    if (cleaned.length === 0) {
      throw new Error("No hexadecimal data provided");
    }
    if (cleaned.length % 2 !== 0) {
      throw new Error("Hex string must contain an even number of characters");
    }
    if (!/^[0-9a-f]+$/.test(cleaned)) {
      throw new Error("Hex string contains non-hexadecimal characters");
    }

    return Buffer.from(cleaned, "hex");
  }

  private hzToSidFrequency(hz: number, system: "PAL" | "NTSC" = "PAL"): number {
    const phi2 = system === "PAL" ? 985_248 : 1_022_727;
    const value = Math.round((hz * 16_777_216) / phi2);
    // Clamp to 16-bit
    return Math.max(0, Math.min(0xffff, value));
  }

  private noteNameToHz(note: string): number {
    // Parse note like C#4, Db3, A4
    const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(note.trim());
    if (!m) return 440; // default A4
    const letter = m[1].toUpperCase();
    const accidental = m[2];
    const octave = Number(m[3]);
    const semitoneMap: Record<string, number> = {
      C: 0,
      D: 2,
      E: 4,
      F: 5,
      G: 7,
      A: 9,
      B: 11,
    };
    let semitone = semitoneMap[letter] ?? 9;
    if (accidental === "#") semitone += 1;
    if (accidental === "b") semitone -= 1;
    const midi = (octave + 1) * 12 + semitone; // MIDI note number (C-1 => 0)
    const hz = 440 * Math.pow(2, (midi - 69) / 12);
    return hz;
  }
}

// --- Helpers to synthesize tiny programs for sprites and PETSCII screens ---

function toByte(value: number | undefined, fallback = 0): number {
  const v = value ?? fallback;
  return Math.max(0, Math.min(255, v)) & 0xff;
}

function normaliseColorNibble(value: number): number {
  return Math.max(0, Math.min(0x0F, Math.floor(value))) & 0x0F;
}

function hex4(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}

/** Memory the VIC-II reads for the current screen mode: screen RAM and either the bitmap or a RAM character set. */
function vicDisplayRanges(bankBase: number, screenAddress: number, d011: number, d018: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [[screenAddress, screenAddress + 0x0400]];
  if ((d011 & 0x20) !== 0) {
    const bitmap = bankBase + ((d018 & 0x08) !== 0 ? 0x2000 : 0);
    ranges.push([bitmap, bitmap + 0x2000]);
  } else {
    const charset = bankBase + ((d018 >> 1) & 0x07) * 0x0800;
    if (!vicSeesCharRom(charset)) ranges.push([charset, charset + 0x0800]);
  }
  return ranges;
}

function defaultSpriteDataAddress(bankBase: number, index: number, vic: { screenAddress: number; d011: number; d018: number }): number {
  const ranges = vicDisplayRanges(bankBase, vic.screenAddress, vic.d011, vic.d018);
  for (const offset of [0x2000, 0x3000, 0x0800]) {
    const address = bankBase + offset + index * 0x40;
    const clear = ranges.every(([start, end]) => address + 0x40 <= start || address >= end);
    if (clear && !(address >= 0xD000 && address <= 0xDFFF)) return address;
  }
  throw new Error(`No free sprite block was found in VIC bank ${bankBase >> 14} next to the screen and graphics in use; pass dataAddress.`);
}

function checkedSpriteDataAddress(address: number, bankBase: number): number {
  if (!Number.isInteger(address) || address < 0 || address > 0xFFC0 || address % 0x40 !== 0) {
    throw new ToolValidationError("dataAddress must be a multiple of 64 between $0000 and $FFC0");
  }
  if ((address & 0xC000) !== bankBase) {
    throw new ToolValidationError(`dataAddress $${hex4(address)} is outside the VIC bank in use ($${hex4(bankBase)}-$${hex4(bankBase + 0x3FFF)}); the VIC-II can only show sprites from its bank`);
  }
  if (vicSeesCharRom(address)) {
    throw new ToolValidationError(`dataAddress $${hex4(address)} is where the VIC-II sees the character ROM; choose an address outside offsets $1000-$1FFF of the bank`);
  }
  if (address >= 0xD000 && address <= 0xDFFF) {
    throw new ToolValidationError(`dataAddress $${hex4(address)} lies under the I/O area, where writes reach the chip registers`);
  }
  return address;
}

function buildVicTextRegisters(options: {
  readonly currentDd00?: number;
  readonly borderColor?: number;
  readonly backgroundColor?: number;
}): {
  readonly dd00: number;
  readonly d011: number;
  readonly d016: number;
  readonly d018: number;
  readonly d020: number;
  readonly d021: number;
} {
  return {
    dd00: ((options.currentDd00 ?? 0) & 0xFC) | 0x03,
    d011: 0x1B,
    d016: 0x08,
    d018: 0x14,
    d020: normaliseColorNibble(options.borderColor ?? DEFAULT_BORDER_COLOR),
    d021: normaliseColorNibble(options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR),
  };
}

/**
 * Screen code of an ASCII character in the upper-case/graphics set, or undefined when the set has
 * no such glyph. $20-$3F (space, digits, punctuation) are the same codes as ASCII; @ is $00, A-Z
 * are $01-$1A (lower case shown as upper case), [ is $1B and ] is $1D.
 */
function asciiCharToScreenCode(char: string): number | undefined {
  if (char.length !== 1) {
    return undefined;
  }
  const code = char.toUpperCase().charCodeAt(0);
  if (code >= 0x20 && code <= 0x3F) return code;
  if (code >= 0x40 && code <= 0x5A) return code - 0x40;
  if (code === 0x5B) return 0x1B;
  if (code === 0x5D) return 0x1D;
  return undefined;
}

/** Message rows of the greeting screen: row 1 up to row 21, so READY. still fits two rows below. */
const GREETING_FIRST_ROW = 1;
const GREETING_MAX_ROWS = 21;

/** Splits text into 40-column rows, breaking at a space where one is near so no word is cut. */
function wrapScreenText(text: string): string[] {
  const rows: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    let rest = line;
    while (rest.length > TEXT_SCREEN_COLUMNS) {
      const cut = rest.lastIndexOf(" ", TEXT_SCREEN_COLUMNS);
      if (cut <= 0) {
        rows.push(rest.slice(0, TEXT_SCREEN_COLUMNS));
        rest = rest.slice(TEXT_SCREEN_COLUMNS);
      } else {
        rows.push(rest.slice(0, cut));
        rest = rest.slice(cut + 1);
      }
    }
    rows.push(rest);
  }
  return rows;
}

function buildGreetingScreenRam(message: string): { screenRam: Uint8Array; rows: number; warnings: string[] } {
  const screenRam = new Uint8Array(TEXT_SCREEN_SIZE).fill(SPACE_SCREEN_CODE);
  const warnings: string[] = [];
  const unsupported = new Set<string>();
  let rows = wrapScreenText(message);
  if (rows.length > GREETING_MAX_ROWS) {
    warnings.push(`The message needs ${rows.length} screen rows; only the first ${GREETING_MAX_ROWS} were written.`);
    rows = rows.slice(0, GREETING_MAX_ROWS);
  }
  rows.forEach((text, index) => {
    const offset = (GREETING_FIRST_ROW + index) * TEXT_SCREEN_COLUMNS;
    for (let column = 0; column < text.length; column += 1) {
      const code = asciiCharToScreenCode(text[column]!);
      if (code === undefined) unsupported.add(text[column]!);
      screenRam[offset + column] = code ?? SPACE_SCREEN_CODE;
    }
  });
  if (unsupported.size > 0) {
    warnings.push(`These characters have no glyph in the C64 upper-case set and were written as spaces: ${[...unsupported].map((char) => JSON.stringify(char)).join(", ")}.`);
  }
  const readyRow = GREETING_FIRST_ROW + rows.length + 1;
  const ready = "READY.";
  for (let column = 0; column < ready.length; column += 1) {
    screenRam[readyRow * TEXT_SCREEN_COLUMNS + column] = asciiCharToScreenCode(ready[column]!)!;
  }
  return { screenRam, rows: rows.length, warnings };
}

export function buildPetsciiScreenBasic(opts: { text: string; borderColor?: number; backgroundColor?: number }): string {
  const border = toByte(opts.borderColor ?? 6); // default blue-ish
  const bg = toByte(opts.backgroundColor ?? 0); // default black
  // Clear screen, set colours, print text starting at 1,1
  // Note: CHR$(147) clears the screen.
  // The text is data: quotes and the characters the tokenizer expands become CHR$ pieces, and each
  // line break is a real PRINT line end. Long lines are split so a BASIC line stays short.
  // A text of 24 rows or more starts on the first screen row and ends without a line feed, so that 25 rows do not scroll.
  const textLines = opts.text.split(/\r\n|\r|\n/);
  const tall = textLines.reduce((rows, line) => rows + Math.floor(line.length / 40) + 1, 0) >= 24;
  while (tall && textLines.length > 1 && textLines[textLines.length - 1] === "") textLines.pop();
  const lines = [`10 POKE 53280,${border}:POKE 53281,${bg}:PRINT CHR$(147)${tall ? ";" : ""}`];
  let ln = 20;
  for (const [lineIndex, logical] of textLines.entries()) {
    if (logical.length === 0) {
      lines.push(`${ln} PRINT`);
      ln += 10;
      continue;
    }
    const chunks = chunkByExpressionLength(logical, (text) => printerTextExpression(text, "commodore"), PRINTER_EXPRESSION_MAX);
    chunks.forEach((chunk, index) => {
      lines.push(`${ln} PRINT ${printerTextExpression(chunk, "commodore")}${index < chunks.length - 1 || (tall && lineIndex === textLines.length - 1) ? ";" : ""}`);
      ln += 10;
    });
  }
  // The POKE is the host's completion marker: it runs after the last PRINT.
  lines.push(`${ln} POKE${PETSCII_DONE_ADDRESS},${PETSCII_DONE_VALUE}`);
  ln += 10;
  lines.push(`${ln} GETA$:IFA$=""THEN${ln}:END:REM wait for key then end`);
  return lines.join("\n");
}

export function buildPrinterBasicProgram(opts: {
  text: string;
  target?: "commodore" | "epson";
  secondaryAddress?: 0 | 7;
  formFeed?: boolean;
}): string {
  const target = opts.target ?? "commodore";
  const saddr = typeof opts.secondaryAddress === "number" ? opts.secondaryAddress : undefined;
  const lines: string[] = [];

  // OPEN printer device (#1 to device 4). A secondary address is always sent: with PNG output the Ultimate printer
  // emulation holds the bytes of a job opened without one until the next job (printer-protocol-basics, PRN-123).
  // Default: 0 (upper/graphics) for the MPS. Epson: the emulation reads ASCII whatever the address; the default 1 is the
  // value measured (printer-tool-job, printer-protocol-basics PRN-123).
  lines.push(`10 OPEN1,4,${saddr ?? (target === "epson" ? 1 : 0)}`);

  // Prepare text: split by CR/LF and emit PRINT# statements.
  // We chunk long logical lines to avoid very long BASIC lines; join chunks with ';' to avoid extra CRs.
  const raw = opts.text ?? "";
  const logicalLines = raw.split(/\r\n|\r|\n/);

  let ln = 20;
  for (const logical of logicalLines) {
    if (logical.length === 0) {
      lines.push(`${ln} PRINT#1`);
      ln += 10;
      continue;
    }
    // Chunk by the length of the expression, not the text: CHR$ splicing can make
    // an expression up to ten times longer, and a BASIC line must stay short
    // (the ROM's LINKPRG scans each line with an 8-bit index).
    const chunks = chunkByExpressionLength(logical, (text) => printerTextExpression(text, target, saddr), PRINTER_EXPRESSION_MAX);
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = printerTextExpression(chunks[i], target, saddr);
      const tail = i < chunks.length - 1 ? ";" : ""; // avoid CR between chunks within the same logical line
      lines.push(`${ln} PRINT#1,${chunk}${tail}`);
      ln += 10;
    }
  }

  if (opts.formFeed) {
    lines.push(`${ln} PRINT#1,CHR$(12)`);
    ln += 10;
  }

  // Minimal target-specific toggles could be inserted here in future
  // (e.g., ESC/P mode selections for Epson). Default is raw text output.

  lines.push(`${ln} CLOSE1`);
  return lines.join("\n");
}

/** Longest PRINT#1 expression per BASIC line; keeps each line under the 80-character input limit. */
const PRINTER_EXPRESSION_MAX = 64;

function chunkByExpressionLength(input: string, expression: (text: string) => string, maxLen: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const char of input) {
    if (current && expression(current + char).length > maxLen) {
      parts.push(current);
      current = "";
    }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * BASIC V2 has no doubled-quote escaping, so quotes are spliced in as CHR$(34).
 * String literals also store a-z as the PETSCII letters $41-$5A, so printer
 * text that needs other codes is spliced in with CHR$: an Epson printer takes
 * ASCII, so lowercase stays $61-$7A; a Commodore printer in lowercase mode
 * (secondary address 7) prints $41-$5A as lowercase and $C1-$DA as capitals.
 */
function printerTextExpression(input: string, target: "commodore" | "epson", secondaryAddress?: number): string {
  const needsChr = (char: string): number | undefined => {
    // Literal < and : and { would be expanded to control codes (<RETURN>, :cr:, {home}) by the tokenizer.
    if (char === "<" || char === ":" || char === "{") return char.charCodeAt(0);
    // The tokeniser accepts only printable ASCII in a string literal: a NUL byte would end the
    // tokenised BASIC line, and other control or Latin-1 characters are errors there, so they are
    // spliced in as CHR$ with the byte they always produced.
    const code = char.charCodeAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0xff)) return code;
    if (target === "epson" && char >= "a" && char <= "z") return char.charCodeAt(0);
    if (target === "commodore" && secondaryAddress === 7 && char >= "A" && char <= "Z") return char.charCodeAt(0) + 0x80;
    return undefined;
  };
  const pieces: string[] = [];
  let literal = "";
  for (const char of input) {
    const code = char === '"' ? 34 : needsChr(char);
    if (code === undefined) {
      literal += char;
      continue;
    }
    if (literal) pieces.push(`"${literal}"`);
    literal = "";
    pieces.push(`CHR$(${code})`);
  }
  if (literal || pieces.length === 0) pieces.push(`"${literal}"`);
  return pieces.join(";");
}

/** A BASIC V2 string holds at most 255 characters, so bitmap rows are kept in an array of such strings. */
const BASIC_STRING_MAX = 255;

/**
 * BASIC lines that READ `count` DATA bytes into A$(0), A$(1), ... with at most 255 bytes each,
 * and the DATA lines themselves (numbered from `dataLine`).
 */
function bitmapRowLoader(count: number, chunks: number, firstLine: number): string[] {
  return [
    `${firstLine} DIM A$(${chunks - 1})`,
    `${firstLine + 10} FOR I=0 TO ${count - 1}:READ A:K=INT(I/${BASIC_STRING_MAX}):A$(K)=A$(K)+CHR$(A):NEXT I`,
  ];
}

function bitmapDataLines(values: readonly number[], firstLine: number): string[] {
  const lines: string[] = [];
  let ln = firstLine;
  for (let i = 0; i < values.length; i += 8) {
    lines.push(`${ln} DATA ${values.slice(i, i + 8).join(",")}`);
    ln += 10;
  }
  return lines;
}

export function buildCommodoreBitmapBasicProgram(opts: {
  columns: number[];
  repeats?: number;
  useSubRepeat?: number;
  secondaryAddress?: 0 | 7;
  ensureMsb?: boolean;
  formFeed?: boolean; // default true
}): string {
  const repeats = Math.max(1, Math.floor(opts.repeats ?? 1));
  const saddr = typeof opts.secondaryAddress === "number" ? opts.secondaryAddress : 7;
  const ensureMsb = opts.ensureMsb !== false;
  const cols = (opts.columns ?? []).map((v) => {
    const n = Math.max(0, Math.min(255, Math.floor(v)));
    return ensureMsb ? (n | 0x80) : n;
  });
  const chunks = Math.max(1, Math.ceil(cols.length / BASIC_STRING_MAX));
  const lines: string[] = [];
  lines.push(`10 OPEN1,4,${saddr}`);
  lines.push(...bitmapRowLoader(cols.length, chunks, 20));
  lines.push(`40 FOR J=1 TO ${repeats}`);
  // CHR$(8) selects bit image mode; the row ends with the carriage return of the bare PRINT#1.
  if (typeof opts.useSubRepeat === "number") {
    const r = Math.max(0, Math.min(255, Math.floor(opts.useSubRepeat)));
    lines.push(`50 PRINT#1,CHR$(8);CHR$(26);CHR$(${r});`);
  } else {
    lines.push(`50 PRINT#1,CHR$(8);`);
  }
  lines.push(`60 FOR K=0 TO ${chunks - 1}:PRINT#1,A$(K);:NEXT K`);
  lines.push(`70 PRINT#1`);
  lines.push(`80 NEXT J`);
  // CHR$(15) leaves bit image mode; the form feed writes the page (CLOSE does not with PNG output).
  if (opts.formFeed !== false) lines.push(`85 PRINT#1,CHR$(15);CHR$(12);`);
  lines.push(`90 CLOSE1`);
  lines.push(`100 END`);
  lines.push(...bitmapDataLines(cols, 110));
  return lines.join("\n");
}

export function buildEpsonBitmapBasicProgram(opts: {
  columns: number[];
  mode?: "K" | "L" | "Y" | "Z" | "*";
  density?: number;
  repeats?: number;
  timesPerLine?: number;
  formFeed?: boolean; // default true
}): string {
  const cols = (opts.columns ?? []).map((v) => Math.max(0, Math.min(255, Math.floor(v))));
  const mode = (opts.mode ?? "K").toUpperCase() as "K" | "L" | "Y" | "Z" | "*";
  const repeats = Math.max(1, Math.floor(opts.repeats ?? 1));
  const timesPerLine = Math.max(1, Math.floor(opts.timesPerLine ?? 1));
  const chunks = Math.max(1, Math.ceil(cols.length / BASIC_STRING_MAX));

  function modeCode(mo: string): number | null {
    const map: Record<string, number> = { K: 75, L: 76, Y: 89, Z: 90 };
    return map[mo] ?? null;
  }

  // Each string is sent as its own graphics command: ESC K n1 n2 (or ESC * m n1 n2), where
  // n1 + 256 * n2 is the number of column bytes that follow; one string holds at most 255.
  const command = mode === "*"
    ? `CHR$(27);"*";CHR$(${Math.max(0, Math.min(6, Math.floor(opts.density ?? 0)))})`
    : `CHR$(27);CHR$(${modeCode(mode)!})`;

  const lines: string[] = [];
  lines.push(`10 OPEN1,4,1`);
  lines.push(...bitmapRowLoader(cols.length, chunks, 20));
  lines.push(`40 PRINT#1,CHR$(27);CHR$(65);CHR$(8);CHR$(10);CHR$(13)`);
  lines.push(`50 FOR J=1 TO ${repeats}`);
  lines.push(`60 FOR T=1 TO ${timesPerLine}`);
  lines.push(`70 FOR K=0 TO ${chunks - 1}:PRINT#1,${command};CHR$(LEN(A$(K)));CHR$(0);A$(K);:NEXT K`);
  lines.push(`80 NEXT T`);
  lines.push(`90 PRINT#1,CHR$(10);CHR$(13)`);
  lines.push(`100 NEXT J`);
  if (opts.formFeed !== false) lines.push(`105 PRINT#1,CHR$(12);`);
  lines.push(`110 CLOSE1`);
  lines.push(`120 END`);
  lines.push(...bitmapDataLines(cols, 130));
  return lines.join("\n");
}

/**
 * ESC = m n: m + 256 * n bytes follow (13 per character + 2, MPS-1230 user's guide, pages 125-127).
 * The Ultimate emulation skips exactly that many bytes and defines nothing (mps_printer_cbm.cc, case
 * 0x3D), so there only the count matters. The order of the bytes is for a real printer and is not
 * verified on one: the example program of the guide sends 20 and then the first character code. The
 * guide describes 12 bytes per character (a, p1 to p11) but counts 13. It gives the command for the
 * IBM Proprinter mode as well, and other manuals of Proprinter-compatible printers show two attribute
 * bytes before the 11 columns; the second one is sent as 0.
 */
const DLL_FONT_ID = 20;
const DLL_BYTES_PER_CHAR = 13;

export function buildCommodoreDllBasicProgram(opts: {
  firstChar: number;
  chars: Array<{ a?: 0 | 1; columns: number[] }>;
  secondaryAddress?: 0 | 7;
  formFeed?: boolean; // default true
}): string {
  const firstChar = Math.max(33, Math.min(126, Math.floor(opts.firstChar)));
  const numChars = Math.max(1, Math.floor(opts.chars?.length ?? 0));
  const saddr = typeof opts.secondaryAddress === "number" ? opts.secondaryAddress : 0;
  const t = numChars * DLL_BYTES_PER_CHAR + 2;
  const n = Math.floor(t / 256);
  const m = t - n * 256;
  // Every PRINT#1 ends with a semicolon and separates its values with semicolons: a comma would send
  // spaces and the end of a line a carriage return, which the printer would count as glyph data.
  const lines: string[] = [];
  lines.push(`10 OPEN1,4,${saddr}`);
  lines.push(`20 PRINT#1,CHR$(27);"=";CHR$(${m});CHR$(${n});CHR$(${DLL_FONT_ID});CHR$(${firstChar});`);
  let ln = 30;
  for (let idx = 0; idx < numChars; idx += 1) {
    const cols = (opts.chars[idx]?.columns ?? []).slice(0, 11).map((v) => Math.max(0, Math.min(255, Math.floor(v))));
    while (cols.length < 11) cols.push(0);
    const a = Math.max(0, Math.min(1, Math.floor(opts.chars[idx]?.a ?? 0)));
    lines.push(`${ln} PRINT#1,${[a, 0, ...cols].map((v) => `CHR$(${v});`).join("")}`);
    ln += 10;
  }
  if (opts.formFeed !== false) {
    lines.push(`${ln} PRINT#1,CHR$(12);`);
    ln += 10;
  }
  lines.push(`${ln} CLOSE1`);
  return lines.join("\n");
}

/** Close a UDP socket that may already be closed. */
function closeQuietly(socket: Socket): void {
  try { socket.close(); } catch { /* already closed */ }
}

/** A picture of the screenshot call: two pixels per byte, the left one in the low half, as in the stream. */
function screenshotFrame(data: Uint8Array): CapturedFrame {
  const lineBytes = WIFI_PICTURE_WIDTH / 2;
  const height = data.length / lineBytes;
  if (!Number.isInteger(height) || height < 1 || height > WIFI_PICTURE_LINES) {
    throw new Error(`the screenshot has ${data.length} bytes, which is no picture of ${WIFI_PICTURE_WIDTH} pixels per line`);
  }
  const pixels = new Uint8Array(data.length * 2);
  data.forEach((value, index) => {
    pixels[2 * index] = value & 0x0f;
    pixels[2 * index + 1] = value >> 4;
  });
  return { frameNumber: null, width: WIFI_PICTURE_WIDTH, height, bitsPerPixel: 4, pixels, complete: true };
}

function videoLossWarnings(packetsLost: number): string[] {
  return packetsLost > 0
    ? [`${packetsLost} video packet(s) were lost over Wi-Fi. A picture with a lost packet is left out, so frames can be missing. ${WIFI_LOSS_HINT}`]
    : [];
}

function soundLossWarnings(loss: SoundLoss, link: StreamInterface): string[] {
  const rejected = loss.packetsRejected ? [`${loss.packetsRejected} packet(s) were left out, because they are not sound of this stream.`] : [];
  if (link === "ethernet") return [...(loss.packetsLost > 0 ? [`${loss.packetsLost} sound packet(s) were lost over Ethernet, so the sound is shorter by their time.`] : []), ...rejected];
  if (loss.packetsLost === 0 && loss.restarts === 0) return rejected;
  return [
    `${loss.packetsLost} sound packet(s) were lost over Wi-Fi. Their time is filled with similar sound that the C64 did not play.`
      + `${loss.restarts > 0 ? " The stream also started again, so sound is missing without a fill." : ""} ${WIFI_LOSS_HINT}`,
    ...rejected,
  ];
}

/** One note for stream options given to a backend that sends no streams. */
function ignoredStreamOptions(stream: StreamOptions | undefined, backend: string): string | undefined {
  const names = Object.keys(stream ?? {});
  if (names.length === 0) return undefined;
  return `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no effect on ${backend === "vice" ? "VICE" : backend}, which sends no streams.`;
}

/** What a video capture that took too long can say about its cause. */
function videoTimeoutHint(link: StreamLink, assembler: VideoFrameAssembler, received: number): string {
  if (link.interface === "ethernet") return "";
  const lost = assembler.packedPacketsLost;
  return ` over Wi-Fi: ${received} complete frame(s) arrived, ${lost} packet(s) were lost.${lost > 0 || received === 0 ? ` ${WIFI_LOSS_HINT}` : ""}`;
}
