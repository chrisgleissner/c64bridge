import test from "node:test";
import assert from "node:assert/strict";
import { annotate, findRow, schedule } from "../web/lib/bm.js";
import { clipFrame, clipRange, emulatedFrame } from "../web/lib/clip.js";
import { commandLines } from "../web/lib/dom.js";
import { excerpt, jsonLines, limitLines, wrapWords } from "../web/lib/json.js";
import { focusAt, isDimmed, visibleBeats } from "../web/lib/slots.js";
import { callNumbers, findMessage, monitorFrames } from "../web/lib/trace.js";

const request = (command, reqId, body) => {
  const head = Buffer.alloc(11);
  head.writeUInt16BE(0x0202, 0);
  head.writeUInt32LE(body.length, 2);
  head.writeUInt32LE(reqId, 6);
  head[10] = command;
  return Buffer.concat([head, Buffer.from(body)]);
};
const response = (type, reqId, body) => {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0x0202, 0);
  head.writeUInt32LE(body.length, 2);
  head[6] = type;
  head.writeUInt32LE(reqId, 8);
  return Buffer.concat([head, Buffer.from(body)]);
};

// 10 PRINT"HI" at $0801, followed by the end-of-program marker.
const PROGRAM = [0x0a, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x48, 0x49, 0x22, 0x00, 0x00, 0x00];
const setProgram = request(0x02, 1, [1, 0x01, 0x08, 0x0c, 0x08, 0, 0, 0, ...PROGRAM]);
const feed = request(0x72, 2, [4, 0x52, 0x55, 0x4e, 0x0d]);
const readScreen = request(0x01, 3, [0, 0x00, 0x04, 0xe7, 0x07, 0, 0, 0]);
const reply = response(0x01, 3, Array(3000).fill(7));

function trace() {
  const records = [];
  const bm = (conn, dir, hex, frames) => records.push({ seq: records.length + 1, ch: "bm", conn, dir, mcpId: 4, frames, hex });
  const frame = (name, cmd, reqId, bytes) => ({ name, cmd, reqId, len: bytes.length - 11 });
  records.push({ seq: 0, ch: "mcp", kind: "request", id: 4, call: 2, method: "tools/call", bytes: 10, raw: '{"id":4,"params":{"name":"t","arguments":{}}}' });
  bm(1, "c2s", setProgram.toString("hex"), [frame("memory set", 2, 1, setProgram)]);
  // One request in two chunks, and two connections.
  bm(1, "c2s", feed.subarray(0, 6).toString("hex"), []);
  bm(1, "c2s", feed.subarray(6).toString("hex"), [frame("keyboard feed", 0x72, 2, feed)]);
  bm(2, "c2s", readScreen.toString("hex"), [frame("memory get", 1, 3, readScreen)]);
  bm(2, "s2c", { elided: { bytes: reply.length, sha256: "", head: reply.toString("hex").slice(0, 256) } }, [{ type: 1, error: 0, reqId: 3, len: 3000 }]);
  records.push({ seq: 9, ch: "mcp", kind: "response", id: 4, call: 2, latencyMs: 12, bytes: 20, raw: '{"id":4,"result":{}}' });
  return records;
}

test("findMessage resolves calls and fails on a reference the trace does not hold", () => {
  assert.equal(findMessage(trace(), { call: 2, part: "response" }).record.latencyMs, 12);
  assert.throws(() => findMessage(trace(), { call: 3 }), /no shot call 3 request/);
});

test("monitorFrames reassembles chunks, names responses and keeps the head of elided bytes", () => {
  const frames = monitorFrames(trace(), 2);
  assert.deepEqual(frames.map((f) => [f.dir, f.name, f.conn]), [["c2s", "memory set", 1], ["c2s", "keyboard feed", 1], ["c2s", "memory get", 2], ["s2c", "memory get", 2]]);
  assert.deepEqual(Buffer.from(frames[1].bytes), feed);
  assert.equal(frames[3].size, reply.length);
  assert.equal(frames[3].known, 128);
  assert.deepEqual(callNumbers(trace(), 2), { bmRequests: 3, connections: 2, requestBytes: 10, responseBytes: 20, latencyMs: 12 });
});

test("a monitor row is found by name, first address and what comes before it", () => {
  const rows = monitorFrames(trace(), 2).filter((f) => f.dir === "c2s");
  assert.equal(findRow(rows, { name: "memory get", start: "$0400", after: "keyboard feed" }), 2);
  assert.throws(() => findRow(rows, { name: "memory set", start: "$0400" }), /no monitor frame/);
});

test("clips map video frames to PAL frames, hold or loop", () => {
  const shot = { frames: 100, marks: { a: { first: 10, count: 20 } }, transitions: [{ state: "boss", frame: 30 }] };
  assert.equal(emulatedFrame(400), 401);
  assert.equal(clipFrame(clipRange(shot, { mark: "a" }), 500), 29);
  assert.equal(clipFrame(clipRange(shot, { mark: "a" }), 25, true), 15);
  assert.deepEqual(clipRange(shot, { from: "boss+10", frames: 5 }), { first: 40, count: 5 });
  assert.throws(() => clipRange(shot, { mark: "b" }), /no mark b/);
  assert.throws(() => clipRange(shot, { from: "boss+90" }), /outside/);
});

