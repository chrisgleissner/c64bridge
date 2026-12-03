// Zero-page, page 1-3 names and address ranges of data/memory/memory-map.md and low-memory-map.md against the entry headings of
// Mapping the Commodore 64 (test/fixtures/knowledge/cpu-mem/map64-labels-0000-03ff.json, from generate-map64-labels.mjs).
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const map64 = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/cpu-mem/map64-labels-0000-03ff.json"), "utf8")).entries;
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// Names used by the documents that MAP64 does not list as an entry heading at that address, with the reason.
const NOT_IN_MAP64 = {
  TEMP: "unused byte $02",
  TIME: "MAP64 documents the jiffy clock at $A0 under a prose heading",
  LDTND: "heading of $98 is not extracted",
  DFLTN: "heading of $99 is not extracted",
  STACK: "descriptive name of page 1",
  INBUF: "MAP64 names $0200 BUF",
  BASIC: "word of the row title 'BASIC RAM vectors'",
  KERNAL: "word of the row title 'KERNAL RAM vectors'",
  RAM: "word of the row titles 'BASIC RAM vectors' and 'KERNAL RAM vectors'",
};

const hex = (s) => parseInt(s.replace("$", ""), 16);

/** Rows `| NAME | $A-$B / d | text |` of the zero-page table of memory-map.md. */
export function parseMemoryMapZeroPage(markdown) {
  const section = markdown.slice(markdown.indexOf("## Zero Page"), markdown.indexOf("## Page $0100-$03FF"));
  const rows = [];
  for (const m of section.matchAll(/^\| ([^|]+?) \| (\$[0-9A-F]{4})(?:-(\$[0-9A-F]{4}))? \/ [\d-]+ \|/gm)) {
    rows.push({ names: m[1].split(/\s*\/\s*|\s+/).filter((n) => /^[A-Z][A-Z0-9]+$/.test(n)), start: hex(m[2]), end: hex(m[3] ?? m[2]) });
  }
  return rows;
}

/** Rows of the tables of low-memory-map.md: bold or plain names in the third column. */
export function parseLowMap(markdown) {
  const rows = [];
  for (const m of markdown.matchAll(/^\| `(\$[0-9A-F]{4})(?:–(\$[0-9A-F]{4}))?` \| [\d–]+ \| ([^|]+?) \|/gm)) {
    rows.push({ names: m[3].replace(/\*\*/g, "").split(/\s*\/\s*|\s+/).filter((n) => /^[A-Z][A-Z0-9]+$/.test(n)), start: hex(m[1]), end: hex(m[2] ?? m[1]) });
  }
  return rows;
}

export function compareLabels(rows) {
  const problems = [];
  for (const r of rows) {
    for (const name of r.names) {
      if (name in NOT_IN_MAP64) continue;
      const hit = map64.some((e) => e.label === name && e.start >= r.start && e.start <= r.end);
      if (!hit) problems.push(`${name} at $${r.start.toString(16).toUpperCase()}-$${r.end.toString(16).toUpperCase()}: not a MAP64 heading in that range`);
    }
  }
  return problems;
}

knowledgeTest(["MEM-011"], "zero-page rows of memory-map.md use the MAP64 names at the MAP64 addresses", () => {
  const rows = parseMemoryMapZeroPage(read("data/memory/memory-map.md"));
  assert.ok(rows.length > 60);
  assert.deepEqual(compareLabels(rows), []);
});

knowledgeTest(["MEM-011", "MEM-013", "MEM-014", "MEM-016", "MEM-017"], "rows of low-memory-map.md use the MAP64 names at the MAP64 addresses", () => {
  const rows = parseLowMap(read("data/memory/low-memory-map.md"));
  assert.ok(rows.length > 80);
  assert.deepEqual(compareLabels(rows), []);
});

knowledgeTest(["MEM-011"], "the label comparison fails for names or addresses that MAP64 does not have (negative cases)", () => {
  // the historical wrong rows: TEMPF1-3 at $4E, VERCKK at $93, FREETOP at $33, SCRLLN at $D9, BASBOT at $281
  assert.equal(compareLabels([{ names: ["TEMPF1"], start: 0x4e, end: 0x60 }]).length, 1);
  assert.equal(compareLabels([{ names: ["VERCKK"], start: 0x93, end: 0x93 }]).length, 1);
  assert.equal(compareLabels([{ names: ["FREETOP"], start: 0x33, end: 0x34 }]).length, 1);
  assert.equal(compareLabels([{ names: ["SCRLLN"], start: 0xd9, end: 0xd9 }]).length, 1);
  assert.equal(compareLabels([{ names: ["VERCK"], start: 0x94, end: 0x94 }]).length, 1);
  assert.equal(compareLabels([{ names: ["VERCK"], start: 0x93, end: 0x93 }]).length, 0);
});

knowledgeTest(["MEM-018", "MEM-019", "MEM-020"], "sprite block and pointer arithmetic: block n is at n*64; blocks 13-15 lie at $0340, $0380, $03C0; pointer 11 is $02C0; default sprite pointers are $07F8-$07FF", () => {
  assert.deepEqual([13, 14, 15, 11].map((n) => n * 64), [0x340, 0x380, 0x3c0, 0x2c0]);
  assert.equal(0x0400 + 1016, 0x07f8);
  assert.equal(0x0400 + 1000 - 1, 0x07e7);
  assert.match(read("data/memory/memory-map.md"), /\$0340-\$03FF: Sprite blocks 13-15/);
  assert.match(read("data/memory/memory-map.md"), /POKE 1024\+1016,11/);
  assert.match(read("data/memory/memory-map.md"), /\$0400-\$07E7: Default screen RAM; \$07F8-\$07FF default sprite pointers/);
  assert.match(read("data/memory/low-memory-map.md"), /sprite blocks 13 @ \$0340–\$037F, 14 @ \$0380–\$03BF/);
});

knowledgeTest(["MEM-014", "MEM-017"], "page 2 and 3 sizes: INBUF 89 bytes, LAT/FAT/SAT 10 entries, KEYD 10 bytes, tape buffer 192 bytes", () => {
  const size = (e) => e.end - e.start + 1;
  const e = (label) => map64.find((x) => x.label === label);
  assert.equal(0x258 - 0x200 + 1, 89);
  assert.equal(size(e("LAT")), 10);
  assert.equal(size(e("FAT")), 10);
  assert.equal(size(e("SAT")), 10);
  assert.equal(size(e("KEYD")), 10);
  assert.equal(size(e("TBUFFER")), 192);
  assert.match(read("data/memory/low-memory-map.md"), /\(192 bytes\)/);
  assert.match(read("data/memory/memory-map.md"), /Tape buffer \(192 bytes\)/);
});
