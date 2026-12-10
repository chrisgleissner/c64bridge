import test from "node:test";
import assert from "node:assert/strict";
import { PROBE_SPEEDS, probeFailures, u64Probe32Values } from "../scripts/hil/knowledge/cases/turbo-probe.mjs";

const line = "It returned 4 in 20 of 20 runs at 1 MHz, 141 or 142 at 32 MHz and 196 or 197 at 48 MHz. The values differ (U64 141-142 / 196-197, C64U 144 / 201). <!-- A:GDEV-091 A:GDEV-094 -->";

test("u64Probe32Values reads the 32 MHz values and requires the model comparison to name the same ones", () => {
  assert.deepEqual(u64Probe32Values(line), [141, 142]);
  assert.throws(() => u64Probe32Values(line.replace("U64 141-142", "U64 142-142")), /differ within the served text/);
  assert.throws(() => u64Probe32Values(line.replace("141 or 142 at 32 MHz", "142 at 32 MHz")), /missing/);
});

test("the 32 MHz probe values of the case are the served ones and a sample outside them fails GDEV-094 only", () => {
  const probes = PROBE_SPEEDS.map((s) => (s.mhz === 32 ? { ...s, allowed: u64Probe32Values(line) } : s));
  const d = { speeds: [], probes: probes.map((s) => ({ ...s, samples: Array(20).fill(s.allowed[0]) })), sid: {}, top: { onRatio: 40, blankRatio: 47 } };
  assert.deepEqual(probeFailures(d)["GDEV-094"], []);
  d.probes.find((p) => p.mhz === 32).samples[3] = 143;
  assert.equal(probeFailures(d)["GDEV-094"].length, 1);
});
