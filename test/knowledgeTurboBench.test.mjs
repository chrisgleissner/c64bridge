import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import turboBench, { C64U_IDS, IDS, fullSuite, relSpread, reuAgrees, turboBenchFailures } from "../scripts/hil/knowledge/cases/turbo-bench.mjs";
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
  assert.deepEqual([...turboBench.assertions].sort(), [...IDS, ...C64U_IDS].map((id) => `A:${id}`).sort());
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

test("C64U benchmark compares the served tables against recorded measurements", async () => {
  const { c64uBenchFailures } = await import("../scripts/hil/knowledge/cases/turbo-bench.mjs");
  const res = JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/c64u-2026-11-13.json"), "utf8"));
  const f = c64uBenchFailures(res, summary);
  assert.deepEqual(failing(f), []);
  point(res, "cpu-regs-all", 15, "screen blank").multiple = 50;
  assert.ok(["ULT-161b", "ULT-053b"].every((id) => failing(c64uBenchFailures(res, summary)).includes(id)));
});

test("C64U probe accepts its documented speed samples and rejects the wrong top sample", async () => {
  const { c64uProbeFailures, c64uProbeSpeeds } = await import("../scripts/hil/knowledge/cases/turbo-probe.mjs");
  const doc = fs.readFileSync(file("data/gamedev/techniques.md"), "utf8");
  const samples = c64uProbeSpeeds(doc).map((s) => ({ ...s, samples: Array(20).fill(s.allowed[0]) }));
  assert.deepEqual(c64uProbeFailures(samples), []);
  samples.at(-1).samples[0] = 200;
  assert.notDeepEqual(c64uProbeFailures(samples), []);
});

test("C64U architecture and top-speed statements are checked against measured points", async () => {
  const { c64uSupplementFailures } = await import("../scripts/hil/knowledge/cases/turbo-bench.mjs");
  const res = JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/c64u-2026-11-13.json"), "utf8"));
  const architecture = fs.readFileSync(file("data/gamedev/architecture.md"), "utf8");
  const hardware = fs.readFileSync(file("data/ultimate/hardware.md"), "utf8");
  assert.deepEqual(failing(c64uSupplementFailures(res, architecture, hardware, " 64")), []);
  assert.ok(failing(c64uSupplementFailures(res, architecture, hardware.replace("2,961 and 3,969 cycles per PAL line", "2,961 and 3,900 cycles per PAL line"), " 64")).includes("ULT-053b"));
  point(res, "cpu-regs-all", 15, "on+8 sprites").cyclesPerFrame -= 20000;
  assert.ok(failing(c64uSupplementFailures(res, architecture, hardware, " 64")).includes("GDEV-705"));
  assert.ok(failing(c64uSupplementFailures(res, architecture, hardware, " 48")).includes("ULT-009b"));
});

test("C64U timing findings detect altered CPU, I/O and REU measurements", async () => {
  const { c64uFindingFailures } = await import("../scripts/hil/knowledge/cases/turbo-bench.mjs");
  const res = JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/c64u-2026-11-13.json"), "utf8"));
  const hardware = fs.readFileSync(file("data/ultimate/hardware.md"), "utf8");
  assert.deepEqual(failing(c64uFindingFailures(res, hardware, summary)), []);
  const bit = point(res, "cpu-regs-badbit80", 15, "on+8 sprites");
  const oldBit = bit.multiple;
  bit.multiple = 40;
  assert.ok(failing(c64uFindingFailures(res, hardware, summary)).includes("ULT-055b"));
  bit.multiple = oldBit;
  point(res, "cpu-regs-all", 15, "screen on").cyclesPerFrame -= 40000;
  assert.ok(failing(c64uFindingFailures(res, hardware, summary)).includes("ULT-055b"));
  point(res, "cpu-regs-all", 15, "screen blank", "VIC lda $D012").multiple = 30;
  assert.ok(failing(c64uFindingFailures(res, hardware, summary)).includes("ULT-057b"));
  for (const p of res.runs["reu-regs-all"].points.filter((p) => p.cond === "screen blank")) p.ticks["fetch 32K"] += 30000;
  assert.ok(failing(c64uFindingFailures(res, hardware, summary)).includes("ULT-159b"));
});

