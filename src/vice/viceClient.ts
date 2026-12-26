/*
 * VICE Binary Monitor client with debugger, resource, and display helpers.
 */
import net from "node:net";
import { type CiaRegisterCache, type CiaTimers, ioVisible, readsCiaRegisters, readWithoutCiaMirrors } from "./ciaRead.js";
import { MOST_HISTORY } from "./cpuHistory.js";

type ViceDataChunk = string | Uint8Array<ArrayBufferLike>;

export type ViceMemspace = 0 | 1 | 2 | 3 | 4;

export interface ViceCheckpoint {
  readonly id: number;
  readonly hit: boolean;
  readonly start: number;
  readonly end: number;
  readonly stopOnHit: boolean;
  readonly enabled: boolean;
  readonly temporary: boolean;
  readonly operations: {
    readonly execute: boolean;
    readonly load: boolean;
    readonly store: boolean;
  };
  readonly hitCount: number;
  readonly ignoreCount: number;
  readonly hasCondition: boolean;
  readonly memspace: ViceMemspace;
}

export interface ViceCheckpointCreateOptions {
  readonly start: number;
  readonly end?: number;
  readonly stopOnHit?: boolean;
  readonly enabled?: boolean;
  readonly operations?: {
    readonly execute?: boolean;
    readonly load?: boolean;
    readonly store?: boolean;
  };
  readonly temporary?: boolean;
  readonly memspace?: ViceMemspace;
}

export interface ViceRegisterValue {
  readonly id: number;
  readonly size: number;
  readonly value: number;
}

export interface ViceRegisterMetadata {
  readonly id: number;
  readonly name: string;
  readonly bits: number;
  readonly size: number;
}

/** One executed instruction from the VICE 3.10 CPU history (BM command 0x86). */
export interface ViceCpuHistoryEntry {
  /** Address of the instruction. */
  readonly pc: number;
  readonly a: number;
  readonly x: number;
  readonly y: number;
  readonly sp: number;
  /** Processor status register. */
  readonly flags: number;
  /** Machine cycle count when the instruction started. */
  readonly cycle: bigint;
  /** Opcode and operand bytes; the machine reports three, of which the instruction uses 1 to 3. */
  readonly bytes: readonly number[];
}

const CPU_HISTORY_RESPONSE = 0x86;

/** Register ids by name, when the caller has no register metadata; the ids of the x64sc and x64 machines. */
const DEFAULT_REGISTER_IDS: Readonly<Record<string, number>> = { A: 0, X: 1, Y: 2, PC: 3, SP: 4, FL: 5 };

/**
 * Parses a CPU history response (type 0x86) of VICE 3.10. Layout of the body: item count (u32);
 * then per item a length byte, a register block (u16 count, then per register a size byte, the
 * register id and a u16 value), the cycle count (u64), the instruction length byte (4) and four
 * instruction bytes, the last of which is a placeholder. Items run from the oldest to the newest.
 * `metadata` maps register ids to names; the registers of other machines have other ids.
 */
export function parseCpuHistory(frame: Buffer, metadata?: readonly ViceRegisterMetadata[]): ViceCpuHistoryEntry[] {
  if (frame.length < 16 || frame[6] !== CPU_HISTORY_RESPONSE) {
    throw new Error("Not a VICE CPU history response.");
  }
  const body = frame.subarray(12);
  const count = body.readUInt32LE(0);
  const idOf = (...names: string[]) =>
    metadata?.find((register) => names.includes(register.name.toUpperCase()))?.id ?? DEFAULT_REGISTER_IDS[names[0]!]!;
  // Up to 65,535 items: the registers go through one small array instead of a map and a buffer view for each item.
  const slots = new Uint8Array(256);
  [idOf("A"), idOf("X"), idOf("Y"), idOf("PC"), idOf("SP"), idOf("FL", "SR", "ST")].forEach((id, index) => { slots[id] = index + 1; });
  const values = new Uint16Array(7);
  const entries: ViceCpuHistoryEntry[] = [];
  let offset = 4;
  for (let index = 0; index < count; index += 1) {
    const itemLength = body[offset];
    const end = offset + 1 + (itemLength ?? 0);
    if (itemLength === undefined || end > body.length) {
      throw new Error(`VICE CPU history item ${index} of ${count} is truncated.`);
    }
    const registerCount = body.readUInt16LE(offset + 1);
    let at = offset + 3;
    values.fill(0);
    for (let r = 0; r < registerCount; r += 1) {
      const size = body[at] ?? 0;
      if (size < 3 || at + 1 + size > end) throw new Error(`VICE CPU history item ${index} has a malformed register block.`);
      values[slots[body[at + 1]!]!] = body[at + 2]! | (body[at + 3]! << 8);
      at += 1 + size;
    }
    if (at + 9 > end) throw new Error(`VICE CPU history item ${index} has no cycle count.`);
    const cycle = body.readBigUInt64LE(at);
    const bytes: number[] = [];
    for (let byte = at + 9; byte < Math.min(end, at + 9 + Math.min(body[at + 8]!, 3)); byte += 1) bytes.push(body[byte]!);
    entries.push({ a: values[1]! & 0xff, x: values[2]! & 0xff, y: values[3]! & 0xff, pc: values[4]!, sp: values[5]! & 0xff, flags: values[6]! & 0xff, cycle, bytes });
    offset = end;
  }
  return entries;
}

export interface ViceRegisterWrite {
  readonly id?: number;
  readonly name?: string;
  readonly value: number;
}

export type ViceResourceValue =
  | { readonly type: "int"; readonly value: number }
  | { readonly type: "string"; readonly value: string };

export interface ViceDisplaySnapshot {
  readonly debugWidth: number;
  readonly debugHeight: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly bitsPerPixel: number;
  readonly pixels: Buffer;
}

interface PendingRequest {
  cmd: number;
  /** The command byte that was sent (the expected response type can differ, for example 0x12 answers 0x11). */
  sent?: number;
  resolve: (frame: Buffer) => void;
  reject: (err: unknown) => void;
  onFrame?: (type: number, frame: Buffer) => void;
  /** The command lets the CPU run, so the answer means that it runs. */
  resumes?: boolean;
  timer?: NodeJS.Timeout;
}

interface SendOptions {
  readonly responseType?: number;
  readonly onFrame?: (type: number, frame: Buffer) => void;
  readonly timeoutMs?: number;
  readonly resumes?: boolean;
}

