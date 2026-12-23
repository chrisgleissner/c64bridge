// data/sound/sid-spec.md and data/sound/sid-programming-best-practices.md against facts of VICE 3.10 reSID
// (test/fixtures/knowledge/sound/resid-vice-3.10.json) and formulas. Each check function returns the problems it finds,
// so that the tests can also show that a wrong document text is reported.
import test from "#test/runner";
import assert from "#test/assert";
import { basicToPrg } from "../../src/tools/translation/basicTokenizer.js";
import fs from "node:fs";
import { listedOperationNames } from "../helpers/listingLines.mjs";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { VICE_SRC, extractResid, read, readFixture, tableAfter } from "./soundOracles.mjs";

const spec = read("data/sound/sid-spec.md");
const practice = read("data/sound/sid-programming-best-practices.md");
const resid = readFixture("resid-vice-3.10.json");
const hexOf = (s) => parseInt(/\$([0-9A-Fa-f]+)/.exec(s)[1], 16);
const PAL = 985248, NTSC = 1022727;
const FN = 16777216;

/** Pal and NTSC clocks from the crystal frequencies of libsidplayfp (exact, not rounded). */
const exactClock = (c) => (c.colorBurst * 4) / c.divider;

test("the reSID fixture equals a fresh extraction when the VICE source is installed", { skip: !fs.existsSync(path.join(VICE_SRC, "src/resid/sid.cc")) && "VICE source not installed" }, () => {
  const fresh = extractResid();
  for (const [key, value] of Object.entries(fresh)) assert.deepEqual(resid[key], value, key);
});

// ---- register map ----
const VOICE_ROWS = { "Frequency LO": 0, "Frequency HI": 1, "Pulse Width LO": 2, "Pulse Width HI": 3, Control: 4, AD: 5, SR: 6 };
export function checkVoiceRegisters(markdown, layout) {
  const problems = [];
  const rows = tableAfter(markdown, /^\*\*Per Voice/);
  for (const [name, index] of Object.entries(VOICE_ROWS)) {
    const row = rows.find((r) => r[0] === name);
    if (!row) { problems.push(`${name}: row missing`); continue; }
    for (let voice = 0; voice < 3; voice += 1) {
      const expected = 0xd400 + 7 * voice + layout.voiceRegisterOffsets[index];
      if (hexOf(row[1 + voice]) !== expected) problems.push(`${name} voice ${voice + 1}: ${row[1 + voice]}, expected $${expected.toString(16).toUpperCase()}`);
    }
  }
  if (!/voice N starts at \$D400 \+ 7 × \(N − 1\)/.test(markdown)) problems.push("voice stride sentence missing");
  return problems;
}

export function checkGlobalRegisters(markdown, layout) {
  const problems = [];
  const rows = tableAfter(markdown, /^\*\*Global/);
  const first = 0xd415;
  const by = (name) => rows.find((r) => r[0] === name);
  const expect = [["Cutoff LO", 0], ["Res/Routing", 2], ["Mode/Volume", 3]];
  for (const [name, i] of expect) {
    const row = by(name);
    if (!row || hexOf(row[1]) !== first + i) problems.push(`${name}: wrong address ${row?.[1]}`);
  }
  if (layout.globalRegisterExpressions[0] !== "filter.fc & 0x007" || layout.globalRegisterExpressions[1] !== "filter.fc >> 3") problems.push("fixture: cutoff split changed");
  const cutLo = by("Cutoff LO")?.[2] ?? "", cutHi = by("Cutoff HI");
  if (!/Bits 0-2/.test(cutLo)) problems.push("Cutoff LO must say bits 0-2");
  if (!cutHi || hexOf(cutHi[1]) !== first + 1 || !/High 8 bits/.test(cutHi[2])) problems.push("Cutoff HI row");
  if (!/7\.\.4 = resonance \(0–15\); 3\.\.0 = route Ext,V3,V2,V1/.test(by("Res/Routing")?.[2] ?? "")) problems.push("Res/Routing bits");
  if (!/0\.\.3 = master vol \(0–15\); 4\.\.6 = LP\/BP\/HP; 7 = CH3 off/.test(by("Mode/Volume")?.[2] ?? "")) problems.push("Mode/Volume bits");
  const rb = by("Read-backs");
  const names = ["POTX", "POTY", "OSC3", "ENV3"];
  layout.readbackOffsets.forEach((offset, i) => {
    const expected = `${names[i]} ($D4${offset.toString(16).toUpperCase()})`;
    if (!rb?.[2].includes(expected)) problems.push(`read-back ${expected} missing`);
  });
  return problems;
}

