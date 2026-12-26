// Chooses the interface that carries a stream of the Ultimate, Ethernet or Wi-Fi, and starts the stream on it.
//
// The device itself says whether Ethernet works. `PUT /v1/streams/<name>:start` answers 503 (500 before
// firmware of GideonZ/1541ultimate#1223) "Wired Ethernet link is down or has no IP address" without a cable, and
// 404 "Network Host Resolve Error" when the receiver does not answer on the wired port.
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { isTransportFailure, isUnsentRequest } from "./loggingHttpClient.js";
import { forgetUserStream, rememberStream, streamRecord, streamRecords, type StreamReceiver, type StreamRecord } from "./streamTargets.js";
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
  /** Redirects a Wi-Fi stream that goes to another receiver. */
  readonly takeOver?: boolean;
}

/** The part of StreamOptions that start_wifi takes. */
export type WifiStreamOptions = Omit<StreamOptions, "interface" | "takeOver">;

/** One entry of GET /v1/streams. */
export interface RunningStream {
  readonly stream: StreamKind;
  readonly interface: StreamInterface;
  /** Address of the interface that sends the packets; it can differ from the configured host. */
  readonly source: string;
  readonly receiver: string;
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
  streamsList?(): Promise<unknown>;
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
  return status === 501 || (status === 404 && !text.includes("Network Host Resolve Error")) || status === 405;
}

const WIRED_LINK_DOWN = /Ethernet link|No Operational Network Interface/i;
const wiredCannotReach = (text: string): boolean => WIRED_LINK_DOWN.test(text) || text.includes("Network Host Resolve Error");

export const WIFI_STREAM_FIRMWARE = "firmware with Wi-Fi streams (GideonZ/1541ultimate#1223, REST API 1.1) and its FPGA image";
export const WIFI_LOSS_HINT = "To lose fewer packets, improve the Wi-Fi signal, update the firmware of the Wi-Fi module of the device, or connect an Ethernet cable.";
const DEBUG_NEEDS_ETHERNET = "The debug stream is sent over Ethernet only; connect an Ethernet cable to the device.";

/** Longest wait for the first packet over Ethernet before `auto` tries Wi-Fi. A stream sends one every few milliseconds. */
export const WIRED_FIRST_PACKET_MS = 1_000;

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
  /** It holds until the stop is repeated. */
  readonly pendingStop?: true;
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
  /** Takes the notes of a cancelled call, whose error has no room for them. */
  readonly keep?: (notes: readonly StreamNote[]) => void;
  readonly start: StartRunner;
  /** Called before the start on firmware without the stream list. */
  readonly onUnlisted?: () => void;
  /** Called before each start request. Packets that arrive afterwards have the format of that interface. */
  readonly onAttempt?: (link: StreamInterface, sampleRate: StreamSampleRate) => void;
  /** Called with the address that sends the packets. */
  readonly onSource?: (address: string) => void;
  /** Whether a packet of the stream has arrived. Given by a caller that is the receiver itself. */
  readonly packetArrived?: () => boolean;
  readonly signal?: AbortSignal;
}

/** The options with which a listed Wi-Fi stream runs, to start it again. */
function wifiOptionsOf(entry: RunningStream): WifiStreamOptions {
  return entry.stream === "audio"
    ? { channelMode: entry.channelMode as ChannelMode | undefined, sampleRate: entry.sampleRate as StreamSampleRate | undefined }
    : { frameInterval: entry.frameInterval, palette: entry.palette };
}

/** The running streams, or null when the firmware has no such list. */
export async function listRunningStreams(device: StreamDevice): Promise<RunningStream[] | null> {
  if (!device.streamsList) return null;
  try {
    return parseRunningStreams(await device.streamsList());
  } catch (error) {
    if (isMissingCall(error) || streamFailure(error).status === 400) return null;
    throw error;
  }
}

export async function stopStreamOn(device: StreamDevice, stream: StreamKind, link: StreamInterface): Promise<StartResult> {
  if (link === "ethernet") return device.streamStop(stream);
  if (stream === "debug") throw new ToolValidationError("The debug stream is sent over Ethernet only; leave interface out.", { path: "$.interface" });
  if (!device.streamStopWifi) throw new ToolExecutionError(`Wi-Fi streams need ${WIFI_STREAM_FIRMWARE}.`);
  return device.streamStopWifi(stream);
}

