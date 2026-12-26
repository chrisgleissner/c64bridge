import type { StreamInterface, StreamKind, WifiStreamOptions } from "./streamLink.js";

export type UserStreamKind = StreamKind;

/** A stream that the user started with c64_stream start. */
export interface UserStream {
  readonly stream: StreamKind;
  readonly interface: StreamInterface;
  readonly target: string;
  /** The receiver as the device lists it; the target can be a host name. */
  readonly receiver: string;
  readonly options: WifiStreamOptions;
}

const userStreams = new Map<string, UserStream>();
const lockTails = new Map<UserStreamKind, Promise<unknown>>();
const keyOf = (stream: StreamKind, link: StreamInterface): string => `${stream} ${link}`;

export function rememberUserStream(entry: UserStream): void {
  userStreams.set(keyOf(entry.stream, entry.interface), entry);
}

/** Forgets the remembered stream once the user stopped it. */
export function forgetUserStream(stream: StreamKind, link: StreamInterface): void {
  userStreams.delete(keyOf(stream, link));
}

export function userStream(stream: StreamKind, link: StreamInterface): UserStream | undefined {
  return userStreams.get(keyOf(stream, link));
}

/** Runs captures that use the same device stream one after another. */
export async function withStreamLock<T>(stream: UserStreamKind, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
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
