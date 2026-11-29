// A TCP proxy between the server and the VICE binary monitor that records every byte in both directions.
//
// VICE serves one monitor connection at a time, so the tap does the same: a further client waits until the current
// connection has closed.
import net from "node:net";
import { parseBm } from "./bm-frames.mjs";

/** The frame fields of a trace record (SPEC.md section 5.2); the bytes themselves are in `hex`. */
function describe(frame, dir) {
  return dir === "c2s"
    ? { cmd: frame.cmd, name: frame.name, reqId: frame.reqId, len: frame.len }
    : { type: frame.type, error: frame.error, reqId: frame.reqId, len: frame.len };
}

/**
 * Listens on 127.0.0.1:`listenPort` and forwards to 127.0.0.1:`targetPort`. Rejects with the listen error when the
 * port is taken. `trace.bm(conn, dir, chunk, frames)` receives the traffic.
 */
export async function startTap({ listenPort, targetPort, trace }) {
  const waiting = [];
  const sockets = new Set();
  let active;
  let connections = 0;

  const forward = (client) => {
    const conn = ++connections;
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort });
    // Without this, Nagle's algorithm and delayed acknowledgements add tens of milliseconds to each small command.
    upstream.setNoDelay(true);
    client.setNoDelay(true);
    sockets.add(upstream);
    active = upstream;
    const pipe = (from, to, dir) => {
      let rest = Buffer.alloc(0);
      let broken = false;
      from.on("data", (chunk) => {
        let frames = [];
        let parseError;
        if (!broken) {
          try {
            const parsed = parseBm(rest.length ? Buffer.concat([rest, chunk]) : chunk, dir);
            frames = parsed.frames.map((frame) => describe(frame, dir));
            rest = parsed.rest;
          } catch (error) {
            broken = true; // the stream has lost its framing: keep recording the bytes, but name no more frames
            parseError = error.message;
          }
        }
        trace.bm(conn, dir, chunk, frames, { parseError });
        to.write(chunk);
      });
      from.on("end", () => to.end());
      from.on("error", () => to.destroy());
    };
    pipe(client, upstream, "c2s");
    pipe(upstream, client, "s2c");
    client.on("close", () => upstream.destroySoon());
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.destroySoon();
      if (active !== upstream) return;
      active = undefined;
      let next = waiting.shift();
      while (next?.destroyed) next = waiting.shift();
      if (next) forward(next);
    });
    client.resume();
  };

  const server = net.createServer({ pauseOnConnect: true }, (client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => {});
    if (active) waiting.push(client);
    else forward(client);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  return {
    port: server.address().port,
    get connections() {
      return connections;
    },
    async close() {
      const closed = new Promise((resolve) => server.close(() => resolve()));
      active = undefined;
      waiting.length = 0;
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
