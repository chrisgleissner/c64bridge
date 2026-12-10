// The full turbo benchmark of data/ultimate/bench/README.md ("Host script", suite full) on the Ultimate 64: the same
// programs, parameters and order as `scripts/turbo-bench.mjs --suite full`, run through the case context so that the
// runner restores the configuration. Every figure is timed by CIA 2 (PHI2 ticks), which runs at 1 MHz whatever the CPU
// speed, so the CIA is the independent clock for each CPU, I/O and REU figure. The decoded runs are merged with
// `turbo-bench.mjs --collect` into the format of data/ultimate/bench/results/*.json; turboBenchFailures() compares
// that result with the served statements.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";

const BENCH = path.join(REPO, "data/ultimate/bench");
const CPU_ASM = path.join(REPO, "data/ultimate/bench/turbo-cpu.asm");
const REU_ASM = path.join(REPO, "data/ultimate/bench/turbo-reu.asm");
const WINDOW_ASM = path.join(REPO, "data/ultimate/bench/turbo-window.asm");
const DECODER = path.join(REPO, "scripts/turbo-bench.mjs");
const ASM = { cpu: CPU_ASM, reu: REU_ASM, window: WINDOW_ASM };

const U64 = "U64 Specific Settings";
const CART = "C64 and Cartridge Settings";
const MID = 8, TOP = 15;
const idxMask = (...ix) => ({ IDX_MASK_LO: `$${ix.filter((i) => i < 8).reduce((m, i) => m | (1 << i), 0).toString(16)}`, IDX_MASK_HI: `$${ix.filter((i) => i >= 8).reduce((m, i) => m | (1 << (i - 8)), 0).toString(16)}` });
const ALL = [...Array(16).keys()];

/** Run time estimate of the README ("Rerun recipe", step 5), in seconds. */
export function estimateSeconds(prog, p) {
  const pop = (n) => n.toString(2).replace(/0/g, "").length;
  const num = (v) => (String(v).startsWith("$") ? parseInt(String(v).slice(1), 16) : Number(v));
  const nIdx = pop(num(p.IDX_MASK_HI) << 8 | num(p.IDX_MASK_LO));
  if (prog === "cpu") return 0.56 * nIdx * pop(num(p.COND_MASK)) * pop(num(p.VAR_MASK)) * 3 + nIdx * (0.2 + 0.07 * pop(num(p.COND_MASK))) + 4;
  if (prog === "reu") return nIdx * (0.3 * pop(num(p.COND_MASK)) * 3 + 0.3) + 4;
  return 0.12 * num(p.MAX_ATTEMPTS) + 3;
}

/** The runs of `--suite full` on the Ultimate 64 (scripts/turbo-bench.mjs main()). */
export function fullSuite(speedLabels, badlineValues, badlineCurrent, target = "u64") {
  const cpu = { COND_MASK: "$0F", VAR_MASK: "$0F", NREP: "3", USE_D031: "1", BADBIT: "$00", D030_WRITE: "0", D030_VALUE: "$01", SPEED_TABLE: "1", NOMINAL_M: "1" };
  const reu = { COND_MASK: "$03", NREP: "3", USE_D031: "1", BADBIT: "$00", D030_WRITE: "0", D030_VALUE: "$01", SPEED_TABLE: "1", NOMINAL_M: "1" };
  if (target === "c64u") { cpu.SPEED_TABLE = "2"; reu.SPEED_TABLE = "2"; }
  const regs = { "Turbo Control": target === "c64u" ? "C64U Turbo Registers" : "U64 Turbo Registers" };
  const runs = [
    { label: "cpu-regs-all", prog: "cpu", cfg: regs, params: { ...cpu, ...idxMask(...ALL) } },
    { label: "cpu-regs-badbit80", prog: "cpu", cfg: regs, params: { ...cpu, ...idxMask(0, MID, TOP), BADBIT: "$80", VAR_MASK: "5" } },
    { label: "reu-regs-all", prog: "reu", cfg: regs, params: { ...reu, ...idxMask(...ALL) } },
    { label: "reu-regs-badbit80", prog: "reu", cfg: regs, params: { ...reu, ...idxMask(0, MID, TOP), BADBIT: "$80" } },
    { label: "window", prog: "window", cfg: regs, params: { TARGET_IDX: "15", BADBIT: "$00", MAX_ATTEMPTS: "120" } },
  ];
  for (const v of badlineValues) runs.push({ label: `cpu-badlinecfg-${String(v).replace(/\W+/g, "_")}`, prog: "cpu", cfg: { ...regs, "Badline Timing": v }, params: { ...cpu, ...idxMask(0, MID, TOP), COND_MASK: "3", VAR_MASK: "5" } });
  // As in the script, Badline Timing goes back to its value before the run for the remaining runs.
  const keep = badlineCurrent === undefined ? {} : { "Badline Timing": badlineCurrent };
  for (const [mode, tag, d030] of [["Manual", "manual", 0], ["TurboEnable Bit", "enablebit", 1]]) {
    for (const i of [0, MID, TOP]) {
      const m = parseInt(String(speedLabels[i]).replace(/\D+/g, ""), 10);
      runs.push({ label: `cpu-${tag}-${m}MHz`, prog: "cpu", cfg: { ...keep, "Turbo Control": mode, "CPU Speed": speedLabels[i] }, params: { ...cpu, IDX_MASK_LO: "1", IDX_MASK_HI: "0", USE_D031: "0", D030_WRITE: String(d030), D030_VALUE: "$01", NOMINAL_M: String(m), VAR_MASK: "5" } });
    }
  }
  runs.push({ label: "cpu-off", prog: "cpu", cfg: { ...keep, "Turbo Control": "Off" }, params: { ...cpu, IDX_MASK_LO: "1", IDX_MASK_HI: "0", USE_D031: "0", NOMINAL_M: "1", VAR_MASK: "5" } });
  return runs;
}

export function applyParams(src, params) {
  for (const [name, value] of Object.entries(params)) {
    const re = new RegExp(`^(${name}\\s*=\\s*)\\S+`, "m");
    if (!re.test(src)) throw new Error(`Missing turbo benchmark parameter ${name}`);
    src = src.replace(re, (_, prefix) => prefix + value);
  }
  return src;
}

// ---------------------------------------------------------------- verification of the served statements

const SUMMARY = path.join(REPO, "data/ultimate/bench/results/summary.md");
const PHI2_MHZ = 0.985248;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Relative spread of the repetitions of a CPU point: the median of three repetitions can lie anywhere between them, so
 * a served figure agrees with a new run when it lies within that spread (plus one unit of its printed precision). A
 * point with the interference flag of a Manual or TurboEnable Bit run has its first repetition inside the 1 MHz hold
 * after the reset (ULT-160); its median is one of the two later repetitions, so their spread is used.
 */
export function relSpread(p) {
  const t = p.interference ? p.ticks.slice(1) : p.ticks;
  return (Math.max(...t) - Math.min(...t)) / Math.min(...t);
}
/**
 * Agreement of a served REU rate (B/us) with the rates of the repetitions of a new run: the median of three
 * repetitions lies within their range, and the rate also has an offset per run. The three repetitions of one run agree
 * within 0.3 percent, but the same device and firmware gave 3.57 on 2026-11-13 and 3.54-3.55 on 2026-12-05 (fetch,
 * index 15, bit 7 set), and 4.44-4.52 against 4.53 (stash, index 9): runs differ by up to 0.6 percent. One percent of
 * the rate plus one printed unit (0.01) covers that; the findings of the text (one decimal, up to 8.6 percent) are coarser.
 */
export function reuAgrees(served, rates) {
  const m = median(rates);
  return Math.abs(served - m) <= Math.max(Math.max(...rates) - Math.min(...rates), 0.01 * m) + 0.01;
}
/**
 * C64U REU rates (B/us) against a new run, from the transfer times of the repetitions (ticks of PHI2 = 1 us).
 * Mechanism (C64U 31687dbd, 2026-12-10; 12 starts of reu-regs-badbit80 at indices 5, 9 and 15, 6 starts of reu-regs-all and 2
 * full benchmark runs; 3 repetitions each): the rate is 16384 B divided by the slope t(32 KB) - t(16 KB). A transfer
 * takes a floor time plus an excursion that only adds time (stalls on the stash path, 0 to 194 ticks; fetch 0 to 124 ticks:
 * the largest excess over the floor of the same index among the 384 transfers of each size and kind on a blanked screen).
 * A median slope therefore lies within +-E of the stall-free slope, and the floor slope (minimum of the repetitions of
 * each transfer) is the stable statistic of a new run, so the served slope agrees when |served - floor| <= E. E = 200 ticks
 * (stash) and 130 ticks (fetch), plus one printed unit of the rate. Run-level basis: the check fails only when a
 * transfer is delayed by more than E, a larger excursion than any of the 384 + 384 observed, or when the floor itself
 * moves; differences between the median of one run and the floor of another were -4.9 to +6.9 percent (stash) and -1.1 to
 * +1.7 percent (fetch) of the slope over 56 pairs of runs and 16 indices, against E/slope of 9 percent and 3 percent at
 * index 5 (smaller at the other indices).
 * A screen-on rate also depends on the phase of the badlines at the start raster of each repetition (16 KB stash at 4 MHz:
 * 4102 and 4471 ticks in repetitions with different start rasters, the same in every run), so only an envelope is
 * checked for it (c64uReuOnAgrees).
 */
