// Who gets the two links of a device. Another client receives a stream over Ethernet, over Wi-Fi or over both; every call with every
// interface setting leaves its packets without a gap, unless C64BRIDGE_STREAM_TAKEOVER allows a start to replace one.
import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { runHttpExchange } from "../src/mcp/httpCancellation.js";
import { forgetUserStream, streamRecords } from "../src/streamTargets.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { withTakeOver } from "./helpers/streamTakeOver.mjs";

const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const LINKS = ["ethernet", "wifi"];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CAPTURE = { audio: ["c64_sound", { op: "capture_samples", count: 1536 }], video: ["c64_graphics", { op: "capture_frame", count: 2 }] };

/** Another program: it receives a stream and keeps the packet numbers. */
async function program() {
  const socket = dgram.createSocket("udp4");
  const numbers = [];
  socket.on("message", (data) => { if (data.length > 2) numbers.push(data.readUInt16LE(0)); });
  await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return {
    target: `127.0.0.1:${socket.address().port}`,
    numbers,
    /** Packets that are missing between the first and the last one. A sound block can have two packets with one number. */
    missing: () => numbers.slice(1).filter((number, index) => ((number - numbers[index]) & 0xffff) > 1).length,
    close: () => new Promise((resolve) => socket.close(resolve)),
  };
}

async function withDevice(body, options = {}) {
  const mock = await startMockC64Server({ wifiStreams: { ethernet: true, ...options } });
  const client = new C64Client(mock.baseUrl);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const { state } = mock;
  const programs = [];
  const put = (path) => fetch(`${mock.baseUrl}${path}`, { method: "PUT", headers: { Connection: "close" } }).then((response) => response.text());
  const device = {
    mock, client, state,
    call: async (tool, args) => {
      const result = await toolRegistry.invoke(tool, args, ctx);
      return { failed: result.isError === true, data: result.structuredContent?.data, text: [...result.content.map((part) => part.text ?? ""), ...(result.structuredContent?.data?.warnings ?? [])].join(" ") };
    },
    /** Another client starts a stream to a program of its own. */
    other: async (stream, link) => {
      const receiver = await program();
      programs.push(receiver);
      await put(`/v1/streams/${stream}:${link === "wifi" ? "start_wifi" : "start"}?ip=${receiver.target}`);
      return receiver;
    },
    receivers: (stream) => ({ ethernet: state.streams[stream]?.active ? state.streams[stream].target : null, wifi: state.wifiStreams.streams[stream]?.receiver ?? null }),
    starts: () => state.streamActionLog.filter((entry) => entry.action.startsWith("start")).length,
  };
  try {
    return await body(device);
  } finally {
    await client.endCaptures().catch(noop);
    await mock.close();
    for (const receiver of programs) await receiver.close();
    for (const stream of ["video", "audio", "debug"]) for (const link of LINKS) forgetUserStream(stream, link);
  }
}

