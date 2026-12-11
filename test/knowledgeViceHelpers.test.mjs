import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Monitor, memArgs, name, u16, u32 } from "../scripts/hil/knowledge/vice.mjs";

const fakeSocket = () => Object.assign(new EventEmitter(), { written: [], write(b) { this.written.push(Buffer.from(b)); } });
const response = (type, err, id, body) => {
  const h = Buffer.alloc(12);
  h[0] = 2; h[1] = 2; h.writeUInt32LE(body.length, 2); h[6] = type; h[7] = err; h.writeUInt32LE(id, 8);
  return Buffer.concat([h, Buffer.from(body)]);
};

test("integer and field encoders are little endian", () => {
  assert.deepEqual(u16(0x1234), [0x34, 0x12]);
  assert.deepEqual(u32(0xfedcba98), [0x98, 0xba, 0xdc, 0xfe]);
  assert.deepEqual(name("Speed"), [5, 0x53, 0x70, 0x65, 0x65, 0x64]);
  assert.deepEqual(memArgs(0xc000, 0xc0ff, { bank: 3 }), [0, 0x00, 0xc0, 0xff, 0xc0, 0, 3, 0]);
});

test("the monitor client frames a command and reassembles a response split across chunks", () => {
  const s = fakeSocket();
  const m = new Monitor(s);
  const id = m.send(0x81, [1, 2]);
  assert.deepEqual([...s.written[0]], [2, 2, 2, 0, 0, 0, id, 0, 0, 0, 0x81, 1, 2]);
  const r = response(0x81, 0x8f, id, [9, 8, 7]);
  s.emit("data", r.subarray(0, 5));
  assert.equal(m.frames.length, 0);
  s.emit("data", r.subarray(5, 14));
  assert.equal(m.frames.length, 0);
  s.emit("data", Buffer.concat([r.subarray(14), response(0x01, 0, 0xffffffff, [])]));
  assert.equal(m.frames.length, 2);
  assert.deepEqual({ type: m.frames[0].type, err: m.frames[0].err, id: m.frames[0].id, body: [...m.frames[0].body] }, { type: 0x81, err: 0x8f, id, body: [9, 8, 7] });
  assert.equal(m.frames[1].id, 0xffffffff);
  assert.equal(m.frames[0].header.length, 12);
});
