import { test } from "node:test";
import assert from "node:assert/strict";
import { framesOk, jiffyDeltas, KNOWN_CODES, openBlocks, openLoop, scanGroups, streamPayloadMatches } from "../scripts/hil/knowledge/cases/uci-network-commands.mjs";

test("the scan covers every code from 00 to 3F that the command table does not use, in programs of at most 24 commands", () => {
  const groups = scanGroups();
  assert.ok(groups.every((g) => g.length <= 24));
  const all = groups.flat();
  assert.equal(all.length, 0x40 - KNOWN_CODES.length);
  assert.ok(!all.includes(0x10) && !all.includes(0x11) && !all.includes(0x0a));
  assert.ok(all.includes(0x0b) && all.includes(0x00) && all.includes(0x3f));
});

test("stream payload check compares the count and the byte pattern at the stream offset", () => {
  const hex = Buffer.from([0x00, 0x02, 0x00, 0x01, 0x02, 0x03]).toString("hex");
  assert.equal(streamPayloadMatches(hex, 512, 512), true);
  assert.equal(streamPayloadMatches(hex, 511, 512), false);
  assert.equal(streamPayloadMatches(hex, 512, 511), false);
});

test("jiffy differences wrap at 256", () => {
  assert.deepEqual(jiffyDeltas([254, 10], [1, 12]), [3, 2]);
});

test("a blocking READ takes 2 or 3 frames, an immediate one 0 or 1", () => {
  const twoThree = Array.from({ length: 20 }, (_, i) => 2 + (i % 2));
  assert.equal(framesOk(twoThree, true), true);
  assert.equal(framesOk(twoThree, false), false);
  assert.equal(framesOk(Array(20).fill(0), false), true);
  assert.equal(framesOk(Array(20).fill(0), true), false);
  assert.equal(framesOk([2, 3, 4, ...Array(17).fill(2)], true), false);
  assert.equal(framesOk([2, 3], true), false, "too few samples");
});

test("OPEN_TCP counts as blocking only after 3 s with an ERROR ON CONNECT status", () => {
  assert.equal(openBlocks(18100, "11,ERROR ON CONNECT: 113"), true);
  assert.equal(openBlocks(2999, "11,ERROR ON CONNECT: 113"), false);
  assert.equal(openBlocks(18100, "00,OK"), false);
});

test("the open loop closes every handle only when asked, and keeps the open command and the close command as data after the code", () => {
  const withClose = openLoop([3, 7, 1, 0, 0x31, 0], { max: 40, closeAll: true });
  const without = openLoop([3, 7, 1, 0, 0x31, 0], { max: 40, closeAll: false });
  assert.match(withClose, /cl: ldx \$c802/);
  assert.doesNotMatch(without, /cl: ldx/);
  assert.match(without, /cmp #40/);
  assert.match(withClose, /ocmd: \.byte \$3, \$7, \$1, \$0, \$31, \$0/);
});

test("pushedFramesOk: 3 or 4 frames and one poll per frame when the build waits, 0 or 1 when it does not", async () => {
  const { pushedFramesOk } = await import("../scripts/hil/knowledge/cases/uci-network-pushed-read.mjs");
  for (const n of [3, 4]) assert.equal(pushedFramesOk(true, n, n), true);
  assert.equal(pushedFramesOk(true, 2, 2), false);
  assert.equal(pushedFramesOk(true, 5, 5), false);
  assert.equal(pushedFramesOk(true, 1, 1), false);
  assert.equal(pushedFramesOk(true, 3, 2), false);
  assert.equal(pushedFramesOk(false, 1, 1), true);
  assert.equal(pushedFramesOk(false, 2, 2), false);
  assert.equal(pushedFramesOk(null, 3, 3), false);
});

test("readWaitOk: 35 to 48 ms when the build waits 40 ms in 5 ms ticks, at most 5 ms when it answers at once", async () => {
  const { readWaitOk } = await import("../scripts/hil/knowledge/cases/uci-network-commands.mjs");
  for (const ms of [35, 37.03, 45.68, 47.2, 48]) assert.equal(readWaitOk(ms, true), true);
  for (const ms of [25, 34.9, 48.1, 55]) assert.equal(readWaitOk(ms, true), false);
  for (const ms of [0, 2.06, 3.05, 5]) assert.equal(readWaitOk(ms, false), true);
  for (const ms of [5.1, 40]) assert.equal(readWaitOk(ms, false), false);
  assert.equal(readWaitOk(40, null), false);
  assert.equal(readWaitOk(NaN, true), false);
});

test("udpPoolOk and socketLimitOk fail when a bound, the failing status, the host count or a close is wrong", async () => {
  const { udpPoolOk, socketLimitOk } = await import("../scripts/hil/knowledge/cases/uci-network-commands.mjs");
  const udp = { pool: 8, opened: 4, failedStatus: "85,ERROR OPENING SOCKET", badClose: 0 };
  assert.equal(udpPoolOk(udp), true);
  for (const bad of [{ pool: null }, { opened: 0 }, { opened: 9 }, { failedStatus: "00,OK" }, { badClose: 1 }]) assert.equal(udpPoolOk({ ...udp, ...bad }), false);
  assert.equal(udpPoolOk({ pool: 32, opened: 16, failedStatus: "85,x", badClose: 0 }), false);
  const tcp = { limit: 16, done: true, opened: 9, failedStatus: "85,ERROR OPENING SOCKET", hostConnections: 9, badClose: 0, allClosed: true };
  assert.equal(socketLimitOk(tcp), true);
  for (const bad of [{ limit: null }, { done: false }, { opened: 0, hostConnections: 0 }, { opened: 16, hostConnections: 16 }, { failedStatus: "11,x" }, { hostConnections: 8 }, { badClose: 1 }, { allClosed: false }]) assert.equal(socketLimitOk({ ...tcp, ...bad }), false);
});
