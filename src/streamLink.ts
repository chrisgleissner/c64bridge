// Chooses the interface that carries a stream of the Ultimate, Ethernet or Wi-Fi, and starts the stream on it.
//
// The device itself says whether Ethernet works. `PUT /v1/streams/<name>:start` answers 503 (500 before
// firmware of GideonZ/1541ultimate#1223) "Wired Ethernet link is down or has no IP address" without a cable, and
// 404 "Network Host Resolve Error" when the receiver does not answer on the wired port.
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { isUnsentRequest } from "./loggingHttpClient.js";
import { forgetUserStream, rememberStream, streamRecord, streamRecords, type DisplacedStream, type StreamRecord } from "./streamTargets.js";
import { loggerFor } from "./logger.js";
import { ToolExecutionError, ToolValidationError } from "./tools/errors.js";

export type StreamKind = "video" | "audio" | "debug";
export type StreamInterface = "ethernet" | "wifi";
export type StreamInterfaceChoice = "auto" | StreamInterface;
export type ChannelMode = "auto" | "stereo" | "mono";
export type StreamSampleRate = 48000 | 24000;

export const STREAM_INTERFACES = ["auto", "ethernet", "wifi"] as const;
export const CHANNEL_MODES = ["auto", "stereo", "mono"] as const;
export const STREAM_SAMPLE_RATES = [48000, 24000] as const;

/** The choices for a stream that a tool call or the configuration can make. An absent one has the default of the firmware. */
export interface StreamOptions {
  readonly interface?: StreamInterfaceChoice;
  readonly channelMode?: ChannelMode;
  readonly sampleRate?: StreamSampleRate;
  readonly frameInterval?: number;
  readonly palette?: boolean;
}

/** The part of StreamOptions that start_wifi takes. */
export type WifiStreamOptions = Omit<StreamOptions, "interface">;

