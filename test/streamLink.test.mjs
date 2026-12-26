// Choice between Ethernet and Wi-Fi for a stream, with a device made of functions.
import test from "#test/runner";
import assert from "#test/assert";
import { isMissingCall, listRunningStreams, openStream, parseRunningStreams, parseStreamDefaults, stopStreamOn, streamFailure, streamFormat } from "../src/streamLink.js";
import { forgetUserStream, rememberStream, streamRecord } from "../src/streamTargets.js";

const httpError = (status, ...errors) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: errors.length ? { errors } : "" } });
const LINK_DOWN = "Wired Ethernet link is down or has no IP address";
const entry = (stream, link, ip, more = {}) => ({ stream, interface: link, source_ip: "10.0.0.5", ip, stops_in_ms: 0, ...more });

function device(options = {}) {
  const calls = [];
  const running = options.running ?? [];
  const drop = (stream, link) => { const at = running.findIndex((e) => e.stream === stream && e.interface === link); if (at >= 0) running.splice(at, 1); };
  const run = async (name, outcome, onSuccess) => {
    calls.push(name);
    if (outcome instanceof Error) throw outcome;
    if (outcome) return { success: false, details: outcome };
    onSuccess?.();
    return { success: true };
  };
  return {
    calls,
    running,
    async streamStart(stream, target, opts) { return run(`start ${stream} ${target}${opts ? ` ${JSON.stringify(opts)}` : ""}`, options.wired, () => running.push(entry(stream, "ethernet", target))); },
    async streamStop(stream) { return run(`stop ${stream}`, undefined, () => drop(stream, "ethernet")); },
    ...(options.old ? {} : {
      async streamsList() { if (options.list instanceof Error) throw options.list; return { streams: running, errors: [] }; },
      async streamStartWifi(stream, target, opts) { return run(`start_wifi ${stream} ${target} ${JSON.stringify(opts)}`, options.wifi, () => { drop(stream, "wifi"); running.push(entry(stream, "wifi", target)); }); },
      async streamStopWifi(stream) { return run(`stop_wifi ${stream}`, undefined, () => drop(stream, "wifi")); },
    }),
  };
}
const TARGET = "10.0.0.9:4000";
const forgetAll = () => { for (const stream of ["video", "audio", "debug"]) for (const link of ["ethernet", "wifi"]) forgetUserStream(stream, link); };
const openAgain = (dev, extra = {}) => openStream({ device: dev, stream: "video", target: TARGET, start: (run) => run(), ...extra });
const open = (dev, extra) => { forgetAll(); return openAgain(dev, extra); };

test("[A:TOOL-764b] auto takes Ethernet when its start succeeds, and leaves Wi-Fi alone", async () => {
  const dev = device();
  const sources = [];
  const link = await open(dev, { onSource: (address) => sources.push(address), packetArrived: () => true });
  assert.equal(link.interface, "ethernet");
  assert.equal(link.format, "uncompressed");
  assert.deepEqual(dev.calls, [`start video ${TARGET}`]);
  assert.deepEqual(sources, ["10.0.0.5"]);
});

for (const [name, wired] of [
  ["503 of the firmware with Wi-Fi streams", httpError(503, LINK_DOWN)],
  ["500 of earlier firmware", httpError(500, LINK_DOWN)],
  ["a result without success", { errors: [LINK_DOWN] }],
  ["a receiver that the wired port cannot reach", httpError(404, "Network Host Resolve Error")],
  ["no interface at all", httpError(503, "No Operational Network Interface")],
]) {
  test(`auto takes Wi-Fi after ${name}`, async () => {
    const dev = device({ wired });
    const attempts = [];
    const link = await open(dev, { onAttempt: (...attempt) => attempts.push(attempt), packetArrived: () => true });
    assert.equal(link.interface, "wifi");
    assert.equal(link.format, "packed, every pixel exact");
    assert.deepEqual(dev.calls, [`start video ${TARGET}`, `start_wifi video ${TARGET} {}`]);
    assert.deepEqual(attempts, [["ethernet", 48000], ["wifi", 48000]]);
  });
}

