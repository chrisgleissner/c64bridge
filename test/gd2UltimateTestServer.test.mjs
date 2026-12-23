// Roadmap F5 part 2 (C18): UCI test server for run_scenario and the UCI fixture program.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  handleLeaderboardRequest,
  LeaderboardBindError,
  MAX_LINE_BYTES,
  MAX_LOG_ENTRIES,
  MAX_PAIRED_PLAYERS,
  newLeaderboardState,
  resolveBindAddress,
  serveConnection,
  startLeaderboardServer,
} from "../src/testing/leaderboardServer.js";
import { toolHelp } from "../src/tools/toolHelp.js";
import { publishedInputSchema } from "../src/tools/types.js";
import { runUciFixture } from "./helpers/uciDeviceSim.mjs";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Connects, sends `text`, and resolves with `lines` reply lines. */
function exchange(port, text, lines = 1, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host }, () => socket.write(text));
    let received = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => {
      received += chunk;
      if (received.split("\n").length - 1 >= lines) {
        socket.destroy();
        resolve(received.split("\n").slice(0, lines));
      }
    });
    socket.on("error", reject);
  });
}

function refused(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.on("connect", () => { socket.destroy(); resolve(false); });
    socket.on("error", () => resolve(true));
  });
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// ------------------------------------------------------------------------------- protocol

test("leaderboard protocol: SCORE ranks by score, TOP lists the best first, ties keep arrival order", () => {
  const state = newLeaderboardState();
  assert.equal(handleLeaderboardRequest(state, "SCORE ANN 500"), "OK 1 1");
  assert.equal(handleLeaderboardRequest(state, "SCORE BOB 900"), "OK 1 2");
  assert.equal(handleLeaderboardRequest(state, "SCORE CY 500"), "OK 3 3");
  assert.equal(handleLeaderboardRequest(state, "TOP 2"), "TOP 2 BOB 900 ANN 500");
  assert.equal(handleLeaderboardRequest(state, "TOP 0"), "TOP 0");
});

test("leaderboard protocol: MATCH waits for a second player, then both get the same ticket", () => {
  const state = newLeaderboardState();
  assert.equal(handleLeaderboardRequest(state, "MATCH ANN"), "WAIT 1");
  assert.equal(handleLeaderboardRequest(state, "MATCH ANN"), "WAIT 1", "a repeated request does not pair a player with itself");
  assert.equal(handleLeaderboardRequest(state, "MATCH BOB"), "PAIR ANN 1");
  assert.equal(handleLeaderboardRequest(state, "MATCH ANN"), "PAIR BOB 1");
  assert.equal(handleLeaderboardRequest(state, "MATCH CY"), "WAIT 2");
});

test("leaderboard protocol: malformed requests get an ERR line and change nothing", () => {
  const state = newLeaderboardState();
  for (const bad of ["SCORE", "SCORE A", "SCORE A 1 2", "SCORE A -1", "SCORE A 4294967296", "SCORE bad/name 1", "SCORE 12345678901234567 1", "TOP x", "MATCH", "HELLO"]) {
    assert.match(handleLeaderboardRequest(state, bad), /^ERR (BAD ARGUMENT|UNKNOWN)$/, bad);
  }
  assert.equal(handleLeaderboardRequest(state, "TOP 10"), "TOP 0");
});

// ------------------------------------------------------------------------------- server

test("server answers over TCP, logs every request with the injected clock, and stops listening on close", async () => {
  let tick = 1000;
  const server = await startLeaderboardServer({ now: () => (tick += 10) });
  assert.equal(server.host, "127.0.0.1");
  assert.deepEqual(await exchange(server.port, "SCORE ANN 700\r\n"), ["OK 1 1"]);
  assert.deepEqual(await exchange(server.port, "TOP 5\nBOGUS\n", 2), ["TOP 1 ANN 700", "ERR UNKNOWN"]);
  const { requests, truncated } = server.log();
  assert.equal(truncated, false);
  assert.deepEqual(requests.map(({ seq, atMs, request, response }) => ({ seq, atMs, request, response })), [
    { seq: 1, atMs: 10, request: "SCORE ANN 700", response: "OK 1 1" },
    { seq: 2, atMs: 20, request: "TOP 5", response: "TOP 1 ANN 700" },
    { seq: 3, atMs: 30, request: "BOGUS", response: "ERR UNKNOWN" },
  ]);
  assert.match(requests[0].peer, /^127\.0\.0\.1:\d+$/);
  await server.close();
  assert.equal(await refused(server.port), true);
});