for (const takeOver of [undefined, "1"]) {
  for (const stream of ["audio", "video"]) {
    for (const setting of ["auto", ...LINKS]) {
      for (const busy of [[], ["ethernet"], ["wifi"], LINKS]) {
        for (const action of ["capture", "start"]) {
          const links = setting === "auto" ? LINKS : [setting];
          const free = links.find((link) => !busy.includes(link));
          const used = free ?? (takeOver ? links[0] : undefined);
          if (takeOver && free && setting !== "auto") continue; // the variable changes nothing there
          const name = `${takeOver ? "[A:TOOL-766k]" : "[A:TOOL-766c]"}: ${stream} ${action}${takeOver ? ", takeover allowed," : ""} with interface ${setting}, another client on ${busy.join(" and ") || "no link"}, ${used ? `uses ${used}` : "is refused"}`;
          test(name, () => withTakeOver(takeOver, () => withDevice(async ({ call, other, receivers, starts }) => {
            const others = {};
            for (const link of busy) others[link] = await other(stream, link);
            const before = starts();
            if (busy.length > 0) await pause(30);
            const mine = "127.0.0.1:19";
            const result = action === "capture" ? await call(CAPTURE[stream][0], { ...CAPTURE[stream][1], interface: setting })
              : await call("c64_stream", { op: "start", stream, target: mine, interface: setting });
            if (busy.length > 0) await pause(30);
            const expected = Object.fromEntries(LINKS.map((link) => [link, others[link]?.target ?? null]));
            assert.equal(result.failed, !used, result.text);
            if (!used) {
              assert.equal(starts(), before, "nothing was started");
              for (const link of links) assert.ok(result.text.includes(`the ${stream} stream over ${link === "wifi" ? "Wi-Fi" : "Ethernet"} goes to ${others[link].target}`) || result.text.includes(`The ${stream} stream over ${link === "wifi" ? "Wi-Fi" : "Ethernet"} goes to ${others[link].target}`), result.text);
              assert.match(result.text, /End it in the program that receives it, or in the Streams menu of the C64/);
              assert.match(result.text, /address of this computer, so the stream may be a leftover/);
              assert.match(result.text, /C64BRIDGE_STREAM_TAKEOVER=1/);
              const spare = setting !== "auto" && LINKS.find((link) => !busy.includes(link));
              assert.equal(/is free/.test(result.text), Boolean(spare), result.text);
              if (spare) assert.ok(result.text.includes(`Interface "${spare}" is free`));
            } else if (!free) {
              assert.ok(result.text.includes(`went to ${others[used].target} and was replaced`), result.text);
              if (action === "capture") assert.ok(result.text.includes(`was restarted toward ${others[used].target}`), result.text);
            } else assert.ok(!/replaced|restarted/.test(result.text), result.text);
            if (action === "start" && used) expected[used] = mine;
            if (action === "capture" && used) assert.equal(result.data.interface, used);
            assert.deepEqual(receivers(stream), expected);
            for (const link of busy) {
              if (link === used) continue;
              assert.ok(others[link].numbers.length >= 2, `${others[link].numbers.length} packets`);
              assert.equal(others[link].missing(), 0, "the other client missed no packet");
            }
          })));
        }
      }
    }
  }
}

for (const [stream, partner] of [["video", "debug"], ["debug", "video"]]) {
  test(`[A:TOOL-766f] a wired ${stream} stream is not started while another client receives the ${partner} stream`, () => withDevice(async ({ call, other, receivers, starts }) => {
    const theirs = await other(partner, "ethernet");
    const before = starts();
    const refused = await call("c64_stream", { op: "start", stream, target: "127.0.0.1:19", interface: "ethernet" });
    assert.match(refused.text, new RegExp(`${partner} stream over Ethernet goes to ${theirs.target}, and wired video and debug streams share hardware`));
    assert.equal(starts(), before);
    if (stream === "video") assert.equal((await call(...CAPTURE.video)).data.interface, "wifi", "auto goes to Wi-Fi");
    assert.equal(receivers(partner).ethernet, theirs.target);
    if (partner === "video") assert.equal(theirs.missing(), 0);
    await withTakeOver("1", async () => {
      assert.equal((await call("c64_stream", { op: "start", stream, target: "127.0.0.1:19", interface: "ethernet" })).failed, false);
      assert.deepEqual([receivers(stream).ethernet, receivers(partner).ethernet], ["127.0.0.1:19", null]);
    });
  }));
}

test("a wired video capture that replaced a debug stream starts it again", () => withTakeOver("1", () => withDevice(async ({ call, other, receivers }) => {
  const theirs = await other("debug", "ethernet");
  const result = await call(CAPTURE.video[0], { ...CAPTURE.video[1], interface: "ethernet" });
  assert.equal(result.failed, false, result.text);
  assert.match(result.text, /The debug stream was restarted toward/);
  assert.deepEqual([receivers("video").ethernet, receivers("debug").ethernet], [null, theirs.target]);
})));