knowledgeTest(["SID-010", "SID-011", "SID-012", "SID-013", "SID-014", "SID-015", "SID-016"], "the per-voice register table matches the reSID register layout", () => {
  assert.deepEqual(checkVoiceRegisters(spec, resid), []);
  const rows = tableAfter(spec, /^\*\*Per Voice/);
  assert.match(rows.find((r) => r[0] === "Pulse Width HI")[4], /Bits 0-3 = high 4 bits.*bits 4-7 are ignored/);
  assert.match(rows.find((r) => r[0] === "Control")[4], /7\.\.0 = NOISE PULSE SAW TRI TEST RING SYNC GATE/);
  assert.match(rows.find((r) => r[0] === "AD")[4], /Attack \(bits 7-4\) \/ Decay \(bits 3-0\)/);
  assert.match(rows.find((r) => r[0] === "SR")[4], /Sustain \(bits 7-4\) \/ Release \(bits 3-0\)/);
  assert.equal(resid.pulseWidthHighMask, "0xf00", "reSID keeps only 4 bits of the pulse width high byte");
});

knowledgeTest(["SID-010"], "wrong register addresses and the old 'upper 4 bits' wording are reported", () => {
  assert.ok(checkVoiceRegisters(spec.replace("| $D407 | $D40E |", "| $D406 | $D40E |"), resid).length > 0);
  assert.ok(checkVoiceRegisters(spec.replace("| Frequency HI | $D401 | $D408 | $D40F |", "| Frequency HI | $D401 | $D408 | $D410 |"), resid).length > 0);
  assert.ok(/ignored/.test(spec) && !/Upper 4 bits used/.test(spec), "the historical wording 'Upper 4 bits used' is gone");
});

knowledgeTest(["SID-020", "SID-021", "SID-022", "SID-023"], "the global register table matches the reSID layout and read-back offsets", () => {
  assert.deepEqual(checkGlobalRegisters(spec, resid), []);
});

knowledgeTest(["SID-020", "SID-023"], "a wrong global address or read-back is reported", () => {
  assert.ok(checkGlobalRegisters(spec.replace("| Cutoff HI | $D416 |", "| Cutoff HI | $D417 |"), resid).length > 0);
  assert.ok(checkGlobalRegisters(spec.replace("OSC3 ($D41B), ENV3 ($D41C)", "OSC3 ($D41C), ENV3 ($D41B)"), resid).length > 0);
});

knowledgeTest(["SID-025"], "the data bus decay values stated for reSID equal the model constants", () => {
  assert.match(spec, /about 7,400 cycles on a 6581 and about 660,000 cycles on an 8580/);
  assert.ok(Math.abs(7400 - resid.databusTtl.mos6581) / resid.databusTtl.mos6581 < 0.01);
  assert.ok(Math.abs(660000 - resid.databusTtl.mos8580) / resid.databusTtl.mos8580 < 0.01);
  assert.ok(!(Math.abs(70000 - resid.databusTtl.mos6581) / resid.databusTtl.mos6581 < 0.01), "a wrong value would be detected");
});

knowledgeTest(["SID-056"], "the sync and ring source voices follow the reSID chain", () => {
  // voice[a] takes voice[b] as source.
  const source = Object.fromEntries(resid.syncChain.map(([a, b]) => [a + 1, b + 1]));
  assert.deepEqual(source, { 1: 3, 2: 1, 3: 2 });
  assert.match(spec, new RegExp(`The source is voice ${source[1]} for voice 1, voice ${source[2]} for voice 2, and voice ${source[3]} for voice 3`));
});

