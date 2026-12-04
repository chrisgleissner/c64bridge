// Ultimate Audio sampler period (issue #265). Oracles, none of them taken from the documents under test:
//  - a port of the voice state machine of fpga/io/sampler/vhdl_source/sampler2.vhd (1541ultimate 8094c166), with the
//    clock fractions extracted into test/fixtures/knowledge/ultimate-a/firmware-facts-8094c166.json;
//  - recorded measurements in test/fixtures/knowledge/ultimate-a/sampler-periods.json (issue 265, HIL ledger rows).
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { PRESCALE, SAMPLER_CLOCK } from "../../src/assets/sampler.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const facts = JSON.parse(read("test/fixtures/knowledge/ultimate-a/firmware-facts-8094c166.json"));
const facts315a = JSON.parse(read("test/fixtures/knowledge/ultimate-a/firmware-facts-v3.15a.json"));
const measured = JSON.parse(read("test/fixtures/knowledge/ultimate-a/sampler-periods.json"));
const hardware = read("data/ultimate/hardware.md");
const streaming = read("data/ultimate/streaming.md");

const cells = (line) => line.replace(/<!--.*?-->/g, "").trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
/** Rows of the first Markdown table whose header starts with `firstHeader`, as objects keyed by header text. */
function table(text, firstHeader) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`| ${firstHeader} |`));
  assert.ok(start >= 0, `table "${firstHeader}" not found`);
  const head = cells(lines[start]);
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("|"); i++) {
    const c = cells(lines[i]);
    rows.push(Object.fromEntries(head.map((h, j) => [h, c[j]])));
  }
  return rows;
}
const fraction = (s) => { const m = /^(\d+)(?:\/(\d+))?$/.exec(s); assert.ok(m, `not a fraction: ${s}`); return Number(m[1]) / Number(m[2] ?? 1); };
const offset = (s) => { const m = /^divider \+ ([\d.]+)$/.exec(s); assert.ok(m, `not "divider + x": ${s}`); return Number(m[1]); };

/**
 * Port of the sampler2 voice process: one call per visit of the voice (every g_num_voices clocks).
 * Returns the number of visits between successive fetch1 states, averaged over `samples` samples.
 */
function simulateVisits(divider, bits, num, den, samples) {
  let state = "idle", div = 0, prescale = 0, visits = 0, fetches = 0, counting = false;
  for (let guard = 0; guard < 1e8; guard++) {
    if (counting) visits++;
    switch (state) {
      case "idle": state = "fetch1"; div = divider; break; // enable set
      case "fetch1":
        if (counting) fetches++; else counting = true;
        if (fetches === samples) return visits / samples;
        state = bits === 8 ? "playing" : "fetch2"; break;
      case "fetch2": state = "playing"; break;
      case "playing":
        if (prescale + num >= den) {
          prescale += num - den;
          if (div === 0) { div = divider; state = "fetch1"; } else div--;
        } else prescale += num;
        break;
    }
  }
  throw new Error("simulation did not finish");
}

const hwRows = table(hardware, "Target");
const rowFor = (name) => { const r = hwRows.find((x) => x.Target === name); assert.ok(r, `hardware.md sampler table has no row "${name}"`); return r; };
const kOf = { u64: () => fraction(rowFor("U64, U64 Elite (MK1)").k), c64u: () => fraction(rowFor("C64U").k) };
const period = (divider, bits, k) => divider + 1 + (bits === 8 ? 1 : 2) * k;