test("another failure over Ethernet is reported and does not lead to Wi-Fi", async () => {
  const dev = device({ wired: httpError(500, "busy") });
  await assert.rejects(() => open(dev), (error) => streamFailure(error).text === "busy");
  assert.equal(dev.calls.length, 1);
});

test("auto goes to Wi-Fi when the wired stream starts but no packet arrives, and stops the wired one", async () => {
  const dev = device();
  let wifi = false;
  const link = await open(dev, { onAttempt: (name) => { wifi = name === "wifi"; }, packetArrived: () => wifi });
  assert.equal(link.interface, "wifi");
  assert.equal(streamRecord("video", "ethernet"), undefined);
  assert.match(link.notes[0].text, /No packet arrived over Ethernet/);
  assert.deepEqual(dev.calls.map((call) => call.split(" ")[0]), ["start", "stop", "start_wifi"]);
});

test("no packet on either interface gives one error with the firewall, and stops both streams", async () => {
  const dev = device();
  await assert.rejects(() => open(dev, { packetArrived: () => false }), /runs over Ethernet, but no packet arrives here.*firewall.*Over Wi-Fi: .*no packet arrives/);
  assert.deepEqual(dev.calls.map((call) => call.split(" ")[0]), ["start", "stop", "start_wifi", "stop_wifi"]);
});

test("firmware without the stream list is not waited for and gets no Wi-Fi request", async () => {
  for (const options of [{ old: true }, { list: httpError(404) }]) {
    const dev = device(options);
    assert.equal((await open(dev, { packetArrived: () => false })).interface, "ethernet");
    assert.deepEqual(dev.calls, [`start video ${TARGET}`]);
  }
});