test("C64U other-run table rejects altered measurements", async () => {
  const { c64uOtherFailures } = await import("../scripts/hil/knowledge/cases/turbo-bench.mjs");
  const res = JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/c64u-2026-11-13.json"), "utf8"));
  assert.deepEqual(failing(c64uOtherFailures(res, summary)), []);
  point(res, "cpu-manual-14MHz", 0, "screen blank").cyclesPerFrame = 100;
  assert.ok(failing(c64uOtherFailures(res, summary)).includes("ULT-163b"));
});

test("C64U derived frame and line values use the measured frame", async () => {
  const { c64uDefinitionFailures } = await import("../scripts/hil/knowledge/cases/turbo-bench.mjs");
  const res = JSON.parse(fs.readFileSync(file("data/ultimate/bench/results/c64u-2026-11-13.json"), "utf8"));
  assert.deepEqual(c64uDefinitionFailures(res, summary), []);
  point(res, "cpu-regs-all", 15, "screen blank").cyclesPerLine = 10;
  assert.notDeepEqual(c64uDefinitionFailures(res, summary), []);
});

test("C64U sample count comes from the served statement", async () => {
  const { c64uSampleCount } = await import("../scripts/hil/knowledge/cases/turbo-probe.mjs");
  const doc = fs.readFileSync(file("data/gamedev/techniques.md"), "utf8");
  assert.equal(c64uSampleCount(doc), 80);
  assert.equal(c64uSampleCount(doc.replace("80 samples per speed", "40 samples per speed")), 40);
});

test("C64U full suite selects the C64U speed table and registers mode", () => {
  const runs = fullSuite([1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64].map(String), ["Enabled", "Disabled"], "Enabled", "c64u");
  assert.equal(runs.find((r) => r.label === "cpu-regs-all").params.SPEED_TABLE, "2");
  assert.equal(runs.find((r) => r.label === "reu-regs-all").params.SPEED_TABLE, "2");
  assert.equal(runs.find((r) => r.label === "cpu-regs-all").cfg["Turbo Control"], "C64U Turbo Registers");
  assert.ok(runs.some((r) => r.label === "cpu-manual-64MHz"));
});

test("C64U frame expectation comes from the served PAL raster dimensions", async () => {
  const { c64uFrameTicks } = await import("../scripts/hil/knowledge/cases/turbo-probe.mjs");
  const architecture = fs.readFileSync(file("data/gamedev/architecture.md"), "utf8");
  assert.equal(c64uFrameTicks(architecture), 19656);
  assert.notEqual(c64uFrameTicks(architecture.replace("19,656 CIA timer ticks (63 x 312)", "19,656 CIA timer ticks (65 x 312)")), 19656);
});

test('C64U frame definition rejects a wrong measured frame and index zero multiple', async () => {
  const { c64uDefinitionFailures } = await import('../scripts/hil/knowledge/cases/turbo-bench.mjs');
  const capture = () => JSON.parse(fs.readFileSync(file('data/ultimate/bench/results/c64u-2026-11-13.json'), 'utf8'));
  const res = capture();
  const run = res.runs['cpu-regs-all'];
  run.frameTicksMedian = 19000;
  for (const p of run.points) {
    p.cyclesPerFrame = p.multiple * run.frameTicksMedian;
    p.cyclesPerLine = p.cyclesPerFrame / 312;
  }
  assert.ok(c64uDefinitionFailures(res, summary).some(s => s.includes('served frame 19657, measured 19000')));
  const altered = capture();
  const base = point(altered, 'cpu-regs-all', 0, 'screen blank');
  base.multiple = 0.9;
  base.cyclesPerFrame = base.multiple * altered.runs['cpu-regs-all'].frameTicksMedian;
  base.cyclesPerLine = base.cyclesPerFrame / 312;
  assert.ok(c64uDefinitionFailures(altered, summary).some(s => s.includes('served index 0 multiple')));
  assert.notDeepEqual(c64uDefinitionFailures(capture(), summary.replace('frame-length records read 19657 ticks', 'frame-length records read 19000 ticks')), []);
  assert.notDeepEqual(c64uDefinitionFailures(capture(), summary.replace('index 0 is 1.0000', 'index 0 is 0.9000')), []);
});

