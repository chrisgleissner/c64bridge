import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HEX_LIMIT, RAW_LIMIT, Trace, readTrace } from "../lib/trace.mjs";

function record(write) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-trace-"));
  let clock = 0;
  const trace = new Trace(path.join(directory, "trace.jsonl"), { now: () => clock });
  write(trace, (ms) => { clock = ms; });
  trace.close();
  const records = readTrace(trace.file);
  fs.rmSync(directory, { recursive: true });
  return records;
}

const send = (trace, dir, message, details) => trace.mcp(dir, JSON.stringify(message), message, details);

test("requests, responses and the monitor traffic between them", () => {
  const records = record((trace, at) => {
    send(trace, "c2s", { jsonrpc: "2.0", id: 7, method: "tools/call", params: {} }, { call: 2 });
    at(3);
    trace.bm(12, "c2s", Buffer.from("02020100000003000000cc00", "hex"), [{ cmd: 204, name: "reset", reqId: 3, len: 1 }]);
    at(250);
    send(trace, "s2c", { jsonrpc: "2.0", id: 7, result: { content: [], isError: true } });
    trace.bm(12, "s2c", Buffer.from([2, 2]), []);
    trace.mark("after", 4);
  });
  assert.deepEqual(records.map((r) => r.seq), [1, 2, 3, 4, 5]);
  const [request, monitor, response, late, mark] = records;
  assert.equal(request.method, "tools/call");
  assert.equal(request.call, 2);
  assert.equal(request.raw, '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{}}');
  assert.equal(request.bytes, request.raw.length);
  assert.equal(monitor.mcpId, 7);
  assert.equal(monitor.hex, "02020100000003000000cc00");
  assert.deepEqual({ kind: response.kind, id: response.id, call: response.call, latencyMs: response.latencyMs, isError: response.isError }, { kind: "response", id: 7, call: 2, latencyMs: 250, isError: true });
  assert.equal(late.mcpId, undefined, "traffic after the response belongs to no request");
  assert.deepEqual({ ch: mark.ch, name: mark.name, frame: mark.frame, t: mark.t }, { ch: "mark", name: "after", frame: 4, t: 250 });
});

test("long raw and hex are elided without pixel data", () => {
  const pixels = "QUFB".repeat(4000);
  const message = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ frames: [{ pixels: { data: pixels } }] }) }] } };
  const line = JSON.stringify(message);
  const chunk = Buffer.alloc(HEX_LIMIT, 1);
  const [raw, hex, short] = record((trace) => {
    send(trace, "s2c", message);
    trace.bm(1, "s2c", chunk, []);
    trace.bm(1, "s2c", Buffer.alloc(HEX_LIMIT / 2, 1), []);
  });
  assert.ok(line.length > RAW_LIMIT);
  assert.equal(raw.bytes, line.length);
  assert.equal(raw.raw.elided.bytes, line.length);
  assert.equal(raw.raw.elided.sha256, createHash("sha256").update(line).digest("hex"));
  assert.ok(line.startsWith(raw.raw.elided.head));
  assert.ok(!raw.raw.elided.head.includes("QUFB"));
  assert.equal(hex.hex.elided.bytes, chunk.length);
  assert.equal(hex.hex.elided.sha256, createHash("sha256").update(chunk).digest("hex"));
  assert.equal(hex.hex.elided.head, "01".repeat(128));
  assert.equal(short.hex.length, HEX_LIMIT, "a hex of exactly the limit stays");
});

test("list responses keep the names", () => {
  const tools = Array.from({ length: 200 }, (_, i) => ({ name: `tool_${i}`, description: "x".repeat(100) }));
  const [, response] = record((trace) => {
    send(trace, "c2s", { jsonrpc: "2.0", id: 2, method: "tools/list" });
    send(trace, "s2c", { jsonrpc: "2.0", id: 2, result: { tools } });
  });
  assert.ok(response.raw.elided);
  assert.deepEqual(response.names, tools.map((t) => t.name));
});

test("nothing is written after close", () => {
  const records = record((trace) => {
    trace.close();
    trace.bm(1, "c2s", Buffer.from([2]), []);
  });
  assert.deepEqual(records, []);
});
