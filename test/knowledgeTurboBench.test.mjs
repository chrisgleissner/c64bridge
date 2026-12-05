import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import turboBench, { IDS, fullSuite, relSpread, reuAgrees, turboBenchFailures } from "../scripts/hil/knowledge/cases/turbo-bench.mjs";
import { ENTRY_RUNS, PROBE_SPEEDS, U64_MHZ, entryFailures, probeFailures } from "../scripts/hil/knowledge/cases/turbo-probe.mjs";
import { dependencyFiles } from "../scripts/hil/knowledge/run.mjs";

const file = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const summary = fs.readFileSync(file("data/ultimate/bench/results/summary.md"), "utf8");
// The bench capture of 2026-11-13 from which the served U64 figures were written: every check must accept it.
const recorded = () => JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/ultimate-64-2026-11-13.json"), "utf8"));
const failing = (f) => Object.entries(f).filter(([, v]) => v.length).map(([k]) => k).sort();
const point = (res, run, idx, cond, load = "RAM lda") => res.runs[run].points.find((p) => p.idx === idx && p.cond === cond && p.load === load);

test("turbo bench checks accept the recorded U64 capture and cover every listed ID", () => {
  const f = turboBenchFailures(recorded(), summary);
  assert.deepEqual(Object.keys(f).sort(), [...IDS].sort());
  assert.deepEqual(turboBench.assertions, IDS.map((id) => `A:${id}`));
  assert.deepEqual(failing(f), []);
});

test("turbo bench checks reject a wrong CPU figure, and a wrong table cell", () => {
  let res = recorded();
  Object.assign(point(res, "cpu-regs-all", 15, "screen blank"), { multiple: 46, cyclesPerFrame: 904222 });
  assert.ok(["ULT-055", "ULT-161", "GDEV-516", "GDEV-518"].every((id) => failing(turboBenchFailures(res, summary)).includes(id)));

  res = recorded();
  // Screen-on figure at 1 MHz 10 cycles higher: the badline loss is 1,071, not 1,081.
  Object.assign(point(res, "cpu-regs-all", 0, "screen on"), { cyclesPerFrame: 18585 });
  assert.ok(["ULT-055", "GDEV-512"].every((id) => failing(turboBenchFailures(res, summary)).includes(id)));


  assert.ok(failing(turboBenchFailures(recorded(), summary.replace("| 15 | 48 | 46.9998 | 46.31 |", "| 15 | 48 | 46.9998 | 46.41 |"))).includes("ULT-161"));
  assert.ok(failing(turboBenchFailures(recorded(), summary.replace("| 15 | 48 | 5.08 | 3.57 |", "| 15 | 48 | 5.18 | 3.57 |"))).includes("ULT-162"));
  assert.ok(failing(turboBenchFailures(recorded(), summary.replace("its probe ended 2.55 s", "its probe ended 2.56 s"))).includes("ULT-164"));
});

test("turbo bench checks reject stalls with $D031 bit 7 set, slower I/O writes and a different REU rate", () => {
  let res = recorded();
  const p = point(res, "cpu-regs-badbit80", 15, "on+8 sprites");
  p.multiple = 44.4;
  assert.ok(["GDEV-088", "GDEV-517", "ULT-055"].every((id) => failing(turboBenchFailures(res, summary)).includes(id)));

  res = recorded();
  point(res, "cpu-regs-all", 10, "screen blank", "VIC sta $D020").multiple = 15;
  assert.ok(failing(turboBenchFailures(res, summary)).includes("ULT-057"));

  res = recorded();
  for (const q of res.runs["reu-regs-all"].points.filter((q) => q.idx === 15 && q.cond === "screen blank")) q.stashBperTick = 6;
  assert.ok(["ULT-159", "ULT-162"].every((id) => failing(turboBenchFailures(res, summary)).includes(id)));
});

test("REU rates agree within the repetition range or one percent, plus one printed unit", () => {
  // 2026-11-13 served 3.57 B/us; 2026-12-05 measured 3.55, 3.54, 3.55 (fetch, index 15, $D031 bit 7 set).
  assert.ok(reuAgrees(3.57, [3.55, 3.54, 3.55]));
  assert.ok(!reuAgrees(3.62, [3.55, 3.54, 3.55]));
  assert.ok(reuAgrees(4.63, [4.56, 4.61, 4.66]));
});

test("the tolerance of a flagged point ignores its first repetition", () => {
  assert.equal(relSpread({ ticks: [2536245, 416596, 416596], interference: 1 }), 0);
  assert.ok(relSpread({ ticks: [2536245, 416596, 416596], interference: 0 }) > 5);
});