test("server reassembles a request that arrives in pieces and rejects a line over the size limit", async () => {
  const server = await startLeaderboardServer();
  const reply = await new Promise((resolve) => {
    const socket = net.connect({ port: server.port, host: "127.0.0.1" }, () => {
      socket.write("SCORE A");
      socket.write("NN 12");
      socket.write("\n");
    });
    socket.setEncoding("latin1");
    socket.once("data", (text) => { socket.destroy(); resolve(text); });
  });
  assert.equal(reply, "OK 1 1\n");
  assert.deepEqual(await exchange(server.port, `${"X".repeat(MAX_LINE_BYTES + 1)}\n`), ["ERR TOO LONG"]);
  await server.close();
});

test("the request log stops at its limit and reports truncation", async () => {
  const server = await startLeaderboardServer();
  const socket = net.connect({ port: server.port, host: "127.0.0.1" });
  await new Promise((resolve) => socket.once("connect", resolve));
  const done = new Promise((resolve) => {
    let lines = 0;
    socket.setEncoding("latin1");
    socket.on("data", (text) => { lines += text.split("\n").length - 1; if (lines >= MAX_LOG_ENTRIES + 3) resolve(); });
  });
  socket.write("TOP 1\n".repeat(MAX_LOG_ENTRIES + 3));
  await done;
  socket.destroy();
  const { requests, truncated } = server.log();
  assert.equal(requests.length, MAX_LOG_ENTRIES);
  assert.equal(truncated, true);
  await server.close();
});

test("bind defaults to loopback and refuses wildcard, non-local and non-IPv4 addresses", () => {
  const interfaces = { eth0: [{ family: "IPv4", address: "192.168.1.50", internal: false }, { family: "IPv6", address: "fe80::1", internal: false }] };
  assert.equal(resolveBindAddress(undefined, interfaces), "127.0.0.1");
  assert.equal(resolveBindAddress("loopback", interfaces), "127.0.0.1");
  assert.equal(resolveBindAddress("192.168.1.50", interfaces), "192.168.1.50");
  for (const bad of ["0.0.0.0", "192.168.1.51", "::", "fe80::1", "localhost", ""]) {
    assert.throws(() => resolveBindAddress(bad, interfaces), LeaderboardBindError, bad);
  }
  assert.throws(() => resolveBindAddress("0.0.0.0", interfaces), /0\.0\.0\.0 is refused/);
});

// ------------------------------------------------------------------------------- connection handling (fake sockets)

function fakeSocket({ writableLength = 0 } = {}) {
  const listeners = {};
  const socket = {
    remoteAddress: "192.0.2.7", remotePort: 4000, writableLength, written: [], destroyed: false, ended: false, timeout: undefined,
    setEncoding() {},
    setTimeout(ms, callback) { socket.timeout = { ms, callback }; },
    on(event, listener) { listeners[event] = listener; },
    write(text) { socket.written.push(text); },
    end() { socket.ended = true; },
    destroy() { socket.destroyed = true; },
    emit(event, value) { listeners[event]?.(value); },
  };
  return socket;
}

function connect(options = {}) {
  const log = [];
  const context = { state: newLeaderboardState(), record: (peer, request, response) => log.push({ peer, request, response }), idleTimeoutMs: options.idleTimeoutMs ?? 10_000, maxWriteBuffer: options.maxWriteBuffer ?? 4096 };
  const socket = fakeSocket(options);
  serveConnection(socket, context);
  return { socket, log, context };
}

