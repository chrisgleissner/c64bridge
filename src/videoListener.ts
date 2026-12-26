// Passive reception of the Ultimate's video stream.
//
// The firmware's default video destination is the multicast group 239.0.1.64:11000. Joining that
// group changes nothing on the device and works for any number of processes at once, so a capture
// can use a stream somebody else already started without redirecting it.
import { Buffer } from "node:buffer";
import { createSocket } from "node:dgram";
import { VideoFrameAssembler, enlargeReceiveBuffer, parseVideoPacket, type CapturedFrame } from "./streamCapture.js";

export const DEFAULT_VIDEO_GROUP = "239.0.1.64";
export const DEFAULT_VIDEO_PORT = 11000;
export const DEFAULT_VIDEO_TARGET = `${DEFAULT_VIDEO_GROUP}:${DEFAULT_VIDEO_PORT}`;

/**
 * How long a capture waits for the first video packet of an already running stream. The firmware
 * sends 50 or 60 frames per second in about 68 packets each, so a running stream delivers its
 * first packet within one frame period (20 ms); 300 ms leaves room for IGMP membership setup
 * (a snooping switch needs a report round trip before it forwards the group) and a busy host,
 * and keeps the cost of a capture with no running stream small.
 */
export const VIDEO_LISTEN_WINDOW_MS = 300;

/** Packets of incomplete frames kept while assembling (same bound as a reusable capture session). */
const MAX_RETAINED_PACKETS = 4096;
/** Complete frames kept while nobody waits for more. */
const MAX_KEPT_FRAMES = 64;

export interface DatagramSourceRequest {
  readonly group: string;
  readonly port: number;
  /** Local IPv4 address of the interface that reaches the device; selects the interface for the group membership. */
  readonly interfaceAddress: string;
  readonly onDatagram: (payload: Buffer, sourceAddress: string) => void;
  readonly onError: (error: Error) => void;
}

export interface DatagramSource {
  close(): void;
}

/** Opens the network side of a listener. Replaceable so tests need no multicast. */
export type OpenDatagramSource = (request: DatagramSourceRequest) => Promise<DatagramSource>;

/**
 * Address the listening socket binds to. On Linux and macOS, binding to the group address makes
 * the kernel deliver only datagrams sent to that group; a socket bound to 0.0.0.0 on a port shared
 * through SO_REUSEADDR would also take (on Linux: all of) the unicast datagrams of a viewer that
 * receives a unicast stream on the same port. Windows cannot bind to a multicast address.
 */
export function multicastBindAddress(group: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "0.0.0.0" : group;
}

/** Joins the group on one interface. SO_REUSEADDR lets other listeners (viewers, other captures) share the port. */
export const openMulticastSource: OpenDatagramSource = async (request) => {
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  socket.on("error", request.onError);
  socket.on("message", (payload, info) => request.onDatagram(payload, info.address.replace(/^::ffff:/i, "")));
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(request.port, multicastBindAddress(request.group), () => {
        socket.off("error", reject);
        resolve();
      });
    });
    enlargeReceiveBuffer(socket);
    socket.addMembership(request.group, request.interfaceAddress);
  } catch (error) {
    try { socket.close(); } catch { /* already closed */ }
    throw error;
  }
  return { close: () => { try { socket.close(); } catch { /* already closed */ } } };
};

/**
 * A source on an ordinary unicast port of the given local address, for a stream this server starts
 * itself. `onBound` receives the port the operating system assigned.
 */