const DEFAULT_PORTS: Record<StreamKind, number> = { video: 11000, audio: 11001, debug: 11002 };
const INTERFACE_NAMES = { ethernet: "Ethernet", wifi: "Wi-Fi" } as const;
/** Wired streams that share hardware: the start of one ends the other. */
const SHARED: Partial<Record<StreamKind, StreamKind>> = { video: "debug", debug: "video" };

const entryOf = (running: readonly RunningStream[] | null | undefined, stream: StreamKind, link: StreamInterface): RunningStream | undefined =>
  running?.find((entry) => entry.stream === stream && entry.interface === link);
const reasonOf = (error: unknown): string => streamFailure(error).text;
interface FailedStart {
  readonly failure: unknown;
  readonly thrown: boolean;
  /** The device refused the start or never got it, so nothing changed. */
  readonly noEffect: boolean;
}

const isIpv4 = (host: string): boolean => /^\d+(\.\d+){3}$/.test(host);

/** `target` as the device lists it. A host name that this computer cannot resolve stays, and equals no listed receiver. */
async function receiverOf(stream: StreamKind, target: string): Promise<string> {
  const [host = "", port = String(DEFAULT_PORTS[stream])] = target.split(":");
  const address = isIpv4(host) ? host : await lookup(host, { family: 4 }).then((found) => found.address, () => host);
  return `${address}:${port}`;
}

/** Whether an address of this computer has nobody who receives there, as after a server process that was killed. */
async function isAbandoned(receiver: string): Promise<boolean> {
  const [host = "", port] = receiver.split(":");
  if (!Object.values(networkInterfaces()).some((entries) => entries?.some((entry) => entry.address === host))) return false;
  const socket = createSocket("udp4");
  try {
    return await new Promise<boolean>((resolve) => {
      socket.once("error", () => resolve(false));
      socket.bind({ port: Number(port), address: host, exclusive: true }, () => resolve(true));
    });
  } finally {
    try { socket.close(); } catch { /* the bind failed */ }
  }
}

const abandonedNote = (entry: RunningStream): StreamNote =>
  ({ text: `The ${entry.stream} stream over ${INTERFACE_NAMES[entry.interface]} went to ${entry.receiver}, where no program of this computer receives it, and was replaced.` });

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
  return `${redirectedText(entry)} ${link === "wifi" ? "Repeat the call with takeOver: true to redirect it here." : "Repeat the call to start it again."}`;
}

/** Longest wait for a device that gave no answer; the HTTP client sends nothing for 3 s after a request without one. */
const RECOVERY_MS = 5_000;
/** Longest time after which a start without an answer can still take effect: the device looks for the receiver for up to 1 s. */
const LATE_START_MS = 2_000;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Nothing listens at the device or no route leads there. A request that is only held back here gets through later. */
const isRefusedConnection = (error: unknown): boolean => isUnsentRequest(error) && (error as Error).name !== "DeviceUnreachableError";

/** The running streams, or null when they are not known. Throws when the device does not answer, before anything was changed. */
export async function listBefore(device: StreamDevice): Promise<RunningStream[] | null> {
  try {
    return await listRunningStreams(device);
  } catch (error) {
    if (isUnsentRequest(error) || isTransportFailure(error)) throw error;
    return null;
  }
}

/** The running streams, null when the firmware has no list, or undefined when the device does not answer. */
async function listPatiently(device: StreamDevice): Promise<RunningStream[] | null | undefined> {
  for (const until = performance.now() + RECOVERY_MS; ; await delay(250)) {
    try {
      return await listRunningStreams(device);
    } catch (error) {
      if (performance.now() >= until || isRefusedConnection(error)) return undefined;
    }
  }
}

