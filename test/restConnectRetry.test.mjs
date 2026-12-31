// Issue #273: a TCP connect to an Ultimate that never completes (the host reused a local port that the device still
// holds in TIME_WAIT) is abandoned after a short connect limit, before any request byte is sent, and made again from
// another local port. A request whose connection was established is never repeated.
import http from "node:http";
import net from "node:net";
import test from "#test/runner";
import assert from "#test/assert";
import { ConnectRetryAgent } from "../src/restConnectAgent.js";
import { createLoggingHttpClient, isTransportFailure } from "../src/loggingHttpClient.js";

// Bun's node:http sends requests through its own fetch and never calls Agent.createConnection, so the connect limit
// only applies under Node, which runs the published server (scripts/cli.js).
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "Bun's node:http does not call Agent.createConnection" : false;

const quietLogger = { info() {}, warn() {}, error() {}, debug() {}, isDebugEnabled: () => false };

/** Local HTTP server that records every request with its body; `stall` holds the response back. */
async function startServer({ stall = false } = {}) {
  const requests = [];
  const held = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body });
      if (stall) held.push(res);
      else res.end(JSON.stringify({ ok: true, errors: [] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = async () => {
    for (const res of held) res.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };
  return { baseURL: `http://127.0.0.1:${server.address().port}`, requests, close };
}

/** connect() whose first `stalls` attempts return a socket that never connects; later attempts connect for real. */
function stallingConnect(stalls) {
  const calls = [];
  const connect = (options) => {
    calls.push({ localPort: options.localPort });
    if (calls.length <= stalls) return new net.Socket();
    const { localPort: _ignored, ...rest } = options;
    return net.connect(rest);
  };
  return { connect, calls };
}

test("a connect that never completes is abandoned after the connect limit and retried; the error names method, path and elapsed time", { skip: skipOnBun, timeout: 10_000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const { connect, calls } = stallingConnect(Infinity);
  const httpAgent = new ConnectRetryAgent({ connect, attemptMs: 100, attempts: 3 });
  t.after(() => httpAgent.destroy());
  const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 5_000, httpAgent }, quietLogger);

  const started = Date.now();
  const error = await client.instance.request({ method: "PUT", url: "/v1/machine:reset" }).then(
    () => assert.fail("the request must fail"),
    (e) => e,
  );
  const elapsed = Date.now() - started;

  assert.equal(calls.length, 3, "three connect attempts in total");
  assert.equal(calls[0].localPort, undefined, "the first attempt lets the system choose the local port");
  for (const call of calls.slice(1)) assert.ok(Number.isInteger(call.localPort) && call.localPort > 1023, `retry binds a local port: ${call.localPort}`);
  assert.ok(elapsed >= 290 && elapsed < 2_000, `gave up after the three connect limits, not the request timeout: ${elapsed} ms`);
  assert.match(error.message, /^PUT \/v1\/machine:reset: /);
  assert.match(error.message, /did not complete/);
  assert.match(error.message, /after \d+ ms\./);
  assert.ok(isTransportFailure(error), "counts as a transport failure, so the device is marked down");
  assert.equal(server.requests.length, 0, "no request reached the server");
});

test("a first connect that stalls and a second that succeeds returns the response; the body is sent once", { skip: skipOnBun, timeout: 10_000 }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const { connect, calls } = stallingConnect(1);
  const httpAgent = new ConnectRetryAgent({ connect, attemptMs: 100, attempts: 3 });
  t.after(() => httpAgent.destroy());
  const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 5_000, httpAgent }, quietLogger);

  const response = await client.instance.request({ method: "POST", url: "/v1/runners:run_prg", data: "payload", headers: { "Content-Type": "application/octet-stream" } });

  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { ok: true, errors: [] });
  assert.equal(calls.length, 2, "one abandoned attempt, one successful attempt");
  assert.ok(Number.isInteger(calls[1].localPort), "the retry binds another local port");
  assert.deepEqual(server.requests, [{ method: "POST", url: "/v1/runners:run_prg", body: "payload" }]);
});

test("a request whose connection was established and then timed out is not repeated", { skip: skipOnBun, timeout: 10_000 }, async (t) => {
  const server = await startServer({ stall: true });
  t.after(() => server.close());
  const { connect, calls } = stallingConnect(0);
  // The response wait (400 ms) is longer than the connect limit (100 ms): a connect timer that is still running after
  // the connect would destroy the established connection and connect again.
  const httpAgent = new ConnectRetryAgent({ connect, attemptMs: 100, attempts: 3 });
  t.after(() => httpAgent.destroy());
  const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 400, httpAgent }, quietLogger);

  const error = await client.instance.request({ method: "PUT", url: "/v1/machine:reset", data: "x" }).then(
    () => assert.fail("the request must time out"),
    (e) => e,
  );

  assert.equal(error.code, "ECONNABORTED", `request timeout, not a connect failure: ${error.message}`);
  assert.doesNotMatch(error.message, /did not complete/);
  assert.equal(calls.length, 1, "one connect only");
  assert.deepEqual(server.requests, [{ method: "PUT", url: "/v1/machine:reset", body: "x" }], "the request was sent once");
});

test("device clients use the connect-retry agent with the keep-alive setting of Node's global agent", { skip: skipOnBun }, () => {
  const client = createLoggingHttpClient({ baseURL: "http://127.0.0.1:9" }, quietLogger);
  const agent = client.instance.defaults.httpAgent;
  assert.ok(agent instanceof ConnectRetryAgent);
  assert.equal(agent.keepAlive, http.globalAgent.keepAlive);
});
