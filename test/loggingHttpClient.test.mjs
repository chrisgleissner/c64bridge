import test from "#test/runner";
import assert from "#test/assert";
import { createLoggingHttpClient } from "../src/loggingHttpClient.js";

function createMockLogger() {
  const logs = { info: [], warn: [], error: [], debug: [] };
  return {
    logs,
    info(...args) { logs.info.push(args); },
    warn(...args) { logs.warn.push(args); },
    error(...args) { logs.error.push(args); },
    debug(...args) { logs.debug.push(args); },
    isDebugEnabled() { return false; },
  };
}

function createDebugLogger() {
  const logs = { info: [], warn: [], error: [], debug: [] };
  return {
    logs,
    info(...args) { logs.info.push(args); },
    warn(...args) { logs.warn.push(args); },
    error(...args) { logs.error.push(args); },
    debug(...args) { logs.debug.push(args); },
    isDebugEnabled() { return true; },
  };
}

test("createLoggingHttpClient creates client with interceptors", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  assert.ok(client);
  assert.ok(client.instance);
  assert.ok(client.instance.interceptors);
});

test("request interceptor captures metadata", async () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost:8080" }, logger);
  
  // Mock a response handler
  client.instance.interceptors.response.use(
    (response) => {
      const config = response.config;
      assert.ok(config.__c64Meta);
      assert.equal(config.__c64Meta.method, "GET");
      assert.ok(config.__c64Meta.startedAt > 0);
      return response;
    },
    (error) => Promise.reject(error)
  );
  
  // Simulate a request being processed
  const requestConfig = {
    method: "get",
    url: "/test",
    headers: { "Content-Type": "application/json" },
    params: { q: "test" },
    data: { key: "value" },
  };
  
  const interceptedRequest = client.instance.interceptors.request.handlers[0].fulfilled(requestConfig);
  assert.ok(interceptedRequest.__c64Meta);
  assert.equal(interceptedRequest.__c64Meta.method, "GET");
  assert.equal(interceptedRequest.__c64Meta.path, "/test");
  assert.ok(interceptedRequest.__c64Meta.startedAt);
});

test("response interceptor logs success without debug", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const requestConfig = {
    method: "post",
    url: "/api/test",
    __c64Meta: {
      startedAt: Date.now() - 50,
      method: "POST",
      path: "/api/test",
    },
  };
  
  const response = {
    status: 200,
    data: { result: "ok" },
    config: requestConfig,
    headers: { "content-type": "application/json" },
  };
  
  client.instance.interceptors.response.handlers[0].fulfilled(response);
  
  assert.equal(logger.logs.info.length, 1);
  const logMsg = logger.logs.info[0][0];
  assert.ok(logMsg.includes("POST"));
  assert.ok(logMsg.includes("/api/test"));
  assert.ok(logMsg.includes("status=200"));
  assert.equal(logger.logs.debug.length, 0);
});

test("response interceptor logs with debug enabled", () => {
  const logger = createDebugLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const requestConfig = {
    method: "get",
    url: "/data",
    __c64Meta: {
      startedAt: Date.now() - 30,
      method: "GET",
      path: "/data",
      headers: { accept: "application/json" },
      params: { id: "123" },
      body: null,
    },
  };
  
  const response = {
    status: 200,
    data: { items: [1, 2, 3] },
    config: requestConfig,
    headers: { "content-type": "application/json" },
  };
  
  client.instance.interceptors.response.handlers[0].fulfilled(response);
  
  assert.equal(logger.logs.info.length, 1);
  assert.ok(logger.logs.debug.length >= 2);
  const debugLogs = logger.logs.debug.map(d => d[0]);
  assert.ok(debugLogs.some(log => log.includes("request")));
  assert.ok(debugLogs.some(log => log.includes("response")));
});

test("HARD01-024 the request interceptor redacts X-Password (case-insensitively) before it ever reaches metadata/logs", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);

  const requestConfig = {
    method: "put",
    url: "/v1/machine:reset",
    headers: { "X-Password": "super-secret", Accept: "application/json" },
  };

  const intercepted = client.instance.interceptors.request.handlers[0].fulfilled(requestConfig);
  assert.equal(intercepted.__c64Meta.headers["X-Password"], "***");
  assert.equal(intercepted.__c64Meta.headers.Accept, "application/json");
  assert.equal(JSON.stringify(intercepted.__c64Meta).includes("super-secret"), false);
});

