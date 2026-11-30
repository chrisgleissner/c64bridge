// Roadmap F5 part 2 (C18): UCI test server for run_scenario and the UCI fixture program.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleLeaderboardRequest,
  LeaderboardBindError,
  MAX_LINE_BYTES,
  MAX_LOG_ENTRIES,
  newLeaderboardState,
  resolveBindAddress,
  startLeaderboardServer,
} from "../src/testing/leaderboardServer.js";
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
    { seq: 1, atMs: 1010, request: "SCORE ANN 700", response: "OK 1 1" },
    { seq: 2, atMs: 1020, request: "TOP 5", response: "TOP 1 ANN 700" },
    { seq: 3, atMs: 1030, request: "BOGUS", response: "ERR UNKNOWN" },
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

// ------------------------------------------------------------------------------- run_scenario wiring

function toolContext(monitorHook) {
  return {
    client: {
      async viceExclusiveMonitor() { return monitorHook(); },
      getAvailableBackends: () => ["vice"],
    },
    platform: { id: "vice", features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}

const finished = { passed: true, mode: "exact", framesRun: 3, failed: [], captures: [], steps: [] };

function scenarioFiles() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "c64bridge-gd2-srv-"));
  const prg = path.join(dir, "game.prg");
  const lbl = path.join(dir, "game.lbl");
  fs.writeFileSync(prg, Buffer.from([0x01, 0x08, 0x60]));
  fs.writeFileSync(lbl, "al C:0801 .frame_tick\n");
  return { dir, args: { op: "run_scenario", program: { prgPath: prg, symbolsFile: lbl }, frameClock: { label: "frame_tick" }, maxFrames: 5, timeline: [{ frame: 1, capture: { name: "a" } }] } };
}

test("run_scenario with server returns the request log, serves clients during the run and closes the port afterwards", async () => {
  const { dir, args } = scenarioFiles();
  try {
    const port = await freePort();
    const context = toolContext(async () => {
      assert.deepEqual(await exchange(port, "SCORE ANN 42\n"), ["OK 1 1"]);
      return finished;
    });
    const result = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", port } }, context);
    assert.equal(result.isError, undefined);
    const { server } = result.structuredContent.data;
    assert.equal(server.kind, "leaderboard");
    assert.equal(server.host, "127.0.0.1");
    assert.equal(server.port, port);
    assert.deepEqual(server.requests.map((entry) => [entry.request, entry.response]), [["SCORE ANN 42", "OK 1 1"]]);
    assert.equal(await refused(port), true, "the port is closed once the run ended");
    const without = await toolRegistry.invoke("c64_test", args, toolContext(async () => finished));
    assert.equal("server" in without.structuredContent.data, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("run_scenario closes the server when the run fails, and refuses a bind address that is not on this host", async () => {
  const { dir, args } = scenarioFiles();
  try {
    const port = await freePort();
    const failing = toolContext(async () => { throw new Error("monitor lost"); });
    const failed = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", port } }, failing);
    assert.equal(failed.isError, true);
    assert.equal(await refused(port), true);
    let ran = false;
    const bad = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "leaderboard", bind: "203.0.113.9" } }, toolContext(async () => { ran = true; return finished; }));
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /not an address of a network interface of this host/);
    assert.equal(ran, false, "no run starts with a rejected server");
    const kind = await toolRegistry.invoke("c64_test", { ...args, server: { kind: "matchmaking" } }, toolContext(async () => finished));
    assert.equal(kind.isError, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------- fixture program

function assembleFixture() {
  const file = path.join(here, "fixtures", "gd2", "ultimate", "uci-leaderboard.asm");
  return assemblyToPrgDetailed(fs.readFileSync(file, "utf8"), { fileName: file });
}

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

test("UCI fixture contains the documented command sequences for OPEN_TCP, WRITE_SOCKET, READ_SOCKET and CLOSE_SOCKET", () => {
  const text = fs.readFileSync(path.join(here, "fixtures", "gd2", "ultimate", "uci-leaderboard.asm"), "utf8");
  for (const expected of [/lda #7\s+sta cmd\+1/, /lda #\$0b\s+sta cmd\+1/, /lda #\$10\s+sta cmd\+1/, /lda #9\s+sta cmd\+1/, /cmp #\$49/]) {
    assert.match(text, expected);
  }
});
