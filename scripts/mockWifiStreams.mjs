// The Wi-Fi streams, the stream list and the screenshot of the firmware of GideonZ/1541ultimate#1223, for the mock
// server and for tests. The encoders follow doc/stream_formats.md of that firmware and share no code with src/wifiStream.ts.
import dgram from "node:dgram";
import { lookup } from "node:dns/promises";

export const PICTURE_WIDTH = 384;
export const PICTURE_LINES = 272;
const PICTURE_PAYLOAD = 1440;
const BLOCK_PAIRS = 384;
const FULL_PACKET = 1424;
const AUTO_TOLERANCE = 16;

const rotate = (value, by) => ((value << by) | (value >> (12 - by))) & 4095;

function start(percent, above, left, node, bitIndex) {
  if (percent !== 256) return percent;
  const a = (16 | above) >> (bitIndex + 1) === node;
  const b = (16 | left) >> (bitIndex + 1) === node;
  const i = (above >> bitIndex) & 1;
  const j = (left >> bitIndex) & 1;
  if (a && b && i !== j) return i ? 300 : 212;
  if (a) return i ? 480 : 32;
  if (b) return j ? 480 : 32;
  return 256;
}

const adapt = (percent, bit) => (bit
  ? Math.min(511, percent + Math.max(1, (511 - percent) >> 3))
  : Math.max(1, percent - Math.max(1, percent >> 3)));

/** The code of a picture with one colour number per pixel. Lines below the given ones have colour 0. */
export function encodePicture(indices) {
  const pixels = new Uint8Array(PICTURE_WIDTH * PICTURE_LINES);
  pixels.set(indices);
  const first = new Uint16Array(4096).fill(256);
  const second = new Uint16Array(4096).fill(256);
  const out = [];
  let low = 0;
  let range = 0xffffff;
  let cache = -1;
  let pending = 0;
  const shift = () => {
    if (low < 0xff0000 || low >= 0x1000000) {
      const carry = Math.floor(low / 0x1000000);
      if (cache >= 0) out.push((cache + carry) & 255);
      for (; pending > 0; pending -= 1) out.push((255 + carry) & 255);
      cache = (low >> 16) & 255;
    } else {
      pending += 1;
    }
    low = (low & 0xffff) << 8;
  };
  let above = new Uint8Array(PICTURE_WIDTH + 2);
  for (let y = 0; y < PICTURE_LINES; y += 1) {
    const line = new Uint8Array(PICTURE_WIDTH + 2);
    line.set(pixels.subarray(y * PICTURE_WIDTH, (y + 1) * PICTURE_WIDTH), 1);
    let left = 0;
    for (let x = 1; x <= PICTURE_WIDTH; x += 1) {
      const n = above[x];
      let a = left | (n << 4) | (above[x - 1] << 8);
      let b = left | (n << 4) | (above[x + 1] << 8);
      a ^= rotate(a, 1) ^ rotate(a, 9);
      b ^= rotate(b, 3) ^ rotate(b, 11);
      let node = 1;
      for (let bitIndex = 3; bitIndex >= 0; bitIndex -= 1) {
        const bit = (line[x] >> bitIndex) & 1;
        const p = start(first[a ^ node], n, left, node, bitIndex);
        const q = start(second[b ^ node], n, left, node, bitIndex);
        const bound = (range >> 9) * ((p + q) >> 1);
        if (bit) range = bound;
        else { low += bound; range -= bound; }
        while (range < 0x10000) { shift(); range <<= 8; }
        first[a ^ node] = adapt(p, bit);
        second[b ^ node] = adapt(q, bit);
        node = (node << 1) | bit;
      }
      left = line[x];
    }
    above = line;
  }
  for (let i = 0; i < 4; i += 1) shift();
  return Buffer.from(out);
}

/** The datagrams of one picture, numbered from `sequence`. */
export function picturePackets(code, frame, sequence = 0, height = PICTURE_LINES) {
  const count = Math.ceil(code.length / PICTURE_PAYLOAD);
  return Array.from({ length: count }, (_, index) => {
    const header = Buffer.alloc(12);
    header.writeUInt16LE((sequence + index) & 0xffff, 0);
    header.writeUInt16LE(frame & 0xffff, 2);
    header.writeUInt16LE(index | (index === count - 1 ? 0x8000 : 0), 4);
    header.writeUInt16LE(PICTURE_WIDTH, 6);
    header[8] = height / 2;
    header[9] = 4;
    header.writeUInt16LE(2, 10);
    return Buffer.concat([header, code.subarray(index * PICTURE_PAYLOAD, (index + 1) * PICTURE_PAYLOAD)]);
  });
}