knowledgeTest(["SMP-025", "SMP-026"], "the closed formula divider + 1 + f x k equals a port of the sampler2 state machine", () => {
  assert.deepEqual(facts.sampler.fractions, facts315a.sampler.fractions, "clock fractions differ between 8094c166 and v3.15a");
  for (const { clockHz, numerator, denominator } of facts.sampler.fractions) {
    // One visit every 8 clocks; the divider advances on numerator/denominator of the visits: 6.25 MHz on every clock.
    assert.ok(Math.abs((clockHz / 8) * (numerator / denominator) - SAMPLER_CLOCK) < 1, `${clockHz} Hz does not give 6.25 MHz`);
    const k = numerator / denominator;
    for (const bits of [8, 16]) {
      for (const divider of [0, 1, 2, 127, 128, 141, 283, 391, 567, 1000, 65535]) {
        const samples = numerator * denominator * (divider > 5000 ? 1 : 6); // whole prescale cycles
        const ticks = simulateVisits(divider, bits, numerator, denominator, samples) * k;
        assert.ok(Math.abs(ticks - period(divider, bits, k)) < 1e-9, `${clockHz} Hz, ${bits}-bit, divider ${divider}: ${ticks} vs ${period(divider, bits, k)}`);
        // The superseded formula 6.25 MHz / (divider + 1) never matches the state machine.
        assert.notEqual(ticks, divider + 1);
      }
    }
  }
});

knowledgeTest(["SMP-029", "SMP-030", "SMP-031", "SMP-032", "SMP-033"], "hardware.md sampler table: k per target matches the source clock and the period columns", () => {
  const byClock = (mhz) => facts.sampler.fractions.find((f) => Math.abs(f.clockHz - mhz * 1e6) / f.clockHz < 1e-3);
  const comment = (product) => facts.sampler.clockComments.find((c) => c.product === product)?.mhz;
  const expectedClock = {
    "U64 Elite II": comment("Ultimate-64-II"),
    "U64, U64 Elite (MK1)": comment("Ultimate-64"),
    "U2+": facts.sampler.u2Tops.u2p_riscv.clockHz / 1e6,
    "U2, U2+L": facts.sampler.u2Tops.u2p_riscv_lattice.clockHz / 1e6,
  };
  assert.equal(facts.sampler.u2Tops.ultimate_riscv_700a.clockHz, facts.sampler.u2Tops.u2p_riscv_lattice.clockHz, "U2 and U2+L share one row");
  assert.deepEqual(hwRows.map((r) => r.Target).sort(), ["C64U", ...Object.keys(expectedClock)].sort());
  for (const row of hwRows) {
    const k = fraction(row.k);
    assert.equal(offset(row["8-bit period"]), 1 + k, `${row.Target} 8-bit`);
    assert.equal(offset(row["16-bit period"]), 1 + 2 * k, `${row.Target} 16-bit`);
    const mhz = /([\d.]+) MHz/.exec(row["FPGA clock"]);
    if (row.Target === "C64U") { assert.equal(mhz, null, "the C64U clock is not public"); continue; }
    assert.ok(Math.abs(Number(mhz[1]) - expectedClock[row.Target]) < 0.02, `${row.Target} clock ${mhz[1]} MHz vs source ${expectedClock[row.Target]}`);
    const f = byClock(Number(mhz[1]));
    assert.ok(f, `no clock fraction for ${mhz[1]} MHz`);
    assert.equal(k, f.numerator / f.denominator, `${row.Target}: k ${row.k} vs ${f.numerator}/${f.denominator}`);
  }
});