export const C64U_REU_EXCESS_TICKS = { stash: 200, fetch: 130 };
const REU_BYTES = 16384;
const slopeOf = (served) => (REU_BYTES * PHI2_MHZ) / served;
/** Floor slope (ticks) of a point list (the repetitions of one index and condition) for "stash" or "fetch". */
export function reuFloorSlope(points, kind) {
  return Math.min(...points.map((p) => p.ticks[`${kind} 32K`])) - Math.min(...points.map((p) => p.ticks[`${kind} 16K`]));
}
/** A served blank-screen rate (B/us, `unit` = printed unit) agrees with the floor slope of the repetitions. */
export function c64uReuAgrees(served, points, kind, unit = 0.01) {
  const floor = reuFloorSlope(points, kind), e = C64U_REU_EXCESS_TICKS[kind];
  return served >= slopeOf(floor + e) - unit && served <= slopeOf(Math.max(floor - e, 1)) + unit;
}
/**
 * A served screen-on rate against the served blank-screen rate of the same row: at most the badline share lower plus the
 * stall excursions of both medians and the phase swing of the start rasters (400 ticks of one transfer, 370 seen at 4 MHz),
 * and not higher than the blank rate plus the stall excursions.
 */
export function c64uReuOnAgrees(servedOn, servedBlank, kind) {
  const e = C64U_REU_EXCESS_TICKS[kind], blank = slopeOf(servedBlank), on = slopeOf(servedOn);
  return on >= blank - 2 * e - 0.01 * blank && on <= blank / (1 - BADLINE_SHARE) + 2 * e + 400;
}
/** One bad line of 43.2 cycles in every 8 lines of 63 (the same limit as ULT-159 for the U64). */
export const BADLINE_SHARE = 0.086;
const near = (served, measured, rel, unit) => Math.abs(served - measured) <= Math.abs(measured) * rel + unit;

/** Rows of the markdown table that follows `heading` (a line starting with it) in `text`, as arrays of cells. */
export function tableAfter(text, heading) {
  const lines = text.split("\n");
  let i = lines.findIndex((l) => l.startsWith(heading));
  if (i < 0) return [];
  while (i < lines.length && !lines[i].startsWith("|")) i++;
  const rows = [];
  for (i += 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i].split("|").slice(1, -1).map((c) => c.trim()));
  return rows;
}

/** The Ultimate 64 section of results/summary.md (its tables, ULT-161 to ULT-164). */
export const u64Section = (text) => text.slice(text.indexOf("## Ultimate 64"), text.indexOf("## C64U"));

/**
 * ULT-157: the frame-length records (header.frameTicks, three per run) of every run except the reset-window run, against
 * the served statement ("read 19657 ticks as the median of the three records ... single records of 19650"). Every record is
 * the median value or the single lower value, so a run holds at most one lower record. The statement says that single
 * records occur in some runs: the benchmark must show at least one. Over the 13 runs of a benchmark run (39 records) the
 * lower value was seen in 5 to 9 runs on 2026-12-05 and in 5 runs on 2026-11-13, about one record in five; a run without
 * any lower record has the probability 0.8^39, below 0.001.
 */
export function frameRecordFailures(res, summary) {
  const f = [];
  const med = /read (\d+) ticks\s+as the median of the three records/.exec(summary)?.[1];
  const low = /single records of (\d+) occur/.exec(summary)?.[1];
  if (!med || !low) return ["served frame record values missing"];
  const runs = Object.entries(res.runs).filter(([k]) => k !== "window");
  let lowRecords = 0;
  for (const [k, r] of runs) {
    const t = r.header.frameTicks;
    if (t.length !== 3 || t.some((x) => x !== Number(med) && x !== Number(low))) f.push(`${k}: records ${t.join(", ")}, served ${med} or ${low}`);
    if (r.frameTicksMedian !== Number(med)) f.push(`${k}: median ${r.frameTicksMedian}, served ${med}`);
    lowRecords += t.filter((x) => x === Number(low)).length;
  }
  if (runs.length < 10) f.push(`${runs.length} runs with records`);
  if (lowRecords === 0) f.push(`no record of ${low} in ${runs.length} runs`);
  return f;
}

/**
 * ULT-160 (summary.md "Flagged points"): in the Manual and TurboEnable Bit runs above 1 MHz the first point (screen on,
 * RAM load) carries the interference flag, its repetition 1 is several times as long as repetitions 2 and 3, and its median
 * equals the registers-mode value of the same speed; the cpu-regs-all runs have no flag and spreads below the served
 * percentage. Tolerances: repetitions 2 and 3 of the flagged point agree within 0.3 percent (the largest spread of an
 * unflagged point of the same runs is 0.26 percent on 2026-12-05); the served repetition 1 (about 2.5 million ticks) within
 * 0.1 million (it ended 2.55 s after the program start in all runs of 2026-12-05 and 2026-11-13: 2.536 to 2.551 million at
 * 12 MHz).
 */
export function flaggedPointFailures(res, summary, device = "U64") {
  const f = [];
  const e = new RegExp(`${device} manual (\\d+) MHz: repetition 1 about (\\d\\.\\d) million ticks, repetitions 2 and 3 ([\\d,]+) ticks each`).exec(summary);
  const lim = /spreads \(below (\d\.\d) percent\)/.exec(summary);
  if (!e || !lim) return ["served flagged-point values missing"];
  const servedMhz = Number(e[1]), rep1 = Number(e[2]) * 1e6, later = Number(e[3].replace(/,/g, ""));
  const first = (r) => r?.points.find((p) => p.idx === 0 && p.cond === "screen on" && p.load === "RAM lda");
  const regs = res.runs["cpu-regs-all"];
  const at = (idx) => regs?.points.find((p) => p.idx === idx && p.cond === "screen on" && p.load === "RAM lda");
  // The middle and top speeds of the Manual and TurboEnable Bit runs: 12 and 48 MHz on the U64, 14 and 64 MHz on the C64U.
  const speeds = device === "U64" ? [[12, 8], [48, 15]] : [[14, 8], [64, 15]];
  for (const [tag, mhz, idx] of ["manual", "enablebit"].flatMap((t) => speeds.map(([m, i]) => [t, m, i]))) {
    const k = `cpu-${tag}-${mhz}MHz`, p = first(res.runs[k]);
    if (!p) { f.push(`${k} missing`); continue; }
    const flagged = res.runs[k].points.filter((q) => q.interference);
    if (flagged.length !== 1 || flagged[0] !== p) f.push(`${k}: ${flagged.length} flagged points, the first one ${p.interference ? "is" : "is not"} flagged`);
    const [a, b, c] = p.ticks;
    if (!(a > 5 * Math.max(b, c))) f.push(`${k}: repetition 1 ${a} against ${b}, ${c}`);
    if (Math.abs(b - c) > 0.003 * Math.min(b, c)) f.push(`${k}: repetitions 2 and 3 ${b}, ${c}`);
    const r = at(idx);
    if (!r || !near(p.multiple, r.multiple, relSpread(p) + relSpread(r), 0.0001)) f.push(`${k}: multiple ${p.multiple} against registers mode ${r?.multiple}`);
    if (mhz === servedMhz && tag === "manual") {
      if (Math.abs(a - rep1) > 1e5) f.push(`${k}: repetition 1 ${a}, served about ${rep1}`);
      if (Math.abs(median([b, c]) - later) > 0.003 * later) f.push(`${k}: repetitions 2 and 3 ${b}, ${c}, served ${later}`);
    }
  }
  for (const tag of ["manual", "enablebit"]) {
    const k = `cpu-${tag}-1MHz`;
    if (!res.runs[k]) f.push(`${k} missing`);
    else if (res.runs[k].points.some((q) => q.interference)) f.push(`${k}: flagged points at 1 MHz`);
  }
  if (!regs) return [...f, "cpu-regs-all missing"];
  const bad = regs.points.filter((p) => p.interference || p.spreadPct >= Number(lim[1]));
  if (bad.length) f.push(`cpu-regs-all: ${bad.length} points flagged or with a spread of ${lim[1]} percent or more, for example idx ${bad[0].idx} ${bad[0].cond} ${bad[0].load} ${bad[0].spreadPct}`);
  return f;
}

/**
 * ULT-164 and ULT-164b: the reset-window run against the served "Attempts" line of the device's section (sec).
 * The stamps are CIA wall-clock readings since the program start. The request time follows from the 1 MHz attempts before
 * the first fast one and is served to 1 ms. The end of the fast probe also depends on how long the core took to switch
 * after the write, which no source specifies, so it is served to 10 ms.
 */
export function windowFailures(win, sec, { requestToleranceMs = 1, endToleranceMs } = {}) {
  const m = /Attempts: (\d+); first attempt that ran faster than 1 MHz: (\d+), its probe ended ([\d.]+) s after program start \(the request was written at ([\d.]+) ms\)/.exec(sec);
  const fast = win.points.find((p) => p.fast);
  const before = win.points[win.points.indexOf(fast) - 1];
  if (!m || !fast) return [`served ${m?.[0]}, measured first fast ${fast?.attempt}`];
  const f = [];
  if (Number(m[1]) !== win.header.attempts || Number(m[2]) !== fast.attempt) f.push(`attempts ${win.header.attempts}, first fast ${fast.attempt}; served ${m[1]}, ${m[2]}`);
  const endOk = endToleranceMs === undefined ? (fast.sinceStartMs / 1000).toFixed(2) === m[3] : Math.abs(fast.sinceStartMs - Number(m[3]) * 1000) <= endToleranceMs;
  if (Math.abs(Number(m[4]) - before.sinceStartMs) > requestToleranceMs || !endOk) f.push(`stamps ${fast.sinceStartMs} and ${before.sinceStartMs} ms; served ${m[3]} s and ${m[4]} ms`);
  return f;
}

