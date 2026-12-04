// data/graphics/character-set.csv and petscii-style-guide.md against the character ROM (per-glyph hashes of rom-facts.json),
// the KERNAL (PETSCII to screen code conversion and keyboard decode tables, fixture kernal-petscii-keyboard.json, produced by
// running the KERNAL in the 6502-toolkit CPU emulator), and VICE 3.10 luminance levels. VICE experiments: vicCiaVice.test.mjs.
import assert from "#test/assert";
import crypto from "node:crypto";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { fx, md, tableRows } from "./vicIoSupport.mjs";
import fs from "node:fs";
import path from "node:path";
import { root } from "./vicIoSupport.mjs";

const romFacts = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/rom-facts.json"), "utf8"));
const kernal = fx("kernal-petscii-keyboard.json");
const vice = fx("vice-3.10-vic-cia.json");
const palette = fx("vice-3.10-palette.json");
const csvText = md("data/graphics/character-set.csv");
const guide = md("data/graphics/petscii-style-guide.md");
const sha = (b) => crypto.createHash("sha256").update(Buffer.from(b)).digest("hex");

function parseCsv(raw) {
  const text = raw.replace(/\r/g, "");
  const records = []; let rec = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { rec.push(f); f = ""; }
    else if (c === "\n") { rec.push(f); records.push(rec); rec = []; f = ""; }
    else f += c;
  }
  if (f || rec.length) { rec.push(f); records.push(rec); }
  const [cols, ...body] = records;
  return body.map((c) => Object.fromEntries(cols.map((k, i) => [k, c[i]])));
}
const rows = parseCsv(csvText);
const bytes = (r) => Array.from({ length: 8 }, (_, i) => parseInt(r[`byte${i + 1}`].slice(1), 16));
const plain = new Map(kernal.petsciiToScreen.map((p) => [p.code, p]));

knowledgeTest(["VIC-015", "VIC-016"], "character-set.csv: 256 rows in screen code order; bytes equal the CHARGEN set 1 glyph hashes", () => {
  assert.equal(rows.length, 256);
  rows.forEach((r, i) => {
    assert.equal(parseInt(r.screen_code.slice(1), 16), i); assert.equal(Number(r.screen_code_dec), i);
    assert.equal(sha(bytes(r)), romFacts.chargen.set1[i], `row ${r.screen_code}`);
    assert.equal(parseInt(r.petscii_code.slice(1), 16), Number(r.petscii_code_dec));
  });
  // negative: one flipped pixel changes the hash
  const b = bytes(rows[1]); b[0] ^= 1;
  assert.notEqual(sha(b), romFacts.chargen.set1[1]);
});

knowledgeTest(["VIC-016", "PET-007"], "character-set.csv: the PETSCII code of every row produces its screen code in the KERNAL (reverse video for screen codes 128-255)", () => {
  for (const r of rows) {
    const s = parseInt(r.screen_code.slice(1), 16), p = parseInt(r.petscii_code.slice(1), 16);
    const k = plain.get(p);
    if (s < 128) assert.equal(k.plainScreen, s, `${r.screen_code}`);
    else assert.equal(k.reverseScreen, s, `${r.screen_code}`);
  }
  assert.notEqual(plain.get(0x40).plainScreen, 0x40, "PETSCII $40 is screen code 0, not $40");
  const control = kernal.petsciiToScreen.filter((p) => p.plainScreen === null).map((p) => p.code);
  assert.deepEqual(control, [...Array(32).keys(), ...Array.from({ length: 32 }, (_, i) => 0x80 + i)]);
});