test("without a cable, firmware without Wi-Fi streams gives one error with both ways out", async () => {
  await assert.rejects(() => open(device({ wifi: httpError(501, "The FPGA has no WiFi stream block"), wired: httpError(503, LINK_DOWN) })), /Ethernet link is down.*Connect an Ethernet cable; streams over Wi-Fi need firmware .*1541ultimate#1223/);
});

test("firmware without the stream list gives the error of the device as it is", async () => {
  for (const options of [{ old: true }, { list: httpError(404) }, { list: httpError(501) }]) {
    const wired = httpError(503, LINK_DOWN);
    await assert.rejects(() => open(device({ ...options, wired })), (error) => error === wired);
    await assert.rejects(() => open(device(options), { options: { interface: "wifi" } }), /cannot stream over Wi-Fi/);
    assert.equal(streamRecord("video", "ethernet"), undefined);
  }
});

test("both interfaces down gives both reasons", async () => {
  await assert.rejects(() => open(device({ wired: httpError(503, LINK_DOWN), wifi: httpError(503, "WiFi link is down or has no IP address") })),
    /Over Ethernet: Wired Ethernet link is down.*Over Wi-Fi: WiFi link is down/);
});

test("ethernet stays on Ethernet and says how to use Wi-Fi", async () => {
  const dev = device({ wired: httpError(503, LINK_DOWN) });
  await assert.rejects(() => open(dev, { options: { interface: "ethernet" } }), /Connect an Ethernet cable, or use interface "wifi"/);
  assert.equal(dev.calls.length, 1);
  await assert.rejects(() => open(device(), { options: { interface: "ethernet", frameInterval: 2 } }), /frameInterval is an option of Wi-Fi streams/);
});

test("[A:TOOL-764d] wifi goes straight to Wi-Fi with the options of the call before those of the configuration", async () => {
  const dev = device();
  const link = await open(dev, { stream: "audio", options: { interface: "wifi", sampleRate: 24000 }, defaults: { sampleRate: 48000, channelMode: "mono", frameInterval: 4, interface: "ethernet" } });
  assert.equal(link.sampleRate, 24000);
  assert.equal(link.format, "24 kHz, channel mode mono, packed without loss");
  assert.deepEqual(dev.calls, [`start_wifi audio ${TARGET} {"channelMode":"mono","sampleRate":24000}`]);
});

test("the configuration selects the interface when the call does not", async () => {
  const dev = device();
  assert.equal((await open(dev, { defaults: { interface: "wifi", frameInterval: 3 } })).format, "packed, every pixel exact, 1 of 3 frames");
  assert.deepEqual(dev.calls, [`start_wifi video ${TARGET} {"frameInterval":3}`]);
});

test("Wi-Fi options have no effect over Ethernet: the result says so for the call, not for the configuration", async () => {
  assert.match((await open(device(), { stream: "audio", options: { sampleRate: 24000, channelMode: "mono" } })).notes[0].text, /channelMode and sampleRate have no effect/);
  assert.deepEqual((await open(device(), { stream: "audio", defaults: { sampleRate: 24000 } })).notes, []);
});

test("[A:TOOL-764d] an option of the other stream is refused", async () => {
  await assert.rejects(() => open(device(), { options: { interface: "wifi", sampleRate: 24000 } }), /sampleRate is not an option of the video stream/);
  await assert.rejects(() => open(device(), { stream: "audio", options: { interface: "wifi", palette: true } }), /palette is not an option of the audio stream/);
});

test("the palette goes to the wired start as well", async () => {
  const dev = device();
  await open(dev, { options: { palette: true } });
  assert.deepEqual(dev.calls, [`start video ${TARGET} {"palette":true}`]);
});

test("[A:TOOL-766c] a Wi-Fi stream of another receiver is taken over only on request", async () => {
  const running = () => [entry("video", "wifi", "10.0.0.7:11000", { frame_interval: 2, palette: 1 })];
  const dev = device({ running: running() });
  await assert.rejects(() => open(dev, { options: { interface: "wifi" } }), /goes to 10\.0\.0\.7:11000.*takeOver: true/);
  assert.deepEqual(dev.calls, []);
  await assert.rejects(() => open(device({ running: running(), wired: httpError(503, LINK_DOWN) })), /goes to 10\.0\.0\.7:11000/);

  const taken = await open(device({ running: running() }), { options: { interface: "wifi", takeOver: true } });
  assert.match(taken.notes[0].text, /went to 10\.0\.0\.7:11000 and was redirected/);
  assert.deepEqual(streamRecord("video", "wifi").before, { target: "10.0.0.7:11000", receiver: "10.0.0.7:11000", options: { frameInterval: 2, palette: true }, user: false });

  // A capture that could not be stopped is no other receiver, and what it replaced is still owed.
  forgetAll();
  const before = { target: "10.0.0.8:11000", receiver: "10.0.0.8:11000", options: {}, user: false };
  rememberStream({ stream: "video", interface: "wifi", target: "10.0.0.7:11000", receiver: "10.0.0.7:11000", options: {}, user: false, state: "ended", before });
  const own = await openAgain(device({ running: running() }), { options: { interface: "wifi" } });
  assert.match(own.notes[0].text, /went to 10\.0\.0\.8:11000 and was redirected/);
  assert.deepEqual(streamRecord("video", "wifi").before, before);
});

test("a stream that was taken over goes back when no packet arrives here", async () => {
  const dev = device({ running: [entry("audio", "wifi", "10.0.0.7:11001", { sample_rate: 24000, channel_mode: "mono" })] });
  await assert.rejects(() => open(dev, { stream: "audio", options: { interface: "wifi", takeOver: true }, packetArrived: () => false }), /no packet arrives here/);
  assert.equal(dev.calls.at(-1), 'start_wifi audio 10.0.0.7:11001 {"channelMode":"mono","sampleRate":24000}');
});

test("the debug stream exists only over Ethernet", async () => {
  await assert.rejects(() => open(device(), { stream: "debug", options: { interface: "wifi" } }), /debug stream is sent over Ethernet only/);
  const dev = device({ wired: httpError(503, LINK_DOWN) });
  await assert.rejects(() => open(dev, { stream: "debug", defaults: { interface: "wifi" } }), /debug stream is sent over Ethernet only/);
  assert.equal(dev.calls.length, 1);
  assert.equal((await open(device(), { stream: "debug" })).format, "bus trace");
});

test("a Wi-Fi start without an answer is stopped, as the stream may run", async () => {
  const dev = device({ wifi: new Error("timeout") });
  await assert.rejects(() => open(dev, { options: { interface: "wifi" } }), /timeout/);
  assert.equal(dev.calls.at(-1), "stop_wifi video");
});

test("a cancelled call stops waiting for packets", async () => {
  const controller = new AbortController();
  const dev = device();
  const pending = open(dev, { options: { interface: "wifi" }, packetArrived: () => false, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(() => pending, /abort/i);
  assert.equal(dev.calls.at(-1), "stop_wifi video");
});

test("parseRunningStreams keeps documented entries only", () => {
  assert.deepEqual(parseRunningStreams({ streams: [entry("audio", "wifi", "a:1", { sample_rate: 24000, channel_mode: "mono" }), entry("screen", "wifi", "a:1"), { stream: "video" }, null, entry("video", "usb", "a:1")] }),
    [{ stream: "audio", interface: "wifi", source: "10.0.0.5", receiver: "a:1", sampleRate: 24000, channelMode: "mono" }]);
  for (const odd of [undefined, null, "", { streams: "none" }, []]) assert.deepEqual(parseRunningStreams(odd), []);
});

test("isMissingCall tells an unknown call from a receiver that was not found", async () => {
  assert.equal(isMissingCall(httpError(404)), true);
  assert.equal(isMissingCall(httpError(501, "The FPGA has no WiFi stream block")), true);
  assert.equal(isMissingCall(httpError(404, "Network Host Resolve Error")), false);
  assert.equal(isMissingCall(httpError(503, "busy")), false);
  assert.equal(await listRunningStreams(device({ list: httpError(400, "bad") })), null);
  await assert.rejects(() => listRunningStreams(device({ list: httpError(503, "busy") })));
  assert.equal(streamFailure("text").text, "text");
  assert.equal(streamFailure(undefined).text, "null");
});

test("stopStreamOn uses the call of the interface", async () => {
  const dev = device();
  await stopStreamOn(dev, "video", "wifi");
  await stopStreamOn(dev, "video", "ethernet");
  assert.deepEqual(dev.calls, ["stop_wifi video", "stop video"]);
  await assert.rejects(() => stopStreamOn(dev, "debug", "wifi"), /debug stream is sent over Ethernet only/);
  await assert.rejects(() => stopStreamOn(device({ old: true }), "video", "wifi"), /need firmware/);
  assert.equal(streamFormat("audio", "ethernet"), "48 kHz stereo, uncompressed");
});

test("the stream section of the configuration is checked by name and value", () => {
  assert.deepEqual(parseStreamDefaults(undefined, "c64u.stream"), {});
  const good = { interface: "wifi", channelMode: "mono", sampleRate: 24000, frameInterval: 2, palette: true };
  assert.deepEqual(parseStreamDefaults(good, "c64u.stream"), good);
  for (const [bad, message] of [
    ["wifi", /expected an object/], [[], /expected an object/], [{ interface: "wlan" }, /c64u\.stream\.interface "wlan": expected auto, ethernet, wifi/],
    [{ sampleRate: 44100 }, /48000, 24000/], [{ frameInterval: 0 }, /1 to 255/], [{ channel_mode: "mono" }, /Unknown setting c64u\.stream\.channel_mode/],
  ]) assert.throws(() => parseStreamDefaults(bad, "c64u.stream"), message);
});
