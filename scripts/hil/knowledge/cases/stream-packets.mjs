// UDP data streams of the Ultimate 64 (data/ultimate/hardware.md "Data streams", STRM-014 to STRM-017). The case starts the
// video and the audio stream towards a host socket with `PUT /v1/streams/{video|audio}:start?ip=<host>:<port>`, decodes the
// datagrams by the documented layout and stops both streams in every case (also after a failure). The packets are
// parsed here, not with src/streamCapture.ts, so the layout of the document is checked against the device and not
// against the client that was written from it.
//  - STRM-014: video header fields (sequence u16, frame u16, line u16 with bit 15 = last packet, pixels per line u16, lines
//    per packet u8, bits per pixel u8, encoding u16) give complete frames: lines 0, 4, ... in order, the last-packet bit on
//    the final packet only, consecutive sequence numbers and a frame number that rises by one per frame.
//  - STRM-015: geometry (384 x 272, 4 bpp, 68 packets of 4 lines, 780 bytes, encoding 0) and the frame rate (the slope of the
//    frame number over the host's arrival time).
//  - STRM-016: audio packet (2-byte sequence, 192 stereo frames of signed 16-bit samples) and the sample rate (the slope of the
//    sequence number over arrival time times 192), while a SID tone plays.
//  - STRM-017: after each start one 2-byte datagram 00 00 from a source port other than the data port.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { frameFailures, groupFrames, listen, localAddressFor, parseVideoHeader, slope, unwrap16 } from "../streams.mjs";

const DOC = path.join(REPO, "data/ultimate/hardware.md");

