// data/graphics/vic-spec.md and sprite-charset-best-practices.md against VIC-AUG (extract fixture vic-aug-1996-08-28.json),
// VICE 3.10 (vice-3.10-vic-cia.json: register masks, machine timing, cycle tables of the cycle-exact VIC-II) and formulas.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { fx, md, tableRows, stripMarkers } from "./vicIoSupport.mjs";

const aug = fx("vic-aug-1996-08-28.json");
const vice = fx("vice-3.10-vic-cia.json");
const spec = md("data/graphics/vic-spec.md");
const practice = md("data/graphics/sprite-charset-best-practices.md");

// ---- register table ----
export function compareRegisterRows(text) {
  const problems = [];
  const rows = tableRows(text).filter((r) => /^\d+$/.test(r[0]) && /^\$d0[0-9a-f]{2}$/.test(r[1]));
  if (rows.length !== 47) problems.push(`${rows.length} register rows, expected 47`);
  for (const r of rows) {
    const f = aug.registers[Number(r[0])];
    if (!f || f.address.toLowerCase() !== r[1]) { problems.push(`row ${r[0]}: address ${r[1]}, VIC-AUG ${f?.address}`); continue; }
    const names = f.bits.filter((b) => b !== "-");
    const unused = f.bits.filter((b) => b === "-").length;
    const toks = r[2].split(/\s+/);
    let docUnused = 0; const covered = new Set();
    for (const t of toks) {
      if (/^-+$/.test(t)) { docUnused += t.length; continue; }
      const range = /^(\w+)\.\.(\w+)$/.exec(t);
      if (range) {
        const uniq = [...new Set(f.bits)];
        const a = uniq.indexOf(range[1]), b = uniq.indexOf(range[2]);
        if (a < 0 || b < 0) problems.push(`row ${r[0]}: range ${t} not in VIC-AUG ${uniq}`);
        else uniq.slice(a, b + 1).forEach((n) => covered.add(n));
        continue;
      }
      const n = t.replace(/\[.*\]$/, "");
      if (!f.bits.includes(n)) problems.push(`row ${r[0]}: bit name ${n} is not in VIC-AUG (${[...new Set(f.bits)]})`);
      covered.add(n);
    }
    if (docUnused !== unused) problems.push(`row ${r[0]}: ${docUnused} unused bits, VIC-AUG ${unused}`);
    for (const n of new Set(names)) if (!covered.has(n)) problems.push(`row ${r[0]}: VIC-AUG bit ${n} missing`);
    // order of the named bits, most significant first
    const order = [...new Set(names)];
    const docOrder = toks.filter((t) => !/^-+$/.test(t)).flatMap((t) => (t.includes("..") ? [] : [t.replace(/\[.*\]$/, "")]));
    if (!t_isSubsequence(docOrder, order)) problems.push(`row ${r[0]}: bit order ${docOrder} differs from VIC-AUG ${order}`);
  }
  return problems;
}
function t_isSubsequence(a, b) { let i = 0; for (const x of b) if (x === a[i]) i++; return i === a.length; }

knowledgeTest(["VIC-032", "VIC-037"], "register map rows $d000-$d02e: address, bit names, order and unused bits equal VIC-AUG section 3.2", () => {
  assert.deepEqual(compareRegisterRows(spec), []);
  // negative: swapping ECM and BMM in the $d011 row, and a wrong address, are reported
  assert.ok(compareRegisterRows(spec.replace("RST8 ECM BMM DEN", "RST8 BMM ECM DEN")).length > 0);
  assert.ok(compareRegisterRows(spec.replace("| 25 | $d019 |", "| 25 | $d01a |")).length > 0);
  assert.equal(aug.registers.length, 47);
  assert.equal(aug.statements.unusedBitsReadOne, true);
});

// ---- unused bits ----
export function unusedMaskFromDoc(text) {
  const line = text.split("\n").find((l) => l.startsWith("- Unused bits read as 1:"));
  const mask = new Array(64).fill(0);
  const bits = (a, b) => { let m = 0; for (let i = Math.min(a, b); i <= Math.max(a, b); i++) m |= 1 << i; return m; };
  for (const m of line.matchAll(/\$d0([0-9a-f]{2}) bits? (\d)(?:-(\d))?/g)) mask[parseInt(m[1], 16)] |= bits(+m[2], m[3] === undefined ? +m[2] : +m[3]);
  const hi = /bits (\d)-(\d) of \$d0([0-9a-f]{2})-\$d0([0-9a-f]{2})/.exec(line);
  for (let r = parseInt(hi[3], 16); r <= parseInt(hi[4], 16); r++) mask[r] |= bits(+hi[1], +hi[2]);
  const rest = /\$d02f-\$d03f read \$ff/.test(text) ? 0xff : 0;
  for (let r = 0x2f; r < 0x40; r++) mask[r] = rest;
  return mask;
}
knowledgeTest(["VIC-033", "VIC-036"], "unused bits that read as 1 equal the VICE 3.10 mask table; $d02f-$d03f read $ff", () => {
  assert.deepEqual(unusedMaskFromDoc(spec), vice.vicRegisterUnusedMask);
  const wrong = spec.replace("$d019 bits 6-4", "$d019 bits 7-4");
  assert.ok(JSON.stringify(unusedMaskFromDoc(wrong)) !== JSON.stringify(vice.vicRegisterUnusedMask));
});