test("HARD01-024 debug response/error logging never emits the raw X-Password value", () => {
  const logger = createDebugLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);

  // Route through the real request interceptor first, exactly as axios
  // would, so __c64Meta.headers reflects genuine redacted production state
  // rather than a hand-crafted (and therefore unrealistic) test double.
  const requestConfig = client.instance.interceptors.request.handlers[0].fulfilled({
    method: "get",
    url: "/v1/info",
    headers: { "x-password": "super-secret" },
  });

  const response = {
    status: 200,
    data: { ok: true, errors: [] },
    config: requestConfig,
    headers: { "x-password": "super-secret", "content-type": "application/json" },
  };

  client.instance.interceptors.response.handlers[0].fulfilled(response);

  const allDebugLogs = logger.logs.debug.map((entry) => JSON.stringify(entry));
  assert.ok(allDebugLogs.every((entry) => !entry.includes("super-secret")));
  const responseLog = logger.logs.debug.find((entry) => entry[0].includes("response"));
  assert.equal(responseLog[1].headers["x-password"], "***");
});

test("response interceptor handles missing metadata", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const response = {
    status: 201,
    data: "created",
    config: {
      method: "put",
      url: "/resource",
    },
    headers: {},
  };
  
  client.instance.interceptors.response.handlers[0].fulfilled(response);
  
  assert.equal(logger.logs.info.length, 1);
  const logMsg = logger.logs.info[0][0];
  assert.ok(logMsg.includes("PUT"));
  assert.ok(logMsg.includes("/resource"));
  assert.ok(logMsg.includes("status=201"));
});

test("error interceptor logs error without response", async () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const error = {
    message: "Network Error",
    config: {
      method: "get",
      url: "/fail",
      __c64Meta: {
        startedAt: Date.now() - 100,
        method: "GET",
        path: "/fail",
      },
    },
  };
  
  await assert.rejects(
    async () => client.instance.interceptors.response.handlers[0].rejected(error)
  );
  
  assert.equal(logger.logs.warn.length, 1);
  const logMsg = logger.logs.warn[0][0];
  assert.ok(logMsg.includes("GET"));
  assert.ok(logMsg.includes("/fail"));
  assert.ok(logMsg.includes("status=ERR"));
});

test("error interceptor logs error with response", async () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const error = {
    message: "Bad Request",
    response: {
      status: 400,
      data: { error: "Invalid input" },
      headers: {},
    },
    config: {
      method: "post",
      url: "/submit",
      __c64Meta: {
        startedAt: Date.now() - 50,
        method: "POST",
        path: "/submit",
      },
    },
  };
  
  await assert.rejects(
    async () => client.instance.interceptors.response.handlers[0].rejected(error)
  );
  
  assert.equal(logger.logs.warn.length, 1);
  const logMsg = logger.logs.warn[0][0];
  assert.ok(logMsg.includes("POST"));
  assert.ok(logMsg.includes("/submit"));
  assert.ok(logMsg.includes("status=400"));
});

test("error interceptor handles error without config", async () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const error = {
    message: "Connection refused",
    config: undefined,
  };
  
  await assert.rejects(
    async () => client.instance.interceptors.response.handlers[0].rejected(error)
  );
  
  assert.equal(logger.logs.error.length, 1);
  const logMsg = logger.logs.error[0][0];
  assert.ok(logMsg.includes("UNKNOWN"));
  assert.ok(logMsg.includes("status=ERR"));
});

test("error interceptor logs with debug enabled", async () => {
  const logger = createDebugLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  
  const error = {
    message: "Forbidden",
    response: {
      status: 403,
      data: { message: "Access denied" },
      headers: { "x-error": "forbidden" },
    },
    config: {
      method: "delete",
      url: "/protected",
      __c64Meta: {
        startedAt: Date.now() - 25,
        method: "DELETE",
        path: "/protected",
        headers: { authorization: "Bearer token" },
        params: null,
        body: null,
      },
    },
  };
  
  await assert.rejects(
    async () => client.instance.interceptors.response.handlers[0].rejected(error)
  );
  
  assert.equal(logger.logs.warn.length, 1);
  assert.ok(logger.logs.debug.length >= 2);
  const debugLogs = logger.logs.debug.map(d => d[0]);
  assert.ok(debugLogs.some(log => log.includes("request")));
  assert.ok(debugLogs.some(log => log.includes("error")));
});

test("resolvePath handles missing url and baseURL", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({}, logger);
  
  const response = {
    status: 200,
    data: "ok",
    config: {
      method: "get",
    },
    headers: {},
  };
  
  client.instance.interceptors.response.handlers[0].fulfilled(response);
  
  assert.equal(logger.logs.info.length, 1);
  const logMsg = logger.logs.info[0][0];
  assert.ok(logMsg.includes("UNKNOWN"));
});