/**
 * Failures per assertion ID for a result in the format of data/ultimate/bench/results/*.json, against the Ultimate 64
 * statements of the served text (summary = results/summary.md). An ID without failures maps to [].
 */
export function turboBenchFailures(res, summary) {
  const f = Object.fromEntries(IDS.map((id) => [id, []]));
  const fail = (id, msg) => f[id].push(msg);
  const run = (k) => res.runs[k];
  const P = (r, idx, cond, load = "RAM lda") => r?.points.find((p) => p.idx === idx && p.cond === cond && p.load === load);
  const cpu = run("cpu-regs-all"), bit7 = run("cpu-regs-badbit80"), reu = run("reu-regs-all"), win = run("window");
  for (const k of ["cpu-regs-all", "cpu-regs-badbit80", "reu-regs-all", "window"]) if (!run(k)) { for (const id of IDS) fail(id, `run ${k} missing`); return f; }
  const IDX = [...Array(16).keys()];
  const cyc = (idx, cond, r = cpu) => P(r, idx, cond).cyclesPerFrame;
  const mult = (idx, cond, load = "RAM lda", r = cpu) => P(r, idx, cond, load).multiple;
  const pct = (a, b) => (100 * (a - b)) / a;
  const inRange = (x, lo, hi) => x >= lo && x <= hi;
  const exact = (id, what, served, idx, cond, r = cpu) => {
    const p = P(r, idx, cond);
    if (!near(served, p.cyclesPerFrame, relSpread(p), 1)) fail(id, `${what}: served ${served}, measured ${p.cyclesPerFrame}`);
  };

  // ULT-055 (hardware.md "Timing", bench README, summary findings) and GDEV-512/516/517: badline and sprite cost.
  for (const [what, served, idx, cond] of [["48 MHz blanked", 923875, 15, "screen blank"], ["48 MHz on", 873784, 15, "screen on"], ["48 MHz on+sprites", 836375, 15, "on+8 sprites"],
    ["1 MHz blanked", 19656, 0, "screen blank"], ["1 MHz on", 18575, 0, "screen on"], ["1 MHz on+sprites", 17783, 0, "on+8 sprites"]]) exact("ULT-055", what, served, idx, cond);
  // Differences of two figures, each exact to one cycle at 1 MHz (repetition spread 0 with the screen blanked, below
  // 0.1 percent otherwise): two cycles.
  const loss = { badlines: cyc(0, "screen blank") - cyc(0, "screen on"), spritesBlank: cyc(0, "screen blank") - cyc(0, "blank+8 sprites"), spritesOn: cyc(0, "screen on") - cyc(0, "on+8 sprites") };
  if (Math.abs(loss.badlines - 1081) > 2) { fail("ULT-055", `1 MHz badline loss ${loss.badlines}, served 1,081`); fail("GDEV-512", `1 MHz badline loss ${loss.badlines}, served 1,081`); }
  if (r1(loss.badlines / 25) !== 43.2) fail("GDEV-512", `per bad line ${loss.badlines / 25}`);
  if (Math.abs(loss.spritesBlank - 802) > 2) { fail("ULT-055", `sprites on a blanked screen ${loss.spritesBlank}, served 802`); fail("GDEV-512", `sprites on a blanked screen ${loss.spritesBlank}, served 802`); }
  if (Math.abs(loss.spritesOn - 792) > 2) fail("GDEV-512", `sprites with the screen on ${loss.spritesOn}, served 792`);
  // Percentages as printed: one decimal.
  for (const idx of IDX) {
    const [b, o, os, bs] = ["screen blank", "screen on", "on+8 sprites", "blank+8 sprites"].map((c) => mult(idx, c));
    const checks = [["badlines, % of blanked", pct(b, o), 5.4, 5.5], ["sprites blanked, % of blanked", pct(b, bs), 4.0, 4.1], ["sprites on, % of screen on", pct(o, os), 4.2, 4.4], ["sprites on, % of blanked", (100 * (o - os)) / b, 4.0, 4.1]];
    for (const [what, v, lo, hi] of checks) if (!inRange(r1(v), lo, hi)) for (const id of ["ULT-055", "GDEV-517"]) fail(id, `index ${idx} ${what}: ${v.toFixed(3)}`);
  }
  // $D031 bit 7: every display condition within 0.2 percent of the blanked figure (hardware.md: screen-on loss below
  // 0.2 %; summary: the same multiple, at most 0.2 percent at top speed; architecture.md: at most 0.2 %).
  for (const idx of [0, 8, 15]) for (const cond of ["screen on", "on+8 sprites", "blank+8 sprites"]) {
    const v = pct(mult(idx, "screen blank", "RAM lda", bit7), mult(idx, cond, "RAM lda", bit7));
    if (!(v < 0.2)) for (const id of ["ULT-055", "GDEV-517", ...(idx === 15 ? ["GDEV-088"] : [])]) fail(id, `bit 7 set, index ${idx} ${cond}: ${v.toFixed(3)} %`);
  }
  // Badline Timing has no effect in the registers mode: both values give the multiples of cpu-regs-all.
  for (const k of Object.keys(res.runs).filter((k) => k.startsWith("cpu-badlinecfg-"))) for (const idx of [0, 8, 15]) for (const cond of ["screen on", "screen blank"]) {
    const a = P(run(k), idx, cond), b = P(cpu, idx, cond);
    if (!near(a.multiple, b.multiple, relSpread(a) + relSpread(b), 0.0001)) fail("ULT-055", `${k} index ${idx} ${cond}: ${a.multiple} against ${b.multiple}`);
  }
  if (Object.keys(res.runs).filter((k) => k.startsWith("cpu-badlinecfg-")).length < 2) fail("ULT-055", "fewer than two Badline Timing runs");

  // GDEV-516: architecture.md table, rows 1 MHz, U64 12 MHz and U64 48 MHz; the last column has $D031 bit 7 set.
  for (const [idx, row] of [[0, [19656, 18575, 17783, 19656]], [8, [235883, 222906, 213429, 235883]], [15, [923875, 873784, 836375, 922207]]]) {
    ["screen blank", "screen on", "on+8 sprites"].forEach((cond, k) => exact("GDEV-516", `index ${idx} ${cond}`, row[k], idx, cond));
    exact("GDEV-516", `index ${idx} on+sprites with bit 7`, row[3], idx, "on+8 sprites", bit7);
  }
  // GDEV-518 and the summary definitions (ULT-158): the 48 MHz setting delivers 47 cycles per phi2 (47.00).
  if (mult(15, "screen blank").toFixed(2) !== "47.00") { fail("GDEV-518", `48 MHz blanked multiple ${mult(15, "screen blank")}`); fail("ULT-158", `48 MHz blanked multiple ${mult(15, "screen blank")}`); }
  if (mult(0, "screen blank") !== 1) fail("ULT-158", `index 0 blanked multiple ${mult(0, "screen blank")}`);
  if (cpu.frameTicksMedian !== 19657) fail("ULT-158", `frame ${cpu.frameTicksMedian}`);
  for (const p of cpu.points) if (Math.abs(p.cyclesPerFrame - p.multiple * 19657) > 2 || Math.abs(p.cyclesPerLine - p.cyclesPerFrame / 312) > 0.01) fail("ULT-158", `index ${p.idx} ${p.cond} ${p.load}: cycles ${p.cyclesPerFrame}, line ${p.cyclesPerLine}`);
  // GDEV-512 and ULT-055 scale: the bench was PAL (frame 19,657 ticks); GDEV-515 is measured per speed by turbo-probe.

  // ULT-057: I/O reads (one decimal as printed; the RAM-speed comparison at the table's two decimals of MHz).
  const mhz = (m) => +(m * PHI2_MHZ).toFixed(2);
  const vicTop = mult(15, "screen blank", "VIC lda $D012");
  if (Math.round(vicTop) !== 42 || r1(vicTop) !== 42.1 || r1(mult(15, "screen blank")) !== 47) fail("ULT-057", `48 MHz lda $D012 ${vicTop} against RAM ${mult(15, "screen blank")}`);
  for (const idx of IDX) {
    const ram = mhz(mult(idx, "screen blank")), sta = mhz(mult(idx, "screen blank", "VIC sta $D020")), vic = mhz(mult(idx, "screen blank", "VIC lda $D012"));
    if (Math.abs(sta - ram) > 0.01) fail("ULT-057", `index ${idx} sta $D020 ${sta} MHz against RAM ${ram}`);
    if (idx < 12 ? Math.abs(vic - ram) > 0.01 : !(vic < ram - 0.01)) fail("ULT-057", `index ${idx} lda $D012 ${vic} MHz against RAM ${ram} (behind from 24 MHz on)`);
    const cia = r1(mult(idx, "screen blank", "CIA lda $DC05"));
    const want = idx === 4 || idx === 5 ? 4.1 : idx >= 6 && idx <= 8 ? 7.6 : idx >= 9 ? 8.8 : undefined;
    if (want !== undefined && cia !== want) fail("ULT-057", `index ${idx} lda $DC05 ${cia} multiples, served ${want}`);
  }
  if (r1(Math.max(...IDX.map((i) => mult(i, "screen blank", "CIA lda $DC05")))) !== 8.8) fail("ULT-057", "CIA maximum is not 8.8");

  for (const m of frameRecordFailures(res, summary)) fail("ULT-157", m);
  for (const m of flaggedPointFailures(res, summary)) fail("ULT-160", m);

  // ULT-159: REU findings for the U64 (B/us at the paragraph's precision, one decimal; ratios as printed).
  const reuMed = (idx, cond, key) => median(reu.points.filter((p) => p.idx === idx && p.cond === cond).map((p) => p[key])) * PHI2_MHZ;
  for (const idx of [0, 1, 2]) for (const key of ["stashBperTick", "fetchBperTick"]) {
    const v = reuMed(idx, "screen blank", key) / PHI2_MHZ;
    if (Math.round(v) !== idx + 1 || Math.abs(v - (idx + 1)) > 0.05) fail("ULT-159", `index ${idx} ${key} ${v}`);
  }
  const upper = IDX.filter((i) => i >= 5);
  const span = (key) => [Math.min(...upper.map((i) => reuMed(i, "screen blank", key))), Math.max(...upper.map((i) => reuMed(i, "screen blank", key)))].map(r1);
  if (span("stashBperTick").join() !== "3,5.1") fail("ULT-159", `stash from 6 MHz up ${span("stashBperTick")}, served 3.0 to 5.1`);
  if (span("fetchBperTick").join() !== "2.6,3.6") fail("ULT-159", `fetch from 6 MHz up ${span("fetchBperTick")}, served 2.6 to 3.6`);
  if (r1(reuMed(3, "screen blank", "fetchBperTick")) !== r1(reuMed(1, "screen blank", "fetchBperTick"))) fail("ULT-159", "index 3 fetch differs from index 1");
  if (r1(reuMed(5, "screen blank", "stashBperTick")) !== r1(reuMed(2, "screen blank", "stashBperTick"))) fail("ULT-159", "index 5 stash differs from index 2");
  if (!IDX.slice(1).some((i) => reuMed(i, "screen blank", "stashBperTick") < reuMed(i - 1, "screen blank", "stashBperTick"))) fail("ULT-159", "stash is monotonic");
  for (const idx of IDX) for (const key of ["stashBperTick", "fetchBperTick"]) {
    // The table prints two decimals; the percentages come from those printed values.
    const b = +reuMed(idx, "screen blank", key).toFixed(2), o = +reuMed(idx, "screen on", key).toFixed(2);
    // The REU loss with the screen on depends on where the transfer lies against the bad lines (the three repetitions of one point
    // differ by up to 6 percent, so the median differs between runs: index 13 fetch 4 percent in five runs, 7 percent on 2026-12-10).
    // The limit follows from the mechanism: a bad line costs `perBad` cycles (the 1 MHz loss of the run divided by its 25 bad lines)
    // and comes once in 8 lines of 63 cycles, so a transfer inside the bad line band loses at most perBad / 504 of its ticks (8.6
    // percent with 43.2 cycles). A transfer that lies outside the band loses nothing, so the lower limit is 0. The tolerance of 0.5 percent on both
    // limits is the rounding of the printed rates (two decimals of 3 to 5 B/us).
    const worst = (100 * (loss.badlines / 25)) / (8 * 63);
    if (!(pct(b, o) >= -0.5 && pct(b, o) <= worst + 0.5)) fail("ULT-159", `index ${idx} ${key}: screen on ${o} against ${b} B/us (limit ${worst.toFixed(1)} percent)`);
  }

  // ULT-161 to ULT-164: the Ultimate 64 tables of results/summary.md.
  const sec = u64Section(summary);
  const cpuRows = tableAfter(sec, "### CPU");
  if (cpuRows.length !== 16) fail("ULT-161", `${cpuRows.length} rows`);
  for (const row of cpuRows) {
    const idx = Number(row[0]);
    const cell = (col, served, cond, load, kind) => {
      const p = P(cpu, idx, cond, load);
      const [v, unit] = kind === "mult" ? [p.multiple, 0.0001] : kind === "mhz" ? [mhz(p.multiple), 0.01] : kind === "cyc" ? [p.cyclesPerFrame, 1] : [p.cyclesPerLine, 0.01];
      if (!near(Number(served), v, relSpread(p), unit)) fail("ULT-161", `index ${idx} column ${col}: served ${served}, measured ${v}`);
    };
    if (Number(row[1]) !== P(cpu, idx, "screen blank").mhz) fail("ULT-161", `index ${idx} nominal ${row[1]}`);
    cell(2, row[2], "screen blank", "RAM lda", "mult"); cell(3, row[3], "screen blank", "RAM lda", "mhz"); cell(4, row[4], "screen on", "RAM lda", "mhz");
    cell(5, row[5], "screen blank", "VIC sta $D020", "mhz"); cell(6, row[6], "screen blank", "VIC lda $D012", "mhz"); cell(7, row[7], "screen blank", "CIA lda $DC05", "mhz");
    cell(8, row[8], "screen blank", "RAM lda", "cyc"); cell(9, row[9], "screen on", "RAM lda", "cyc"); cell(10, row[10], "on+8 sprites", "RAM lda", "cyc"); cell(11, row[11], "blank+8 sprites", "RAM lda", "cyc");
    cell(12, row[12], "screen on", "RAM lda", "line");
  }
  const reuRows = tableAfter(sec, "### REU DMA");
  if (reuRows.length !== 16) fail("ULT-162", `${reuRows.length} rows`);
  for (const row of reuRows) {
    const idx = Number(row[0]);
    const pts = (cond) => reu.points.filter((p) => p.idx === idx && p.cond === cond);
    [["screen blank", "stashBperTick"], ["screen blank", "fetchBperTick"], ["screen on", "stashBperTick"], ["screen on", "fetchBperTick"]].forEach(([cond, key], k) => {
      const v = pts(cond).map((p) => p[key] * PHI2_MHZ);
      const m = median(v);
      if (!reuAgrees(Number(row[2 + k]), v)) fail("ULT-162", `index ${idx} ${cond} ${key}: served ${row[2 + k]}, measured ${m.toFixed(2)} (${v.map((x) => x.toFixed(2)).join(" ")})`);
    });
    for (const [k, key] of [[6, "stash 1B"], [7, "fetch 1B"]]) {
      const v = pts("screen blank").map((p) => p.ticks[key]);
      if (!(Number(row[k]) >= Math.min(...v) && Number(row[k]) <= Math.max(...v))) fail("ULT-162", `index ${idx} ${key}: served ${row[k]}, measured ${v.join(" ")}`);
    }
  }
  const otherRows = tableAfter(sec, "### Other runs");
  const others = Object.keys(res.runs).filter((k) => !["cpu-regs-all", "reu-regs-all", "window"].includes(k));
  for (const k of others) if (!otherRows.some((row) => row[0] === k)) fail("ULT-163", `run ${k} not in the table`);
  for (const row of otherRows) {
    const r = run(row[0]);
    if (!r) { fail("ULT-163", `row ${row[0]}: no such run`); continue; }
    if (row[4] === "RAM lda") {
      const p = r.points.find((q) => q.idx === Number(row[1]) && q.cond === row[3] && q.load === "RAM lda");
      if (!p || p.mhz !== Number(row[2])) { fail("ULT-163", `row ${row.slice(0, 4).join(" ")}: no point`); continue; }
      if (!near(Number(row[5]), p.multiple, relSpread(p), 0.0001) || !near(Number(row[6]), p.cyclesPerFrame, relSpread(p), 1)) fail("ULT-163", `${row.slice(0, 4).join(" ")}: served ${row[5]} / ${row[6]}, measured ${p.multiple} / ${p.cyclesPerFrame}`);
      // The interference flag must match. The spread of a flagged point measures how much of repetition 1 fell into
      // the 1 MHz hold after the reset; the served value is only required to exceed the 0.78 percent flag threshold.
      const flagged = /INTERFERENCE/.test(row[8] ?? "");
      if (flagged !== Boolean(p.interference)) fail("ULT-163", `${row.slice(0, 4).join(" ")}: flag served ${flagged}, measured ${p.interference}`);
      else if (flagged ? !(Number(row[7]) > 0.78 && p.spreadPct > 0.78) : Math.abs(Number(row[7]) - p.spreadPct) > 0.02) fail("ULT-163", `${row.slice(0, 4).join(" ")}: spread served ${row[7]}, measured ${p.spreadPct}`);
    } else {
      const idx = Number(row[1]);
      const [s, fch] = row[5].split("/").map((x) => Number(x.trim()));
      for (const [served, key] of [[s, "stashBperTick"], [fch, "fetchBperTick"]]) {
        const v = r.points.filter((p) => p.idx === idx && p.cond === "screen blank").map((p) => p[key] * PHI2_MHZ);
        if (!v.length || !reuAgrees(served, v)) fail("ULT-163", `${row[0]} index ${idx} ${key}: served ${served}, measured ${v.map((x) => x.toFixed(2)).join(" ")}`);
      }
    }
  }
  for (const m of windowFailures(win, sec)) fail("ULT-164", m);
  return f;
}