// ---- clocks and frequencies ----
knowledgeTest(["SID-031", "SID-032", "SID-034"], "the clock values and the exact formulas follow from the crystal frequencies", () => {
  const pal = exactClock(resid.libsidplayfpClocks.pal), ntsc = exactClock(resid.libsidplayfpClocks.ntsc);
  assert.ok(Math.abs(pal - 17734475 / 18) < 1e-6, "PAL crystal 17734475 Hz / 18");
  assert.ok(Math.abs(ntsc - 14318182 / 14) < 0.05, "NTSC crystal 14318182 Hz / 14");
  assert.match(spec, /PAL = 985 248 Hz/);
  assert.match(spec, /NTSC = 1 022 727 Hz/);
  assert.ok(Math.abs(PAL - pal) < 1 && Math.abs(NTSC - ntsc) < 1, "the stated clocks differ from the exact value by less than 1 Hz");
  assert.match(spec, /PAL:  x = f \* \(18 \* 2\^24\) \/ 17734475/);
  assert.match(spec, /NTSC: x = f \* \(14 \* 2\^24\) \/ 14318182/);
  assert.match(spec, /17734475 \/ 18 = 985 248\.6 Hz and 14318182 \/ 14 = 1 022 727\.3 Hz/);
  // a wrong clock would be rejected
  assert.ok(!(Math.abs(1022730 - ntsc) < 1), "1022730 is not the NTSC clock within 1 Hz");
});

knowledgeTest(["SID-033"], "the note on rounded clocks matches VICE", () => {
  assert.equal(resid.viceClocks.pal, 985248);
  assert.equal(resid.viceClocks.ntsc, 1022730);
  assert.match(spec, /VICE uses 985 248 and 1 022 730/);
  assert.match(spec, /Mapping the C64 uses 985 250 and 1 022 730/);
});

/** Problems of one row of the note frequency table, with hz taken from equal temperament at A4 = 440 Hz. */
export function checkNoteRows(rows) {
  const semitone = { C4: -9, D4: -7, E4: -5, F4: -4, G4: -2, A4: 0, B4: 2, C5: 3 };
  const problems = [];
  for (const row of rows) {
    const note = /^([A-G]\d)/.exec(row[0])[1];
    const hz = Number(row[1]);
    const equal = 440 * 2 ** (semitone[note] / 12);
    if (Math.abs(hz - equal) > 0.01) problems.push(`${note}: ${hz} Hz, equal temperament gives ${equal.toFixed(2)}`);
    for (const [col, clock] of [[2, PAL], [3, NTSC]]) {
      const m = /^0x([0-9A-F]+) \((\d+)\)$/.exec(row[col]);
      const expected = Math.round((equal * FN) / clock);
      if (!m || parseInt(m[1], 16) !== expected || Number(m[2]) !== expected) problems.push(`${note}: ${row[col]}, expected ${expected} (0x${expected.toString(16).toUpperCase()})`);
    }
  }
  if (rows.length !== 8) problems.push(`${rows.length} rows, expected 8`);
  return problems;
}

