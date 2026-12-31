// What runs on the device, and what the call says, after every combination of an action, a fault and a stream that ran before.
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { forgetUserStream, streamRecords } from "../src/streamTargets.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { shortBackOff, withTakeOver } from "./helpers/streamTakeOver.mjs";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";

// The time after a request without an answer is not what these tests are about.
const setBackOff = shortBackOff(test);
const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition) {
  for (const end = Date.now() + 10_000; !condition(); await pause(3)) if (Date.now() > end) throw new Error("condition not met in time");
}
const REFUSED = { status: 503, text: "The WiFi stream hardware has not released its buffer yet" };
const OPTIONS = { audio: { sampleRate: 48000, channelMode: "auto" }, video: { frameInterval: 1, palette: 0 } };
// Receivers: a stream that the user started here, one of another client, and one that the user asks for in the call.
const OWN = "127.0.0.1:19";
const OTHER = "127.0.0.2:9";
const NEW = "127.0.0.1:29";
const CAPTURE = "the port of the capture";
const NONE = null;
const BACK = /was restarted toward 127\.0\.0\.[12]:(9|19)/;
const LOST_BACK = /could not be restarted toward 127\.0\.0\.[12]:(9|19): .*not released/;
const NOT_STOPPED = /could not be stopped: .*not released/;
const NOT_RUNNING = /could not be stopped: .*not released.* does not run until then/;
const REPLACED = /went to 127\.0\.0\.2:9 and was replaced/;
const LEFT = /goes to 127\.0\.0\.2:9, and C64 Bridge did not start it, so it was left running/;
const FAILED = /not released/;
const NO_ANSWER = /hang up|closed unexpectedly|unreachable|no response/i;
const OK = null;