/** One entry of GET /v1/streams. */
export interface RunningStream {
  readonly stream: StreamKind;
  readonly interface: StreamInterface;
  /** Address of the interface that sends the packets; it can differ from the configured host. */
  readonly source: string;
  readonly receiver: string;
  /** How the device sends the stream, see ENCODINGS. */
  readonly encoding?: string;
  readonly stopsInMs?: number;
  readonly frameInterval?: number;
  readonly palette?: boolean;
  readonly sampleRate?: number;
  readonly channelMode?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Entries of GET /v1/streams that have the documented form; others are left out. */
export function parseRunningStreams(response: unknown): RunningStream[] {
  const list = isRecord(response) && Array.isArray(response.streams) ? response.streams : [];
  return list.flatMap((entry: unknown): RunningStream[] => {
    if (!isRecord(entry)) return [];
    const { stream, interface: link, source_ip: source, ip } = entry;
    if (stream !== "video" && stream !== "audio" && stream !== "debug") return [];
    if ((link !== "ethernet" && link !== "wifi") || typeof source !== "string" || typeof ip !== "string") return [];
    const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    const stopsInMs = number(entry.stops_in_ms);
    const frameInterval = number(entry.frame_interval);
    const sampleRate = number(entry.sample_rate);
    return [{
      stream,
      interface: link,
      source,
      receiver: ip,
      ...(typeof entry.encoding === "string" ? { encoding: entry.encoding } : {}),
      ...(stopsInMs ? { stopsInMs } : {}),
      ...(frameInterval !== undefined ? { frameInterval } : {}),
      ...(entry.palette !== undefined ? { palette: entry.palette === 1 } : {}),
      ...(sampleRate !== undefined ? { sampleRate } : {}),
      ...(typeof entry.channel_mode === "string" ? { channelMode: entry.channel_mode } : {}),
    }];
  });
}

export interface StartResult {
  readonly success: boolean;
  readonly details?: unknown;
}

/** The calls of the device that a stream needs. A backend without the Wi-Fi calls behaves as older firmware. */
export interface StreamDevice {
  streamStart(stream: StreamKind, target: string, options?: { readonly palette?: boolean }): Promise<StartResult>;
  streamStop(stream: StreamKind): Promise<StartResult>;
  /** `again` asks also when the firmware is known not to have the call. */
  streamsList?(again?: boolean): Promise<unknown>;
  streamStartWifi?(stream: "video" | "audio", target: string, options: WifiStreamOptions): Promise<StartResult>;
  streamStopWifi?(stream: "video" | "audio"): Promise<StartResult>;
}

/** Status and text of a failure that the HTTP client threw or that the firmware reported in its answer. */
export function streamFailure(failure: unknown): { status?: number; text: string } {
  const response = isRecord(failure) && isRecord(failure.response) ? failure.response : undefined;
  const status = typeof response?.status === "number" ? response.status : undefined;
  const body = response ? response.data : failure;
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors.map(String).filter((text) => text.trim() !== "") : [];
  if (errors.length > 0) return { status, text: errors.join("; ") };
  if (failure instanceof Error) return { status, text: failure.message };
  if (typeof body === "string" && body !== "") return { status, text: body };
  return { status, text: JSON.stringify(body ?? null) };
}

/** True for an answer of firmware or of an FPGA image that does not have the call. */
export function isMissingCall(failure: unknown): boolean {
  const { status, text } = streamFailure(failure);
  return status === 501 || (status === 404 && !text.includes("Network Host Resolve Error"));
}

const WIRED_LINK_DOWN = /Ethernet link|No Operational Network Interface/i;
const wiredCannotReach = (text: string): boolean => WIRED_LINK_DOWN.test(text) || text.includes("Network Host Resolve Error");

export const WIFI_STREAM_FIRMWARE = "firmware with Wi-Fi streams (GideonZ/1541ultimate#1223, REST API 1.1) and its FPGA image";
const TAKEOVER_VARIABLE = "C64BRIDGE_STREAM_TAKEOVER";
export const WIFI_LOSS_HINT = "To lose fewer packets, improve the Wi-Fi signal, update the firmware of the Wi-Fi module of the device, or connect an Ethernet cable.";
const DEBUG_NEEDS_ETHERNET = "The debug stream is sent over Ethernet only; connect an Ethernet cable to the device.";

/** Longest wait for the first packet over Ethernet before `auto` tries Wi-Fi. A stream sends one every few milliseconds. */
export const WIRED_FIRST_PACKET_MS = 1_000;

/** A device that is busy can answer the list with a 503. */
const LIST_ATTEMPTS = 3;
const LIST_RETRY_MS = 250;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface StreamLink {
  readonly interface: StreamInterface;
  /** Short description of what is sent, for results. */
  readonly format: string;
  /** Rate of the sound that is sent, in Hz; the rate of a video or debug stream means nothing. */
  readonly sampleRate: StreamSampleRate;
  readonly notes: readonly StreamNote[];
  /** The firmware has no stream list, so nothing is known about its streams. */
  readonly unlisted?: true;
}

/** What the user should know about a stream. `problem`: something is not as it was. */
export interface StreamNote {
  readonly text: string;
  readonly problem?: true;
}

/** Runs a start toward `target` and repeats it once when the device could not resolve this host. */
export type StartRunner = (run: () => Promise<StartResult>, stream: StreamKind, target: string) => Promise<StartResult>;

export function streamFormat(stream: StreamKind, link: StreamInterface, options: WifiStreamOptions = {}): string {
  if (stream === "debug") return "bus trace";
  if (stream === "video") {
    if (link === "ethernet") return "uncompressed";
    const interval = options.frameInterval ?? 1;
    return `packed, every pixel exact${interval > 1 ? `, 1 of ${interval} frames` : ""}`;
  }
  if (link === "ethernet") return "48 kHz stereo, uncompressed";
  return `${(options.sampleRate ?? 48000) / 1000} kHz, channel mode ${options.channelMode ?? "auto"}, packed without loss`;
}

export interface OpenStreamRequest {
  readonly device: StreamDevice;
  readonly stream: StreamKind;
  readonly target: string;
  /** What the call asks for; it wins over `defaults`. */
  readonly options?: StreamOptions;
  readonly defaults?: StreamOptions;
  /** The stream is asked for with c64_stream and runs until it is stopped. Otherwise it is one of a capture. */
  readonly user?: boolean;
  /** Client session that asks; null when it is not known. */
  readonly session?: string | null;
  readonly start: StartRunner;
  /** Called before the start on firmware without the stream list. */
  readonly onUnlisted?: () => void;
  /** Called before each start request. Packets that arrive afterwards have the format of that interface. */
  readonly onAttempt?: (link: StreamInterface, sampleRate: StreamSampleRate) => unknown;
  /**
   * Opens the port for a start and returns it as the target, so that no packet of an earlier start arrives there. `used` has the
   * receivers of all running streams: a program that was killed can have left one that still goes to its port.
   */
  readonly openPort?: (used: readonly string[]) => Promise<string>;
  /** What to say when packets arrive that are not counted by `packetArrived`. */
  readonly strangePackets?: () => string | undefined;
  /** Called with the address that sends the packets. */
  readonly onSource?: (address: string) => void;
  /** Whether a packet of the stream has arrived. Given by a caller that is the receiver itself. */
  readonly packetArrived?: () => boolean;
  readonly signal?: AbortSignal;
}

/** The running streams, or null when the firmware has no such list. Throws when it cannot be read. */
export async function listRunningStreams(device: StreamDevice, again = false): Promise<RunningStream[] | null> {
  if (!device.streamsList) return null;
  for (let left = LIST_ATTEMPTS; ; left -= 1) {
    try {
      return parseRunningStreams(await device.streamsList(again));
    } catch (error) {
      if (error instanceof ToolExecutionError) throw error;
      if (isMissingCall(error)) return null;
      const status = streamFailure(error).status ?? 0;
      if (status === 403) throw new ToolExecutionError(`The device refused the list of its streams: ${streamFailure(error).text}. The network password is missing or wrong.`, { cause: error });
      if (status !== 0 && (status < 500 || left <= 1)) throw new ToolExecutionError(`The device did not say which streams run: ${streamFailure(error).text}.`, { cause: error });
      if (status === 0) throw error;
      await delay(LIST_RETRY_MS);
    }
  }
}

export async function stopStreamOn(device: StreamDevice, stream: StreamKind, link: StreamInterface): Promise<StartResult> {
  if (link === "ethernet") return device.streamStop(stream);
  if (stream === "debug") throw new ToolValidationError("The debug stream is sent over Ethernet only; leave interface out.", { path: "$.interface" });
  if (!device.streamStopWifi) throw new ToolExecutionError(`Wi-Fi streams need ${WIFI_STREAM_FIRMWARE}.`);
  return device.streamStopWifi(stream);
}

/** The encodings that a capture can read, as the stream list names them. */
const ENCODINGS: Record<StreamInterface, Partial<Record<StreamKind, string>>> = { ethernet: { video: "raw", audio: "pcm" }, wifi: { video: "context", audio: "rice" } };
const DEFAULT_PORTS: Record<StreamKind, number> = { video: 11000, audio: 11001, debug: 11002 };
const INTERFACE_NAMES = { ethernet: "Ethernet", wifi: "Wi-Fi" } as const;
/** Wired streams that share hardware: the start of one ends the other. */
const SHARED: Partial<Record<StreamKind, StreamKind>> = { video: "debug", debug: "video" };

const entryOf = (running: readonly RunningStream[] | null | undefined, stream: StreamKind, link: StreamInterface): RunningStream | undefined =>
  running?.find((entry) => entry.stream === stream && entry.interface === link);
const reasonOf = (error: unknown): string => streamFailure(error).text;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

interface FailedStart {
  readonly failure: unknown;
  readonly thrown: boolean;
  /** The device refused the start or never got it, so nothing changed. */
  readonly noEffect: boolean;
  /** The device never got it. */
  readonly unsent: boolean;
}

const isIpv4 = (host: string): boolean => /^\d+(\.\d+){3}$/.test(host);

/** `target` as the device lists it. A host name that this computer cannot resolve stays, and equals no listed receiver. */
async function receiverOf(stream: StreamKind, target: string): Promise<string> {
  const [host = "", port = String(DEFAULT_PORTS[stream])] = target.split(":");
  const address = isIpv4(host) ? host : await lookup(host, { family: 4 }).then((found) => found.address, () => host);
  return `${address}:${port}`;
}

const isLocal = (receiver: string): boolean =>
  Object.values(networkInterfaces()).some((entries) => entries?.some((entry) => entry.address === receiver.split(":")[0]));

export function redirectedText(entry: Pick<RunningStream, "stream" | "interface" | "receiver">): string {
  return `Another client redirected the ${entry.stream} stream over ${INTERFACE_NAMES[entry.interface]} to ${entry.receiver}.`;
}

/** Why the stream of a capture brings nothing any more, as far as the device can say. */
export async function lostStreamText(device: StreamDevice, stream: StreamKind, link: StreamInterface): Promise<string | undefined> {
  const running = await listRunningStreams(device).catch(() => null);
  if (!running) return undefined;
  const entry = entryOf(running, stream, link);
  if (!entry) return `The device does not send the ${stream} stream over ${INTERFACE_NAMES[link]} any more: another client or its menu stopped it, or the connection went down.`;
  if (entry.receiver === streamRecord(stream, link)?.receiver) return undefined;
  return redirectedText(entry);
}

/** Longest wait for a device that gave no answer; the HTTP client sends nothing for 3 s after a request without one. */
const RECOVERY_MS = 5_000;
/** Longest time after which a start without an answer can still take effect: the device looks for the receiver for up to 1 s. */
const LATE_START_MS = 2_000;
/** The Wi-Fi hardware can need a moment after a stop. */
const GIVE_BACK_ATTEMPTS = 3;
/** Pause before a stop that failed is tried once more. */
const STOP_RETRY_MS = 250;
/** Nothing listens at the device or no route leads there. A request that is only held back here gets through later. */
const isRefusedConnection = (error: unknown): boolean => isUnsentRequest(error) && (error as Error).name !== "DeviceUnreachableError";

/** The running streams, null when the firmware has no list, or undefined when the device does not answer. */
async function listPatiently(device: StreamDevice): Promise<RunningStream[] | null | undefined> {
  for (const until = performance.now() + RECOVERY_MS; ; await delay(250)) {
    try {
      return await listRunningStreams(device);
    } catch (error) {
      if (performance.now() >= until || isRefusedConnection(error) || error instanceof ToolExecutionError) return undefined;
    }
  }
}

const startWired = (device: StreamDevice, stream: StreamKind, to: Pick<StreamRecord, "target" | "options">): Promise<StartResult> =>
  (to.options.palette ? device.streamStart(stream, to.target, { palette: true }) : device.streamStart(stream, to.target));

export type StopOutcome =
  /** `own`: this server started it. `running` is false when it did not run; without a receiver the device cannot say. */
  | { readonly interface: StreamInterface; readonly result: "stopped"; readonly receiver?: string; readonly own?: boolean; readonly running?: false }
  | { readonly interface: StreamInterface; readonly result: "left"; readonly receiver: string }
  | { readonly interface: StreamInterface; readonly result: "failed"; readonly receiver?: string; readonly reason: string; readonly error: unknown };

/**
 * Stops the stream of a record, unless the device sends it to somebody else. The record goes when it is over. `again`: a stop
 * that fails is tried once more.
 */
async function endRecord(device: StreamDevice, record: StreamRecord, again = true): Promise<StopOutcome> {
  const { stream, interface: link, target, receiver } = record;
  const running = await listPatiently(device);
  const failed = (error: unknown) => ({ interface: link, result: "failed" as const, receiver: target, reason: reasonOf(error), error });
  if (running === undefined) return failed(new Error("the device does not answer"));
  // Other firmware runs now, which cannot say what it sends.
  if (running === null && !record.user) {
    forgetUserStream(stream, link);
    return { interface: link, result: "stopped", receiver: target, running: false };
  }
  const entry = entryOf(running, stream, link);
  if (entry && entry.receiver !== receiver) {
    forgetUserStream(stream, link);
    return { interface: link, result: "left", receiver: entry.receiver };
  }
  if (!running || entry || record.state === "starting") {
    rememberStream({ ...record, state: "ended" });
    let error: unknown;
    try {
      const result = await stopStreamOn(device, stream, link);
      if (!result.success) error = result.details ?? new Error("no reason given");
    } catch (thrown) {
      error = thrown;
    }
    // A stop without an answer may have worked.
    if (error !== undefined) {
      if (!running) return failed(error);
      const after = streamFailure(error).status !== undefined ? running : await listPatiently(device);
      if (!after) return failed(error);
      if (after === running || entryOf(after, stream, link)?.receiver === receiver) {
        if (!again) return failed(error);
        await delay(STOP_RETRY_MS);
        return endRecord(device, { ...record, state: "ended" }, false);
      }
    }
  }
  forgetUserStream(stream, link);
  return { interface: link, result: "stopped", receiver: target, own: true, ...(running && !entry && record.state === "running" ? { running: false as const } : {}) };
}

/** Starts again what a stream of this server replaced, unless it runs or somebody else uses the link now. */
async function giveBack(device: StreamDevice, record: StreamRecord, before: DisplacedStream, start: StartRunner): Promise<StreamNote[]> {
  const { interface: link } = record;
  const { stream, target, receiver } = before;
  const name = `The ${stream} stream${before.user ? " started with c64_stream" : ""}`;
  const back = () => { if (before.user) rememberStream({ ...before, interface: link, state: "running" }); else if (stream === record.stream) forgetUserStream(stream, link); };
  const running = await listRunningStreams(device).catch(() => null);
  const now = entryOf(running, stream, link) ?? (link === "ethernet" && SHARED[stream] ? entryOf(running, SHARED[stream]!, link) : undefined);
  if (now?.stream === stream && now.receiver === receiver) {
    back();
    return [];
  }
  if (now && !(now.stream === record.stream && now.receiver === record.receiver)) {
    return [{ problem: true, text: `${name} was not restarted toward ${target}, because the device now sends the ${now.stream} stream to ${now.receiver}.` }];
  }
  for (let left = GIVE_BACK_ATTEMPTS; ; left -= 1) {
    const failed = await attempt(start, stream, target, () => (link === "wifi"
      ? device.streamStartWifi!(stream as "video" | "audio", target, before.options) : startWired(device, stream, before)));
    if (!failed || (!failed.noEffect && entryOf(await listPatiently(device), stream, link)?.receiver === receiver)) {
      if (record.stream !== stream) forgetUserStream(record.stream, link);
      back();
      return [{ text: `${name} was restarted toward ${target}.` }];
    }
    if (!failed.noEffect || left <= 1) {
      if (before.user) forgetUserStream(stream, link);
      return [{ problem: true, text: `${name} could not be restarted toward ${target}: ${reasonOf(failed.failure)}` }];
    }
    await delay(200);
  }
}

/** Ends a stream of a capture and starts again what it replaced. The record stays when the stop fails, so that the next use repeats it. */
export async function stopOwnStream(device: StreamDevice, record: StreamRecord, start: StartRunner): Promise<StreamNote[]> {
  const { stream, before } = record;
  const over = INTERFACE_NAMES[record.interface];
  const ended = await endRecord(device, record);
  if (ended.result === "failed") {
    // The start of what ran before also ends this stream.
    const back = before && streamFailure(ended.error).status !== undefined ? await giveBack(device, record, before, start) : undefined;
    if (back && !back.some((note) => note.problem)) return back;
    rememberStream({ ...record, state: "ended" });
    const waits = before ? ` The ${before.stream} stream toward ${before.target} does not run until then.` : "";
    return [{ problem: true, text: `The ${stream} stream over ${over} could not be stopped: ${ended.reason}. The next call that uses the stream tries it again.${waits}` }];
  }
  if (ended.result === "left") return [{ text: `${redirectedText({ ...record, receiver: ended.receiver })} It was left running.` }];
  // Somebody who ended the stream does not want another one there.
  return before && ended.running !== false ? giveBack(device, record, before, start) : [];
}

/** Ends every stream that a capture of this server left, on either interface. It runs when a capture ends and at shutdown. */
export async function settleStream(device: StreamDevice, stream: StreamKind, start: StartRunner): Promise<StreamNote[]> {
  const notes: StreamNote[] = [];
  for (const record of streamRecords(stream)) if (!record.user) notes.push(...(await stopOwnStream(device, record, start)));
  return notes;
}

/**
 * Stops streams for c64_stream stop: those of this server, or those that go to `target`. Any other one is left running and
 * named. Returns nothing when no stream runs.
 */
export async function stopStreams(device: StreamDevice, stream: StreamKind, listed: readonly RunningStream[], link?: StreamInterface, target?: string): Promise<StopOutcome[]> {
  const entries = listed.filter((entry) => entry.stream === stream && (!link || entry.interface === link));
  const records = streamRecords(stream).filter((record) => !link || record.interface === link);
  const wanted = target === undefined ? undefined : await receiverOf(stream, target);
  const outcomes: StopOutcome[] = [];
  for (const record of records) if (wanted === undefined || wanted === record.receiver) outcomes.push(await endRecord(device, record));
  for (const entry of entries) {
    const { interface: from, receiver } = entry;
    if (outcomes.some((outcome) => outcome.interface === from)) continue;
    if (receiver !== wanted) {
      outcomes.push({ interface: from, result: "left", receiver });
      continue;
    }
    try {
      const result = await stopStreamOn(device, stream, from);
      outcomes.push(result.success ? { interface: from, result: "stopped", receiver } : { interface: from, result: "failed", receiver, reason: reasonOf(result.details), error: result.details });
    } catch (error) {
      outcomes.push({ interface: from, result: "failed", receiver, reason: reasonOf(error), error });
    }
  }
  return outcomes;
}

async function waitForPacket(request: OpenStreamRequest, timeoutMs: number): Promise<boolean> {
  const arrived = request.packetArrived!;
  const until = performance.now() + timeoutMs;
  while (!arrived()) {
    request.signal?.throwIfAborted();
    if (performance.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return true;
}

/** Runs a start and returns null, or why it failed: the thrown error or the unsuccessful result. */
async function attempt(start: StartRunner, stream: StreamKind, target: string, run: () => Promise<StartResult>): Promise<FailedStart | null> {
  // The error of the runner can differ from the one of the device.
  let noEffect = true;
  let unsent = false;
  const watched = async () => {
    try {
      const result = await run();
      noEffect = true;
      unsent = false;
      return result;
    } catch (error) {
      unsent = isUnsentRequest(error);
      noEffect = unsent || streamFailure(error).status !== undefined;
      throw error;
    }
  };
  try {
    const result = await start(watched, stream, target);
    return result.success ? null : { failure: result.details ?? "no reason given", thrown: false, noEffect, unsent };
  } catch (error) {
    return { failure: error, thrown: true, noEffect, unsent };
  }
}

/** A failed start in the form that the caller knows: the error itself, or one with the details of the firmware. */
function startError(stream: StreamKind, failed: FailedStart, hint?: string): unknown {
  if (hint) {
    const message = `${streamFailure(failed.failure).text}. ${hint}`;
    return new ToolExecutionError(message, { details: { errors: [message] }, stated: ["errors"], ...(failed.thrown ? { cause: failed.failure } : {}) });
  }
  if (failed.thrown) return failed.failure;
  return new ToolExecutionError(`Failed to start ${stream} stream: ${JSON.stringify(failed.failure)}`, isRecord(failed.failure) ? { details: failed.failure } : undefined);
}

/** What keeps a link from this start: the stream that runs there, or the one that shares the hardware. */
function usersOf(listed: readonly RunningStream[], request: OpenStreamRequest, link: StreamInterface, receiver: string): RunningStream[] {
  const { stream } = request;
  const partner = link === "ethernet" ? SHARED[stream] : undefined;
  return listed.filter((entry) => {
    if (entry.interface !== link || (entry.stream !== stream && entry.stream !== partner)) return false;
    const record = streamRecord(entry.stream, link);
    // A stream of c64_stream goes to another program, so only c64_stream may replace it.
    if (record?.receiver === entry.receiver && (request.user || !record.user)) return false;
    return !(request.user && entry.stream === stream && entry.receiver === receiver);
  });
}

const isOwn = (entry: RunningStream): boolean => streamRecord(entry.stream, entry.interface)?.receiver === entry.receiver;

let unknownTakeOver: string | undefined;

/** Whether a start may replace the stream of somebody else when no link is free. The person who runs the server decides. */
export function takeOverAllowed(): boolean {
  const value = process.env[TAKEOVER_VARIABLE]?.trim() ?? "";
  if (value !== "" && value !== "0" && value !== "1" && value !== unknownTakeOver) {
    unknownTakeOver = value;
    loggerFor("stream").warn(`${TAKEOVER_VARIABLE} is ${JSON.stringify(value)}, which means no; set it to 1 to allow it`);
  }
  return value === "1";
}

/** Who receives what on a link that is in use. */
function inUseText(users: readonly RunningStream[], stream: StreamKind): string {
  return users.map((entry) => `the ${entry.stream} stream over ${INTERFACE_NAMES[entry.interface]} goes to ${entry.receiver}${isOwn(entry) ? " (started with c64_stream)" : ""}`
    + (entry.stream === stream ? "" : ", and wired video and debug streams share hardware")).join(", and ");
}

/** What the user can do about streams in use, which this server does not end. */
function endThemText(users: readonly RunningStream[]): string {
  const left = users.filter((entry) => isLocal(entry.receiver) && !isOwn(entry));
  return `C64 Bridge interrupts no stream in use. End it in the program that receives it, or in the Streams menu of the C64${users.some(isOwn) ? ", or with c64_stream stop" : ""}. The person who runs C64 Bridge can allow it to replace a stream with ${TAKEOVER_VARIABLE}=1.`
    + (left.length > 0 ? ` ${[...new Set(left.map((entry) => entry.receiver.split(":")[0]))].join(" and ")} is an address of this computer, so the stream may be a leftover of a program that was ended.` : "");
}

interface Started {
  readonly entry?: RunningStream;
  readonly record: StreamRecord;
}

const displaced = ({ stream, target, receiver, options, user, session }: DisplacedStream): DisplacedStream => ({ stream, target, receiver, options, user, session });

/** What a start replaces: the stream that it takes over, the one of c64_stream that it follows, or what a capture still owes. */
function replacedBy(prior: StreamRecord | undefined, taken: RunningStream | undefined): DisplacedStream | undefined {
  if (!taken) return prior?.user ? displaced(prior) : prior?.before;
  const own = streamRecord(taken.stream, taken.interface);
  if (own?.receiver === taken.receiver) return displaced(own);
  const { stream, receiver } = taken;
  const options = taken.interface === "ethernet" || stream === "video" ? { ...(taken.interface === "wifi" ? { frameInterval: taken.frameInterval } : {}), palette: taken.palette }
    : { channelMode: taken.channelMode as ChannelMode | undefined, sampleRate: taken.sampleRate as StreamSampleRate | undefined };
  return { stream, target: receiver, receiver, options, user: false };
}

/** Writes the record of a stream and starts it. A start that fails leaves the device as it was, as far as that is possible. */
async function startRecorded(
  request: OpenStreamRequest, link: StreamInterface, options: WifiStreamOptions, receiver: string, taken: RunningStream | undefined, run: () => Promise<StartResult>,
): Promise<Started | { readonly failed: FailedStart; readonly notes: StreamNote[] }> {
  const { device, stream, target } = request;
  const prior = streamRecord(stream, link);
  const before = replacedBy(prior, taken);
  if (taken) forgetUserStream(taken.stream, link);
  let record = rememberStream({ stream, interface: link, target, receiver, options, user: request.user === true, state: "starting", session: request.session, before });
  request.onAttempt?.(link, options.sampleRate ?? 48000);
  const failed = await attempt(request.start, stream, target, run);
  const listed = failed && (failed.unsent || (failed.noEffect && !before)) ? null : await listPatiently(device);
  const entry = entryOf(listed, stream, link);
  if (!failed) {
    // The device resolves a host name for itself, perhaps to another address.
    const resolved = entry && !isIpv4(target.split(":")[0]!) && entry.receiver.split(":")[1] === receiver.split(":")[1];
    record = rememberStream({ ...record, state: "running", ...(resolved ? { receiver: entry.receiver } : {}), ...(request.user ? { before: undefined } : {}) });
    const partner = link === "ethernet" ? entryOf(listed, SHARED[stream] ?? stream, link) : undefined;
    const other = entry && entry.receiver !== record.receiver ? entry : !entry && partner && partner.stream !== stream ? partner : undefined;
    if (other) {
      forgetUserStream(stream, link);
      throw new ToolExecutionError(`${redirectedText(other)} It was left running, and this one does not run.`);
    }
    return { entry, record };
  }
  if (failed.noEffect) {
    forgetUserStream(stream, link);
    if (prior) rememberStream(prior);
    if (before?.user) rememberStream({ ...before, interface: link, state: "running" });
    return { failed, notes: failed.unsent || !before || !listed ? [] : await giveBack(device, record, before, request.start) };
  }
  // The start got no answer, so it may have worked, or work later. The record stays until the stream is known to be over.
  record = rememberStream({ ...record, user: false });
  if (listed === undefined) return { failed, notes: [{ problem: true, text: `It is not known whether the ${stream} stream over ${INTERFACE_NAMES[link]} runs, because the device does not answer. The next call that uses the stream ends it.` }] };
  let now = entry;
  for (const until = performance.now() + LATE_START_MS; now?.receiver !== receiver && performance.now() < until;) {
    await delay(200);
    now = entryOf(await listRunningStreams(device).catch(() => null), stream, link);
  }
  if (now?.receiver === receiver) return { failed, notes: await stopOwnStream(device, record, request.start) };
  if (!before) return { failed, notes: [] };
  const notes = await giveBack(device, record, before, request.start);
  // It can still start: then the next use, or the end of the server, stops it.
  if (!before.user) rememberStream(record);
  return { failed, notes };
}

/** For a cancelled call, whose answer nobody reads. */
export function logProblems(notes: readonly StreamNote[]): void {
  for (const note of notes) if (note.problem) loggerFor("stream").warn(note.text);
}

const problemsOf = (notes: readonly StreamNote[]): string => [...new Set(notes.filter((note) => note.problem).map((note) => note.text))].join(" ");

/** `error` with the problems in `notes` that it does not state yet. */
export function withProblems(error: unknown, notes: readonly StreamNote[]): unknown {
  const text = problemsOf(notes.filter((note) => !(error instanceof Error) || !error.message.includes(note.text)));
  if (text === "" || !(error instanceof Error)) return error;
  const known = error instanceof ToolExecutionError || error instanceof ToolValidationError ? error.message : reasonOf(error);
  const message = `${known}${/[.!?]$/.test(known) ? "" : "."} ${text}`;
  if (error instanceof ToolValidationError) return new ToolValidationError(message, { cause: error, path: error.path, details: error.details });
  return new ToolExecutionError(message, { cause: error, ...(error instanceof ToolExecutionError && error.details ? { details: { ...error.details, errors: [message] }, stated: ["errors"] } : {}) });
}

const SOUND_OPTIONS: readonly string[] = ["channelMode", "sampleRate"];
const VIDEO_OPTIONS: readonly string[] = ["frameInterval", "palette"];

/** Why a stream does not run on a link. */
interface Obstacle {
  readonly link: StreamInterface;
  /** The streams that use the link. */
  readonly users?: readonly RunningStream[];
  readonly reason?: string;
  /** The error for a call that has no other link. */
  readonly error?: unknown;
}

/**
 * Starts a stream on the interface that the call or the configuration names. `auto` takes Ethernet when it is free and
 * reaches the receiver, else Wi-Fi. A link that carries such a stream to somebody else is not free, and nothing is
 * started there. Throws when no interface works.
 */
export async function openStream(request: OpenStreamRequest): Promise<StreamLink> {
  const { device, stream, target, options = {}, defaults = {} } = request;
  const choice = options.interface ?? defaults.interface ?? "auto";
  const wrong = (["channelMode", "sampleRate", "frameInterval", "palette"] as const)
    .find((name) => options[name] !== undefined && !(stream === "audio" ? SOUND_OPTIONS : stream === "video" ? VIDEO_OPTIONS : []).includes(name));
  if (wrong) throw new ToolValidationError(`${wrong} is not an option of the ${stream} stream.`, { path: `$.${wrong}` });
  if (stream === "debug" && options.interface === "wifi") throw new ToolValidationError(DEBUG_NEEDS_ETHERNET, { path: "$.interface" });
  if (stream !== "debug" && choice === "ethernet") {
    const ignored = (["channelMode", "sampleRate", "frameInterval"] as const).find((name) => options[name] !== undefined);
    if (ignored) throw new ToolValidationError(`${ignored} is an option of Wi-Fi streams; leave it out or use interface "wifi".`, { path: `$.${ignored}` });
  }
  const links: readonly StreamInterface[] = stream === "debug" ? ["ethernet"] : choice === "auto" ? ["ethernet", "wifi"] : [choice];
  const receiver = await receiverOf(stream, target);
  const obstacles: Obstacle[] = [];
  const notes: StreamNote[] = [];
  const takeOver = takeOverAllowed();
  // A free link comes first, also when taking over is allowed.
  for (const [link, take] of [...links.map((each) => [each, false] as const), ...(takeOver ? links.map((each) => [each, true] as const) : [])]) {
    if (take && !obstacles.some((obstacle) => obstacle.link === link && obstacle.users)) continue;
    // The list is read directly before each start.
    const listed = await listRunningStreams(device, choice === "wifi");
    if (!listed) {
      if (link === "wifi") throw missingWifi();
      return openUnlisted(request, stream === "video" && (options.palette ?? defaults.palette) === true);
    }
    const users = usersOf(listed, request, link, receiver);
    if (users.length > 0 && !take) {
      obstacles.push({ link, users });
      continue;
    }
    const opened = await openOn(request, link, receiver, listed, links.length > 1, users[0]);
    if ("interface" in opened) return { ...opened, notes: [...notes, ...opened.notes] };
    obstacles.splice(0, obstacles.length, ...obstacles.filter((obstacle) => obstacle.link !== link), opened.obstacle);
    notes.push(...opened.notes);
  }
  throw withProblems(await refusal(request, obstacles), notes);
}

/** The error for a stream that no link carries. */
async function refusal(request: OpenStreamRequest, obstacles: readonly Obstacle[]): Promise<unknown> {
  const { device, stream, target } = request;
  const users = obstacles.flatMap((obstacle) => obstacle.users ?? []);
  if (users.length === 0) {
    const [only, second] = obstacles;
    if (!second) return only!.error;
    return new ToolExecutionError(`The ${stream} stream could not be started. ${obstacles.map(({ link, reason }) => `Over ${INTERFACE_NAMES[link]}: ${reason}.`).join(" ")}`, { cause: second.error });
  }
  let hint = "";
  if (obstacles.length === 1 && stream !== "debug") {
    const other = obstacles[0]!.link === "ethernet" ? "wifi" : "ethernet";
    const listed = await listRunningStreams(device).catch(() => null);
    if (listed && usersOf(listed, request, other, await receiverOf(stream, target)).length === 0) hint = ` Interface "${other}" is free.`;
  }
  const each = obstacles.map(({ link, users: there, reason }) => (there ? `${capital(inUseText(there, stream))}.` : `Over ${INTERFACE_NAMES[link]}: ${reason}.`));
  const text = `No ${stream} stream was started. ${each.join(" ")}${hint} ${endThemText(users)}`;
  return new ToolExecutionError(text, {
    details: { errors: [text], inUse: users.map(({ stream: kind, interface: link, receiver }) => ({ stream: kind, interface: link, receiver })) },
  });
}

const missingWifi = (): ToolExecutionError => new ToolExecutionError(`This device cannot stream over Wi-Fi: it needs ${WIFI_STREAM_FIRMWARE}. Use interface "ethernet" with a cable.`);

/** Starts the stream on one link. `more`: another link can be tried after this one. `taken`: the stream that it replaces. */
async function openOn(
  asked: OpenStreamRequest, link: StreamInterface, askedReceiver: string, listed: readonly RunningStream[], more: boolean, taken?: RunningStream,
): Promise<StreamLink | { readonly obstacle: Obstacle; readonly notes: readonly StreamNote[] }> {
  const request = asked.openPort ? { ...asked, target: await asked.openPort(listed.map((entry) => entry.receiver)) } : asked;
  const receiver = asked.openPort ? request.target : askedReceiver;
  const { device, stream, target, options = {}, defaults = {} } = request;
  const wired = link === "ethernet";
  if (!wired && !device.streamStartWifi) throw missingWifi();
  const pick = <K extends keyof StreamOptions>(name: K): StreamOptions[K] => options[name] ?? defaults[name];
  const palette = stream === "video" ? pick("palette") : undefined;
  const sent: WifiStreamOptions = wired ? (palette ? { palette } : {})
    : stream === "audio" ? { channelMode: pick("channelMode"), sampleRate: pick("sampleRate") } : { frameInterval: pick("frameInterval"), palette };
  const mine = streamRecord(stream, link);
  const replaced = mine?.user && mine.receiver !== receiver && (mine.session === null || mine.session !== request.session) && entryOf(listed, stream, link)?.receiver === mine.receiver ? mine : undefined;
  const started = await startRecorded(request, link, sent, receiver, taken, () => (wired
    ? startWired(device, stream, { target, options: sent }) : device.streamStartWifi!(stream as "video" | "audio", target, sent)));
  if ("failed" in started) {
    const { failed, notes } = started;
    const { text } = streamFailure(failed.failure);
    const linkDown = wired && WIRED_LINK_DOWN.test(text);
    if (wired && (!more || !wiredCannotReach(text))) {
      throw withProblems(startError(stream, failed, !linkDown ? undefined : stream === "debug" ? DEBUG_NEEDS_ETHERNET : "Connect an Ethernet cable, or use interface \"wifi\" or \"auto\"."), notes);
    }
    const error = !wired && isMissingCall(failed.failure) ? missingWifi() : startError(stream, failed);
    return { obstacle: { link, reason: error instanceof ToolExecutionError && !failed.thrown ? text : error instanceof ToolExecutionError ? error.message.replace(/\.$/, "") : text, error }, notes };
  }
  const partner = wired && request.user ? entryOf(listed, SHARED[stream] ?? stream, link) : undefined;
  const ended = partner && partner.stream !== stream && partner !== taken ? partner : undefined;
  if (ended) forgetUserStream(ended.stream, link);
  const { entry } = started;
  const expected = ENCODINGS[link][stream];
  let error: unknown;
  let silent = false;
  if (entry && !request.user && entry.encoding !== expected) {
    error = new ToolExecutionError(`The device ${entry.encoding === undefined ? "does not say how it sends" : `sends in the format ${JSON.stringify(entry.encoding)}`} the ${stream} stream over ${INTERFACE_NAMES[link]}, but this version of C64 Bridge reads only ${JSON.stringify(expected)}. Nothing of the stream was used. Update C64 Bridge.`);
  } else if (entry) request.onSource?.(entry.source);
  // A wired capture alone waits for its packets itself.
  if (error === undefined && request.packetArrived && (!wired || more)) {
    try {
      if (!(await waitForPacket(request, wired ? WIRED_FIRST_PACKET_MS : 2 * WIRED_FIRST_PACKET_MS))) {
        error = new ToolExecutionError(await lostStreamText(device, stream, link)
          ?? request.strangePackets?.()
          ?? `The ${stream} stream runs over ${INTERFACE_NAMES[link]}, but no packet arrives here. Check the firewall of this computer and the network route.`);
      }
      silent = error !== undefined;
    } catch (thrown) {
      error = thrown;
      silent = true;
    }
  }
  if (error !== undefined) {
    const notes = await stopOwnStream(device, streamRecord(stream, link) ?? started.record, request.start);
    if (request.signal?.aborted) {
      logProblems(notes);
      throw error;
    }
    const text = wired && silent ? [{ text: `No packet arrived over Ethernet within ${WIRED_FIRST_PACKET_MS} ms.` }] : [];
    return { obstacle: { link, reason: (error as Error).message.replace(/\.$/, ""), error }, notes: [...text, ...notes] };
  }
  const unused = wired ? (["channelMode", "sampleRate", "frameInterval"] as const).filter((name) => options[name] !== undefined) : [];
  return {
    interface: link,
    format: streamFormat(stream, link, wired ? {} : sent),
    sampleRate: (wired ? undefined : sent.sampleRate) ?? 48000,
    notes: [
      ...(taken ? [{ text: `The ${taken.stream} stream over ${INTERFACE_NAMES[link]} went to ${taken.receiver} and was replaced.` }] : []),
      ...(ended ? [{ text: `The ${ended.stream} stream to ${ended.receiver} ended, because the wired video and debug streams share hardware.` }] : []),
      ...(replaced ? [{ text: `The stream that another session started toward ${replaced.receiver} was replaced.` }] : []),
      ...(unused.length > 0 ? [{ text: `The stream runs over Ethernet, where ${unused.join(" and ")} ${unused.length > 1 ? "have" : "has"} no effect; interface "wifi" uses ${unused.length > 1 ? "them" : "it"}.` }] : []),
    ],
  };
}

/** Starts a wired stream on firmware without the stream list. Only what c64_stream started is remembered, to restart it after a capture. */
async function openUnlisted(asked: OpenStreamRequest, palette: boolean): Promise<StreamLink> {
  const request = asked.openPort ? { ...asked, target: await asked.openPort([]) } : asked;
  const { device, stream, target } = request;
  const options: WifiStreamOptions = palette ? { palette } : {};
  request.onUnlisted?.();
  request.onAttempt?.("ethernet", 48000);
  const failed = await attempt(request.start, stream, target, () => startWired(device, stream, { target, options }));
  if (failed) throw startError(stream, failed);
  if (request.user) rememberStream({ stream, interface: "ethernet", target, receiver: await receiverOf(stream, target), options, user: true, state: "running", session: request.session });
  return { interface: "ethernet", format: streamFormat(stream, "ethernet"), sampleRate: 48000, notes: [], unlisted: true };
}

/** Restarts the wired stream that c64_stream started, after a capture on firmware without the stream list. */
export async function restartUnlisted(device: StreamDevice, stream: StreamKind, start: StartRunner): Promise<StreamNote[]> {
  const user = streamRecord(stream, "ethernet");
  if (!user?.user) return [];
  const failed = await attempt(start, stream, user.target, () => startWired(device, stream, user));
  const name = `The ${stream} stream started with c64_stream`;
  if (!failed) return [{ text: `${name} was restarted toward ${user.target} after the capture.` }];
  const error = startError(stream, failed);
  return [{ text: `${name} could not be restarted toward ${user.target}: ${error instanceof Error ? error.message : String(error)}` }];
}

/** Reads the `stream` section of the configuration of an Ultimate. Throws for an unknown name or value. */
export function parseStreamDefaults(value: unknown, source: string): StreamOptions {
  if (value === undefined || value === null) return {};
  if (!isRecord(value) || Array.isArray(value)) throw new Error(`Invalid ${source}: expected an object such as {"interface": "wifi"}`);
  const allowed: Record<string, readonly unknown[] | null> = {
    interface: STREAM_INTERFACES, channelMode: CHANNEL_MODES, sampleRate: STREAM_SAMPLE_RATES, palette: [true, false], frameInterval: null,
  };
  for (const [name, entry] of Object.entries(value)) {
    if (!Object.keys(allowed).includes(name)) throw new Error(`Unknown setting ${source}.${name}: expected ${Object.keys(allowed).join(", ")}`);
    const values = allowed[name];
    if (values ? !values.includes(entry) : !(Number.isInteger(entry) && (entry as number) >= 1 && (entry as number) <= 255)) {
      throw new Error(`Invalid ${source}.${name} ${JSON.stringify(entry)}: expected ${values ? values.join(", ") : "a whole number from 1 to 255"}`);
    }
  }
  return value as StreamOptions;
}