test("[A:TOOL-766c] a capture leaves the stream that the user started with c64_stream and takes the other link, or is refused", () => withDevice(async ({ call, receivers, starts }) => {
  const [tool, args] = CAPTURE.audio;
  await call("c64_stream", { op: "start", stream: "audio", target: "127.0.0.1:19" });
  for (const interfaces of [{}, { interface: "wifi" }]) {
    const captured = await call(tool, { ...args, ...interfaces });
    assert.equal(captured.data.interface, "wifi");
    assert.deepEqual(captured.data.warnings, undefined);
    await withTakeOver("1", async () => assert.equal((await call(tool, args)).data.interface, "wifi"));
  }
  const before = starts();
  assert.match((await call(tool, { ...args, interface: "ethernet" })).text, /goes to 127\.0\.0\.1:19 \(started with c64_stream\).*or with c64_stream stop/);
  await call("c64_stream", { op: "start", stream: "audio", target: "127.0.0.1:29", interface: "wifi" });
  assert.equal((await call(tool, args)).failed, true);
  assert.equal(starts(), before + 1);
  assert.deepEqual(receivers("audio"), { ethernet: "127.0.0.1:19", wifi: "127.0.0.1:29" });
}));

test("a port that cannot be opened leaves every running stream alone", () => withTakeOver("1", () => withDevice(async ({ client, call, other, receivers, starts }) => {
  const wired = await other("audio", "ethernet");
  const wifi = await other("audio", "wifi");
  const before = starts();
  client.bindCaptureSocket = async () => { throw new Error("bind EADDRINUSE"); };
  assert.match((await call(...CAPTURE.audio)).text, /EADDRINUSE/);
  assert.equal(starts(), before);
  assert.deepEqual(receivers("audio"), { ethernet: wired.target, wifi: wifi.target });
})));

test("a link that another client takes while the other link is stopped is not used", () => withDevice(async ({ call, state, receivers }) => {
  const taker = "127.0.0.2:9";
  state.wifiStreams.stopAnswer = (_stream, link) => {
    if (link === "ethernet") state.wifiStreams.redirect("audio", taker, { sampleRate: 48000, channelMode: "auto" });
    return "ok";
  };
  const { failed, text } = await call(...CAPTURE.audio);
  assert.ok(failed && text.includes(`over Wi-Fi goes to ${taker}`), text);
  assert.deepEqual(receivers("audio"), { ethernet: null, wifi: taker });
}, { wiredArrives: false }));

test("stop ends the stream that a capture could not stop, and does not call it a stream of somebody else", () => withDevice(async ({ call, state, receivers }) => {
  state.wifiStreams.stopAnswer = () => ({ status: 503, text: "Busy" });
  assert.match((await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: "wifi" })).text, /could not be stopped/);
  state.wifiStreams.stopAnswer = () => "ok";
  const { text } = await call("c64_stream", { op: "stop", stream: "audio" });
  assert.ok(!/did not start|left running/.test(text), text);
  assert.equal(receivers("audio").wifi, null);
}));

test("a second start by the user moves the user's own stream and no other", () => withDevice(async ({ call, receivers }) => {
  await call("c64_stream", { op: "start", stream: "audio", target: "127.0.0.1:19", interface: "wifi" });
  assert.equal((await call("c64_stream", { op: "start", stream: "audio", target: "127.0.0.1:29", interface: "wifi" })).failed, false);
  assert.deepEqual(receivers("audio"), { ethernet: null, wifi: "127.0.0.1:29" });
}));

test("a session that replaces the stream of another session names its receiver", () => withDevice(async ({ call }) => {
  const as = (session, target) => runHttpExchange({ headers: session ? { "mcp-session-id": session } : {} }, new EventEmitter(), () => call("c64_stream", { op: "start", stream: "audio", target }));
  assert.ok(!/replaced/.test((await as("a", "127.0.0.1:19")).text));
  assert.ok(!/replaced/.test((await as("a", "127.0.0.1:20")).text), "its own stream");
  assert.match((await as("b", "127.0.0.1:21")).text, /another session started toward 127\.0\.0\.1:20 was replaced/);
  assert.ok(!/replaced/.test((await as("a", "127.0.0.1:21")).text), "the same receiver");
  assert.match((await as(undefined, "127.0.0.1:22")).text, /toward 127\.0\.0\.1:21 was replaced/);
  assert.match((await as(undefined, "127.0.0.1:23")).text, /toward 127\.0\.0\.1:22 was replaced/, "clients without a session cannot be told apart");
}));