/** What the served text states for the streams: geometry, frame rate, audio layout and rate. */
export function parseStreamText(text) {
  const line = (id) => text.split("\n").find((s) => s.includes(`A:${id} `)) ?? "";
  const need = (m, what) => { if (!m) throw new Error(`${what} missing from the served text`); return m; };
  const g = need(/Measured U64: (\d+)x(\d+) pixels, (\d+) bpp, (\d+) packets of (\d+) lines \((\d+) bytes\), (\d+(?:\.\d+)?) frames per second \(to within 0\.02 percent\), encoding (\d+)/.exec(line("STRM-015")), "STRM-015 geometry");
  const a = need(/Audio packet: (\d+)-byte sequence, then (\d+) stereo frames of signed (\d+)-bit samples, ([\d,]+(?:\.\d+)?) Hz on PAL \(to within 0\.02 percent\)/.exec(line("STRM-016")), "STRM-016 audio");
  const h = need(/Video header \((\d+) bytes/.exec(line("STRM-014")), "STRM-014 header");
  const d = need(/sends one (\d+)-byte datagram `([0-9a-f ]+)` from another source port/.exec(line("STRM-017")), "STRM-017 datagram");
  return {
    header: Number(h[1]),
    geometry: { pixels: Number(g[1]), height: Number(g[2]), bpp: Number(g[3]), packets: Number(g[4]), lpp: Number(g[5]), bytes: Number(g[6]), enc: Number(g[8]) },
    fps: Number(g[7]),
    audio: { seqBytes: Number(a[1]), frames: Number(a[2]), bits: Number(a[3]), hz: Number(a[4].replace(/,/g, "")) },
    hello: { bytes: Number(d[1]), payload: d[2].split(" ").map((x) => parseInt(x, 16)) },
  };
}

const TONE = `${BASIC_STUB}
start: sei
 lda #$0f
 sta $d418
 lda #$00
 sta $d405
 lda #$f0
 sta $d406
 lda #$45
 sta $d400
 lda #$1d
 sta $d401
 lda #$21
 sta $d404
hang: jmp hang
`;

export default {
  assertions: ["A:STRM-014", "A:STRM-015", "A:STRM-016", "A:STRM-017"],
  targets: ["u64"],
  description: "Video and audio stream datagrams: header layout, geometry, frame and sample rate, and the 2-byte datagram after each start",
  timeoutMs: 240_000,
  async run(ctx) {
    const doc = parseStreamText(fs.readFileSync(DOC, "utf8"));
    const me = await localAddressFor(HOSTS.u64);
    const info0 = (await ctx.rest("GET", "/v1/info")).json?.product;
    const socks = [];
    const started = new Set();
    const put = async (verb, kind, port) => {
      const r = await ctx.rest("PUT", `/v1/streams/${kind}:${verb}${verb === "start" ? `?ip=${me}:${port}` : ""}`);
      if (r.status !== 200) throw new Error(`${kind}:${verb}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    };
    // The device sends the 2-byte datagram first. If its ARP entry for this host has expired, lwIP sends an ARP request and
    // drops that datagram (STRM-017). A start and stop of the stream before each group renews the entry (ARP entries last
    // minutes; a group lasts about a minute), so the measured starts see a warm entry.
    const warmUp = async (kind) => {
      const L = await listen(); socks.push(L.s);
      started.add(kind);
      await put("start", kind, L.port);
      await ctx.sleep(1500);
      await put("stop", kind); started.delete(kind);
      await ctx.sleep(500);
      L.s.close(); socks.pop();
    };
    try {
      await ctx.runPrg(TONE);
      await ctx.sleep(1500);

      // ---- video: three captures of 8 s for the layout, eight of 1.2 s for the datagram after the start
      const videoRuns = [];
      await warmUp("video");
      for (let k = 0; k < 11; k++) {
        const L = await listen(); socks.push(L.s);
        started.add("video");
        await put("start", "video", L.port);
        await ctx.sleep(k < 3 ? 8000 : 1200);
        await put("stop", "video"); started.delete("video");
        await ctx.sleep(500);
        const after = L.got.length;
        await ctx.sleep(700);
        L.s.close(); socks.pop();
        videoRuns.push({ got: L.got, strayAfterStop: L.got.length - after });
      }
      // ---- audio: one 40 s capture for the rate, two of 3 s, eight of 1.2 s for the datagram after the start
      const audioRuns = [];
      await warmUp("audio");
      for (const ms of [40_000, 3000, 3000, ...Array(8).fill(1200)]) {
        const L = await listen(); socks.push(L.s);
        started.add("audio");
        await put("start", "audio", L.port);
        await ctx.sleep(ms);
        await put("stop", "audio"); started.delete("audio");
        await ctx.sleep(500);
        const after = L.got.length;
        await ctx.sleep(700);
        L.s.close(); socks.pop();
        audioRuns.push({ got: L.got, strayAfterStop: L.got.length - after });
      }

      // ---- evaluate
      const V = doc.geometry;
      const videoStats = videoRuns.map((run) => {
        const hello = run.got.filter((d) => d.msg.length < 12);
        const data = run.got.filter((d) => d.msg.length >= 12).map((d) => ({ ...d, h: parseVideoHeader(d.msg) }));
        const frames = groupFrames(data);
        // The first and the last frame of a capture are partial: the stream starts and stops inside a frame.
        const whole = frames.slice(1, -2);
        const failures = whole.flatMap((fr) => frameFailures(fr, V));
        const complete = whole.filter((fr) => frameFailures(fr, V).length === 0);
        const nums = whole.map((fr) => fr.frame);
        const consecutive = nums.every((n, i) => i === 0 || n === ((nums[i - 1] + 1) & 0xffff));
        const x = complete.map((fr) => fr.packets[0].t / 1000), y = unwrap16(complete.map((fr) => fr.frame));
        return { hello, dataPorts: new Set(data.map((d) => d.port)), frames: frames.length, whole: whole.length, complete: complete.length, failures, consecutive, fps: complete.length > 10 ? slope(x, y) : NaN, strayAfterStop: run.strayAfterStop, sizes: [...new Set(data.map((d) => d.msg.length))] };
      });
      ctx.observe("video", videoStats.map((v) => ({ ...v, hello: v.hello.map((d) => ({ port: d.port, hex: d.msg.toString("hex") })), dataPorts: [...v.dataPorts], failures: v.failures.slice(0, 5) })));
      const audioStats = audioRuns.map((run) => {
        const hello = run.got.filter((d) => d.msg.length < 4);
        const data = run.got.filter((d) => d.msg.length >= 4);
        const seq = unwrap16(data.map((d) => d.msg.readUInt16LE(0)));
        const lost = seq.length ? seq.at(-1) - seq[0] + 1 - seq.length : 0;
        const consecutive = data.every((d, i) => i === 0 || d.msg.readUInt16LE(0) === ((data[i - 1].msg.readUInt16LE(0) + 1) & 0xffff));
        let min = 32767, max = -32768, other = 0;
        for (const d of data) {
          if (d.msg.length !== doc.audio.seqBytes + doc.audio.frames * 4) other++;
          for (let o = 2; o + 1 < d.msg.length; o += 2) { const v = d.msg.readInt16LE(o); if (v < min) min = v; if (v > max) max = v; }
        }
        // Arrival times of the first 2 s are dropped: the device sends in bursts while its buffers fill.
        const t0 = data[0]?.t ?? 0;
        const sel = data.map((d, i) => ({ d, i })).filter(({ d }) => d.t - t0 > 2000);
        const rate = sel.length > 100 ? slope(sel.map(({ d }) => d.t / 1000), sel.map(({ i }) => seq[i])) * doc.audio.frames : NaN;
        return { hello, dataPorts: new Set(data.map((d) => d.port)), packets: data.length, lost, consecutive, wrongSize: other, min, max, rate, strayAfterStop: run.strayAfterStop };
      });
      ctx.observe("audio", audioStats.map((a) => ({ ...a, hello: a.hello.map((d) => ({ port: d.port, hex: d.msg.toString("hex") })), dataPorts: [...a.dataPorts] })));
      ctx.artifact("stream-summary.json", { video: videoStats.map((v) => ({ ...v, hello: v.hello.length, dataPorts: [...v.dataPorts], failures: v.failures.slice(0, 20) })), audio: audioStats.map((a) => ({ ...a, hello: a.hello.length, dataPorts: [...a.dataPorts] })) });

      // STRM-014
      const vLong = videoStats.slice(0, 3), aLong = audioStats.slice(0, 3);
      ctx.check("STRM-014 video datagrams follow the documented 12-byte header in every capture", vLong.every((v) => v.whole >= 300 && v.failures.length === 0 && v.consecutive && v.complete === v.whole), JSON.stringify(vLong.map((v) => ({ whole: v.whole, complete: v.complete, consecutive: v.consecutive, first: v.failures[0] }))), "STRM-014");
      ctx.check("STRM-014 the header length of the text is 12", doc.header === 12 && vLong.every((v) => v.sizes.every((n) => n === V.bytes)), `served ${doc.header}, sizes ${vLong.map((v) => v.sizes)}`, "STRM-014");
      // STRM-015: geometry as served; the frame rate is the slope of the frame number over arrival time. A capture of 8 s holds
      // 400 frames, so the slope is known to 0.005 percent (as the audio rate over 40 s); the device clock and the host clock
      // differ by far less. 0.02 percent, the same as the audio rate.
      ctx.check("STRM-015 geometry of the served text: pixels, lines, bits per pixel, packets, bytes, encoding", vLong.every((v) => v.whole >= 300 && v.failures.length === 0) && V.pixels * V.bpp / 8 * V.lpp + 12 === V.bytes && V.packets * V.lpp === V.height, JSON.stringify(V), "STRM-015");
      ctx.check("STRM-015 frame rate of the served text", vLong.every((v) => Math.abs(v.fps / doc.fps - 1) <= 0.0002), `measured ${vLong.map((v) => v.fps.toFixed(3))}, served ${doc.fps}`, "STRM-015");
      // STRM-016
      const a0 = audioStats[0];
      ctx.check("STRM-016 audio datagrams: 2-byte sequence and 192 stereo frames of 16-bit samples, consecutive sequence numbers", aLong.every((a) => a.packets > 100 && a.wrongSize === 0 && a.consecutive && a.lost === 0) && doc.audio.bits === 16, JSON.stringify(aLong.map((a) => ({ packets: a.packets, wrongSize: a.wrongSize, lost: a.lost }))), "STRM-016");
      ctx.check("STRM-016 samples are signed: the tone swings both ways and stays within 16 bits", a0.min < -1000 && a0.max > 1000 && a0.min >= -32768 && a0.max <= 32767, `min ${a0.min}, max ${a0.max}`, "STRM-016");
      // A capture of 40 s holds 10,000 packets: the slope is known to 0.005 percent; the clocks differ by far less. 0.02 percent.
      ctx.check("STRM-016 sample rate of the served text", Math.abs(a0.rate / doc.audio.hz - 1) <= 0.0002, `measured ${a0.rate.toFixed(2)} Hz, served ${doc.audio.hz}`, "STRM-016");
      // STRM-017
      // The datagram is the first packet that the device sends to the host. With a warm ARP entry it arrives (80 of 80 starts
      // of the probe of 2026-12-10, 40 per stream, none lost); with an expired entry the first packet after the idle period
      // is dropped while lwIP resolves the address (see the served text). The case renews the entry before each group, so the
      // rule is exact: every start shows one 2-byte datagram `00 00` from a port other than the data port.
      const helloRule = (runs) => runs.every((r) => r.hello.length === 1 && r.dataPorts.size === 1 && r.hello.every((h) => h.msg.length === doc.hello.bytes && [...h.msg].every((b, i) => b === doc.hello.payload[i]) && !r.dataPorts.has(h.port)));
      const helloCount = (runs) => `${runs.filter((r) => r.hello.length === 1).length} of ${runs.length}`;
      ctx.observe("helloStarts", { video: helloCount(videoStats), audio: helloCount(audioStats) });
      ctx.check("STRM-017 one 2-byte datagram 00 00 from another source port after a video start", helloRule(videoStats), `${helloCount(videoStats)}: ${JSON.stringify(videoStats.map((v) => v.hello.map((d) => [d.port, d.msg.toString("hex")])))}`, "STRM-017");
      ctx.check("STRM-017 one 2-byte datagram 00 00 from another source port after an audio start", helloRule(audioStats), `${helloCount(audioStats)}: ${JSON.stringify(audioStats.map((a) => a.hello.map((d) => [d.port, d.msg.toString("hex")])))}`, "STRM-017");
      ctx.check("no datagram after :stop (cleanup)", [...videoStats, ...audioStats].every((s) => s.strayAfterStop === 0), JSON.stringify([...videoStats, ...audioStats].map((s) => s.strayAfterStop)));
    } finally {
      for (const s of socks) { try { s.close(); } catch { /* closed */ } }
      for (const kind of ["video", "audio"]) { try { await ctx.rest("PUT", `/v1/streams/${kind}:stop`); } catch { /* reported by the info check */ } }
      const info1 = (await ctx.rest("GET", "/v1/info")).json?.product;
      ctx.check("device answers before and after (cleanup)", info0 && info0 === info1, `${info0} / ${info1}`);
    }
  },
};
