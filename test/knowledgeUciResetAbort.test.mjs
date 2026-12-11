import test from "#test/runner";
import assert from "#test/assert";
import { CLOSE_WAIT_MS, KNOWN, inFlightVerdict, judge } from "../scripts/hil/knowledge/cases/uci-reset-abort.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("judge accepts a closed socket, an idle interface and a working IDENTIFY", { skip: skipOnBun }, () => {
  const ok = { connected: true, closedAfterMs: 1500, stateAtStart: 0, identify: "CONTROL TARGET V1.1" };
  assert.deepEqual(judge(ok), []);
  assert.equal(judge({ ...ok, connected: false }).length, 1);
  assert.equal(judge({ ...ok, closedAfterMs: null }).length, 1);
  assert.equal(judge({ ...ok, closedAfterMs: CLOSE_WAIT_MS + 1 }).length, 1);
  assert.equal(judge({ ...ok, stateAtStart: 0x10 }).length, 1);
  assert.equal(judge({ ...ok, identify: "" }).length, 1);
});

import { buildContains } from "../scripts/hil/knowledge/builds.mjs";
test("the in-flight round is judged only on a build that contains the deferral commit", { skip: skipOnBun }, () => {
  assert.deepEqual(inFlightVerdict({ contains: true }, ["x"]), { judged: true, bad: ["x"] });
  assert.deepEqual(inFlightVerdict({ contains: false }, ["x"]), { judged: false, bad: [] });
  assert.deepEqual(inFlightVerdict({ contains: null }, ["x"]), { judged: false, bad: [] });
});

test("the list of known builds says U64 ea0ec543 lacks and U2 bc1e47f8 has the deferral commit", { skip: skipOnBun }, () => {
  const none = { repo: "/nonexistent", git: () => 128 };
  assert.equal(buildContains("ea0ec5432abcdef", "4418c4af0", { known: KNOWN, ...none }).contains, false);
  assert.equal(buildContains("bc1e47f85abcdef", "4418c4af0", { known: KNOWN, ...none }).contains, true);
  assert.equal(buildContains("31687dbd", "4418c4af0", { known: KNOWN, ...none }).contains, null);
});