knowledgeTest(["VIC-016"], "character-set.csv: keyboard and control_code columns name key combinations whose KERNAL decode table entry is the row's PETSCII code; char equals the Unicode code point", () => {
  const { normal, shift, commodore } = kernal.keyboard;
  const keyIdx = new Map();
  normal.forEach((v, i) => { if (v >= 0x20 && v < 0x80) keyIdx.set(String.fromCharCode(v), i); });
  const alias = { space: " ", "←": "_", "↑": "^", "£": "\\" };
  const keyOf = (name) => { const n = alias[name] ?? (name.length === 1 && /[a-z]/.test(name) ? name.toUpperCase() : name); return keyIdx.get(n); };
  let checked = 0;
  for (const r of rows) {
    const p = parseInt(r.petscii_code.slice(1), 16);
    for (const col of [r.keyboard, r.control_code]) {
      if (!col) continue;
      for (const alt of col.replace(/^"|"$/g, "").split(" / ")) {
        const m = /^(?:(shift|c=) \+ )?(.+)$/.exec(alt.trim());
        const idx = keyOf(m[2]);
        assert.ok(idx !== undefined, `key ${m[2]}`);
        const table = m[1] === "shift" ? shift : m[1] === "c=" ? commodore : normal;
        assert.equal(table[idx], p, `${r.screen_code} ${alt}`);
        checked++;
      }
    }
    if (r.unicode) { assert.equal(r.unicode, "U+" + (r.char || " ").codePointAt(0).toString(16).toUpperCase().padStart(4, "0")); }
  }
  assert.ok(checked > 80);
});

knowledgeTest(["VIC-022"], "glyphs 128-255 are the inverted glyphs of 0-127 in the character ROM, except glyph 128 (sixth byte is $99)", () => {
  rows.slice(0, 128).forEach((r, i) => {
    const inv = bytes(r).map((x) => x ^ 0xff);
    if (i === 0) inv[5] = 0x99; // the ROM quirk: reverse @ differs from the inverse of @ in its sixth byte ($99, not $9D)
    assert.equal(sha(inv), romFacts.chargen.set1[i + 128], `glyph ${i + 128}`);
  });
  assert.equal(sha([0xc3, 0x99, 0x91, 0x91, 0x9f, 0x99, 0xc3, 0xff]), romFacts.chargen.set1[128]);
  assert.notEqual(sha([0xc3, 0x99, 0x91, 0x91, 0x9f, 0x9d, 0xc3, 0xff]), romFacts.chargen.set1[128], "the exact inverse is not what the ROM holds");
  assert.equal(romFacts.chargen.set1.length, 256); assert.equal(romFacts.chargen.set2.length, 256);
  assert.equal(romFacts.sources.CHARGEN.size, 4096);
  assert.notEqual(romFacts.chargen.set1[1], romFacts.chargen.set1[129]);
});

knowledgeTest(["VIC-013", "VIC-003"], "character ROM: 4 KB, two sets of 256 glyphs; set 2 uppercase letters at $41-$5A equal the set 1 letters; BASIC and KERNAL are 8 KB", () => {
  assert.equal(romFacts.sources.BASIC.size, 8192); assert.equal(romFacts.sources.KERNAL03?.size ?? romFacts.sources["KERNAL-03"].size, 8192);
  for (let i = 0; i < 26; i++) assert.equal(romFacts.chargen.set2[0x41 + i], romFacts.chargen.set1[1 + i]);
  assert.notEqual(romFacts.chargen.set1[0x41], romFacts.chargen.set2[0x41], "set 1 has graphics at $41");
});

knowledgeTest(["PET-008", "PET-009", "PET-010", "PET-011", "PET-012", "PET-013", "PET-014"], "PETSCII to screen code conversion table equals the KERNAL screen output routine for every code", () => {
  const rule = { "$20-$3F": (p) => p, "$40-$5F": (p) => p - 0x40, "$60-$7F": (p) => p - 0x20, "$A0-$BF": (p) => p - 0x40, "$C0-$DF": (p) => p - 0x80, "$E0-$FE": (p) => p - 0x80 };
  const found = tableRows(guide).filter((r) => /^\$[0-9A-F]{2}(-\$[0-9A-F]{2})?$/.test(r[0]));
  assert.equal(found.length, 7);
  for (const r of found) {
    const [a, b] = r[0].split("-").map((x) => parseInt(x.replace("$", ""), 16));
    for (let p = a; p <= (b ?? a); p++) {
      const expected = r[0] === "$FF" ? 0x5e : rule[r[0]](p);
      assert.equal(plain.get(p).plainScreen, expected, `PETSCII $${p.toString(16)}`);
    }
  }
  assert.equal(plain.get(0xff).plainScreen, 0x5e);
  for (const p of plain.values()) if (p.plainScreen !== null) assert.equal(p.reverseScreen, p.plainScreen | 0x80, "reverse adds $80");
});

