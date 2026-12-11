// Emulator sessions for the VICE knowledge cases: one x64sc (or another machine) per session with its own binary monitor
// connection, a raw client of the binary monitor protocol that is independent of src/vice/viceClient.ts, and a runner for
// emulator runs without a monitor (command-line options, output files). Used by the vice-* cases.
// Nothing here touches a device. Every wait is bounded.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../session.mjs";

export const VICE_BINARY = process.env.VICE_BINARY ?? "/usr/local/bin/x64sc";
export const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
export const u32 = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
export const text = (s) => [...Buffer.from(s, "latin1")];
/** Resource name field: length byte and the name. */
export const name = (s) => [s.length, ...text(s)];
export const memArgs = (start, end, { bank = 0, memspace = 0 } = {}) => [0, ...u16(start), ...u16(end), memspace, ...u16(bank)];

const STX = 0x02, API_VERSION = 0x02, EVENT_ID = 0xffffffff;
export const EVENT_REQUEST_ID = EVENT_ID;

/** Raw client of the VICE binary monitor protocol (data/vice/vice-binary-monitor-spec.md). */
export class Monitor {
  /** Frames received so far in arrival order: { type, err, id, body, api, header (12 raw bytes), at (ms) }. */
  frames = [];
  nextId = 1;
  waiters = new Set();
  buffer = Buffer.alloc(0);
  constructor(socket) {
    this.socket = socket;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      while (this.buffer.length >= 12) {
        if (this.buffer[0] !== STX) throw new Error("response frame does not start with STX");
        const length = this.buffer.readUInt32LE(2);
        if (this.buffer.length < 12 + length) break;
        this.frames.push({ api: this.buffer[1], type: this.buffer[6], err: this.buffer[7], id: this.buffer.readUInt32LE(8), body: this.buffer.subarray(12, 12 + length), header: this.buffer.subarray(0, 12), at: performance.now() });
        this.buffer = this.buffer.subarray(12 + length);
      }
      for (const w of [...this.waiters]) w();
    });
    socket.on("error", () => {});
  }
  static async connect(port) {
    const socket = await new Promise((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1", () => resolve(s));
      s.once("error", reject);
    });
    return new Monitor(socket);
  }
  /** Sends one command frame; returns its request ID. */
  send(type, body = [], { api = API_VERSION, id } = {}) {
    const requestId = id ?? this.nextId++;
    const header = Buffer.alloc(11);
    header[0] = STX; header[1] = api; header.writeUInt32LE(body.length, 2); header.writeUInt32LE(requestId, 6); header[10] = type;
    this.socket.write(Buffer.concat([header, Buffer.from(body)]));
    return requestId;
  }
  /** The first frame at or after index `from` that satisfies `pred`; rejects after `ms`. */
  waitFor(pred, ms = 8000, from = 0) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const f = this.frames.slice(from).find(pred);
        if (f) { cleanup(); resolve(f); }
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`timeout after ${ms} ms; frames: ${this.describe()}`)); }, ms);
      const cleanup = () => { clearTimeout(timer); this.waiters.delete(check); };
      this.waiters.add(check);
      check();
    });
  }
  /** Sends a command and returns its direct response (the first frame after the send with the same request ID). */
  async call(type, body = [], options = {}) {
    const from = this.mark();
    const id = this.send(type, body, options);
    return this.waitFor((f) => f.id === id, options.timeoutMs ?? 8000, from);
  }
  describe() { return this.frames.slice(-12).map((f) => `${f.type.toString(16)}/${f.err.toString(16)}/${f.id.toString(16)}/${f.body.length}`).join(" "); }
  mark() { return this.frames.length; }
  close() { this.socket.destroy(); }
}

/** One command frame as bytes. */
export function frame(type, body = [], { api = API_VERSION, id = 1 } = {}) {
  const header = Buffer.alloc(11);
  header[0] = STX; header[1] = api; header.writeUInt32LE(body.length, 2); header.writeUInt32LE(id, 6); header[10] = type;
  return Buffer.concat([header, Buffer.from(body)]);
}