test("the full suite runs the 14 runs of turbo-bench.mjs --suite full in Turbo Control modes of the Ultimate 64", () => {
  const labels = U64_MHZ.map((m) => String(m).padStart(2));
  const runs = fullSuite(labels, ["Enabled", "Disabled"], "Enabled");
  assert.deepEqual(runs.map((r) => r.label).sort(), Object.keys(recorded().runs).sort());
  assert.ok(runs.filter((r) => /manual|enablebit|off/.test(r.label)).every((r) => r.cfg["Badline Timing"] === "Enabled"));
});

// ---------------------------------------------------------------- turbo-probe

const probe = () => ({
  speeds: U64_MHZ.map((mhz, idx) => ({ idx, mhz, ratio: mhz - Number(idx >= 14), frames: idx ? [19656, 19656, 19657] : [19657, 19657, 19657] })),
  probes: PROBE_SPEEDS.map((s) => ({ ...s, samples: Array.from({ length: 20 }, (_, i) => s.allowed[i % s.allowed.length]) })),
  sid: { 1: 25600, 48: 25610 },
  top: { onRatio: 44.4, blankRatio: 47 },
});

test("speed probe checks accept the documented U64 values and reject others", () => {
  assert.deepEqual(failing(probeFailures(probe())), []);
  let d = probe();
  d.probes[0].samples[5] = 5;
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-091"]);
  d = probe();
  d.probes.find((p) => p.mhz === 32).samples[0] = 144;
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-094"]);
  d = probe();
  d.probes.find((p) => p.mhz === 48).samples[0] = 201;
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-091", "GDEV-094"]);
});

test("C64-time checks reject a frame or SID interval that follows the CPU clock, missing stalls and an untaken speed", () => {
  let d = probe();
  d.speeds[15].frames = [19650, 19650, 19657];
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-515", "ULT-054"]);
  d = probe();
  d.speeds[7].frames = [19659, 19659, 19656];
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-515"]);
  d = probe();
  // At 2 MHz the 7-cycle poll allows 4 ticks of latency at each end (records of 2026-12-05: 19659, 19655, 19659).
  d.speeds[1].frames = [19659, 19655, 19659];
  assert.deepEqual(failing(probeFailures(d)), []);
  d = probe();
  d.sid[48] = 545;
  assert.deepEqual(failing(probeFailures(d)), ["GDEV-515", "ULT-054"]);
  d = probe();
  d.top.onRatio = 46.8;
  assert.deepEqual(failing(probeFailures(d)), ["ULT-054"]);
  d = probe();
  d.speeds[13].ratio = 1;
  assert.deepEqual(failing(probeFailures(d)), ["speed"]);
});

test("register reads after the reset follow the documented values per mode", () => {
  const runs = Object.fromEntries(ENTRY_RUNS.map(([mode, badline]) => [`${mode} ${badline}`, { mode, badline, d030: mode === "TurboEnable Bit" ? "$FE" : "$FF", d031: mode === "Off" || mode === "Manual" ? "$FF" : "$00" }]));
  assert.deepEqual(failing(entryFailures(runs)), []);
  assert.deepEqual(failing(entryFailures({ ...runs, "TurboEnable Bit Disabled": { ...runs["TurboEnable Bit Disabled"], d031: "$80" } })), ["GDEV-084"]);
  assert.deepEqual(failing(entryFailures({ ...runs, "TurboEnable Bit Enabled": { ...runs["TurboEnable Bit Enabled"], d030: "$FF" } })), ["GDEV-085"]);
  assert.deepEqual(failing(entryFailures({ ...runs, "Manual undefined": { ...runs["Manual undefined"], d031: "$00" } })), ["GDEV-085"]);
  const { ["U64 Turbo Registers Disabled"]: _, ...without } = runs;
  assert.deepEqual(failing(entryFailures(without)), ["GDEV-084"]);
});

test("turbo bench evidence depends on the benchmark programs, the decoder and the served summary", () => {
  const paths = dependencyFiles([file("scripts/hil/knowledge/cases/turbo-bench.mjs")]);
  for (const dep of ["data/ultimate/bench/turbo-cpu.asm", "data/ultimate/bench/turbo-reu.asm", "data/ultimate/bench/turbo-window.asm", "scripts/turbo-bench.mjs", "data/ultimate/bench/results/summary.md"]) {
    assert.ok(paths.includes(file(dep)), dep);
  }
});
