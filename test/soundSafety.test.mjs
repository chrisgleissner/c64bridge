// Sound that is read wrongly is loud noise, which can damage hearing. A quiet tone goes through every disturbance that a
// capture can meet, and no sample of the result may be louder than the tone by more than the margin of src/soundGate.ts.
import dgram from "node:dgram";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { SoundGate, readSoundPacket } from "../src/soundGate.js";
import { forgetUserStream } from "../src/streamTargets.js";
import { PLAIN_SOUND_BYTES, WifiSoundRecorder, fillSoundGap } from "../src/wifiStream.js";
import { encodePicture, encodeSound, encodeSoundBlock, mockPicture, picturePackets } from "../scripts/mockWifiStreams.mjs";

const PEAK = 300;
/** Twice as loud and 64 units: what a packet may exceed the sound around it by. */
const LIMIT = 2 * PEAK + 64;
const WIRED_ADDRESS = "127.0.0.4";
const WIFI_ADDRESS = "127.0.0.3";
const tone = (n, peak = PEAK, hertz = 440) => { const v = Math.round(peak * Math.sin((2 * Math.PI * hertz * n) / 48000)) + 0; return [v, Math.round(v / 2) + 0]; };
const pairs = (count, from = 0, peak, hertz) => Array.from({ length: count }, (_, n) => tone(from + n, peak, hertz));
const loudest = (samples) => samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);

function random(seed) {
  let state = seed;
  return (below) => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return Math.floor((state / 0x80000000) * below); };
}
const noise = (next, length) => Buffer.from(Array.from({ length }, () => next(256)));

function wiredPacket(number, peak, hertz) {
  const packet = Buffer.alloc(PLAIN_SOUND_BYTES);
  packet.writeUInt16LE(number & 0xffff, 0);
  pairs(192, 192 * number, peak, hertz).flat().forEach((sample, index) => packet.writeInt16LE(sample, 2 + 2 * index));
  return packet;
}
const wifiPackets = (() => {
  const made = new Map();
  return (block) => {
    if (!made.has(block % 1000)) made.set(block % 1000, encodeSoundBlock(pairs(384, 384 * block), { block, mode: "stereo" }).packets);
    return made.get(block % 1000);
  };
})();
const flipped = (packet, bit) => { const copy = Buffer.from(packet); copy[bit >> 3] ^= 1 << (bit & 7); return copy; };
const numbered = (packet, number) => { const copy = Buffer.from(packet); copy.writeUInt16LE(number & 0xffff, 0); return copy; };

/** A Wi-Fi packet that would have the size of a wired one, so it has one more byte. Read as plain sound it is full-scale noise. */
const packed771 = (() => {
  for (let peak = 8_000; peak < 32_000; peak += 25) {
    const next = random(peak);
    const [packet] = encodeSoundBlock(Array.from({ length: 384 }, () => { const value = next(2 * peak) - peak; return [value, value]; }), { mode: "mono" }).packets;
    if (packet.length === PLAIN_SOUND_BYTES + 1) return packet;
  }
  throw new Error("no packet of 771 bytes found");
})();
const packed770 = packed771.subarray(0, PLAIN_SOUND_BYTES);
const picture = picturePackets(encodePicture(mockPicture(0)), 1)[0];
const rawPicture = (() => { const packet = Buffer.alloc(780, 0x9e); packet.writeUInt16LE(384, 6); packet[8] = 4; packet[9] = 4; packet.writeUInt16LE(0, 10); return packet; })();

/**
 * A device with a real sender on each interface. `packets(link, number)` gives what is sent for one packet number: buffers from
 * the interface of the stream, or [address, buffer]. `before`: a capture on that link comes first, and its packets do not stop.
 */