// ---------------------------------------------------------------- ULT-157 and ULT-160 (frame records, flagged points)

import { flaggedPointFailures, frameRecordFailures } from "../scripts/hil/knowledge/cases/turbo-bench.mjs";

const u64Results = () => JSON.parse(fs.readFileSync(new URL("../data/ultimate/bench/results/ultimate-64-2026-11-13.json", import.meta.url), "utf8"));
const summaryText = () => fs.readFileSync(new URL("../data/ultimate/bench/results/summary.md", import.meta.url), "utf8");

test("[ULT-157 ULT-160] the committed Ultimate 64 benchmark satisfies the frame record and flagged point checks of the served text", () => {
  assert.deepEqual(frameRecordFailures(u64Results(), summaryText()), []);
  assert.deepEqual(flaggedPointFailures(u64Results(), summaryText()), []);
});

test("frameRecordFailures rejects a record other than the two served values, a wrong median and a benchmark without a lower record", () => {
  let r = u64Results();
  r.runs["cpu-off"].header.frameTicks = [19657, 19600, 19657];
  assert.equal(frameRecordFailures(r, summaryText()).length, 1);
  r = u64Results();
  r.runs["cpu-off"].frameTicksMedian = 19656;
  assert.equal(frameRecordFailures(r, summaryText()).length, 1);
  r = u64Results();
  for (const run of Object.values(r.runs)) run.header.frameTicks = run.header.frameTicks.map(() => 19657);
  assert.match(frameRecordFailures(r, summaryText()).join(), /no record of 19650/);
});

test("flaggedPointFailures rejects a missing flag, a long repetition 2, a different median, a flag at 1 MHz and a flag in cpu-regs-all", () => {
  const first = (r, k) => r.runs[k].points.find((p) => p.idx === 0 && p.cond === "screen on" && p.load === "RAM lda");
  let r = u64Results();
  first(r, "cpu-manual-12MHz").interference = 0;
  assert.ok(flaggedPointFailures(r, summaryText()).length >= 1);
  r = u64Results();
  first(r, "cpu-enablebit-48MHz").ticks = [3000000, 2000000, 425101];
  assert.ok(flaggedPointFailures(r, summaryText()).length >= 1);
  r = u64Results();
  first(r, "cpu-manual-48MHz").multiple *= 1.01;
  assert.match(flaggedPointFailures(r, summaryText()).join(), /against registers mode/);
  r = u64Results();
  first(r, "cpu-manual-1MHz").interference = 1;
  assert.match(flaggedPointFailures(r, summaryText()).join(), /flagged points at 1 MHz/);
  r = u64Results();
  r.runs["cpu-regs-all"].points[3].spreadPct = 0.41;
  assert.match(flaggedPointFailures(r, summaryText()).join(), /cpu-regs-all/);
  assert.match(flaggedPointFailures(u64Results(), summaryText().replace("2.5 million", "3.5 million")).join(), /repetition 1/);
});

// ---------------------------------------------------------------- C64U: ULT-157b, ULT-160b, ULT-164b, ULT-060b, REU tolerances

import { BADLINE_SHARE, C64U_REU_EXCESS_TICKS, c64uReuAgrees, c64uReuOnAgrees, C64U_WINDOW, c64uWindowFailures, c64uWindowProbeBounds, reuFloorSlope, windowFailures } from "../scripts/hil/knowledge/cases/turbo-bench.mjs";