knowledgeTest(["SID-035", "SID-030", "SID-031", "SID-032"], "every row of the frequency table equals round(f x 2^24 / clock) on PAL and NTSC", () => {
  assert.deepEqual(checkNoteRows(tableAfter(spec, /^## Frequency Table/)), []);
});

knowledgeTest(["SID-035"], "a wrong register value or Hz in the frequency table is reported", () => {
  const rows = tableAfter(spec, /^## Frequency Table/).map((r) => [...r]);
  rows[0][2] = "0x1168 (4456)";
  assert.ok(checkNoteRows(rows).some((p) => p.startsWith("C4")));
  const rows2 = tableAfter(spec, /^## Frequency Table/).map((r) => [...r]);
  rows2[5][1] = "441.00";
  assert.ok(checkNoteRows(rows2).length > 0);
});

knowledgeTest(["SID-030"], "the formula in the document is Fout = FREQ x clock / 2^24", () => {
  assert.match(spec, /FREQ = round\( note_hz \* 2\^24 \/ φ2 \)/);
  assert.match(spec, /Fout = FREQ × φ2 \/ 2\^24 Hz/);
  assert.match(spec, /FREQ16 = round\( \(note_hz \* 16777216\) \/ 985248 \)/);
  assert.equal(FN, 2 ** 24);
  // A4 on PAL: Fout of 7493 is 440.0 Hz within 0.1 Hz
  assert.ok(Math.abs((7493 * PAL) / FN - 440) < 0.1);
});

// ---- envelope ----
const parseTime = (s) => (/ms$/.test(s) ? Number(s.replace(/ ms$/, "")) : Number(s.replace(/ s$/, "")) * 1000);
export function checkAdsrTable(rows, periods) {
  const problems = [];
  if (rows.length !== 16) problems.push(`${rows.length} rows`);
  rows.forEach((row, n) => {
    const attack = parseTime(row[1]), decay = parseTime(row[2]);
    const attackModel = (periods[n] * 256) / 1000; // ms at 1 MHz, as in the reSID comments
    if (Number(row[0]) !== n) problems.push(`row ${n}: value ${row[0]}`);
    if (Math.abs(attack - attackModel) / attackModel > 0.05) problems.push(`attack ${n}: ${row[1]}, model ${attackModel.toFixed(1)} ms`);
    if (Math.abs(decay - 3 * attackModel) / (3 * attackModel) > 0.05) problems.push(`decay ${n}: ${row[2]}, model ${(3 * attackModel).toFixed(1)} ms`);
  });
  return problems;
}

knowledgeTest(["SID-070", "SID-071"], "the ADSR time table matches the reSID rate counter periods", () => {
  assert.equal(resid.ratePeriods.length, 16);
  assert.deepEqual(checkAdsrTable(tableAfter(spec, /^## Envelope/), resid.ratePeriods), []);
});

knowledgeTest(["SID-070"], "a wrong attack or decay time is reported", () => {
  const rows = tableAfter(spec, /^## Envelope/).map((r) => [...r]);
  rows[9][1] = "25 ms";
  assert.ok(checkAdsrTable(rows, resid.ratePeriods).some((p) => p.startsWith("attack 9")));
  const rows2 = tableAfter(spec, /^## Envelope/).map((r) => [...r]);
  rows2[15][2] = "8 s";
  assert.ok(checkAdsrTable(rows2, resid.ratePeriods).some((p) => p.startsWith("decay 15")));
});

/**
 * Cycles until the envelope generator of reSID takes its next step, from a rate counter value and a rate period.
 * Model of the rate counter in VICE 3.10 src/resid/envelope.h (clock): while the counter differs from the period it
 * counts up, and when the counter reaches $8000 it wraps (envelope.h:179-188, "has been verified by sampling ENV3").
 */
function cyclesToStep(counter, period) {
  let cycles = 0;
  while (counter !== period) {
    if (++counter & 0x8000) { ++counter; counter &= 0x7fff; }
    cycles++;
  }
  return cycles;
}

knowledgeTest(["SID-072"], "the delay bug: a period below the counter value waits for the wrap at $8000, up to about 33 ms on PAL", () => {
  const smallest = resid.ratePeriods[0];
  // the longest wait: the counter has just passed the new, shortest period
  let worst = 0;
  for (let counter = 0; counter < 0x8000; counter++) worst = Math.max(worst, cyclesToStep(counter, smallest));
  assert.ok(worst > 32700 && worst < 32800, `worst case ${worst} cycles`);
  assert.ok(Math.abs((worst / PAL) * 1000 - 33) < 1, "about 33 ms on PAL");
  // a period at or above the counter value has no wrap: the wait is the difference
  assert.equal(cyclesToStep(100, 8 + 100), 8);
  assert.equal(cyclesToStep(5, resid.ratePeriods[15]), resid.ratePeriods[15] - 5);
  // the numbers in the document are the model's
  const claim = /up to about ([\d,]+) cycles \(about (\d+) ms\)/.exec(spec);
  assert.ok(claim, "the delay bug sentence");
  assert.ok(Math.abs(Number(claim[1].replace(/,/g, "")) - worst) < 64, `document ${claim[1]} cycles, model ${worst}`);
  assert.equal(Number(claim[2]), Math.round((worst / PAL) * 1000));
  assert.match(spec, /\$8000 and wraps/);
});

knowledgeTest(["SID-073"], "after release 0 the rate counter is too small to cause the delay bug for any attack, after release 1 it is not", () => {
  const [release0, release1] = [resid.ratePeriods[0], resid.ratePeriods[1]];
  // release 0 has rate period 8 (a step takes 9 cycles because the counter reset costs one clock); the counter never exceeds 8 when the next gate-on starts
  for (let counter = 0; counter <= release0; counter++) {
    for (const attack of resid.ratePeriods) assert.equal(cyclesToStep(counter, attack), attack - counter, `counter ${counter}, attack period ${attack}`);
  }
  // release 1 leaves a counter up to 31; with the shortest attack period it then waits for the wrap
  assert.ok(cyclesToStep(release1 - 1, resid.ratePeriods[0]) > 32000);
  assert.match(spec, /set the release value to 0 \(SR low nibble = 0, the shortest rate period\)/);
});

knowledgeTest(["SID-095", "SID-015", "SID-016"], "the ADSR example values decode as the document states", () => {
  const rows = tableAfter(spec, /^## Envelope/);
  const ad = 0x11, sr = 0xf3;
  const attack = rows[ad >> 4][1], decay = rows[ad & 15][2], release = rows[sr & 15][2];
  assert.equal(attack, "8 ms");
  assert.equal(decay, "24 ms");
  assert.equal(release, "72 ms");
  assert.match(spec, /pulse width \$0800, AD = \$11 \(attack 8 ms, decay 24 ms\) and SR = \$F3 \(sustain 15, release 72 ms\)/);
  assert.equal(sr >> 4, 15);
});

// ---- best practices ----
knowledgeTest(["SID-104", "SID-105", "SID-014"], "control register values 16, 17, 33 and 65 decode to the waveforms named in the text", () => {
  const bits = { tri: 0x10, saw: 0x20, pulse: 0x40, noise: 0x80, gate: 0x01 };
  assert.equal(17, bits.tri | bits.gate);
  assert.equal(16, bits.tri);
  assert.equal(33, bits.saw | bits.gate);
  assert.equal(65, bits.pulse | bits.gate);
  assert.match(practice, /Use value `17` \(triangle wave \+ GATE\) instead of `65` \(pulse wave \+ GATE\) or `33` \(sawtooth wave \+ GATE\)/);
  assert.ok(!/`33` \(pulse wave/.test(practice), "33 was wrongly called a pulse wave");
  assert.match(practice, /`16` \(triangle wave, no GATE\)/);
});

knowledgeTest(["SID-106", "SID-107"], "the AD and SR values 17 and 240 decode as the best practices document states", () => {
  const rows = tableAfter(spec, /^## Envelope/);
  assert.equal(17 >> 4, 1);
  assert.equal(rows[1][1], "8 ms");
  assert.equal(rows[17 & 15][2], "24 ms");
  assert.equal(240, 0xf0);
  assert.equal(240 & 15, 0);
  assert.equal(rows[0][2], "6 ms");
  assert.match(practice, /attack 1 \(8 ms\), decay 1 \(24 ms\)/);
  assert.match(practice, /`240` = \$F0 = sustain 15 \(the peak level\), release 0 \(the shortest release, 6 ms\)/);
  assert.ok(!/no release \(0\)/.test(practice), "release 0 is 6 ms, not 'no release'");
});

/** Rows of the scale table in the best practices document. */
const scaleRows = () => practice.split("\n").filter((l) => /^\d\s+\|\s+\d+\s+\|/.test(l)).map((l) => l.split("|").map((c) => c.trim()));

knowledgeTest(["SID-101", "SID-112", "SID-030", "SID-031", "SID-032"], "the scale table lists the frequencies of high bytes 30 to 60 with the low byte 0", () => {
  const rows = scaleRows();
  assert.equal(rows.length, 8);
  for (const row of rows) {
    const reg = Number(row[1]) * 256;
    assert.equal(Math.round((reg * PAL) / FN), Number(row[2]), `PAL ${row[1]}`);
    assert.equal(Math.round((reg * NTSC) / FN), Number(row[3]), `NTSC ${row[1]}`);
  }
  assert.equal(30 * 256, 7680);
  assert.equal(60 * 256, 15360);
  assert.match(practice, /register value 7680-15360, which is about 451-902 Hz on PAL \(468-936 Hz NTSC\)/);
  const wrong = rows.map((r) => [...r]);
  wrong[4][2] = "676";
  assert.notEqual(Math.round((Number(wrong[4][1]) * 256 * PAL) / FN), Number(wrong[4][2]), "a wrong Hz value differs from the formula");
});

knowledgeTest(["SID-102", "SID-103"], "the scale is a major scale that starts near A4, not at C", () => {
  const rows = scaleRows();
  const hz = rows.map((r) => (Number(r[1]) * 256 * PAL) / FN);
  const steps = hz.slice(1).map((f, i) => 12 * Math.log2(f / hz[i]));
  const major = [2, 2, 1, 2, 2, 2, 1];
  steps.forEach((s, i) => assert.ok(Math.abs(s - major[i]) < 0.2, `step ${i + 1}: ${s.toFixed(2)} semitones`));
  const cents = (a, b) => 1200 * Math.log2(a / b);
  assert.ok(Math.abs(cents(hz[0], 440)) < 50, "first note within 50 cents of A4");
  assert.ok(Math.abs(cents(hz[0], 261.63)) > 100 && Math.abs(cents(hz[0], 523.25)) > 100, "first note is not C");
  assert.match(practice, /first note is about 451 Hz on PAL, which is 42 cents above A4 \(440 Hz\) and not a C major scale/);
  assert.match(practice, /within about 0\.2 semitone/);
  // C4 of the standard table
  assert.match(practice, /C4 = \$1167 on PAL/);
  assert.equal(Math.round((261.63 * FN) / PAL), 0x1167);
});

knowledgeTest(["SID-113", "SID-035"], "the pitfalls section quotes the C4 values of the frequency table", () => {
  assert.match(practice, /C4 = 261\.63 Hz = \$1167 on PAL, \$10C4 on NTSC/);
  assert.equal(Math.round((261.63 * FN) / PAL), 0x1167);
  assert.equal(Math.round((261.63 * FN) / NTSC), 0x10c4);
});

// Arithmetic of the NTSC estimate; the measurements (SID-109..111) are checked by the HIL case basic-loop-timing.
test("the BASIC loop figures of the document are consistent with each other", () => {
  // 237-238 jiffies of 1/60 s for 3000 iterations: 1.32 ms each; NEXT without the variable: 190 jiffies, 1.06 ms
  assert.ok(Math.abs((237.5 / 60 / 3000) * 1000 - 1.32) < 0.01);
  assert.ok(Math.abs(237 / 40 - 5.9) < 0.1 && Math.abs(237 / 22 - 10.8) < 0.1);
  assert.ok(Math.abs(1 - 190 / 237.5 - 0.20) < 0.01);
  assert.ok(Math.abs((190 / 60 / 3000) * 1000 - 1.06) < 0.01);
  assert.match(practice, /takes 1\.32 ms/);
  assert.match(practice, /20 % less time/);
  // NTSC speed-up from the clock ratio and the badline share (1075 badline cycles per frame): 2.9 percent, not 3 to 4
  const speedup = (1022727 / 985248) * (1 - 1075 / 17095) / (1 - 1075 / 19656);
  assert.ok(Math.abs(speedup - 1.029) < 0.001, `speedup ${speedup}`);
  assert.match(practice, /which leaves 2\.9 percent/);
  assert.ok(!/3 to 4 percent/.test(practice));
});

knowledgeTest(["SID-117", "SID-116", "SID-118"], "the best practices document no longer shows the REST-style /tools/ calls", () => {
  assert.ok(!/localhost:8000/.test(practice) && !/\/tools\/c64_/.test(practice));
  assert.match(practice, /serves MCP at `\/mcp` only/);
  const server = read("src/mcp-server.ts");
  assert.match(server, /request\.url\?\.split\("\?"\)\[0\] !== "\/mcp"/);
  const tools = JSON.parse(read("mcp/tools.json"));
  const list = Array.isArray(tools) ? tools : tools.tools;
  const ops = (name) => listedOperationNames(list.find((t) => t.name === name));
  assert.ok(ops("c64_program").includes("upload_run_basic"));
  assert.ok(ops("c64_sound").includes("analyze"));
});

test("the melody example is a program that can be entered: numbered lines, one set of data per note, PAL pitches C4 D4 E4 F4 G4 G4", () => {
  const listing = /```basic\n(\d+ REM ALLE MEINE ENTCHEN[\s\S]*?)```/.exec(practice)[1];
  assert.ok(basicToPrg(listing).length > 100);
  const data = [...listing.matchAll(/^\d+ DATA (.*)$/gm)].flatMap((match) => match[1].split(",").map(Number));
  assert.equal(data.length, 6 * 4);
  const pitches = Array.from({ length: 6 }, (_, i) => Math.round(69 + 12 * Math.log2(((data[4 * i] + 256 * data[4 * i + 1]) * 985248) / 2 ** 24 / 440)));
  assert.deepEqual(pitches, [60, 62, 64, 65, 67, 67]);
});
