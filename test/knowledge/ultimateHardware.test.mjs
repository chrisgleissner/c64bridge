// Ultimate hardware facts in data/ultimate/hardware.md and data/ultimate/bench/results/summary.md. Oracles, none taken
// from the documents under test:
//  - test/fixtures/knowledge/ultimate-a/firmware-facts-*.json, extracted from the pinned 1541ultimate source by
//    test/fixtures/knowledge/ultimate-a/extract-firmware-facts.mjs (revisions 8094c166 and v3.15a);
//  - the VIC-II line timing of the 6569 and 6567R8 (VIC-AUG, section 3.3);
//  - the raw CIA tick counts of the 2026-11-13 benchmark in data/ultimate/bench/results/*.json, decoded with the
//    formulas of scripts/turbo-bench.mjs (re-implemented here);
//  - the exported constants of src/testing/leaderboardServer.ts and the assembled fixture uci-leaderboard.asm.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const facts = JSON.parse(read("test/fixtures/knowledge/ultimate-a/firmware-facts-8094c166.json"));
const facts315a = JSON.parse(read("test/fixtures/knowledge/ultimate-a/firmware-facts-v3.15a.json"));
const hardware = read("data/ultimate/hardware.md");
const leds = read("data/ultimate/leds.md");
const summary = read("data/ultimate/bench/results/summary.md");
const testserver = read("data/ultimate/testserver.md");

const cells = (line) => line.replace(/<!--.*?-->/g, "").trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
/** Rows of the first Markdown table after `from` whose header starts with `firstHeader`, as objects keyed by header. */
function table(text, firstHeader, from = 0) {
  const lines = text.slice(from).split("\n");
  const want = firstHeader ? `| ${firstHeader} |` : "| |";
  const start = lines.findIndex((l) => l.startsWith(want));
  assert.ok(start >= 0, `table "${firstHeader}" not found`);
  const head = cells(lines[start]);
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("|"); i++) {
    const c = cells(lines[i]);
    rows.push(Object.fromEntries(head.map((h, j) => [h, c[j]])));
  }
  return rows;
}
const num = (s) => Number(String(s).replace(/[,\s]/g, ""));
const section = (text, heading) => { const i = text.indexOf(heading); assert.ok(i >= 0, `section ${heading} not found`); return i; };

// ---------------------------------------------------------------------------------------------------- CPU speed