/** Starts what ran before a stream of this server. A stream that somebody started meanwhile stays. `still`: our own could not be stopped. */
async function giveBack(device: StreamDevice, record: StreamRecord, before: StreamReceiver, start: StartRunner, still = false): Promise<{ readonly back: boolean; readonly notes: StreamNote[] }> {
  const { stream, interface: link } = record;
  const name = receiverName(stream, before);
  const mine = (state: StreamRecord["state"]) => { if (before.user) rememberStream({ ...before, stream, interface: link, state }); };
  const running = await listRunningStreams(device).catch(() => null);
  const partner = SHARED[stream];
  const now = entryOf(running, stream, link) ?? (link === "ethernet" && partner ? entryOf(running, partner, link) : undefined);
  if (now && now.stream === stream && now.receiver === before.receiver) {
    if (before.user) mine("running"); else forgetUserStream(stream, link);
    return { back: true, notes: [] };
  }
  if (now && !(still && now.stream === stream && now.receiver === record.receiver)) {
    return { back: false, notes: [{ problem: true, text: `${name} was not restarted toward ${before.target}, because the device now sends the ${now.stream} stream to ${now.receiver}.` }] };
  }
  let reason = "no reason given";
  for (let left = 3; left > 0; left -= 1) {
    mine("starting");
    const run = () => (link === "wifi" ? device.streamStartWifi!(stream as "video" | "audio", before.target, before.options) : startWired(device, stream, before));
    const failed = await attempt(start, stream, before.target, run);
    if (!failed || (!failed.noEffect && entryOf(await listPatiently(device), stream, link)?.receiver === before.receiver)) {
      if (before.user) mine("running"); else forgetUserStream(stream, link);
      return { back: true, notes: [{ text: `${name} was restarted toward ${before.target} after the capture.` }] };
    }
    reason = reasonOf(failed.failure);
    if (!failed.noEffect) break;
    if (left > 1) await delay(200);
    else if (before.user) forgetUserStream(stream, link);
  }
  if (still) rememberStream({ ...record, state: "ended" });
  return { back: false, notes: [{ problem: true, text: `${name} could not be restarted toward ${before.target}: ${reason}` }] };
}

const receiverName = (stream: StreamKind, receiver: StreamReceiver): string => `The ${stream} stream${receiver.user ? " started with c64_stream" : ""}`;

const startWired = (device: StreamDevice, stream: StreamKind, to: Pick<StreamReceiver, "target" | "options">): Promise<StartResult> =>
  (to.options.palette ? device.streamStart(stream, to.target, { palette: true }) : device.streamStart(stream, to.target));

const directly: StartRunner = (run) => run();

export type StopOutcome =
  /** `own`: this server started it. `running` is false when it did not run; without a receiver the device cannot say. */
  | { readonly interface: StreamInterface; readonly result: "stopped"; readonly receiver?: string; readonly own?: boolean; readonly running?: false }
  | { readonly interface: StreamInterface; readonly result: "left"; readonly receiver: string }
  | { readonly interface: StreamInterface; readonly result: "failed"; readonly receiver?: string; readonly reason: string; readonly error: unknown };

/** Stops the stream of a record, unless the device sends it to somebody else. The record goes when it is over. */
async function endRecord(device: StreamDevice, record: StreamRecord): Promise<StopOutcome> {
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
      if (streamFailure(error).status !== undefined || !running) return failed(error);
      const after = await listPatiently(device);
      if (!after || entryOf(after, stream, link)?.receiver === receiver) return failed(error);
    }
  }
  forgetUserStream(stream, link);
  return { interface: link, result: "stopped", receiver: target, own: true, ...(running && !entry && record.state === "running" ? { running: false as const } : {}) };
}

/** Ends a stream of a capture and starts again what it replaced. The record stays when the stop fails, so that the next use repeats it. */
export async function stopOwnStream(device: StreamDevice, record: StreamRecord, start: StartRunner = directly): Promise<StreamNote[]> {
  return afterOwnStop(device, record, await endRecord(device, record), start);
}

/** Starts again what a stream of a capture replaced, and says what is not as it was. */
export async function afterOwnStop(device: StreamDevice, record: StreamRecord, ended: StopOutcome, start: StartRunner = directly): Promise<StreamNote[]> {
  const { stream, before } = record;
  if (ended.result === "failed") {
    // The start toward another receiver also ends this stream.
    if (before && streamFailure(ended.error).status !== undefined) {
      const { back, notes } = await giveBack(device, record, before, start, true);
      if (back) return notes;
    }
    const waits = before ? ` ${receiverName(stream, before)} toward ${before.target} does not run until then.` : "";
    return [{ problem: true, pendingStop: true, text: `The ${stream} stream over ${INTERFACE_NAMES[record.interface]} could not be stopped: ${ended.reason}. The next call that uses the stream tries it again.${waits}` }];
  }
  if (ended.result === "left") {
    if (before?.receiver !== ended.receiver) return [{ text: `${redirectedText({ ...record, receiver: ended.receiver })} It was left running.` }];
    if (before.user) rememberStream({ ...before, stream, interface: record.interface, state: "running" });
    return [];
  }
  if (!before) return [];
  if (ended.running === false) return [{ problem: true, text: `The ${stream} stream over ${INTERFACE_NAMES[record.interface]} ended during the capture, so it was not restarted toward ${before.target}.` }];
  return (await giveBack(device, record, before, start)).notes;
}