/** Free TCP port on the loopback address. */
export async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

let procModule;
async function processModule() {
  if (procModule) return procModule;
  const { tsImport } = await import("tsx/esm/api");
  procModule = await tsImport(pathToFileURL(path.join(REPO, "src/vice/process.ts")).href, import.meta.url);
  return procModule;
}

/** An emulator with a monitor connection. */
export class Session {
  constructor(handle, monitor, port) { this.handle = handle; this.m = monitor; this.port = port; this.regs = undefined; this.banks = undefined; }
  call(type, body, options) { return this.m.call(type, body, options); }
  async registerList() {
    const avail = (await this.call(0x83, [0])).body;
    const items = [];
    let at = 2;
    for (let i = 0; i < avail.readUInt16LE(0); i++) {
      const size = avail[at];
      items.push({ size, id: avail[at + 1], bits: avail[at + 2], name: avail.subarray(at + 4, at + 4 + avail[at + 3]).toString("latin1") });
      at += size + 1;
    }
    return { items, end: at, length: avail.length };
  }
  async bankList() {
    const banks = (await this.call(0x82)).body;
    const items = [];
    let at = 2;
    for (let i = 0; i < banks.readUInt16LE(0); i++) {
      const size = banks[at];
      items.push({ size, id: banks.readUInt16LE(at + 1), name: banks.subarray(at + 4, at + 4 + banks[at + 3]).toString("latin1") });
      at += size + 1;
    }
    return { items, end: at, length: banks.length };
  }
  /** Register values by id from 0x31. */
  async regValues() {
    const body = (await this.call(0x31, [0])).body;
    const out = {};
    for (let at = 2; at < body.length; at += body[at] + 1) out[body[at + 1]] = body.readUInt16LE(at + 2);
    return out;
  }
  async setReg(id, value) { return this.call(0x32, [0, ...u16(1), 3, id, ...u16(value)]); }
  /** Bytes of main memory; the CPU is stopped afterwards. */
  async peek(start, length, opts) {
    const r = await this.call(0x01, memArgs(start, start + length - 1, opts));
    if (r.err) throw new Error(`memory get $${start.toString(16)}: error 0x${r.err.toString(16)}`);
    return r.body.subarray(2);
  }
  async poke(start, bytes, opts) {
    const b = [...bytes];
    const r = await this.call(0x02, [...memArgs(start, start + b.length - 1, opts), ...b]);
    if (r.err) throw new Error(`memory set $${start.toString(16)}: error 0x${r.err.toString(16)}`);
  }
  async resume() { await this.call(0xaa); }
  /** Resource value (number for an integer resource, string for a string resource), or undefined when unknown. */
  async resource(resName) {
    const r = await this.call(0x51, name(resName));
    if (r.err) return undefined;
    return r.body[0] === 1 ? r.body.readInt32LE(2) : r.body.subarray(2, 2 + r.body[1]).toString("latin1");
  }
  async setResource(resName, value) {
    const body = typeof value === "number" ? [1, ...name(resName), 4, ...u32(value >>> 0)] : [0, ...name(resName), value.length, ...text(String(value))];
    return this.call(0x52, body);
  }
  /** Lets the machine run for at least `ms` of wall-clock time (at least as many frames as the speed allows), then stops it with a ping. */
  async runFor(ms) { await this.resume(); await delay(ms); await this.call(0x81); }
  /** Runs until the BASIC start screen shows READY. (the CPU is stopped on return) */
  async waitReady(timeoutMs = 30000) {
    const end = Date.now() + timeoutMs;
    const ready = Buffer.from([0x12, 0x05, 0x01, 0x04, 0x19, 0x2e]);
    for (;;) {
      await this.runFor(200);
      if ((await this.peek(0x0400, 1000)).includes(ready)) return;
      if (Date.now() > end) throw new Error("no READY. on the screen");
    }
  }
  /** Loads a PRG (two-byte load address) into RAM and sets the PC to `entry`; the CPU is stopped. */
  async load(prg, entry) {
    const addr = prg[0] | (prg[1] << 8);
    await this.poke(addr, prg.subarray(2));
    const regs = await this.registerList();
    await this.setReg(regs.items.find((r) => r.name === "PC").id, entry ?? addr);
  }
  /**
   * Loads a PRG into RAM, runs it from `entry` until it stores `done` at `flag` and returns `length` bytes from `at`
   * (the CPU is stopped on return). The program should end in a loop with interrupts disabled.
   */
  async runProgram(prg, { entry, flag = 0xc2ff, done = 0xa5, at = 0xc200, length = 0x100, timeoutMs = 30000, clear = true } = {}) {
    await this.poke(flag, [0]);
    if (clear) await this.poke(at, new Uint8Array(length));
    await this.load(prg, entry);
    const end = Date.now() + timeoutMs;
    for (;;) {
      await this.runFor(150);
      if ((await this.peek(flag, 1))[0] === done) break;
      if (Date.now() > end) throw new Error(`the program did not store $${done.toString(16)} at $${flag.toString(16)} within ${timeoutMs} ms`);
    }
    return Buffer.from(await this.peek(at, length));
  }
  async close() { try { this.m.close(); } catch { /* closed */ } await this.handle.stop(); }
}

