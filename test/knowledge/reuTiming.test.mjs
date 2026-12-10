// REU DMA rates and the numbers derived from them (data/ultimate/reu.md, data/ultimate/upic.md) against the raw benchmark
// results recorded on the devices (data/ultimate/bench/results/*.json, 2026-11-13) and against formulas.
import fs from "node:fs";
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { readDoc, readJson } from "../helpers/knowledgeDocs.mjs";

const REU = readDoc("data/ultimate/reu.md");
const UPIC = readDoc("data/ultimate/upic.md");
const U64 = readJson("data/ultimate/bench/results/ultimate-64-2026-11-13.json");
const C64U = readJson("data/ultimate/bench/results/c64u-2026-11-13.json");

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const f1 = (n) => n.toFixed(1);
const f2 = (n) => n.toFixed(2);

/** Median rates (bytes per microsecond) and 1-byte tick counts per nominal MHz and screen condition, from the raw tick counts. */
function rates(device) {
  const byKey = new Map();
  for (const p of device.runs["reu-regs-all"].points) {
    const key = `${p.mhz}|${p.cond}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(p);
  }
  const out = new Map();
  const perUs = device.phi2KHz / 1000;
  const rate = (p, op) => 16384 / (p.ticks[`${op} 32K`] - p.ticks[`${op} 16K`]) * perUs;
  for (const [key, pts] of byKey) {
    out.set(key, { stash: median(pts.map((p) => rate(p, "stash"))), fetch: median(pts.map((p) => rate(p, "fetch"))),
      ticksStash: median(pts.map((p) => p.ticks["stash 1B"])), ticksFetch: median(pts.map((p) => p.ticks["fetch 1B"])) });
  }
  return { at: (mhz, cond = "screen blank") => out.get(`${mhz}|${cond}`), mhzList: [...new Set([...out.keys()].map((k) => Number(k.split("|")[0])))].sort((a, b) => a - b), perUs };
}
const u = rates(U64);
const c = rates(C64U);

/** Fragments of reu.md that must hold for the measured rates `u` (U64) and `c` (C64U). */
function reuFragments(u, c) {
  const floor = (r, op) => Math.min(...r.mhzList.filter((m) => m >= 6).map((m) => r.at(m)[op]));
  return [
    `1 MHz ${f2(u.at(1).stash)} / ${f2(u.at(1).fetch)}, 2 MHz ${f2(u.at(2).stash)} / ${f2(u.at(2).fetch)}, 3 MHz ${f2(u.at(3).stash)} / ${f2(u.at(3).fetch)} (U64) and ${f2(c.at(3).stash)} / ${f2(c.at(3).fetch)} (C64U)`,
    `U64 48 MHz ${f1(u.at(48).stash)} / ${f1(u.at(48).fetch)}, C64U 64 MHz ${f1(c.at(64).stash)} / ${f1(c.at(64).fetch)}`,
    `U64 4 MHz fetch ${f1(u.at(4).fetch)} and 6 MHz stash ${f1(u.at(6).stash)}; C64U 10 MHz stash ${f1(c.at(10).stash)} against ${f1(c.at(8).stash)} at 8 MHz`,
    `Floors from 6 MHz up: U64 ${f1(floor(u, "stash"))} / ${f1(floor(u, "fetch"))}, C64U ${f1(floor(c, "stash"))} / ${f1(floor(c, "fetch"))}`,
  ];
}

knowledgeTest(["REU-063", "REU-065", "REU-066", "REU-067", "REU-068"], "stash and fetch rates in reu.md equal the rates recomputed from the recorded tick counts", () => {
  for (const fragment of reuFragments(u, c)) assert.ok(REU.includes(fragment), `missing in reu.md: ${fragment}`);
  assert.equal(U64.firmware.firmware, "3.15a");
  assert.equal(C64U.firmware.firmware, "1.2.1");
  // The bench files record only the version the U64 reported, not its build (doc/knowledge/sources.md, "Firmware builds").
  assert.match(REU, /Measured 2026-11-13 on Ultimate 64 Elite \(fw reported as 3\.15a\) and C64U fw 1\.2\.1/);
});

knowledgeTest(["REU-065", "REU-066"], "the rate check fails for a wrong top-speed figure and for a swapped stash and fetch value", () => {
  const frags = reuFragments(u, c);
  assert.ok(!REU.replace("U64 48 MHz 5.1 / 3.6", "U64 48 MHz 5.2 / 3.6").includes(frags[1]));
  assert.ok(!REU.replace("C64U 64 MHz 7.8 / 4.3", "C64U 64 MHz 4.3 / 7.8").includes(frags[1]));
  assert.ok(!REU.replace("1 MHz 0.99 / 0.99", "1 MHz 1.00 / 0.99").includes(frags[0]));
});

knowledgeTest(["REU-064", "REU-067"], "the REU fetch starts at one byte per tick and the rate is not monotonic", () => {
  assert.ok(Math.abs(u.at(1).stash / u.perUs - 1) < 0.001, "1 byte per PHI2 tick at 1 MHz");
  assert.ok(u.at(3).stash / u.perUs > 2.95 && u.at(3).stash / u.perUs < 3.0, "about 3 bytes per tick at 3 MHz");
  assert.ok(u.at(6).stash < u.at(5).stash, "U64: 6 MHz stash is slower than 5 MHz");
  assert.ok(u.at(4).fetch < u.at(3).fetch + 0.0 || u.at(4).fetch < 2.1, "U64: 4 MHz fetch is about 2");
  assert.ok(c.at(10).stash < c.at(8).stash, "C64U: 10 MHz stash is slower than 8 MHz");
  assert.ok(u.at(1).stash < 1, "0.985 bytes per microsecond is below 1");
  for (const r of [u, c]) {
    const perTick = [1, 2, 3].map((mhz) => (r.at(mhz).fetch / r.perUs).toFixed(2));
    assert.ok(REU.includes(`screen-blanked fetches at 1, 2 and 3 MHz move about ${perTick[0]}, ${perTick[1]} and ${perTick[2]} bytes per PHI2 tick`));
  }
  assert.equal(f2(u.perUs), "0.99");
});

knowledgeTest(["REU-070"], "1-byte transfers cost 3 to 15 PHI2 ticks: 15 at 1 MHz and 3 at top speed", () => {
  const ticks = [];
  for (const r of [u, c]) for (const m of r.mhzList) ticks.push(r.at(m).ticksStash, r.at(m).ticksFetch);
  assert.equal(Math.min(...ticks), 3);
  assert.equal(Math.max(...ticks), 15);
  assert.equal(u.at(1).ticksStash, 15);
  assert.equal(u.at(48).ticksStash, 3);
  assert.equal(c.at(64).ticksStash, 3);
  assert.match(REU, /fixed overhead of 3 to 15 PHI2 ticks \(1-byte transfers: 15 at 1 MHz, 3 at top speed\)/);
});

knowledgeTest(["REU-069"], "with the screen on the rate is 2 to 9 percent lower", () => {
  const drops = [];
  for (const r of [u, c]) for (const m of r.mhzList) for (const op of ["stash", "fetch"]) drops.push(100 * (1 - r.at(m, "screen on")[op] / r.at(m)[op]));
  assert.ok(Math.min(...drops) >= 1.5 && Math.max(...drops) <= 9.5, `drops ${f1(Math.min(...drops))} to ${f1(Math.max(...drops))} percent`);
  assert.ok(Math.abs(100 * (1 - u.at(1, "screen on").stash / u.at(1).stash) - 5) < 0.5, "5 percent at 1 MHz");
  for (const device of [U64, C64U]) {
    const pts = device.runs["reu-regs-badbit80"].points;
    assert.equal(device.runs["reu-regs-badbit80"].header.badbit, 128);
    for (const mhz of [...new Set(pts.map((p) => p.mhz))]) {
      const rate = (cond) => median(pts.filter((p) => p.mhz === mhz && p.cond === cond).map((p) => 16384 / (p.ticks["stash 32K"] - p.ticks["stash 16K"])));
      assert.ok(Math.abs(1 - rate("screen on") / rate("screen blank")) < 0.01, `${mhz} MHz with $D031 bit 7 set`);
    }
  }
  assert.match(REU, /under 1 % \(measured at 1 MHz, 12 or 14 MHz and top speed\)/);
  assert.match(REU, /2 to 9 % lower depending on speed and device \(5 % at 1 MHz\)/);
  assert.ok(Math.round(Math.min(...drops)) === 2 && Math.round(Math.max(...drops)) === 9, "the stated range is the measured one");
});

knowledgeTest(["REU-133", "REU-134", "UPIC-119"], "transfer times in reu.md and upic.md follow bytes divided by the measured rate", () => {
  const ms = (bytes, rate) => f2(bytes / rate / 1000);
  const r1 = Number(f2(u.at(1).fetch)); // 0.99
  const r48 = Number(f1(u.at(48).fetch)); // 3.6
  const r64 = Number(f1(c.at(64).fetch)); // 4.3
  assert.ok(REU.includes(`Fetching 2,048 bytes takes ${ms(2048, r1)} ms at 1 MHz (0.99 B/us), ${ms(2048, r48)} ms at 48 MHz and ${ms(2048, r64)} ms at 64 MHz`));
  assert.ok(REU.includes(`8000 + 1000 + 1000 bytes take ${f1(10000 / r1 / 1000)} ms at 1 MHz (half a PAL frame), ${f1(10000 / r48 / 1000)} ms at 48 MHz, ${f1(10000 / r64 / 1000)} ms at 64 MHz`));
  assert.ok(UPIC.includes(`stalls the CPU for ${f1(49152 / r64 / 1000)} ms at 64 MHz (4.3 B/us) and ${f1(49152 / r48 / 1000)} ms at 48 MHz (3.6 B/us), over half a 20 ms frame, and ${f1(49152 / r1 / 1000)} ms at 1 MHz (0.99 B/us)`));
  assert.ok(49152 / r64 / 1000 > 10, "over half of a 20 ms frame");
  assert.ok(10000 / r1 / 1000 < 20.0 && Math.abs(10000 / r1 / 1000 - 10) < 0.5, "half a PAL frame");
});

knowledgeTest(["REU-133"], "the transfer-time check fails for a wrong millisecond figure", () => {
  const wrong = REU.replace("takes 2.07 ms at 1 MHz", "takes 2.00 ms at 1 MHz");
  assert.ok(!wrong.includes(`Fetching 2,048 bytes takes ${f2(2048 / 0.99 / 1000)} ms at 1 MHz`));
});

knowledgeTest(["REU-071"], "a 4-cycle sta abs fill at 64 MHz stores 15.75 bytes per microsecond, twice the stash rate", () => {
  const perUs = 63 / 4;
  assert.equal(perUs, 15.75);
  assert.ok(perUs / c.at(64).stash > 2 && perUs / c.at(64).stash < 2.05);
  assert.match(REU, /stores 15\.75 bytes per microsecond, twice the REU stash rate of 7\.8/);
  assert.equal(f1(c.at(64).stash), "7.8");
});

knowledgeTest(["REU-136"], "CIA timer value for 8000 Hz on the PAL clock is 122", () => {
  assert.equal(Math.round(985248 / 8000 - 1), 122);
  assert.match(REU, /8000 Hz = CIA timer value 122 on PAL, 985,248 Hz \/ 8000 - 1/);
  assert.equal(U64.phi2KHz, 985.248);
});

knowledgeTest(["UPIC-052", "UPIC-053", "UPIC-054", "UPIC-078"], "Upic cycle counts per phi2, per line and per dot follow from 63 cycles per PAL line", () => {
  assert.equal(63 * 63, 3969);
  assert.equal(47 * 63, 2961);
  assert.ok(Math.abs(2961 / 3969 - 0.75) < 0.005);
  assert.equal(63 / 8, 7.875);
  assert.equal(2 * 63 / 8, 15.75);
  assert.equal(16 * 63 / 8, 126, "16 pixels last 126 CPU cycles");
  assert.equal(47 / 8, 5.875);
  assert.ok(5.875 < 8 && 7.875 < 8 && 8 - 7.875 < 0.2, "16 cycles per 2 pixels needs about 64 MHz");
  assert.match(UPIC, /63 CPU cycles per phi2 \(VIC takes one of 64 sub-slots\), 3,969 per PAL line/);
  assert.match(UPIC, /47 cycles per phi2, 2,961 per line; free CPU time 0\.75 of the 64 MHz figure/);
  assert.match(UPIC, /one dot is 7\.875 CPU cycles at 64 MHz/);
  assert.match(UPIC, /5\.875 CPU cycles/);
});

knowledgeTest(["UPIC-005", "UPIC-058", "UPIC-059", "UPIC-060", "UPIC-061", "UPIC-065", "UPIC-146"], "Upic frame budget: free cycles as a share of the measured frame, rows returned, and the 31 percent gain", () => {
  const frameTicks = C64U.runs["reu-regs-all"].header.frameTicks[0];
  assert.equal(frameTicks, 19657, "measured frame in PHI2 ticks (nominal PAL 19,656)");
  const cyclesPerTick = 62.9998; // measured multiple in results/summary.md for 64 MHz
  const frame = Math.round(frameTicks * cyclesPerTick);
  assert.equal(frame, 1238387);
  assert.ok(UPIC.includes("1,238,387 cycles: 19,657 PHI2 ticks measured against 19,656 nominal"));
  assert.equal(f1(100 * 218964 / frame), "17.7");
  assert.equal(f1(100 * 345936 / frame), "27.9");
  assert.equal(f1(100 * (1 - 218964 / frame)), "82.3");
  assert.match(UPIC, /17\.7 % \(256 rows\) to 27\.9 % \(224 rows\)/);
  assert.match(UPIC, /renderer takes 82\.3 % of the frame/);
  assert.equal(16 * 3969, 63504);
  assert.equal(282456 - 218964, 63492, "240 rows return 16 lines");
  assert.equal(345936 - 282456, 63480);
  assert.ok(Math.abs((345936 - 218964) / (32 * 3969) - 1) < 0.01, "224 rows return 32 lines within 1 percent");
  assert.equal(f2(282456 / 218964), "1.29");
  assert.match(UPIC, /29 % more free time \(282,456 against 218,964 cycles\)/);
  assert.match(UPIC, /\| 256 \| 218,964 \|/);
  assert.match(UPIC, /\| 240 \| 282,456 \|/);
  assert.match(UPIC, /\| 224 \| 345,936 \|/);
});

knowledgeTest(["UPIC-067"], "a full-screen clear costs 49,152 stores of 4 or 5 cycles", () => {
  assert.equal(192 * 256, 49152);
  assert.equal(49152 * 4, 196608);
  assert.equal(49152 * 5, 245760);
  assert.ok(196608 < 218964, "less than the free time of a 256-row frame");
  assert.match(UPIC, /196,608 cycles with unrolled `sta abs` \(4 cycles\) and 245,760 with `sta abs,y` \(5 cycles\)/);
});

knowledgeTest(["UPIC-081"], "a UCI palette command is slower than one PAL raster line", () => {
  const lineMicroseconds = 63 / (U64.phi2KHz / 1000);
  assert.ok(lineMicroseconds > 63 && lineMicroseconds < 65, `${lineMicroseconds} us per line`);
  // The served minimum is compared with the fastest idle sample of every passing uci-palette ledger row (U64 48 MHz, C64U 64 MHz).
  const served = Number(/a UCI palette command takes (\d+(?:\.\d+)?) ms or more/.exec(UPIC)?.[1]);
  assert.ok(served > 0, "the document states the minimum");
  const rows = fs.readFileSync(new URL("../../evidence/ledger.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => r.case === "hil:knowledge/uci-palette" && (r.verdicts?.["UPIC-110"] === "pass" || r.verdicts?.["UPIC-111"] === "pass"));
  assert.ok(rows.some((r) => r.target === "u64") && rows.some((r) => r.target === "c64u"), "a passing uci-palette ledger row of each target exists");
  for (const r of rows) {
    const fast = Object.entries(r.observed.timings).filter(([k]) => /^(48|64)-idle/.test(k)).map(([k, v]) => [k, Math.min(...v.ms)]);
    assert.ok(fast.length > 0);
    for (const [k, v] of fast) assert.ok(v >= served, `fastest ${k} sample ${v} ms of ${r.ts} is below the served ${served} ms`);
  }
  assert.ok(served * 1000 > lineMicroseconds, "the served minimum exceeds one raster line");
  assert.match(UPIC, /a UCI palette command takes 0\.25 ms or more/);
});

