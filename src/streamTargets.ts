import type { StreamInterface, StreamKind, WifiStreamOptions } from "./streamLink.js";

/** A stream that ran where a stream of this server runs, with what it takes to start it again. */
export interface DisplacedStream {
  readonly stream: StreamKind;
  readonly target: string;
  readonly receiver: string;
  readonly options: WifiStreamOptions;
  /** Started with c64_stream. */
  readonly user: boolean;
  readonly session?: string | null;
}

/**
 * A stream that this server started. There is one record for a stream on an interface. It is written before the start,
 * and goes only after a confirmed stop, or when the device lists the stream without this receiver.
 */
export interface StreamRecord {
  readonly stream: StreamKind;
  readonly interface: StreamInterface;
  /** As it was asked for; it can be a host name. */
  readonly target: string;
  /** Address and port, as the device lists them. */
  readonly receiver: string;
  readonly options: WifiStreamOptions;
  /** Started with c64_stream, so it runs until it is stopped. False for a capture. */
  readonly user: boolean;
  /** starting: the start has no answer yet. ended: the device was told to stop it, and may have done so. */
  readonly state: "starting" | "running" | "ended";
  /** Client session that started it; null when it is not known. */
  readonly session?: string | null;
  /** The stream that this one replaced and that runs again after it. */
  readonly before?: DisplacedStream;
}

const LINKS: readonly StreamInterface[] = ["ethernet", "wifi"];
const records = new Map<string, StreamRecord>();
const lockTails = new Map<StreamKind, Promise<unknown>>();
const keyOf = (stream: StreamKind, link: StreamInterface): string => `${stream} ${link}`;

export function streamRecord(stream: StreamKind, link: StreamInterface): StreamRecord | undefined {
  return records.get(keyOf(stream, link));
}

export function streamRecords(stream: StreamKind): StreamRecord[] {
  return LINKS.flatMap((link) => streamRecord(stream, link) ?? []);
}

export function rememberStream(record: StreamRecord): StreamRecord {
  records.set(keyOf(record.stream, record.interface), record);
  return record;
}

export function forgetUserStream(stream: StreamKind, link: StreamInterface): void {
  records.delete(keyOf(stream, link));
}

/** Runs captures that use the same device stream one after another. */
export async function withStreamLock<T>(stream: StreamKind, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const previous = lockTails.get(stream) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => {
    signal?.throwIfAborted();
    return task();
  });
  const tail = run.catch(() => undefined);
  lockTails.set(stream, tail);
  try {
    return await run;
  } finally {
    if (lockTails.get(stream) === tail) lockTails.delete(stream);
  }
}
