// Knowledge HIL runner: TCP connect retry of the REST client (scripts/hil/knowledge/device.mjs retryingConnector).
// The Ultimate firmware closes each HTTP connection itself and keeps it in TIME_WAIT; a new connect from a local port that
// is still in TIME_WAIT there does not complete (C64U 1.2.1, 2026-12-04: 5 of 5 such connects failed after 10 s, 10 of 10
// passed with the reconnect). No device is contacted: the sockets are fakes or a local HTTP server.
import test from "#test/runner";
import assert from "#test/assert";
import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";
import { restClient, retryingConnector } from "../scripts/hil/knowledge/device.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only (undici dispatcher, tsx module loading)" : false;

/** A socket whose connect never completes (a SYN answered only by the device's TIME_WAIT ACK). */
function hangingSocket(localPort) {
  const s = new EventEmitter();
  s.localPort = localPort;
  s.destroyed = false;
  s.destroy = () => { s.destroyed = true; };
  s.setNoDelay = () => {};
  s.setKeepAlive = () => {};
  return s;
}
function connectingSocket(localPort) {
  const s = hangingSocket(localPort);
  setImmediate(() => s.emit("connect"));
  return s;
}
const connectWith = (connector) => new Promise((resolve) => connector({ hostname: "device", port: "80" }, (err, socket) => resolve({ err, socket })));

test("a connect that does not complete is abandoned and made again from a new local port", async () => {
  const make = [() => hangingSocket(40730), () => connectingSocket(40744)];
  const opened = [], sockets = [], retries = [];
  const connector = retryingConnector({ attemptMs: 20, connect: (o) => { opened.push(o); sockets.push(make[sockets.length]()); return sockets.at(-1); }, onRetry: (a) => retries.push(a) });
  const { err, socket } = await connectWith(connector);
  assert.equal(err, null);
  assert.equal(socket, sockets[1]);
  assert.equal(sockets[0].destroyed, true, "the abandoned socket is closed");
  assert.deepEqual(opened.map((o) => [o.host, o.port]), [["device", 80], ["device", 80]]);
  assert.equal(opened[0].localPort, undefined, "the first attempt takes the port Linux chooses");
  assert.ok(opened[1].localPort >= 32768 && opened[1].localPort <= 60999, `the new attempt binds a random port, not the next one (${opened[1].localPort})`);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].localPort, 40730);
});

test("after the last attempt the connect fails with the local ports and times of every attempt", async () => {
  let n = 0;
  const connector = retryingConnector({ attemptMs: 10, attempts: 3, connect: () => hangingSocket(50000 + 2 * n++) });
  const { err, socket } = await connectWith(connector);
  assert.equal(socket, undefined);
  assert.equal(err.code, "UND_ERR_CONNECT_TIMEOUT");
  assert.match(err.message, /local port 50000: \d+ ms, local port 50002: \d+ ms, local port 50004: \d+ ms/);
});

test("a new attempt whose random port is in use here binds another one", async () => {
  const ports = [];
  let n = 0;
  const connector = retryingConnector({
    attemptMs: 20,
    randomPort: () => 40000 + 2 * ports.length,
    connect: (o) => {
      ports.push(o.localPort);
      n++;
      if (n === 1) return hangingSocket(33636);
      if (n === 2) { const s = hangingSocket(o.localPort); setImmediate(() => s.emit("error", Object.assign(new Error("in use"), { code: "EADDRINUSE" }))); return s; }
      return connectingSocket(o.localPort);
    },
  });
  const { err, socket } = await connectWith(connector);
  assert.equal(err, null);
  assert.equal(socket.localPort, 40004);
  assert.deepEqual(ports, [undefined, 40002, 40004]);
});

test("a connect error is passed on at once: the device answered, so the connect is not repeated", async () => {
  let n = 0;
  // The attempt timeout must not race the error: with 10 ms, a stall of the event loop of 10 ms or more between the
  // connect and the error (a loaded CI host) let the timer fire first, and the connect was repeated.
  const connector = retryingConnector({
    attemptMs: 60_000,
    connect: () => { n++; const s = hangingSocket(1); setImmediate(() => s.emit("error", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))); return s; },
  });
  const { err } = await connectWith(connector);
  assert.equal(err.code, "ECONNREFUSED");
  assert.equal(n, 1);
});

test("Node's fetch sends the request over the reconnected socket", { skip: skipOnBun }, async () => {
  const server = http.createServer((req, res) => { res.setHeader("Connection", "close"); res.end(`ok ${req.url}`); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fetch("data:,");
    const Agent = globalThis[Symbol.for("undici.globalDispatcher.1")].constructor;
    let n = 0;
    const retries = [];
    const agent = new Agent({ connect: retryingConnector({ attemptMs: 50, connect: (o) => (n++ === 0 ? hangingSocket(1234) : net.connect(o)), onRetry: (a) => retries.push(a) }) });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/info`, { dispatcher: agent });
    assert.equal(await res.text(), "ok /v1/info");
    assert.equal(retries.length, 1);
    await agent.close();
  } finally { server.close(); }
});

test("the REST client sends every request through the dispatcher with the connect retry", { skip: skipOnBun }, async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => { seen.push(init.dispatcher); return new Response("{}", { headers: { "content-type": "application/json" } }); };
  try {
    const rest = restClient("fake-device");
    await rest("GET", "/v1/info");
    await rest("PUT", "/v1/machine:reset");
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 2);
  for (const d of seen) assert.equal(typeof d?.dispatch, "function");
  assert.equal(seen[0], seen[1], "one dispatcher for all requests");
});

test("jiffy-turbo: a REST read delayed by a reconnect does not falsify the jiffy rate", async () => {
  // Virtual clock: sleep and every read advance it; the device reads its memory at the end of a read. The first read
  // of the jiffy clock waits 2.5 s for a reconnect first. The case must still measure 60 jiffies per second.
  const { default: c } = await import("../scripts/hil/knowledge/cases/jiffy-turbo.mjs");
  const { performance } = await import("node:perf_hooks");
  let now = 0, reads = 0;
  const realNow = performance.now;
  performance.now = () => now;
  const checks = [];
  const speedOf = { " 1": 1, "64": 64 };
  let speed = 1;
  const ctx = {
    target: "c64u", hw: true, info: { product: "C64 Ultimate" },
    sleep: async (ms) => { now += ms; },
    configSet: async (cat, item, v) => { if (item === "CPU Speed") speed = speedOf[v]; },
    runPrg: async () => {},
    readmem: async (addr, len) => {
      reads++;
      now += reads === 1 ? 2515 : 15;
      const b = Buffer.alloc(len);
      if (addr === 0xa0) { const j = Math.floor((now * 60) / 1000); b[0] = (j >> 16) & 255; b[1] = (j >> 8) & 255; b[2] = j & 255; }
      else b.writeUInt32LE(Math.floor(now * 110 * speed) >>> 0, 0);
      return b;
    },
    observe() {}, expect() {}, notApplicable() {},
    check: (k, ok, detail) => checks.push({ k, ok, detail }),
  };
  try { await c.run(ctx); } finally { performance.now = realNow; }
  const bad = checks.filter((x) => !x.ok);
  assert.deepEqual(bad, [], JSON.stringify(bad));
  assert.ok(checks.length >= 7);
});