knowledgeTest(["SMP-029", "SMP-031", "SMP-027", "SMP-034", "SMP-039", "SMP-044"], "measured periods (issue 265, HIL) match the documented k; divider + 1 and the old U64 values do not", () => {
  const within = (got, want) => Math.abs(got - want) <= Math.max(0.05, want * 2e-4);
  const all = [];
  for (const r of measured.c64u.rows) all.push({ target: "c64u", ...r });
  for (const [target, runs] of Object.entries(measured.hil.runs)) for (const run of runs) for (const r of run.rows) all.push({ target, ...r });
  assert.ok(all.length >= 50);
  let divPlusOneFails = 0;
  for (const m of all) {
    const want = period(m.divider, m.bits, kOf[m.target]());
    assert.ok(within(m.periodTicks, want), `${m.target} ${m.bits}-bit divider ${m.divider}: measured ${m.periodTicks}, formula ${want}`);
    if (!within(m.periodTicks, m.divider + 1)) divPlusOneFails++;
    // The converter uses the same k (src/assets/sampler.ts).
    assert.equal(PRESCALE[m.target], kOf[m.target]());
  }
  assert.equal(divPlusOneFails, all.length, "6.25 MHz / (divider + 1) must be refuted by every measurement");
  for (const fit of measured.c64u.fits) assert.equal(1 + (fit.bits === 8 ? 1 : 2) * kOf.c64u(), fit.offsetTicks);
  // SMP-027: the stated error of divider + 1 on the C64U.
  const m027 = /is 0\.(\d+) % \(8-bit, divider (\d+)\) to 0\.(\d+) % \(16-bit, divider (\d+)\) too high on the C64U/.exec(hardware);
  assert.ok(m027, "SMP-027 sentence not found");
  // "x % too high": 6.25 MHz / (divider + 1) over the true rate 6.25 MHz / period, minus 1 (review c5 finding 4).
  const err = (bits, d, k) => 100 * (period(d, bits, k) / (d + 1) - 1);
  assert.equal(err(8, Number(m027[2]), kOf.c64u()).toFixed(2), `0.${m027[1]}`);
  assert.equal(err(16, Number(m027[4]), kOf.c64u()).toFixed(2), `0.${m027[3]}`);
  // The copy in streaming.md states the same values.
  const s027 = /On the C64U 6\.25 MHz \/ \(divider \+ 1\) is 0\.(\d+) % \(8-bit, divider (\d+)\) to 0\.(\d+) % \(16-bit, divider (\d+)\) too high/.exec(streaming);
  assert.ok(s027, "SMP-027 sentence of streaming.md not found");
  assert.deepEqual(s027.slice(1), m027.slice(1));
  // The 2026-11-20 U64 values: 283 agrees, 141 and 567 are refuted (more than 0.5 % off the formula).
  for (const r of measured.u64.rows) {
    const rate = SAMPLER_CLOCK / period(r.divider, r.bits, kOf.u64());
    const off = Math.abs(rate - r.rateHz) / rate;
    if (r.refuted) assert.ok(off > 5e-3, `divider ${r.divider} was expected to be refuted`);
    else assert.ok(off < 1e-4, `divider ${r.divider}: ${r.rateHz} vs ${rate}`);
  }
});

knowledgeTest(["SMP-058"], "the U64 error of 6.25 MHz / (divider + 1) follows from the measured period", () => {
  const m = /On the U64 the error is larger \(16-bit, divider (\d+): (\d+\.\d+) %\)/.exec(streaming);
  assert.ok(m, "SMP-058 sentence not found");
  const d = Number(m[1]);
  assert.equal((100 * (period(d, 16, kOf.u64()) / (d + 1) - 1)).toFixed(2), m[2]);
  // The C64U error at the same divider is smaller, as the sentence states.
  assert.ok(period(d, 16, kOf.u64()) > period(d, 16, kOf.c64u()));
});

knowledgeTest(["SMP-038", "SMP-041"], "streaming.md divider table and byte rates follow the formula", () => {
  const rows = table(streaming, "Divider");
  assert.ok(rows.length >= 3);
  for (const row of rows) {
    const d = Number(row.Divider);
    for (const [col, v] of Object.entries(row)) {
      if (col === "Divider") continue;
      const m = /^(U64|C64U), (8|16)-bit$/.exec(col);
      assert.ok(m, `unexpected column ${col}`);
      const want = Math.round(SAMPLER_CLOCK / period(d, Number(m[2]), kOf[m[1].toLowerCase()]()));
      assert.equal(Number(v.replace(/[, Hz]/g, "")), want, `divider ${d}, ${col}`);
    }
  }
  const m = /8-bit mono at divider (\d+) on the U64 = ([\d.]+) KB\/s; 16-bit stereo at divider (\d+) on the C64U = ([\d.]+) KB\/s/.exec(streaming);
  assert.ok(m, "SMP-041 sentence not found");
  assert.equal(((SAMPLER_CLOCK / period(Number(m[1]), 8, kOf.u64())) / 1000).toFixed(1), m[2]);
  assert.equal(((4 * SAMPLER_CLOCK / period(Number(m[3]), 16, kOf.c64u())) / 1000).toFixed(1), m[4]);
});