export function openUnicastSource(bindAddress: string, onBound: (port: number) => void): OpenDatagramSource {
  return async (request) => {
    const socket = createSocket("udp4");
    socket.on("error", request.onError);
    socket.on("message", (payload, info) => request.onDatagram(payload, info.address.replace(/^::ffff:/i, "")));
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(0, bindAddress, () => {
          socket.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      try { socket.close(); } catch { /* already closed */ }
      throw error;
    }
    enlargeReceiveBuffer(socket);
    onBound(socket.address().port);
    return { close: () => { try { socket.close(); } catch { /* already closed */ } } };
  };
}

export interface ListenedFrame {
  readonly frame: CapturedFrame;
  /** performance.now() when the frame's last packet arrived. */
  readonly receivedAtMs: number;
}

export interface VideoListenerOptions {
  readonly group: string;
  readonly port: number;
  readonly interfaceAddress: string;
  readonly acceptsSource: (address: string) => boolean;
  readonly open?: OpenDatagramSource;
  readonly now?: () => number;
}

interface Waiter {
  readonly count: number;
  readonly resolve: (frames: ListenedFrame[]) => void;
  readonly reject: (error: Error) => void;
}

/** Collects the complete frames of a video stream from one device. */
export class VideoListener {
  private source: DatagramSource | null = null;
  private readonly assembler = new VideoFrameAssembler(MAX_RETAINED_PACKETS);
  private readonly kept: ListenedFrame[] = [];
  private readonly waiters = new Set<Waiter>();
  private readonly frameListeners = new Set<(entry: ListenedFrame) => void>();
  private readonly firstPacketWaiters = new Set<(arrived: boolean) => void>();
  private failure: Error | null = null;
  private packets = 0;
  private lastPacketAtMs: number | null = null;
  private fromAddress: string | null = null;
  private readonly now: () => number;

  private constructor(private readonly options: VideoListenerOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  static async open(options: VideoListenerOptions): Promise<VideoListener> {
    const listener = new VideoListener(options);
    listener.source = await (options.open ?? openMulticastSource)({
      group: options.group,
      port: options.port,
      interfaceAddress: options.interfaceAddress,
      onDatagram: (payload, sourceAddress) => listener.onDatagram(payload, sourceAddress),
      onError: (error) => listener.fail(error),
    });
    return listener;
  }

  /** Video packets received from the device so far. */
  get packetCount(): number { return this.packets; }
  /** Packets of a Wi-Fi stream that did not arrive. */
  get packedPacketsLost(): number { return this.assembler.packedPacketsLost; }
  /** Address of the device that sent the packets, once one arrived. */
  get sourceAddress(): string | null { return this.fromAddress; }
  /** Milliseconds since the newest video packet, or null before the first. */
  packetAgeMs(): number | null {
    return this.lastPacketAtMs === null ? null : Math.max(0, this.now() - this.lastPacketAtMs);
  }
  /** Complete frames received so far, oldest first. */
  get frames(): readonly ListenedFrame[] { return this.kept; }
  ageMs(entry: ListenedFrame): number { return Math.max(0, Math.round(this.now() - entry.receivedAtMs)); }

  /** Calls `listener` for every complete frame that arrives from now on. Returns the function that unsubscribes. */
  onFrame(listener: (entry: ListenedFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => { this.frameListeners.delete(listener); };
  }

  /** Resolves true when a video packet has arrived, or false after `timeoutMs` or a listener failure. */
  waitForFirstPacket(timeoutMs: number): Promise<boolean> {
    if (this.packets > 0) return Promise.resolve(true);
    if (this.failure) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const done = (arrived: boolean) => {
        clearTimeout(timer);
        this.firstPacketWaiters.delete(done);
        resolve(arrived);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this.firstPacketWaiters.add(done);
    });
  }

  /** Resolves with the first `count` complete frames received after the listener opened. */
  waitForFrames(count: number, timeoutMs: number): Promise<ListenedFrame[]> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.kept.length >= count) return Promise.resolve(this.kept.slice(0, count));
    return new Promise<ListenedFrame[]>((resolve, reject) => {
      const waiter: Waiter = {
        count,
        resolve: (frames) => { clearTimeout(timer); resolve(frames); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(`Timed out after ${timeoutMs}ms while capturing ${count} video frame(s) from the running stream (${this.kept.length} complete frame(s) arrived)`));
      }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  close(): void {
    this.source?.close();
    this.source = null;
    this.frameListeners.clear();
    this.fail(new Error("Video listener closed"));
  }

  private onDatagram(payload: Buffer, sourceAddress: string): void {
    if (this.failure || !this.options.acceptsSource(sourceAddress)) return;
    let packet;
    try {
      packet = parseVideoPacket(Buffer.from(payload));
    } catch {
      return; // not a video packet of this protocol
    }
    const at = this.now();
    this.packets += 1;
    this.lastPacketAtMs = at;
    this.fromAddress = sourceAddress;
    for (const wake of [...this.firstPacketWaiters]) wake(true);
    try {
      const assembled = this.assembler.add(packet);
      if (!assembled) return;
      const entry = { frame: assembled.frame, receivedAtMs: at };
      this.kept.push(entry);
      for (const listener of [...this.frameListeners]) listener(entry);
      const limit = Math.max(MAX_KEPT_FRAMES, ...[...this.waiters].map((waiter) => waiter.count));
      if (this.kept.length > limit) this.kept.splice(0, this.kept.length - limit);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const waiter of [...this.waiters]) {
      if (this.kept.length >= waiter.count) {
        this.waiters.delete(waiter);
        waiter.resolve(this.kept.slice(0, waiter.count));
      }
    }
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    for (const wake of [...this.firstPacketWaiters]) wake(false);
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter);
      waiter.reject(error);
    }
  }
}
