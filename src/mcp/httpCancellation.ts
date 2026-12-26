/**
 * Cancellation for pre-2026 clients on the stateless HTTP transport. Every POST gets its own Server, so the
 * SDK cannot connect a `notifications/cancelled` POST with the POST that runs the call. This module does:
 * `initialize` answers with an `Mcp-Session-Id`, and running calls are kept by session and request id.
 *
 * The session id only tells clients apart, because their request ids overlap. The server stores nothing per
 * session, accepts requests without an id or with an id from an earlier server process, and never answers 404
 * for one, so a client that ignores the header works as before; it cancels by closing the connection.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Server } from "@modelcontextprotocol/server";

type RequestId = string | number;

interface HttpExchange {
  readonly response: ServerResponse;
  readonly sessionId?: string;
  /** Aborted when the client closes the connection before the response finished. */
  readonly disconnect: AbortSignal;
}

const exchanges = new AsyncLocalStorage<HttpExchange>();
const runningCalls = new Map<string, Set<AbortController>>();

function callKey(sessionId: string, requestId: RequestId): string {
  return JSON.stringify([sessionId, requestId]);
}

/** Handles one HTTP request with its connection and session known to the calls it runs. */
export function runHttpExchange<T>(request: IncomingMessage, response: ServerResponse, handler: () => T): T {
  // The SDK's legacy stateless path does not always propagate the client's disconnect to the tool
  // (a call kept polling for up to its own timeout), so this server aborts a signal of its own.
  const disconnect = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) disconnect.abort();
  });
  const header = request.headers["mcp-session-id"];
  const sessionId = typeof header === "string" && header !== "" ? header : undefined;
  return exchanges.run({ response, sessionId, disconnect: disconnect.signal }, handler);
}

/** Watches the messages of a pre-2026 Server instance; does nothing on stdio, where the SDK cancels by itself. */
export function attachHttpSession(server: Server): void {
  const exchange = exchanges.getStore();
  if (!exchange) return;
  const connect = server.connect.bind(server);
  server.connect = async (transport) => {
    await connect(transport);
    const deliver = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if ("method" in message) {
        // Runs before the transport returns the response, so the header is still open.
        if (message.method === "initialize" && !exchange.response.headersSent) exchange.response.setHeader("Mcp-Session-Id", randomUUID());
        if (message.method === "notifications/cancelled" && exchange.sessionId !== undefined) {
          const requestId = (message.params as { requestId?: RequestId } | undefined)?.requestId;
          if (requestId !== undefined) cancelCalls(exchange.sessionId, requestId);
        }
      }
      deliver?.(message, extra);
    };
  };
}

/** The MCP session of the running call: "" on stdio, which has one client, and null for an HTTP client that names none. */
export function currentMcpSession(): string | null {
  const exchange = exchanges.getStore();
  return exchange ? exchange.sessionId ?? null : "";
}

function cancelCalls(sessionId: string, requestId: RequestId): void {
  for (const controller of runningCalls.get(callKey(sessionId, requestId)) ?? []) {
    controller.abort(new DOMException("The client cancelled the request.", "AbortError"));
  }
}

/**
 * Signals that end the running HTTP call: its connection closed, or its session cancelled `requestId`.
 * Call `release` when the call is over.
 */
export function trackHttpCall(requestId: RequestId | undefined): { signals: AbortSignal[]; release(): void } {
  const exchange = exchanges.getStore();
  if (!exchange) return { signals: [], release() {} };
  if (exchange.sessionId === undefined || requestId === undefined) return { signals: [exchange.disconnect], release() {} };
  const key = callKey(exchange.sessionId, requestId);
  const controller = new AbortController();
  const calls = runningCalls.get(key) ?? new Set();
  runningCalls.set(key, calls.add(controller));
  return {
    signals: [exchange.disconnect, controller.signal],
    release() {
      calls.delete(controller);
      if (calls.size === 0 && runningCalls.get(key) === calls) runningCalls.delete(key);
    },
  };
}
