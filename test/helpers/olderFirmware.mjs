// Runs captures, starts and stops against firmware without the stream list, and records what each one asks and answers.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const USER = "127.0.0.1:9";
const start = (stream) => ["c64_stream", { op: "start", stream, target: USER }];
const stop = (stream) => ["c64_stream", { op: "stop", stream }];
const FRAMES = ["c64_graphics", { op: "capture_frame", count: 2 }];
const FRAME = ["c64_graphics", { op: "capture_frame" }];
const SEQUENCE = ["c64_graphics", { op: "capture_sequence", frames: 3, outputDir: "sequence" }];
const RECORD = ["c64_graphics", { op: "record", durationMs: 300, outputPath: "record.gif" }];
const SAMPLES = ["c64_sound", { op: "capture_samples" }];
const ANALYZE = ["c64_sound", { op: "record_analyze", durationSeconds: 0.5 }];
const BORDER = ["c64_debug", { op: "profile_border", markers: [{ color: 2, name: "a" }], idleColor: 0, frames: 2 }];

/** A text among the steps sets what the device does from then on. */
const SCENARIOS = {
  captures: [FRAME, FRAMES, SEQUENCE, RECORD, BORDER, SAMPLES, ANALYZE],
  "captures with a stream of the user": [start("video"), FRAME, FRAMES, SEQUENCE, RECORD, start("audio"), SAMPLES, ANALYZE, stop("video"), stop("video"), stop("audio"), FRAMES, SAMPLES],
  "other target": [start("audio"), start("audio"), stop("audio")],
  debug: [start("debug"), FRAMES, stop("debug")],
  "stops are refused": ["no stop", start("audio"), SAMPLES, SAMPLES, start("video"), FRAMES, FRAMES, SEQUENCE, FRAMES, RECORD, stop("audio"), stop("video"), "ok", SAMPLES, stop("audio")],
  "no cable": ["no cable", start("audio"), SAMPLES, ANALYZE, FRAMES, SEQUENCE, RECORD, start("debug"), stop("audio")],
  "no cable, with streams of the user": [start("audio"), start("video"), "no cable", SAMPLES, FRAMES, SEQUENCE, RECORD, "ok", SAMPLES, FRAMES],
  "receiver not found": ["not found", start("audio"), SAMPLES, FRAMES, SEQUENCE, RECORD],
  "receiver not found, with streams of the user": [start("audio"), start("video"), "not found", SAMPLES, FRAMES],
  "the device goes away": [start("audio"), start("video"), "away", SAMPLES, FRAMES, start("audio"), stop("audio")],
};

async function proxyTo(baseUrl, answer) {
  const target = new URL(baseUrl);
  const requests = [];
  const server = http.createServer((request, response) => {
    request.resume();
    requests.push(`${request.method} ${request.url}`);
    const fault = answer(request.url);
    if (fault === "away") return response.destroy();
    if (fault) {
      response.writeHead(fault.status, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ errors: [fault.text] }));
    }
    return http.request({ host: target.hostname, port: target.port, method: request.method, path: request.url }, (from) => {
      response.writeHead(from.statusCode, from.headers);
      from.pipe(response);
    }).on("error", () => response.destroy()).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}

const faultOf = (mode, url) => {
  if (mode === "away") return "away";
  if (mode === "no stop" && url.includes(":stop")) return { status: 500, text: "boom" };
  if (mode === "no cable" && url.includes(":start")) return { status: 500, text: "No Operational Network Interface" };
  if (mode === "not found" && url.includes(":start")) return { status: 404, text: "Network Host Resolve Error" };
  return undefined;
};

/** Ports that change with each run get one name. */
const stable = (text) => text.replace(/127\.0\.0\.1:(?!9\b)\d+/g, "HOST:PORT").replace(/for \d+ s/, "for N s");

/** What `modules` ask of the device: `{ scenario: [{ call, error, warnings, requests }] }`. */
export async function recordOlderFirmware({ C64Client, toolRegistry, startMockC64Server }) {
  const result = {};
  for (const [name, steps] of Object.entries(SCENARIOS)) {
    const mock = await startMockC64Server();
    let mode = "ok";
    const proxy = await proxyTo(mock.baseUrl, (url) => faultOf(mode, url));
    const client = new C64Client(proxy.url);
    const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-older-"));
    result[name] = [];
    try {
      for (const [index, step] of steps.entries()) {
        if (typeof step === "string") { mode = step; continue; }
        const [tool, { outputDir, outputPath, ...args }] = step;
        const file = path.join(dir, `${index}-${outputPath ?? outputDir}`);
        proxy.requests.length = 0;
        const answer = await toolRegistry.invoke(tool, { ...args, ...(outputDir ? { outputDir: file } : outputPath ? { outputPath: file } : {}) }, ctx);
        // The end of a session can follow the answer.
        await new Promise((resolve) => setTimeout(resolve, 20));
        result[name].push({
          call: [args.op, args.stream, args.count].filter(Boolean).join(" "),
          error: answer.isError ? stable(answer.content.map((part) => part.text ?? "").join(" ")) : null,
          warnings: (answer.structuredContent?.data?.warnings ?? []).map(stable),
          requests: proxy.requests.map((request) => stable(decodeURIComponent(request))),
        });
      }
      proxy.requests.length = 0;
      await Promise.resolve(client.releaseVideoCapture()).catch(noop);
      result[name].push({ call: "end", error: null, warnings: [], requests: proxy.requests.map((request) => stable(decodeURIComponent(request))) });
    } finally {
      for (const stream of ["audio", "video", "debug"]) { mode = "ok"; await client.streamStop(stream).catch(noop); }
      proxy.close();
      await mock.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  return result;
}