/** How long a TCP connect to the monitor may take before it is abandoned. */
export const VICE_CONNECT_TIMEOUT_MS = 5_000;

/** How long the one-instruction step that replaces an unfinished step may take. */
const STEP_CANCEL_MS = 1_000;

/** Error codes of the binary monitor (data/vice/vice-binary-monitor-spec.md, "Generic Errors"). */
const BM_ERROR_TEXT: Readonly<Record<number, string>> = {
  0x01: "object does not exist",
  0x02: "invalid memspace",
  0x80: "incorrect command length",
  0x81: "invalid parameter value",
  0x82: "unsupported API version",
  0x83: "unknown command type",
  0x8f: "general failure after basic validation",
};

const BM_COMMAND_NAME: Readonly<Record<number, string>> = {
  0x01: "memory get", 0x02: "memory set", 0x11: "checkpoint get", 0x12: "checkpoint set", 0x13: "checkpoint delete",
  0x14: "checkpoint list", 0x15: "checkpoint toggle", 0x22: "condition set", 0x31: "registers get", 0x32: "registers set",
  0x41: "dump", 0x42: "undump", 0x51: "resource get", 0x52: "resource set", 0x71: "advance instructions", 0x72: "keyboard feed",
  0x73: "execute until return", 0x81: "ping", 0x82: "banks available", 0x83: "registers available", 0x84: "display get",
  0x85: "vice info", 0x86: "cpu history", 0x91: "palette get", 0xa2: "joyport set", 0xaa: "exit", 0xb2: "userport set",
  0xbb: "quit", 0xcc: "reset", 0xdd: "autostart",
};

/** "BM error 0x81 (invalid parameter value) in memory get 0x01", for the client of the tool that never saw the frame. */
export function describeMonitorError(code: number, command?: number): string {
  const text = BM_ERROR_TEXT[code];
  const name = command === undefined ? undefined : BM_COMMAND_NAME[command];
  const where = command === undefined ? "" : ` in ${name ? `${name} ` : "command "}0x${command.toString(16).padStart(2, "0")}`;
  return `BM error 0x${code.toString(16)}${text ? ` (${text})` : ""}${where}`;
}

/** Per-request timeout. C64BRIDGE_VICE_REQUEST_TIMEOUT_MS overrides it, for tests of the timeout path. */
export function viceRequestTimeoutMs(cmd: number): number {
  const override = Number(process.env.C64BRIDGE_VICE_REQUEST_TIMEOUT_MS);
  if (Number.isFinite(override) && override > 0) return override;
  return cmd === 0x84 ? 30_000 : 10_000;
}

export interface ViceConnectOptions {
  /** Connect timeout in milliseconds (default 5000). */
  readonly connectTimeoutMs?: number;
  /** Replaces net.connect, for tests that must not depend on the network. */
  readonly socketFactory?: (host: string, port: number) => net.Socket;
}

/** Largest monitor response body accepted from VICE (the largest real response is a 64 KiB memory read or a display buffer). */
export const VICE_MAX_FRAME_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Commands that leave the machine as it is: memory get, checkpoint get and list, registers get, resource get, display get,
 * VICE info, bank and register lists, palette and CPU history.
 */
const READ_ONLY_COMMANDS: ReadonlySet<number> = new Set([0x01, 0x11, 0x14, 0x31, 0x51, 0x82, 0x83, 0x84, 0x85, 0x86, 0x91]);

export class ViceClient {
  private socket!: net.Socket;
  /** Received bytes not yet part of a complete frame, as the chunks that arrived (no re-concatenation per chunk). */
  private chunks: Buffer[] = [];
  private buffered = 0;
  /** The unconsumed bytes as one Buffer (diagnostics and tests; the receive path works on the chunk list). */
  private get buffer(): Buffer { return Buffer.concat(this.chunks, this.buffered); }
  private set buffer(value: Buffer) { this.chunks = value.length > 0 ? [value] : []; this.buffered = value.length; }
  private nextReqId = 1;
  private pending: Map<number, PendingRequest> = new Map();
  private closing = false;
  private onUnsolicitedHandler?: (type: number, frame: Buffer) => void;
  private onCloseHandler?: (error?: Error) => void;
  private cpuRunningState = false;
  private checkpointCreatesBlocked = false;
  /** The bank that shows the chips at $D000-$DFFF, once banksAvailable has reported it. */
  private ioBankId: number | undefined;
  /** The registers of each CIA as read since the CPU stopped, by page. They cannot change before a command that writes or runs. */
  private readonly ciaRegisters: CiaRegisterCache = new Map();
  private ciaTimers: CiaTimers = "together";
  /** Set while a command that executes code is outstanding: what happened after it was sent. */
  private executionWatch: { resumed: boolean; stopped: boolean; wake?: () => void } | null = null;
  /** A step was sent and VICE may not have finished it, because a checkpoint or a JAM stopped the CPU first. */
  private stepArmed = false;
  /** A checkpoint was hit since the last step was sent. */
  private interrupted = false;
  /** The checkpoints that have stopped the CPU since it last ran. */
  private stopHits: number[] = [];
  private stopWake: (() => void) | undefined;
  private awaitedHit: { readonly id: number; hit: boolean } | undefined;
  /** The packets of the batch that is being put together. */
  private batched: { readonly packets: Buffer[]; readonly timeoutMs: number } | null = null;

  /**
   * Makes every later checkpoint create fail locally without reaching VICE. Shutdown uses this
   * before it lists the checkpoints, so none can be created after the listing; creates already
   * sent are processed by VICE before the listing, because commands on one connection are in order.
   */
  blockCheckpointCreates(): void {
    this.checkpointCreatesBlocked = true;
  }

  setUnsolicitedHandler(handler: (type: number, frame: Buffer) => void): void {
    this.onUnsolicitedHandler = handler;
  }

  /** Called once when VICE or the network closes the connection; not called for close(). */
  setCloseHandler(handler: (error?: Error) => void): void {
    this.onCloseHandler = handler;
  }

  /**
   * Whether the CPU is believed to be running because of this connection: true after an
   * exit (0xAA) or a 0x63 resumed event, false after any other command (VICE enters the
   * monitor on every command) or a 0x62 stopped event.
   */
  get cpuRunning(): boolean {
    return this.cpuRunningState;
  }

  /**
   * Whether VICE has the whole of a batch before it executes the first command of it: it runs on this machine, where a
   * write reaches the other process at once.
   */
  get holdsBatch(): boolean {
    return /^(::1$|(::ffff:)?127\.)/.test(this.socket?.remoteAddress ?? "");
  }

