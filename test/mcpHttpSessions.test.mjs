// Two pre-2026 HTTP clients against one server: cancellation by notification, and one shared backend selection.
import test from "#test/runner";
import assert from "#test/assert";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connect, resultData, resultText, startServer, waitFor } from "./helpers/modernClient.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pre-2026 client that keeps the session id of its initialize response, as the SDK clients do. */
async function openSession(server) {
  const { channel } = await connect(server, { era: "legacy" });
  const post = (body, headers = {}) => channel.send({ jsonrpc: "2.0", ...body }, 30_000, headers);
  const init = await post({ id: "init", method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "session-test", version: "0" } } });
  const headers = { "mcp-session-id": init.sessionId, "mcp-protocol-version": "2025-11-25" };
  return {
    sessionId: init.sessionId,
    call: async (id, name, args, extra = headers) => (await post({ id, method: "tools/call", params: { name, arguments: args } }, extra)).message.result,
    cancel: (requestId, extra = headers) => post({ method: "notifications/cancelled", params: { requestId } }, extra),
    post,
  };
}

const longWait = { op: "wait_for_text", pattern: "NEVERAPPEARS", timeoutMs: 20_000 };
/** Resolves once the running wait has polled the mock device. */
const polling = (server) => {
  const before = server.mock.state.lastRequest;
  return waitFor(() => server.mock.state.lastRequest !== before, { label: "the wait polls the device" });
};

test("[A:TOOL-553b] notifications/cancelled stops a call of the same HTTP session and no later batch command runs", { timeout: 60_000 }, async (t) => {
  const server = await startServer(t, { transport: "http" });
  const session = await openSession(server);
  const startedAt = Date.now();
  const batch = session.call(7, "c64_batch", { commands: [
    { tool: "c64_memory", args: longWait },
    { tool: "c64_memory", args: { op: "write", address: "$3000", bytes: "$AA" } },
  ], stopOnError: false });
  await polling(server);
  assert.equal((await session.cancel(7)).status, 202);
  const result = await batch;
  assert.ok(Date.now() - startedAt < 15_000, "the call ends before its own timeout");
  assert.equal(result.isError, true);
  assert.equal(resultData(result).cancelled, true);
  assert.equal(server.mock.state.lastWrite, null, "the write after the cancellation is not executed");
});

test("the SDK client cancels a call through its AbortSignal", { timeout: 60_000 }, async (t) => {
  const server = await startServer(t, { transport: "http" });
  const client = new Client({ name: "sdk-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  t.after(() => client.close());
  const controller = new AbortController();
  const wait = client.callTool({ name: "c64_memory", arguments: longWait }, undefined, { signal: controller.signal });
  await polling(server);
  controller.abort();
  await assert.rejects(wait);
  await waitFor(async () => {
    const seen = server.mock.state.lastRequest;
    await sleep(1_000);
    return server.mock.state.lastRequest === seen;
  }, { timeoutMs: 10_000, label: "the wait stops polling the device" });
});

test("[A:TOOL-553c] a cancellation does not reach the call of another client with the same request id", { timeout: 60_000 }, async (t) => {
  const server = await startServer(t, { transport: "http" });
  const a = await openSession(server);
  const b = await openSession(server);
  assert.match(a.sessionId, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.sessionId, b.sessionId);
  let settled = false;
  const running = a.call(1, "c64_memory", longWait).finally(() => { settled = true; });
  await polling(server);
  await b.cancel(1);
  await b.cancel(1, {}); // no session id: the notification cannot be assigned to a call
  await a.cancel("1"); // the string "1" is another request id than the number 1
  await sleep(500);
  assert.equal(settled, false);
  await a.cancel(1);
  assert.equal((await running).isError, true);
});

test("[A:TOOL-553c] the HTTP transport stays stateless: no session id and an unknown session id are both served", { timeout: 60_000 }, async (t) => {
  const server = await startServer(t, { transport: "http" });
  const client = await connect(server, { era: "legacy" });
  for (const headers of [{}, { "mcp-session-id": "from-an-earlier-server-process" }]) {
    const reply = await client.request("tools/list", {}, { headers });
    assert.equal(reply.status, 200);
    assert.ok(reply.result.tools.length > 0);
  }
  const list = await client.channel.send({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }, 30_000);
  assert.equal(list.sessionId, null, "only initialize assigns a session id");
});

test("[A:TOOL-556b] a backend switch by a second HTTP session does not retarget the running call of the first", { timeout: 60_000 }, async (t) => {
  const server = await startServer(t, { transport: "http", vice: true });
  const a = await openSession(server);
  const b = await openSession(server);
  assert.notEqual((await a.call(1, "c64_memory", { op: "write", address: "$2000", bytes: "$DEADBEEF" })).isError, true);

  // Session A runs a batch on VICE; session B may not switch until it has finished.
  const batch = a.call(2, "c64_batch", { commands: [
    { tool: "c64_memory", args: { op: "wait_for_text", pattern: "NEVERAPPEARS", timeoutMs: 2_000 } },
    { tool: "c64_memory", args: { op: "copy_memory", source: "$2000", dest: "$3000", length: 4 } },
  ], stopOnError: false });
  await sleep(300);
  const refused = await b.call(2, "c64_select_backend", { op: "select", backend: "c64u" });
  assert.equal(refused.isError, true);
  assert.match(resultText(refused), /c64_batch started .* Wait for its result or cancel it/);
  assert.equal(resultData(await batch).results[1].success, true);
  assert.equal(server.mock.state.lastWrite, null, "nothing is written to the hardware mock");

  // A single wait does not block the switch: it finishes on VICE while new calls use the hardware.
  const wait = a.call(3, "c64_memory", { op: "wait_for_text", pattern: "NEVERAPPEARS", timeoutMs: 1_500 });
  await sleep(300);
  assert.notEqual((await b.call(3, "c64_select_backend", { op: "select", backend: "c64u" })).isError, true);
  await sleep(300);
  const seen = server.mock.state.lastRequest;
  await wait;
  assert.equal(server.mock.state.lastRequest, seen, "the wait of session A does not move to the hardware mock");
  await b.call(4, "c64_memory", { op: "write", address: "$C000", bytes: "$01" });
  assert.equal(server.mock.state.lastWrite.address, 0xc000);
});
