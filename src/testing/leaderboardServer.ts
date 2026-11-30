import net from "node:net";
import os from "node:os";

/**
 * Host-side leaderboard and matchmaking server for tests of programs that reach the host through
 * UCI TCP sockets (data/ultimate/networking.md). The protocol is line based ASCII so that a 6502
 * program can build and parse it: one request line ends with LF (a preceding CR is dropped), and
 * the server answers with one line. State is kept in memory for the lifetime of the server.
 *
 *   SCORE <name> <score>   ->  OK <rank> <count>      rank 1 is the highest score
 *   TOP <n>                ->  TOP <k> <name> <score> ... (k = min(n, 10, entries))
 *   MATCH <name>           ->  WAIT <ticket> | PAIR <opponent> <ticket>
 *   anything else          ->  ERR <reason>
 *
 * `name` is 1 to 16 characters of A-Z a-z 0-9 _ -. `score` is a decimal number up to 4294967295.
 * The first MATCH of a name waits; a repeated MATCH of that name, or the MATCH of a second name,
 * pairs the two players under one ticket number.
 */

export const MAX_LINE_BYTES = 128;
export const MAX_CONNECTIONS = 16;
export const MAX_LOG_ENTRIES = 1000;
export const MAX_SCORES = 1000;
export const TOP_LIMIT = 10;
/** Players that may hold a match pairing; further pairings get ERR FULL. */
export const MAX_PAIRED_PLAYERS = 256;
export const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
/** Bytes of replies that may wait unread in a socket's write buffer before the client is dropped. */
export const DEFAULT_MAX_WRITE_BUFFER = 4096;

export interface LeaderboardLogEntry {
  /** 1-based position in the request log. */
  seq: number;
  /** Milliseconds since the server started, from the injected clock. */
  atMs: number;
  /** Remote address and port of the client. */
  peer: string;
  /** Request line without its terminator (at most MAX_LINE_BYTES characters). */
  request: string;
  response: string;
}

export interface LeaderboardServerOptions {
  /** TCP port; 0 (default) takes an ephemeral port. */
  port?: number;
  /** "loopback" (default, 127.0.0.1) or an IPv4 address that belongs to a network interface of this host. */
  bind?: string;
  /** Clock in milliseconds; defaults to Date.now. Log timestamps are relative to the server start. */
  now?: () => number;
  /** A connection without data for this long is closed (default 10 s). */
  idleTimeoutMs?: number;
  /** A client whose unread replies exceed this many bytes is disconnected (default 4096). */
  maxWriteBuffer?: number;
}

export interface LeaderboardServer {
  readonly host: string;
  readonly port: number;
  /** Copy of the request log; `truncated` is set when requests beyond MAX_LOG_ENTRIES were not recorded. */
  log(): { requests: LeaderboardLogEntry[]; truncated: boolean };
  close(): Promise<void>;
}

export class LeaderboardBindError extends Error {}

const NAME = /^[A-Za-z0-9_-]{1,16}$/;
const NUMBER = /^[0-9]{1,10}$/;

export interface LeaderboardState {
  scores: { name: string; score: number; order: number }[];
  waiting: string | undefined;
  pairs: Map<string, { opponent: string; ticket: number }>;
  nextTicket: number;
}

export function newLeaderboardState(): LeaderboardState {
  return { scores: [], waiting: undefined, pairs: new Map(), nextTicket: 1 };
}