test("resolvePath prefers url over baseURL", () => {
  const logger = createMockLogger();
  const client = createLoggingHttpClient({ baseURL: "http://base" }, logger);
  
  const response = {
    status: 200,
    data: "ok",
    config: {
      method: "get",
      url: "/specific",
      baseURL: "http://base",
    },
    headers: {},
  };
  
  client.instance.interceptors.response.handlers[0].fulfilled(response);
  
  assert.equal(logger.logs.info.length, 1);
  const logMsg = logger.logs.info[0][0];
  assert.ok(logMsg.includes("/specific"));
  assert.ok(!logMsg.includes("http://base") || logMsg.includes("/specific"));
});

test("an unresponsive device fails queued requests fast instead of one timeout each", async () => {
  const http = await import("node:http");
  const { RequestQueue, DeviceUnreachableError } = await import("../src/loggingHttpClient.js");
  const timeout = 1_000;
  const sockets = new Set();
  let received = 0;
  const server = http.createServer(() => { received += 1; /* never answer */ });
  server.on("connection", (socket) => { sockets.add(socket); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = createLoggingHttpClient({ baseURL, timeout }, createMockLogger(), new RequestQueue());
    const startedAt = Date.now();
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => client.instance.request({ url: "/v1/version", method: "GET" })));
    const elapsed = Date.now() - startedAt;
    assert.equal(results.every((result) => result.status === "rejected"), true);
    assert.equal(received, 1, "only the first request may be sent to the unresponsive device");
    assert.ok(results.slice(1).every((result) => result.reason instanceof DeviceUnreachableError), "later requests fail with the device unreachable error");
    assert.match(String(results[1].reason.message), /unreachable/i);
    // One timeout each would take four; the rest is room for a busy computer.
    assert.ok(elapsed < 3 * timeout, `4 requests took ${elapsed} ms, expected about one timeout of ${timeout} ms`);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("HTTP error statuses do not mark the device down", async () => {
  const http = await import("node:http");
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  let received = 0;
  const server = http.createServer((_req, res) => { received += 1; res.writeHead(500); res.end("{}"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = createLoggingHttpClient({ baseURL, timeout: 400 }, createMockLogger(), new RequestQueue());
    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(() => client.instance.request({ url: "/x", method: "GET" }), (error) => error.response?.status === 500);
    }
    assert.equal(received, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the device is probed again after the back-off period", async () => {
  const { RequestQueue, DEVICE_DOWN_BACKOFF_MS } = await import("../src/loggingHttpClient.js");
  const queue = new RequestQueue();
  queue.markDown("http://x", 20);
  assert.throws(() => queue.assertUp(), /unreachable/i);
  await new Promise((resolve) => setTimeout(resolve, 40));
  queue.assertUp();
  assert.ok(DEVICE_DOWN_BACKOFF_MS >= 1_000 && DEVICE_DOWN_BACKOFF_MS <= 5_000);
});

test("device requests bypass HTTP proxies", () => {
  const client = createLoggingHttpClient({ baseURL: "http://127.0.0.1" }, createMockLogger());
  assert.equal(client.instance.defaults.proxy, false);
});

test("HARD03-006 a wildcard item name does not leak the value of a configuration write", () => {
  const logger = createDebugLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  const secret = "hunter2-wildcard";

  // "Network P?ssword" is a firmware wildcard for "Network Password" and does not match the credential pattern.
  const requestConfig = client.instance.interceptors.request.handlers[0].fulfilled({
    method: "put",
    url: "/v1/configs/Network%20settings/Network%20P%3Fssword",
    params: { value: secret },
  });
  client.instance.interceptors.response.handlers[0].fulfilled({
    status: 200, data: { errors: [] }, config: requestConfig, headers: {},
  });
  const batchConfig = client.instance.interceptors.request.handlers[0].fulfilled({
    method: "post",
    url: "/v1/configs",
    data: { "Network settings": { "Network P?ssword": secret } },
  });
  client.instance.interceptors.response.handlers[0].fulfilled({
    status: 200, data: { errors: [] }, config: batchConfig, headers: {},
  });

  const everything = JSON.stringify([logger.logs.info, logger.logs.debug]);
  assert.equal(everything.includes(secret), false);
  assert.ok(everything.includes("Network%20P%3Fssword"), "item names stay visible");
  assert.ok(everything.includes("Network P?ssword"), "item names stay visible in batch bodies");
});

test("HARD03-006 a value in the query string of a configuration write is not logged", () => {
  const logger = createDebugLogger();
  const client = createLoggingHttpClient({ baseURL: "http://localhost" }, logger);
  const requestConfig = client.instance.interceptors.request.handlers[0].fulfilled({
    method: "put",
    url: "/v1/configs/Audio%20Mixer/Vol%20UltiSid%201?value=hunter3",
  });
  client.instance.interceptors.response.handlers[0].fulfilled({
    status: 200, data: { errors: [] }, config: requestConfig, headers: {},
  });
  assert.equal(JSON.stringify([logger.logs.info, logger.logs.debug]).includes("hunter3"), false);
});

/**
 * Issue #269. A raw TCP server whose behaviour is chosen per connection, in arrival order:
 * "silent" reads the request and never answers, "stall" sends the headers and part of the body and
 * then stops, "ok" answers in full and closes (as the Ultimate firmware does, `Connection: close`).
 */
async function startScriptedServer(script) {
  const net = await import("node:net");
  const sockets = new Set();
  const requests = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    const behaviour = script[Math.min(requests.length, script.length - 1)];
    let buffered = "";
    socket.on("data", (chunk) => {
      buffered += chunk.toString("latin1");
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) return;
      requests.push(buffered.slice(0, buffered.indexOf("\r\n")));
      buffered = "";
      if (behaviour === "stall") socket.write("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 4\r\n\r\n\x01\x02");
      if (behaviour === "ok") socket.end("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 4\r\nConnection: close\r\n\r\n\x01\x02\x03\x04");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseURL: `http://127.0.0.1:${server.address().port}`,
    requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const READMEM = { url: "/v1/machine:readmem?address=0000&length=4", method: "GET", responseType: "arraybuffer" };

test("#269 a response body that stops arriving fails after the idle timeout, not the total deadline", async () => {
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  const server = await startScriptedServer(["stall"]);
  try {
    const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 300 }, createMockLogger(), new RequestQueue(), { totalDeadlineMs: 1_500 });
    const startedAt = Date.now();
    await assert.rejects(
      () => client.instance.request({ url: "/v1/version", method: "GET" }),
      (error) => error.code === "ECONNABORTED" && !/total deadline/.test(error.message),
    );
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1_000, `the stalled body was waited on for ${elapsed} ms; the idle timeout is 300 ms`);
  } finally {
    await server.close();
  }
});

test("#269 a memory read that gets no response is sent once more on a new connection", async () => {
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  const server = await startScriptedServer(["silent", "ok"]);
  try {
    const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 300 }, createMockLogger(), new RequestQueue(), { totalDeadlineMs: 1_500 });
    const startedAt = Date.now();
    const response = await client.instance.request(READMEM);
    assert.deepEqual([...new Uint8Array(response.data)], [1, 2, 3, 4]);
    assert.equal(server.requests.length, 2, "one retry on a second connection");
    assert.ok(Date.now() - startedAt < 1_000);
  } finally {
    await server.close();
  }
});

test("#269 a memory read whose body stalls is sent once more on a new connection", async () => {
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  const server = await startScriptedServer(["stall", "ok"]);
  try {
    const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 300 }, createMockLogger(), new RequestQueue(), { totalDeadlineMs: 1_500 });
    const startedAt = Date.now();
    const response = await client.instance.request(READMEM);
    assert.deepEqual([...new Uint8Array(response.data)], [1, 2, 3, 4]);
    assert.equal(server.requests.length, 2, "one retry on a second connection");
    assert.ok(Date.now() - startedAt < 1_000);
  } finally {
    await server.close();
  }
});