async function capture({ packets, listed = true, count = 384 * 40, address, encoding, before, stream }) {
  const senders = {};
  for (const from of [WIRED_ADDRESS, WIFI_ADDRESS]) {
    senders[from] = dgram.createSocket("udp4");
    await new Promise((resolve) => senders[from].bind(0, from, resolve));
  }
  const running = new Map();
  const ports = [];
  let stopped = true;
  const sending = new Set();
  const start = (link) => async (stream, target) => {
    const [host, port] = target.split(":");
    ports.push(port);
    running.set(link, target);
    stopped = false;
    const own = link === "wifi" ? WIFI_ADDRESS : WIRED_ADDRESS;
    void (async () => {
      const from = performance.now();
      for (let number = 0; !stopped && (running.get(link) === target || sending.has(target)) && number < 4_000;) {
        // One number each millisecond, also when this computer is busy.
        for (let left = 8; left > 0 && number <= performance.now() - from; left -= 1, number += 1) {
          for (const each of packets(link, number)) {
            const [address, data] = Array.isArray(each) ? each : [own, each];
            senders[address].send(data, Number(port), host);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();
    return { success: true };
  };
  const stop = (link) => async () => { running.delete(link); return { success: true }; };
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({
    type: "c64u", streamStart: start("ethernet"), streamStop: stop("ethernet"), async configGet() { return {}; },
    ...(listed ? {
      streamStartWifi: start("wifi"), streamStopWifi: stop("wifi"),
      async streamsList() {
        return { streams: [...running].map(([link, ip]) => ({ stream: "audio", interface: link, ip, source_ip: address ?? (link === "wifi" ? WIFI_ADDRESS : WIRED_ADDRESS), encoding: encoding === undefined ? (link === "wifi" ? "rice" : "pcm") : encoding })) };
      },
    } : {}),
  });
  try {
    // What captureSamples does, with a deadline that a busy computer keeps as well.
    const take = async (stream = {}) => client.captureC64uAudioSamples(await client.facadePromise, () => count, { stream, timeoutMs: 20_000 });
    if (before) {
      await take({ interface: before });
      sending.add(`127.0.0.1:${ports[0]}`);
    }
    return { ports, result: await take(stream) };
  } finally {
    stopped = true;
    for (const sender of Object.values(senders)) await new Promise((resolve) => sender.close(resolve));
    for (const link of ["ethernet", "wifi"]) forgetUserStream("audio", link);
  }
}
const quiet = ({ result }, limit = PEAK) => {
  assert.ok(loudest(result.samples) <= limit, `${loudest(result.samples)}: louder than ${limit}`);
  assert.ok(loudest(result.samples) >= PEAK - 5, "the tone is there");
  return result;
};

test("only Ethernet reads a packet of 770 bytes", () => {
  assert.ok(loudest(readSoundPacket(packed770, "ethernet").samples) > 20_000);
  assert.equal(readSoundPacket(packed770, "wifi"), null);
  assert.equal(readSoundPacket(packed771, "ethernet"), null);
  assert.ok(readSoundPacket(packed771, "wifi"));
});

test("Ethernet packets do not look like an unknown Wi-Fi sound format", () => {
  const gate = new SoundGate("wifi");
  for (let number = 0; number < 16; number += 1) {
    const packet = wiredPacket(number);
    packet[2] = 0x20;
    assert.deepEqual(gate.take(packet), []);
  }
  assert.equal(gate.unknownFormat, null);
});

test("two consecutive 770-byte junk packets do not start Ethernet sound", () => {
  const gate = new SoundGate("ethernet");
  for (const number of [9000, 9001]) {
    assert.deepEqual(gate.take(numbered(Buffer.alloc(770, 0x7f), number)), []);
  }
  for (const number of [0, 1]) assert.deepEqual(gate.take(wiredPacket(number)), []);
  const packets = gate.take(wiredPacket(2));
  assert.deepEqual(packets.map((packet) => packet.number), [0, 1, 2]);
  assert.equal(gate.rejected, 2);
});

const next = random(1);
const wired = {
  "packed packets from the same address": (number) => [numbered(packed771, number), wiredPacket(number)],
  "packets of other lengths": (number) => [wiredPacket(number).subarray(0, 769), Buffer.concat([wiredPacket(number), Buffer.of(1)]), numbered(packed770, number).subarray(0, 768), wiredPacket(number), Buffer.alloc(3, 255)],
  "picture and debug packets": (number) => [numbered(picture, number), numbered(rawPicture, number), wiredPacket(number), numbered(Buffer.alloc(1444, 0xa7), number)],
  "random packets": (number) => [wiredPacket(number), ...Array.from({ length: number < 4 ? 0 : 20 }, (_, i) => { const packet = noise(next, i % 2 ? PLAIN_SOUND_BYTES : 3 + next(1_400)); return numbered(packet, number + 1_000 + next(60_000)); })],
  "single loud packets with any number": (number) => (number % 5 === 4 ? [numbered(packed770, number + 3 + next(500))] : [wiredPacket(number)]),
};
for (const [name, packets] of Object.entries(wired)) {
  test(`over Ethernet: ${name} are not in the sound`, async () => {
    quiet(await capture({ packets: (_link, number) => packets(number), stream: { interface: "ethernet" } }));
  });
}

const wifi = {
  "late packets of the Ethernet link": (number) => [[WIRED_ADDRESS, numbered(wiredPacket(number, 20_000), number)], ...wifiPackets(number), [WIRED_ADDRESS, numbered(packed770, number + 1)]],
  "plain packets from the same address": (number) => [wiredPacket(number, 20_000), ...wifiPackets(number)],
  "packets that were cut to 770 bytes or less": (number) => [numbered(encodeSoundBlock(pairs(384, 0, 25_000, 3_000), { mode: "stereo" }).packets[0], number).subarray(0, 770 - (number % 3)), ...wifiPackets(number)],
  "picture packets": (number) => [numbered(picture, number), ...wifiPackets(number)],
  "random packets": (number) => [...wifiPackets(number), ...Array.from({ length: 20 }, () => { const packet = noise(next, 4 + next(1_430)); packet[2] &= 7; packet[3] = 0; return numbered(packet, number + 1); })],
  "loud packets with a number that does not fit": (number) => (number % 5 === 4 ? [numbered(packed770, number + 3 + next(500))] : wifiPackets(number)),
  "a loud packet in the place of a quiet one": (number) => (number % 7 === 6 ? [numbered(packed770, number)] : wifiPackets(number)),
};
for (const [name, packets] of Object.entries(wifi)) {
  test(`over Wi-Fi: ${name} are not in the sound`, async () => {
    const result = quiet(await capture({ packets: (_link, number) => packets(number), stream: { interface: "wifi" } }));
    if (/loud packet/.test(name)) assert.ok(result.loss.packetsRejected > 0 || result.loss.packetsLost > 0);
  });
}

test("over Wi-Fi: a changed bit in a packet makes no loud sound", async () => {
  const result = quiet(await capture({ packets: (_link, number) => wifiPackets(number).map((packet) => (number % 3 === 2 ? flipped(packet, 32 + next(8 * (packet.length - 4))) : packet)), stream: { interface: "wifi" } }), LIMIT);
  assert.ok(result.loss.packetsLost > 0);
});

test("[A:TOOL-766m] a changed bit at any place, and several of them, stay within the limit", () => {
  const change = random(5);
  let loud = 0;
  let cases = 0;
  const run = (damage) => {
    const gate = new SoundGate("wifi");
    const recorder = new WifiSoundRecorder(384 * 5, 48000);
    for (let block = 0; block < 6; block += 1) {
      for (const packet of wifiPackets(block)) for (const sound of gate.take(block === 3 ? damage(packet) : packet)) recorder.add(sound.packed);
    }
    cases += 1;
    loud = Math.max(loud, loudest(recorder.samples()));
  };
  const bits = 8 * wifiPackets(3)[0].length;
  for (let bit = 16; bit < bits; bit += 3) run((packet) => flipped(packet, bit));
  for (let i = 0; i < 1_000; i += 1) run((packet) => { let copy = packet; for (let n = 2 + change(6); n > 0; n -= 1) copy = flipped(copy, 16 + change(bits - 16)); return copy; });
  assert.ok(cases > 1_700);
  assert.ok(loud <= LIMIT, `${loud}`);
});

for (const [hertz, peak] of [[1_067, 8_000], [440, 30_000], [50, 20_000]]) {
  test(`a tone of ${hertz} Hz at peak ${peak} comes over both links without a missing packet`, async () => {
    const plain = await capture({ packets: (_link, number) => [wiredPacket(number, peak, hertz)], stream: { interface: "ethernet" } });
    assert.equal(plain.result.loss, undefined);
    assert.ok(loudest(plain.result.samples) >= peak * 0.98);
    const packed = await capture({ packets: (_link, block) => encodeSoundBlock(pairs(384, 384 * block, peak, hertz), { block, mode: "stereo" }).packets, stream: { interface: "wifi" } });
    assert.deepEqual([packed.result.loss.packetsLost, packed.result.loss.packetsRejected], [0, 0]);
  });
}

test("a stream that starts again, loses packets and starts at another number stays quiet", async () => {
  for (const link of ["ethernet", "wifi"]) {
    const packets = (_link, number) => {
      if (number % 11 === 5) return [];
      const at = number < 40 ? number : number + 30_000;
      return link === "wifi" ? wifiPackets(at) .map((packet) => numbered(packet, at)) : [wiredPacket(at)];
    };
    quiet(await capture({ packets, stream: { interface: link } }));
  }
});

test("another sample rate or an unknown format in the middle of a capture ends it with an error", async () => {
  const half = encodeSound(pairs(192 * 60), { half: true, mode: "stereo" });
  await assert.rejects(() => capture({ packets: (_link, number) => (number < 20 ? wifiPackets(number) : [half[Math.min(number, 59)]]), stream: { interface: "wifi" } }), /sample rate of the audio stream changed/);
  await assert.rejects(() => capture({ packets: (_link, number) => (number < 20 ? wifiPackets(number) : [numbered(Buffer.alloc(800, 0x20), number)]), stream: { interface: "wifi" } }), /sound in format 2/);
  const mono = quiet(await capture({ packets: (_link, number) => (number % 20 < 10 ? wifiPackets(number) : encodeSoundBlock(pairs(384, 384 * number), { block: number, mode: "mono" }).packets), stream: { interface: "wifi" } }));
  assert.equal(mono.loss.packetsLost, 0, "a change of the channel mode is part of the format");
});

test("each start has its own port, and nothing of the start before is in the sound", async () => {
  const late = await capture({ packets: (link, number) => (link === "ethernet" ? [] : [[WIRED_ADDRESS, numbered(wiredPacket(number, 20_000), number)], ...wifiPackets(number)]) });
  assert.equal(quiet(late).interface, "wifi");
  assert.equal(new Set(late.ports).size, 2);
});

test("sound from an address that is not the one in the list is not used, and the error says why", async () => {
  for (const link of ["ethernet", "wifi"]) {
    await assert.rejects(() => capture({ address: "127.0.0.9", packets: (_link, number) => (link === "wifi" ? wifiPackets(number) : [wiredPacket(number)]), stream: { interface: link } }),
      new RegExp(`Ignored sound packets from ${link === "wifi" ? WIFI_ADDRESS : WIRED_ADDRESS}.*lists 127\\.0\\.0\\.9`));
  }
});

test("[A:TOOL-766n] when both links have the same address, late packets of the link before are not in the sound", async () => {
  const loud = (link, number) => (link === "wifi" ? [[WIRED_ADDRESS, numbered(packed771, number)]] : [[WIRED_ADDRESS, wiredPacket(number, 20_000)]]);
  const captured = await capture({ address: WIRED_ADDRESS, before: "wifi", stream: { interface: "ethernet" }, packets: (link, number) => (link === "wifi" ? loud(link, number) : [wiredPacket(number)]) });
  assert.equal(quiet(captured).loss, undefined);
  assert.equal(new Set(captured.ports).size, 2);
  const back = await capture({ address: WIRED_ADDRESS, before: "ethernet", stream: { interface: "wifi" }, packets: (link, number) => (link === "ethernet" ? loud(link, number) : wifiPackets(number).map((packet) => [WIRED_ADDRESS, packet])) });
  assert.deepEqual([quiet(back).loss.packetsLost, back.result.loss.packetsRejected], [0, 0]);
  assert.equal(new Set(back.ports).size, 2);
});

test("ten starts in a row have different ports, also when the system gives the same one again", async () => {
  const client = new C64Client("http://127.0.0.1:1");
  const bind = client.bindCaptureSocket.bind(client);
  let first = 0;
  let again = false;
  client.bindCaptureSocket = async (socket, address) => {
    // Every start gets the port of the first one first.
    again = first > 0 && !again;
    if (again) return new Promise((resolve) => socket.bind(first, address, resolve));
    await bind(socket, address);
    first ||= socket.address().port;
  };
  const targets = [];
  client.facadePromise = Promise.resolve({
    type: "c64u", async configGet() { return {}; }, async streamStop() { return { success: true }; },
    async streamStart(_stream, target) { targets.push(target); throw new Error("no start"); },
  });
  for (let i = 0; i < 10; i += 1) await assert.rejects(() => client.captureSamples({ count: 384 }), /no start/);
  assert.equal(new Set(targets).size, 10, String(targets));
});

test("[A:TOOL-766q] a port to which the device still sends a stream is not used, also not when a program that was killed left it", async () => {
  const client = new C64Client("http://127.0.0.1:1");
  const bind = client.bindCaptureSocket.bind(client);
  const targets = [];
  // The port of the program that was killed. The system gives it to the capture.
  const port = await new Promise((resolve) => { const socket = dgram.createSocket("udp4"); socket.bind(0, "127.0.0.1", () => { const bound = socket.address().port; socket.close(() => resolve(bound)); }); });
  let first = true;
  client.bindCaptureSocket = async (socket, address) => {
    if (!first) return bind(socket, address);
    first = false;
    return new Promise((resolve) => socket.bind(port, address, resolve));
  };
  client.facadePromise = Promise.resolve({
    type: "c64u", async configGet() { return {}; }, async streamStop() { return { success: true }; }, async streamStopWifi() { return { success: true }; },
    async streamsList() { return { streams: [{ stream: "audio", interface: "wifi", source_ip: WIRED_ADDRESS, ip: `127.0.0.1:${port}`, encoding: "rice" }] }; },
    async streamStart(_stream, target) { targets.push(target); throw new Error("no start"); }, async streamStartWifi() { throw new Error("no start"); },
  });
  await assert.rejects(() => client.captureSamples({ count: 384, stream: { interface: "ethernet" } }), /no start/);
  assert.equal(targets.length, 1);
  assert.notEqual(targets[0], `127.0.0.1:${port}`);
});

test("[A:TOOL-766o] sound in an encoding that the list names otherwise, or not at all, is not used", async () => {
  for (const [link, encoding, said] of [["ethernet", "rice", 'format "rice"'], ["wifi", "pcm", 'format "pcm"'], ["wifi", "opus", 'format "opus"'], ["ethernet", null, "does not say how"]]) {
    await assert.rejects(() => capture({ encoding, packets: (_link, number) => (link === "wifi" ? wifiPackets(number) : [wiredPacket(number)]), stream: { interface: link } }), new RegExp(said));
  }
});

test("firmware without the list has plain sound only, and other lengths are left out", async () => {
  const captured = await capture({ listed: false, packets: (_link, number) => [numbered(packed770, number).subarray(0, 700), wiredPacket(number)] });
  assert.equal(quiet(captured).loss.packetsLost, 0);
});

test("a packet is read right at an odd offset, and the buffer of the socket can be used again", () => {
  for (const [link, packets] of [["ethernet", (number) => [wiredPacket(number)]], ["wifi", wifiPackets]]) {
    const gate = new SoundGate(link);
    const shared = Buffer.alloc(3_000);
    const got = [];
    for (let number = 0; number < 8; number += 1) {
      for (const packet of packets(number)) {
        packet.copy(shared, 1 + (number % 3));
        got.push(...gate.take(shared.subarray(1 + (number % 3), 1 + (number % 3) + packet.length)));
        shared.fill(0x7f);
      }
    }
    assert.ok(got.length >= 7);
    const samples = got.flatMap((packet) => [...packet.samples]);
    assert.deepEqual(samples, pairs(samples.length / 2).flat());
  }
});

test("the second part of a block is read only for stereo at 48 kHz and to the end of its block, and a gap before the first sound is not filled", () => {
  const [whole] = encodeSoundBlock(pairs(384), { mode: "stereo" }).packets;
  const second = (packet, half) => { const copy = Buffer.from(packet); copy[3] = half; return copy; };
  assert.equal(readSoundPacket(second(whole, 1), "wifi"), null);
  for (const options of [{ mode: "mono" }, { mode: "stereo", half: true }]) {
    const size = options.half ? 192 : 384;
    const { packets } = encodeSoundBlock(pairs(size), options);
    assert.ok(readSoundPacket(packets[0], "wifi"));
    assert.equal(readSoundPacket(second(packets[0], 1), "wifi"), null);
  }
  const divided = encodeSoundBlock(Array.from({ length: 384 }, () => [next(60_000) - 30_000, next(60_000) - 30_000]), { mode: "stereo" }).packets;
  assert.equal(divided.length, 2);
  const recorder = new WifiSoundRecorder(1_000, 48000);
  recorder.add(readSoundPacket(divided[1], "wifi").packed);
  assert.equal(recorder.loss.filledPairs, 0);
  assert.equal(recorder.pairs, 384 - 2 * divided[1][3]);
});

test("the fill of a gap is never louder than the sound around it, and does not wrap at full scale", () => {
  const change = random(9);
  for (let round = 0; round < 60; round += 1) {
    const peak = [300, 32_767, 8_000][round % 3];
    const sound = (length) => Int16Array.from({ length: 2 * length }, () => (round % 2 ? (change(2) ? peak : -peak - (peak === 32_767 ? 1 : 0)) : change(2 * peak) - peak));
    const history = sound([0, 10, 500, 2_000, 5_000][round % 5]);
    const after = sound(384);
    const rate = round % 4 ? 48000 : 24000;
    // The sound becomes quieter 20 ms before the gap, and the right channel more so.
    const last = 2 * Math.min(rate / 50, history.length / 2);
    for (let i = history.length - last; i < history.length; i += 1) history[i] = Math.trunc(history[i] / (i % 2 ? 40 : 10));
    const { fill, next: joined } = fillSoundGap(history, 1 + change(3_000), after, rate);
    for (const side of [0, 1]) {
      const of = (samples) => loudest(samples.filter((_, index) => index % 2 === side));
      assert.ok(of(fill) <= of(history.slice(history.length - last)), `${of(fill)} from ${of(history.slice(history.length - last))}`);
    }
    assert.ok(loudest(joined) <= Math.max(loudest(history), loudest(after)));
    for (let i = 0; i < 384; i += 1) if (joined[i] !== after[i]) assert.ok(Math.sign(joined[i]) === Math.sign(after[i]) || Math.abs(joined[i]) <= Math.max(loudest(history), Math.abs(after[i])));
  }
});
