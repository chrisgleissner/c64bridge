// What runs on the device, and what the call says, after every combination of an action, a fault and a stream that ran before.
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { forgetUserStream, streamRecords } from "../src/streamTargets.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";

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
const OTHER = "127.0.0.1:9";
const NEW = "127.0.0.1:29";
const CAPTURE = "the port of the capture";
const NONE = null;
const BACK = /was restarted toward 127\.0\.0\.1:(9|19)/;
const LOST_BACK = /could not be restarted toward 127\.0\.0\.1:(9|19): .*not released/;
const NOT_STOPPED = /could not be stopped: .*not released/;
const NO_MORE = /went to 127\.0\.0\.1:9, which gets it no more/;
const FAILED = /not released/;
const NO_ANSWER = /hang up|unreachable|no response/i;
const OK = null;

// action, fault, what ran before, then for Ethernet and for Wi-Fi: what runs afterwards and what the call says. `after`: what runs
// after the server ended as well. A fault with * takes seconds, because the HTTP client waits after a request without an answer.
const ROWS = [
  // A capture: start, stop and give-back.
  ["capture", "none", NONE, [NONE, OK], [NONE, OK]],
  ["capture", "none", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "none", OTHER, [NONE, NO_MORE], [OTHER, BACK]],
  ["capture", "start refused", NONE, [NONE, FAILED], [NONE, FAILED]],
  ["capture", "start refused", OWN, [OWN, FAILED], [OWN, FAILED]],
  ["capture", "start refused", OTHER, [OTHER, FAILED], [OTHER, FAILED]],
  ["capture", "start refused, give-back refused", OWN, null, [NONE, LOST_BACK]],
  ["capture", "start refused, give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["capture", "*start unanswered", NONE, [NONE, NO_ANSWER], [NONE, NO_ANSWER]],
  ["capture", "*start unanswered", OWN, [OWN, NO_ANSWER], [OWN, NO_ANSWER]],
  ["capture", "*start unanswered", OTHER, [NONE, NO_MORE], [OTHER, NO_ANSWER]],
  ["capture", "*start late", NONE, null, [NONE, NO_ANSWER]],
  ["capture", "*start late", OWN, null, [OWN, NO_ANSWER]],
  ["capture", "*start late", OTHER, null, [OTHER, NO_ANSWER]],
  ["capture", "*start later than the wait", OTHER, null, [OTHER, NO_ANSWER, OTHER]],
  ["capture", "no packet", OWN, null, [OWN, /no packet arrives here/]],
  ["capture", "no packet", OTHER, null, [OTHER, /no packet arrives here/]],
  ["capture", "stop refused", NONE, [CAPTURE, NOT_STOPPED, NONE], [CAPTURE, NOT_STOPPED, NONE]],
  ["capture", "stop refused", OWN, [CAPTURE, NOT_STOPPED, OWN], [CAPTURE, NOT_STOPPED, OWN]],
  ["capture", "stop refused", OTHER, [CAPTURE, NOT_STOPPED, NONE], [CAPTURE, NOT_STOPPED, OTHER]],
  ["capture", "*stop unanswered", NONE, [NONE, OK], [NONE, OK]],
  ["capture", "*stop unanswered", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "*stop unanswered", OTHER, [NONE, NO_MORE], [OTHER, BACK]],
  ["capture", "give-back refused", OWN, [NONE, LOST_BACK], [NONE, LOST_BACK]],
  ["capture", "give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["capture", "*give-back unanswered", OWN, [OWN, BACK], [OWN, BACK]],
  ["capture", "*give-back unanswered", OTHER, null, [OTHER, BACK]],
  ["capture", "taken by another client", OWN, [OTHER, /Another client redirected/], [OTHER, /Another client redirected/]],
  ["capture", "stopped by another client", OWN, [NONE, /does not send/], [NONE, /does not send/]],
  ["capture", "cancelled", NONE, [NONE, /cancel/i], [NONE, /cancel/i]],
  ["capture", "cancelled", OWN, [OWN, /cancel/i], [OWN, /cancel/i]],
  ["capture", "cancelled", OTHER, [NONE, /cancel/i], [OTHER, /cancel/i]],
  ["capture", "cancelled before a packet", OTHER, null, [OTHER, /abort|cancel/i]],
  ["capture", "server ends", OWN, [OWN, /shutting down|cancel/i], [OWN, /shutting down|cancel/i]],
  ["capture", "server ends", OTHER, [NONE, /shutting down|cancel/i], [OTHER, /shutting down|cancel/i]],
  ["capture without takeOver", "none", OTHER, null, [OTHER, /takeOver: true/]],
  // c64_stream start: the stream stays, also after the end of the server.
  ["start", "none", NONE, [NEW, OK, NEW], [NEW, OK, NEW]],
  ["start", "none", OWN, [NEW, OK, NEW], [NEW, OK, NEW]],
  ["start", "none", OTHER, [NEW, NO_MORE, NEW], [NEW, /went to 127\.0\.0\.1:9 and was redirected here/, NEW]],
  ["start", "start refused", NONE, [NONE, FAILED], [NONE, FAILED]],
  ["start", "start refused, receiver not found", NONE, [NONE, /could not resolve/], null],
  ["start", "start refused, receiver not found", OWN, [OWN, /could not resolve/, OWN], null],
  ["capture", "start refused, receiver not found", OWN, [OWN, /could not resolve/], null],
  ["start", "start refused", OWN, [OWN, FAILED, OWN], [OWN, FAILED, OWN]],
  ["start", "start refused", OTHER, [OTHER, FAILED, OTHER], [OTHER, FAILED, OTHER]],
  ["start", "start refused, give-back refused", OTHER, null, [NONE, LOST_BACK]],
  ["start", "*start unanswered", NONE, [NONE, NO_ANSWER], [NONE, NO_ANSWER]],
  ["start", "*start unanswered", OWN, [OWN, NO_ANSWER, OWN], [OWN, NO_ANSWER, OWN]],
  ["start", "*start unanswered", OTHER, [NONE, NO_MORE], [OTHER, NO_ANSWER]],
  ["start", "*start late", OWN, null, [OWN, NO_ANSWER, OWN]],
  // c64_stream stop with the interface.
  ["stop", "none", NONE, [NONE, /was not running/], [NONE, /was not running/]],
  ["stop", "none", OWN, [NONE, /to 127\.0\.0\.1:19 was stopped/], [NONE, /to 127\.0\.0\.1:19 was stopped/]],
  ["stop", "none", OTHER, [NONE, /went to 127\.0\.0\.1:9 and was stopped/], [NONE, /went to 127\.0\.0\.1:9 and was stopped/]],
  ["stop", "stop refused", OWN, [OWN, NOT_STOPPED, OWN], [OWN, NOT_STOPPED, OWN]],
  ["stop", "stop refused", OTHER, [OTHER, NOT_STOPPED], [OTHER, NOT_STOPPED]],
  ["stop", "*stop unanswered", OWN, [NONE, /to 127\.0\.0\.1:19 was stopped/], [NONE, /to 127\.0\.0\.1:19 was stopped/]],
  ["stop", "taken before", OWN, [OTHER, /goes to 127\.0\.0\.1:9.*left running/], [OTHER, /goes to 127\.0\.0\.1:9.*left running/]],
];

async function run(stream, link, action, fault, before, [runs, says, after = runs === CAPTURE ? NONE : runs]) {
  const mock = await startMockC64Server({ wifiStreams: { ethernet: true, lateMs: fault === "start later than the wait" ? 5_500 : 500 } });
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
    wifi.stopAnswer = () => (fault === "stop refused" ? REFUSED : fault === "stop unanswered" && (stops += 1) === 1 ? "none" : "ok");
    if (fault.includes("packet")) wifi.drop = () => true;
    if (fault === "taken before") other();

    const abort = new AbortController();
    const long = ["taken", "stopped", "cancelled", "server"].some((word) => fault.startsWith(word)) && action === "capture";
    const args = {
      capture: () => (stream === "audio" ? ["c64_sound", { op: "capture_samples", count: long ? 60_000 : 384 }] : ["c64_graphics", { op: "capture_frame", count: !long ? 2 : /^(taken|stopped)/.test(fault) ? 8 : 32 }]),
      start: () => ["c64_stream", { op: "start", stream, target: NEW }],
      stop: () => ["c64_stream", { op: "stop", stream }],
    }[action.split(" ")[0]]();
    const takeOver = before === OTHER && link === "wifi" && action !== "stop" && !action.includes("without");
    const running = call(args[0], { ...args[1], interface: link, ...(takeOver ? { takeOver } : {}) }, { signal: abort.signal });
    if (long) {
      await until(() => ![before, null].includes(receiver()));
      await pause(60);
      if (fault.startsWith("taken")) other();
      if (fault.startsWith("stopped")) { if (link === "wifi") { other(); wifi.streams[stream] = null; } else await fetch(`${mock.baseUrl}/v1/streams/${stream}:stop`, { method: "PUT" }); }
      if (fault.startsWith("cancelled")) abort.abort();
      if (fault.startsWith("server")) await client.endCaptures();
    }
    const said = await running;
    if (runs === CAPTURE) assert.ok(receiver() && ![OWN, OTHER].includes(receiver()), `${receiver()}: ${said}`);
    else assert.equal(receiver(), runs, said);
    if (says) assert.match(said, says);
    else assert.ok(!/could not|redirected|restarted|no more|left running/.test(said), said);

    if (fault === "start later than the wait") await until(() => receiver() !== OTHER);
    wifi.stopAnswer = () => "ok";
    wifi.startAnswer = wifi.wiredStartAnswer = () => "ok";
    if (runs === NONE) {
      wifi.drop = () => false;
      await call(stream === "audio" ? "c64_sound" : "c64_graphics", { op: stream === "audio" ? "capture_samples" : "capture_frame", count: 2, interface: link });
      assert.equal(receiver(), NONE, "after a further capture");
    }
    await client.endCaptures();
    assert.equal(receiver(), after, "after the end of the server");
    assert.deepEqual(streamRecords(stream).filter((record) => !record.user), [], "no record of a capture stays");
  } finally {
    await mock.close();
    for (const name of ["video", "audio", "debug"]) for (const each of ["ethernet", "wifi"]) forgetUserStream(name, each);
  }
}

for (const [index, link] of ["ethernet", "wifi"].entries()) {
  for (const [action, fault, before, ...expected] of ROWS) {
    if (!expected[index]) continue;
    const slow = fault.startsWith("*");
    for (const stream of slow ? ["audio"] : ["audio", "video"]) {
      test(`${stream} over ${link}, ${action}, fault: ${fault.replace("*", "")}, before: ${before === OWN ? "own" : before === OTHER ? "another client" : "nothing"}`,
        () => run(stream, link, action, fault.replace("*", ""), before, expected[index]));
    }
  }
}