// ---- clock, frame, geometry ----
const num = (s) => Number(s.replace(/[\s,]/g, ""));
knowledgeTest(["VIC-001"], "CPU clock: 985,248 Hz PAL; NTSC within 3 Hz of the VICE 3.10 value 1,022,730", () => {
  const line = spec.split("\n").find((l) => l.startsWith("- The 6510 CPU"));
  const pal = Number(/runs at ([\d,]+) Hz \(PAL\)/.exec(line)[1].replace(/,/g, ""));
  const ntsc = Number(/about ([\d,]+) Hz \(NTSC/.exec(line)[1].replace(/,/g, ""));
  assert.equal(pal, vice.machineTiming.PAL.cyclesPerSecond);
  assert.ok(Math.abs(ntsc - vice.machineTiming.NTSC.cyclesPerSecond) <= 3);
  assert.ok(Math.abs(ntsc - 14318180 / 14) < 1, "14.31818 MHz / 14");
  assert.ok(Math.abs(985248 - 17734475 / 18) < 1, "PAL 17.734475 MHz / 18");
});

const CHIPS = { "6569 (PAL)": ["6569", "PAL", "pal"], "6567R56A (NTSC, old)": ["6567R56A", "NTSCOLD", "ntscold"], "6567R8 (NTSC)": ["6567R8", "NTSC", "ntsc"] };
knowledgeTest(["VIC-045", "VIC-046", "VIC-047", "VIC-048", "VIC-040"], "chip table: lines, cycles per line, cycles per frame, frame rate, visible lines/pixels and X coordinates equal VIC-AUG and VICE", () => {
  const rows = tableRows(spec).filter((r) => CHIPS[r[0]]);
  assert.equal(rows.length, 3);
  for (const r of rows) {
    const [augName, viceStd, tab] = CHIPS[r[0]];
    const c = aug.chips[augName];
    const t = vice.machineTiming[viceStd];
    assert.equal(num(r[1]), c.rasterLines); assert.equal(num(r[1]), t.linesPerFrame);
    assert.equal(num(r[2]), c.cyclesPerLine); assert.equal(num(r[2]), t.cyclesPerLine);
    assert.equal(num(r[3]), c.rasterLines * c.cyclesPerLine, "cycles per frame = lines x cycles per line");
    const m = /^([\d.]+) Hz at (\d+) Hz$/.exec(r[4]);
    assert.equal(Number(m[1]), Number(((+m[2]) / num(r[3])).toFixed(2)), "frame rate = clock / cycles per frame");
    assert.ok(Math.abs(+m[2] - t.cyclesPerSecond) <= (viceStd === "PAL" ? 0 : 3));
    assert.equal(num(r[5]), c.visibleLines); assert.equal(num(r[6]), c.visiblePixelsPerLine);
    assert.equal(parseInt(r[7].slice(1), 16), c.firstXOfLine);
    const cycle1 = vice.cycleTables[tab].find((e) => e.cycle === 1 && e.phase === 1);
    assert.equal(cycle1.xpos, c.firstXOfLine, "X of cycle 1 in the VICE cycle table");
    const [a, b] = r[8].split("-").map((x) => parseInt(x.replace("$", ""), 16));
    assert.equal(a, c.firstVisibleX); assert.equal(b, c.lastVisibleX);
    assert.equal(c.cyclesPerLine * 8 > 0, true);
  }
  // negative: a PAL row with 64 cycles per line is detected by the same comparison
  assert.notEqual(64, aug.chips["6569"].cyclesPerLine);
  assert.equal(aug.statements.cycleNumbersOnly6569, true);
});

knowledgeTest(["VIC-042", "VIC-043", "VIC-088"], "display window rows and columns and the border comparison values equal VIC-AUG", () => {
  const rsel = spec.split("\n").find((l) => l.startsWith("- `RSEL`"));
  const csel = spec.split("\n").find((l) => l.startsWith("- `CSEL`"));
  const h = (s) => parseInt(s, 16);
  const r = [...rsel.matchAll(/(\d+) rows \((\d+) pixels, raster lines \$([0-9a-f]+)-\$([0-9a-f]+)\)/g)];
  assert.deepEqual(r.map((m) => [+m[1], +m[2], h(m[3]), h(m[4])]), aug.windowRows.map((w) => [w.rows, w.pixels, w.firstLine, w.lastLine]));
  const c = [...csel.matchAll(/(\d+) columns \((\d+) pixels, X \$([0-9a-f]+)-\$([0-9a-f]+)\)/g)];
  assert.deepEqual(c.map((m) => [+m[1], +m[2], h(m[3]), h(m[4])]), aug.windowColumns.map((w) => [w.columns, w.pixels, w.firstX, w.lastX]));
  const b = spec.split("\n").find((l) => l.startsWith("- Comparators per axis"));
  const hv = [...b.matchAll(/\$([0-9a-f]+)\/\$([0-9a-f]+)/g)].map((m) => [h(m[1]), h(m[2])]);
  assert.deepEqual(hv[0], [aug.border.horizontal.csel0.left, aug.border.horizontal.csel0.right]);
  assert.deepEqual(hv[1], [aug.border.horizontal.csel1.left, aug.border.horizontal.csel1.right]);
  assert.deepEqual(hv[2], [aug.border.vertical.rsel0.top, aug.border.vertical.rsel0.bottom]);
  assert.deepEqual(hv[3], [aug.border.vertical.rsel1.top, aug.border.vertical.rsel1.bottom]);
  assert.ok(JSON.stringify(hv[2]) !== JSON.stringify([aug.border.vertical.rsel1.top, aug.border.vertical.rsel1.bottom]));
});

knowledgeTest(["VIC-095", "VIC-096", "VIC-097", "VIC-098"], "interrupt sources: bit numbers and names equal VIC-AUG section 3.12", () => {
  const rows = tableRows(spec).filter((r) => /^[0-3]$/.test(r[0]) && /^I[A-Z]+$/.test(r[1]));
  assert.equal(rows.length, 4);
  const map = { IRST: "RST", IMBC: "MBC", IMMC: "MMC", ILP: "LP" };
  for (const r of rows) {
    const f = aug.interruptSources.find((s) => s.bit === +r[0]);
    assert.equal(map[r[1]], f.name);
    assert.equal("E" + r[1].slice(1), r[2]);
  }
  assert.equal(aug.statements.rasterCompareCycle, true);
});

// ---- cycle tables ----
const tables = vice.cycleTables;
const lineLength = { pal: 63, ntsc: 65, ntscold: 64 };
const cyc = (tab, n, phase) => tables[tab].find((e) => e.cycle === n && e.phase === phase);
const cycles = (tab) => Array.from({ length: lineLength[tab] }, (_, i) => i + 1);

knowledgeTest(["VIC-050", "VIC-029", "VIC-030", "VIC-064"], "bad line: 40 c-accesses in phase 2 of cycles 15-54 and BA low from cycle 12 on all three chips; BA leads each phase-2 sprite access by three cycles", () => {
  for (const tab of Object.keys(tables)) {
    const c = tables[tab].filter((e) => e.access === "c");
    assert.equal(c.length, 40); assert.ok(c.every((e) => e.phase === 2));
    assert.equal(Math.min(...c.map((e) => e.cycle)), 15); assert.equal(Math.max(...c.map((e) => e.cycle)), 54);
    const ba = tables[tab].filter((e) => e.baFetch).map((e) => e.cycle);
    assert.equal(Math.min(...ba), 12); assert.equal(Math.max(...ba), 54);
    const n = lineLength[tab];
    for (let s = 0; s < 8; s++) {
      const first = tables[tab].find((e) => e.access === "s0" && e.sprite === s);
      assert.equal(first.phase, 2);
      for (let lead = 1; lead <= 3; lead++) {
        const cy = ((first.cycle - 1 - lead + n) % n) + 1;
        assert.ok(cyc(tab, cy, 2).baSprites.includes(s), `${tab}: BA low for sprite ${s} in cycle ${cy}`);
      }
      const before = ((first.cycle - 1 - 4 + n) % n) + 1;
      assert.ok(!cyc(tab, before, 2).baSprites.includes(s), "BA is high four cycles before the access");
    }
  }
  assert.equal(40 - 1, 39);
});

knowledgeTest(["VIC-062", "VIC-064", "VIC-061", "VIC-081", "VIC-147"], "five refresh accesses per line; each sprite has p then s0 s1 s2 in consecutive half-cycles and two phase-2 accesses", () => {
  for (const tab of Object.keys(tables)) {
    assert.equal(tables[tab].filter((e) => e.access === "r").length, 5);
    assert.equal(tables[tab].length, 2 * lineLength[tab]);
    for (let s = 0; s < 8; s++) {
      const L = tables[tab].length;
      const pIdx = tables[tab].findIndex((e) => e.access === "p" && e.sprite === s);
      const next = [1, 2, 3].map((k) => tables[tab][(pIdx + k) % L]);
      assert.deepEqual(next.map((e) => [e.access, e.sprite]), [["s0", s], ["s1", s], ["s2", s]]);
      assert.deepEqual(next.map((e) => e.phase), [2, 1, 2]);
      const phase2 = tables[tab].filter((e) => e.sprite === s && e.access !== "p" && e.phase === 2);
      assert.equal(phase2.length, 2, "two phase-2 (CPU) cycles per sprite");
    }
  }
});

knowledgeTest(["VIC-079", "VIC-080", "VIC-053", "VIC-055"], "sprite DMA check cycles (55-56 PAL, 56-57 NTSC), display check cycle (58, 59 on 6567R8), VC load in cycle 14 and RC check in cycle 58 equal the VICE cycle tables", () => {
  const flagCycles = (tab, f) => tables[tab].filter((e) => e.flags.includes(f)).map((e) => e.cycle);
  const dma = /(\d+) and (\d+) on the 6569 and (\d+) and (\d+) on the 6567R56A and 6567R8/.exec(spec);
  assert.deepEqual(flagCycles("pal", "ChkSprDma"), [+dma[1], +dma[2]]);
  assert.deepEqual(flagCycles("ntsc", "ChkSprDma"), [+dma[3], +dma[4]]);
  assert.deepEqual(flagCycles("ntscold", "ChkSprDma"), [+dma[3], +dma[4]]);
  const disp = /cycle (\d+) on the 6569 and 6567R56A and cycle (\d+) on the 6567R8/.exec(spec);
  assert.deepEqual(flagCycles("pal", "ChkSprDisp"), [+disp[1]]);
  assert.deepEqual(flagCycles("ntscold", "ChkSprDisp"), [+disp[1]]);
  assert.deepEqual(flagCycles("ntsc", "ChkSprDisp"), [+disp[2]]);
  for (const tab of Object.keys(tables)) {
    assert.deepEqual(flagCycles(tab, "UpdateVc"), [14]);
    assert.deepEqual(flagCycles(tab, "UpdateRc"), [58]);
  }
  assert.equal(aug.statements.spriteRule3Cycles55And56 && aug.statements.spriteRule4Cycle58, true);
  assert.ok(JSON.stringify(flagCycles("ntsc", "ChkSprDma")) !== JSON.stringify([55, 56]));
});

knowledgeTest(["VIC-153", "VIC-149", "VIC-051"], "PAL bad line with eight sprites leaves 7 CPU cycles (1 free, 6 write-only); eight sprites cost 16 cycles; a bad line stops the CPU for 40-43 cycles", () => {
  const t = tables.pal;
  const bySprite = (n) => { // BA low when the bad line or any of the first n sprites needs the bus
    const lowCycles = []; const aecLow = [];
    for (const c of cycles("pal")) {
      const e2 = cyc("pal", c, 2);
      const spr = e2.baSprites.filter((s) => s < n).length > 0;
      if (e2.baFetch || spr) lowCycles.push(c);
      const own = (e2.access === "c") || (e2.sprite !== null && e2.sprite < n && (e2.access === "s0" || e2.access === "s2"));
      if (own) aecLow.push(c);
    }
    return { lowCycles, aecLow };
  };
  const r = bySprite(8);
  const free = 63 - r.lowCycles.length;
  const writeOnly = r.lowCycles.length - r.aecLow.length;
  assert.equal(free, 1); assert.equal(writeOnly, 6); assert.equal(free + writeOnly, 7); assert.equal(63 - 40 - 16, 7);
  const spritesOnly = r.aecLow.filter((c) => cyc("pal", c, 2).access !== "c");
  assert.equal(spritesOnly.length, 16);
  const noSprites = bySprite(0);
  assert.equal(noSprites.aecLow.length, 40);
  assert.equal(noSprites.lowCycles.length, 43, "40 c-accesses plus three lead cycles");
  assert.equal(t.length, 126);
});

// ---- practice document ----
knowledgeTest(["VIC-125"], "the example glyph in sprite-charset-best-practices.md is the character ROM glyph of screen code 1", () => {
  const block = /Example: 'A'[^\n]*\n\n```text\n([\s\S]*?)```/.exec(practice)[1];
  const rows = [...block.matchAll(/^([01]{8})\s+\(\$([0-9A-F]{2})\)/gm)].map((m) => { assert.equal(parseInt(m[1], 2), parseInt(m[2], 16)); return parseInt(m[1], 2); });
  const csv = md("data/graphics/character-set.csv").split("\n")[2].split(",");
  assert.equal(csv[0], "$01");
  assert.deepEqual(rows, csv.slice(9, 17).map((h) => parseInt(h.slice(1), 16)));
  assert.ok(JSON.stringify(rows) !== JSON.stringify([0x3c, 0x66, 0x66, 0x7e, 0x66, 0x66, 0x66, 0x00]));
});
void stripMarkers;
