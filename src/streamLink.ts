// Chooses the interface that carries a stream of the Ultimate, Ethernet or Wi-Fi, and starts the stream on it.
//
// The device itself says whether Ethernet works. `PUT /v1/streams/<name>:start` answers 503 (500 before
// firmware of GideonZ/1541ultimate#1223) "Wired Ethernet link is down or has no IP address" without a cable, and
// 404 "Network Host Resolve Error" when the receiver does not answer on the wired port.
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
  readonly receiver: string;
  readonly notes: readonly string[];
  /** The options that this interface takes, as they were sent. */
  readonly options: WifiStreamOptions;
  /** The Wi-Fi stream that ran until this start replaced it, of this server or of another client. */
  readonly replaced?: RunningStream;
  /** The wired stream was started and stopped again before, because it did not arrive. */
  readonly wiredStopped?: boolean;
}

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
  /** Receivers of Wi-Fi streams that this server started, which it may replace. */
  readonly ownReceivers?: readonly string[];
  /** Runs a start and repeats it once when the device could not resolve this host. */
  readonly start: (run: () => Promise<StartResult>) => Promise<StartResult>;
  /** Called before each start request. Packets that arrive afterwards have the format of that interface. */
  readonly onAttempt?: (link: StreamInterface, sampleRate: StreamSampleRate) => void;
  /** Called with the address that sends the packets. */
  readonly onSource?: (address: string) => void;
  /** Whether a packet of the stream has arrived. Given by a caller that is the receiver itself. */
  readonly packetArrived?: () => boolean;
  readonly signal?: AbortSignal;
}