  /**
   * Sends the commands that `fn` starts in one write. VICE executes them in order; after an exit it executes the next one
   * at the next stop of the CPU, which is a checkpoint or the start of the next video frame. Each command may take up to
   * `timeoutMs` to be answered, because it waits for the ones before it.
   */
  batch<T>(fn: () => T, timeoutMs: number): T {
    const batched = { packets: [] as Buffer[], timeoutMs };
    this.batched = batched;
    try {
      return fn();
    } finally {
      this.batched = null;
      if (batched.packets.length > 0) this.socket.write(Buffer.concat(batched.packets));
    }
  }

  async connect(port: number, host = "127.0.0.1", options: ViceConnectOptions = {}): Promise<void> {
    const timeoutMs = options.connectTimeoutMs ?? VICE_CONNECT_TIMEOUT_MS;
    this.socket = options.socketFactory ? options.socketFactory(host, port) : net.connect({ host, port });
    this.closing = false;
    this.socket.setNoDelay(true);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // A host that drops the SYN would otherwise block until the OS gives up.
        this.socket.off("connect", onConnect);
        this.socket.off("error", onError);
        this.socket.on("error", () => {}); // destroy() may still emit an error
        this.socket.destroy();
        reject(new Error(`Timed out after ${timeoutMs} ms connecting to the VICE monitor at ${host}:${port}`));
      }, timeoutMs);
      const onConnect = () => {
        clearTimeout(timer);
        this.socket.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        clearTimeout(timer);
        this.socket.off("connect", onConnect);
        reject(error);
      };
      this.socket.once("connect", onConnect);
      this.socket.once("error", onError);
    });
    this.cpuRunningState = true; // VICE enters the monitor on the first command, not on connect
    this.socket.on("data", (chunk: ViceDataChunk) => this.onData(chunk));
    this.socket.on("error", (err) => {
      this.rejectAllPending(err);
    });
    this.socket.on("close", (hadError) => {
      if (this.closing) {
        return;
      }
      this.stopWake?.();
      this.executionWatch?.wake?.(); // a step that was acknowledged must not wait out its time limit when VICE is gone
      const handler = this.onCloseHandler;
      if (handler) {
        try { handler(hadError ? new Error("VICE monitor connection closed due to error") : undefined); } catch {}
      }
      if (this.pending.size === 0) {
        return;
      }
      const reason = hadError ? new Error("VICE monitor connection closed due to error") : new Error("VICE monitor connection closed");
      this.rejectAllPending(reason);
    });
  }

  /** True while the connection is usable: connected, not closed locally and not closed by VICE. */
  get isOpen(): boolean {
    return !!this.socket && !this.closing && !this.socket.destroyed && this.socket.readyState === "open";
  }

  close(): void {
    const reason = new Error("VICE monitor connection closed");
    try {
      this.closing = true;
      this.rejectAllPending(reason);
      this.chunks = [];
      this.buffered = 0;
      this.socket?.removeAllListeners();
      this.socket?.destroy();
    } catch {}
  }

  private rejectAllPending(reason: unknown): void {
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      try {
        pending.reject(reason);
      } catch {}
    }
    this.pending.clear();
  }

  /** The first `count` buffered bytes as one Buffer; the chunk list keeps the rest. */
  private takeBytes(count: number, consume: boolean): Buffer {
    const first = this.chunks[0]!;
    if (first.length >= count) {
      const head = first.subarray(0, count);
      if (consume) {
        if (first.length === count) this.chunks.shift();
        else this.chunks[0] = first.subarray(count);
        this.buffered -= count;
      }
      return head;
    }
    const parts: Buffer[] = [];
    let missing = count;
    let index = 0;
    while (missing > 0) {
      const part = this.chunks[index]!;
      parts.push(missing >= part.length ? part : part.subarray(0, missing));
      missing -= part.length;
      index += 1;
    }
    const joined = Buffer.concat(parts, count);
    if (consume) {
      const rest = this.chunks.slice(index);
      if (missing < 0) rest.unshift(this.chunks[index - 1]!.subarray(this.chunks[index - 1]!.length + missing));
      this.chunks = rest;
      this.buffered -= count;
    }
    return joined;
  }

  /** The peer is untrusted: a frame length above the cap ends the session instead of growing a buffer. */
  private failSession(reason: Error): void {
    this.chunks = [];
    this.buffered = 0;
    this.rejectAllPending(reason);
    this.socket?.destroy();
  }

  private onData(chunk: ViceDataChunk): void {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (data.length === 0) return;
    this.chunks.push(data);
    this.buffered += data.length;
    // Frame: [0]=0x02, [1]=0x02, [2..5]=len, [6]=respType, [7]=err, [8..11]=reqId, [12..]=body
    while (this.buffered >= 12) {
      const header = this.takeBytes(12, false);
      if (header[0] !== 0x02 || header[1] !== 0x02) {
        const all = this.takeBytes(this.buffered, true);
        const idx = all.indexOf(Buffer.from([0x02, 0x02]), 1);
        if (idx !== -1) {
          this.chunks = [all.subarray(idx)];
          this.buffered = all.length - idx;
        } else if (all[all.length - 1] === 0x02) {
          // The second prefix byte may arrive in the next chunk.
          this.chunks = [Buffer.from([0x02])];
          this.buffered = 1;
        }
        continue;
      }

      const bodyLen = header.readUInt32LE(2);
      if (bodyLen > VICE_MAX_FRAME_BODY_BYTES) {
        this.failSession(new Error(`VICE monitor frame of ${bodyLen} bytes exceeds the ${VICE_MAX_FRAME_BODY_BYTES} byte limit`));
        return;
      }
      const total = 12 + bodyLen;
      if (this.buffered < total) return;

      const frame = this.takeBytes(total, true);

      const responseType = frame[6];
      const err = frame[7];
      const reqId = frame.readUInt32LE(8);
      if (reqId === 0xffffffff) {
        if (responseType === 0x62) { this.cpuRunningState = false; this.stopWake?.(); }
        else if (responseType === 0x63) { this.cpuRunningState = true; this.ciaRegisters.clear(); this.stopHits = []; }
        else if (responseType === 0x11 && frame[16] === 1 && frame[21] === 1) this.stopHits.push(frame.readUInt32LE(12));
        if (responseType === 0x11 && this.awaitedHit && frame[16] === 1 && frame.readUInt32LE(12) === this.awaitedHit.id) { this.awaitedHit.hit = true; this.stopWake?.(); }
        const watch = this.executionWatch;
        if ((responseType === 0x11 && frame[16] !== 0) || responseType === 0x61) this.interrupted = true;
        if (watch) {
          // The stop that ends the execution comes after the resume that starts it. A stop before the
          // resume is only the monitor being entered for this command.
          if (responseType === 0x63) watch.resumed = true;
          else if (responseType === 0x62 && watch.resumed) watch.stopped = true;
          watch.wake?.();
        }
        this.onUnsolicitedHandler?.(responseType, frame);
        continue;
      }

      const pending = this.pending.get(reqId);
      if (!pending) {
        continue;
      }

      if (err !== 0x00) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.reject(new Error(describeMonitorError(err, pending.sent)));
        this.pending.delete(reqId);
        continue;
      }

      if (pending.cmd !== responseType) {
        if (pending.onFrame) {
          try {
            pending.onFrame(responseType, frame);
          } catch (error) {
            if (pending.timer) clearTimeout(pending.timer);
            pending.reject(error);
            this.pending.delete(reqId);
          }
          continue;
        }

        pending.reject(new Error(`BM mismatched response: expected 0x${pending.cmd.toString(16)} got 0x${responseType.toString(16)}`));
        this.pending.delete(reqId);
        continue;
      }

      // A running CPU enters the monitor for the command first, which VICE reports as a stop. The resumed event follows the
      // answer and can be late on a busy computer; until then the stop must not count as one of a checkpoint.
      if (pending.resumes) this.cpuRunningState = true;
      pending.resolve(frame);
      if (pending.timer) clearTimeout(pending.timer);
      this.pending.delete(reqId);
    }
  }

  private send(cmd: number, body?: Buffer, options?: SendOptions): Promise<Buffer> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error("VICE monitor socket is not connected"));
    }
    if (this.nextReqId === 0xffffffff) { // Reserved for unsolicited events (see onData above); skip it on wraparound.
      this.nextReqId = 0;
    }
    if (cmd === 0x12 && this.checkpointCreatesBlocked) {
      return Promise.reject(new Error("VICE monitor session is shutting down; no checkpoint can be created"));
    }
    const reqId = this.nextReqId++ >>> 0;
    const payload = body ?? Buffer.alloc(0);
    const header = Buffer.alloc(11);
    header[0] = 0x02; // STX
    header[1] = 0x02; // API v2
    header.writeUInt32LE(payload.length, 2);
    header.writeUInt32LE(reqId, 6);
    header[10] = cmd;
    const packet = Buffer.concat([header, payload]);
    const expectedCmd = options?.responseType ?? cmd;

    const promise = new Promise<Buffer>((resolve, reject) => {
      const pending: PendingRequest = {
        cmd: expectedCmd,
        sent: cmd,
        resolve,
        reject,
        onFrame: options?.onFrame,
        resumes: options?.resumes,
      };
      const timeoutMs = options?.timeoutMs ?? this.batched?.timeoutMs ?? viceRequestTimeoutMs(cmd);
      pending.timer = setTimeout(() => {
        if (!this.pending.delete(reqId)) return;
        reject(new Error(`VICE monitor request 0x${cmd.toString(16)} timed out after ${timeoutMs}ms`));
        this.socket?.destroy();
      }, timeoutMs);
      this.pending.set(reqId, pending);
    });

    this.cpuRunningState = cmd === 0xaa;
    if (!READ_ONLY_COMMANDS.has(cmd)) this.ciaRegisters.clear();
    if (this.batched) this.batched.packets.push(packet);
    else this.socket.write(packet);
    return promise;
  }

  async info(options?: { readonly timeoutMs?: number }): Promise<void> { await this.send(0x85, undefined, options?.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs }); }
  /** VICE version (BM 0x85): the main version bytes as "3.10.0.0" and the SVN revision. */
  async versionInfo(): Promise<{ readonly version: string; readonly svnRevision: number }> {
    const frame = await this.send(0x85);
    const body = frame.subarray(12);
    const mainLength = body[0] ?? 0;
    const main = body.subarray(1, 1 + mainLength);
    const svnLength = body[1 + mainLength] ?? 0;
    const svn = body.subarray(2 + mainLength, 2 + mainLength + svnLength);
    return { version: [...main].join("."), svnRevision: svn.length >= 4 ? svn.readUInt32LE(0) : 0 };
  }

  /** Machine specific bank ids and names (BM 0x82); the ids must not be hard-coded. */
  async banksAvailable(): Promise<Array<{ readonly id: number; readonly name: string }>> {
    const frame = await this.send(0x82);
    const body = frame.subarray(12);
    if (body.length < 2) return [];
    const count = body.readUInt16LE(0);
    const banks: Array<{ id: number; name: string }> = [];
    let offset = 2;
    for (let i = 0; i < count && offset < body.length; i += 1) {
      const itemLength = (body[offset] ?? 0) + 1;
      if (itemLength < 4 || offset + itemLength > body.length) break;
      const id = body.readUInt16LE(offset + 1);
      const nameLength = body[offset + 3] ?? 0;
      banks.push({ id, name: body.toString("utf8", offset + 4, Math.min(offset + 4 + nameLength, offset + itemLength)) });
      offset += itemLength;
    }
    this.ioBankId = banks.find((bank) => bank.name === "io")?.id;
    return banks;
  }

  /**
   * Reads memory of a given bank id (from banksAvailable), for example the RAM under ROM or I/O. The mirrors of the CIA
   * registers are not read (see ciaRead.ts): their content is that of the registers.
   */
  async memGetBank(start: number, end: number, bankId: number, memspace: ViceMemspace = 0): Promise<Buffer> {
    const read = (from: number, to: number) => this.peekBank(from, to, bankId, memspace);
    if (memspace !== 0 || !readsCiaRegisters(start, end, this.ciaTimers)) return read(start, end);
    const showsChips = bankId === 0 ? ioVisible((await read(0x0001, 0x0001))[0] ?? 0) : bankId === this.ioBankId;
    return showsChips ? readWithoutCiaMirrors(read, start, end, this.ciaRegisters, this.ciaTimers, () => this.exitMonitor()) : read(start, end);
  }

  /** Reads of `fn` treat the timers of the CIAs in this way. */
  async withCiaTimers<T>(timers: CiaTimers, fn: () => Promise<T>): Promise<T> {
    const before = this.ciaTimers;
    this.ciaRegisters.clear();
    this.ciaTimers = timers;
    try {
      return await fn();
    } finally {
      this.ciaTimers = before;
      this.ciaRegisters.clear();
    }
  }

  private async peekBank(start: number, end: number, bankId: number, memspace: ViceMemspace): Promise<Buffer> {
    const body = Buffer.alloc(8);
    body[0] = 0; // no side effects
    body.writeUInt16LE(start & 0xffff, 1);
    body.writeUInt16LE(end & 0xffff, 3);
    body[5] = memspace;
    body.writeUInt16LE(bankId & 0xffff, 6);
    const frame = await this.send(0x01, body);
    // ML is 16 bits wide, so VICE reports a full $0000-$FFFF read as 0; the body length is authoritative.
    const declared = frame.readUInt16LE(12);
    const len = Math.min(frame.length - 14, declared === 0 ? 0x10000 : declared);
    return frame.subarray(14, 14 + len);
  }

  /** Saves the emulator state to a snapshot file on the VICE host (BM 0x41). */
  async dumpSnapshot(filename: string, options?: { readonly saveRoms?: boolean; readonly saveDisks?: boolean }): Promise<void> {
    const name = Buffer.from(filename, "utf8");
    if (name.length === 0 || name.length > 255) throw new Error("Snapshot file names must be 1-255 bytes");
    await this.send(0x41, Buffer.concat([Buffer.from([options?.saveRoms ? 1 : 0, options?.saveDisks ? 1 : 0, name.length]), name]));
  }

  /** Restores a snapshot file (BM 0x42); returns the program counter after the restore. */
  async undumpSnapshot(filename: string): Promise<number> {
    const name = Buffer.from(filename, "utf8");
    if (name.length === 0 || name.length > 255) throw new Error("Snapshot file names must be 1-255 bytes");
    const frame = await this.send(0x42, Buffer.concat([Buffer.from([name.length]), name]));
    return frame.length >= 14 ? frame.readUInt16LE(12) : 0;
  }

  async resetSoft(): Promise<void> { await this.reset(0); }
  async resetHard(): Promise<void> { await this.reset(1); }
  async reset(type: 0 | 1 = 0): Promise<void> {
    if (this.stepArmed) await this.exitMonitor(); // an armed step would stop the CPU during the start
    await this.send(0xCC, Buffer.from([type]), { resumes: true });
  }
  /** Reset only the drive CPU of unit 8-11 (BM 0xCC reset types 8-11). */
  async resetDrive(unit: 8 | 9 | 10 | 11): Promise<void> { await this.send(0xCC, Buffer.from([unit])); }
  /**
   * Attach an image and load from it (BM 0xDD Autostart). With run=false VICE
   * uses its autoload mode, which attaches to drive 8 and LOADs without RUN.
   */
  async autostart(filename: string, options: { run: boolean; fileIndex?: number }): Promise<void> {
    const name = Buffer.from(filename, "utf8");
    if (name.length === 0 || name.length > 255) {
      throw new Error("Autostart file names must be 1-255 bytes");
    }
    const body = Buffer.alloc(4 + name.length);
    body[0] = options.run ? 1 : 0;
    body.writeUInt16LE(options.fileIndex ?? 0, 1);
    body[3] = name.length;
    name.copy(body, 4);
    if (this.stepArmed) await this.exitMonitor(); // as in reset
    await this.send(0xDD, body);
  }
  /**
   * Exit the emulator process (BM 0xBB Quit). The socket will be closed by VICE.
   * Consumers should still call close() to dispose any local resources.
   */
  async quit(): Promise<void> { await this.send(0xBB); }
  /**
   * Exit the monitor and resume emulation (BM 0xAA Exit). Not strictly needed for BM requests
   * but useful when the caller wants to ensure the CPU is running afterwards.
   */
  /**
   * Lets the CPU run. A step that a checkpoint interrupted stays armed in VICE: it would stop the CPU as soon as its
   * routine returns, and VICE hangs when no client is connected by then. A step of 0 instructions replaces it and
   * lets the CPU run on without a stop (mon_instructions_step and monitor_check_icount in monitor/monitor.c).
   */
  async exitMonitor(): Promise<void> {
    if (!this.stepArmed) { await this.send(0xAA, undefined, { resumes: true }); return; }
    await this.send(0x71, Buffer.from([0, 0, 0]), { resumes: true });
    this.stepArmed = false;
  }
  /**
   * After `exitMonitor`: waits until something stops the running CPU, for at most `timeoutMs`. Returns the checkpoints that
   * did it (none for a JAM), or undefined when the CPU still runs.
   */
  async stopWithin(timeoutMs: number): Promise<readonly number[] | undefined> {
    if (this.cpuRunningState && this.isOpen) await this.untilWoken(timeoutMs);
    return this.cpuRunningState ? undefined : [...this.stopHits];
  }

  /** Waits until the running CPU passes a checkpoint that does not stop it, or stops, for at most `timeoutMs`. True when it has passed it. */
  async hitWithin(id: number, timeoutMs: number): Promise<boolean> {
    if (this.awaitedHit?.id !== id) this.awaitedHit = { id, hit: false };
    if (!this.awaitedHit.hit && this.cpuRunningState && this.isOpen) await this.untilWoken(timeoutMs);
    return this.awaitedHit.hit;
  }

  private async untilWoken(timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.stopWake = () => { clearTimeout(timer); resolve(); };
    });
    this.stopWake = undefined;
  }

  /** Reads what the CPU sees with the current $01. */
  async memGet(start: number, end: number): Promise<Buffer> {
    return this.memGetBank(start, end, 0);
  }

  /** Writes through the CPU's view (bank 0), or into the given bank id (from banksAvailable). */
  async memSet(start: number, payload: Buffer, bankId = 0, memspace: ViceMemspace = 0): Promise<void> {
    const end = start + payload.length - 1;
    const header = Buffer.alloc(1 + 2 + 2 + 1 + 2);
    header[0] = 1; // sidefx=1 (write)
    header.writeUInt16LE(start & 0xffff, 1);
    header.writeUInt16LE(end & 0xffff, 3);
    header[5] = memspace; // 0 is the computer, 1 to 4 are drives 8 to 11
    header.writeUInt16LE(bankId & 0xffff, 6);
    await this.send(0x02, Buffer.concat([header, payload]));
  }

  async keyboardFeed(text: string): Promise<void> {
    if (!text) throw new Error("keyboardFeed requires non-empty text");
    const bytes = Buffer.from(text, "ascii");
    // The command carries its length in one byte, so longer text goes out as
    // consecutive commands, in order.
    for (let offset = 0; offset < bytes.length; offset += 255) {
      const chunk = bytes.subarray(offset, offset + 255);
      await this.send(0x72, Buffer.concat([Buffer.from([chunk.length]), chunk]));
    }
  }

  /**
   * Feed raw PETSCII bytes to VICE's keyboard buffer, which hands them to the KERNAL buffer as
   * it empties. VICE reads the command's text as a C string, so a 0x00 byte cannot be sent and is
   * dropped (the KERNAL ignores it anyway). Longer input goes out as consecutive commands, in order.
   * Returns the number of bytes fed.
   */
  async keyboardFeedBytes(bytes: Uint8Array | readonly number[]): Promise<number> {
    const data = Buffer.from(Uint8Array.from(bytes).filter((b) => b !== 0));
    for (let offset = 0; offset < data.length; offset += 255) {
      const chunk = data.subarray(offset, offset + 255);
      await this.send(0x72, Buffer.concat([Buffer.from([chunk.length]), chunk]));
    }
    return data.length;
  }

  /** Set the VICE joyport's active-low control byte (BM command 0xA2). */
  async joyportSet(port: 1 | 2, activeLowMask: number): Promise<void> {
    const body = Buffer.alloc(4);
    body.writeUInt16LE(port - 1, 0); // VICE joyports are 0-based (JOYPORT_1 = 0, JOYPORT_2 = 1).
    body.writeUInt16LE(activeLowMask & 0xff, 2);
    await this.send(0xA2, body);
  }

  private writeCheckpointId(body: Buffer, id: number): void {
    if (!Number.isInteger(id) || id < 1 || id > 0xffffffff) {
      throw new RangeError("VICE checkpoint ID must be between 1 and 4294967295");
    }
    body.writeUInt32LE(id, 0);
  }

  async checkpointGet(id: number): Promise<ViceCheckpoint> {
    const body = Buffer.alloc(4);
    this.writeCheckpointId(body, id);
    const frame = await this.send(0x11, body, { responseType: 0x11 });
    return this.parseCheckpoint(frame);
  }

  async checkpointCreate(options: ViceCheckpointCreateOptions): Promise<ViceCheckpoint> {
    const start = options.start & 0xffff;
    const end = (options.end ?? options.start) & 0xffff;
    const stop = options.stopOnHit !== false;
    const enabled = options.enabled !== false;
    const ops = options.operations;
    const hasExplicitOperation = ops && (ops.load !== undefined || ops.store !== undefined || ops.execute !== undefined);
    const mask = hasExplicitOperation
      ? ((ops?.load ? 0x01 : 0) | (ops?.store ? 0x02 : 0) | (ops?.execute ? 0x04 : 0))
      : 0x04;
    if (mask === 0) throw new Error("Specify at least one checkpoint operation: execute, load, or store");
    const temporary = options.temporary === true;
    const memspace = options.memspace ?? 0;
    const hasMemspace = options.memspace !== undefined;
    const body = Buffer.alloc(hasMemspace ? 9 : 8);
    body.writeUInt16LE(start, 0);
    body.writeUInt16LE(end, 2);
    body[4] = stop ? 1 : 0;
    body[5] = enabled ? 1 : 0;
    body[6] = mask;
    body[7] = temporary ? 1 : 0;
    if (hasMemspace) {
      body[8] = memspace & 0xff;
    }
    const frame = await this.send(0x12, body, { responseType: 0x11 });
    return this.parseCheckpoint(frame);
  }

  async checkpointDelete(id: number): Promise<void> {
    const body = Buffer.alloc(4);
    this.writeCheckpointId(body, id);
    await this.send(0x13, body);
  }

  async checkpointToggle(id: number, enabled: boolean): Promise<void> {
    const body = Buffer.alloc(5);
    this.writeCheckpointId(body, id);
    body[4] = enabled ? 1 : 0;
    await this.send(0x15, body);
  }

  async checkpointSetCondition(id: number, expression: string): Promise<void> {
    const expr = Buffer.from(expression ?? "", "utf8");
    if (expr.length > 255) {
      throw new Error("Condition expressions are limited to 255 bytes");
    }
    const body = Buffer.alloc(5 + expr.length);
    this.writeCheckpointId(body, id);
    body[4] = expr.length & 0xff;
    expr.copy(body, 5);
    await this.send(0x22, body);
  }

  async checkpointList(): Promise<ViceCheckpoint[]> {
    const checkpoints: ViceCheckpoint[] = [];
    await this.send(0x14, undefined, {
      responseType: 0x14,
      onFrame: (type, frame) => {
        if (type === 0x11) {
          checkpoints.push(this.parseCheckpoint(frame));
        }
      },
    });
    return checkpoints;
  }

  async registersAvailable(memspace: ViceMemspace = 0): Promise<ViceRegisterMetadata[]> {
    const frame = await this.send(0x83, Buffer.from([memspace & 0xff]), { responseType: 0x83 });
    return this.parseRegisterInfo(frame);
  }

  /**
   * The last `count` executed instructions, oldest first (BM 0x86, VICE 3.10 and later). VICE 3.9
   * answers with "unknown command". The CPU is held in the monitor while the history is read. A larger `count` than
   * VICE can return gives the last {@link MOST_HISTORY} instructions.
   */
  async cpuHistoryGet(count: number, memspace: ViceMemspace = 0, metadata?: readonly ViceRegisterMetadata[]): Promise<ViceCpuHistoryEntry[]> {
    return parseCpuHistory(await this.cpuHistoryFrame(count, memspace), metadata);
  }

  /** The answer to CPU History Get as VICE sends it, for a caller that reads tens of thousands of entries without an object for each. */
  async cpuHistoryFrame(count: number, memspace: ViceMemspace = 0): Promise<Buffer> {
    const body = Buffer.alloc(5);
    body[0] = memspace & 0xff;
    body.writeUInt32LE(Math.min(count, MOST_HISTORY), 1);
    return await this.send(CPU_HISTORY_RESPONSE, body, { responseType: CPU_HISTORY_RESPONSE });
  }

  async registersGet(memspace: ViceMemspace = 0): Promise<ViceRegisterValue[]> {
    const frame = await this.send(0x31, Buffer.from([memspace & 0xff]), { responseType: 0x31 });
    return this.parseRegisterValues(frame);
  }

  async registersSet(
    writes: readonly ViceRegisterWrite[],
    options?: { readonly memspace?: ViceMemspace; readonly metadata?: readonly ViceRegisterMetadata[] },
  ): Promise<ViceRegisterValue[]> {
    if (!writes || writes.length === 0) {
      throw new Error("At least one register write must be provided");
    }
    const memspace = options?.memspace ?? 0;
    const metadata = options?.metadata ?? (await this.registersAvailable(memspace));
    const entries: Buffer[] = [];
    for (const write of writes) {
      const target = this.resolveRegisterTarget(write, metadata);
      if (["LIN", "CYC", "00", "01"].includes(target.name.toUpperCase())) {
        throw new Error(`VICE register ${target.name} is read-only in register writes`);
      }
      const value = write.value & 0xffff;
      const entry = Buffer.alloc(4);
      entry[0] = 3;
      entry[1] = target.id & 0xff;
      entry.writeUInt16LE(value, 2);
      entries.push(entry);
    }
    const header = Buffer.alloc(3);
    header[0] = memspace & 0xff;
    header.writeUInt16LE(entries.length & 0xffff, 1);
    const frame = await this.send(0x32, Buffer.concat([header, ...entries]), { responseType: 0x31 });
    return this.parseRegisterValues(frame);
  }

  /**
   * Sends a command that executes code and, with `waitForStopMs`, waits for the stopped event
   * that ends the execution. VICE acknowledges these commands before the execution happens, so the
   * acknowledgement alone says nothing about where the CPU is. Only a stopped event that follows a
   * resumed event received after the command was sent counts; the state before the command does not.
   * Returns false when no such stop arrived in time. The unfinished step is then replaced by a step
   * of one instruction, which leaves the CPU stopped: VICE would otherwise keep the step armed and
   * enter the monitor whenever the routine returns, and it hangs when no client is connected by then.
   */
  private async executeAndWait(cmd: number, body: Buffer | undefined, waitForStopMs: number | undefined): Promise<boolean> {
    if (waitForStopMs === undefined) {
      await this.send(cmd, body);
      return true;
    }
    const watch: { resumed: boolean; stopped: boolean; wake?: () => void } = { resumed: false, stopped: false };
    this.executionWatch = watch;
    this.interrupted = false;
    try {
      this.stepArmed = true;
      await this.send(cmd, body);
      if (await this.stepStopWithin(watch, waitForStopMs)) {
        this.stepArmed = this.interrupted;
        return true;
      }
      if (this.isOpen) {
        watch.resumed = false;
        await this.send(0x71, Buffer.from([0, 1, 0]));
        this.stepArmed = !await this.stepStopWithin(watch, STEP_CANCEL_MS);
      }
      return false;
    } finally {
      if (this.executionWatch === watch) this.executionWatch = null;
    }
  }

  private stepStopWithin(watch: { stopped: boolean; wake?: () => void }, timeoutMs: number): Promise<boolean> {
    if (watch.stopped) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const finish = (value: boolean) => { clearTimeout(timer); watch.wake = undefined; resolve(value); };
      const timer = setTimeout(() => finish(false), timeoutMs);
      watch.wake = () => { if (watch.stopped) finish(true); else if (!this.isOpen) finish(false); };
    });
  }

  async stepInstructions(count = 1, options?: { readonly stepOver?: boolean; readonly waitForStopMs?: number }): Promise<boolean> {
    const body = Buffer.alloc(3);
    body[0] = options?.stepOver ? 1 : 0;
    if (!Number.isInteger(count) || count < 1 || count > 0xffff) {
      throw new RangeError("VICE step count must be between 1 and 65535");
    }
    body.writeUInt16LE(count, 1);
    return this.executeAndWait(0x71, body, options?.waitForStopMs);
  }

  async stepReturn(options?: { readonly waitForStopMs?: number }): Promise<boolean> {
    return this.executeAndWait(0x73, undefined, options?.waitForStopMs);
  }

  async displayGet(options?: { readonly alternateCanvas?: boolean; readonly format?: number }): Promise<ViceDisplaySnapshot> {
    const alt = options?.alternateCanvas ? 1 : 0;
    const format = options?.format ?? 0;
    const frame = await this.send(0x84, Buffer.from([alt & 0xff, format & 0xff]), { responseType: 0x84 });
    return this.parseDisplay(frame);
  }

  async resourceGet(name: string): Promise<ViceResourceValue> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error("Resource name must not be empty");
    }
    const nameBytes = Buffer.from(trimmed, "utf8");
    if (nameBytes.length === 0 || nameBytes.length > 255) {
      throw new Error("Resource names must be 1-255 bytes");
    }
    const body = Buffer.concat([Buffer.from([nameBytes.length & 0xff]), nameBytes]);
    const frame = await this.send(0x51, body, { responseType: 0x51 });
    return this.parseResource(frame);
  }

  async resourceSet(name: string, value: string | number): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error("Resource name must not be empty");
    }
    const nameBytes = Buffer.from(trimmed, "utf8");
    if (nameBytes.length === 0 || nameBytes.length > 255) {
      throw new Error("Resource names must be 1-255 bytes");
    }

    let body: Buffer;
    if (typeof value === "number") {
      if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
        throw new Error(`Resource '${trimmed}': ${value} is not a 32-bit integer`);
      }
      const header = Buffer.from([1, nameBytes.length & 0xff]);
      const intPayload = Buffer.alloc(4);
      intPayload.writeInt32LE(value | 0, 0);
      body = Buffer.concat([header, nameBytes, Buffer.from([4]), intPayload]);
    } else {
      const valueBytes = Buffer.from(value, "utf8");
      if (valueBytes.length > 255) {
        throw new Error("String resource values are limited to 255 bytes");
      }
      const header = Buffer.from([0, nameBytes.length & 0xff]);
      body = Buffer.concat([header, nameBytes, Buffer.from([valueBytes.length & 0xff]), valueBytes]);
    }

    await this.send(0x52, body);
  }

  /** Decodes a 0x11 checkpoint info frame, including unsolicited ones sent when a checkpoint is hit. */
  decodeCheckpoint(frame: Buffer): ViceCheckpoint {
    return this.parseCheckpoint(frame);
  }

  /** Decodes a 0x31 register frame, including the unsolicited one that VICE sends when the CPU stops. */
  decodeRegisters(frame: Buffer): ViceRegisterValue[] {
    return this.parseRegisterValues(frame);
  }

  private parseCheckpoint(frame: Buffer): ViceCheckpoint {
    const body = frame.subarray(12);
    if (body.length < 23) {
      throw new Error("Checkpoint response too short");
    }
    const id = body.readUInt32LE(0);
    const hit = body[4] === 1;
    const start = body.readUInt16LE(5);
    const end = body.readUInt16LE(7);
    const stopOnHit = body[9] === 1;
    const enabled = body[10] === 1;
    const mask = body[11] ?? 0;
    const temporary = body[12] === 1;
    const hitCount = body.readUInt32LE(13);
    const ignoreCount = body.readUInt32LE(17);
    const hasCondition = body[21] === 1;
    const memspace = (body[22] ?? 0) & 0xff;
    return {
      id,
      hit,
      start,
      end,
      stopOnHit,
      enabled,
      temporary,
      operations: {
        load: (mask & 0x01) !== 0,
        store: (mask & 0x02) !== 0,
        execute: (mask & 0x04) !== 0,
      },
      hitCount,
      ignoreCount,
      hasCondition,
      memspace: memspace as ViceMemspace,
    } satisfies ViceCheckpoint;
  }

  private parseRegisterValues(frame: Buffer): ViceRegisterValue[] {
    const body = frame.subarray(12);
    if (body.length < 2) return [];
    const count = body.readUInt16LE(0);
    const values: ViceRegisterValue[] = [];
    let offset = 2;
    for (let i = 0; i < count && offset < body.length; i += 1) {
      const entrySize = body[offset] ?? 0;
      const entryLength = entrySize + 1;
      if (entryLength < 3 || offset + entryLength > body.length) {
        break;
      }
      const id = body[offset + 1] ?? 0;
      const valueBytes = Math.max(0, entryLength - 2);
      let value = 0;
      if (valueBytes >= 2) {
        value = body.readUInt16LE(offset + 2);
      } else if (valueBytes === 1) {
        value = body[offset + 2] ?? 0;
      }
      values.push({ id, size: Math.max(1, valueBytes), value });
      offset += entryLength;
    }
    return values;
  }

  private parseRegisterInfo(frame: Buffer): ViceRegisterMetadata[] {
    const body = frame.subarray(12);
    if (body.length < 2) return [];
    const count = body.readUInt16LE(0);
    const info: ViceRegisterMetadata[] = [];
    let offset = 2;
    for (let i = 0; i < count && offset < body.length; i += 1) {
      const entrySize = body[offset] ?? 0;
      const entryLength = entrySize + 1;
      if (entryLength < 4 || offset + entryLength > body.length) {
        break;
      }
      const id = body[offset + 1] ?? 0;
      const bits = body[offset + 2] ?? 0;
      const nameLen = body[offset + 3] ?? 0;
      const nameStart = offset + 4;
      const nameEnd = Math.min(nameStart + nameLen, offset + entryLength);
      const name = body.toString("utf8", nameStart, nameEnd);
      const size = Math.max(1, Math.ceil(Math.min(bits || 8, 16) / 8));
      info.push({ id, name, bits, size });
      offset += entryLength;
    }
    return info;
  }

  private parseDisplay(frame: Buffer): ViceDisplaySnapshot {
    const body = frame.subarray(12);
    if (body.length < 17) {
      throw new Error("Display response too short");
    }
    const infoLength = body.readUInt32LE(0);
    if (body.length < 4 + infoLength) {
      throw new Error("Display response length mismatch");
    }
    const debugWidth = body.readUInt16LE(4);
    const debugHeight = body.readUInt16LE(6);
    const offsetX = body.readUInt16LE(8);
    const offsetY = body.readUInt16LE(10);
    const innerWidth = body.readUInt16LE(12);
    const innerHeight = body.readUInt16LE(14);
    const bitsPerPixel = body[16] ?? 8;
    // FL counts only the DW..BP fields; the 4-byte BL field sits between them and the pixels.
    const pixelLengthOffset = 4 + infoLength;
    if (body.length < pixelLengthOffset + 4) {
      throw new Error("Display response length mismatch");
    }
    const pixelLength = body.readUInt32LE(pixelLengthOffset);
    const pixelStart = pixelLengthOffset + 4;
    const received = body.length - pixelStart;
    // VICE 3.11 sends all BL bytes. VICE 3.9/3.10 size the body as 4 + FL + BL, omitting the last 4; zero-fill only that gap.
    if (received < pixelLength - 4) {
      throw new Error("Display pixel buffer truncated");
    }
    const pixels = Buffer.alloc(pixelLength);
    body.copy(pixels, 0, pixelStart, pixelStart + Math.min(received, pixelLength));
    return {
      debugWidth,
      debugHeight,
      offsetX,
      offsetY,
      innerWidth,
      innerHeight,
      bitsPerPixel,
      pixels,
    } satisfies ViceDisplaySnapshot;
  }

  private parseResource(frame: Buffer): ViceResourceValue {
    const body = frame.subarray(12);
    if (body.length < 2) {
      throw new Error("Resource response too short");
    }
    const type = body[0] ?? 0;
    const length = body[1] ?? 0;
    if (type === 0) {
      const value = body.subarray(2, 2 + length).toString("utf8");
      return { type: "string", value };
    }
    if (type === 1) {
      if (length < 1 || length > 4) {
        throw new Error("Unsupported integer resource width");
      }
      const temp = Buffer.alloc(4);
      body.subarray(2, 2 + length).copy(temp, 0);
      return { type: "int", value: temp.readInt32LE(0) };
    }
    throw new Error(`Unsupported resource type 0x${type.toString(16)}`);
  }

  private resolveRegisterTarget(
    write: ViceRegisterWrite,
    metadata: readonly ViceRegisterMetadata[],
  ): ViceRegisterMetadata {
    if (write.id !== undefined) {
      const entry = metadata.find((meta) => meta.id === write.id);
      if (!entry) {
        throw new Error(`Unknown register id ${write.id}`);
      }
      return entry;
    }
    if (write.name) {
      const entry = metadata.find((meta) => meta.name.toLowerCase() === write.name!.toLowerCase());
      if (!entry) {
        throw new Error(`Unknown register name ${write.name}`);
      }
      return entry;
    }
    throw new Error("Register write requires id or name");
  }
}
