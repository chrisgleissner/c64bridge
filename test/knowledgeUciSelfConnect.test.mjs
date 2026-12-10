import test from "#test/runner";
import assert from "#test/assert";
import { connectionCommands } from "../scripts/hil/knowledge/cases/uci-self-connect.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("connectionCommands with a request: open, write, two reads, close; the handle is patched into the four later commands", { skip: skipOnBun }, () => {
  const c = connectionCommands(5, "127.0.0.1", 80, "GET / HTTP/1.1\r\n\r\n");
  assert.equal(c.length, 5);
  assert.deepEqual(c[0].bytes.slice(0, 4), [3, 7, 80, 0]);
  assert.deepEqual([...c[0].after.matchAll(/sta cmd(\d+)\+2/g)].map((m) => Number(m[1])), [6, 7, 8, 9]);
  assert.deepEqual(c.map((x) => x.bytes[1]), [7, 0x11, 0x10, 0x10, 9]);
});

test("connectionCommands without a request: open, two reads, close; port 21 is sent as low and high byte", { skip: skipOnBun }, () => {
  const c = connectionCommands(0, "localhost", 21, null);
  assert.deepEqual(c.map((x) => x.bytes[1]), [7, 0x10, 0x10, 9]);
  assert.deepEqual([...c[0].after.matchAll(/sta cmd(\d+)\+2/g)].map((m) => Number(m[1])), [1, 2, 3]);
  assert.deepEqual(c[0].bytes.slice(2, 4), [21, 0]);
});
