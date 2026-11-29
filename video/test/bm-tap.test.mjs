import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { startTap } from "../lib/bm-tap.mjs";

const RESET = Buffer.from("02020100000003000000cc00", "hex");
const RESET_REPLY = Buffer.from("020200000000cc0003000000", "hex");

/** A stand-in for VICE that answers each complete reset request. */
async function monitor() {
  const open = new Set();
  let peak = 0;
  const server = net.createServer((socket) => {
    open.add(socket);
    peak = Math.max(peak, open.size);
    let received = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      while (received.length >= RESET.length) {
        received = received.subarray(RESET.length);
        socket.write(RESET_REPLY);
      }
    });
    socket.on("close", () => open.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: server.address().port, peak: () => peak, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("forwards and records both directions, one connection at a time", async () => {
  const target = await monitor();
  const records = [];
  const tap = await startTap({ listenPort: 0, targetPort: target.port, trace: { bm: (conn, dir, chunk, frames) => records.push({ conn, dir, hex: chunk.toString("hex"), frames }) } });
  const first = net.connect(tap.port, "127.0.0.1");
  await once(first, "connect");
  // The request arrives in two chunks: both are recorded, and the frame is named where it completes.
  first.write(RESET.subarray(0, 5));
  while (records.length < 1) await new Promise((resolve) => setImmediate(resolve));
  const second = net.connect(tap.port, "127.0.0.1");
  await once(second, "connect");
  second.write(RESET);
  first.write(RESET.subarray(5));
  const [reply] = await once(first, "data");
  assert.deepEqual(reply, RESET_REPLY);
  assert.equal(tap.connections, 1, "the second client waits");
  const answered = once(second, "data");
  first.end();
  assert.deepEqual((await answered)[0], RESET_REPLY);
  second.end();
  await once(second, "close");
  await tap.close();
  await target.close();

  assert.equal(target.peak(), 1);
  assert.deepEqual(records.map((r) => [r.conn, r.dir, r.frames.length]), [[1, "c2s", 0], [1, "c2s", 1], [1, "s2c", 1], [2, "c2s", 1], [2, "s2c", 1]]);
  assert.equal(records[0].hex + records[1].hex, RESET.toString("hex"));
  assert.deepEqual(records[1].frames[0], { cmd: 204, name: "reset", reqId: 3, len: 1 });
  assert.deepEqual(records[2].frames[0], { type: 204, error: 0, reqId: 3, len: 0 });
});

test("a taken port is reported", async () => {
  const target = await monitor();
  await assert.rejects(startTap({ listenPort: target.port, targetPort: 1, trace: {} }), { code: "EADDRINUSE" });
  await target.close();
});
