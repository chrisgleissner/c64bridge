import test from "#test/runner";
import assert from "#test/assert";
import { judge } from "../scripts/hil/knowledge/cases/uci-reset-abort.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("judge accepts a closed socket, an idle interface and a working IDENTIFY", { skip: skipOnBun }, () => {
  const ok = { connected: true, closedAfterMs: 1500, stateAtStart: 0, identify: "CONTROL TARGET V1.1" };
  assert.deepEqual(judge(ok), []);
  assert.equal(judge({ ...ok, connected: false }).length, 1);
  assert.equal(judge({ ...ok, closedAfterMs: null }).length, 1);
  assert.equal(judge({ ...ok, closedAfterMs: 9000 }).length, 1);
  assert.equal(judge({ ...ok, stateAtStart: 0x10 }).length, 1);
  assert.equal(judge({ ...ok, identify: "" }).length, 1);
});
