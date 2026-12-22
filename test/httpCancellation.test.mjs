// The cancellation rules of src/mcp/httpCancellation.ts without a server process: which running call a
// `notifications/cancelled` message or a closed connection ends. test/mcpHttpSessions.test.mjs covers the same over HTTP.
import { EventEmitter } from "node:events";
import test from "#test/runner";
import assert from "#test/assert";
import { attachHttpSession, runHttpExchange, trackHttpCall } from "../src/mcp/httpCancellation.js";

function fakeResponse({ writableFinished = false, headersSent = false } = {}) {
  const headers = {};
  return Object.assign(new EventEmitter(), { headers, headersSent, writableFinished, setHeader(name, value) { headers[name] = value; } });
}

const exchange = (sessionId, run, response = fakeResponse()) =>
  runHttpExchange({ headers: sessionId === undefined ? {} : { "mcp-session-id": sessionId } }, response, run);

/** Delivers one client message in an HTTP exchange of its own, as the stateless transport does, and returns the response. */
async function deliver(sessionId, message, response = fakeResponse()) {
  const received = [];
  await exchange(sessionId, async () => {
    const transport = {};
    const server = { async connect(target) { target.onmessage = (incoming) => received.push(incoming); } };
    attachHttpSession(server);
    await server.connect(transport);
    transport.onmessage(message);
  }, response);
  assert.deepEqual(received, [message], "every message still reaches the SDK");
  return response;
}

const cancelled = (requestId) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } });
const aborted = (call) => call.signals.some((signal) => signal.aborted);

test("a cancellation ends only the call with the same session and request id", async () => {
  const [own, otherId, otherSession, textId] = [["s1", 7], ["s1", 8], ["s2", 7], ["s1", "7"]].map(([session, id]) => exchange(session, () => trackHttpCall(id)));
  await deliver("s1", cancelled(7));
  assert.deepEqual([own, otherId, otherSession, textId].map(aborted), [true, false, false, false]);
  assert.match(String(own.signals[1].reason.message), /cancelled/);
  for (const call of [own, otherId, otherSession, textId]) call.release();
});

test("two running calls with the same session and id are both cancelled, and a released call is not", async () => {
  const [first, second, finished] = [1, 2, 3].map(() => exchange("s3", () => trackHttpCall(1)));
  finished.release();
  await deliver("s3", cancelled(1));
  assert.deepEqual([first, second, finished].map(aborted), [true, true, false]);
  first.release();
  second.release();
  const reused = exchange("s3", () => trackHttpCall(1));
  assert.equal(aborted(reused), false, "a later call may use the id again");
  reused.release();
});

test("a cancellation without a session or request id changes nothing", async () => {
  const call = exchange("s4", () => trackHttpCall(1));
  await deliver(undefined, cancelled(1));
  await deliver("", cancelled(1));
  await deliver("s4", { jsonrpc: "2.0", method: "notifications/cancelled" });
  await deliver("s4", { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(aborted(call), false);
  call.release();
});

test("a closed connection ends the call only when the response was not finished", () => {
  for (const [writableFinished, expected] of [[false, true], [true, false]]) {
    const response = fakeResponse({ writableFinished });
    const withSession = exchange("s5", () => trackHttpCall(1), response);
    const withoutSession = exchange(undefined, () => trackHttpCall(1), response);
    response.emit("close");
    assert.deepEqual([aborted(withSession), aborted(withoutSession)], [expected, expected]);
    withSession.release();
    withoutSession.release();
  }
});

test("initialize answers with a new session id unless the headers are already sent", async () => {
  const initialize = { jsonrpc: "2.0", id: 0, method: "initialize", params: {} };
  const ids = [await deliver(undefined, initialize), await deliver("old", initialize)].map((response) => response.headers["Mcp-Session-Id"]);
  assert.ok(ids.every((id) => /^[0-9a-f-]{36}$/.test(id)) && ids[0] !== ids[1], JSON.stringify(ids));
  assert.deepEqual((await deliver(undefined, initialize, fakeResponse({ headersSent: true }))).headers, {});
  assert.deepEqual((await deliver("s6", { jsonrpc: "2.0", id: 1, method: "tools/list" })).headers, {});
});

test("outside an HTTP exchange nothing is tracked and the server is left as it is", () => {
  const connect = async () => {};
  const server = { connect };
  attachHttpSession(server);
  assert.equal(server.connect, connect);
  const call = trackHttpCall(1);
  assert.deepEqual(call.signals, []);
  call.release();
});