// C64U table comparisons use the same repetition-spread and printed-unit tolerances as the U64 checks above.
export function c64uBenchFailures(res, summary) {
  const ids = ["ULT-053b", "ULT-161b", "ULT-162b"];
  const f = Object.fromEntries(ids.map((id) => [id, []]));
  const sec = summary.slice(summary.indexOf("## C64U"));
  const cpu = res.runs["cpu-regs-all"], reu = res.runs["reu-regs-all"];
  if (!cpu || !reu) { for (const id of ids) f[id].push("missing benchmark run"); return f; }
  const rows = tableAfter(sec, "### CPU");
  if (rows.length !== 16) for (const id of ["ULT-161b", "ULT-053b"]) f[id].push(`CPU table has ${rows.length} rows`);
  for (const row of rows) {
    const idx = Number(row[0]);
    const point = (cond, load = "RAM lda") => cpu.points.find((p) => p.idx === idx && p.cond === cond && p.load === load);
    const blank = point("screen blank");
    if (!blank) { f["ULT-161b"].push(`missing index ${idx}`); f["ULT-053b"].push(`missing index ${idx}`); continue; }
    if (blank.mhz !== Number(row[1])) f["ULT-161b"].push(`index ${idx}: nominal ${blank.mhz} vs ${row[1]}`);
    const cells = [[2, "screen blank", "RAM lda", "multiple"], [3, "screen blank", "RAM lda", "mhz"], [4, "screen on", "RAM lda", "mhz"], [5, "screen blank", "VIC sta $D020", "mhz"], [6, "screen blank", "VIC lda $D012", "mhz"], [7, "screen blank", "CIA lda $DC05", "mhz"], [8, "screen blank", "RAM lda", "cyclesPerFrame"], [9, "screen on", "RAM lda", "cyclesPerFrame"], [10, "on+8 sprites", "RAM lda", "cyclesPerFrame"], [11, "blank+8 sprites", "RAM lda", "cyclesPerFrame"], [12, "screen on", "RAM lda", "cyclesPerLine"]];
    for (const [col, cond, load, kind] of cells) {
      const p = point(cond, load);
      if (!p) { f["ULT-161b"].push(`missing index ${idx} ${cond} ${load}`); continue; }
      const v = kind === "mhz" ? +(p.multiple * PHI2_MHZ).toFixed(2) : p[kind];
      const unit = kind === "multiple" ? 0.0001 : kind === "cyclesPerFrame" ? 1 : 0.01;
      if (!near(Number(row[col]), v, relSpread(p), unit)) f["ULT-161b"].push(`index ${idx} column ${col}: served ${row[col]}, measured ${v}`);
    }
    // The table prints four decimals; one printed unit covers rounding of the measured multiple.
    if (!near(Number(row[2]), blank.multiple, relSpread(blank), 0.0001)) f["ULT-053b"].push(`index ${idx}: served ${row[2]}, multiple ${blank.multiple}`);
  }
  const reuRows = tableAfter(sec, "### REU DMA");
  if (reuRows.length !== 16) f["ULT-162b"].push(`REU table has ${reuRows.length} rows`);
  for (const row of reuRows) {
    const idx = Number(row[0]);
    const pts = (cond) => reu.points.filter((p) => p.idx === idx && p.cond === cond);
    [["screen blank", "stash", 2], ["screen blank", "fetch", 3]].forEach(([cond, kind, col]) => {
      const v = pts(cond);
      if (!v.length || !c64uReuAgrees(Number(row[col]), v, kind)) f["ULT-162b"].push(`index ${idx} ${cond} ${kind}: served ${row[col]}, floor slope ${v.length ? reuFloorSlope(v, kind) : "none"} ticks`);
    });
    [["stash", 4, 2], ["fetch", 5, 3]].forEach(([kind, col, blankCol]) => {
      if (!c64uReuOnAgrees(Number(row[col]), Number(row[blankCol]), kind)) f["ULT-162b"].push(`index ${idx} screen on ${kind}: served ${row[col]} against blank ${row[blankCol]}`);
    });
    for (const [k, key] of [[6, "stash 1B"], [7, "fetch 1B"]]) {
      const v = pts("screen blank").map((p) => p.ticks[key]);
      // +-1 tick: the CIA timer resolution (the repetitions of one run are equal; the table of another build of the same version shows 5 where 31687dbd gives 4 at index 5 fetch).
      if (!v.length || Number(row[k]) < Math.min(...v) - 1 || Number(row[k]) > Math.max(...v) + 1) f["ULT-162b"].push(`index ${idx} ${key}: served ${row[k]}, measured ${v.join(" ")}`);
    }
  }
  return f;
}
const ARCHITECTURE = path.join(REPO, "data/gamedev/architecture.md");
const HARDWARE = path.join(REPO, "data/ultimate/hardware.md");
export function c64uSupplementFailures(res, architecture, hardware, topLabel) {
  const f = { "ULT-009b": [], "GDEV-705": [], "ULT-053b": [] };
  const table = hardware.split("\n").find((l) => l.includes("A:ULT-009b"));
  const top = /\|\s*(\d+) MHz \(measured C64U\)/.exec(table ?? "");
  const cpu = res.runs["cpu-regs-all"], bit = res.runs["cpu-regs-badbit80"];
  if (!top || !cpu || !bit) { f["ULT-009b"].push("missing top speed or run"); f["GDEV-705"].push("missing run"); return f; }
  const rows = architecture.split("\n").filter((l) => l.startsWith("| C64U ") && l.includes("A:GDEV-705"));
  if (rows.length !== 2) f["GDEV-705"].push(`expected two C64U rows, got ${rows.length}`);
  for (const line of rows) {
    const cells = line.split("|").slice(1, -1).map((x) => x.trim());
    const mhz = Number(/C64U (\d+)/.exec(cells[0])[1]);
    const idx = cpu.points.find((p) => p.mhz === mhz)?.idx;
    for (const [col, cond, r] of [[1, "screen blank", cpu], [2, "screen on", cpu], [3, "on+8 sprites", cpu], [4, "on+8 sprites", bit]]) {
      const p = r.points.find((q) => q.idx === idx && q.cond === cond && q.load === "RAM lda");
      const served = Number(cells[col].replaceAll(",", ""));
      if (!p || !near(served, p.cyclesPerFrame, relSpread(p), 1)) f["GDEV-705"].push(`${mhz} MHz ${cond}: served ${served}, measured ${p?.cyclesPerFrame}`);
    }
  }
  const speedLine = hardware.split("\n").find((l) => l.includes("A:ULT-053b"));
  const timing = /(\d+) and (\d+) at (\d+) and (\d+) MHz on the C64U \(([\d,]+) and ([\d,]+) cycles per PAL line/.exec(speedLine ?? "");
  const raster = /(\d+) x (\d+)\), within the few ticks/.exec(architecture);
  if (!timing || !raster) f["ULT-053b"].push("missing C64U raster timing statement");
  else for (let i = 0; i < 2; i++) {
    const p = cpu.points.find((q) => q.mhz === Number(timing[3 + i]) && q.cond === "screen blank" && q.load === "RAM lda");
    const cycles = Number(timing[5 + i].replaceAll(",", ""));
    // One cycle covers rounding the CIA-measured multiple to the printed integer cycles per raster line.
    if (!p || Math.abs(p.multiple - Number(timing[1 + i])) > 0.01 || Math.abs(p.multiple * Number(raster[1]) - cycles) > 1) f["ULT-053b"].push(`${timing[3 + i]} MHz: served ${timing[1 + i]} / ${cycles}, measured ${p?.multiple}`);
  }
  const p = cpu.points.find((q) => q.idx === 15 && q.cond === "screen blank" && q.load === "RAM lda");
  const multiplier = /\d+ MHz setting \(C64 Ultimate\) deliver \d+ and (\d+) CPU cycles/.exec(architecture);
  if (!p || !multiplier || Math.round(p.multiple) !== Number(multiplier[1])) f["GDEV-705"].push(`top multiple ${p?.multiple}`);
  if (Number(String(topLabel).trim()) !== Number(top[1]) || !p || p.mhz !== Number(top[1]) || (!multiplier || !near(Number(multiplier[1]), p.multiple, relSpread(p), 0.01))) f["ULT-009b"].push(`served ${top[1]}, configured ${topLabel}, measured index ${p?.mhz}`);
  return f;
}
export function c64uFindingFailures(res, hardware, summary) {
  const f = { "ULT-055b": [], "ULT-057b": [], "ULT-159b": [] };
  const line = (id) => hardware.split("\n").find((s) => s.includes(`A:${id}`)) ?? "";
  const display = /screen blanked ([\d,]+) \/ ([\d,]+); screen on ([\d,]+) \/ ([\d,]+); screen on plus 8 double-height sprites ([\d,]+) \/ ([\d,]+)\. At 1 MHz: ([\d,]+) \/ ([\d,]+) \/ ([\d,]+)/.exec(line("ULT-055b"));
  const ranges = [...line("ULT-055b").matchAll(/([\d.]+) to ([\d.]+) %/g)].map((m) => m.slice(1).map(Number));
  const io = /and ([\d.]+) of (\d+) at \d+ MHz/.exec(line("ULT-057b"));
  const reuText = /C64U stash reaches ([\d.]+) B\/us and the fetch ([\d.]+) B\/us \(stash at (\d+) MHz and (\d+) MHz/.exec(summary);
  const cpu = res.runs["cpu-regs-all"], bit = res.runs["cpu-regs-badbit80"], reu = res.runs["reu-regs-all"];
  if (!display || ranges.length < 3 || !cpu || !bit) f["ULT-055b"].push("missing display statement or benchmark");
  else {
    const nums = display.slice(1).map((v) => Number(v.replaceAll(",", "")));
    for (const [idx, values] of [[15, [nums[1], nums[3], nums[5]]], [0, nums.slice(6, 9)]]) {
      for (const [i, cond] of ["screen blank", "screen on", "on+8 sprites"].entries()) {
        const p = cpu.points.find((p) => p.idx === idx && p.cond === cond && p.load === "RAM lda");
        if (!p || !near(values[i], p.cyclesPerFrame, relSpread(p), 1)) f["ULT-055b"].push(`index ${idx} ${cond}: served ${values[i]}, measured ${p?.cyclesPerFrame}`);
      }
    }
    const pct = (a,b) => 100 * (a-b) / a;
    for (let idx = 0; idx < 16; idx++) {
      const p = (cond) => cpu.points.find((q) => q.idx === idx && q.cond === cond && q.load === "RAM lda")?.multiple;
      const [b,o,os,bs] = ["screen blank", "screen on", "on+8 sprites", "blank+8 sprites"].map(p);
      for (const [v, range] of [[pct(b,o), ranges[0]], [pct(b,bs), ranges[1]], [pct(o,os), ranges[2]], [100*(o-os)/b, ranges[1]]]) {
        if (!Number.isFinite(v) || r1(v) < range[0] || r1(v) > range[1]) f["ULT-055b"].push(`index ${idx}: loss ${v}`);
      }
    }
    const threshold = /screen-on loss is below ([\d.]+) %/.exec(line("ULT-055b"));
    for (const idx of [0, 8, 15]) {
      const p = (cond) => bit.points.find((q) => q.idx === idx && q.cond === cond && q.load === "RAM lda")?.multiple;
      for (const cond of ["screen on", "on+8 sprites", "blank+8 sprites"]) if (!threshold || !(pct(p("screen blank"), p(cond)) < Number(threshold[1]))) f["ULT-055b"].push(`index ${idx} ${cond}: bit 7 loss`);
    }
    const cfgRuns = Object.keys(res.runs).filter((k) => k.startsWith("cpu-badlinecfg-"));
    if (cfgRuns.length < 2) f["ULT-055b"].push("fewer than two Badline Timing runs");
    for (const k of cfgRuns) for (const idx of [0, 8, 15]) for (const cond of ["screen on", "screen blank"]) {
      const a = res.runs[k].points.find((p) => p.idx === idx && p.cond === cond && p.load === "RAM lda");
      const b = cpu.points.find((p) => p.idx === idx && p.cond === cond && p.load === "RAM lda");
      // As for U64, the sum of both repetition spreads plus one printed unit covers the median comparison.
      if (!a || !b || !near(a.multiple, b.multiple, relSpread(a) + relSpread(b), 0.0001)) f["ULT-055b"].push(`${k} index ${idx} ${cond}: ${a?.multiple} against ${b?.multiple}`);
    }
  }
  if (!io || !cpu) f["ULT-057b"].push("missing I/O statement or run");
  else {
    const point = (idx, load) => cpu.points.find((p) => p.idx === idx && p.cond === "screen blank" && p.load === load)?.multiple;
    if (r1(point(15, "VIC lda $D012")) !== Number(io[1]) || r1(point(15, "RAM lda")) !== Number(io[2])) f["ULT-057b"].push(`top I/O ${point(15, "VIC lda $D012")} RAM ${point(15, "RAM lda")}`);
    // Same 0.01 MHz printed-unit tolerance as the U64 table comparison.
    const find = /from (\d+) MHz on the C64U/.exec(summary);
    const rows = tableAfter(summary.slice(summary.indexOf("## C64U")), "### CPU");
    if (!find || rows.length !== 16) f["ULT-057b"].push("missing I/O findings or table");
    for (let idx = 0; idx < 16; idx++) {
      const ram = point(idx, "RAM lda"), vic = point(idx, "VIC lda $D012"), sta = point(idx, "VIC sta $D020");
      if (Math.abs(ram * PHI2_MHZ - sta * PHI2_MHZ) > 0.01) f["ULT-057b"].push(`index ${idx}: write differs from RAM`);
      const row = rows[idx];
      if (row && !near(Number(row[7]), point(idx, "CIA lda $DC05") * PHI2_MHZ, relSpread(cpu.points.find((p) => p.idx === idx && p.cond === "screen blank" && p.load === "CIA lda $DC05")), 0.01)) f["ULT-057b"].push(`index ${idx}: CIA value differs from table`);
      if (row && find && (Number(row[1]) >= Number(find[1]) ? !(vic < ram - 0.01) : Math.abs(vic - ram) > 0.01)) f["ULT-057b"].push(`index ${idx}: VIC ${vic} RAM ${ram}`);
    }
  }
  if (!reuText || !reu) f["ULT-159b"].push("missing REU findings or run");
  else {
    const med = (idx, key) => median(reu.points.filter((p) => p.idx === idx && p.cond === "screen blank").map((p) => p[key])) * PHI2_MHZ;
    const at = (idx, cond) => reu.points.filter((p) => p.idx === idx && p.cond === cond);
    // "Reaches": the index with the largest floor rate (the stable statistic, see c64uReuAgrees) agrees with the served rate.
    for (const [i, kind] of [[1, "stash"], [2, "fetch"]]) {
      const best = Array.from({ length: 16 }, (_, idx) => idx).reduce((a, idx) => (reuFloorSlope(at(idx, "screen blank"), kind) < reuFloorSlope(at(a, "screen blank"), kind) ? idx : a), 0);
      if (!c64uReuAgrees(Number(reuText[i]), at(best, "screen blank"), kind, 0.05)) f["ULT-159b"].push(`${kind}: served ${reuText[i]}, index ${best} floor slope ${reuFloorSlope(at(best, "screen blank"), kind)} ticks`);
    }
    const idxFor = (mhz) => cpu.points.find((p) => p.mhz === mhz)?.idx;
    const low = /At (\d+), (\d+) and (\d+) MHz it is (\d+), (\d+) and (\d+) bytes per PHI2/.exec(summary);
    const share = /on both devices by up to ([\d.]+) percent \(one bad line/.exec(summary);
    if (!low || !share) f["ULT-159b"].push("missing REU speed and screen-loss findings");
    else {
      for (let j = 1; j <= 3; j++) for (const key of ["stashBperTick", "fetchBperTick"]) {
        const i = idxFor(Number(low[j]));
        // One twentieth of a byte per tick covers the printed whole-number rates, as in the U64 check.
        if (i === undefined || Math.abs(med(i, key) / PHI2_MHZ - Number(low[j + 3])) > 0.05) f["ULT-159b"].push(`${low[j]} MHz ${key}: ${med(i, key) / PHI2_MHZ}`);
      }
      // The screen-on loss is at most the badline share of the DMA window (served: one bad line of 43.2 cycles in 8 lines
      // of 63 = 8.6 percent). It is measured between floor slopes, which stalls only lengthen: a stalled on-screen floor
      // raises the loss by at most E/slope, so the limit of an index is the share plus E (stash 200, fetch 130 ticks) as a
      // fraction of its on-screen floor slope. Across 8 runs the largest floor loss was 7.8 percent (indices 0 and 1, at
      // 1 and 2 MHz); the limit never fails for noise alone
      // unless a transfer is delayed by more than E.
      for (let i = 0; i < 16; i++) for (const kind of ["stash", "fetch"]) {
        const onSlope = reuFloorSlope(at(i, "screen on"), kind), blankSlope = reuFloorSlope(at(i, "screen blank"), kind);
        const lossPct = (100 * (onSlope - blankSlope)) / onSlope;
        const limit = Number(share[1]) + (100 * C64U_REU_EXCESS_TICKS[kind]) / onSlope;
        if (lossPct > limit) f["ULT-159b"].push(`index ${i} ${kind}: floor loss ${lossPct.toFixed(1)}%, limit ${limit.toFixed(1)}%`);
      }
    }
    for (const mhz of reuText.slice(3, 5).map(Number)) {
      const i = idxFor(mhz);
      if (i === undefined || !(med(i, "stashBperTick") < med(i - 1, "stashBperTick") && med(i, "stashBperTick") < med(i + 1, "stashBperTick"))) f["ULT-159b"].push(`${mhz} MHz stash not below neighbours`);
    }
  }
  return f;
}
export function c64uOtherFailures(res, summary) {
  const f = { "ULT-163b": [] };
  const fail = (id, msg) => f[id].push(msg);
  const run = (k) => res.runs[k];
  const sec = summary.slice(summary.indexOf("## C64U"));
  const otherRows = tableAfter(sec, "### Other runs");
  const others = Object.keys(res.runs).filter((k) => !["cpu-regs-all", "reu-regs-all", "window"].includes(k));
  for (const k of others) if (!otherRows.some((row) => row[0] === k)) fail("ULT-163b", `run ${k} not in the table`);
  for (const row of otherRows) {
    const r = run(row[0]);
    if (!r) { fail("ULT-163b", `row ${row[0]}: no such run`); continue; }
    if (row[4] === "RAM lda") {
      const p = r.points.find((q) => q.idx === Number(row[1]) && q.cond === row[3] && q.load === "RAM lda");
      if (!p || p.mhz !== Number(row[2])) { fail("ULT-163b", `row ${row.slice(0, 4).join(" ")}: no point`); continue; }
      if (!near(Number(row[5]), p.multiple, relSpread(p), 0.0001) || !near(Number(row[6]), p.cyclesPerFrame, relSpread(p), 1)) fail("ULT-163b", `${row.slice(0, 4).join(" ")}: served ${row[5]} / ${row[6]}, measured ${p.multiple} / ${p.cyclesPerFrame}`);
      // The interference flag must match. The spread of a flagged point measures how much of repetition 1 fell into
      // the 1 MHz hold after the reset; the served value is only required to exceed the 0.78 percent flag threshold.
      const flagged = /INTERFERENCE/.test(row[8] ?? "");
      if (flagged !== Boolean(p.interference)) fail("ULT-163b", `${row.slice(0, 4).join(" ")}: flag served ${flagged}, measured ${p.interference}`);
      else if (flagged ? !(Number(row[7]) > 0.78 && p.spreadPct > 0.78) : Math.abs(Number(row[7]) - p.spreadPct) > 0.02) fail("ULT-163b", `${row.slice(0, 4).join(" ")}: spread served ${row[7]}, measured ${p.spreadPct}`);
    } else {
      const idx = Number(row[1]);
      const [s, fch] = row[5].split("/").map((x) => Number(x.trim()));
      for (const [served, kind] of [[s, "stash"], [fch, "fetch"]]) {
        const v = r.points.filter((p) => p.idx === idx && p.cond === "screen blank");
        if (!v.length || !c64uReuAgrees(served, v, kind)) fail("ULT-163b", `${row[0]} index ${idx} ${kind}: served ${served}, floor slope ${v.length ? reuFloorSlope(v, kind) : "none"} ticks`);
      }
    }
  }
  if (!otherRows.length) fail("ULT-163b", "missing other runs table");
  return f;
}
/**
 * C64U reset window on build 31687dbd (6 starts of the reset-window run, 2026-12-10): the first fast attempt is attempt 30
 * in every start. The probe of that attempt is an upper bound of the switch delay: a fully fast probe at 64 MHz takes the
 * 1 MHz probe time divided by the top multiple (86,000 / 63 = 1,367 ticks), so delay = probe - fully fast probe, 15 to
 * 186 ticks (0.19 ms at most) in the starts seen. The probe length is quantised (1,294, 1,380, 1,423, 1,498, 1,543 and
 * 1,553 ticks were seen: steps of about 43 ticks), so an estimate of the delay has a
 * resolution of two steps and may be negative down to 100 ticks (1,294 against a fully fast 1,367 is -73). The served bound is 1 ms.
 * The request time (end of attempt 29) and the end of the fast probe follow the wall-clock schedule of the attempts, so
 * they move with the length of the previous 1 MHz probes. These probes lasted 81,411 to 86,450 ticks (up to 5.8 percent
 * short of the usual 86,450; the cause is not known), which moves the request by at most 5.8 percent of 86 ms = 5 ms
 * (seen: 2541.3 to 2546.2 ms; probe end 2542.7 to 2548.3 ms). A start therefore agrees with the served range within 6
 * ms, the 1 MHz probes within 7 percent.
 */
// requestToleranceMs: schedule 6 ms + 0.5 ms (served to 1 ms); endToleranceMs: schedule 6 ms + 5 ms (served to 10 ms).
export const C64U_WINDOW = { requestToleranceMs: 6.5, endToleranceMs: 11, scheduleToleranceMs: 6, boundTicks: 1000, negativeTicks: 100, probeToleranceRel: 0.07 };
/** ULT-060b: the C64U figures of the reset-window finding (summary.md bullet "After the reset done by `run_prg`", hardware.md). `starts` are decoded window runs. */
export function c64uWindowFailures(starts, summary, hardware) {
  const bullet = summary.split("\n").find((l) => l.includes("A:ULT-060 A:ULT-060b")) ?? "";
  const num = (x) => Number(x.replace(/,/g, ""));
  const m = /took effect within (\d+) ms after the write \(probe ([\d,]+) to ([\d,]+) ticks against ([\d,]+) when fully fast at 64 MHz; 1 MHz probes ([\d,]+) to ([\d,]+) ticks\); the request was written at ([\d.]+) to ([\d.]+) ms and the probe ended ([\d.]+) to ([\d.]+) ms/.exec(bullet);
  if (!m || !starts.length || starts.some((w) => !w.points.some((p) => p.fast))) return ["served C64U window figures missing"];
  const f = [];
  const T = C64U_WINDOW;
  const bound = Number(m[1]) * 1000, full = num(m[4]);
  starts.forEach((win, k) => {
    const fast = win.points.find((p) => p.fast), before = win.points[win.points.indexOf(fast) - 1];
    const slow = win.points.filter((p) => !p.fast).map((p) => p.probeTicks);
    const fullNow = median(slow) / 63, delay = fast.probeTicks - fullNow;
    if (fast.attempt !== 30) f.push(`start ${k}: first fast attempt ${fast.attempt}`);
    if (!(delay <= bound && delay >= -T.negativeTicks)) f.push(`start ${k}: switch delay ${delay.toFixed(0)} ticks (probe ${fast.probeTicks}, fully fast ${fullNow.toFixed(0)}), served within ${bound} and not below -${T.negativeTicks}`);
    if (Math.abs(fullNow - full) > 0.02 * full) f.push(`start ${k}: fully fast probe ${fullNow.toFixed(0)} ticks, served ${full}`);
    for (const p of slow) if (p < num(m[5]) * (1 - T.probeToleranceRel) || p > num(m[6]) * (1 + T.probeToleranceRel)) f.push(`start ${k}: 1 MHz probe ${p} ticks, served ${m[5]} to ${m[6]}`);
    if (before.sinceStartMs < Number(m[7]) - T.scheduleToleranceMs || before.sinceStartMs > Number(m[8]) + T.scheduleToleranceMs) f.push(`start ${k}: request written at ${before.sinceStartMs} ms, served ${m[7]} to ${m[8]}`);
    if (fast.sinceStartMs < Number(m[9]) - T.scheduleToleranceMs || fast.sinceStartMs > Number(m[10]) + T.scheduleToleranceMs) f.push(`start ${k}: probe ended at ${fast.sinceStartMs} ms, served ${m[9]} to ${m[10]}`);
  });
  const h = /(\d\.\d+) to (\d\.\d+) s \(C64U\)/.exec(hardware);
  const ends = starts.map((w) => w.points.find((p) => p.fast).sinceStartMs);
  if (!h || ends.some((e) => e < Number(h[1]) * 1000 - T.scheduleToleranceMs || e > Number(h[2]) * 1000 + T.scheduleToleranceMs)) f.push(`hardware.md: served ${h?.[0]}, measured ${ends.join(", ")} ms`);
  return f;
}

/** The figures of a C64U run that the served text quotes (written to the ledger row's observed object). */
export function c64uObserved(res, starts) {
  const r1p = (x) => Math.round(x * 100) / 100;
  const reu = res.runs["reu-regs-all"], manual = res.runs["cpu-manual-64MHz"];
  const at = (idx, cond) => reu.points.filter((p) => p.idx === idx && p.cond === cond);
  const idxs = [...Array(16).keys()];
  const medRate = (idx, key) => median(at(idx, "screen blank").map((p) => p[key])) * PHI2_MHZ;
  const best = (kind) => idxs.reduce((a, i) => (reuFloorSlope(at(i, "screen blank"), kind) < reuFloorSlope(at(a, "screen blank"), kind) ? i : a), 0);
  const loss = (kind) => Math.max(...idxs.map((i) => (100 * (reuFloorSlope(at(i, "screen on"), kind) - reuFloorSlope(at(i, "screen blank"), kind))) / reuFloorSlope(at(i, "screen on"), kind)));
  const flagged = manual.points.find((p) => p.interference);
  return {
    windowStarts: starts.map((w) => {
      const fast = w.points.find((p) => p.fast), before = w.points[w.points.indexOf(fast) - 1];
      const slow = w.points.filter((p) => !p.fast).map((p) => p.probeTicks);
      return { fastProbeTicks: fast.probeTicks, fullyFastTicks: Math.round(median(slow) / 63), requestMs: before.sinceStartMs, endMs: fast.sinceStartMs, slowProbeMin: Math.min(...slow), slowProbeMax: Math.max(...slow) };
    }),
    reuMaxMedianBperUs: { stash: r1p(Math.max(...idxs.map((i) => medRate(i, "stashBperTick")))), fetch: r1p(Math.max(...idxs.map((i) => medRate(i, "fetchBperTick")))) },
    reuMaxFloorBperUs: { stash: r1p(REU_BYTES * PHI2_MHZ / reuFloorSlope(at(best("stash"), "screen blank"), "stash")), fetch: r1p(REU_BYTES * PHI2_MHZ / reuFloorSlope(at(best("fetch"), "screen blank"), "fetch")) },
    reuMaxFloorLossPercent: { stash: r1p(loss("stash")), fetch: r1p(loss("fetch")) },
    manual64FlaggedTicks: flagged?.ticks ?? null,
    index5: { stashMedianBperUs: r1p(medRate(5, "stashBperTick")), fetch1BTicks: at(5, "screen blank").map((p) => p.ticks["fetch 1B"]) },
    frameRecordsWith19650: Object.values(res.runs).filter((r) => r.header.frameTicks.includes(19650) && r.header.program !== 3).length,
  };
}
export function c64uDefinitionFailures(res, summary) {
  const f = [];
  const r = res.runs["cpu-regs-all"];
  const mult = /"(\d+) MHz" setting is (\d+(?:\.\d+)?)/.exec(summary);
  const lines = /"cycles\/line" divides that by (\d+)/.exec(summary);
  const frame = /frame-length records read (\d+) ticks/.exec(summary);
  const index0 = /index 0 is (\d+\.\d+)/.exec(summary);
  if (!r || !mult || !lines || !frame || !index0) return ["missing run or served definitions"];
  const p = r.points.find((p) => p.mhz === Number(mult[1]) && p.cond === "screen blank" && p.load === "RAM lda");
  if (!p || p.multiple.toFixed(2) !== Number(mult[2]).toFixed(2)) f.push(`served multiple ${mult[2]}, measured ${p?.multiple}`);
  const base = r.points.find((p) => p.idx === 0 && p.cond === "screen blank" && p.load === "RAM lda");
  if (!base || base.multiple !== Number(index0[1])) f.push(`served index 0 multiple ${index0[1]}, measured ${base?.multiple}`);
  if (r.frameTicksMedian !== Number(frame[1])) f.push(`served frame ${frame[1]}, measured ${r.frameTicksMedian}`);
  // The same two-cycle and 0.01-cycle tolerances as the U64 definition check allow printed rounding.
  for (const q of r.points) if (Math.abs(q.cyclesPerFrame - q.multiple * Number(frame[1])) > 2 || Math.abs(q.cyclesPerLine - q.cyclesPerFrame / Number(lines[1])) > 0.01) f.push(`index ${q.idx} ${q.cond} ${q.load}: ${q.cyclesPerFrame} / ${q.cyclesPerLine}`);
  return f;
}
export const C64U_IDS = ["ULT-053b", "ULT-161b", "ULT-162b", "ULT-009b", "GDEV-705", "ULT-055b", "ULT-057b", "ULT-159b", "ULT-163b", "ULT-158b", "ULT-157b", "ULT-160b", "ULT-164b", "ULT-060b"];

export const IDS = ["ULT-055", "ULT-057", "ULT-157", "ULT-158", "ULT-160", "ULT-159", "ULT-161", "ULT-162", "ULT-163", "ULT-164", "GDEV-088", "GDEV-512", "GDEV-516", "GDEV-517", "GDEV-518"];

export default {
  // A literal list: knowledge:check reads it from the file (the U64 and C64U ID lists above).
  assertions: ["A:ULT-055", "A:ULT-057", "A:ULT-157", "A:ULT-158", "A:ULT-160", "A:ULT-159", "A:ULT-161", "A:ULT-162", "A:ULT-163", "A:ULT-164", "A:GDEV-088", "A:GDEV-512", "A:GDEV-516", "A:GDEV-517", "A:GDEV-518", "A:ULT-053b", "A:ULT-161b", "A:ULT-162b", "A:ULT-009b", "A:GDEV-705", "A:ULT-055b", "A:ULT-057b", "A:ULT-159b", "A:ULT-163b", "A:ULT-158b", "A:ULT-157b", "A:ULT-160b", "A:ULT-164b", "A:ULT-060b"],
  targets: ["u64", "c64u"],
  needs: ["config:U64 Specific Settings"],
  description: "Full turbo benchmark (CPU, I/O, REU DMA, reset window, Turbo Control modes) timed by CIA 2",
  timeoutMs: 1_500_000,
  async run(ctx) {
    const speedInfo = (await ctx.rest("GET", `/v1/configs/${encodeURIComponent(U64)}/CPU%20Speed`)).json?.[U64]?.["CPU Speed"];
    const badlineInfo = (await ctx.rest("GET", `/v1/configs/${encodeURIComponent(U64)}/Badline%20Timing`)).json?.[U64]?.["Badline Timing"];
    const speedLabels = speedInfo?.values ?? [];
    if (speedLabels.length !== 16) throw new Error(`CPU Speed values: ${JSON.stringify(speedInfo)}`);
    const badlineValues = badlineInfo?.values ?? [];
    ctx.observe("cpuSpeedValues", speedLabels);
    ctx.observe("badlineTimingValues", badlineValues);
    // The README requires the REU for the reu program: enabled, 16 MB (bench conditions in results/summary.md).
    await ctx.configSet(CART, "RAM Expansion Unit", "Enabled");
    await ctx.configSet(CART, "REU Size", "16 MB");
    const dir = path.join(ctx.artifactDir, "runs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "device-info.json"), JSON.stringify(ctx.info ?? {}, null, 1));
    const flags = {};
    // One benchmark run: write the parameters, start the program, wait, read the result area and decode it (JSON text).
    const execute = async (run, label, outDir) => {
      for (const [item, value] of Object.entries(run.cfg)) await ctx.configSet(U64, item, value);
      const src = applyParams(fs.readFileSync(ASM[run.prog], "utf8"), run.params);
      await ctx.writemem(0xc005, [0]);
      await ctx.runPrg(src);
      // No C64 access while the program runs: a REST read pauses the CPU (README, "Rerun recipe"). The estimate plus
      // 15 percent and 5 s covers the run_prg reset and the 1 MHz hold, which the estimate includes only roughly.
      const waitMs = Math.round((estimateSeconds(run.prog, run.params) * 1.15 + 5) * 1000);
      await ctx.sleep(waitMs);
      let raw = await ctx.readmem(0xc000, 3840);
      for (let tries = 0; raw[5] !== 0xa5 && tries < 6; tries++) { await ctx.sleep(20_000); raw = await ctx.readmem(0xc000, 3840); flags[label] = "read early"; }
      if (raw.length !== 3840 || raw[5] !== 0xa5) throw new Error(`${label}: the benchmark did not finish`);
      const bin = path.join(outDir, `${label}.bin`);
      fs.writeFileSync(bin, raw);
      const decoded = execFileSync(process.execPath, [DECODER, "--decode", bin, "--json", "--out", outDir], { encoding: "utf8" });
      fs.writeFileSync(path.join(outDir, `${label}.json`), decoded);
      return decoded;
    };
    const suite = fullSuite(speedLabels, badlineValues, badlineInfo?.current, ctx.target);
    for (const run of suite) await execute(run, run.label, dir);
    // C64U: four more starts of the reset-window run (the registry serves ranges over five starts; ULT-060b, ULT-164b).
    const windowStarts = [];
    if (ctx.target === "c64u") {
      const extraDir = path.join(ctx.artifactDir, "window-starts");
      fs.mkdirSync(extraDir, { recursive: true });
      for (let k = 2; k <= 5; k++) windowStarts.push(JSON.parse(await execute(suite.find((r) => r.label === "window"), `window-${k}`, extraDir)));
      ctx.observe("windowStarts", [windowStarts.length + 1]);
    }
    ctx.observe("earlyReads", flags);
    const resultsFile = path.join(ctx.artifactDir, "results.json");
    const summary = execFileSync(process.execPath, [DECODER, "--collect", dir, "--device", ctx.target === "c64u" ? "C64U" : "Ultimate 64", "--date", new Date().toISOString().slice(0, 10), "--results-out", resultsFile, "--out", dir], { encoding: "utf8", env: { ...process.env, TURBO_BENCH_DIR: BENCH } });
    ctx.artifact("summary.md", summary);
    const res = JSON.parse(fs.readFileSync(resultsFile, "utf8"));
    const failures = ctx.target === "c64u" ? c64uBenchFailures(res, fs.readFileSync(SUMMARY, "utf8")) : turboBenchFailures(res, fs.readFileSync(SUMMARY, "utf8"));
    ctx.notApplicable(ctx.target === "c64u" ? IDS : C64U_IDS, "assertions for the other device");
    if (ctx.target === "c64u") {
      const extra = c64uSupplementFailures(res, fs.readFileSync(ARCHITECTURE, "utf8"), fs.readFileSync(HARDWARE, "utf8"), speedLabels.at(-1));
      for (const [id, problems] of Object.entries(extra)) failures[id] = [...(failures[id] ?? []), ...problems];
    }
    if (ctx.target === "c64u") Object.assign(failures, c64uFindingFailures(res, fs.readFileSync(HARDWARE, "utf8"), fs.readFileSync(SUMMARY, "utf8")));
    if (ctx.target === "c64u") Object.assign(failures, c64uOtherFailures(res, fs.readFileSync(SUMMARY, "utf8")));
    if (ctx.target === "c64u") {
      const served = fs.readFileSync(SUMMARY, "utf8");
      const c64uSection = served.slice(served.indexOf("## C64U"));
      failures["ULT-158b"] = c64uDefinitionFailures(res, served);
      failures["ULT-157b"] = frameRecordFailures(res, served);
      failures["ULT-160b"] = flaggedPointFailures(res, served, "C64U");
      failures["ULT-164b"] = windowFailures(res.runs.window, c64uSection, C64U_WINDOW);
      failures["ULT-060b"] = c64uWindowFailures([res.runs.window, ...windowStarts], served, fs.readFileSync(HARDWARE, "utf8"));
    }
    if (ctx.target === "c64u") ctx.observe("c64uFigures", c64uObserved(res, [res.runs.window, ...windowStarts]));
    ctx.observe("failures", failures);
    for (const id of ctx.target === "c64u" ? C64U_IDS : IDS) ctx.check(`${id} matches the benchmark`, (failures[id] ?? ["no check"]).length === 0, (failures[id] ?? []).join("; "), id);
  },
};