/** Ends every stream that a capture of this server left, on either interface. It runs when a capture ends and at shutdown. */
export async function settleStream(device: StreamDevice, stream: StreamKind, start: StartRunner = directly): Promise<StreamNote[]> {
  const notes: StreamNote[] = [];
  for (const record of streamRecords(stream)) if (!record.user) notes.push(...(await stopOwnStream(device, record, start)));
  return notes;
}

/** Stops a stream for c64_stream stop: one of this server only while the device sends it to its receiver, any other one as it is. */
export async function stopStreamFor(device: StreamDevice, stream: StreamKind, link: StreamInterface): Promise<StopOutcome> {
  const record = streamRecord(stream, link);
  if (record) return endRecord(device, record);
  const running = await listRunningStreams(device).catch(() => null);
  const receiver = entryOf(running, stream, link)?.receiver;
  try {
    const result = await stopStreamOn(device, stream, link);
    return result.success ? { interface: link, result: "stopped", receiver, ...(running && !receiver ? { running: false as const } : {}) }
      : { interface: link, result: "failed", receiver, reason: reasonOf(result.details), error: result.details };
  } catch (error) {
    const reason = link === "wifi" && isMissingCall(error) ? "this firmware has no streams over Wi-Fi" : reasonOf(error);
    return { interface: link, result: "failed", receiver, reason, error };
  }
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
  const watched = async () => {
    try {
      const result = await run();
      noEffect = true;
      return result;
    } catch (error) {
      noEffect = streamFailure(error).status !== undefined || isUnsentRequest(error);
      throw error;
    }
  };
  try {
    const result = await start(watched, stream, target);
    return result.success ? null : { failure: result.details ?? "no reason given", thrown: false, noEffect };
  } catch (error) {
    return { failure: error, thrown: true, noEffect };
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

interface Started {
  readonly entry?: RunningStream;
  readonly record: StreamRecord;
}

/** Writes the record of a stream and starts it. A start that fails leaves the device as it was before, as far as that is possible. */
async function startRecorded(
  request: OpenStreamRequest, link: StreamInterface, options: WifiStreamOptions, listed: readonly RunningStream[], run: () => Promise<StartResult>, abandoned = false,
): Promise<Started | { readonly failed: FailedStart; readonly notes: StreamNote[] }> {
  const { device, stream, target } = request;
  const prior = streamRecord(stream, link);
  const was = entryOf(listed, stream, link);
  const own = prior && was?.receiver === prior.receiver ? prior : undefined;
  // What a capture of this server replaced is still owed when its stop failed; its own receiver is gone.
  const before: StreamReceiver | undefined = own ? (own.user ? own : own.before)
    : was && link === "wifi" && !abandoned ? { target: was.receiver, receiver: was.receiver, options: wifiOptionsOf(was), user: false } : undefined;
  const replaced = before && { target: before.target, receiver: before.receiver, options: before.options, user: before.user };
  let record = rememberStream({
    stream, interface: link, target, receiver: await receiverOf(stream, target), options, user: request.user === true, state: "starting",
    ...(replaced ? { before: replaced } : {}),
  });
  request.onAttempt?.(link, options.sampleRate ?? 48000);
  const failed = await attempt(request.start, stream, target, run);
  if (!failed) {
    const entry = entryOf(await listRunningStreams(device).catch(() => null), stream, link);
    // The device resolves a host name for itself, perhaps to another address.
    const resolved = entry && !isIpv4(target.split(":")[0]!) && entry.receiver.split(":")[1] === record.receiver.split(":")[1];
    // What a capture replaced comes back after it. What c64_stream replaced does not.
    record = rememberStream({ ...record, state: "running", ...(resolved ? { receiver: entry.receiver } : {}), ...(request.user ? { before: undefined } : {}) });
    if (entry) request.onSource?.(entry.source);
    return { entry, record };
  }

  const keepPrior = (): StreamNote[] => {
    forgetUserStream(stream, link);
    if (prior) rememberStream(prior);
    return [];
  };
  if (failed.noEffect && isUnsentRequest(failed.failure)) return { failed, notes: keepPrior() };
  const undo = async (): Promise<StreamNote[]> => {
    let running = await listPatiently(device);
    if (running === undefined) {
      rememberStream({ ...record, user: false });
      return [{ problem: true, text: `It is not known whether the ${stream} stream over ${INTERFACE_NAMES[link]} runs, because the device does not answer. The next call that uses the stream ends it.` }];
    }
    if (running === null) return keepPrior();
    if (failed.noEffect) {
      const now = entryOf(running, stream, link);
      if (now?.receiver === was?.receiver) return keepPrior();
      forgetUserStream(stream, link);
      if (now) return [{ problem: true, text: redirectedText(now) }];
      return before ? (await giveBack(device, record, before, request.start)).notes : [];
    }
    record = rememberStream({ ...record, user: false });
    for (const until = performance.now() + LATE_START_MS; was && entryOf(running, stream, link)?.receiver === was.receiver && was.receiver !== record.receiver && performance.now() < until;) {
      await delay(200);
      running = (await listRunningStreams(device).catch(() => running)) ?? running;
    }
    const now = entryOf(running, stream, link);
    // The start had no effect so far. The record stays, so a later one is recognised at the next use.
    if (now && now.receiver === was?.receiver && now.receiver !== record.receiver) return [];
    return stopOwnStream(device, record, request.start);
  };
  const notes = await undo();
  if (was && link === "ethernet" && !before && !failed.noEffect && entryOf(await listRunningStreams(device).catch(() => null), stream, link)?.receiver !== was.receiver) {
    notes.push(await goneNote(was));
  }
  return { failed, notes };
}

/** A wired stream of another client is not started again. */
const goneNote = async (entry: RunningStream): Promise<StreamNote> => ((await isAbandoned(entry.receiver)) ? abandonedNote(entry)
  : { problem: true, text: `The ${entry.stream} stream over Ethernet went to ${entry.receiver}, which gets it no more.` });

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

/**
 * Starts a stream on the interface that the call or the configuration names. `auto` takes Ethernet when the
 * device can reach the receiver over it, else Wi-Fi. Throws when no interface works.
 */
export async function openStream(request: OpenStreamRequest): Promise<StreamLink> {
  const { device, stream, target, options = {}, defaults = {} } = request;
  const choice = options.interface ?? defaults.interface ?? "auto";
  const wrong = (["channelMode", "sampleRate", "frameInterval", "palette"] as const)
    .find((name) => options[name] !== undefined && !(stream === "audio" ? SOUND_OPTIONS : stream === "video" ? VIDEO_OPTIONS : []).includes(name));
  if (wrong) throw new ToolValidationError(`${wrong} is not an option of the ${stream} stream.`, { path: `$.${wrong}` });
  if (stream === "debug") {
    if (options.interface === "wifi") throw new ToolValidationError(DEBUG_NEEDS_ETHERNET, { path: "$.interface" });
  } else {
    if (choice === "wifi") return openWifiStream(request);
    if (choice === "ethernet") {
      const ignored = (["channelMode", "sampleRate", "frameInterval"] as const).find((name) => options[name] !== undefined);
      if (ignored) throw new ToolValidationError(`${ignored} is an option of Wi-Fi streams; leave it out or use interface "wifi".`, { path: `$.${ignored}` });
    }
  }

  const palette = stream === "video" && (options.palette ?? defaults.palette) === true;
  const listed = await listBefore(device);
  if (!listed) return openUnlisted(request, palette);
  const wasOurs = entryOf(listed, stream, "ethernet")?.receiver === streamRecord(stream, "ethernet")?.receiver;
  const started = await startRecorded(request, "ethernet", palette ? { palette } : {}, listed,
    () => (palette ? device.streamStart(stream, target, { palette }) : device.streamStart(stream, target)));
  if ("failed" in started) {
    const { failed, notes } = started;
    const { text } = streamFailure(failed.failure);
    const linkDown = WIRED_LINK_DOWN.test(text);
    const refusal = (hint?: string) => withProblems(startError(stream, failed, hint), notes);
    if (stream === "debug") throw refusal(linkDown ? DEBUG_NEEDS_ETHERNET : undefined);
    if (choice === "ethernet") throw refusal(linkDown ? "Connect an Ethernet cable, or use interface \"wifi\" or \"auto\"." : undefined);
    if (!wiredCannotReach(text)) throw refusal();
    let wifi: StreamLink;
    try {
      wifi = await openWifiStream(request, linkDown ? "connect an Ethernet cable" : undefined);
    } catch (error) {
      if (error instanceof WifiStreamsMissingError) {
        throw refusal(linkDown ? `Connect an Ethernet cable; streams over Wi-Fi need ${WIFI_STREAM_FIRMWARE}.` : undefined);
      }
      if (request.signal?.aborted) {
        request.keep?.(notes);
        throw error;
      }
      if (error instanceof ToolValidationError) throw withProblems(error, notes);
      throw withProblems(new ToolExecutionError(`The ${stream} stream could not be started. Over Ethernet: ${text}. Over Wi-Fi: ${streamFailure(error).text}`, { cause: error }), notes);
    }
    return { ...wifi, notes: [...notes, ...wifi.notes] };
  }

  const { entry } = started;
  const endedBy = await Promise.all([stream, SHARED[stream]].flatMap((kind) => (kind ? entryOf(listed, kind, "ethernet") ?? [] : []))
    .filter((other) => other.stream !== stream || (!wasOurs && other.receiver !== entry?.receiver))
    .map(async (other): Promise<StreamNote> => (other.stream === stream
      ? goneNote(other)
      : { problem: true, text: `The ${other.stream} stream to ${other.receiver} ended, because the wired video and debug streams share hardware.` })));
  if (choice === "auto" && stream !== "debug" && request.packetArrived) {
    const endWired = async () => [...endedBy, ...(await stopOwnStream(device, streamRecord(stream, "ethernet") ?? started.record, request.start))];
    let arrives = false;
    try {
      arrives = await waitForPacket(request, WIRED_FIRST_PACKET_MS);
    } catch (error) {
      request.keep?.(await endWired());
      throw error;
    }
    if (!arrives) return openWifiInstead(request, await endWired());
  }
  const unused = (["channelMode", "sampleRate", "frameInterval"] as const).filter((name) => options[name] !== undefined);
  return {
    interface: "ethernet",
    format: streamFormat(stream, "ethernet"),
    sampleRate: 48000,
    notes: [...endedBy, ...(unused.length > 0 ? [{ text: `The stream runs over Ethernet, where ${unused.join(" and ")} ${unused.length > 1 ? "have" : "has"} no effect; interface "wifi" uses ${unused.length > 1 ? "them" : "it"}.` }] : [])],
  };
}

/** Starts the stream over Wi-Fi after a wired one that brought nothing. `notes` says what became of the wired one. */
async function openWifiInstead(request: OpenStreamRequest, notes: readonly StreamNote[]): Promise<StreamLink> {
  const { stream } = request;
  let wifi: StreamLink;
  try {
    wifi = await openWifiStream(request, "check the firewall of this computer, which gets no packet over Ethernet");
  } catch (error) {
    if (request.signal?.aborted) {
      request.keep?.(notes);
      throw error;
    }
    if (error instanceof ToolValidationError) throw withProblems(error, notes);
    throw withProblems(new ToolExecutionError(`The ${stream} stream runs over Ethernet, but no packet arrives here. Check the firewall of this computer and the network route. Over Wi-Fi: ${streamFailure(error).text}`, { cause: error }), notes);
  }
  return { ...wifi, notes: [{ text: `No packet arrived over Ethernet within ${WIRED_FIRST_PACKET_MS} ms, so the stream was started over Wi-Fi.` }, ...notes, ...wifi.notes] };
}

/** Starts a wired stream on firmware without the stream list. Only what c64_stream started is remembered, to restart it after a capture. */
async function openUnlisted(request: OpenStreamRequest, palette: boolean): Promise<StreamLink> {
  const { device, stream, target } = request;
  const options: WifiStreamOptions = palette ? { palette } : {};
  request.onUnlisted?.();
  request.onAttempt?.("ethernet", 48000);
  const failed = await attempt(request.start, stream, target, () => startWired(device, stream, { target, options }));
  if (failed) throw startError(stream, failed);
  if (request.user) rememberStream({ stream, interface: "ethernet", target, receiver: await receiverOf(stream, target), options, user: true, state: "running" });
  return { interface: "ethernet", format: streamFormat(stream, "ethernet"), sampleRate: 48000, notes: [], unlisted: true };
}

/** Restarts the wired stream that c64_stream started, after a capture on firmware without the stream list. */
export async function restartUnlisted(device: StreamDevice, stream: StreamKind, start: StartRunner): Promise<StreamNote[]> {
  const user = streamRecord(stream, "ethernet");
  if (!user?.user) return [];
  const failed = await attempt(start, stream, user.target, () => startWired(device, stream, user));
  const name = receiverName(stream, user);
  if (!failed) return [{ text: `${name} was restarted toward ${user.target} after the capture.` }];
  const error = startError(stream, failed);
  return [{ text: `${name} could not be restarted toward ${user.target}: ${error instanceof Error ? error.message : String(error)}` }];
}

/** The firmware or the FPGA image has no Wi-Fi streams. */
export class WifiStreamsMissingError extends ToolExecutionError {}

/** `instead` is what the user can do when the stream goes to somebody else. */
async function openWifiStream(request: OpenStreamRequest, instead = "use interface \"ethernet\""): Promise<StreamLink> {
  const { device, target, options = {}, defaults = {} } = request;
  const stream = request.stream as "video" | "audio";

  const missing = () => new WifiStreamsMissingError(`This device cannot stream over Wi-Fi: it needs ${WIFI_STREAM_FIRMWARE}. Use interface "ethernet" with a cable.`);
  const running = await listRunningStreams(device);
  if (!running || !device.streamStartWifi) throw missing();
  const listed = entryOf(running, stream, "wifi");
  const own = streamRecord(stream, "wifi");
  const foreign = listed && listed.receiver !== own?.receiver && listed.receiver !== await receiverOf(stream, target) ? listed : undefined;
  const abandoned = foreign !== undefined && await isAbandoned(foreign.receiver);
  if (foreign && !abandoned && options.takeOver !== true) {
    throw new ToolValidationError(
      `The ${stream} stream over Wi-Fi goes to ${foreign.receiver}, and the device serves one receiver over Wi-Fi. `
        + `Repeat the call with takeOver: true to redirect it, or ${instead}.`,
      { path: "$.takeOver", details: { stream, receiver: foreign.receiver } },
    );
  }

  const pick = <K extends keyof StreamOptions>(name: K): StreamOptions[K] => options[name] ?? defaults[name];
  const sent: WifiStreamOptions = stream === "audio"
    ? { channelMode: pick("channelMode"), sampleRate: pick("sampleRate") }
    : { frameInterval: pick("frameInterval"), palette: pick("palette") };
  const started = await startRecorded(request, "wifi", sent, running, () => device.streamStartWifi!(stream, target, sent), abandoned);
  if ("failed" in started) {
    if (isMissingCall(started.failed.failure)) throw missing();
    throw withProblems(startError(stream, started.failed), started.notes);
  }
  const { record } = started;
  try {
    if (request.packetArrived && !(await waitForPacket(request, 2 * WIRED_FIRST_PACKET_MS))) {
      throw new ToolExecutionError(await lostStreamText(device, stream, "wifi")
        ?? `The ${stream} stream runs over Wi-Fi, but no packet arrives here. Check the firewall of this computer and the network route.`);
    }
  } catch (error) {
    const notes = await stopOwnStream(device, record, request.start);
    if (request.signal?.aborted) request.keep?.(notes);
    throw request.signal?.aborted ? error : withProblems(error, notes);
  }
  // An earlier capture whose stop failed still owes its stream to somebody.
  const owed = own && !own.user && own.receiver === listed?.receiver && !own.before?.user ? own.before?.receiver : undefined;
  const taken = foreign?.receiver ?? owed;
  return {
    interface: "wifi",
    format: streamFormat(stream, "wifi", sent),
    sampleRate: sent.sampleRate ?? 48000,
    notes: abandoned ? [abandonedNote(foreign)] : taken ? [{ text: `The ${stream} stream over Wi-Fi went to ${taken} and was redirected here.` }] : [],
  };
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
