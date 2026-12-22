// MCP stdio session wrapper for the HIL harness: spawns the built server with one backend
// configuration, lists tools (with per-operation schemas) and calls them.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const HIL_HOME = path.join(os.homedir(), ".c64bridge", "hil");
export const WORK_ROOT = path.join(HIL_HOME, "work");

export const BACKENDS = {
  vice: { profile: "vice", label: "VICE x64sc" },
  u64: { profile: "c64u", label: "U64 Elite 192.168.1.13", host: "192.168.1.13" },
  c64u: { profile: "c64u", label: "C64 Ultimate 192.168.1.146", host: "192.168.1.146" },
  u2: { profile: "u2", label: "Ultimate II+L (u2)", host: "u2" },
};

export function backendConfig(key, viceMonitorPort = 6590) {
  const vice = { exe: "/usr/local/bin/x64sc", args: ["-minimized"] };
  switch (key) {
    case "vice": return { vice };
    case "u64": return { c64u: { host: BACKENDS.u64.host, port: 80 } };
    case "c64u": return { c64u: { host: BACKENDS.c64u.host, port: 80 } };
    case "u2": return { u2: { host: BACKENDS.u2.host, port: 80 } };
    case "multi": return { c64u: { host: BACKENDS.c64u.host, port: 80 }, vice };
    default: throw new Error(`unknown backend ${key}`);
  }
}

/** "tool.op.arg" keys passed in calls by this process; the gate compares them with the schemas. */
export const USED_ARGS = new Set();

export class Session {
  constructor(key, { access, extraEnv = {}, viceMonitorPort = 6590 } = {}) {
    this.key = key;
    this.access = access;
    this.extraEnv = extraEnv;
    this.viceMonitorPort = viceMonitorPort;
    this.cfgPath = path.join(HIL_HOME, `cfg-${key}${access ? "-" + access : ""}.json`);
  }

  async start() {
    fs.mkdirSync(HIL_HOME, { recursive: true });
    fs.writeFileSync(this.cfgPath, JSON.stringify(backendConfig(this.key)));
    const env = {
      ...process.env,
      C64BRIDGE_CONFIG: this.cfgPath,
      C64BRIDGE_VERBOSE_SCHEMA: "1",
      C64BRIDGE_STRUCTURED_CONTENT: "1",
      C64BRIDGE_ALLOWED_DIRS: HIL_HOME,
      VICE_PORT: String(this.viceMonitorPort),
      VICE_VISIBLE: "false",
      ...this.extraEnv,
    };
    if (BACKENDS[this.key]?.profile === "u2") env.C64_MODE = "u2";
    else delete env.C64_MODE;
    if (this.access) env.C64BRIDGE_ACCESS = this.access;
    this.transport = new StdioClientTransport({ command: "nice", args: ["-n", "19", "node", "dist/index.js"], cwd: REPO, env, stderr: "pipe" });
    this.stderrTail = [];
    this.client = new Client({ name: "hil", version: "1" }, { capabilities: {} });
    await this.client.connect(this.transport);
    this.transport.stderr?.on("data", (d) => {
      this.stderrTail.push(String(d));
      if (this.stderrTail.length > 200) this.stderrTail.shift();
    });
    const l = await this.client.listTools();
    this.tools = l.tools;
    return this;
  }

  /** Map "tool.op" -> {tool, op, required, optional, description}. */
  operations() {
    const out = new Map();
    for (const t of this.tools) {
      const ops = t.inputSchema?.["x-c64bridge-operations"];
      if (!ops) { out.set(`${t.name}`, { tool: t.name, op: null, required: [], optional: [] }); continue; }
      for (const o of ops) out.set(`${t.name}.${o.op}`, { tool: t.name, ...o });
    }
    return out;
  }

  async call(tool, args, { timeoutMs = 120000 } = {}) {
    if (args && typeof args === "object") for (const k of Object.keys(args)) if (k !== "op") USED_ARGS.add(args.op ? `${tool}.${args.op}.${k}` : `${tool}.${k}`);
    const started = Date.now();
    let res;
    try {
      res = await this.client.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutMs, resetTimeoutOnProgress: true });
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e), text: String(e?.message ?? e), ms: Date.now() - started, data: undefined, raw: undefined };
    }
    const text = (res.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    const images = (res.content ?? []).filter((c) => c.type === "image");
    let data = res.structuredContent;
    if (data === undefined) {
      try { data = JSON.parse(text); } catch { /* plain text */ }
    }
    if (data && typeof data === "object" && data.type === "json" && "data" in data) data = data.data;
    return { ok: !res.isError, error: res.isError ? text : undefined, text, data, images, ms: Date.now() - started, raw: res };
  }

  async resource(uri) {
    const r = await this.client.readResource({ uri });
    return r.contents.map((c) => c.text ?? "").join("\n");
  }

  async close() {
    try { await this.client.close(); } catch { /* ignore */ }
  }
}

/** Parse the per-backend unsupported tools/ops from the c64://platform/status resource. */
export function parseCompat(statusText) {
  const out = {};
  const sections = statusText.split(/^### /m).slice(1);
  for (const sec of sections) {
    const name = sec.split("\n")[0].trim().toLowerCase();
    const tools = (sec.match(/Unsupported tools \(\d+\): (.*)/)?.[1] ?? "").match(/`([^`]+)`/g)?.map((s) => s.slice(1, -1)) ?? [];
    const ops = (sec.match(/Unsupported operations of supported tools \(\d+\): (.*)/)?.[1] ?? "").match(/`([^`]+)`/g)?.map((s) => s.slice(1, -1)) ?? [];
    out[name] = { tools, ops };
  }
  return out;
}