// The rows run with C64BRIDGE_STREAM_TAKEOVER=1. test/streamLinks.test.mjs has the choice of the link, with and without it.
// action, fault, what ran before, then for Ethernet and for Wi-Fi: what runs afterwards and what the call says. `after`: what runs
// after the server ended as well. A fault with * takes seconds, because the HTTP client waits after a request without an answer.
const ROWS = [
  // A capture: start, stop and give-back.
  ["capture", "none", NONE, [NONE, OK], [NONE, OK]],
  ["capture", "none", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "none", OTHER, [OTHER, BACK], [OTHER, BACK]],
  ["capture", "start refused", NONE, [NONE, FAILED], [NONE, FAILED]],
  ["capture", "start refused", OWN, [OWN, FAILED], [OWN, FAILED]],
  ["capture", "start refused", OTHER, [OTHER, FAILED], [OTHER, FAILED]],
  ["capture", "*start refused, give-back refused", OWN, null, [NONE, LOST_BACK]],
  ["capture", "*start refused, give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["capture", "*start unanswered", NONE, [NONE, NO_ANSWER], [NONE, NO_ANSWER]],
  ["capture", "*start unanswered", OWN, [OWN, NO_ANSWER], [OWN, NO_ANSWER]],
  ["capture", "*start unanswered", OTHER, [OTHER, NO_ANSWER], [OTHER, NO_ANSWER]],
  ["capture", "*start late", NONE, null, [NONE, NO_ANSWER]],
  ["capture", "*start late", OWN, null, [OWN, NO_ANSWER]],
  ["capture", "*start late", OTHER, null, [OTHER, NO_ANSWER]],
  ["capture", "*start later than the wait", OTHER, null, [OTHER, NO_ANSWER, OTHER]],
  ["capture", "*no packet", OTHER, null, [OTHER, /no packet arrives here/]],
  ["capture", "stop refused", NONE, [CAPTURE, NOT_STOPPED, NONE], [CAPTURE, NOT_STOPPED, NONE]],
  ["capture", "stop refused", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "stop refused", OTHER, [OTHER, BACK], [OTHER, BACK]],
  // A start over Wi-Fi ends the running stream before it is refused.
  ["capture", "*stop refused, give-back refused", OWN, [CAPTURE, NOT_RUNNING, OWN], [NONE, NOT_RUNNING, OWN]],
  ["capture", "*stop refused, give-back refused", OTHER, null, [NONE, NOT_RUNNING, OTHER]],
  ["capture", "*stop unanswered", NONE, [NONE, OK], [NONE, OK]],
  ["capture", "*stop unanswered", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "*stop unanswered", OTHER, [OTHER, BACK], [OTHER, BACK]],
  ["capture", "*give-back refused", OWN, [NONE, LOST_BACK], [NONE, LOST_BACK]],
  ["capture", "*give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["capture", "*give-back unanswered", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "*give-back unanswered", OTHER, null, [OTHER, BACK]],
  ["capture", "*taken by another client", OWN, [OTHER, /Another client redirected/], [OTHER, /Another client redirected/]],
  ["capture", "*stopped by another client", OWN, [NONE, /does not send/], [NONE, /does not send/]],
  ["capture", "cancelled", NONE, [NONE, /cancel/i], [NONE, /cancel/i]],
  ["capture", "cancelled", OWN, [OWN, /cancel/i], [OWN, /cancel/i]],
  ["capture", "cancelled", OTHER, [OTHER, /cancel/i], [OTHER, /cancel/i]],
  ["capture", "*cancelled before a packet", OTHER, null, [OTHER, /abort|cancel/i]],
  ["capture", "server ends", OWN, [OWN, /shutting down|cancel/i], [OWN, /shutting down|cancel/i]],
  ["capture", "server ends", OTHER, [OTHER, /shutting down|cancel/i], [OTHER, /shutting down|cancel/i]],
  // c64_stream start: the stream stays, also after the end of the server.
  ["start", "none", NONE, [NEW, OK, NEW], [NEW, OK, NEW]],
  ["start", "none", OWN, [NEW, OK, NEW], [NEW, OK, NEW]],
  ["start", "none", OTHER, [NEW, REPLACED, NEW], [NEW, REPLACED, NEW]],
  ["start", "start refused", NONE, [NONE, FAILED], [NONE, FAILED]],
  ["start", "start refused, receiver not found", NONE, [NONE, /could not resolve/], null],
  ["start", "start refused, receiver not found", OWN, [OWN, /could not resolve/, OWN], null],
  ["capture", "start refused, receiver not found", OWN, [OWN, /could not resolve/], null],
  ["start", "start refused", OWN, [OWN, FAILED, OWN], [OWN, FAILED, OWN]],
  ["start", "start refused", OTHER, [OTHER, FAILED, OTHER], [OTHER, FAILED, OTHER]],
  ["start", "*start refused, give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["start", "*start unanswered", NONE, [NONE, NO_ANSWER], [NONE, NO_ANSWER]],
  ["start", "*start unanswered", OWN, [OWN, NO_ANSWER, OWN], [OWN, NO_ANSWER, OWN]],
  ["start", "*start unanswered", OTHER, [OTHER, NO_ANSWER], [OTHER, NO_ANSWER]],
  ["start", "*start late", OWN, null, [OWN, NO_ANSWER, OWN]],
  // c64_stream stop with the interface.
  ["stop", "none", NONE, [NONE, /No (audio|video) stream runs/], [NONE, /No (audio|video) stream runs/]],
  ["stop", "none", OWN, [NONE, /to 127\.0\.0\.1:19 was stopped/], [NONE, /to 127\.0\.0\.1:19 was stopped/]],
  ["stop", "none", OTHER, [OTHER, LEFT], [OTHER, LEFT]],
  ["stop, target named", "none", OTHER, [NONE, /went to 127\.0\.0\.2:9 and was stopped/], [NONE, /went to 127\.0\.0\.2:9 and was stopped/]],
  ["stop, target named", "none", OWN, [OWN, /goes to 127\.0\.0\.1:19.*left running/, OWN], [OWN, /goes to 127\.0\.0\.1:19.*left running/, OWN]],
  ["stop", "stop refused", OWN, [OWN, NOT_STOPPED, OWN], [OWN, NOT_STOPPED, OWN]],
  ["stop, target named", "stop refused", OTHER, [OTHER, NOT_STOPPED], [OTHER, NOT_STOPPED]],
  ["stop", "*stop unanswered", OWN, [NONE, /to 127\.0\.0\.1:19 was stopped/], [NONE, /to 127\.0\.0\.1:19 was stopped/]],
  ["stop", "taken before", OWN, [OTHER, LEFT], [OTHER, LEFT]],
];

// Firmware without the stream list, wired only. It behaves as the server did before it had streams over Wi-Fi.
const OLD = [
  ["capture", "none", NONE, [NONE, OK]],
  ["capture", "none", OWN, [OWN, BACK]],
  ["capture", "none", OTHER, [NONE, OK]],
  ["capture", "start refused", NONE, [NONE, FAILED]],
  ["capture", "start refused", OWN, [OWN, FAILED]],
  ["capture", "start refused", OTHER, [NONE, FAILED]],
  ["capture", "*start unanswered", NONE, [CAPTURE, NO_ANSWER, CAPTURE]],
  ["capture", "*start unanswered", OWN, [CAPTURE, NO_ANSWER, CAPTURE]],
  ["capture", "stop refused", NONE, [CAPTURE, FAILED, CAPTURE]],
  ["capture", "stop refused", OWN, [OWN, FAILED]],
  ["capture", "*stop unanswered", NONE, [NONE, NO_ANSWER]],
  ["capture", "*stop unanswered", OWN, [NONE, NO_ANSWER]],
  ["capture", "*give-back refused", OWN, [NONE, LOST_BACK]],
  ["capture", "cancelled", NONE, [NONE, /cancel/i]],
  ["capture", "cancelled", OWN, [OWN, /cancel/i]],
  ["capture", "server ends", NONE, [NONE, /shutting down|cancel/i]],
  ["capture", "server ends", OWN, [OWN, /shutting down|cancel/i]],
  ["start", "none", NONE, [NEW, OK]],
  ["start", "none", OWN, [NEW, OK]],
  ["start", "none", OTHER, [NEW, OK]],
  ["start", "start refused", NONE, [NONE, FAILED]],
  ["start", "start refused", OWN, [OWN, FAILED]],
  ["start", "*start unanswered", OWN, [NEW, NO_ANSWER]],
  ["stop", "none", NONE, [NONE, /stop requested/]],
  ["stop", "none", OWN, [NONE, /stop requested/]],
  ["stop", "none", OTHER, [NONE, /stop requested/]],
  ["stop", "stop refused", OWN, [OWN, FAILED]],
  ["stop", "*stop unanswered", OWN, [NONE, NO_ANSWER]],
  ["stop", "taken before", OWN, [NONE, /stop requested/]],
];

async function run(stream, link, action, fault, before, [runs, says, after = runs === CAPTURE ? NONE : runs], listed = true) {
  const mock = await startMockC64Server({ wifiStreams: { listed, ethernet: true } });
  const client = new C64Client(mock.baseUrl);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const { state } = mock;
  const wifi = state.wifiStreams;
  const call = async (tool, args, more = {}) => {
    const result = await toolRegistry.invoke(tool, args, { ...ctx, ...more });
    return [...result.content.map((part) => part.text ?? ""), ...(result.structuredContent?.data?.warnings ?? [])].join(" ");
  };
  const receiver = () => (link === "wifi" ? wifi.streams[stream]?.receiver ?? null : state.streams[stream]?.active ? state.streams[stream].target : null);
  const other = () => {
    if (link === "wifi") wifi.redirect(stream, OTHER, OPTIONS[stream]);
    else state.streams[stream] = { active: true, target: OTHER, address: "127.0.0.1", packetsSent: 0 };
  };
  try {
    if (before === OWN) await call("c64_stream", { op: "start", stream, target: OWN, interface: link });
    if (before === OTHER) other();
    assert.equal(receiver(), before);

    const asked = new Set([NEW]);
    const answer = (_stream, target) => {
      const givingBack = target === before && !(action === "start" && target === NEW);
      const kind = givingBack ? "give-back" : "start";
      if (!givingBack) asked.add(target);
      if (fault.includes(`${kind} refused`)) return fault.includes("not found") ? { status: 404, text: "Network Host Resolve Error" } : REFUSED;
      if (fault.includes(`${kind} unanswered`)) return "none";
      return !givingBack && fault.startsWith("start late") ? "late" : "ok";
    };
    if (link === "wifi") wifi.startAnswer = answer; else wifi.wiredStartAnswer = answer;
    let stops = 0;
    wifi.stopAnswer = () => (fault.includes("stop refused") ? REFUSED : fault === "stop unanswered" && (stops += 1) === 1 ? "none" : "ok");
    if (fault.includes("packet")) wifi.drop = () => true;
    // The late start happens after the call gave up, however long the call takes on a busy computer.
    let startNow = noop;
    if (fault === "start later than the wait") wifi.lateUntil = new Promise((resolve) => { startNow = resolve; });
    // Another client acts while the capture runs, so the device sends less sound than the capture needs until then.
    const interrupted = action === "capture" && /^(taken|stopped)/.test(fault);
    if (interrupted) { state.audioPacketLimit = 12; wifi.drop = (_stream, number) => number >= 12; }
    if (fault === "taken before") other();

    const abort = new AbortController();
    const long = ["taken", "stopped", "cancelled", "server"].some((word) => fault.startsWith(word)) && action === "capture";
    const args = {
      capture: () => (stream === "audio" ? ["c64_sound", { op: "capture_samples", count: !long ? 384 : /^(taken|stopped)/.test(fault) ? 6_000 : 60_000 }] : ["c64_graphics", { op: "capture_frame", count: !long ? 2 : /^(taken|stopped)/.test(fault) ? 8 : 32 }]),
      start: () => ["c64_stream", { op: "start", stream, target: NEW }],
      stop: () => ["c64_stream", { op: "stop", stream, ...(action.includes("target") ? { target: OTHER } : {}) }],
    }[action.split(/[ ,]/)[0]]();
    const running = call(args[0], { ...args[1], ...(listed ? { interface: link } : {}) }, { signal: abort.signal });
    if (long) {
      await until(() => ![before, null].includes(receiver()));
      await pause(60);
      if (fault.startsWith("taken")) other();
      if (fault.startsWith("stopped")) { if (link === "wifi") { other(); wifi.streams[stream] = null; } else await fetch(`${mock.baseUrl}/v1/streams/${stream}:stop`, { method: "PUT" }); }
      if (interrupted) state.audioPacketLimit = 0;
      if (fault.startsWith("cancelled")) abort.abort();
      if (fault.startsWith("server")) await client.endCaptures();
    }
    const said = await running;
    const left = receiver();
    if (runs === CAPTURE) assert.ok(receiver() && ![OWN, OTHER].includes(receiver()), `${receiver()}: ${said}`);
    else assert.equal(receiver(), runs, said);
    if (says) assert.match(said, says);
    else assert.ok(!/could not|redirected|restarted|no more|left running/.test(said), said);

    startNow();
    if (fault === "start later than the wait") await until(() => receiver() !== OTHER);
    wifi.stopAnswer = () => "ok";
    wifi.startAnswer = wifi.wiredStartAnswer = () => "ok";
    if (runs === NONE && after === NONE && listed) {
      wifi.drop = () => false;
      state.audioPacketLimit = null;
      await call(stream === "audio" ? "c64_sound" : "c64_graphics", { op: stream === "audio" ? "capture_samples" : "capture_frame", count: 2, interface: link });
      assert.equal(receiver(), NONE, "after a further capture");
    }
    await client.endCaptures();
    assert.equal(receiver(), after === CAPTURE ? left : after, "after the end of the server");
    assert.deepEqual(streamRecords(stream).filter((record) => !record.user), [], "no record of a capture stays");
  } finally {
    await mock.close();
    for (const name of ["video", "audio", "debug"]) for (const each of ["ethernet", "wifi"]) forgetUserStream(name, each);
  }
}

// Sound and pictures share the code for streams, so pictures run the rows that show their own captures.
const kinds = (fault, before) => (!fault.startsWith("*") && before === OWN && fault !== "taken before" ? ["audio", "video"] : ["audio"]);

for (const [index, link] of ["ethernet", "wifi"].entries()) {
  for (const [action, fault, before, ...expected] of ROWS) {
    if (!expected[index]) continue;
    for (const stream of kinds(fault, before)) {
      test(`${stream} over ${link}, ${action}, fault: ${fault.replace("*", "")}, before: ${before === OWN ? "own" : before === OTHER ? "another client" : "nothing"}`,
        () => withTakeOver("1", () => run(stream, link, action, fault.replace("*", ""), before, expected[index])));
    }
  }
}

for (const [action, fault, before, expected] of OLD) {
  for (const stream of kinds(fault, before)) {
    test(`${stream} on older firmware, ${action}, fault: ${fault.replace("*", "")}, before: ${before === OWN ? "own" : before === OTHER ? "another client" : "nothing"}`,
      () => withTakeOver("1", () => run(stream, "ethernet", action, fault.replace("*", ""), before, expected, false)));
  }
}

const NO_CABLE = { ethernet: false };
const NOTHING_ARRIVES = { wiredArrives: false };
const NO_WIRED_PACKET = /No packet arrived over Ethernet within 1000 ms/;
// interface auto: device, action, fault, what ran before on Ethernet and Wi-Fi, what runs afterwards on both, and what the call says.
const AUTO = [
  [{}, "capture", "cancelled", [NONE, OTHER], [NONE, OTHER], [/cancel|abort/i]],
  [NO_CABLE, "capture", "Wi-Fi start refused", [NONE, OWN], [NONE, OWN], [FAILED]],
  [NO_CABLE, "capture", "Wi-Fi start refused", [NONE, NONE], [NONE, NONE], [/Over Ethernet: .*link is down.*Over Wi-Fi: .*not released/]],
  [NO_CABLE, "start", "none", [NONE, NONE], [NONE, NEW], [OK]],
  [NO_CABLE, "start", "Wi-Fi start refused", [NONE, OWN], [NONE, OWN], [FAILED]],
  [NOTHING_ARRIVES, "capture", "none", [NONE, NONE], [NONE, NONE], [NO_WIRED_PACKET]],
  [NOTHING_ARRIVES, "capture", "none", [NONE, OTHER], [NONE, OTHER], [NO_WIRED_PACKET, REPLACED, BACK]],
  [NOTHING_ARRIVES, "capture", "Wi-Fi start refused", [NONE, NONE], [NONE, NONE], [FAILED]],
  [NOTHING_ARRIVES, "capture", "wired stop refused", [NONE, NONE], [CAPTURE, NONE], [NO_WIRED_PACKET, NOT_STOPPED]],
  [NOTHING_ARRIVES, "capture", "cancelled", [NONE, NONE], [NONE, NONE], [/cancel|abort/i]],
  [NOTHING_ARRIVES, "capture", "cancelled", [NONE, OTHER], [NONE, OTHER], [/cancel|abort/i]],
  [NOTHING_ARRIVES, "capture", "server ends", [NONE, OTHER], [NONE, OTHER], [/cancel|abort|shutting down/i]],
  [{}, "start", "none", [OWN, OWN], [NEW, OWN], [OK]],
  [{}, "stop", "none", [OWN, OWN], [NONE, NONE], [/over Ethernet to \S+ was stopped.*over Wi-Fi to \S+ was stopped/]],
  [{}, "stop", "none", [OWN, OTHER], [NONE, OTHER], [/over Ethernet to \S+ was stopped/, LEFT]],
];

/** A client of a mock device, with a tool call that returns every text of its result. */
async function withClient(wifiStreams, body) {
  const mock = await startMockC64Server({ wifiStreams });
  const client = new C64Client(mock.baseUrl);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const call = async (tool, args, more = {}) => {
    const result = await toolRegistry.invoke(tool, args, { ...ctx, ...more });
    return [...result.content.map((part) => part.text ?? ""), ...(result.structuredContent?.data?.warnings ?? [])].join(" ");
  };
  try {
    await body({ mock, client, call, state: mock.state, wifi: mock.state.wifiStreams });
  } finally {
    await mock.close().catch(noop);
    for (const name of ["video", "audio", "debug"]) for (const each of ["ethernet", "wifi"]) forgetUserStream(name, each);
  }
}

const CALLS = {
  audio: { capture: ["c64_sound", { op: "capture_samples", count: 384 }] },
  video: { capture: ["c64_graphics", { op: "capture_frame", count: 2 }] },
};
for (const stream of ["audio", "video"]) {
  CALLS[stream].start = ["c64_stream", { op: "start", stream, target: NEW }];
  CALLS[stream].stop = ["c64_stream", { op: "stop", stream }];
}

for (const [device, action, fault, before, runs, says] of AUTO) {
  const names = { [NONE]: "nothing", [OWN]: "own", [OTHER]: "another client" };
  // A second passes until the wired stream counts as not arriving.
  for (const stream of device.wiredArrives === false ? ["audio"] : ["audio", "video"]) {
    test(`${stream} with interface auto, ${device.ethernet === false ? "no cable" : device.wiredArrives === false ? "no wired packet arrives" : "cable"}, ${action}, fault: ${fault}, before: ${before.map((each) => names[each]).join(" and ")}`,
      () => withTakeOver("1", () => withClient({ ethernet: true, ...device }, async ({ client, call, state, wifi }) => {
        const receivers = () => [state.streams[stream]?.active ? state.streams[stream].target : null, wifi.streams[stream]?.receiver ?? null];
        for (const [index, link] of ["ethernet", "wifi"].entries()) {
          if (before[index] === OWN) await call("c64_stream", { op: "start", stream, target: OWN, interface: link });
          if (before[index] === OTHER && link === "wifi") wifi.redirect(stream, OTHER, OPTIONS[stream]);
          if (before[index] === OTHER && link === "ethernet") state.streams[stream] = { active: true, target: OTHER, address: "127.0.0.2", packetsSent: 0 };
        }
        assert.deepEqual(receivers(), before);
        if (fault === "Wi-Fi start refused") wifi.startAnswer = (_stream, target) => (target === before[1] ? "ok" : REFUSED);
        if (fault === "wired stop refused") wifi.stopAnswer = (_stream, link) => (link === "ethernet" ? REFUSED : "ok");
        const [tool, args] = CALLS[stream][action.split(" ")[0]];
        const abort = new AbortController();
        const ends = ["cancelled", "server ends"].includes(fault);
        const count = ends ? { count: stream === "audio" ? 60_000 : 32 } : {};
        const running = call(tool, { ...args, ...count }, { signal: abort.signal });
        if (ends) {
          await until(() => ![null, before[0]].includes(receivers()[0]));
          await pause(150);
          if (fault === "cancelled") abort.abort(); else await client.endCaptures();
        }
        const said = await running;
        const now = receivers();
        if (runs[0] === CAPTURE) assert.ok(now[0] && ![OWN, OTHER].includes(now[0]), said);
        assert.deepEqual(now.slice(runs[0] === CAPTURE ? 1 : 0), runs.slice(runs[0] === CAPTURE ? 1 : 0), said);
        for (const pattern of says) {
          if (pattern) assert.match(said, pattern);
          else assert.ok(!/could not|redirected|restarted|no more|left running/.test(said), said);
        }
        wifi.stopAnswer = () => "ok";
        await client.endCaptures();
        assert.deepEqual(receivers(), runs.map((each) => (each === CAPTURE ? NONE : each)), "after the end of the server");
      })));
  }
}

// A device that is off: each call fails at once with the error of the connection, and what is known about streams stays.
for (const listed of [true, false]) {
  for (const stream of ["audio", "video"]) {
    for (const action of ["capture", "start", "stop"]) {
      for (const before of [NONE, OWN]) {
        test(`[A:TOOL-766j] ${stream} on an unreachable device with ${listed ? "current" : "older"} firmware, ${action}, before: ${before ? "own" : "nothing"}`, () => withClient({ ethernet: true, listed }, async ({ mock, call, client }) => {
          if (before) await call("c64_stream", { op: "start", stream, target: OWN });
          else await call("c64_stream", { op: "stop", stream });
          await client.facadePromise;
          await mock.close();
          setBackOff(3_000);
          const records = JSON.stringify(streamRecords(stream));
          for (const expected of [/ECONN|hang up|closed unexpectedly|Unable to connect/, /unreachable/]) {
            const at = performance.now();
            const said = await call(...CALLS[stream][action]);
            assert.ok(performance.now() - at < 1_000, `${Math.round(performance.now() - at)} ms`);
            assert.match(said, expected);
            assert.ok(!/not known|tries it again|restarted|may run/.test(said), said);
          }
          assert.equal(JSON.stringify(streamRecords(stream)), records);
        }).finally(() => { setBackOff(); }));
      }
    }
  }
}
