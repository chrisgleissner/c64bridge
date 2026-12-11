// Audio stream capture for knowledge cases (data/ultimate/multisid.md: the UDP audio stream is the final mixer output).
// Each datagram is a 2-byte little-endian sequence number and 192 stereo S16 frames; the stream is stopped in every case.
import dgram from "node:dgram";
import { localAddressFor } from "../../lib/ultimateAudioStream.mjs";

/** Records about `ms` milliseconds of interleaved stereo samples, counted from the first audio datagram. */
/** Sequence numbers (16 bit, wrapping) between the first and the last datagram: lost datagrams count, so a loss does not change a rate computed from them. */
export function sequenceSteps(seqs) {
  let steps = 0;
  for (let i = 1; i < seqs.length; i++) steps += (seqs[i] - seqs[i - 1]) & 0xffff;
  return steps;
}

export async function captureAudio(ctx, host, ms = 500, { during, afterMs = 300 } = {}) {
  const local = await localAddressFor(host);
  const socket = dgram.createSocket("udp4");
  await new Promise((res, rej) => { socket.once("error", rej); socket.bind(0, "0.0.0.0", res); });
  const chunks = [];
  const seqs = [];
  let action = null, lost = 0, last = null, first = 0, firstAt = 0, lastAt = 0, packets = 0, datagramBytes = 0, startPackets = 0, tStart = 0, done;
  const finished = new Promise((r) => { done = r; });
  socket.on("message", (msg) => {
    if (msg.length <= 2) { startPackets++; return; } // the start packet carries no samples
    const seq = msg.readUInt16LE(0);
    if (last !== null) lost += (seq - last - 1) & 0xffff;
    last = seq;
    seqs.push(seq);
    chunks.push(new Int16Array(msg.buffer.slice(msg.byteOffset + 2, msg.byteOffset + 2 + ((msg.length - 2) & ~1))));
    packets++;
    datagramBytes = msg.length;
    lastAt = process.hrtime.bigint();
    if (!firstAt) firstAt = lastAt;
    if (!first) {
      first = Date.now();
      // `during` runs once, `afterMs` after the first sample datagram, while the capture continues.
      if (during) action = new Promise((r) => setTimeout(r, afterMs)).then(during);
    }
    if (Date.now() - first >= ms) done();
  });
  let timer;
  try {
    tStart = Date.now();
    const r = await ctx.rest("PUT", `/v1/streams/audio:start?ip=${encodeURIComponent(`${local}:${socket.address().port}`)}`);
    if (r.status >= 300) throw new Error(`audio:start: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    await Promise.race([finished, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`audio capture: no or too few datagrams within 5 s (${packets} sample datagrams, ${startPackets} start packets, first after ${first ? first - tStart : "never"} ms, last after ${lastAt ? Math.round(Number(lastAt - firstAt) / 1e6) : "never"} ms of the first)`)), ms + 5000); })]);
    await action;
  } finally {
    clearTimeout(timer);
    socket.close();
    await ctx.rest("PUT", "/v1/streams/audio:stop").catch(() => {});
  }
  const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { pcm.set(c, o); o += c.length; }
  // Frames per second between the first and the last datagram, counted by sequence number (the first datagram's own frames are not counted).
  const seconds = Number(lastAt - firstAt) / 1e9;
  const frameRate = packets > 1 ? sequenceSteps(seqs) * ((datagramBytes - 2) / 4) / seconds : 0;
  return { pcm, lost, packets, datagramBytes, frameRate };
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

/** One channel (0 left, 1 right) of interleaved stereo samples. */
export function channel(pcm, ch) {
  const n = Math.floor(pcm.length / 2);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = pcm[2 * i + ch];
  return out;
}

/** Mean, minimum, maximum, largest absolute value and peak-to-peak of a channel. */
export function levelStats(x) {
  let s = 0, min = Infinity, max = -Infinity;
  for (const v of x) { s += v; if (v < min) min = v; if (v > max) max = v; }
  return { mean: s / x.length, min, max, peak: Math.max(Math.abs(min), Math.abs(max)), p2p: max - min };
}

/** Sinusoidal amplitude of x at `f` Hz (Goertzel, rate `fs`); x must span many periods. */
export function amplitudeAt(x, fs, f) {
  const w = 2 * Math.PI * f / fs, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
  const re = s1 - s2 * Math.cos(w), im = s2 * Math.sin(w);
  return 2 * Math.sqrt(re * re + im * im) / x.length;
}

/**
 * Largest amplitudeAt over frequencies within +-`spread` (fraction) of `f0`: the fundamental of a tone whose exact
 * frequency is not known to better than that, e.g. because the SID clock of the machine is not known.
 */
export function peakAmplitude(x, fs, f0, spread = 0.06, steps = 240) {
  let best = { amplitude: 0, hz: f0 };
  for (let k = 0; k <= steps; k++) {
    const f = f0 * (1 - spread + 2 * spread * k / steps), a = amplitudeAt(x, fs, f);
    if (a > best.amplitude) best = { amplitude: a, hz: f };
  }
  return best;
}