test("a client that starts a stream between the look at the list and the start is named, and its stream stays", () => withDevice(async ({ call, client, other, receivers }) => {
  const facade = await client.facadePromise;
  const start = facade.streamStart.bind(facade);
  let theirs;
  facade.streamStart = async (...args) => { const result = await start(...args); theirs = await other("audio", "ethernet"); return result; };
  const result = await call(...CAPTURE.audio);
  assert.equal(result.failed, true);
  assert.match(result.text, new RegExp(`Another client redirected the audio stream over Ethernet to ${theirs.target}`));
  assert.equal(receivers("audio").ethernet, theirs.target);
  assert.deepEqual(streamRecords("audio"), []);
}));

test("[A:TOOL-766k] only 1 for C64BRIDGE_STREAM_TAKEOVER allows it", async () => {
  for (const value of ["", "0", "yes", "true"]) {
    await withTakeOver(value, () => withDevice(async ({ call, other, receivers }) => {
      const theirs = await other("audio", "wifi");
      assert.equal((await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: "wifi" })).failed, true, value);
      assert.equal(receivers("audio").wifi, theirs.target);
    }));
  }
});

test("[A:TOOL-766c] a leftover is named only for an address of this computer", () => withDevice(async ({ call, state }) => {
  state.wifiStreams.redirect("audio", "127.0.0.2:9", { sampleRate: 48000, channelMode: "auto" });
  const { text } = await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: "wifi" });
  assert.match(text, /goes to 127\.0\.0\.2:9/);
  assert.ok(!/leftover/.test(text), text);
}));

test("a wrong password and a device that is busy are not taken for older firmware", () => withDevice(async ({ client, call, starts }) => {
  const facade = await client.facadePromise;
  const list = facade.streamsList.bind(facade);
  const answer = (status, text) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { errors: [text] } } });
  facade.streamsList = async () => { throw answer(403, "Forbidden."); };
  for (const link of ["auto", "ethernet", "wifi"]) {
    const { text } = await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: link });
    assert.match(text, /network password is missing or wrong/);
    assert.ok(!/firmware/.test(text), text);
  }
  assert.match((await call("c64_stream", { op: "stop", stream: "audio" })).text, /password/);
  facade.streamsList = async () => { throw answer(503, "Busy"); };
  assert.match((await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: "wifi" })).text, /did not say which streams run: Busy/);
  assert.equal(starts(), 0);
  let left = 2;
  facade.streamsList = async (...args) => { if (left-- > 0) throw answer(503, "Busy"); return list(...args); };
  assert.equal((await call(CAPTURE.audio[0], { ...CAPTURE.audio[1], interface: "wifi" })).data?.interface, "wifi");
}));

for (const stream of ["audio", "video"]) {
  test(`a ${stream} capture closes its port after the device stopped sending to it`, () => withDevice(async ({ client, state }) => {
    const { wifiStreams: wifi } = state;
    const open = [];
    wifi.stopAnswer = (_stream, link) => {
      const [host, port] = (link === "wifi" ? wifi.streams[stream].receiver : state.streams[stream].target).split(":");
      // A port that is in use cannot be bound.
      open.push(new Promise((resolve) => {
        const probe = dgram.createSocket("udp4");
        probe.once("error", () => { probe.close(); resolve(true); });
        probe.bind(Number(port), host, () => { probe.close(); resolve(false); });
      }));
      return "ok";
    };
    for (const link of LINKS) {
      if (stream === "audio") await client.captureSamples({ count: 384, stream: { interface: link } });
      else {
        await client.captureFrames({ count: 2, stream: { interface: link } });
        await client.captureFrames({ count: 2, reuseSession: true, keepAliveMs: 5_000, stream: { interface: link } });
        await client.releaseVideoCapture();
        await client.recordVideo({ durationMs: 100, fps: 10, stream: { interface: link } });
      }
    }
    assert.equal(open.length, stream === "audio" ? 2 : 6);
    await pause(20);
    assert.deepEqual(await Promise.all(open), open.map(() => true));
  }));
}