const c64uResults = () => JSON.parse(fs.readFileSync(new URL("../data/ultimate/bench/results/c64u-2026-11-13.json", import.meta.url), "utf8"));
const hardwareText = () => fs.readFileSync(new URL("../data/ultimate/hardware.md", import.meta.url), "utf8");
// A reset-window run of build 31687dbd (attempts 1 to 28 at 1 MHz; attempt 29 ends at requestEnd; attempt 30 is the first fast one).
const windowRun = (fastTicks = 1380, fastEnd = 2546.5, requestEnd = 2545.0, slow = 86000, outlier = slow) => ({
  header: { attempts: 30, firstFast: 30 },
  points: [...Array.from({ length: 28 }, (_, i) => ({ attempt: i + 1, probeTicks: i === 4 ? outlier : slow, sinceStartMs: 88 * (i + 1), fast: false })),
    { attempt: 29, probeTicks: slow, sinceStartMs: requestEnd, fast: false }, { attempt: 30, probeTicks: fastTicks, sinceStartMs: fastEnd, fast: true }],
});
const c64uSection = () => { const t = summaryText(); return t.slice(t.indexOf("## C64U")); };

test("[ULT-157b ULT-160b] the committed C64U benchmark satisfies the frame record and flagged point checks", () => {
  assert.deepEqual(frameRecordFailures(c64uResults(), summaryText()), []);
  assert.deepEqual(flaggedPointFailures(c64uResults(), summaryText(), "C64U"), []);
  // The C64U statement is read from its own sentence: a changed C64U figure fails, a changed U64 figure does not touch it.
  assert.match(flaggedPointFailures(c64uResults(), summaryText().replace("2.7 million", "3.7 million"), "C64U").join(), /repetition 1/);
  assert.match(flaggedPointFailures(c64uResults(), summaryText().replace("423,000 ticks each", "450,000 ticks each"), "C64U").join(), /repetitions 2 and 3/);
  const r = c64uResults();
  r.runs["cpu-manual-64MHz"].points[0].interference = 0;
  assert.ok(flaggedPointFailures(r, summaryText(), "C64U").length >= 1);
});

test("[ULT-164b] windowFailures reads the C64U attempts line and leaves the times as observations", () => {
  assert.deepEqual(windowFailures(windowRun(), c64uSection(), C64U_WINDOW), []);
  // The request and end times are observations on the C64U: a start with other times passes, a wrong attempt number does not.
  assert.deepEqual(windowFailures(windowRun(1294, 2542.7, 2541.3), c64uSection(), C64U_WINDOW), []);
  assert.deepEqual(windowFailures(windowRun(1294, 2565, 2538), c64uSection(), C64U_WINDOW), []);
  const slowRun = windowRun(); slowRun.header.attempts = 29;
  assert.match(windowFailures(slowRun, c64uSection(), C64U_WINDOW).join(), /attempts 29/);
  // The U64 default keeps the 1 ms request tolerance.
  assert.notDeepEqual(windowFailures(windowRun(1294, 2547.3, 2543.6), c64uSection(), { requestToleranceMs: 1 }), []);
});