knowledgeTest(["ULT-024", "ULT-051", "ULT-009"], "CPU Speed lists per model equal the pinned firmware lists", () => {
  for (const f of [facts, facts315a]) {
    assert.equal(f.cpuSpeeds.u64.values.length, 16);
    assert.equal(f.cpuSpeeds.u64ii.values.length, 16);
  }
  assert.deepEqual(facts.cpuSpeeds.u64.values, facts315a.cpuSpeeds.u64.values);
  assert.deepEqual(facts.cpuSpeeds.u64ii.values, facts315a.cpuSpeeds.u64ii.values);
  // Item table: the values with their leading spaces, in source order.
  const row = table(hardware, "Item").find((r) => r.Item === "`CPU Speed`");
  assert.ok(row, "CPU Speed row");
  const m = /^U64 \/ Elite MK1: (.*?); Elite II \/ C64U: (.*?) \(/.exec(row["Accepted values"]);
  assert.ok(m, "CPU Speed row format");
  const values = (s) => [...s.matchAll(/`([^`]*)`/g)].map((x) => x[1]);
  assert.deepEqual(values(m[1]), facts.cpuSpeeds.u64.values, "U64 / Elite MK1 list");
  assert.deepEqual(values(m[2]), facts.cpuSpeeds.u64ii.values, "Elite II / C64U list");
  // Speed index table.
  const idx = table(hardware, "Index");
  const mhz = (label) => { const r = idx.find((x) => x.Index === label); assert.ok(r, label); return Array.from({ length: 16 }, (_, i) => r[String(i)]); };
  assert.deepEqual(mhz("U64 / Elite MK1"), facts.cpuSpeeds.u64.values.map((v) => v.trim()));
  assert.deepEqual(mhz("Elite II / C64U"), facts.cpuSpeeds.u64ii.values.map((v) => v.trim()));
  // Pitfall: only indexes 0-3 agree between the models.
  const same = facts.cpuSpeeds.u64.values.map((v, i) => v === facts.cpuSpeeds.u64ii.values[i]);
  assert.equal(same.indexOf(false), 4);
  assert.match(hardware, /Only speed indexes 0-3 mean the same MHz on every model/);
  // Models table: top entry per model.
  const models = table(hardware, "", section(hardware, "## Models")).find((r) => r[""] === "`CPU Speed` top entry");
  assert.equal(models["U64 / U64 Elite (MK1)"], `${facts.cpuSpeeds.u64.values[15]} MHz`);
  assert.equal(models["U64 Elite II"], `${facts.cpuSpeeds.u64ii.values[15]} MHz`);
  // The benchmark firmware table (header field mUsed) is the same list: the programs read it from SPEED_TABLE.
  for (const [file, list] of [["ultimate-64-2026-11-13.json", facts.cpuSpeeds.u64.values], ["c64u-2026-11-13.json", facts.cpuSpeeds.u64ii.values]]) {
    const raw = JSON.parse(read(`data/ultimate/bench/results/${file}`));
    assert.deepEqual(raw.runs["cpu-regs-all"].header.mUsed, list.map(Number), file);
  }
});

knowledgeTest(["ULT-023", "ULT-028", "ULT-029", "ULT-030", "ULT-031", "ULT-034"], "Turbo Control values and the turbo-enable values written by setCpuSpeed", () => {
  const n = 4; // the item allows indexes 0-3 (u64_config.cc:390, max 3)
  const labels = facts.turboControl.values.slice(0, n);
  assert.deepEqual(labels, facts315a.turboControl.values.slice(0, n));
  const row = table(hardware, "Item").find((r) => r.Item === "`Turbo Control`");
  const listed = [...row["Accepted values"].matchAll(/`([^`]*)`/g)].map((x) => x[1]).filter((v) => v !== "C64U Turbo Registers");
  assert.deepEqual(listed, labels);
  assert.equal(row.Default, "`Off`");
  const modes = table(hardware, "Turbo Control");
  assert.equal(modes.length, n);
  modes.forEach((r, i) => {
    assert.ok(r["Turbo Control"].startsWith(`\`${labels[i]}\``), `row ${i} is ${labels[i]}`);
    const value = /\$([0-9A-F]{2})/.exec(r[Object.keys(r)[1]]);
    assert.equal(parseInt(value[1], 16), facts.turboRegValues.values[i], `${labels[i]} turbo enable value`);
  });
  assert.match(modes[0][Object.keys(modes[0])[1]], /speed `\$80`/);
  // SuperCPU detect adds $02: the sum must not collide with another mode's value.
  for (const v of facts.turboRegValues.values.slice(1, n)) assert.equal(v & 0x02, 0);
});

// ---------------------------------------------------------------------------------------------------- System Mode

knowledgeTest(["ULT-012", "ULT-013", "ULT-014", "ULT-015", "ULT-016", "ULT-017", "ULT-018"], "System Mode table: cycles per line, lines per frame, field rate and encoding follow the colour-timing flags", () => {
  const sm = facts.systemMode;
  assert.deepEqual(sm.values, facts315a.systemMode.values);
  assert.match(hardware, new RegExp(`\\(store \`U64 Specific Settings\`, default \`${sm.values[sm.defaultIndex]}\``));
  const rows = table(hardware, "Value");
  assert.deepEqual(rows.map((r) => r.Value.replaceAll("`", "")), sm.values, "values in source order");
  const vicLines = { 63: 312, 65: 263 }; // 6569 and 6567R8 (VIC-AUG 3.3)
  rows.forEach((r, i) => {
    const entry = facts.colorTimings.entries[facts.colorTimings.order[i]];
    const flags = new Set(entry.flags);
    const cycles = flags.has("VIDEO_FMT_CYCLES_65") ? 65 : 63;
    assert.equal(Number(r["Cycles per line"]), cycles, `${sm.values[i]} cycles`);
    assert.equal(Number(r["Lines per frame (measured)"]), vicLines[cycles], `${sm.values[i]} lines`);
    assert.equal(r["Field rate"], flags.has("VIDEO_FMT_60_HZ") ? "60 Hz" : "50 Hz", `${sm.values[i]} field rate`);
    assert.ok(r["Colour encoding"].startsWith(flags.has("VIDEO_FMT_NTSC_ENCODING") ? "NTSC" : "PAL"), `${sm.values[i]} encoding`);
    const carrier = /(\d+)\.(\d) carrier cycles per line/.exec(r["Colour encoding"]);
    const fixed = /_(\d+)_(\d)$/.exec(facts.colorTimings.order[i]);
    if (sm.values[i].endsWith("/L")) assert.deepEqual([carrier[1], carrier[2]], [fixed[1], fixed[2]], `${sm.values[i]} carrier ratio`);
    if (/free/.test(facts.colorTimings.order[i])) assert.match(r["Colour encoding"], /free-running/);
  });
  // The measured PAL frame (bench) is 63 x 312 cycles; the NTSC frame the bench expects is 65 x 263.
  assert.equal(63 * 312, 19656);
  assert.equal(65 * 263, 17095);
  assert.match(hardware, /Cycles and lines per frame were measured in all five modes \(U64, C64U; the carrier was not observed\)/);
});

// ---------------------------------------------------------------------------------------------------- benchmark

const PHI2_MHZ = 0.985248;
const Q = 13575; // CPU cycles of one outer pass (bench README, Formulas)
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
function decode(raw) {
  const run = raw.runs["cpu-regs-all"];
  const ft = median(run.header.frameTicks);
  const pts = new Map();
  for (const p of run.points) {
    const n = 29 * p.mhz;
    const mult = median(p.ticks.map((t) => (n * Q) / t));
    pts.set(`${p.idx}|${p.cond}|${p.load}`, { mult, cycles: Math.round(mult * ft), perLine: (mult * ft) / 312 });
  }
  return { ft, pts, get: (idx, cond, load = "RAM lda") => { const v = pts.get(`${idx}|${cond}|${load}`); assert.ok(v, `${idx} ${cond} ${load}`); return v; } };
}

knowledgeTest(["ULT-157", "ULT-158", "ULT-161", "ULT-053", "ULT-055"], "bench summary tables and hardware.md timing figures follow from the raw CIA tick counts", () => {
  for (const [file, heading] of [["ultimate-64-2026-11-13.json", "## Ultimate 64, 2026-11-13"], ["c64u-2026-11-13.json", "## C64U, 2026-11-13"]]) {
    const raw = JSON.parse(read(`data/ultimate/bench/results/${file}`));
    const d = decode(raw);
    assert.equal(d.ft, 19657, `${file}: frame ticks`);
    assert.match(summary, /records read 19657 ticks/);
    const rows = table(summary, "idx", section(summary, heading));
    assert.equal(rows.length, 16);
    for (const r of rows) {
      const i = Number(r.idx);
      const blank = d.get(i, "screen blank"), on = d.get(i, "screen on");
      const at = (cond, load) => d.get(i, cond, load).mult * PHI2_MHZ;
      assert.equal(r["blank RAM multiple of PHI2"], String(Number(blank.mult.toFixed(4))), `${file} idx ${i} multiple`);
      assert.equal(r["blank RAM MHz"], (blank.mult * PHI2_MHZ).toFixed(2), `${file} idx ${i} blank MHz`);
      assert.equal(r["on RAM MHz"], (on.mult * PHI2_MHZ).toFixed(2), `${file} idx ${i} on MHz`);
      assert.equal(r["blank $D020 MHz"], at("screen blank", "VIC sta $D020").toFixed(2));
      assert.equal(r["blank $D012 MHz"], at("screen blank", "VIC lda $D012").toFixed(2));
      assert.equal(r["blank CIA MHz"], at("screen blank", "CIA lda $DC05").toFixed(2));
      assert.equal(num(r["cycles/frame blank"]), blank.cycles, `${file} idx ${i} cycles blank`);
      assert.equal(num(r.on), on.cycles, `${file} idx ${i} cycles on`);
      assert.equal(num(r["on+sprites"]), d.get(i, "on+8 sprites").cycles);
      assert.equal(num(r["blank+sprites"]), d.get(i, "blank+8 sprites").cycles);
      assert.equal(r["cycles/line on"], on.perLine.toFixed(2), `${file} idx ${i} cycles/line`);
    }
  }
  // hardware.md, Turbo timing: top entries one cycle per phi2 short of nominal, cycles per frame and line.
  const u64 = decode(JSON.parse(read("data/ultimate/bench/results/ultimate-64-2026-11-13.json")));
  const c64u = decode(JSON.parse(read("data/ultimate/bench/results/c64u-2026-11-13.json")));
  const whole = (x) => Math.round(x.mult);
  assert.deepEqual([whole(u64.get(14, "screen blank")), whole(u64.get(15, "screen blank"))], [39, 47]);
  assert.deepEqual([whole(c64u.get(14, "screen blank")), whole(c64u.get(15, "screen blank"))], [47, 63]);
  assert.match(hardware, /39 and 47 cycles per phi2 at 40 and 48 MHz on the U64, 47 and 63 at 48 and 64 MHz on the C64U \(2,961 and 3,969 cycles per PAL line/);
  assert.deepEqual([47 * 63, 63 * 63], [2961, 3969]);
  const fmt = (v) => v.toLocaleString("en-US");
  const quoted = `screen blanked ${fmt(u64.get(15, "screen blank").cycles)} / ${fmt(c64u.get(15, "screen blank").cycles)}; screen on ${fmt(u64.get(15, "screen on").cycles)} / ${fmt(c64u.get(15, "screen on").cycles)}; screen on plus 8 double-height sprites ${fmt(u64.get(15, "on+8 sprites").cycles)} / ${fmt(c64u.get(15, "on+8 sprites").cycles)}. At 1 MHz: ${fmt(u64.get(0, "screen blank").cycles)} / ${fmt(u64.get(0, "screen on").cycles)} / ${fmt(u64.get(0, "on+8 sprites").cycles)}`;
  assert.ok(hardware.includes(quoted), `hardware.md must quote: ${quoted}`);
  const loss = (a, b) => (100 * (a - b)) / a;
  assert.equal(loss(u64.get(0, "screen blank").cycles, u64.get(0, "screen on").cycles).toFixed(1), "5.5");
  assert.equal(loss(u64.get(0, "screen blank").cycles, u64.get(0, "blank+8 sprites").cycles).toFixed(1), "4.1");
  // ULT-055 ranges over all 16 indexes of both bench files: badlines and sprites on a blanked screen as a share of the
  // blanked figure; sprites with the screen on (on top of the badlines) as a share of the screen-on figure and of the
  // blanked figure. Each range is rounded to one decimal and must appear in hardware.md and summary.md.
  const ranges = { bad: [], spritesBlank: [], spritesOn: [], spritesOnOfBlank: [] };
  for (const d of [u64, c64u]) {
    for (let i = 0; i < 16; i++) {
      const blank = d.get(i, "screen blank").cycles, on = d.get(i, "screen on").cycles;
      const onSprites = d.get(i, "on+8 sprites").cycles, blankSprites = d.get(i, "blank+8 sprites").cycles;
      ranges.bad.push(loss(blank, on));
      ranges.spritesBlank.push(loss(blank, blankSprites));
      ranges.spritesOn.push(loss(on, onSprites));
      ranges.spritesOnOfBlank.push((100 * (on - onSprites)) / blank);
    }
  }
  const span = (xs) => `${Math.min(...xs).toFixed(1)} to ${Math.max(...xs).toFixed(1)}`;
  assert.deepEqual(Object.fromEntries(Object.entries(ranges).map(([k, xs]) => [k, span(xs)])),
    { bad: "5.4 to 5.5", spritesBlank: "4.0 to 4.1", spritesOn: "4.2 to 4.4", spritesOnOfBlank: "4.0 to 4.1" });
  assert.ok(hardware.includes(`Badlines cost ${span(ranges.bad)} % of the blanked-screen figure at every speed. 8 double-height sprites cost ${span(ranges.spritesBlank)} % of it on a blanked screen; with the screen on they cost, on top of the badlines, ${span(ranges.spritesOn)} % of the screen-on figure (${span(ranges.spritesOnOfBlank)} % of the blanked-screen figure).`), "hardware.md ULT-055 ranges");
  const flat = summary.replace(/\s+/g, " ");
  assert.ok(flat.includes(`(${span(ranges.bad)} percent of the blanked figure at every index)`), "summary.md badline range");
  assert.ok(flat.includes(`(${span(ranges.spritesBlank)} percent of the blanked figure; with the screen on, on top of the badlines, ${span(ranges.spritesOn)} percent of the screen-on figure)`), "summary.md sprite ranges");
});

knowledgeTest(["ULT-202", "ULT-164"], "run_prg 1 MHz window figures equal the raw turbo-window attempts", () => {
  const w = (file) => {
    const pts = JSON.parse(read(`data/ultimate/bench/results/${file}`)).runs.window.points;
    const k = pts.findIndex((p) => p.fast);
    assert.ok(k > 0, `${file}: a fast attempt after a slow one`);
    // Switch time after the write (bench README, ULT-178): (probe_ticks x M - P) / (M - 1) ticks, M the measured multiple
    // at the requested index 15 with the screen on (turbo-window.asm does not blank it), P the 1 MHz probe before.
    const raw = JSON.parse(read(`data/ultimate/bench/results/${file}`));
    const M = decode(raw).get(15, "screen on").mult; // index 15: TARGET_IDX=15 of the window run (scripts/turbo-bench.mjs)
    const switchMs = (pts[k].probeTicks * M - pts[k - 1].probeTicks) / (M - 1) / (PHI2_MHZ * 1000);
    return { fast: pts[k].sinceStartMs, slow: pts[k - 1].sinceStartMs, attempt: pts[k].attempt, switchMs, probe: pts[k].probeTicks };
  };
  // U64 only. The C64U window statement (ULT-060b, ULT-164b) comes from build 31687dbd, for which no raw results JSON is
  // committed (c64u-2026-11-13.json is build 3811a3e2); the HIL case turbo-bench checks it against the device (ledger).
  const u64 = w("ultimate-64-2026-11-13.json");
  for (const text of [hardware, summary]) assert.ok(text.includes(`about ${Math.round(u64.switchMs)} ms (U64)`), `switch ${u64.switchMs} ms`);
  assert.ok(summary.includes(`${u64.probe.toLocaleString("en-US")} ticks against about`), "probe length");
  const s = (ms) => (ms / 1000).toFixed(3);
  for (const text of [hardware, summary]) {
    assert.ok(text.includes(`${s(u64.slow)} s after program start (U64)`) || text.includes(`${s(u64.slow)} s`), "previous slow attempt");
    assert.ok(text.includes(`${s(u64.fast)} s`), "fast attempt time");
  }
  // The U64 line gives the end of the fast probe to 10 ms (it moves with the switch delay; ULT-164, turbo-bench case).
  assert.ok(summary.includes(`first attempt that ran faster than 1 MHz: ${u64.attempt}, its probe ended ${(u64.fast / 1000).toFixed(2)} s after program start (the request was written at ${Math.round(u64.slow)} ms)`));
});

knowledgeTest(["ULT-171", "ULT-175", "ULT-176", "ULT-177"], "bench README constants: loop pass, frame length and an example multiple", () => {
  const readme = read("data/ultimate/bench/README.md");
  assert.equal(256 * (48 + 2 + 3) - 1 + 5 + 3, Q);
  assert.match(read("scripts/turbo-bench.mjs"), new RegExp(`const Q = ${Q};`), "decoder uses the same pass length");
  assert.match(readme, new RegExp(`\`${Q}\` is the number of CPU cycles`));
  assert.match(readme, /They must read 19656 \(PAL, 63 x 312\) or 17095 \(NTSC, 65 x 263\)/);
  const raw = JSON.parse(read("data/ultimate/bench/results/ultimate-64-2026-11-13.json"));
  assert.equal(median(raw.runs["cpu-regs-all"].header.frameTicks), 63 * 312 + 1, "frame reads nominal + 1");
  const top = decode(raw).get(15, "screen blank").mult.toFixed(2);
  assert.ok(readme.includes(`for example ${top} for the 48 MHz setting`), `example multiple ${top}`);
});

// ---------------------------------------------------------------------------------------------------- LEDs

knowledgeTest(["ULT-102", "ULT-103", "ULT-106", "ULT-115", "ULT-117"], "LED address tables: LED n at window + 3n, windows end at the last LED", () => {
  const group = table(leds, "Group");
  const win = (name) => group.find((g) => g.Group === name);
  for (const [name, heading] of [["Keyboard", "## Keyboard: LED to key"], ["Case light", "## Case light: LED to position"]]) {
    const g = win(name);
    const [, lo, hi] = /`\$([0-9A-F]{4})-\$([0-9A-F]{4})`/.exec(g.Window);
    const count = Number(/^(\d+) \(0-(\d+)\)/.exec(g.LEDs)[1]);
    assert.equal(parseInt(hi, 16), parseInt(lo, 16) + 3 * count - 1, `${name}: window end`);
    // Every "n `$xxxx`" pair in the section's table.
    const from = section(leds, heading);
    const to = leds.indexOf("\n## ", from + 5);
    const body = leds.slice(from, to);
    const pairs = name === "Keyboard"
      ? [...body.matchAll(/^\| (\d+) \| `\$([0-9A-F]{4})` \|/gm)].map((m) => [Number(m[1]), parseInt(m[2], 16)])
      : [...body.matchAll(/(\d+) `\$([0-9A-F]{4})`/g)].map((m) => [Number(m[1]), parseInt(m[2], 16)]);
    assert.equal(new Set(pairs.map((p) => p[0])).size, count, `${name}: every LED listed once`);
    for (const [n, addr] of pairs) assert.equal(addr, parseInt(lo, 16) + 3 * n, `${name} LED ${n}`);
  }
  // The example writes LED 34 (`A`) at $D366-$D368.
  assert.equal(0xd300 + 3 * 34, 0xd366);
  assert.match(leds, /Light the `A` key \(LED 34\)/);
});

// ---------------------------------------------------------------------------------------------------- test server

knowledgeTest(["ULT-150", "ULT-151", "ULT-152", "ULT-153", "ULT-155"], "testserver.md limits and fixture addresses equal the server constants and the assembled fixture", async () => {
  const server = await import("../../src/testing/leaderboardServer.js");
  const m = /at most (\d+) scores, (\d+) paired players, (\d+) connections, (\d+)-byte lines\), closes a connection after (\d+) s without data or when its unread replies exceed (\d+) KiB/.exec(testserver);
  assert.ok(m, "limits sentence");
  assert.deepEqual(m.slice(1).map(Number), [server.MAX_SCORES, server.MAX_PAIRED_PLAYERS, server.MAX_CONNECTIONS, server.MAX_LINE_BYTES, server.DEFAULT_IDLE_TIMEOUT_MS / 1000, server.DEFAULT_MAX_WRITE_BUFFER / 1024]);
  assert.match(testserver, new RegExp(`k = min\\(n, ${server.TOP_LIMIT}, stored scores\\)`));
  assert.match(testserver, new RegExp(`At most ${server.MAX_LOG_ENTRIES} entries`));
  assert.match(testserver, /scores are decimal, 0 to 4294967295/);
  const state = server.newLeaderboardState();
  assert.equal(server.handleLeaderboardRequest(state, "SCORE A 4294967295"), "OK 1 1");
  assert.equal(server.handleLeaderboardRequest(state, "SCORE A 4294967296"), "ERR BAD ARGUMENT");
  assert.equal(server.handleLeaderboardRequest(state, "SCORE ABCDEFGHIJKLMNOPQ 1"), "ERR BAD ARGUMENT", "names are 1 to 16 characters");
  assert.equal(server.handleLeaderboardRequest(state, "HELLO"), "ERR UNKNOWN");
  const { assemblyToPrgDetailed } = await import("../../src/tools/translation/assembler.js");
  const file = path.join(root, "test/fixtures/gd2/ultimate/uci-leaderboard.asm");
  const symbols = Object.fromEntries(assemblyToPrgDetailed(fs.readFileSync(file, "utf8"), { fileName: file }).symbols);
  for (const r of table(testserver, "Label")) {
    const labels = [...r.Label.matchAll(/`(\w+)`/g)].map((x) => x[1]);
    const addrs = [...r.Address.matchAll(/`\$([0-9A-F]{4})`/g)].map((x) => parseInt(x[1], 16));
    assert.equal(labels.length, addrs.length, r.Label);
    labels.forEach((l, i) => assert.equal(symbols[l], addrs[i], `${l} address`));
  }
});
