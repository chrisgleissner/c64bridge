// Audio stream capture for knowledge cases (data/ultimate/multisid.md: the UDP audio stream is the final mixer output).
// Each datagram is a 2-byte little-endian sequence number and 192 stereo S16 frames; the stream is stopped in every case.
import dgram from "node:dgram";
import { localAddressFor } from "../../lib/ultimateAudioStream.mjs";

/** Records about `ms` milliseconds of interleaved stereo samples, counted from the first audio datagram. */
export async function captureAudio(ctx, host, ms = 500) {
  const local = await localAddressFor(host);
  const socket = dgram.createSocket("udp4");
  await new Promise((res, rej) => { socket.once("error", rej); socket.bind(0, "0.0.0.0", res); });
  const chunks = [];
  let lost = 0, last = null, first = 0, done;
  const finished = new Promise((r) => { done = r; });
  socket.on("message", (msg) => {
    if (msg.length <= 2) return; // the start packet carries no samples
    const seq = msg.readUInt16LE(0);
    if (last !== null) lost += (seq - last - 1) & 0xffff;
    last = seq;
    chunks.push(new Int16Array(msg.buffer.slice(msg.byteOffset + 2, msg.byteOffset + 2 + ((msg.length - 2) & ~1))));
    if (!first) first = Date.now();
    if (Date.now() - first >= ms) done();
  });
  let timer;
  try {
    const r = await ctx.rest("PUT", `/v1/streams/audio:start?ip=${encodeURIComponent(`${local}:${socket.address().port}`)}`);
    if (r.status >= 300) throw new Error(`audio:start: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    await Promise.race([finished, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("audio capture: no or too few datagrams within 5 s")), ms + 5000); })]);
  } finally {
    clearTimeout(timer);
    socket.close();
    await ctx.rest("PUT", "/v1/streams/audio:stop").catch(() => {});
  }
  const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { pcm.set(c, o); o += c.length; }
  return { pcm, lost };
}

/** AC RMS (mean removed) of the left and right channel of interleaved stereo samples. */
export function stereoLevels(pcm) {
  const n = Math.floor(pcm.length / 2);
  if (!n) throw new Error("no samples");
  const rms = (ch) => {
    let s = 0, q = 0;
    for (let i = 0; i < n; i++) s += pcm[2 * i + ch];
    const mean = s / n;
    for (let i = 0; i < n; i++) q += (pcm[2 * i + ch] - mean) ** 2;
    return Math.sqrt(q / n);
  };
  return { left: rms(0), right: rms(1) };
}

/** How far (dB) the `quiet` channel lies below the `loud` channel; Infinity when the quiet channel carries nothing. */
export function attenuationDb(levels, quiet) {
  const q = levels[quiet], l = levels[quiet === "left" ? "right" : "left"];
  return q === 0 ? Infinity : 20 * Math.log10(l / q);
}
