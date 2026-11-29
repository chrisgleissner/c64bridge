// Reading a shot trace (SPEC.md section 5.2): the JSON-RPC messages and monitor frames that components draw.
// Pure functions without DOM or Node APIs, so the page, the pipeline checks and the tests use the same code.

export function parseTrace(text) {
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

export function serverVersion(records) {
  return records.find((record) => record.ch === "proc" && record.name === "server")?.version;
}

/**
 * One recorded JSON-RPC message. `ref` is { call, part } for a tool call of the shot table, or { method, part } for a
 * protocol request. `part` is "request" (default) or "response".
 *
 * Returns { record, request, message, response }: `record` is the trace line of the wanted part, `message` its parsed
 * JSON (undefined when the line was elided), `request` the parsed request.
 */
export function findMessage(records, ref) {
  const part = ref.part ?? "request";
  if (part !== "request" && part !== "response") throw new Error(`ref part must be request or response, not ${part}`);
  const requestRecord = records.find((record) => record.ch === "mcp" && record.kind === "request" &&
    (ref.call !== undefined ? record.call === ref.call : ref.method !== undefined && record.method === ref.method));
  const label = `${ref.shot ?? "shot"} ${ref.call !== undefined ? `call ${ref.call}` : ref.method} ${part}`;
  if (!requestRecord) throw new Error(`the trace has no ${label}`);
  const record = part === "request" ? requestRecord : records.find((entry) => entry.ch === "mcp" && entry.kind === "response" && entry.id === requestRecord.id);
  if (!record) throw new Error(`the trace has no ${label}`);
  const parse = (raw) => (typeof raw === "string" ? JSON.parse(raw) : undefined);
  return { record, requestRecord, request: parse(requestRecord.raw), message: parse(record.raw) };
}

/** The tool name and operation of a recorded tools/call request. */
export function toolName(request) {
  return { tool: request?.params?.name, op: request?.params?.arguments?.op };
}

/** The text blocks of a recorded tool result. */
export function resultText(message) {
  return (message?.result?.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
}

function hexBytes(hex) {
  const bytes = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** The bytes of a bm record; an elided chunk is known only up to the end of its head. */
function chunk(hex) {
  if (typeof hex === "string") {
    const bytes = hexBytes(hex);
    return { bytes, known: bytes.length };
  }
  const bytes = new Uint8Array(hex.elided.bytes);
  const head = hexBytes(hex.elided.head.slice(0, hex.elided.head.length & ~1));
  bytes.set(head.subarray(0, bytes.length));
  return { bytes, known: Math.min(head.length, bytes.length) };
}

const HEADER = { c2s: 11, s2c: 12 };

/**
 * The monitor frames of one tool call, in the order in which they were completed. Each frame has `dir`, `conn`, `seq`,
 * `name` (for a response: the name of the request it answers), `reqId`, `len` (body bytes), `size` (frame bytes),
 * `bytes` (the whole frame; zero beyond `known`) and `known` (how many leading bytes the trace holds).
 */
export function monitorFrames(records, call) {
  const { requestRecord } = findMessage(records, { call });
  const frames = [];
  const streams = new Map();
  const names = new Map();
  for (const record of records) {
    if (record.ch !== "bm" || record.mcpId !== requestRecord.id) continue;
    const key = `${record.conn} ${record.dir}`;
    const stream = streams.get(key) ?? { data: [], known: [] };
    streams.set(key, stream);
    const { bytes, known } = chunk(record.hex);
    for (let i = 0; i < bytes.length; i += 1) {
      stream.data.push(bytes[i]);
      stream.known.push(i < known);
    }
    for (const frame of record.frames ?? []) {
      const size = HEADER[record.dir] + frame.len;
      if (stream.data.length < size) throw new Error(`trace seq ${record.seq}: a frame of ${size} bytes is not complete`);
      const data = Uint8Array.from(stream.data.splice(0, size));
      const flags = stream.known.splice(0, size);
      const firstUnknown = flags.indexOf(false);
      const id = `${record.conn} ${frame.reqId}`;
      if (record.dir === "c2s") names.set(id, frame.name);
      frames.push({
        dir: record.dir,
        conn: record.conn,
        seq: record.seq,
        name: record.dir === "c2s" ? frame.name : names.get(id),
        code: record.dir === "c2s" ? frame.cmd : frame.type,
        reqId: frame.reqId,
        len: frame.len,
        size,
        bytes: data,
        known: firstUnknown < 0 ? size : firstUnknown,
      });
    }
  }
  return frames;
}

/** The numbers of one tool call that the "under the hood" scene shows (facts.json `underTheHood`). */
export function callNumbers(records, call) {
  const request = findMessage(records, { call });
  const response = findMessage(records, { call, part: "response" });
  const requests = monitorFrames(records, call).filter((frame) => frame.dir === "c2s");
  return {
    bmRequests: requests.length,
    connections: new Set(requests.map((frame) => frame.conn)).size,
    requestBytes: request.record.bytes,
    responseBytes: response.record.bytes,
    latencyMs: response.record.latencyMs,
  };
}
