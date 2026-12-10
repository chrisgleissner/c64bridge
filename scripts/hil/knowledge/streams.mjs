// Receiving the UDP data streams of an Ultimate 64 for knowledge cases (stream-packets, raster-stability): the video header
// of data/ultimate/hardware.md "Data streams" parsed independently of src/streamCapture.ts, frame grouping, rate fits and a
// recording UDP socket.
import dgram from "node:dgram";

/** The 12-byte video header of the document, little-endian. */
export function parseVideoHeader(b) {
  if (b.length < 12) return null;
  const line = b.readUInt16LE(4);
  return { seq: b.readUInt16LE(0), frame: b.readUInt16LE(2), line: line & 0x7fff, last: (line & 0x8000) !== 0, pixels: b.readUInt16LE(6), lpp: b[8], bpp: b[9], enc: b.readUInt16LE(10), length: b.length };
}

/** Frames from video datagrams in arrival order: consecutive datagrams with the same frame number. */
export function groupFrames(packets) {
  const frames = [];
  for (const p of packets) {
    const f = frames.at(-1);
    if (f && f.frame === p.h.frame) f.packets.push(p); else frames.push({ frame: p.h.frame, packets: [p] });
  }
  return frames;
}

/**
 * Failures of one frame against the document: packets at lines 0, lpp, 2 lpp, ... in order, each of `bytes` bytes, the
 * last-packet bit on the final packet only, consecutive sequence numbers, the same geometry in every header.
 */
export function frameFailures(fr, geometry) {
  const f = [];
  const ps = fr.packets;
  if (ps.length !== geometry.packets) f.push(`frame ${fr.frame}: ${ps.length} packets`);
  ps.forEach((p, i) => {
    const h = p.h;
    if (h.line !== i * geometry.lpp) f.push(`frame ${fr.frame} packet ${i}: line ${h.line}`);
    if (h.last !== (i === geometry.packets - 1)) f.push(`frame ${fr.frame} packet ${i}: last bit ${h.last}`);
    if (h.pixels !== geometry.pixels || h.lpp !== geometry.lpp || h.bpp !== geometry.bpp || h.enc !== geometry.enc) f.push(`frame ${fr.frame} packet ${i}: geometry ${h.pixels} ${h.lpp} ${h.bpp} ${h.enc}`);
    if (h.length !== geometry.bytes) f.push(`frame ${fr.frame} packet ${i}: ${h.length} bytes`);
    if (i && h.seq !== ((ps[i - 1].h.seq + 1) & 0xffff)) f.push(`frame ${fr.frame} packet ${i}: sequence ${h.seq} after ${ps[i - 1].h.seq}`);
  });
  return f;
}

/** Least squares slope of y over x. */
export function slope(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  return sxy / sxx;
}

/** Unwrap a 16-bit counter that rises by one per datagram (a datagram lost in between leaves a gap, not a wrap). */
export function unwrap16(values) {
  const out = [];
  let base = 0, prev = values[0];
  for (const v of values) {
    if (v < prev - 0x8000) base += 0x10000;
    out.push(base + v);
    prev = v;
  }
  return out;
}

/** The host address that the device reaches: the source address of a UDP socket routed to the device. */
export function localAddressFor(host) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket("udp4");
    s.once("error", (e) => { s.close(); reject(e); });
    s.connect(9, host, () => { const a = s.address().address; s.close(); resolve(a); });
  });
}

/** A UDP socket that records every datagram with its source port and arrival time (ms, monotonic). */
export function listen() {
  const s = dgram.createSocket({ type: "udp4", recvBufferSize: 8 << 20 });
  const got = [];
  s.on("message", (msg, rinfo) => got.push({ t: Number(process.hrtime.bigint()) / 1e6, port: rinfo.port, address: rinfo.address, msg }));
  return new Promise((resolve, reject) => { s.once("error", reject); s.bind(0, "0.0.0.0", () => resolve({ s, got, port: s.address().port })); });
}

