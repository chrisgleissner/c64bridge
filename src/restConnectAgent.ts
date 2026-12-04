import { Agent as HttpAgent, globalAgent, type AgentOptions, type ClientRequestArgs } from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";

/** Time one TCP connect to a device may take before it is abandoned (a connect on a LAN takes milliseconds; Linux resends a lost SYN after 1 s). */
export const CONNECT_ATTEMPT_MS = 2_500;
/** Connect attempts per request, including the first. */
export const CONNECT_ATTEMPTS = 3;

/** Code of the error raised when no connect attempt completed; counted as a transport failure. */
export const CONNECT_TIMEOUT_CODE = "ETIMEDOUT";
/** Name of that error, which tells it apart from other ETIMEDOUT errors. */
export const CONNECT_TIMEOUT_NAME = "ConnectTimeoutError";

export type ConnectRetryOptions = AgentOptions & {
  readonly attemptMs?: number;
  readonly attempts?: number;
  /** Replaces net.connect (tests). */
  readonly connect?: (options: net.NetConnectOpts) => net.Socket;
  /** Local port for a repeated attempt. */
  readonly randomPort?: () => number;
};

/** A random port of Linux's default ephemeral range (32768-60999). */
function randomEphemeralPort(): number {
  return 32_768 + Math.floor(Math.random() * 28_232);
}

/**
 * HTTP agent whose TCP connect has a limit of its own, separate from the request timeout (issue #273).
 *
 * The Ultimate firmware closes every HTTP connection itself, so its lwIP stack keeps each connection in TIME_WAIT. When
 * the host reuses a local port that the device still holds in TIME_WAIT, the device answers the SYN with a bare ACK,
 * the host answers with a RST that the device ignores, and the connect does not complete. A connect that has not
 * completed after `attemptMs` is therefore abandoned and made again, at most `attempts` times in total. A repeated
 * attempt binds a random local port, because the next port the system would choose is often in TIME_WAIT as well.
 *
 * The socket is handed to the request only once it is connected, so no request byte has been sent when an attempt is
 * abandoned, and the retry is safe for every method. Errors other than the connect limit (refused, unreachable, DNS)
 * are passed on at once. A request whose connection was established is never repeated by this agent.
 */
export class ConnectRetryAgent extends HttpAgent {
  private readonly attemptMs: number;
  private readonly attempts: number;
  private readonly connectFn: (options: net.NetConnectOpts) => net.Socket;
  private readonly randomPort: () => number;

  constructor(options: ConnectRetryOptions = {}) {
    const { attemptMs, attempts, connect, randomPort, ...agentOptions } = options;
    super(agentOptions);
    this.attemptMs = attemptMs ?? CONNECT_ATTEMPT_MS;
    this.attempts = Math.max(1, attempts ?? CONNECT_ATTEMPTS);
    this.connectFn = connect ?? net.connect;
    this.randomPort = randomPort ?? randomEphemeralPort;
  }

  override createConnection(options: ClientRequestArgs, callback?: (err: Error | null, stream: Duplex) => void): Duplex | null | undefined {
    const done = callback ?? (() => {});
    const host = options.host ?? options.hostname ?? "localhost";
    const port = Number(options.port) || 80;
    const abandoned: { localPort?: number; ms: number }[] = [];
    let portsInUse = 0;
    const attempt = (): void => {
      const startedAt = Date.now();
      const localPort = abandoned.length > 0 ? this.randomPort() : undefined;
      const socket = this.connectFn({ ...(options as net.NetConnectOpts), host, port, ...(localPort !== undefined ? { localPort } : {}) } as net.NetConnectOpts);
      const settle = () => {
        clearTimeout(timer);
        socket.removeListener("connect", onConnect);
        socket.removeListener("error", onError);
      };
      const onConnect = () => {
        settle();
        done(null, socket);
      };
      const onError = (error: NodeJS.ErrnoException) => {
        settle();
        socket.destroy();
        // The random port is in use on this host: pick another one.
        if (localPort !== undefined && error?.code === "EADDRINUSE" && ++portsInUse < 20) attempt();
        else done(error, socket);
      };
      const timer = setTimeout(() => {
        settle();
        abandoned.push({ localPort: socket.localPort ?? localPort, ms: Date.now() - startedAt });
        socket.destroy();
        if (abandoned.length < this.attempts) {
          attempt();
          return;
        }
        const ports = abandoned.map((entry) => `local port ${entry.localPort ?? "?"}: ${entry.ms} ms`).join(", ");
        const error = Object.assign(
          new Error(`TCP connect to ${host}:${port} did not complete in ${abandoned.length} attempts (${ports})`),
          { code: CONNECT_TIMEOUT_CODE },
        );
        error.name = CONNECT_TIMEOUT_NAME;
        done(error, socket);
      }, this.attemptMs);
      socket.once("connect", onConnect);
      socket.once("error", onError);
    };
    attempt();
    return undefined;
  }
}

let deviceAgent: ConnectRetryAgent | undefined;

/** The shared agent for device REST requests, with the keep-alive and scheduling options of Node's global agent. */
export function deviceHttpAgent(): ConnectRetryAgent {
  deviceAgent ??= new ConnectRetryAgent({ ...(globalAgent as HttpAgent & { options?: AgentOptions }).options });
  return deviceAgent;
}

/** A connect-retry agent without keep-alive, for a request that must use a connection of its own. */
export function freshConnectionAgent(): ConnectRetryAgent {
  return new ConnectRetryAgent({ keepAlive: false });
}
