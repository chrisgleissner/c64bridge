// The trace of one shot (SPEC.md section 5.2): one JSON object per line, written as the traffic passes.
//
// Two fields are added to the basic record format:
//   call   on tools/call requests and responses that the shot table numbers; calls made by the harness (frame
//          stepping) have none. Timeline references use this number.
//   names  on the responses to tools/list, resources/list and prompts/list, whose `raw` is usually elided.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Longest `raw` (UTF-8 bytes) and longest `hex` (characters) that stay in the trace. */
export const RAW_LIMIT = 8 * 1024;
export const HEX_LIMIT = 4 * 1024;
const HEAD = 256;
const LIST_KEYS = { "tools/list": ["tools", "name"], "resources/list": ["resources", "uri"], "prompts/list": ["prompts", "name"] };

/** The record that replaces a long `raw` or `hex`. The head ends before any pixel payload. */
export function elision(text, bytes = Buffer.from(text, "utf8")) {
  let head = text.slice(0, HEAD);
  const pixels = /\\*"data\\*":\\*"/.exec(head);
  if (pixels) head = head.slice(0, pixels.index);
  return { elided: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), head } };
}

export class Trace {
  constructor(file, { now = () => performance.now() } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.fd = fs.openSync(file, "w");
    this.now = now;
    this.start = now();
    this.seq = 0;
    /** The id of the MCP request that is waiting for its response. */
    this.mcpId = undefined;
    this.pending = new Map();
    this.counts = { mcp: 0, bm: 0 };
  }

  write(channel, fields) {
    if (this.fd === undefined) return undefined; // traffic that arrives while the processes are being stopped
    const record = { seq: ++this.seq, t: Math.round((this.now() - this.start) * 10) / 10, ch: channel, ...fields };
    fs.writeSync(this.fd, `${JSON.stringify(record)}\n`);
    if (channel in this.counts) this.counts[channel] += 1;
    return record;
  }

  /** One line of the MCP pipe, without its newline. `message` is the parsed line, if it parses. */
  mcp(dir, line, message, { call } = {}) {
    const bytes = Buffer.byteLength(line);
    const raw = bytes > RAW_LIMIT ? elision(line) : line;
    const isRequest = message?.method !== undefined && message.id !== undefined;
    const isResponse = message !== undefined && message.method === undefined && message.id !== undefined;
    const kind = isRequest ? "request" : isResponse ? "response" : message?.method !== undefined ? "notification" : "invalid";
    const fields = { dir, kind, ...(message?.id !== undefined ? { id: message.id } : {}) };
    if (dir === "c2s" && isRequest) {
      this.mcpId = message.id;
      this.pending.set(message.id, { t: this.now(), method: message.method, call });
      return this.write("mcp", { ...fields, method: message.method, ...(call !== undefined ? { call } : {}), bytes, raw });
    }
    if (dir === "s2c" && isResponse) {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      const list = LIST_KEYS[request?.method];
      const record = this.write("mcp", {
        ...fields,
        ...(request ? { latencyMs: Math.round(this.now() - request.t) } : {}),
        ...(request?.call !== undefined ? { call: request.call } : {}),
        isError: message.error !== undefined || message.result?.isError === true,
        ...(list ? { names: (message.result?.[list[0]] ?? []).map((entry) => entry[list[1]]) } : {}),
        bytes,
        raw,
      });
      if (this.mcpId === message.id) this.mcpId = undefined;
      return record;
    }
    return this.write("mcp", { ...fields, ...(message?.method !== undefined ? { method: message.method } : {}), bytes, raw });
  }

  /** One chunk of binary monitor traffic with the frames that it completes. */
  bm(conn, dir, chunk, frames, { parseError } = {}) {
    const text = chunk.toString("hex");
    return this.write("bm", {
      conn,
      dir,
      ...(this.mcpId !== undefined ? { mcpId: this.mcpId } : {}),
      frames,
      ...(parseError ? { parseError } : {}),
      hex: text.length > HEX_LIMIT ? elision(text, chunk) : text,
    });
  }

  mark(name, frame) {
    return this.write("mark", { name, frame });
  }

  proc(fields) {
    return this.write("proc", fields);
  }

  close() {
    if (this.fd === undefined) return;
    fs.closeSync(this.fd);
    this.fd = undefined;
  }
}

export function readTrace(file) {
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
