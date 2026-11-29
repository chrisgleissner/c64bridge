// The local HTTP server of the renderer (SPEC.md section 7.1), on 127.0.0.1 with a random port.
//
//   /...                        video/web
//   /data/timeline.<cut>.json   <dataDir>
//   /data/facts.json            <dataDir>
//   /data/palette.json          <dataDir>
//   /data/shots/<shot>/...      the shot directory of that name; trace.jsonl has host paths replaced (SPEC.md section 10)
//   /data/work/<shot>/...       <workRoot>/<shot> (dissect.png)
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactHex, redactText } from "./redact.mjs";

export const VIDEO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.dirname(VIDEO_ROOT);

const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".woff2": "font/woff2",
};

function redactValue(value, paths, key) {
  if (typeof value === "string") return key === "hex" ? redactHex(value, paths) : redactText(value, paths);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, paths, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactValue(item, paths, name)]));
  return value;
}

/** A trace with the repository root and the home directory replaced in every string and in the monitor bytes. */
export function redactTrace(text, paths = { repo: REPO_ROOT, home: os.homedir() }) {
  const lines = text.split("\n").filter(Boolean);
  return lines.map((line) => `${JSON.stringify(redactValue(JSON.parse(line), paths))}\n`).join("");
}

/** `relative` below `root`, or undefined when it would leave `root`. */
export function inside(root, relative) {
  const file = path.resolve(root, `./${relative}`);
  return file.startsWith(`${path.resolve(root)}${path.sep}`) ? file : undefined;
}

/**
 * shots     { "<shot>": "<absolute shot directory>" } (the content of video/.cache/shots.json)
 */
export async function startServer({ dataDir, shots = {}, workRoot = path.join(VIDEO_ROOT, ".cache/work"), webRoot = path.join(VIDEO_ROOT, "web"), paths } = {}) {
  const traces = new Map();

  const resolve = (pathname) => {
    const data = /^\/data\/(timeline\.(?:full|short)\.json|facts\.json|palette\.json)$/.exec(pathname);
    if (data) return dataDir ? path.join(dataDir, data[1]) : undefined;
    const shot = /^\/data\/shots\/([a-z0-9-]+)\/(.+)$/.exec(pathname);
    if (shot) return Object.hasOwn(shots, shot[1]) ? inside(shots[shot[1]], shot[2]) : undefined;
    const work = /^\/data\/work\/([a-z0-9-]+)\/(.+)$/.exec(pathname);
    if (work) return inside(path.join(workRoot, work[1]), work[2]);
    if (pathname.startsWith("/data/")) return undefined;
    return inside(webRoot, pathname === "/" ? "index.html" : pathname.slice(1));
  };

  const server = http.createServer((request, response) => {
    const reply = (status, body, type = "text/plain; charset=utf-8") => {
      response.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), "cache-control": "max-age=3600" });
      response.end(body);
    };
    let file;
    try {
      file = resolve(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    } catch {
      reply(400, "bad request");
      return;
    }
    const isTrace = file !== undefined && path.basename(file) === "trace.jsonl";
    const send = (content) => reply(200, content, TYPES[path.extname(file)] ?? "application/octet-stream");
    if (file !== undefined && traces.has(file)) {
      send(traces.get(file));
      return;
    }
    if (file === undefined) {
      reply(404, "not found");
      return;
    }
    fs.readFile(file, (error, content) => {
      if (error) {
        reply(404, "not found");
        return;
      }
      try {
        if (isTrace) traces.set(file, redactTrace(content.toString("utf8"), paths));
        send(isTrace ? traces.get(file) : content);
      } catch (failure) {
        reply(500, failure.message);
      }
    });
  });

  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
