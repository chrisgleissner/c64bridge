// A minimal MCP client over stdio (newline-delimited JSON-RPC) that records every line exactly as written to or read
// from the pipe. It sends one request at a time, so all monitor traffic between a request and its response belongs
// to that request.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PROTOCOL_VERSION = "2025-06-18";

/** The whole environment of the server under test (SPEC.md section 5.1), plus a configuration file of its own. */
export function serverEnv({ port, stateDir, configFile }) {
  return {
    C64_MODE: "vice",
    VICE_HOST: "127.0.0.1",
    VICE_PORT: String(port),
    C64BRIDGE_STATE_DIR: stateDir,
    // Without this the server reads ~/.c64bridge.json, which may configure real hardware.
    C64BRIDGE_CONFIG: configFile,
    LOG_LEVEL: "info",
    // The shots read and write below video/.cache, which the server otherwise rejects as a hidden path.
    C64BRIDGE_ALLOW_HIDDEN_PATHS: "1",
    HOME: process.env.HOME,
    PATH: process.env.PATH,
  };
}

/** The text of a tool result; `data` is that text parsed, when it is JSON. */
export function toolOutput(result) {
  const text = (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { text, data, isError: result?.isError === true, result };
}

export class McpClient {
  constructor({ env, trace, stderrFile, command = process.execPath, args = ["dist/mcp-server.js"], cwd = REPO_ROOT, timeoutMs = 120000 }) {
    this.options = { env, command, args, cwd, stderrFile };
    this.trace = trace;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = undefined;
  }

  /** Spawns the server and sends the opening protocol requests. */
  async start() {
    const { command, args, cwd, env, stderrFile } = this.options;
    if (stderrFile) fs.mkdirSync(path.dirname(stderrFile), { recursive: true });
    const stderr = stderrFile ? fs.openSync(stderrFile, "w") : "ignore";
    this.child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", stderr] });
    if (stderrFile) fs.closeSync(stderr);
    this.kill = () => this.child.kill("SIGKILL");
    process.once("exit", this.kill);
    this.exited = new Promise((resolve) => {
      this.child.once("close", (code, signal) => resolve({ code, signal }));
      this.child.once("error", (error) => resolve({ error }));
    });
    this.exited.then((end) => {
      this.ended = end;
      this.pending?.reject(new Error(`the server ended (${end.error?.message ?? `code ${end.code}, signal ${end.signal}`})${stderrFile ? `; see ${stderrFile}` : ""}`));
    });
    this.child.stdin.on("error", () => {}); // reported by the exit of the server
    let buffer = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.trim()) this.receive(line);
      }
    });

    this.server = await this.request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "c64bridge-video", version: "0.0.0" } });
    this.notify("notifications/initialized");
    this.lists = {};
    for (const [method, key] of [["tools/list", "tools"], ["resources/list", "resources"], ["prompts/list", "prompts"]]) {
      const entries = [];
      let cursor;
      do {
        const page = await this.request(method, cursor === undefined ? {} : { cursor });
        entries.push(...page[key]);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      this.lists[key] = entries;
    }
    return this.server;
  }

  receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    this.trace?.mcp("s2c", line, message);
    if (message === undefined) {
      this.pending?.reject(new Error(`the server wrote a line that is not JSON: ${line.slice(0, 200)}`));
      return;
    }
    if (message.method !== undefined) {
      if (message.id !== undefined) this.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    if (this.pending && message.id === this.pending.id) {
      if (message.error) this.pending.reject(new Error(`${this.pending.method} failed: ${message.error.message}`));
      else this.pending.resolve(message.result);
    }
  }

  send(message, details) {
    const line = JSON.stringify(message);
    this.trace?.mcp("c2s", line, message, details);
    this.child.stdin.write(`${line}\n`);
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  }

  /** Sends one request and returns its result. `call` is the number of the call in the shot table. */
  request(method, params, { call, timeoutMs = this.timeoutMs } = {}) {
    if (this.pending) return Promise.reject(new Error(`${method} sent while ${this.pending.method} is waiting; requests are sequential`));
    if (this.ended) return Promise.reject(new Error(`${method}: the server has ended`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(reject, new Error(`${method} got no response within ${timeoutMs} ms`)), timeoutMs);
      const settle = (done, value) => {
        clearTimeout(timer);
        this.pending = undefined;
        done(value);
      };
      this.pending = { id, method, resolve: (value) => settle(resolve, value), reject: (error) => settle(reject, error) };
      this.send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }, { call });
    });
  }

  async callTool(name, args, options) {
    return toolOutput(await this.request("tools/call", { name, arguments: args }, options));
  }

  /** Closes the pipe and waits for the server to end; signals it only when it does not. */
  async close() {
    if (!this.child) return;
    this.child.stdin.end();
    const term = setTimeout(() => this.child.kill("SIGTERM"), 5000);
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 10000);
    await this.exited;
    clearTimeout(term);
    clearTimeout(kill);
    process.removeListener("exit", this.kill);
  }
}