test("a connection that stays silent is closed after the idle timeout, which tests can set", () => {
  const { socket } = connect({ idleTimeoutMs: 250 });
  assert.equal(socket.timeout.ms, 250);
  assert.equal(socket.destroyed, false);
  socket.timeout.callback();
  assert.equal(socket.destroyed, true);
  assert.equal(DEFAULT_IDLE_TIMEOUT_MS, 10_000);
});

test("a client that does not read its replies is disconnected once they exceed the write buffer limit", () => {
  const { socket, log } = connect({ writableLength: 5000, maxWriteBuffer: 4096 });
  socket.emit("data", "TOP 1\nTOP 1\n");
  assert.equal(socket.destroyed, true);
  assert.equal(log.length, 1, "no further request is served after the client is dropped");
  const fine = connect({ writableLength: 100 });
  fine.socket.emit("data", "TOP 1\nTOP 1\n");
  assert.equal(fine.socket.destroyed, false);
  assert.equal(fine.log.length, 2);
});

test("a 128-byte line is accepted when its CR and LF arrive in later segments; 129 bytes are not", () => {
  const exact = connect();
  exact.socket.emit("data", "X".repeat(MAX_LINE_BYTES));
  exact.socket.emit("data", "\r");
  assert.equal(exact.socket.destroyed || exact.socket.ended, false, "a pending CR is not counted");
  exact.socket.emit("data", "\n");
  assert.deepEqual(exact.socket.written, ["ERR UNKNOWN\n"]);
  const longer = connect();
  longer.socket.emit("data", "X".repeat(MAX_LINE_BYTES + 1));
  assert.deepEqual(longer.socket.written, ["ERR TOO LONG\n"]);
  assert.equal(longer.socket.ended, true);
  const withCr = connect();
  withCr.socket.emit("data", `${"X".repeat(MAX_LINE_BYTES)}\r\n`);
  assert.deepEqual(withCr.socket.written, ["ERR UNKNOWN\n"]);
});

test("pairings are capped: further MATCH requests get ERR FULL and existing pairs still answer", () => {
  const state = newLeaderboardState();
  for (let index = 0; index < MAX_PAIRED_PLAYERS / 2; index += 1) {
    handleLeaderboardRequest(state, `MATCH A${index}`);
    handleLeaderboardRequest(state, `MATCH B${index}`);
  }
  assert.equal(state.pairs.size, MAX_PAIRED_PLAYERS);
  assert.equal(handleLeaderboardRequest(state, "MATCH LATE1"), "ERR FULL");
  assert.equal(handleLeaderboardRequest(state, "MATCH A0"), "PAIR B0 1");
  assert.equal(state.waiting, undefined, "a refused request does not leave a waiting entry");
});

test("the pair cap also applies when a player is already waiting", () => {
  const state = newLeaderboardState();
  for (let index = 0; index < MAX_PAIRED_PLAYERS / 2; index += 1) {
    handleLeaderboardRequest(state, `MATCH A${index}`);
    handleLeaderboardRequest(state, `MATCH B${index}`);
  }
  state.waiting = "WAITER";
  assert.equal(handleLeaderboardRequest(state, "MATCH LATE2"), "ERR FULL");
  assert.equal(state.pairs.size, MAX_PAIRED_PLAYERS);
  assert.equal(state.waiting, "WAITER", "the waiting player is unchanged");
});

test("log timestamps count from the server start", async () => {
  let tick = 5000;
  const server = await startLeaderboardServer({ now: () => (tick += 10) });
  await exchange(server.port, "TOP 1\n");
  assert.equal(server.log().requests[0].atMs, 10);
  await server.close();
});

// ------------------------------------------------------------------------------- run_scenario wiring