knowledgeTest(["PET-017", "PET-018", "PET-019", "PET-020", "PET-021", "PET-022", "PET-023", "PET-024", "PET-025", "PET-026", "PET-027", "PET-028", "PET-029", "PET-030", "PET-031", "PET-032", "PET-033", "PET-034", "PET-035"], "Essential PETSCII Symbols table: each PETSCII code shows the stated character or glyph range", () => {
  const sym = tableRows(guide).filter((r) => /^[\d-]+$/.test(r[0]) && r.length === 4 && /Heart|Space|Letters|Digits|Diamond|Club|Spade|arrow|line|Arc|Cross|graphics|Shifted/i.test(r[2]));
  assert.equal(sym.length, 19);
  const csvByScreen = (s) => rows[s];
  for (const r of sym) {
    const [a, b] = r[0].split("-").map(Number);
    for (let p = a; p <= (b ?? a); p++) {
      const s = plain.get(p).plainScreen;
      if (p === 32) assert.equal(s, 0x20);
      else if (p === 160) { assert.equal(s, 0x60); assert.deepEqual(bytes(csvByScreen(0x60)), Array(8).fill(0)); assert.deepEqual(bytes(csvByScreen(0xa0)), Array(8).fill(0xff)); }
      else if (p >= 65 && p <= 90) assert.equal(csvByScreen(s).char, String.fromCharCode(p));
      else if (p >= 193 && p <= 218) { assert.equal(s, p - 0x80); assert.equal(romFacts.chargen.set2[s], romFacts.chargen.set1[s - 0x40], "uppercase letter in set 2"); assert.notEqual(romFacts.chargen.set1[s], romFacts.chargen.set1[s - 0x40]); }
      else if (p >= 48 && p <= 57) assert.equal(csvByScreen(s).char, String.fromCharCode(p));
      else if (p >= 161 && p <= 191) assert.ok(s >= 0x61 && s <= 0x7f);
      else assert.equal(csvByScreen(s).char, r[1], `PETSCII ${p}`);
    }
  }
  assert.notEqual(csvByScreen(plain.get(115).plainScreen).char, "♦", "115 is the heart, 122 the diamond");
});

