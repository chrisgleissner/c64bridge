import test from "#test/runner";
import assert from "#test/assert";
import dgram from "node:dgram";
import { enlargeReceiveBuffer, STREAM_RECEIVE_BUFFER_BYTES } from "../src/streamCapture.js";
import { openUnicastSource } from "../src/videoListener.js";

test("enlargeReceiveBuffer raises a small buffer and never lowers a large one", () => {
  let size = 212_992;
  const socket = { getRecvBufferSize: () => size, setRecvBufferSize: (n) => { size = Math.min(n, 4_000_000); } };
  assert.equal(enlargeReceiveBuffer(socket), 4_000_000);
  const large = { getRecvBufferSize: () => 99_000_000, setRecvBufferSize: () => assert.fail("must not lower") };
  assert.equal(enlargeReceiveBuffer(large), 99_000_000);
});

test("enlargeReceiveBuffer tolerates a socket that refuses the size", () => {
  const socket = { getRecvBufferSize: () => 1, setRecvBufferSize: () => { throw new Error("EBADF"); } };
  assert.equal(enlargeReceiveBuffer(socket), null);
});

test("the unicast stream source requests the large receive buffer", async () => {
  const original = dgram.Socket.prototype.setRecvBufferSize;
  const requested = [];
  dgram.Socket.prototype.setRecvBufferSize = function (n) { requested.push(n); return original.call(this, n); };
  try {
    const source = await openUnicastSource("127.0.0.1", () => {})({ group: "", port: 0, interfaceAddress: "127.0.0.1", onDatagram() {}, onError() {} });
    source.close();
  } finally {
    dgram.Socket.prototype.setRecvBufferSize = original;
  }
  assert.ok(requested.includes(STREAM_RECEIVE_BUFFER_BYTES), `requested ${requested}`);
});