/** The VICE monitor double of test/gd2Scenario.test.mjs, reduced to what a stub run needs; `duringRun` runs at the first memory read. */
function fakeMonitor({ duringRun, fail } = {}) {
  const checkpoints = new Map();
  let handler = () => {};
  let nextId = 1;
  let ran = false;
  const monitor = {
    setUnsolicitedHandler(fn) { handler = fn; },
    decodeCheckpoint(frame) { return { id: frame[0], hit: true }; },
    async memGet(start, end) {
      if (!ran) { ran = true; await duringRun?.(); }
      return Buffer.alloc(end - start + 1);
    },
    async memGetBank(start, end) { return Buffer.alloc(end - start + 1); },
    async memSet() {},
    async banksAvailable() { return [{ id: 1, name: "ram" }, { id: 3, name: "io" }]; },
    async checkpointCreate(options) { const id = nextId++; checkpoints.set(id, options); return { id }; },
    async checkpointDelete(id) { checkpoints.delete(id); },
    async checkpointSetCondition() {},
    async exitMonitor() {
      if (fail) throw fail;
      const [id] = checkpoints.keys();
      if (id !== undefined) setImmediate(() => { handler(0x11, Buffer.from([id])); handler(0x62, Buffer.alloc(2)); });
    },
    async joyportSet() {},
    async keyboardFeed() {},
    async resourceGet() { return { type: "int", value: 1 }; },
    async resourceSet() {},
    async displayGet() { return { debugWidth: 504, debugHeight: 312, offsetX: 0, offsetY: 0, innerWidth: 320, innerHeight: 200, bitsPerPixel: 8, pixels: Buffer.alloc(504 * 312, 6) }; },
    async undumpSnapshot() { return 0; },
  };
  return monitor;
}

