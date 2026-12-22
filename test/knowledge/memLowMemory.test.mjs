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

const sig = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/cpu-mem/rom-signatures.json"), "utf8"));
const bytesOf = (table, prefix) => Buffer.from(Object.entries(table).find(([k]) => k.startsWith(prefix))[1], "hex");

knowledgeTest(["MEM-120"], "OPMASK is 1 for >, 2 for =, 4 for < (BASIC ROM $ADB4 byte pattern checked, the three comparison tokens evaluated by a hand-written formula, not executed)", () => {
  const code = bytesOf(sig.basicBytes, "$ADB4");
  // LDA #0, STA $4D, JSR CHRGOT, SEC, SBC #$B1, BCC, CMP #3, BCS, CMP #1, ROL A, EOR #1, EOR $4D, CMP $4D
  assert.deepEqual([...code.subarray(0, 4)], [0xa9, 0x00, 0x85, 0x4d]);
  assert.deepEqual([...code.subarray(7, 10)], [0x38, 0xe9, 0xb1]);
  assert.deepEqual([...code.subarray(12, 20)], [0xc9, 0x03, 0xb0, 0x13, 0xc9, 0x01, 0x2a, 0x49]);
  assert.equal(code[20], 0x01);
  assert.deepEqual([...code.subarray(21, 23)], [0x45, 0x4d]);
  // the arithmetic of those bytes for the tokens > ($B1), = ($B2), < ($B3), with $4D = 0 before the first token
  const opmask = (token) => {
    const a = token - 0xb1; // SEC, SBC #$B1 (the BCC after it is not taken for tokens >= $B1)
    const carry = a >= 1 ? 1 : 0; // CMP #1 sets C when A >= 1
    return (((a << 1) | carry) & 0xff) ^ 0x01; // ROL A, EOR #1, EOR $4D (= 0)
  };
  assert.deepEqual([0xb1, 0xb2, 0xb3].map(opmask), [1, 2, 4]);
  const low = read("data/memory/low-memory-map.md");
  assert.match(low, /\| OPMASK \|[^\n]*1 = `>`, 2 = `=`, 4 = `<`/);
  assert.ok(!/1\/2\/4 for <\/=\/>/.test(low));
});

knowledgeTest(["MEM-121"], "the tape error log ends at $013D: pass 1 stores at $0100,X and $0101,X for X = 0, 2, ... while X <= $3D", () => {
  const code = bytesOf(sig.kernalBytes, "$FAEF");
  // LDX #$3D, CPX $9E, BCC, LDX $9E, LDA $AD, STA $0101,X, LDA $AC, STA $0100,X, INX, INX, STX $9E
  assert.deepEqual([...code.subarray(0, 4)], [0xa2, 0x3d, 0xe4, 0x9e]);
  assert.deepEqual([...code.subarray(6, 14)], [0xa6, 0x9e, 0xa5, 0xad, 0x9d, 0x01, 0x01, 0xa5]);
  assert.deepEqual([...code.subarray(14, 22)], [0xac, 0x9d, 0x00, 0x01, 0xe8, 0xe8, 0x86, 0x9e]);
  const limit = code[1];
  let x = 0;
  let last = 0;
  for (; x <= limit; x += 2) last = Math.max(last, 0x0100 + x + 1);
  assert.equal(last, 0x013d);
  assert.equal(last - 0x0100 + 1, 62);
  const low = read("data/memory/low-memory-map.md");
  assert.match(low, /\| `\$0100–\$013D` \| 256–317 \| \*\*BAD\*\*/);
  assert.ok(!/`\$0100–\$013E` \| 256–318/.test(low));
});

const romFacts = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/rom-facts.json"), "utf8"));
/** Rows `| `$0328` | ISTOP | STOP `$FFE1` | `$F6ED` |` of the vector table. */
export function checkVectorRows(markdown, rom) {
  const problems = [];
  const rows = [...markdown.matchAll(/^\| `(\$03[0-9A-F]{2})` \| (\w+) \| ([^|]+?) \| `(\$[0-9A-F]{4})` \|/gm)];
  const want = new Map(rom.ramVectors.entries.map((e) => [e.ram, e.value]));
  if (rows.map((r) => r[1]).join() !== [...want.keys()].join()) problems.push(`vectors listed: ${rows.map((r) => r[1]).join()}`);
  const jumps = new Map(rom.jumpTable.map((e) => [e.addr, e]));
  for (const [, ram, name, use, value] of rows) {
    if (want.get(ram) !== value) problems.push(`${ram}: default ${want.get(ram)}, row says ${value}`);
    const entry = /`(\$FF[0-9A-F]{2})`/.exec(use)?.[1];
    if (entry && !jumps.has(entry)) problems.push(`${ram}: ${entry} is not a jump table entry`);
    // OPEN to CLALL are JMP ($03xx); LOAD and SAVE jump to routines that use $0330 and $0332.
    if (entry && jumps.get(entry)?.opcode === "$6C" && jumps.get(entry).target !== ram) problems.push(`${ram}: ${entry} jumps through ${jumps.get(entry).target}`);
    const heading = map64.find((e) => e.start === hex(ram));
    if (heading && heading.label !== name) problems.push(`${ram}: MAP64 names it ${heading.label}, row says ${name}`);
  }
  return problems;
}

knowledgeTest(["MEM-132"], "the KERNAL RAM vector table names all 16 vectors with their addresses, jump table entries and defaults", () => {
  const doc = read("data/memory/low-memory-map.md");
  for (const rom of ["KERNAL-03", "KERNAL-02"]) assert.deepEqual(checkVectorRows(doc, romFacts.kernal[rom]), []);
  assert.match(read("data/memory/memory-map.md"), /other RAM vectors are listed in `c64:\/\/memory\/zero-page-and-workspace`/);
  const k = romFacts.kernal["KERNAL-03"];
  assert.ok(checkVectorRows(doc.replace("| `$0322` | ICLRCH |", "| `$0322` | ISTOP |").replace("STOP `$FFE1`", "STOP `$FFE4`"), k).length > 0, "a wrong entry");
  assert.ok(checkVectorRows(doc.replace("`$F6ED`", "`$F6EE`"), k).length > 0, "a wrong default");
});

knowledgeTest(["MEM-011", "MEM-014"], "the zero-page rows from $C5 and the page 2 rows leave no address out", () => {
  const rows = parseLowMap(read("data/memory/low-memory-map.md"));
  const missing = [];
  for (const [from, to] of [[0xc5, 0xff], [0x200, 0x2ff]]) for (let a = from; a <= to; a++) if (!rows.some((r) => a >= r.start && a <= r.end)) missing.push(a.toString(16));
  assert.deepEqual(missing, []);
});
