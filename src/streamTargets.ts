import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeDiagnosticEvent } from "./diagnostics.js";
import { stateRootDir } from "./hostPaths.js";
import type { StreamInterface, StreamKind, WifiStreamOptions } from "./streamLink.js";

/** What receives a stream. */
export interface StreamReceiver {
  /** As it was asked for; it can be a host name. */
  readonly target: string;
  /** Address and port, as the device lists them. */
  readonly receiver: string;
  readonly options: WifiStreamOptions;
  /** Started with c64_stream, so it runs until it is stopped. False for a capture and for the stream of another client. */
  readonly user: boolean;
}

/**
 * A stream that this server started. There is one record for a stream on an interface. It is written before the start,
 * and goes only after a confirmed stop, or when the device lists the stream without this receiver.
 */
export interface StreamRecord extends StreamReceiver {
  readonly stream: StreamKind;
  readonly interface: StreamInterface;
  /** starting: the start has no answer yet. ended: the device was told to stop it, and may have done so. */
  readonly state: "starting" | "running" | "ended";
  /** What ran until this start and runs again after it. */
  readonly before?: StreamReceiver;
  /** Address of the device. */
  readonly device?: string;
  /** Left by a server process that ended without cleaning up. */
  readonly orphan?: boolean;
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
  saveCaptures();
  return record;
}

export function forgetUserStream(stream: StreamKind, link: StreamInterface): void {
  if (records.delete(keyOf(stream, link))) saveCaptures();
}

// The records of captures are also kept in a file per process. A stream over Wi-Fi goes on when its server is killed, and the
// device then refuses every other receiver. The file proves to the next server that the stream was one of these.
const SESSION = randomUUID();
const FILE_NAME = /^(\d+)-[0-9a-f-]{36}\.json$/;
const folder = (): string => path.join(stateRootDir(), "streams");
let saved = false;

function saveCaptures(): void {
  const captures = [...records.values()].filter((record) => !record.user);
  if (captures.length === 0 && !saved) return;
  const file = path.join(folder(), `${process.pid}-${SESSION}.json`);
  try {
    if (captures.length === 0) rmSync(file, { force: true });
    else {
      mkdirSync(folder(), { recursive: true });
      writeFileSync(file, JSON.stringify(captures));
    }
    saved = captures.length > 0;
  } catch (error) {
    writeDiagnosticEvent("stream_records_not_saved", { error });
  }
}

function processLives(pid: number, file: string): boolean {
  if (pid === process.pid || statSync(file).mtimeMs < Date.now() - os.uptime() * 1000) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Whether a program on this computer receives on the address, as a process in another container would that shares the files. */
async function portInUse(receiver: string): Promise<boolean> {
  const [host, port] = receiver.split(":");
  const socket = createSocket("udp4");
  try {
    return await new Promise<boolean>((resolve) => {
      socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "EADDRINUSE"));
      socket.bind(Number(port), host, () => resolve(false));
    });
  } finally {
    try { socket.close(); } catch { /* the bind failed */ }
  }
}

/** Takes over the records of captures of this device whose server process ended without cleaning up. */
export async function adoptOrphans(device: string): Promise<void> {
  let names: string[];
  try { names = readdirSync(folder()); } catch { return; }
  for (const name of names) {
    const pid = Number(FILE_NAME.exec(name)?.[1] ?? Number.NaN);
    const file = path.join(folder(), name);
    try {
      if (!Number.isInteger(pid) || name.includes(SESSION) || processLives(pid, file)) continue;
      const left = JSON.parse(readFileSync(file, "utf8")) as StreamRecord[];
      if (left.some((record) => record.device !== device)) continue;
      const used = await Promise.all(left.map((record) => portInUse(record.receiver)));
      if (used.includes(true)) continue;
      rmSync(file, { force: true });
      for (const record of left) if (!streamRecord(record.stream, record.interface)) rememberStream({ ...record, orphan: true });
    } catch (error) {
      writeDiagnosticEvent("stream_records_not_read", { error });
    }
  }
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