test("#269 a memory read is retried only once", async () => {
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  const server = await startScriptedServer(["silent"]);
  try {
    const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 300 }, createMockLogger(), new RequestQueue(), { totalDeadlineMs: 1_500 });
    const startedAt = Date.now();
    await assert.rejects(() => client.instance.request(READMEM), (error) => error.code === "ECONNABORTED" && !/total deadline/.test(error.message));
    assert.equal(server.requests.length, 2);
    assert.ok(Date.now() - startedAt < 1_200);
  } finally {
    await server.close();
  }
});

test("#269 a request that changes the machine is not retried after a timeout", async () => {
  const { RequestQueue } = await import("../src/loggingHttpClient.js");
  const server = await startScriptedServer(["silent", "ok"]);
  try {
    const client = createLoggingHttpClient({ baseURL: server.baseURL, timeout: 300 }, createMockLogger(), new RequestQueue(), { totalDeadlineMs: 1_500 });
    await assert.rejects(() => client.instance.request({ url: "/v1/machine:writemem?address=C000&data=01", method: "PUT" }), (error) => error.code === "ECONNABORTED");
    await assert.rejects(() => client.instance.request({ url: "/v1/machine:reset", method: "PUT" }), (error) => error.code === "ECONNABORTED" || error.name === "DeviceUnreachableError");
    assert.equal(server.requests.length, 1, "the write is sent once; the reset is refused while the device is marked down");
  } finally {
    await server.close();
  }
});