function bitWriter() {
  const out = [];
  let held = 0;
  let count = 0;
  return {
    get bytes() { return out.length; },
    put(value, bits) { // the lowest bit first
      for (let i = 0; i < bits; i += 1) {
        held |= ((value >> i) & 1) << count;
        count += 1;
        if (count === 8) { out.push(held); held = 0; count = 0; }
      }
    },
    end() { if (count > 0) out.push(held); return Buffer.from(out); },
  };
}

/** The packets of one block of [left, right] pairs. `straight` is the prediction that the block before selected. */
export function encodeSoundBlock(pairs, { mode = "auto", block = 0, half = false, straight = [0, 0] } = {}) {
  const mono = mode === "mono" || (mode === "auto" && pairs.every(([l, r]) => Math.abs(r - l) <= AUTO_TOLERANCE));
  const flags = straight[0] | (mono ? 0 : straight[1] << 1) | (mono ? 4 : 0) | (half ? 8 : 0);
  const gain = [0, 0];
  const packets = [];
  const magnitude = (value) => (value >= 0 ? value : ~value);
  let bits = null;
  let index = 0;
  let channels = [];
  pairs.forEach(([left, right], n) => {
    if (!bits) {
      bits = bitWriter();
      bits.put(block & 0xffff, 16);
      bits.put(flags, 8);
      bits.put(n >> 1, 8);
      index = 0;
      channels = [0, 1].map(() => ({ before: 0, difference: 0, mean: 1024 }));
    }
    (mono ? [(left + right) >> 1] : [left, right - left]).forEach((value, c) => {
      const channel = channels[c];
      const d = value - channel.before;
      const second = index >= 2 ? d - channel.difference : d;
      channel.before = value;
      channel.difference = d;
      if (index >= 2) gain[c] += magnitude(d) - magnitude(second);
      const error = straight[c] ? second : d;
      const u = error >= 0 ? 2 * error : -2 * error - 1;
      const k = 32 - Math.clz32(channel.mean >> 4);
      const q = u >> k;
      if (q >= 8) { bits.put(255, 8); bits.put(u, 20); }
      else { bits.put((1 << q) - 1, q + 1); bits.put(u & ((1 << k) - 1), k); }
      channel.mean += u - (channel.mean >> 3);
    });
    index += 1;
    if (n + 1 === pairs.length || (n & 1 && bits.bytes >= FULL_PACKET)) {
      const packet = bits.end();
      packets.push(packet.length === 770 ? Buffer.concat([packet, Buffer.alloc(1)]) : packet); // 770 bytes are Ethernet sound
      bits = null;
    }
  });
  return { packets, straight: [gain[0] > 0 ? 1 : 0, !mono && gain[1] > 0 ? 1 : 0] };
}

/** The packets of the whole blocks in `pairs`, which have the rate that is sent. */
export function encodeSound(pairs, { mode = "auto", block = 0, half = false } = {}) {
  const size = half ? BLOCK_PAIRS / 2 : BLOCK_PAIRS;
  const packets = [];
  let straight = [0, 0];
  for (let at = 0; at + size <= pairs.length; at += size, block += 1) {
    const sent = encodeSoundBlock(pairs.slice(at, at + size), { mode, block, half, straight });
    packets.push(...sent.packets);
    straight = sent.straight;
  }
  return packets;
}

/** Test picture: a border around columns of 8 pixels that move by one column a frame. */
export function mockPicture(frame, lines = PICTURE_LINES) {
  const pixels = new Uint8Array(PICTURE_WIDTH * lines);
  for (let y = 0; y < lines; y += 1) {
    for (let x = 0; x < PICTURE_WIDTH; x += 1) {
      pixels[y * PICTURE_WIDTH + x] = x >= 32 && x < 352 && y >= 36 && y < lines - 36 ? (((x - 32) >> 3) + frame) & 15 : 14;
    }
  }
  return pixels;
}

const pictureCodes = new Map();
function codeOf(frame, lines) {
  const key = `${frame & 3} ${lines}`;
  if (!pictureCodes.has(key)) pictureCodes.set(key, encodePicture(mockPicture(frame & 3, lines)));
  return pictureCodes.get(key);
}

