// c64_stream: start a unicast stream to a host UDP socket, count packets, stop, count again.
import dgram from "node:dgram";
import { lookup } from "node:dns/promises";
import os from "node:os";
import { assert, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

/** The IPv4 address of this host on the network that reaches the device. */
async function hostIp(c) {
  const [a, b] = (await lookup(c.deviceHost, { family: 4 })).address.split(".");
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list ?? []) if (i.family === "IPv4" && !i.internal && i.address.startsWith(`${a}.${b}.`)) return i.address;
  throw new Error("no host interface on the device network");
}

/** Concurrent backend phases must not share a UDP port: each backend gets its own range. */
const PORT_BASE = { u64: 0, c64u: 100, u2: 200, vice: 300 };

function listen(port) {
  const sock = dgram.createSocket("udp4");
  const state = { packets: 0, bytes: 0, sock };
  sock.on("message", (m) => { state.packets++; state.bytes += m.length; });
  return new Promise((res, rej) => { sock.once("error", rej); sock.bind(port, "0.0.0.0", () => res(state)); });
}

async function streamTest(c, kind, port, minPacketBytes) {
  port += PORT_BASE[c.backend] ?? 0;
  const target = `${await hostIp(c)}:${port}`;
  const l = await listen(port);
  try {
    const started = await c.must("c64_stream", { op: "start", stream: kind, target });
    assert.ok(J(started.val).length > 10);
    await sleep(1500);
    assert.ok(l.packets > 20, `${kind}: only ${l.packets} packets in 1.5 s`);
    assert.ok(l.bytes / l.packets >= minPacketBytes, `${kind}: mean packet ${(l.bytes / l.packets).toFixed(0)} bytes`);
    await c.must("c64_stream", { op: "stop", stream: kind });
    await sleep(700);
    const after = l.packets;
    await sleep(700);
    assert.equal(l.packets, after, `${kind}: packets still arrive after stop`);
  } finally {
    await c.call("c64_stream", { op: "stop", stream: kind }).catch(() => {});
    l.sock.close();
  }
}

export default {
  "c64_stream.start": {
    async run(c) {
      await streamTest(c, "video", 21000, 400);
      await streamTest(c, "audio", 21001, 100);
      const dbg = await c.call("c64_stream", { op: "start", stream: "debug", target: `${await hostIp(c)}:${21002 + (PORT_BASE[c.backend] ?? 0)}` });
      await c.call("c64_stream", { op: "stop", stream: "debug" });
      assert.ok(dbg.ok, `debug stream start failed: ${dbg.text.slice(0, 300)}`);
      await c.mustFail("c64_stream", { op: "start", stream: "video", target: "not a host!!" });
    },
  },
  "c64_stream.stop": {
    async run(c) {
      const l = await listen(21003 + (PORT_BASE[c.backend] ?? 0));
      try {
        await c.must("c64_stream", { op: "start", stream: "video", target: `${await hostIp(c)}:${21003 + (PORT_BASE[c.backend] ?? 0)}` });
        await sleep(800);
        assert.ok(l.packets > 0);
        const r = await c.must("c64_stream", { op: "stop", stream: "video" });
        assert.ok(J(r.val).length > 5);
        await sleep(600);
        const n = l.packets; await sleep(600);
        assert.equal(l.packets, n, "video stream kept running after stop");
      } finally { l.sock.close(); }
    },
  },
  "c64_stream.status": {
    async run(c) {
      // Status listens on the default multicast group and changes nothing: with no stream it reports stopped.
      await c.call("c64_stream", { op: "stop", stream: "video" });
      await sleep(500);
      const idle = await c.must("c64_stream", { op: "status", listenMs: 800 });
      assert.doesNotMatch(J(idle.val), /"running":\s*true/);
      const l = await listen(21004 + (PORT_BASE[c.backend] ?? 0));
      try {
        await c.must("c64_stream", { op: "start", stream: "video", target: `${await hostIp(c)}:${21004 + (PORT_BASE[c.backend] ?? 0)}` });
        await sleep(500);
        const st = await c.must("c64_stream", { op: "status", listenMs: 800 });
        assert.ok(J(st.val).length > 10);
      } finally { await c.call("c64_stream", { op: "stop", stream: "video" }); l.sock.close(); }
    },
  },
};
