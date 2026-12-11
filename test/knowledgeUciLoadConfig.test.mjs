import test from "#test/runner";
import assert from "#test/assert";
import { judge, scenarios } from "../scripts/hil/knowledge/cases/uci-load-config.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("scenarios: the line of 320 characters, the CPU Speed pair and the default name", { skip: skipOnBun }, () => {
  const s = scenarios({ cpuSpeedInvalid: "64", cpuSpeedValid: "5" });
  const lens = (id) => Math.max(...s.find((x) => x.id === id).text.split("\n").map((l) => l.length));
  assert.equal(lens("len319"), 319);
  assert.equal(lens("len320"), 320);
  assert.equal(s.find((x) => x.id === "name40").text.split("\n")[1].indexOf("="), 40);
  assert.deepEqual(s.find((x) => x.id === "default").send, [4, 0x50]);
  assert.deepEqual(s.filter((x) => x.ids.includes("UCI-196")).map((x) => x.status), ["89,CONFIG FILE HAD ERRORS", "00,OK"]);
  assert.equal(scenarios({}).some((x) => x.id.startsWith("cpu")), false);
});

test("judge rejects a wrong status, a missing log line, a log above 508 bytes, a log that starts at an early line and a wrong readback", { skip: skipOnBun }, () => {
  const all = scenarios({}); const def = all[0], errors = all.find((x) => x.id === "nostore"), log = all.find((x) => x.id === "log");
  assert.deepEqual(judge(def, { status: "00,OK", resp: "", respCount: 0 }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 12 }), []);
  assert.equal(judge(def, { status: "89,CONFIG FILE HAD ERRORS", resp: "" }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 12 }).length, 1);
  assert.equal(judge(def, { status: "00,OK", resp: "" }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 11 }).length, 1);
  const good = { status: "89,CONFIG FILE HAD ERRORS", resp: "Line 1: x", respCount: 40 };
  assert.deepEqual(judge(errors, good, {}), []);
  assert.equal(judge(errors, { ...good, resp: "Line 2: x" }, {}).length, 1);
  assert.deepEqual(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 508, resp: "ne number 40: x\nLine 41: y" }, {}), []);
  assert.equal(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "Line 1: x", respCount: 508 }, {}).length >= 1, true);
  assert.equal(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 512 }, {}).length >= 1, true);
  assert.equal(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 100 }, {}).length >= 1, true);
});

test("judge reports a timeout even when status and readback match", { skip: skipOnBun }, () => {
  const def = scenarios({})[0];
  assert.deepEqual(judge(def, { status: "00,OK", resp: "", respCount: 0, timeout: true }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 12 }), ["timeout"]);
});

test("on the closed C64U build no over-long line, long item name or unterminated file name is sent; the ramp stops at 128 characters", { skip: skipOnBun }, () => {
  const closed = scenarios({ closed: true }), open = scenarios({});
  assert.equal(closed.some((x) => x.risky), false);
  assert.deepEqual(closed.filter((x) => x.ramp).map((x) => x.id), ["ramp100", "ramp127", "ramp128"]);
  for (const x of closed.filter((y) => y.ramp)) assert.ok(Math.max(...x.text.split("\n").map((l) => l.length)) <= 128);
  assert.ok(Math.max(...closed.flatMap((x) => x.text?.split("\n").map((l) => l.length) ?? [0])) <= 128);
  for (const id of ["len319", "len320", "name39", "name40", "unterminated"]) assert.ok(open.some((x) => x.id === id), id);
});

test("judge accepts a log of any non-zero length up to 508 bytes", { skip: skipOnBun }, () => {
  const log = scenarios({}).find((x) => x.id === "log");
  const slot = (n) => ({ status: log.status, respCount: n, resp: "Line 40: x", timeout: false });
  assert.deepEqual(judge(log, slot(354), {}), []);
  assert.equal(judge(log, slot(509), {}).length, 1);
  assert.equal(judge(log, slot(0), {}).length, 1);
});