const packed = (pixels) => {
  const out = Buffer.alloc(pixels.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = pixels[2 * i] | (pixels[2 * i + 1] << 4);
  return out;
};

const SINGLE_HOST = "A WiFi stream needs a single host, not a multicast group or broadcast";
const NO_BLOCK = "The FPGA has no WiFi stream block";

/**
 * Behaviour of the device; a test changes the fields while the mock runs.
 * ethernet, wifi: the link is up and has an address. wiredArrives: false sends nothing over Ethernet, as to a host in another
 * network. listed: false makes it firmware without the stream list, Wi-Fi streams and screenshots. fpga: the FPGA has the Wi-Fi block. drop(stream, number): true loses that packet. mangle(stream, packet): what is sent.
 */
export function createWifiState(options = {}) {
  return {
    ethernet: true, wifi: true, wiredArrives: true, listed: true, fpga: true, lines: PICTURE_LINES, screenshot: true,
    drop: () => false, mangle: (_stream, packet) => packet, streams: { video: null, audio: null },
    // What a start over Wi-Fi answers after the firmware stopped the running stream: "ok", an error {status, text}, "none" (it runs, the
    // answer is lost) or "late" (the answer is lost, and the running stream is replaced lateMs later, or when the promise lateUntil resolves).
    startAnswer: () => "ok", lateMs: 500, lateUntil: null,
    // The same for a wired start, which leaves the running stream alone when it fails.
    wiredStartAnswer: () => "ok",
    // What a stop answers: "ok", an error {status, text}, which stops nothing, or "none" (it stops, the answer is lost).
    stopAnswer: (_stream, _link) => "ok",
    ...(options === true ? {} : options),
  };
}

/** Answers the calls that only this firmware has. `soundPair(index)` gives the pair that the wired stream has there. */
export function createWifiRoutes({ state, sendJson, soundPair, parseTarget }) {
  const running = {};
  let closed = false;
  const stop = (stream) => {
    if (!running[stream]) return;
    clearInterval(running[stream].timer);
    running[stream].socket.close();
    delete running[stream];
  };

  const emit = (stream, { host, port }, options) => {
    stop(stream);
    const wifi = state.wifiStreams;
    const socket = dgram.createSocket("udp4");
    socket.on("error", () => {});
    socket.send(Buffer.alloc(2), port, host); // the firmware asks for the address of the receiver in this way
    let number = 0;
    const send = (packet) => {
      if (!wifi.drop(stream, number)) socket.send(wifi.mangle(stream, packet, number), port, host);
      number += 1;
    };
    let frame = 0;
    let sequence = 0;
    let block = 0;
    let straight = [0, 0];
    const half = options.sampleRate === 24000;
    const sendPicture = () => {
      if (frame % options.frameInterval === 0) {
        const packets = picturePackets(codeOf(frame, wifi.lines), frame, sequence, wifi.lines);
        sequence = (sequence + packets.length) & 0xffff;
        packets.forEach(send);
      }
      frame += 1;
    };
    const startedAt = performance.now();
    const sendSound = () => {
      const due = Math.floor((performance.now() - startedAt) / 8) + 1;
      for (let burst = 0; block < due && burst < 25; burst += 1) {
        const size = half ? BLOCK_PAIRS / 2 : BLOCK_PAIRS;
        const pairs = Array.from({ length: size }, (_, i) => soundPair(half ? 2 * (block * size + i) : block * size + i));
        const sent = encodeSoundBlock(pairs, { mode: options.channelMode, block, half, straight });
        straight = sent.straight;
        sent.packets.forEach(send);
        block += 1;
      }
    };
    running[stream] = { socket, timer: stream === "video" ? setInterval(sendPicture, 20) : setInterval(sendSound, 8) };
  };

  const error = (res, status, text) => { sendJson(res, { errors: [text] }, status); return true; };

  async function start(stream, params, res) {
    const allowed = stream === "video" ? ["ip", "palette", "frame_interval"] : ["ip", "channel_mode", "sample_rate"];
    const unknown = [...params.keys()].find((name) => !["ip", "palette", "frame_interval", "channel_mode", "sample_rate"].includes(name));
    if (unknown) return error(res, 400, `Function start_wifi does not have parameter ${unknown}`);
    if (!params.get("ip")) return error(res, 400, "Function start_wifi requires parameter ip");
    if (stream === "debug") return error(res, 400, "The debug stream is sent over Ethernet only");
    const wifi = state.wifiStreams;
    const options = {
      palette: Number(params.get("palette") ?? 0), frameInterval: Number(params.get("frame_interval") ?? 1),
      channelMode: params.get("channel_mode") ?? "auto", sampleRate: Number(params.get("sample_rate") ?? 48000),
    };
    if ([...params.keys()].some((name) => !allowed.includes(name)) || !(options.frameInterval >= 1 && options.frameInterval <= 255)
      || !["auto", "stereo", "mono"].includes(options.channelMode) || ![24000, 48000].includes(options.sampleRate) || ![0, 1].includes(options.palette)) {
      return error(res, 400, "Invalid stream option");
    }
    if (!wifi.fpga) return error(res, 501, NO_BLOCK);
    if (!wifi.wifi) return error(res, 503, "WiFi link is down or has no IP address");
    const target = parseTarget(params.get("ip"), stream === "video" ? 11000 : 11001);
    try { target.host = (await lookup(target.host, { family: 4 })).address; } catch { return error(res, 404, "Network Host Resolve Error"); }
    const octet = Number(target.host.split(".")[0]);
    if (octet >= 224) return error(res, 400, SINGLE_HOST);
    const answer = wifi.startAnswer(stream, params.get("ip"));
    if (answer === "late") {
      res.destroy();
      await (wifi.lateUntil ?? new Promise((resolve) => setTimeout(resolve, wifi.lateMs)));
      if (closed) return true;
    }
    // The firmware stops the running stream before it starts the new one, and can fail in between.
    stop(stream);
    wifi.streams[stream] = null;
    if (typeof answer === "object") return error(res, answer.status, answer.text);
    wifi.streams[stream] = { receiver: `${target.host}:${target.port}`, ...options };
    state.streamActionLog.push({ action: "start_wifi", stream, target: params.get("ip"), query: params.toString() });
    emit(stream, target, options);
    if (answer === "none") res.destroy();
    if (res.destroyed) return true;
    sendJson(res, { errors: [] });
    return true;
  }

  function list() {
    const wifi = state.wifiStreams;
    return ["video", "audio", "debug"].flatMap((stream) => {
      const wired = state.streams[stream];
      const over = wifi.streams[stream];
      const sound = { sample_rate: 48000, channel_mode: "stereo" };
      const wiredReceiver = () => {
        const { host, port } = parseTarget(wired.target, { video: 11000, audio: 11001, debug: 11002 }[stream]);
        return `${/^[\d.]+$/.test(host) ? host : wired.address}:${port}`;
      };
      return [
        ...(wired?.active ? [{
          stream, interface: "ethernet", source_ip: "127.0.0.1", ip: wiredReceiver(), stops_in_ms: 0,
          ...(stream === "video" ? { encoding: "raw", frame_interval: 1, palette: 0 } : stream === "audio" ? { encoding: "pcm", ...sound } : { bus_mode: "6510" }),
        }] : []),
        ...(over ? [{
          stream, interface: "wifi", source_ip: "127.0.0.1", ip: over.receiver, stops_in_ms: 0,
          ...(stream === "video" ? { encoding: "context", frame_interval: over.frameInterval, palette: over.palette }
            : { encoding: "rice", sample_rate: over.sampleRate, channel_mode: over.channelMode }),
        }] : []),
      ];
    });
  }

  if (state.wifiStreams) {
    /** What another client does: the stream goes to `receiver` from now on. */
    state.wifiStreams.redirect = (stream, receiver, options) => { stop(stream); state.wifiStreams.streams[stream] = { receiver, ...options }; };
  }
  return {
    stopAll() { closed = true; stop("video"); stop("audio"); },
    /** Returns true when it answered the request. */
    handle(method, url, res) {
      const wifi = state.wifiStreams;
      if (!wifi) return false;
      const { pathname, searchParams } = new URL(url, "http://mock.local");
      if (!wifi.listed && !(method === "PUT" && /:(start|stop)$/.test(pathname))) return false;
      if (method === "GET" && pathname === "/v1/streams") { sendJson(res, { streams: list(), errors: [] }); return true; }
      if (method === "GET" && pathname === "/v1/machine:screenshot") {
        const format = searchParams.get("format") ?? "png";
        if (!["png", "raw"].includes(format)) return error(res, 400, "Format must be png or raw");
        if (!wifi.fpga) return error(res, 501, NO_BLOCK);
        if (!wifi.screenshot) return error(res, 503, "The screenshot did not complete in time");
        state.screenshots = (state.screenshots ?? 0) + 1;
        res.setHeader("Content-Type", format === "raw" ? "application/octet-stream" : "image/png");
        res.end(typeof wifi.screenshot === "object" ? wifi.screenshot : packed(mockPicture(0, wifi.lines)));
        return true;
      }
      const match = /^\/v1\/streams\/([^:]+):(start|stop|start_wifi|stop_wifi)$/.exec(pathname);
      if (!match || method !== "PUT") return false;
      const [, stream, action] = match;
      if (action === "start") {
        if (!wifi.ethernet) return error(res, 503, "Wired Ethernet link is down or has no IP address");
        const answer = wifi.wiredStartAnswer(stream, searchParams.get("ip"));
        if (typeof answer === "object") return error(res, answer.status, answer.text);
        if (answer === "none") res.destroy();
        return false;
      }
      if (action === "start_wifi") { void start(stream, searchParams, res); return true; }
      if (action === "stop_wifi" && stream === "debug") return error(res, 400, "The debug stream is sent over Ethernet only");
      const stopped = wifi.stopAnswer(stream, action === "stop" ? "ethernet" : "wifi");
      if (typeof stopped === "object") return error(res, stopped.status, stopped.text);
      if (stopped === "none") res.destroy();
      if (action === "stop") return false;
      stop(stream);
      wifi.streams[stream] = null;
      state.streamActionLog.push({ action: "stop_wifi", stream });
      if (!res.destroyed) sendJson(res, { errors: [] });
      return true;
    },
  };
}
