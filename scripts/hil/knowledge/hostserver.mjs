// Servers on this host for knowledge cases whose device connects back: a raw HTTP server that records every request
// (request line, headers, body) and answers fixed routes, and a plain TCP server that records connections. Both listen
// on an ephemeral port of the address in the device's /24 and are closed at the end of the case.
import net from "node:net";
import os from "node:os";

/** IPv4 address of this host in the same /24 as `deviceHost`; throws when there is none. */
export function hostAddressFor(deviceHost, interfaces = os.networkInterfaces()) {
  const prefix = deviceHost.split(".").slice(0, 3).join(".");
  for (const list of Object.values(interfaces)) for (const a of list ?? []) if (a.family === "IPv4" && a.address.startsWith(`${prefix}.`)) return a.address;
  throw new Error(`this host has no IPv4 address in ${prefix}.0/24`);
}

export const BIG = Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 7 + 3) & 255));
export const JSON_BODY = '{"n":42,"ok":true,"s":"hi","o":{"k":7},"a":["x","y","z"]}';
/** 40 response headers of 16 bytes each: more than the 255 status bytes of DO_EXCHANGE_RAW. */
export const MANY_HEADERS = Array.from({ length: 40 }, (_, i) => `X-H${String(i).padStart(2, "0")}: abcdef`);

/** Response of a route: { status, headers[], body }. `delayMs` delays the whole answer. */
export function route(req) {
  const p = req.path;
  const text = (body, extra = []) => ({ status: "200 OK", headers: ["X-Kc: one", ...extra], body: Buffer.from(body) });
  if (p === "/hello") return text("HELLO FROM HOST");
  if (p === "/big") return { status: "200 OK", headers: ["X-Kc: big"], body: BIG };
  if (p === "/slow") return { ...text("SLOW"), delayMs: 2000 };
  if (p === "/hang") return { ...text("HANG"), delayMs: 25000 };
  if (p === "/json") return { status: "200 OK", headers: ["Content-Type: application/json"], body: Buffer.from(JSON_BODY) };
  if (p === "/hjson") return { status: "200 OK", headers: ["X-Kc: one", "Content-Type: application/json"], body: Buffer.from(JSON_BODY) };
  if (p === "/many") return { status: "200 OK", headers: MANY_HEADERS, body: Buffer.from("MANY") };
  if (p === "/echo") return { status: "200 OK", headers: ["X-Kc: echo"], body: req.body };
  return text("OK");
}

/** Raw HTTP/1.1 server; `requests` collects { method, path, version, headers (lower-case keys), body, at }. */
export async function startHttpServer(host) {
  const requests = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const lines = buf.subarray(0, end).toString("latin1").split("\r\n");
      const [method, path, version] = lines[0].split(" ");
      const headers = {};
      for (const l of lines.slice(1)) { const i = l.indexOf(":"); if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
      const len = Number(headers["content-length"] ?? 0);
      if (buf.length < end + 4 + len) return;
      const req = { method, path, version, headers, body: buf.subarray(end + 4, end + 4 + len), at: Date.now(), raw: lines[0] };
      buf = Buffer.alloc(0);
      requests.push(req);
      const r = route(req);
      const body = method === "HEAD" ? Buffer.alloc(0) : r.body;
      const head = `HTTP/1.1 ${r.status}\r\n${[...r.headers, `Content-Length: ${body.length}`, "Connection: close"].join("\r\n")}\r\n\r\n`;
      setTimeout(() => { socket.end(Buffer.concat([Buffer.from(head, "latin1"), body])); }, r.delayMs ?? 0);
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "0.0.0.0", resolve); });
  return {
    host, port: server.address().port, requests, url: (p) => `http://${host}:${server.address().port}${p}`,
    async close() { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}

/** Plain TCP server; `connections` collects { at, closedAt, data }. */
export async function startTcpServer(host, { closeNow = false } = {}) {
  const connections = [];
  const server = net.createServer((socket) => {
    const c = { at: Date.now(), closedAt: null, data: Buffer.alloc(0), socket };
    connections.push(c);
    if (closeNow) socket.end();
    socket.on("data", (d) => { c.data = Buffer.concat([c.data, d]); });
    socket.on("close", () => { c.closedAt = Date.now(); });
    socket.on("error", () => { c.closedAt ??= Date.now(); });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "0.0.0.0", resolve); });
  return {
    host, port: server.address().port, connections,
    async close() { for (const c of connections) c.socket.destroy(); await new Promise((r) => server.close(r)); },
  };
}

/** A TCP port on this host that nothing listens on (bound and closed again). */
export async function closedPort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, "0.0.0.0", resolve));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}