/** The options with which a listed Wi-Fi stream runs, to start it again. */
export function wifiOptionsOf(entry: RunningStream): WifiStreamOptions {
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
const IPV4 = /^\d+(\.\d+){3}$/;

/** Whether a listed stream goes to `target`; undefined when the target is a host name, which the list gives as an address. */
function goesTo(entry: RunningStream, target: string): boolean | undefined {
  const [host = "", port = String(DEFAULT_PORTS[entry.stream])] = target.split(":");
  if (!entry.receiver.endsWith(`:${port}`)) return false;
  return IPV4.test(host) ? entry.receiver === `${host}:${port}` : undefined;
}

/** The entry of the stream when the device sends it to none of `targets`. A host name with the same port counts as the target. */
function foreignEntry(running: readonly RunningStream[] | null, stream: StreamKind, link: StreamInterface, targets: readonly string[]): RunningStream | undefined {
  const entry = running?.find((candidate) => candidate.stream === stream && candidate.interface === link);
  return entry && targets.every((target) => goesTo(entry, target) === false) ? entry : undefined;
}

/** Whether one of `targets` receives the stream; also true when the device cannot tell. */
export async function streamRunsTo(device: StreamDevice, stream: StreamKind, link: StreamInterface, targets: readonly string[]): Promise<boolean> {
  const running = await listRunningStreams(device).catch(() => null);
  return !running || (running.some((entry) => entry.stream === stream && entry.interface === link) && !foreignEntry(running, stream, link, targets));
}

/**
 * Stops a stream that this server sends to `targets`. When another client has redirected it, it goes on
 * and `takenBy` is its entry.
 */
export async function stopOwnStream(device: StreamDevice, stream: StreamKind, link: StreamInterface, targets: readonly string[]): Promise<StartResult & { readonly takenBy?: RunningStream }> {
  const takenBy = foreignEntry(await listRunningStreams(device).catch(() => null), stream, link, targets);
  return takenBy ? { success: true, takenBy } : stopStreamOn(device, stream, link);
}

const INTERFACE_NAMES = { ethernet: "Ethernet", wifi: "Wi-Fi" } as const;

export function redirectedText(entry: RunningStream): string {
  return `Another client redirected the ${entry.stream} stream over ${INTERFACE_NAMES[entry.interface]} to ${entry.receiver}.`;
}

/** Why a stream to `target` brings nothing any more, as far as the device can say. */
export async function lostStreamText(device: StreamDevice, stream: StreamKind, link: StreamInterface, target: string): Promise<string | undefined> {
  const running = await listRunningStreams(device).catch(() => null);
  if (!running) return undefined;
  const takenBy = foreignEntry(running, stream, link, [target]);
  if (takenBy) return `${redirectedText(takenBy)} ${link === "wifi" ? "Repeat the call with takeOver: true to redirect it here." : "Repeat the call to start it again."}`;
  if (running.some((entry) => entry.stream === stream && entry.interface === link)) return undefined;
  return `The device does not send the ${stream} stream over ${INTERFACE_NAMES[link]} any more: another client or its menu stopped it, or the connection went down.`;
}

/** Longest wait for a device that gave no answer to a start; a request that fails blocks the following ones for 3 s. */
const RECOVERY_MS = 5_000;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Cleans up after a start over Wi-Fi that failed or brought no packet. The firmware ends the running stream before
 * it starts the new one, so `replaced` is started again. Returns what the user should know: another client that
 * has the stream now, or a stream that could not be started again.
 */
async function undoWifiStart(device: StreamDevice, stream: "video" | "audio", target: string, replaced: RunningStream | undefined, refused: boolean): Promise<string | undefined> {
  const until = performance.now() + RECOVERY_MS;
  let running: RunningStream[] | null = null;
  for (;;) {
    try {
      running = await listRunningStreams(device);
      break;
    } catch {
      if (performance.now() >= until) break;
      await delay(250);
    }
  }
  const now = running?.find((entry) => entry.stream === stream && entry.interface === "wifi");
  if (now && replaced && now.receiver === replaced.receiver && (refused || goesTo(now, target) !== true)) return undefined;
  if (now && foreignEntry(running, stream, "wifi", [target])) return redirectedText(now);
  if (!refused || now) await device.streamStopWifi?.(stream).catch(() => undefined);
  if (!replaced) return undefined;
  for (let left = 3; left > 0; left -= 1) {
    try {
      if ((await device.streamStartWifi!(stream, replaced.receiver, wifiOptionsOf(replaced))).success) return undefined;
    } catch { /* tried again below */ }
    if (left > 1) await delay(200);
  }
  return `The ${stream} stream to ${replaced.receiver} was stopped and could not be started again.`;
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
async function attempt(request: OpenStreamRequest, run: () => Promise<StartResult>): Promise<{ failure: unknown; thrown: boolean } | null> {
  try {
    const result = await request.start(run);
    return result.success ? null : { failure: result.details ?? "no reason given", thrown: false };
  } catch (error) {
    return { failure: error, thrown: true };
  }
}

/** A failed start in the form that the caller knows: the error itself, or one with the details of the firmware. */
function startError(stream: StreamKind, failed: { failure: unknown; thrown: boolean }, hint?: string): unknown {
  if (hint) {
    const message = `${streamFailure(failed.failure).text}. ${hint}`;
    return new ToolExecutionError(message, { details: { errors: [message] }, stated: ["errors"], ...(failed.thrown ? { cause: failed.failure } : {}) });
  }
  if (failed.thrown) return failed.failure;
  return new ToolExecutionError(`Failed to start ${stream} stream: ${JSON.stringify(failed.failure)}`, isRecord(failed.failure) ? { details: failed.failure } : undefined);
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
  request.onAttempt?.("ethernet", 48000);
  const failed = await attempt(request, () => (palette ? device.streamStart(stream, target, { palette }) : device.streamStart(stream, target)));
  if (failed) {
    const { text } = streamFailure(failed.failure);
    const linkDown = WIRED_LINK_DOWN.test(text);
    if (stream === "debug") throw startError(stream, failed, linkDown ? DEBUG_NEEDS_ETHERNET : undefined);
    if (choice === "ethernet") throw startError(stream, failed, linkDown ? "Connect an Ethernet cable, or use interface \"wifi\" or \"auto\"." : undefined);
    if (!wiredCannotReach(text)) throw startError(stream, failed);
    let wifi: StreamLink;
    try {
      wifi = await openWifiStream(request, linkDown ? "connect an Ethernet cable" : undefined);
    } catch (error) {
      if (error instanceof WifiStreamsMissingError) {
        throw startError(stream, failed, linkDown ? `Connect an Ethernet cable; streams over Wi-Fi need ${WIFI_STREAM_FIRMWARE}.` : undefined);
      }
      if (error instanceof ToolValidationError || request.signal?.aborted) throw error;
      throw new ToolExecutionError(`The ${stream} stream could not be started. Over Ethernet: ${text}. Over Wi-Fi: ${streamFailure(error).text}`, { cause: error });
    }
    return wifi;
  }

  const running = await listRunningStreams(device).catch(() => null);
  const entry = running?.find((candidate) => candidate.stream === stream && candidate.interface === "ethernet");
  if (entry) request.onSource?.(entry.source);
  // Only firmware with the list can have Wi-Fi streams. On other firmware the caller waits for its packets as long as it likes.
  if (running && choice === "auto" && stream !== "debug" && request.packetArrived && !(await waitForPacket(request, WIRED_FIRST_PACKET_MS))) {
    await stopOwnStream(device, stream, "ethernet", [target]).catch(() => undefined);
    let wifi: StreamLink;
    try {
      wifi = await openWifiStream(request, "check the firewall of this computer, which gets no packet over Ethernet");
    } catch (error) {
      if (error instanceof ToolValidationError || request.signal?.aborted) throw error;
      throw new ToolExecutionError(`The ${stream} stream runs over Ethernet, but no packet arrives here. Check the firewall of this computer and the network route. Over Wi-Fi: ${streamFailure(error).text}`, { cause: error });
    }
    return { ...wifi, wiredStopped: true, notes: [`No packet arrived over Ethernet within ${WIRED_FIRST_PACKET_MS} ms, so the stream was started over Wi-Fi.`, ...wifi.notes] };
  }
  const unused = (["channelMode", "sampleRate", "frameInterval"] as const).filter((name) => options[name] !== undefined);
  return {
    interface: "ethernet",
    format: streamFormat(stream, "ethernet"),
    sampleRate: 48000,
    receiver: entry?.receiver ?? target,
    options: palette ? { palette } : {},
    notes: unused.length > 0 ? [`The stream runs over Ethernet, where ${unused.join(" and ")} ${unused.length > 1 ? "have" : "has"} no effect; interface "wifi" uses ${unused.length > 1 ? "them" : "it"}.`] : [],
  };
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
  const find = (list: readonly RunningStream[]) => list.find((entry) => entry.stream === stream && entry.interface === "wifi");
  const before = find(running);
  const foreign = before && ![target, ...(request.ownReceivers ?? [])].some((receiver) => goesTo(before, receiver) === true) ? before : undefined;
  if (foreign && options.takeOver !== true) {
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
  const sampleRate = sent.sampleRate ?? 48000;
  request.onAttempt?.("wifi", sampleRate);
  const failed = await attempt(request, () => device.streamStartWifi!(stream, target, sent));
  if (failed) {
    if (isMissingCall(failed.failure)) throw missing();
    // Without an answer the stream may run all the same.
    const refused = !failed.thrown || streamFailure(failed.failure).status !== undefined;
    throw startError(stream, failed, await undoWifiStart(device, stream, target, before, refused));
  }
  try {
    const entry = find((await listRunningStreams(device).catch(() => null)) ?? []);
    if (entry) request.onSource?.(entry.source);
    if (request.packetArrived && !(await waitForPacket(request, 2 * WIRED_FIRST_PACKET_MS))) {
      throw new ToolExecutionError(await lostStreamText(device, stream, "wifi", target)
        ?? `The ${stream} stream runs over Wi-Fi, but no packet arrives here. Check the firewall of this computer and the network route.`);
    }
    return {
      interface: "wifi",
      format: streamFormat(stream, "wifi", sent),
      sampleRate,
      receiver: entry?.receiver ?? target,
      notes: foreign ? [`The ${stream} stream over Wi-Fi went to ${foreign.receiver} and was redirected here.`] : [],
      options: sent,
      ...(before ? { replaced: before } : {}),
    };
  } catch (error) {
    const unsettled = await undoWifiStart(device, stream, target, before, false);
    if (unsettled && error instanceof ToolExecutionError && !error.message.includes(unsettled)) throw new ToolExecutionError(`${error.message} ${unsettled}`, { cause: error });
    throw error;
  }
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
