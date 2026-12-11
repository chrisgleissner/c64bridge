import test from "#test/runner";
import assert from "#test/assert";
import { judge, scenarios } from "../scripts/hil/knowledge/cases/uci-load-config.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("scenarios: the line of 320 characters, the CPU Speed pair and the default name", { skip: skipOnBun }, () => {
  const s = scenarios({ cpuSpeedInvalid: "64", cpuSpeedValid: "5" });
  const long = s.find((x) => x.id === "long");
  assert.ok(long.text.split("\n").some((l) => l.length === 320));
  assert.deepEqual(s.find((x) => x.id === "default").send, [4, 0x50]);
  assert.deepEqual(s.filter((x) => x.ids.includes("UCI-196")).map((x) => x.status), ["89,CONFIG FILE HAD ERRORS", "00,OK"]);
  assert.equal(scenarios({}).some((x) => x.id.startsWith("cpu")), false);
});

test("judge rejects a wrong status, a missing log line, a log above 511 bytes and a wrong readback", { skip: skipOnBun }, () => {
  const all = scenarios({}); const def = all[0], errors = all.find((x) => x.id === "nostore"), log = all.find((x) => x.id === "log");
  assert.deepEqual(judge(def, { status: "00,OK", resp: "", respCount: 0 }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 12 }), []);
  assert.equal(judge(def, { status: "89,CONFIG FILE HAD ERRORS", resp: "" }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 12 }).length, 1);
  assert.equal(judge(def, { status: "00,OK", resp: "" }, { "SoftIEC Drive Settings/Soft Drive Bus ID": 11 }).length, 1);
  const good = { status: "89,CONFIG FILE HAD ERRORS", resp: "Line 1: x", respCount: 40 };
  assert.deepEqual(judge(errors, good, {}), []);
  assert.equal(judge(errors, { ...good, resp: "Line 2: x" }, {}).length, 1);
  assert.deepEqual(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 511 }, {}), []);
  assert.equal(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 512 }, {}).length, 1);
  assert.equal(judge(log, { status: "89,CONFIG FILE HAD ERRORS", resp: "", respCount: 100 }, {}).length, 1);
});
