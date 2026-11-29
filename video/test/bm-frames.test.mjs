import assert from "node:assert/strict";
import test from "node:test";
import { parseBm } from "../lib/bm-frames.mjs";

const hex = (value) => Buffer.from(value.replaceAll(" ", ""), "hex");

test("parses a c2s request and names its command", () => {
  const { frames, rest } = parseBm(hex("02 02 01 00 00 00 03 00 00 00 cc 00"), "c2s");
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], {
    cmd: 204,
    name: "reset",
    reqId: 3,
    len: 1,
    body: Buffer.from([0]),
  });
  assert.equal(frames[0].name, "reset");
  assert.equal(frames[0].reqId, 3);
  assert.equal(frames[0].len, 1);
  assert.equal(rest.length, 0);
});

test("parses an s2c response", () => {
  const { frames, rest } = parseBm(hex("02 02 00 00 00 00 81 00 05 00 00 00"), "s2c");
  assert.deepEqual(frames, [{ type: 129, error: 0, reqId: 5, len: 0, body: Buffer.alloc(0) }]);
  assert.equal(rest.length, 0);
});

test("parses multiple frames and keeps a split frame wholly in rest", () => {
  const request = hex("02 02 01 00 00 00 03 00 00 00 cc 00");
  const twice = parseBm(Buffer.concat([request, request]), "c2s");
  assert.equal(twice.frames.length, 2);
  assert.equal(twice.rest.length, 0);

  const split = parseBm(request.subarray(0, 5), "c2s");
  assert.deepEqual(split.frames, []);
  assert.deepEqual(split.rest, request.subarray(0, 5));
});

test("retains a valid incomplete magic prefix and rejects invalid framing or direction", () => {
  assert.deepEqual(parseBm(Buffer.from([0x02]), "s2c"), {
    frames: [],
    rest: Buffer.from([0x02]),
  });
  assert.throws(() => parseBm(Buffer.from([0x03, 0x02]), "c2s"), /expected 02 02/);
  assert.throws(() => parseBm(Buffer.from([0x02, 0x03]), "s2c"), /expected 02 02/);
  assert.throws(() => parseBm(Buffer.alloc(0), "both"), /dir must be/);
});