function toolContext(monitor, onEnter) {
  return {
    client: {
      async viceExclusiveMonitor(fn) { onEnter?.(); return fn(monitor, { bootToBasic: async () => ({ promptOk: true }) }); },
      getAvailableBackends: () => ["vice"],
    },
    platform: { id: "vice", features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}

function scenarioFiles() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "c64bridge-gd2-srv-"));
  const prg = path.join(dir, "game.prg");
  const lbl = path.join(dir, "game.lbl");
  fs.writeFileSync(prg, Uint8Array.from([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00, 0x60]));
  fs.writeFileSync(lbl, "al C:080d .frame_tick\nal C:1000 .lives\n");
  return { dir, args: { op: "run_scenario", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick" }, maxFrames: 10, timeline: [{ frame: 3, assert: [{ memory: { at: "lives", type: "u8", equals: 0 } }] }] } };
}

test("run_scenario with server starts it inside the run, serves clients, returns the log and closes the port afterwards", async () => {
  const { dir, args } = scenarioFiles();
  try {
    const port = await freePort();
    const monitor = fakeMonitor({
      async duringRun() {
        assert.deepEqual(await exchange(port, "SCORE ANN 42\n"), ["OK 1 1"]);
      },
    });
    let portOpenOnEntry = true;
    const onEnter = async () => { portOpenOnEntry = !(await refused(port)); };
    const context = toolContext(monitor, undefined);
    const enter = context.client.viceExclusiveMonitor;
    context.client.viceExclusiveMonitor = async (fn) => { await onEnter(); return enter(fn); };
    const result = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", port } }, context);
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(portOpenOnEntry, false, "the port is not open before the run is entered");
    const { server } = result.structuredContent.data;
    assert.equal(server.kind, "leaderboard");
    assert.equal(server.host, "127.0.0.1");
    assert.equal(server.port, port);
    assert.deepEqual(server.requests.map((entry) => [entry.request, entry.response]), [["SCORE ANN 42", "OK 1 1"]]);
    assert.equal(await refused(port), true, "the port is closed once the run ended");
    const without = await toolRegistry.invoke("c64_test", args, toolContext(fakeMonitor()));
    assert.equal("server" in without.structuredContent.data, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("run_scenario rejects a bad scenario before it listens", async () => {
  const { dir, args } = scenarioFiles();
  try {
    const port = await freePort();
    const bad = await toolRegistry.invoke("c64_test", { ...args, timeline: [{ frame: 1 }], server: { kind: "leaderboard", port } }, toolContext(fakeMonitor(), () => assert.fail("the monitor must not be entered")));
    assert.equal(bad.isError, true);
    assert.equal(await refused(port), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("run_scenario closes the server when the run fails and refuses bad server arguments before the run", async () => {
  const { dir, args } = scenarioFiles();
  try {
    const port = await freePort();
    const failed = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", port } }, toolContext(fakeMonitor({ fail: new Error("monitor lost") })));
    assert.equal(failed.isError, true);
    assert.equal(await refused(port), true);
    const notEntered = () => assert.fail("the monitor must not be entered");
    const badBind = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", port, bind: "203.0.113.9" } }, toolContext(fakeMonitor(), notEntered));
    assert.equal(badBind.isError, true);
    assert.match(badBind.content[0].text, /not an address of a network interface of this host/);
    const noPort = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard" } }, toolContext(fakeMonitor(), notEntered));
    assert.equal(noPort.isError, true);
    assert.match(noPort.content[0].text, /port/);
    const kind = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "matchmaking", port } }, toolContext(fakeMonitor(), notEntered));
    assert.equal(kind.isError, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the listing names the forms of frameClock, and the help has its properties, server as an object and the values of mode", () => {
  const tool = toolRegistry.list().find((entry) => entry.name === "c64_test");
  const { properties } = publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false });
  assert.deepEqual([properties.maxFrames, properties.frameClock.type], [{ type: "integer" }, "object"]);
  assert.match(properties.frameClock.description, /label, counter.*rasterLine/);
  const help = toolHelp(tool, "run_scenario");
  assert.match(help, /^- frameClock \(required\): \{label\?: .*rasterLine\?: .*counter\?: /m);
  assert.match(help, /^- server: \{kind: "leaderboard", port: /m);
  assert.match(help, /^- mode: "auto" \| "exact" \| "tolerance"/m);
});

// ------------------------------------------------------------------------------- fixture program

function assembleFixture() {
  const file = path.join(here, "fixtures", "gd2", "ultimate", "uci-leaderboard.asm");
  return assemblyToPrgDetailed(fs.readFileSync(file, "utf8"), { fileName: file });
}

const fixtureSource = fs.readFileSync(path.join(here, "fixtures", "gd2", "ultimate", "uci-leaderboard.asm"), "utf8");

test("UCI fixture assembles and its parameter block and result block are at the documented addresses", () => {
  const result = assembleFixture();
  const symbols = Object.fromEntries(result.symbols);
  assert.equal(result.prg[0] | (result.prg[1] << 8), 0x0801);
  assert.deepEqual(
    ["cfg_port", "cfg_hostlen", "cfg_host", "cfg_reqlen", "cfg_req", "res_code", "res_len", "res_text", "res_stat"].map((name) => symbols[name]),
    [0x0810, 0x0812, 0x0813, 0x0833, 0x0834, 0x0340, 0x0341, 0x0342, 0x037e],
  );
  const at = (address) => result.prg[address - 0x0801 + 2];
  assert.equal(at(0x0810) | (at(0x0811) << 8), 6464, "default port");
  const host = Buffer.from(Array.from({ length: at(0x0812) }, (_, i) => at(0x0813 + i))).toString("latin1");
  assert.equal(host, "127.0.0.1");
  const request = Buffer.from(Array.from({ length: at(0x0833) }, (_, i) => at(0x0834 + i))).toString("latin1");
  assert.equal(request, "SCORE C64 1234\n", "the default request is a line the server accepts");
  assert.equal(handleLeaderboardRequest(newLeaderboardState(), request.slice(0, -1)), "OK 1 1");
});

test("UCI fixture never masks interrupts, so the jiffy clock that bounds every wait keeps running", () => {
  const instructions = fixtureSource.split("\n").map((line) => line.replace(/;.*/, "").trim().split(/\s+/)[0]);
  assert.equal(instructions.includes("sei"), false);
});

// Behavioural tests: the fixture runs on a 6502 interpreter against a model of the interface and of the network target.

const built = assembleFixture();

test("fixture on the interface model: OPEN_TCP, WRITE_SOCKET ($11), READ_SOCKET and CLOSE_SOCKET exchange one request and show the server's reply", () => {
  const run = runUciFixture(built, { poison: 0x5a, emptyReads: 2 });
  assert.equal(run.resCode, 1);
  assert.equal(run.resText, "OK 1 1");
  assert.deepEqual(run.writes, [{ handle: 5, data: "SCORE C64 1234\n" }]);
  assert.deepEqual(run.commands.map((entry) => entry.kind), ["open", "write", "read", "read", "read", "close"]);
  assert.deepEqual(run.commands[0], { kind: "open", port: 6464, host: "127.0.0.1" });
  assert.deepEqual(run.violations, []);
  assert.equal(run.screen[0], 0x0f, "the reply starts with the screen code of O");
  assert.equal(run.screen[39], 0x31, "result code 1 in the last column");
});

test("fixture on the interface model: a patched host, port and request reach the network target", () => {
  const host = [...Buffer.from("192.168.1.50")];
  const request = [...Buffer.from("TOP 3\n")];
  const run = runUciFixture(built, { patch: { 0x0810: [0x39, 0x05], 0x0812: [host.length, ...host], 0x0833: [request.length, ...request] } });
  assert.deepEqual(run.commands[0], { kind: "open", port: 1337, host: "192.168.1.50" });
  assert.deepEqual(run.writes, [{ handle: 5, data: "TOP 3\n" }]);
  assert.equal(run.resText, "TOP 0");
});

test("fixture: without UCI it stops with result code 2 and touches no register", () => {
  const run = runUciFixture(built, { uci: false });
  assert.equal(run.resCode, 2);
  assert.deepEqual(run.events, []);
});

test("fixture: the reply is cut at the received length, not at stale bytes after it", () => {
  const run = runUciFixture(built, { poison: 0x5a, reply: { payload: "ABCDE" } });
  assert.equal(run.resCode, 1);
  assert.equal(run.resLen, 5);
  assert.equal(run.resText, "ABCDE");
});

test("fixture: a reply that arrives in several blocks is collected", () => {
  const run = runUciFixture(built, { reply: { blocks: 3 } });
  assert.equal(run.resCode, 1);
  assert.equal(run.resText, "OK 1 1");
  assert.deepEqual(run.violations, []);
});

test("fixture handshake: a stuck interface is drained with DATA_ACC before ABORT, and the program waits for idle before sending", () => {
  for (const blocks of [[[1, 2]], [[1, 2], [3], [4]]]) {
    // data-last, or data-more: the interface turns busy after the first DATA_ACC, which ends the drain.
    const stuck = runUciFixture(built, { initial: { blocks } });
    assert.deepEqual(stuck.events.slice(0, 3), ["ack", "abort", "clear"]);
    assert.equal(stuck.resCode, 1);
    assert.deepEqual(stuck.violations, []);
  }
  const busy = runUciFixture(built, { initial: { busyMs: 500 } });
  assert.deepEqual(busy.violations, [], "no command byte or PUSH_CMD while the interface was busy");
  assert.equal(busy.resCode, 1);
});

test("fixture: a command that never completes ends with result code 6 after 25 s of jiffy time, followed by ABORT", () => {
  const run = runUciFixture(built, { open: { never: true } });
  assert.equal(run.resCode, 6);
  assert.ok(run.jiffies >= 1500 && run.jiffies < 1530, `jiffies ${run.jiffies}`);
  assert.deepEqual(run.events.slice(-2), ["abort", "clear"]);
});

test("fixture: an OPEN_TCP that fails after 18.35 s is reported as a failed open (code 3), not as a timeout", () => {
  const run = runUciFixture(built, { open: { fail: "11,ERROR ON CONNECT: 113", delayMs: 18_350 } });
  assert.equal(run.resCode, 3);
  assert.ok(run.jiffies > 1000 && run.jiffies < 1500, `jiffies ${run.jiffies}`);
});