knowledgeTest(["PET-001", "PET-003", "PET-004"], "palette luminances equal the luma table compiled into VICE 3.10 (6569R5/8565R2); contrast classes follow the luminance difference (4+ readable, 3 up to 4 marginal, below 3 unreadable)", () => {
  // Oracle: vice-3.10-palette.json (extract-vice-palette.mjs from src/viciisc/vicii-color.c, only TOBIAS_COLORS compiled, ExternalPalette factory value 0).
  assert.deepEqual(palette.colorTableDefines, { PEPTO_COLORS: false, COLODORE_COLORS: false, TOBIAS_COLORS: true });
  assert.equal(palette.externalPaletteFactoryValue, 0, "the built-in palette is the default");
  assert.equal(palette.paletteByModel["6569"], "vicii_palette_6569r5");
  for (const m of ["6567", "6572", "8562", "8565"]) assert.equal(palette.paletteByModel[m].replace(/6569r5|8565r2/, "x"), "vicii_palette_x", m);
  assert.equal(new Set(palette.luma6569r1.map((c) => c.luma)).size, 5, "the 6569R1 palette has five levels");
  const exact = palette.luma6569r5.map((c) => c.luma * 8);
  const pal = tableRows(guide).filter((r) => /^\d+$/.test(r[0]) && r.length === 4 && Number(r[0]) <= 15 && /^\d(\.\d)?$/.test(r[2]));
  assert.equal(pal.length, 16);
  pal.forEach((r) => {
    assert.equal(r[2], exact[Number(r[0])].toFixed(1), r[1]);
    assert.equal(r[1].replace(/ \(.*\)/, ""), palette.luma6569r5[Number(r[0])].name.replace("Medium Grey", "Grey"), "colour name");
  });
  const section = guide.split("## Contrast Guidelines")[1].split("Border matching")[0];
  let cls = null;
  let pairs = 0;
  for (const line of section.split("\n")) {
    if (/Readable combinations/.test(line)) cls = "readable"; else if (/\*\*Marginal/.test(line)) cls = "marginal"; else if (/\*\*Unreadable/.test(line)) cls = "unreadable";
    for (const m of line.matchAll(/\b(\d+)\/(\d+) \(/g)) {
      const d = Math.abs(exact[+m[1]] - exact[+m[2]]);
      const actual = d >= 4 ? "readable" : d >= 3 ? "marginal" : "unreadable";
      assert.equal(actual, cls, `${m[1]}/${m[2]} luminance difference ${d.toFixed(2)}`);
      pairs += 1;
    }
  }
  assert.equal(pairs, 16);
  // Negative checks: the former idealised table (Colodore model) is not the compiled table, and 6/14 is no longer marginal.
  assert.notEqual(exact[3].toFixed(1), "6.0");
  assert.ok(Math.abs(exact[6] - exact[14]) < 3);
});

knowledgeTest(["PET-019", "PET-020", "VIC-015", "VIC-016"], "served resource c64://graphics/character-set: letter and graphics ranges per set and the reverse-video column follow the KERNAL conversion and the CHARGEN glyphs", async () => {
  const { generateCharsetQuickref } = await import("../../src/rag/knowledgeIndex.js");
  const text = generateCharsetQuickref();
  // Oracle: KERNAL PETSCII -> screen code conversion (kernal fixture) and the glyph hashes of both character sets (CHARGEN).
  const { set1, set2 } = romFacts.chargen;
  const screen = (p) => plain.get(p).plainScreen;
  for (let p = 0x41; p <= 0x5a; p++) { // set 1 prints A-Z, set 2 prints a-z (the glyph differs between the sets)
    assert.equal(screen(p), p - 0x40);
    assert.notEqual(set2[screen(p)], set1[screen(p)], `PETSCII $${p.toString(16)} differs between the sets`);
  }
  for (const first of [0x61, 0xc1]) {
    for (let p = first; p <= first + 25; p++) { // graphics in set 1, upper case letters in set 2
      const s = p >= 0xc0 ? p - 0x80 : screen(p);
      assert.equal(s, p - (p >= 0xc0 ? 0x80 : 0x20), `screen code of $${p.toString(16)}`);
      assert.notEqual(set1[s], set1[s - 0x40], `$${p.toString(16)} is no letter in set 1`);
      assert.equal(set2[s], set1[s - 0x40], `$${p.toString(16)} is an upper case letter in set 2`);
    }
  }
  assert.ok(text.includes("PETSCII $41-$5A print A-Z, PETSCII $61-$7A and $C1-$DA print graphics"));
  assert.ok(text.includes("PETSCII $41-$5A print a-z, PETSCII $61-$7A and $C1-$DA print A-Z"));
  assert.ok(!/Lowercase letters: PETSCII \$61-\$7A/.test(text), "$61-$7A are not lower case letters in either set");
  assert.ok(text.includes("Graphics characters of set 1: screen codes $40-$7F and $C0-$FF"));
  assert.ok(text.includes("reverse video on (CHR$(18))"), "the PETSCII column of rows $80-$FF is explained");
  assert.ok(text.includes("Glyph of the upper case/graphics set (set 1") || text.includes("glyph of the upper case/graphics set (set 1"), "the glyph column is named as set 1");
  // the character-set rows $40-$7F show no ASCII letter, which matches "graphics"
  for (let s = 0x40; s <= 0x7f; s++) assert.ok(!/^[A-Za-z]$/.test(rows[s].char), `row $${s.toString(16)}`);
});