/** Returns the address to listen on, or throws LeaderboardBindError for anything that is not loopback or a local IPv4 address. */
export function resolveBindAddress(bind: string | undefined, interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string {
  if (bind === undefined || bind === "loopback") return "127.0.0.1";
  if (!net.isIPv4(bind)) throw new LeaderboardBindError(`bind must be "loopback" or an IPv4 address of this host, not ${JSON.stringify(bind)}.`);
  if (bind === "0.0.0.0") throw new LeaderboardBindError("bind 0.0.0.0 is refused: name the one interface address the device can reach.");
  const local = Object.values(interfaces).some((list) => list?.some((info) => info.family === "IPv4" && info.address === bind));
  if (!local) throw new LeaderboardBindError(`bind ${bind} is not an address of a network interface of this host.`);
  return bind;
}

/** Highest score first; equal scores keep their arrival order. */
function ranked(state: LeaderboardState) {
  return [...state.scores].sort((a, b) => b.score - a.score || a.order - b.order);
}

export function handleLeaderboardRequest(state: LeaderboardState, line: string): string {
  const parts = line.split(" ");
  const verb = parts[0];
  if (verb === "SCORE" && parts.length === 3) {
    const [, name, score] = parts as [string, string, string];
    if (!NAME.test(name) || !NUMBER.test(score) || Number(score) > 0xffffffff) return "ERR BAD ARGUMENT";
    if (state.scores.length >= MAX_SCORES) return "ERR FULL";
    const order = state.scores.length;
    state.scores.push({ name, score: Number(score), order });
    const rank = ranked(state).findIndex((entry) => entry.order === order) + 1;
    return `OK ${rank} ${state.scores.length}`;
  }
  if (verb === "TOP" && parts.length === 2) {
    if (!/^[0-9]{1,3}$/.test(parts[1]!)) return "ERR BAD ARGUMENT";
    const top = ranked(state).slice(0, Math.min(Number(parts[1]), TOP_LIMIT));
    return ["TOP", String(top.length), ...top.flatMap((entry) => [entry.name, String(entry.score)])].join(" ");
  }
  if (verb === "MATCH" && parts.length === 2) {
    const name = parts[1]!;
    if (!NAME.test(name)) return "ERR BAD ARGUMENT";
    const paired = state.pairs.get(name);
    if (paired) return `PAIR ${paired.opponent} ${paired.ticket}`;
    if (state.waiting === undefined || state.waiting === name) {
      if (state.waiting === undefined && state.pairs.size >= MAX_PAIRED_PLAYERS) return "ERR FULL";
      state.waiting = name;
      return `WAIT ${state.nextTicket}`;
    }
    if (state.pairs.size >= MAX_PAIRED_PLAYERS) return "ERR FULL";
    const ticket = state.nextTicket++;
    const opponent = state.waiting;
    state.pairs.set(name, { opponent, ticket });
    state.pairs.set(opponent, { opponent: name, ticket });
    state.waiting = undefined;
    return `PAIR ${opponent} ${ticket}`;
  }
  return verb === "SCORE" || verb === "TOP" || verb === "MATCH" ? "ERR BAD ARGUMENT" : "ERR UNKNOWN";
}

/** The subset of net.Socket that the connection handler uses. */
export interface LeaderboardSocket {
  readonly remoteAddress?: string | undefined;
  readonly remotePort?: number | undefined;
  readonly writableLength: number;
  setEncoding(encoding: "latin1"): unknown;
  setTimeout(ms: number, callback: () => void): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  on(event: "error", listener: () => void): unknown;
  write(text: string): unknown;
  end(): unknown;
  destroy(): unknown;
}

export interface ConnectionContext {
  state: LeaderboardState;
  record: (peer: string, request: string, response: string) => void;
  idleTimeoutMs: number;
  maxWriteBuffer: number;
}

/** Serves one client: line framing, request log, idle timeout and a bound on unread replies. */
export function serveConnection(socket: LeaderboardSocket, context: ConnectionContext): void {
  const peer = `${socket.remoteAddress ?? "?"}:${socket.remotePort ?? 0}`;
  let pending = "";
  socket.setEncoding("latin1");
  socket.setTimeout(context.idleTimeoutMs, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  const answer = (request: string, response: string): boolean => {
    context.record(peer, request, response);
    socket.write(`${response}\n`);
    if (socket.writableLength > context.maxWriteBuffer) {
      socket.destroy();
      return false;
    }
    return true;
  };
  socket.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end).replace(/\r$/, "");
      pending = pending.slice(end + 1);
      const ok = line.length > MAX_LINE_BYTES
        ? answer(line.slice(0, MAX_LINE_BYTES), "ERR TOO LONG")
        : answer(line, handleLeaderboardRequest(context.state, line));
      if (!ok) return;
    }
    // A CR at the end may be followed by its LF in the next segment: it is not part of the line.
    if (pending.replace(/\r$/, "").length > MAX_LINE_BYTES) {
      answer(pending.slice(0, MAX_LINE_BYTES), "ERR TOO LONG");
      socket.end();
      pending = "";
    }
  });
}

export async function startLeaderboardServer(options: LeaderboardServerOptions = {}): Promise<LeaderboardServer> {
  const host = resolveBindAddress(options.bind);
  const now = options.now ?? Date.now;
  const state = newLeaderboardState();
  const requests: LeaderboardLogEntry[] = [];
  let truncated = false;
  const sockets = new Set<net.Socket>();
  const startedAt = now();

  const record = (peer: string, request: string, response: string) => {
    if (requests.length >= MAX_LOG_ENTRIES) {
      truncated = true;
      return;
    }
    requests.push({ seq: requests.length + 1, atMs: now() - startedAt, peer, request, response });
  };

  const context: ConnectionContext = {
    state,
    record,
    idleTimeoutMs: options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
    maxWriteBuffer: options.maxWriteBuffer ?? DEFAULT_MAX_WRITE_BUFFER,
  };
  const server = net.createServer((socket) => {
    if (sockets.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    serveConnection(socket, context);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: options.port ?? 0, host }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as net.AddressInfo;
  return {
    host,
    port: address.port,
    log: () => ({ requests: requests.map((entry) => ({ ...entry })), truncated }),
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