/**
 * Starts an emulator with the binary monitor and connects. `machine` is the binary (default x64sc). `warp` (default true)
 * starts in warp mode (the launcher passes -warp). VICE 3.10 has no WarpMode resource that a session could change, so a case that measures time passes `warp: false`.
 */
export async function startSession({ binary = VICE_BINARY, extraArgs = [], warp = true, headless = false, drive = true } = {}) {
  const { startViceProcess } = await processModule();
  const port = await freePort();
  const handle = await startViceProcess({ binary, host: "127.0.0.1", port, visible: false, warp, headless, extraArgs: [...(drive ? ["-drive8type", "1541"] : []), ...extraArgs] });
  try {
    const m = await Monitor.connect(port);
    return new Session(handle, m, port);
  } catch (e) { await handle.stop(); throw e; }
}

/**
 * Runs an emulator to its end without a monitor: [timeout -k 5 N] xvfb-run -a binary args, in a private working directory.
 * Returns { code, stdout, stderr, dir, ms }; the caller removes `dir` with cleanup().
 */
export async function runVice(args, { binary = VICE_BINARY, files = {}, timeoutMs = 120000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-vice-"));
  for (const [file, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), data);
  const started = Date.now();
  const cmd = ["timeout", "-k", "5", String(Math.ceil(timeoutMs / 1000)), "xvfb-run", "-a", binary, "-config", "/dev/null", ...args];
  const child = spawn(cmd[0], cmd.slice(1), { cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, XDG_STATE_HOME: path.join(dir, "state") } });
  fs.mkdirSync(path.join(dir, "state", "vice"), { recursive: true });
  let stdout = "", stderr = "";
  child.stdout.on("data", (c) => { stdout += c; });
  child.stderr.on("data", (c) => { stderr += c; });
  const code = await new Promise((resolve) => child.once("close", (c) => resolve(c)));
  return { code, stdout, stderr, dir, ms: Date.now() - started, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * An emulator without monitor connection that runs until stopped: xvfb-run -a binary args, in its own process group.
 * Returns { alive(), stop() }.
 */
export function startPlain(args, { binary = VICE_BINARY } = {}) {
  const child = spawn("xvfb-run", ["-a", binary, "-config", "/dev/null", "-sounddev", "dummy", ...args], { stdio: "ignore", detached: true, cwd: fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-vice-plain-")) });
  let exited = false;
  child.once("exit", () => { exited = true; });
  return {
    alive: () => !exited,
    async stop() {
      if (exited) return;
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
      await Promise.race([new Promise((r) => child.once("exit", r)), delay(3000)]);
      if (!exited) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }
    },
  };
}