test("[ULT-060b] c64uWindowFailures bounds the probes by the loop length, the bad line share and the 1 ms claim", () => {
  const ok = (starts, text = summaryText()) => c64uWindowFailures(starts, text);
  // Attempt 29 may be short (the switch fell inside it) or full length; the fast probe quantises in bad lines.
  assert.deepEqual(ok([windowRun(), windowRun(1553, 2547.7, 2545.9), windowRun(1294, 2542.7, 2541.3, 86000, 81411)]), []);
  const bounds = c64uWindowProbeBounds();
  assert.equal(Math.round(bounds.slow[1]), 89040);
  assert.equal(Math.round(bounds.fully), 1292);
  assert.equal(Math.round(bounds.fast[1]), 2492);
  // A fast probe of 2,570 ticks (delay above 1 ms) and the 23,892 ticks of another build fail; 1,294 (seen) and 2,490 do not.
  assert.match(ok([windowRun(2570)]).join(), /fast probe 2570/);
  assert.match(ok([windowRun(23892, 2570.8)]).join(), /fast probe 23892/);
  assert.deepEqual(ok([windowRun(1294), windowRun(2490)]), []);
  // A fast probe shorter than the 64 MHz loop (1,292 ticks) is impossible.
  assert.match(ok([windowRun(1280)]).join(), /fast probe 1280/);
  // A 1 MHz probe below the loop length (turbo before the window) or above the bad line bound fails; attempt 29 is not bounded below.
  assert.match(ok([windowRun(1380, 2546.5, 2545.0, 86000, 81000)]).join(), /attempt 5 lasted 81000/);
  assert.match(ok([windowRun(1380, 2546.5, 2545.0, 86000, 90000)]).join(), /attempt 5 lasted 90000/);
  assert.match(ok([windowRun(1380, 2546.5, 2545.0, 90000)]).join(), /attempt 29 90000/);
  assert.deepEqual(ok([windowRun(1380, 2546.5, 2545.0, 86000)]), []);
  // The first fast attempt must be 30.
  const early = windowRun(); early.points[28].fast = true;
  assert.ok(ok([early]).length > 0);
  // Served ranges outside the bounds fail.
  assert.match(ok([windowRun()], summaryText().replace("85,805 to 86,450", "85,805 to 91,450")).join(), /outside the bounds/);
  assert.match(ok([windowRun()], summaryText().replace("1,294 to 1,553", "1,100 to 1,553")).join(), /outside the bounds/);
  assert.match(ok([]).join(), /missing/);
});

// Repetitions of one point: 16 KB and 32 KB transfer times in ticks of PHI2.
const reps = (kind, pairs) => pairs.map(([t16, t32]) => ({ ticks: { [`${kind} 16K`]: t16, [`${kind} 32K`]: t32 } }));

test("[ULT-162b ULT-163b] c64uReuAgrees compares a served rate with the floor slope within the stall bound", () => {
  assert.deepEqual(C64U_REU_EXCESS_TICKS, { stash: 200, fetch: 130 });
  // Stash at index 5: floor 2104 and 4236 ticks, slope 2132 = 7.57 B/us. Stalls only add time: the median of another run may be
  // up to 200 ticks off the floor slope in either direction (6.92 to 8.35 B/us), nothing beyond.
  const pts = reps("stash", [[2108, 4260], [2220, 4239], [2104, 4236]]);
  assert.equal(reuFloorSlope(pts, "stash"), 2132);
  assert.ok(c64uReuAgrees(7.57, pts, "stash"));
  assert.ok(c64uReuAgrees(7.19, pts, "stash"));
  assert.ok(c64uReuAgrees(7.71, pts, "stash"));
  assert.ok(!c64uReuAgrees(6.9, pts, "stash"));
  assert.ok(c64uReuAgrees(6.95, pts, "stash"));
  assert.ok(!c64uReuAgrees(8.6, pts, "stash"));
  // Fetch at index 5: floor slope 4398; the bound is 130 ticks.
  const f = reps("fetch", [[4404, 8802], [4410, 8806], [4408, 8812]]);
  assert.equal(reuFloorSlope(f, "fetch"), 4398);
  assert.ok(c64uReuAgrees(3.67, f, "fetch"));
  assert.ok(!c64uReuAgrees(3.9, f, "fetch"));
  assert.ok(!c64uReuAgrees(3.4, f, "fetch"));
});

test("[ULT-162b] c64uReuOnAgrees bounds a screen-on rate by the badline share, the stall bounds and the phase swing", () => {
  assert.equal(BADLINE_SHARE, 0.086);
  assert.ok(c64uReuOnAgrees(7.04, 7.71, "stash"));
  assert.ok(c64uReuOnAgrees(7.71, 7.71, "stash"));
  assert.ok(!c64uReuOnAgrees(5.0, 7.71, "stash"));
  assert.ok(!c64uReuOnAgrees(10.0, 7.71, "stash"));
  assert.ok(c64uReuOnAgrees(3.53, 3.66, "fetch"));
  assert.ok(!c64uReuOnAgrees(2.8, 3.66, "fetch"));
});