test("a beat replaces the earlier beats of its slot unless it keeps them", () => {
  const beats = [{ at: 0, id: 1 }, { at: 10, id: 2, keep: true }, { at: 20, id: 3 }, { at: 30, id: 4, until: 40 }];
  const ids = (f) => (visibleBeats(beats, f, () => "s").get("s") ?? []).map((b) => b.id);
  assert.deepEqual([ids(5), ids(15), ids(25), ids(35), ids(45)], [[1], [1, 2], [3], [4], []]);
});

test("text wraps between words, and a command breaks before its long options", () => {
  assert.deepEqual(wrapWords("one two three", 7), ["one two", "three"]);
  assert.deepEqual(commandLines("tool add name --scope user -e A=1 -- npx -y name@latest", 40), ["tool add name", "--scope user -e A=1", "-- npx -y name@latest"]);
});

test("the latest picture or panel beat has the focus", () => {
  const beats = [{ at: 0, do: "c64" }, { at: 20, do: "quote" }, { at: 40, do: "c64", focus: false }, { at: 60, do: "focus", on: "pane" }, { at: 80, do: "pane-tag" }];
  assert.deepEqual([0, 30, 50, 90].map((f) => focusAt(beats, f).on), ["pane", "panel", "panel", "pane"]);
  assert.equal(focusAt(beats, 90).at, 60);
});

test("annotations are read from the bytes and fail when the frame says something else", () => {
  const rows = monitorFrames(trace(), 2).filter((f) => f.dir === "c2s");
  const program = annotate(rows[0], "program");
  assert.deepEqual(program.lines, ["writes $0801-$080C, 12 bytes", "line 10, 99 = PRINT token:"]);
  assert.equal(program.dump[program.mark], 0x99);
  assert.deepEqual(annotate(rows[1], "keys").lines, ["types RUN + RETURN"]);
  assert.deepEqual(annotate(rows[2], "screen").lines, ["reads $0400-$07E7: screen memory"]);
  assert.throws(() => annotate(rows[2], "program"), /does not write a BASIC program/);
  assert.throws(() => annotate(rows[0], "keys"), /not a keyboard feed/);
  assert.equal(findRow(rows, { name: "memory get", start: "$0400", after: "keyboard feed" }), 2);
  assert.throws(() => findRow(rows, { name: "memory set", start: "$0400" }), /no monitor frame/);
});

test("rows share the time equally, paused rows hold longer", () => {
  assert.deepEqual(schedule({ count: 4, start: 100, span: 100, pauses: [1], pauseFrames: 60 }), [100, 110, 180, 190]);
  assert.deepEqual(schedule({ count: 3, start: 5, every: 7 }), [5, 12, 19]);
  assert.throws(() => schedule({ count: 4, start: 0, span: 60, pauses: [1], pauseFrames: 60 }), /do not fit/);
});

test("JSON wraps at the column limit without losing characters, and long output is summarised", () => {
  const value = { op: "upload", program: '10 PRINT "HELLO FROM YOUR AGENT"\n20 PRINT "AGAIN"', n: [1, {}] };
  const lines = jsonLines(value, { columns: 24 }).map((line) => line.map((part) => part.text).join(""));
  assert.ok(lines.every((line) => line.length <= 24), lines.join("\n"));
  const joined = lines.map((line) => line.trim()).join("").replaceAll(" ", "");
  assert.equal(joined, JSON.stringify(value).replaceAll(" ", ""));
  const limited = limitLines(jsonLines(value, { columns: 24 }), 3);
  assert.equal(limited.length, 3);
  assert.match(limited[2][0].text, /^\.\.\. \+\d+ lines$/);
  assert.deepEqual(wrapWords("one two three", 7), ["one two", "three"]);
});

test("an excerpt surrounds the last occurrence of each needle", () => {
  const text = ["x", "HI", "a", "b", "c", "HI", "d", "e"].join("\n");
  const shown = excerpt(text, ["HI"], { before: 1, after: 1 });
  assert.deepEqual(shown, [{ more: 4 }, { text: "c", index: 4 }, { text: "HI", index: 5 }, { text: "d", index: 6 }, { more: 1 }]);
  assert.throws(() => excerpt(text, ["missing"]), /does not contain/);
});

test("a payoff keeps the picture and the confirming panel at full strength", () => {
  const program = { at: 20, do: "program" };
  const answer = { at: 60, do: "quote", payoff: true, until: 200 };
  const beats = [{ at: 0, do: "c64" }, program, answer, { at: 120, do: "c64" }];
  assert.equal(focusAt(beats, 59).on, "panel");
  for (const frame of [60, 150, 199]) {
    const focus = focusAt(beats, frame);
    assert.deepEqual([focus.on, focus.at, focus.beat], ["payoff", 60, answer]);
    assert.equal(isDimmed(focus, "pane", beats[3]), false);
    assert.equal(isDimmed(focus, "panel", answer), false);
    assert.equal(isDimmed(focus, "panel", program), true);
    assert.equal(isDimmed(focus, undefined, beats[0]), false);
  }
  const after = focusAt(beats, 200);
  assert.equal(after.on, "pane");
  assert.equal(isDimmed(after, "panel", answer), true);
});
