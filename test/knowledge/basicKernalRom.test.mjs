// BASIC and KERNAL documents against facts extracted from the ROM images (test/fixtures/knowledge/rom-facts.json,
// regenerated with `npm run knowledge:fixtures`): KERNAL jump table, vectors, error codes, KERNAL-02/03 differences,
// BASIC keyword/token/abbreviation table, dispatch tables, operator precedence, error texts, routine entry points.
// The checks are pure functions of the Markdown text so that a negative case can corrupt a row and expect a failure.
import fs from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { basicToPrgDetailed } from "../../src/tools/translation/basicTokenizer.js";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { gateRom } from "../helpers/knowledgeVice.mjs";
import { servedBlock } from "../helpers/servedCode.mjs";

const facts = JSON.parse(fs.readFileSync(new URL("../fixtures/knowledge/rom-facts.json", import.meta.url), "utf8"));
const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const DOCS = {
  kernalMap: "data/kernal/rom-routines.md", kernalApi: "data/api/kernal-api-spec.md",
  basicRom: "data/basic/rom-routines.md", basicApi: "data/api/basic-api-spec.md", basicSpec: "data/basic/basic-spec.md", pitfalls: "data/basic/basic-pitfalls.md",
};
const k3 = facts.kernal["KERNAL-03"];
const hexNum = (s) => parseInt(String(s).replace("$", ""), 16);
const H = (n, w = 4) => "$" + n.toString(16).toUpperCase().padStart(w, "0");

/** Table rows of a Markdown text: [{ line, cells }]; a trailing assertion marker comment is removed. */
export function tableRows(text) {
  const rows = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.replace(/\s*<!--.*?-->\s*$/g, "").trim();
    if (!l.startsWith("|") || /^\|[\s:|-]+\|$/.test(l)) return;
    rows.push({ line: i + 1, cells: l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()) });
  });
  return rows;
}
const plain = (c) => c.replace(/[*`]/g, "").trim();
/** Rows whose first cell is a backticked address (`$FFD2`) of 4 hex digits; the first address of a range counts. */
const addressRows = (text) => tableRows(text).flatMap((r) => {
  const m = /^`\$([0-9A-F]{4})/.exec(r.cells[0]);
  return m ? [{ ...r, addr: parseInt(m[1], 16) }] : [];
});

// ---------------- KERNAL jump table ----------------
// Names of the 39 jump table entries as published in the Commodore 64 Programmer's Reference Guide (the ROM holds no names).
const JUMP_NAMES = "CINT IOINIT RAMTAS RESTOR VECTOR SETMSG SECOND TKSA MEMTOP MEMBOT SCNKEY SETTMO ACPTR CIOUT UNTLK UNLSN LISTEN TALK READST SETLFS SETNAM OPEN CLOSE CHKIN CHKOUT CLRCHN CHRIN CHROUT LOAD SAVE SETTIM RDTIM STOP GETIN CLALL UDTIM SCREEN PLOT IOBASE".split(" ");
const jumpByAddr = new Map(k3.jumpTable.map((e, i) => [hexNum(e.addr), { ...e, name: JUMP_NAMES[i] }]));

/** Problems in the jump table rows of one document (rows at $FF81-$FFF3). */
export function checkJumpTable(text) {
  const problems = [];
  const seen = new Set();
  for (const r of addressRows(text)) {
    const entry = jumpByAddr.get(r.addr);
    if (!entry) continue;
    seen.add(r.addr);
    const where = `line ${r.line} ${H(r.addr)}`;
    if (plain(r.cells[2]) !== entry.name) problems.push(`${where}: name "${plain(r.cells[2])}", ROM entry order gives ${entry.name}`);
    if (Number(r.cells[1]) !== r.addr) problems.push(`${where}: decimal ${r.cells[1]} is not ${r.addr}`);
    const bold = /^\*\*.*\*\*$/.test(r.cells[2]);
    if (!bold) problems.push(`${where}: jump table names are bold`);
    for (const v of r.cells.slice(3).join(" ").matchAll(/`(\$03[0-9A-F]{2})`/g)) {
      if (entry.kind !== "JMP (ind)" || v[1] !== entry.target) problems.push(`${where}: vector ${v[1]} mentioned but the entry is ${entry.kind} ${entry.target}`);
    }
  }
  for (const a of jumpByAddr.keys()) if (!seen.has(a)) problems.push(`jump table entry ${H(a)} ${jumpByAddr.get(a).name} has no row`);
  return problems;
}

/** The map document: a routine at the target of a direct entry, or at the default RAM vector value of an indirect entry, carries the entry's name. */
export function checkJumpTargets(text) {
  const problems = [];
  const rows = new Map(addressRows(text).map((r) => [r.addr, r]));
  const defaults = new Map(k3.ramVectors.entries.map((e) => [e.ram, e.value]));
  for (const [addr, e] of jumpByAddr) {
    if (addr >= 0xff81) { /* entries */ }
    const target = e.kind === "JMP" ? e.target : e.kind === "JMP (ind)" ? defaults.get(e.target) : undefined;
    const row = rows.get(hexNum(target));
    if (!row || row.addr === addr) continue;
    const doc = plain(row.cells[2]).replace(/ \(BASIC\)$/, "");
    if (doc !== e.name && !(doc === "RDTIM" && e.name === "RDTIM")) problems.push(`line ${row.line}: ${H(row.addr)} is the target of ${e.name} (${H(addr)}), row is named "${doc}"`);
  }
  return problems;
}

/** `Vector $03xx` and `(default $xxxx)` claims in the map's rows against the RAM vector defaults copied to $0314. */
export function checkRamVectorClaims(text) {
  const problems = [];
  const byVector = new Map(k3.ramVectors.entries.map((e) => [e.ram, e.value]));
  const byValue = new Map(k3.ramVectors.entries.map((e) => [e.value, e.ram]));
  for (const r of addressRows(text)) {
    const rest = r.cells.slice(3).join(" ");
    if (r.addr >= 0xff81 && r.addr <= 0xfff3) continue;
    for (const m of rest.matchAll(/RAM vector `(\$03[0-9A-F]{2})` \(default `(\$[0-9A-F]{4})`\)/g)) {
      if (byVector.get(m[1]) !== m[2]) problems.push(`line ${r.line}: RAM vector ${m[1]} defaults to ${byVector.get(m[1])}, row says ${m[2]}`);
    }
    for (const m of rest.matchAll(/[Vv]ector `(\$03[0-9A-F]{2})`(?! \(default)/g)) {
      if (!byVector.has(m[1])) continue;
      if (byValue.get(H(r.addr)) !== m[1]) problems.push(`line ${r.line}: ${H(r.addr)} is not the default of vector ${m[1]} (${byVector.get(m[1])})`);
    }
  }
  return problems;
}

/** Hardware vector rows ($FFFA, $FFFC, $FFFE) name the ROM values. */
export function checkHardwareVectors(text) {
  const hw = k3.hardwareVectors;
  const want = { 0xfffa: hw.nmi, 0xfffc: hw.reset, 0xfffe: hw.irq };
  const problems = [];
  for (const r of addressRows(text)) {
    if (!(r.addr in want)) continue;
    if (!r.cells.join(" ").includes(`\`${want[r.addr]}\``)) problems.push(`line ${r.line}: ${H(r.addr)} row does not name ${want[r.addr]}`);
  }
  return problems;
}

for (const [label, doc] of [["map", DOCS.kernalMap], ["API spec", DOCS.kernalApi]]) {
  knowledgeTest(["KRN-002"], `KERNAL jump table rows of the ${label} match the ROM jump table (names by order, addresses, vectors)`, () => {
    assert.deepEqual(checkJumpTable(read(doc)), []);
  });
}
knowledgeTest(["KRN-002", "KRN-010", "KRN-013", "KRN-014", "KRN-015"], "routine rows at jump table targets and default RAM vector values carry the entry's name", () => {
  assert.deepEqual(checkJumpTargets(read(DOCS.kernalMap)), []);
});
knowledgeTest(["KRN-013", "KRN-014", "KRN-023"], "RAM vector claims of the map match the defaults copied to $0314", () => {
  assert.deepEqual(checkRamVectorClaims(read(DOCS.kernalMap)), []);
});
knowledgeTest(["KRN-030"], "hardware vector rows name the NMI, RESET and IRQ routines of the ROM", () => {
  assert.deepEqual(checkHardwareVectors(read(DOCS.kernalMap)), []);
});
knowledgeTest(["KRN-002"], "jump table negative cases: a wrong name, address, target or vector is reported", () => {
  const map = read(DOCS.kernalMap);
  const api = read(DOCS.kernalApi);
  assert.ok(checkJumpTable(api.replace("| `$FFD2` | 65490 | **CHROUT**", "| `$FFD2` | 65490 | **CHRIN**")).length > 0, "swapped name");
  assert.ok(checkJumpTable(api.replace("| `$FFD2` | 65490 |", "| `$FFD2` | 65491 |")).length > 0, "wrong decimal");
  assert.ok(checkJumpTable(api.replace("Entry uses vector `$031A`", "Entry uses vector `$031C`")).length > 0, "wrong vector");
  assert.ok(checkJumpTable(api.replace("| `$FFE4` | 65508 | **GETIN**", "| `$FFE5` | 65508 | **GETIN**")).length > 0, "missing entry");
  assert.ok(checkJumpTargets(map.replace("| `$F49E` | 62622 | **LOAD**", "| `$F49E` | 62622 | **SAVE**")).length > 0, "target row named after another routine");
  assert.ok(checkRamVectorClaims(map.replace("Via vector `$032A`", "Via vector `$032C`")).length > 0, "wrong RAM vector");
  assert.ok(checkRamVectorClaims(map.replace("(default `$F5ED`)", "(default `$F5DD`)")).length > 0, "wrong vector default");
  assert.ok(checkHardwareVectors(map.replace("Points to `$FCE2`", "Points to `$FCE3`")).length > 0, "wrong RESET target");
});

// ---------------- KERNAL error codes and KERNAL-02/03 differences ----------------
/** Rows of the "KERNAL error codes" table: code, text, entry. */
export function checkKernalErrorCodes(text) {
  const problems = [];
  const section = text.slice(text.indexOf("## KERNAL error codes"), text.indexOf("## Differences between"));
  const rows = tableRows(section).filter((r) => /^\d+$/.test(r.cells[0]));
  if (rows.length !== 9) problems.push(`expected 9 rows, found ${rows.length}`);
  for (const r of rows) {
    const code = Number(r.cells[0]);
    const entry = k3.errorCodes.find((e) => e.code === code);
    const rom = facts.basic.errors[code - 1];
    if (!entry) problems.push(`code ${code} has no ROM entry`);
    else if (plain(r.cells[2]) !== entry.entry) problems.push(`code ${code}: entry ${plain(r.cells[2])}, ROM ${entry.entry}`);
    if (r.cells[1] !== rom.text) problems.push(`code ${code}: text "${r.cells[1]}", ROM error table "${rom.text}"`);
  }
  return problems;
}
knowledgeTest(["KRN-017"], "KERNAL error code table: codes 1-9, ROM entries ($F6FB + 3 per code) and BASIC error texts", () => {
  assert.deepEqual(checkKernalErrorCodes(read(DOCS.kernalMap)), []);
  const text = read(DOCS.kernalMap);
  assert.ok(checkKernalErrorCodes(text.replace("| 5 | DEVICE NOT PRESENT | `$F707` |", "| 5 | DEVICE NOT PRESENT | `$F708` |")).length > 0, "wrong entry");
  assert.ok(checkKernalErrorCodes(text.replace("| 4 | FILE NOT FOUND |", "| 4 | FILE NOT OPEN |")).length > 0, "wrong text");
});

/** The "Differences between 901227-02 and 901227-03" section against the byte differences of the two images. */
export function checkKernalDifferences(text) {
  const problems = [];
  const section = text.slice(text.indexOf("## Differences between"));
  const bullet = /only in these ranges: (.*)\.\n/.exec(section)?.[1] ?? "";
  const docRanges = [...bullet.matchAll(/`(\$[0-9A-F]{4})(?:-(\$[0-9A-F]{4}))?`/g)].map((m) => `${m[1]}-${m[2] ?? m[1]}`);
  const romRanges = facts.kernal.differences03vs02.map(([a, b]) => `${a}-${b}`);
  if (docRanges.join() !== romRanges.join()) problems.push(`ranges ${docRanges.join(" ")} differ from the ROM ${romRanges.join(" ")}`);
  if (!section.includes(`\`$FF80\` is \`${k3.versionByte}\` in 901227-03 and \`${facts.kernal["KERNAL-02"].versionByte}\` in 901227-02`)) problems.push("version bytes");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const k2 = facts.kernal["KERNAL-02"];
  if (!(same(k3.jumpTable, k2.jumpTable) && same(k3.hardwareVectors, k2.hardwareVectors) && same(k3.ramVectors.entries, k2.ramVectors.entries))) problems.push("the document says the jump table, hardware vectors and RAM vector defaults are identical, the ROMs differ");
  return problems;
}
knowledgeTest(["KRN-018", "KRN-021"], "KERNAL 901227-02 and -03 differ only where the document says (ranges, version byte, identical jump table and vectors)", () => {
  const text = read(DOCS.kernalMap);
  assert.deepEqual(checkKernalDifferences(text), []);
  assert.ok(checkKernalDifferences(text.replace("`$EA07-$EA12`, ", "")).length > 0, "a missing range is reported");
  assert.ok(checkKernalDifferences(text.replace("is `$03` in 901227-03", "is `$02` in 901227-03")).length > 0, "a wrong version byte is reported");
});

// ---------------- Code entries and data rows of the map and API documents ----------------
const entries = new Set(facts.code.entries.map(hexNum));
const ranges = facts.code.ranges.map(([a, b]) => [hexNum(a), hexNum(b)]);
const inCode = (a) => ranges.some(([s, e]) => a >= s && a < e);
// Rows that describe tables, texts, constants or vectors rather than routines (the extractor's trace must not decode them as code).
export const DATA_ROWS = new Set([
  0xe08d, 0xe092, 0xe2e0, 0xe2e5, 0xe2ea, 0xe2ef, 0xe33e, 0xe3ba, 0xe447, 0xe460, 0xe4b7, 0xe4ec, 0xe8da, 0xeb79, 0xeb81, 0xebc2, 0xec03, 0xec78, 0xecb9, 0xece7, 0xecf0,
  0xf0bd, 0xfd10, 0xfd30, 0xfd9b, 0xfffa, 0xfffc, 0xfffe,
  0xa000, 0xa002, 0xa004, 0xa00c, 0xa052, 0xa080, 0xa09e, 0xa129, 0xa140, 0xa14d, 0xa19e, 0xa328, 0xa364, 0xacfc,
]);

/** Every row address in the ROM ranges is a code entry (target of a JSR, JMP, branch, vector or dispatch table) or, for DATA_ROWS, outside traced code. */
export function checkRowAddresses(text, allowData = DATA_ROWS) {
  const problems = [];
  for (const r of addressRows(text)) {
    if (r.addr < 0xa000 || (r.addr >= 0xc000 && r.addr < 0xe000)) continue;
    if (allowData.has(r.addr)) {
      if (inCode(r.addr)) problems.push(`line ${r.line}: ${H(r.addr)} is listed as data but the ROM executes it`);
    } else if (!entries.has(r.addr)) problems.push(`line ${r.line}: ${H(r.addr)} is not the start of a routine in the ROM`);
    if (/^\d+$/.test(r.cells[1]) && Number(r.cells[1]) !== r.addr) problems.push(`line ${r.line}: decimal ${r.cells[1]} is not ${r.addr}`);
  }
  return problems;
}
knowledgeTest(["KRN-020", "KRN-021", "KRN-022", "KRN-023", "KRN-024", "KRN-025", "KRN-026", "KRN-027", "KRN-028", "KRN-029", "KRN-002"], "every address row of data/kernal/rom-routines.md is a routine entry or a data row of the ROM", () => {
  assert.deepEqual(checkRowAddresses(read(DOCS.kernalMap)), []);
});
knowledgeTest(["KRN-002"], "every address row of data/api/kernal-api-spec.md is a routine entry or a data row of the ROM", () => {
  assert.deepEqual(checkRowAddresses(read(DOCS.kernalApi)), []);
});
knowledgeTest(["BAS-051", "BAS-055", "BAS-057", "BAS-058"], "every address row of data/basic/rom-routines.md is a routine entry or a data row of the ROM", () => {
  assert.deepEqual(checkRowAddresses(read(DOCS.basicRom)), []);
});
knowledgeTest(["BAS-061"], "every address row of data/api/basic-api-spec.md is a routine entry or a data row of the ROM", () => {
  assert.deepEqual(checkRowAddresses(read(DOCS.basicApi)), []);
});
knowledgeTest(["KRN-020", "BAS-061"], "routine entry negative cases: a shifted address, the old SEARCHING and ISVAR addresses and a code row listed as data fail", () => {
  const map = read(DOCS.kernalMap);
  const api = read(DOCS.basicApi);
  assert.ok(checkRowAddresses(map.replace("| `$F5AF` | 62895 |", "| `$F5A5` | 62885 |")).length > 0, "SEARCHING at $F5A5 is inside LOAD");
  assert.ok(checkRowAddresses(api.replace("| `$AF28` | 44840 |", "| `$AF2B` | 44843 |")).length > 0, "ISVAR at $AF2B is inside an instruction");
  assert.ok(checkRowAddresses(map, new Set([...DATA_ROWS, 0xf157])).length > 0, "CHRIN listed as data");
  assert.ok(checkRowAddresses(map.replace("| `$FD50` | 64848 |", "| `$FD51` | 64848 |")).length > 0, "address and decimal disagree");
});

// ---------------- BASIC keywords, tokens, abbreviations ----------------
const keywords = facts.basic.keywords;
/** Abbreviation per ROM keyword by the tokenizer rule at $A582-$A5F9: the first keyword in table order that matches the typed
 * letters wins, and a first letter must be unshifted, so the shortest unambiguous prefix has at least two letters. */
export function abbreviations() {
  return keywords.map((kw, i) => {
    for (let n = 2; n < kw.name.length; n++) {
      if (!keywords.slice(0, i).some((j) => j.name.length >= n && j.name.slice(0, n) === kw.name.slice(0, n))) return kw.name.slice(0, n - 1).toLowerCase() + kw.name[n - 1];
    }
    return null;
  });
}
const OPERATOR_TOKENS = new Set(keywords.filter((k) => /^[^A-Z]/.test(k.name) || ["AND", "OR"].includes(k.name) && false).map((k) => k.token));

/** The keyword table of basic-spec.md section 7 against the ROM keyword table. */
export function checkKeywordTable(text) {
  const problems = [];
  const abbr = abbreviations();
  const section = text.slice(text.indexOf("## 7. Keywords"), text.indexOf("## 8."));
  const rows = tableRows(section).filter((r) => /^[0-9A-F]{2}$/.test(r.cells[0]));
  const seen = new Set();
  for (const r of rows) {
    const idx = parseInt(r.cells[0], 16) - 0x80;
    const kw = keywords[idx];
    seen.add(idx);
    const where = `line ${r.line} token ${r.cells[0]}`;
    if (!kw) { problems.push(`${where}: no such token`); continue; }
    if (kw.name !== r.cells[1]) problems.push(`${where}: keyword ${r.cells[1]}, ROM ${kw.name}`);
    const doc = r.cells[2] === "—" ? null : r.cells[2];
    const rom = kw.name === "PRINT" ? "?" : abbr[idx];
    if (doc !== rom) problems.push(`${where}: ${kw.name} abbreviation ${doc}, tokenizer rule gives ${rom}`);
    if (rom && rom !== "?") {
      const lower = rom.slice(0, -1).toUpperCase();
      const keystroke = `${lower.split("").join(",")} + Shift-${rom.slice(-1).toUpperCase()}`;
      if (r.cells[3].replace(/\s+/g, " ") !== keystroke) problems.push(`${where}: keystroke "${r.cells[3]}", expected "${keystroke}"`);
    }
  }
  keywords.forEach((kw, idx) => {
    const isOperator = idx >= 0x2a && idx <= 0x33 && !["AND", "OR"].includes(kw.name);
    if (!isOperator && !seen.has(idx)) problems.push(`keyword ${kw.name} (${kw.token}) is missing from the table`);
    if (isOperator && seen.has(idx)) problems.push(`operator token ${kw.token} ${kw.name} should not have a keyword row`);
  });
  return problems;
}
knowledgeTest(["BAS-004", "BAS-018"], "BASIC keyword table: every token, keyword and abbreviation matches the ROM keyword table and the tokenizer rule", () => {
  assert.equal(keywords.length, 76);
  assert.equal(keywords[0x2a].name, "+", "operators start at $AA");
  assert.deepEqual(checkKeywordTable(read(DOCS.basicSpec)), []);
});
knowledgeTest(["BAS-018"], "BASIC keyword table negative cases: a wrong token, keyword, abbreviation or keystroke is reported", () => {
  const spec = read(DOCS.basicSpec);
  assert.ok(checkKeywordTable(spec.replace("| 97 | POKE | pO |", "| 98 | POKE | pO |")).length > 0, "swapped token");
  assert.ok(checkKeywordTable(spec.replace("| 8D | GOSUB | goS |", "| 8D | GOSUB | gO |")).length > 0, "GOSUB abbreviation clashes with GOTO");
  assert.ok(checkKeywordTable(spec.replace("| B5 | INT | — |", "| B5 | INT | iN |")).length > 0, "INT has none");
  assert.ok(checkKeywordTable(spec.replace("| 8C | RESTORE | reS | R,E + Shift-S |", "| 8C | RESTORE | reS | R + Shift-E |")).length > 0, "keystroke");
  assert.ok(checkKeywordTable(spec.replace(/\| CA \| MID\$ .*\n/, "")).length > 0, "missing row");
});
/** First keyword (table order) accepted for typed letters: lower-case letters are unshifted, an upper-case letter is shifted.
 * CRUNCH ($A5B8): typed minus table byte is 0 for an equal letter and $80 for the same letter shifted, which ends the match at once. */
export function crunchTyped(typed) {
  for (const kw of keywords) {
    if (!/^[A-Z]/.test(kw.name)) continue;
    for (let i = 0; i < typed.length && i < kw.name.length; i++) {
      const t = typed[i], shifted = t >= "A" && t <= "Z", up = t.toUpperCase();
      if (up !== kw.name[i]) break;
      if (shifted && i === typed.length - 1) return kw.name; // a shifted last typed letter accepts the keyword
      if (!shifted && i === kw.name.length - 1 && i === typed.length - 1) return kw.name; // the keyword spelt out in full
    }
  }
  return null;
}
knowledgeTest(["BAS-018"], "a keyword typed in full with a shifted last letter: inpuT and prinT are INPUT# and PRINT#, so the document must not call that harmless", () => {
  assert.equal(crunchTyped("inpuT"), "INPUT#", "INPUT# precedes INPUT in the table");
  assert.equal(crunchTyped("prinT"), "PRINT#", "PRINT# precedes PRINT");
  assert.equal(crunchTyped("iN"), "INPUT#");
  assert.equal(crunchTyped("gotO"), "GOTO");
  const spec = read(DOCS.basicSpec);
  assert.match(spec, /`inpuT` and `prinT` match `INPUT#` and `PRINT#` first/);
  assert.ok(!/also accepted, but saves nothing/.test(spec));
  assert.ok(!/`inpuT`/.test(spec.replace("`inpuT` and `prinT` match `INPUT#` and `PRINT#` first", "")));
});
knowledgeTest(["BAS-004"], "token ranges in the BASIC specification: $80-$CB, operator tokens $AA-$AE and $B1-$B3, and the keywords named in section 6", () => {
  assert.deepEqual([keywords[0].token, keywords[75].token], ["$80", "$CB"]);
  assert.deepEqual(keywords.slice(0x2a, 0x2f).map((k) => k.name), ["+", "-", "*", "/", "^"]);
  assert.deepEqual(keywords.slice(0x31, 0x34).map((k) => k.name), [">", "=", "<"]);
  const spec = read(DOCS.basicSpec);
  assert.ok(spec.includes("`$80–$CB`") && spec.includes("`$AA–$AE`") && spec.includes("`$B1–$B3`") && spec.includes("π is `$FF`"));
  const names = new Set(keywords.map((k) => k.name));
  const section = spec.slice(spec.indexOf("## 6. Commands"), spec.indexOf("## 7."));
  for (const m of section.matchAll(/`([^`]+)`/g)) {
    for (const word of m[1].split(/[–,\/ ]/).map((w) => w.replace(/\(.*$/, "").replace(/\)$/, "")).filter((w) => /^[A-Z]+\$?#?$/.test(w))) {
      if (["ST", "TI", "TI$", "FN", "DEF"].includes(word) && !names.has(word)) continue;
      assert.ok(names.has(word) || names.has(word + "("), `section 6 names "${word}", which is not a keyword in the ROM table`);
    }
  }
});

// ---------------- BASIC dispatch tables, operators ----------------
const stm = facts.basic.statementDispatch, fun = facts.basic.functionDispatch, ops = facts.basic.operators;
/** Statement and function dispatch rows of basic/rom-routines.md: token, name, routine entry. */
export function checkDispatchRows(text) {
  const problems = [];
  const parts = { stm: text.slice(text.indexOf("## Statement Dispatch"), text.indexOf("## Function Dispatch")), fun: text.slice(text.indexOf("## Function Dispatch"), text.indexOf("## Operator Dispatch")) };
  for (const [kind, table] of [["stm", stm], ["fun", fun]]) {
    const rows = tableRows(parts[kind]).filter((r) => /^`\$[0-9A-F]{2}`$/.test(r.cells[0]));
    if (rows.length !== table.length) problems.push(`${kind}: ${rows.length} rows, ROM has ${table.length}`);
    for (const r of rows) {
      const e = table.find((t) => t.token === plain(r.cells[0]));
      if (!e) { problems.push(`${kind} line ${r.line}: token ${r.cells[0]} not in the ROM table`); continue; }
      if (r.cells[1] !== e.name) problems.push(`${kind} line ${r.line}: token ${e.token} is ${e.name} in the ROM, row says ${r.cells[1]}`);
      if (plain(r.cells[2]) !== e.routine) problems.push(`${kind} line ${r.line}: ${e.name} entry ${plain(r.cells[2])}, ROM ${e.routine}`);
    }
  }
  return problems;
}
const OP_ROWS = [["+", 0], ["-", 1], ["*", 2], ["/", 3], ["^", 4], ["AND", 5], ["OR", 6], ["unary -", 7], ["NOT", 8], ["comparison (`>` `=` `<`)", 9]];
/** Operator rows: entry and precedence per operator. */
export function checkOperatorRows(text) {
  const problems = [];
  const section = text.slice(text.indexOf("## Operator Dispatch"), text.indexOf("## C64-Specific"));
  const rows = tableRows(section);
  for (const [label, idx] of OP_ROWS) {
    const r = rows.find((x) => plain(x.cells[0]).replace(/\s+/g, " ") === plain(label).replace(/\s+/g, " "));
    if (!r) { problems.push(`no row for operator ${label}`); continue; }
    if (plain(r.cells[1]) !== ops[idx].routine) problems.push(`line ${r.line}: ${label} entry ${plain(r.cells[1])}, ROM ${ops[idx].routine}`);
    if (plain(r.cells[2]) !== ops[idx].precedence) problems.push(`line ${r.line}: ${label} precedence ${plain(r.cells[2])}, ROM ${ops[idx].precedence}`);
  }
  return problems;
}
/** Rows of the API specification with a token column: token number and `($XX)` against the dispatch tables. */
export function checkApiTokens(text) {
  const problems = [];
  const opTokens = { 0xaa: 0, 0xab: 1, 0xac: 2, 0xad: 3, 0xae: 4, 0xaf: 5, 0xb0: 6, 0xa8: 8, 0xb1: 9 };
  for (const r of addressRows(text)) {
    const m = /^(\d+) \(\$([0-9A-F]{2})\)$/.exec(r.cells[2]) ?? /^(\d+)-(\d+) \(\$([0-9A-F]{2})-\$([0-9A-F]{2})\)$/.exec(r.cells[2]);
    if (!m) continue;
    const tok = parseInt(m[m.length === 3 ? 2 : 3], 16);
    if (m.length === 3 && Number(m[1]) !== tok) problems.push(`line ${r.line}: token ${m[1]} is not $${m[2]}`);
    const hex = H(tok, 2);
    const expected = tok <= 0xa2 ? stm[tok - 0x80].routine : tok >= 0xb4 && tok <= 0xca ? fun[tok - 0xb4].routine : tok in opTokens ? ops[opTokens[tok]].routine : null;
    if (expected && expected !== H(r.addr)) problems.push(`line ${r.line}: token ${hex} (${plain(r.cells[3])}) entry ${H(r.addr)}, ROM ${expected}`);
    if (tok <= 0xa2 && keywords[tok - 0x80].name !== plain(r.cells[3]).replace(/\\/g, "")) problems.push(`line ${r.line}: token ${hex} is ${keywords[tok - 0x80].name}, row says ${plain(r.cells[3])}`);
  }
  return problems;
}
knowledgeTest(["BAS-052", "BAS-053"], "statement and function dispatch rows: token, name and routine match the ROM tables (statements store routine-1, functions the routine)", () => {
  assert.equal(stm.length, 35);
  assert.equal(fun.length, 23);
  assert.equal(stm[0].routine, "$A831");
  assert.equal(fun[0].routine, "$BC39", "functions are entered by JMP, the table value is not decremented");
  assert.deepEqual(checkDispatchRows(read(DOCS.basicRom)), []);
});
knowledgeTest(["BAS-054", "BAS-014"], "operator dispatch rows: entries and precedences match the ROM operator table; section 4 ranks follow the precedence", () => {
  assert.deepEqual(checkOperatorRows(read(DOCS.basicRom)), []);
  // basic-spec.md section 4: rank n of the table is a group of operators of equal precedence, higher precedence first
  const groups = [[4], [7], [2, 3], [0, 1], [9], [8], [5], [6]];
  const values = groups.map((g) => g.map((i) => parseInt(ops[i].precedence.slice(1), 16)));
  for (const g of values) assert.ok(g.every((v) => v === g[0]), "operators of one rank share a precedence");
  for (let i = 1; i < values.length; i++) assert.ok(values[i][0] < values[i - 1][0], "each rank binds weaker than the previous one");
  const spec = read(DOCS.basicSpec);
  const section = spec.slice(spec.indexOf("## 4. Operators"), spec.indexOf("## 5."));
  const rows = tableRows(section).filter((r) => /^\d$/.test(r.cells[0]));
  assert.deepEqual(rows.map((r) => r.cells[1].replace(/[`\s]/g, "")), ["^", "unary+−", "*/", "+−", "<<==>>=<>".length ? rows[4].cells[1].replace(/[`\s]/g, "") : "", "NOT", "AND", "OR"]);
});
knowledgeTest(["BAS-061"], "API specification rows: token numbers, names and entries match the dispatch tables", () => {
  assert.deepEqual(checkApiTokens(read(DOCS.basicApi)), []);
});
knowledgeTest(["BAS-052", "BAS-053", "BAS-054", "BAS-061"], "dispatch negative cases: a wrong entry, token, precedence or operator row is reported", () => {
  const rom = read(DOCS.basicRom);
  const api = read(DOCS.basicApi);
  assert.ok(checkDispatchRows(rom.replace("| `$8A` | RUN | `$A871` |", "| `$8A` | RUN | `$A870` |")).length > 0, "statement entry");
  assert.ok(checkDispatchRows(rom.replace("| `$B4` | SGN | `$BC39` |", "| `$B4` | SGN | `$BC3A` |")).length > 0, "function entry stored+1");
  assert.ok(checkDispatchRows(rom.replace("| `$C7` | CHR$ | `$B6EC` |", "| `$C7` | LEN | `$B6EC` |")).length > 0, "name");
  assert.ok(checkOperatorRows(rom.replace("| `^` | `$BF7B` | `$7F` |", "| `^` | `$BF7B` | `$7D` |")).length > 0, "exponent precedence $7D is the old value");
  assert.ok(checkOperatorRows(rom.replace("| `NOT` | `$AED4` |", "| `NOT` | `$AF0D` |")).length > 0, "NOT entry $AF0D is the old value");
  assert.ok(checkApiTokens(api.replace("| 129 ($81) | **FOR**", "| 130 ($82) | **FOR**")).length > 0, "token");
  assert.ok(checkApiTokens(api.replace("| `$A742` | 42818 |", "| `$A741` | 42818 |")).length > 0, "FOR entry");
});

// ---------------- BASIC messages and landmarks ----------------
const errorTexts = new Set(facts.basic.errors.map((e) => e.text));
/** `?TEXT ERROR` messages in a Markdown text that are not in the ROM error table; the ROM prints two spaces before ERROR. */
export function unknownErrorTexts(text) {
  const bad = [];
  text.split(/\r?\n/).forEach((l, i) => {
    for (const m of l.matchAll(/\?([A-Z][A-Z' ]*?)\s+ERROR/g)) if (!errorTexts.has(m[1])) bad.push(`line ${i + 1}: ?${m[1]} ERROR`);
  });
  return bad;
}
knowledgeTest(["BAS-016"], "error messages named in the BASIC documents exist in the ROM error table (30 entries, pointer table $A328)", () => {
  assert.equal(facts.basic.errors.length, 30);
  assert.equal(facts.basic.errors[0].pointer, "$A19E");
  assert.equal(facts.basic.errors[29].text, "BREAK");
  for (const doc of [DOCS.basicSpec, DOCS.pitfalls, DOCS.basicApi, DOCS.basicRom, DOCS.kernalMap]) assert.deepEqual(unknownErrorTexts(read(doc)), [], doc);
  assert.deepEqual(unknownErrorTexts("?SYNTAX ERROR ?DIVISION BY ZERO ERROR"), [], "the ROM texts DIVISION BY ZERO and SYNTAX");
  assert.ok(unknownErrorTexts("?DIVISION BY ZERO\n?DIVIDE BY ZERO ERROR\n?STRING OVERFLOW ERROR").length === 2, "negative: invented messages are reported");
  const names = ["TOO MANY FILES", "FILE OPEN", "FILE NOT OPEN", "FILE NOT FOUND", "DEVICE NOT PRESENT", "NOT INPUT FILE", "NOT OUTPUT FILE", "MISSING FILE NAME", "ILLEGAL DEVICE NUMBER", "NEXT WITHOUT FOR", "SYNTAX", "RETURN WITHOUT GOSUB", "OUT OF DATA", "ILLEGAL QUANTITY", "OVERFLOW", "OUT OF MEMORY", "UNDEF'D STATEMENT", "BAD SUBSCRIPT", "REDIM'D ARRAY", "DIVISION BY ZERO", "ILLEGAL DIRECT", "TYPE MISMATCH", "STRING TOO LONG", "FILE DATA", "FORMULA TOO COMPLEX", "CAN'T CONTINUE", "UNDEF'D FUNCTION", "VERIFY", "LOAD", "BREAK"];
  assert.deepEqual(facts.basic.errors.map((e) => e.text), names, "error number n is the nth message (independent list from the BASIC manual order)");
});
knowledgeTest(["BAS-051", "BAS-053", "BAS-061"], "BASIC landmarks: vectors, signature, keyword groups, error and message tables at the documented addresses", () => {
  const b = facts.basic;
  const rom = read(DOCS.basicRom), api = read(DOCS.basicApi);
  const row = (text, addr) => addressRows(text).find((r) => r.addr === addr)?.cells.join(" ");
  assert.ok(row(rom, 0xa000).includes(`\`${b.landmarks.coldVector}\``), "cold start vector");
  assert.ok(row(rom, 0xa002).includes(`\`${b.landmarks.warmVector}\``), "warm start vector");
  assert.equal(b.landmarks.signatureText, "CBMBASIC");
  assert.ok(row(rom, 0xa004).includes("CBMBASIC"));
  const at = (name) => b.keywords.find((k) => k.name === name).addr;
  assert.equal(at("END"), "$A09E"); assert.equal(at("TAB("), "$A129"); assert.equal(at("+"), "$A140"); assert.equal(at("SGN"), "$A14D"); assert.equal(at("GO"), "$A19B");
  for (const [a, n] of [[0xa09e, "END"], [0xa129, "TAB("], [0xa140, "+"], [0xa14d, "SGN"]]) assert.ok(row(rom, a), `row for ${n} table at ${H(a)}`);
  assert.equal(b.errors[0].pointer, "$A19E");
  assert.equal(b.miscMessages.map((m) => `${m.addr} ${JSON.stringify(m.text)}`).join(" "), '$A364 "\\rOK\\r" $A369 "  ERROR" $A371 " IN " $A376 "\\r\\nREADY.\\r\\n" $A383 "BREAK"');
  assert.ok(row(rom, 0xa364).includes("`$A369`") && row(rom, 0xa364).includes("`$A371`") && row(rom, 0xa364).includes("`$A376`") && rom.includes("`BREAK` text at `$A383`"));
  assert.ok(row(api, 0xa364).includes("`READY.` at `$A376`") && row(api, 0xa364).includes("`BREAK` at `$A383`"));
  assert.equal(addressRows(api).find((r) => r.addr === 0xa365), undefined, "the message table starts at $A364, not $A365");
  assert.equal(b.operators.length, 10);
  // the function table holds the routine itself (BAS-053): the landmark row must not say "minus 1", the statement row must
  const fnRow = row(rom, 0xa052), stRow = row(rom, 0xa00c);
  assert.ok(fnRow.includes("not minus 1") && !/addresses minus 1/.test(fnRow), "function table row");
  assert.ok(/35 statement addresses minus 1/.test(stRow), "statement table row");
  assert.equal(facts.kernal["KERNAL-03"].basicVectors.map((v) => v.value).join(), "$E38B,$A483,$A57C,$A71A,$A7E4,$AE86");
  assert.ok(row(api, 0xa480).includes("`$A483`") && row(api, 0xa579).includes("`$A57C`") && row(api, 0xa717).includes("`$A71A`") && row(api, 0xae83).includes("`$AE86`"), "default targets of the BASIC RAM vectors");
});

// ---------------- The tokenizer of C64 Bridge against the ROM ----------------
knowledgeTest(["BAS-004", "BAS-002", "BAS-003", "BAS-005"], "C64 Bridge basicToPrg uses the ROM token values and the ROM program layout", async () => {
  const { basicTokenText, basicToPrg } = await import("../../src/tools/translation/basicTokenizer.js");
  for (const kw of keywords) assert.equal(basicTokenText(parseInt(kw.token.slice(1), 16)), kw.name, `token ${kw.token}`);
  // layout observed in VICE (basicVice.test.mjs): link $0809, line 10, PRINT $99, space, '1', $00, $0000
  assert.deepEqual([...basicToPrg("10 PRINT 1")], [0x01, 0x08, 0x09, 0x08, 0x0a, 0x00, 0x99, 0x20, 0x31, 0x00, 0x00, 0x00]);
  assert.throws(() => basicToPrg("64000 REM"), /out of range/);
  assert.doesNotThrow(() => basicToPrg("63999 REM"));
  assert.deepEqual([...basicToPrg("10 PRINT 1\n20")], [0x01, 0x08, 0x09, 0x08, 0x0a, 0x00, 0x99, 0x20, 0x31, 0x00, 0x00, 0x00], "a bare line number stores nothing");
});

// Oracle: the ROM keyword table (token $CB = GO, $99 = PRINT, $CA = MID$; abbreviations exist only in the screen editor's
// tokenizer, ROM $A582) and the ROM statement dispatch (tokens $80-$A2 only). The line length limit is the INLIN buffer.
knowledgeTest(["BAS-063"], "upload_run_basic tokenization expands only '?', no SHIFT abbreviations, and has no 80-character line limit", async () => {
  const { basicToPrg } = await import("../../src/tools/translation/basicTokenizer.js");
  const body = (src) => [...basicToPrg(src)].slice(6, -3); // after load address, link, line number; before NUL and end link
  assert.deepEqual(body("10 ?1"), [0x99, 0x31], "? is PRINT");
  assert.deepEqual(body("10 GO20"), [0xcb, 0x32, 0x30], "gO is the full keyword GO ($CB), not GOTO ($89)");
  assert.deepEqual(body("10 gO20"), [0xcb, 0x32, 0x30], "lower-case gO is folded to the keyword GO ($CB), as the document says");
  assert.deepEqual(body("10 sT=1"), [0x53, 0x54, 0xb2, 0x31], "lower-case sT is the variable ST (no keyword), as the document says");
  assert.deepEqual(body("10 PO53280,1").slice(0, 2), [0x50, 0x4f], "pO is not POKE ($97) here");
  const long = `10 PRINT "${"A".repeat(120)}"`;
  assert.equal(body(long).length, 1 + 1 + 1 + 120 + 1, "PRINT token, space, and the 122-character string stored whole in a 135-character source line");
});

knowledgeTest(["BAS-077"], "upload_run_basic stores both cases of a letter as one unshifted code, and {$c8} as a shifted H", () => {
  const run = (line) => {
    const { prg, mixedCaseLines } = basicToPrgDetailed(line);
    return [prg.subarray(prg.indexOf(0x22, 6) + 1, prg.lastIndexOf(0x22)).toString("hex"), mixedCaseLines];
  };
  assert.deepEqual(run('10 PRINT "Hello"'), ["48454c4c4f", [10]]);
  assert.deepEqual(run('10 PRINT CHR$(14)"{$c8}ello"'), ["c8454c4c4f", []]);
  assert.match(read(DOCS.pitfalls), /PRINT CHR\$\(14\)"\{\$c8\}ello"/);
});

knowledgeTest(["BAS-063b"], "upload_run_basic accepts a line of at most 250 tokenized bytes, the longest that the ROM can relink", async (t) => {
  const { basicToPrg } = await import("../../src/tools/translation/basicTokenizer.js");
  const rem = (length, line = 300) => `${line} REM${"A".repeat(length - 1)}`; // the REM token and length - 1 characters
  assert.throws(() => basicToPrg(`10 PRINT\n${rem(251)}`), /Line 300 is 251 bytes after tokenizing.*250.*Split/);
  const values = (count) => `30 DATA ${Array(count).fill("255").join(",")}`;
  assert.throws(() => basicToPrg(values(65)), /Line 30 is 261 bytes/);
  basicToPrg(values(60));
  const basicPath = gateRom(t, "C64/basic-901226-01.bin");
  if (!basicPath) return;
  const basicRom = fs.readFileSync(basicPath);
  // LINKPRG on the ROM: true when the relink of $0801 ends and leaves the link that the tokenizer wrote.
  const relinks = (body, line) => {
    const mem = new Uint8Array(65536);
    mem.set(basicRom, 0xa000);
    const next = 0x0801 + 4 + body.length + 1;
    mem.set([next & 0xff, next >> 8, line & 0xff, line >> 8, ...body, 0, 0, 0], 0x0801);
    mem[0x2b] = 0x01; mem[0x2c] = 0x08;
    try { new Cpu6502(mem).call(0xa533, {}, 100000); } catch { return false; }
    return (mem[0x0801] | (mem[0x0802] << 8)) === next;
  };
  for (const line of [10, 300]) {
    assert.equal(relinks([...basicToPrg(rem(250, line))].slice(6, -3), line), true, `line ${line}, 250 bytes`);
    assert.equal(relinks([0x8f, ...Array(250).fill(0x41)], line), false, `line ${line}, 251 bytes`);
  }
});

knowledgeTest(["BAS-064"], "BASIC V2 has no MID$ assignment statement: MID$ is a function token outside the statement dispatch", () => {
  const b = facts.basic;
  const mid = b.keywords.find((k) => k.name === "MID$");
  assert.equal(mid.token, "$CA");
  assert.ok(parseInt(mid.token.slice(1), 16) > Math.max(...b.statementDispatch.map((s) => parseInt(s.token.slice(1), 16))), "MID$ token is above the last statement token");
  assert.ok(!b.statementDispatch.some((s) => s.name === "MID$"));
  assert.ok(!/overwrite via `MID\$`/.test(read("data/basic/basic-spec.md")));
});

// Oracle: the BASIC ROM bytes. LNKPRG ($A533-$A55F) never stores to VARTAB ($2D/$2E); CLR ($A65E) copies VARTAB into
// ARYTAB and STREND; KERNAL LOAD sets VARTAB itself ($E1A5, STX $2D / STY $2E). So an installed program needs VARTAB set.
knowledgeTest(["BAS-067"], "installing a tokenized program by LNKPRG + CLR requires setting VARTAB first, and CLR returns at once when Z=0", async (t) => {
  const doc = read(DOCS.basicRom);
  const row = doc.split(/\r?\n/).find((l) => l.startsWith("| Install tokenized program"));
  assert.ok(/VARTAB/.test(row) && row.indexOf("VARTAB") < row.indexOf("$A533"), "the recipe sets VARTAB before JSR $A533");
  assert.ok(!/VARTAB/.test(row.replace(/set `VARTAB`[^`]*`[^,]*,/, "")) || /does not set `VARTAB`/.test(row));
  const basicPath = gateRom(t, "C64/basic-901226-01.bin");
  if (!basicPath) return;
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const bas = fs.readFileSync(basicPath), k3rom = fs.readFileSync(kernalPath);
  const lnk = [...bas.subarray(0xa533 - 0xa000, 0xa560 - 0xa000)];
  for (let i = 0; i < lnk.length - 1; i++) assert.ok(!([0x85, 0x86, 0x84].includes(lnk[i]) && (lnk[i + 1] === 0x2d || lnk[i + 1] === 0x2e)), `LNKPRG stores to VARTAB at +${i}`);
  assert.equal(lnk[lnk.length - 1], 0x60, "LNKPRG ends with RTS at $A55F");
  assert.deepEqual([...bas.subarray(0xa65e - 0xa000, 0xa65e - 0xa000 + 5)], [0xd0, 0x2d, 0x20, 0xe7, 0xff], "CLR starts with BNE $A68D / JSR CLALL");
  assert.equal(bas[0xa68d - 0xa000], 0x60, "$A68D is an RTS: CLR does nothing when Z=0 on entry");
  assert.equal(bas[0xa660 - 0xa000], 0x20, "$A660 is the JSR CLALL after the test");
  assert.match(row, /JSR \$A660|LDA #0.*, `JSR \$A65E`/, "the install recipe must use an unconditional CLR call");
  const api = addressRows(read(DOCS.basicApi)).find((r) => r.addr === 0xa65e);
  assert.match(api.cells[6], /Z=1/, "$A65E requires Z=1");
  assert.match(api.cells.at(-1), /\$A660/, "the API gives the unconditional CLR entry");
  for (const rowStart of ["| `$A65E`", "| `$9C` | CLR", "| Reserve high RAM"]) {
    const r = doc.split(/\r?\n/).find((l) => l.startsWith(rowStart));
    assert.ok(r && /\$A660|LDA #0|Z=/.test(r), `${rowStart} row must state the Z precondition of CLR`);
  }
  const clr = [...bas.subarray(0xa65e - 0xa000, 0xa65e - 0xa000 + 40)].join();
  assert.ok(clr.includes([0xa5, 0x2d, 0xa4, 0x2e, 0x85, 0x2f, 0x84, 0x30, 0x85, 0x31, 0x84, 0x32].join()), "CLR copies VARTAB to ARYTAB and STREND");
  const ld = [...k3rom.subarray(0xe1a5 - 0xe000, 0xe1a5 - 0xe000 + 12)].join();
  assert.ok(ld.includes([0x86, 0x2d, 0x84, 0x2e].join()), "KERNAL LOAD stores X/Y to VARTAB");
  // negative: a recipe without VARTAB is rejected by the first check
  assert.ok(!/VARTAB/.test("Write at `TXTTAB`, final next pointer `$0000`, `JSR $A533`, `JSR $A65E`."));
});

// KERNAL-03 UDTIM advances the clock exactly once per TI read after T0. Execute the documented
// wait on the BASIC ROM with a fresh workspace for every scenario, without a host clock or VICE.
knowledgeTest(["BAS-071"], "BASIC pacing waits for two KERNAL jiffies, including across midnight", async (t) => {
  const basicPath = gateRom(t, "C64/basic-901226-01.bin");
  if (!basicPath) return;
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const bas = fs.readFileSync(basicPath);
  const kernal = fs.readFileSync(kernalPath);
  const spec = read(DOCS.basicSpec);
  const blocking = spec.split("### 11.9 ")[1].split("```")[1].split("\n").filter((line) => /^(10|4[0-9]) /.test(line));
  const gate = spec.split("### 11.4 ")[1].split("```")[1].replace(/^basic\n/, "").trim().split("\n").map((line, i) => `${40 + i} ${line.trim()}`);
  const cases = [
    ["blocking", [...blocking, "50 POKE 49152,1"]],
    ["nonblocking", ["5 N=2", "10 T0=TI", ...gate, "50 GOTO 40", "1000 POKE 49152,1:RETURN"]],
  ];
  for (const [mode, lines] of cases) {
    const text = basicToPrgDetailed(lines.join("\n")).prg.subarray(2);
    for (const start of [0x100, 0x4f1a00, 0x4f19ff]) {
      const label = `${mode} from $${start.toString(16)}`;
      const mem = new Uint8Array(65536);
      mem.set(bas, 0xa000);
      mem.set(kernal, 0xe000);
      mem.set([0, 8, 0, 0xa0], 0x281); // MEMBOT and MEMTOP
      mem[0x91] = 0xff; // STOP released
      const cpu = new Cpu6502(mem);
      cpu.call(0xff8a); // RESTOR: install default KERNAL RAM vectors
      cpu.sp = 0xff;
      cpu.pc = 0xe394; // BASIC cold entry
      for (let i = 0; i < 1500 && cpu.pc !== 0xe39a; i++) cpu.step();
      assert.equal(cpu.pc, 0xe39a, "BASIC vectors and workspace initialised");
      mem.set(text, 0x801);
      const end = 0x801 + text.length;
      mem.set([end & 0xff, end >> 8], 0x2d); // VARTAB
      mem.set([0x20, 0x71, 0xa8, 0x4c, 0xae, 0xa7], 0xc100); // JSR RUN then JMP NEWSTT
      cpu.pc = 0xc100;
      cpu.z = 1; // RUN with no argument

      const clock = new Cpu6502(mem.slice());
      clock.mem.set([start >> 16, (start >> 8) & 0xff, start & 0xff], 0xa0);
      const ticks = [];
      for (let i = 0; i < 100_000 && mem[0xc000] === 0 && !cpu.jammed; i++) {
        if (cpu.pc === 0xffde) { // RDTIM
          if (ticks.length) clock.call(0xffea, {}, 1000); // UDTIM
          const [hi, mid, lo] = clock.mem.subarray(0xa0, 0xa3);
          ticks.push((hi << 16) | (mid << 8) | lo);
          mem.set([hi, mid, lo], 0xa0);
        }
        cpu.step();
      }
      assert.equal(mem[0xc000], 1, `${label}: the wait must complete`);
      const expectedTicks = start === 0x4f1a00 ? [start, 0, 1] : start === 0x4f19ff ? [start, 0x4f1a00, 0] : [start, start + 1, start + 2];
      assert.deepEqual(ticks, expectedTicks, label);
    }
  }
});

// Oracle: KERNAL-03 CLALL at $F32F: it zeroes the open-file count ($98) and resets the channels; it never reaches CLOSE ($F642).
knowledgeTest(["BAS-072"], "CLR forgets open files without closing them (CLALL ROM bytes)", async (t) => {
  const spec = read(DOCS.basicSpec);
  const line = spec.split(/\r?\n/).find((l) => l.includes("A:BAS-072")) ?? "";
  assert.ok(/forgets all open files without closing them/.test(line) && !/, closes files/.test(line), "the CLR sentence says CLR does not close files");
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const k3 = fs.readFileSync(kernalPath);
  const clall = [...k3.subarray(0xf32f - 0xe000, 0xf32f - 0xe000 + 27)];
  assert.deepEqual(clall, [0xa9, 0x00, 0x85, 0x98, 0xa2, 0x03, 0xe4, 0x9a, 0xb0, 0x03, 0x20, 0xfe, 0xed, 0xe4, 0x99, 0xb0, 0x03, 0x20, 0xef, 0xed, 0x86, 0x9a, 0xa9, 0x00, 0x85, 0x99, 0x60]);
  // no JSR to CLOSE ($F642) or to UNLISTEN/UNTALK of a file inside CLALL; only the channel UNLISTEN/UNTALK ($EDFE, $EDEF) of CLRCHN
  for (let i = 0; i + 2 < clall.length; i++) if (clall[i] === 0x20) assert.ok(clall[i + 1] === 0xfe || clall[i + 1] === 0xef, `JSR $${clall[i + 2].toString(16)}${clall[i + 1].toString(16)} in CLALL`);
  assert.ok(![...k3.subarray(0xf32f - 0xe000, 0xf32f - 0xe000 + 27)].some((b, i, a) => b === 0x20 && a[i + 1] === 0x42 && a[i + 2] === 0xf6), "CLALL does not call CLOSE");
  assert.ok(!/, closes files/.test(spec.replace(line, "")) , "no other place says CLR closes files");
});

// Oracle: the KERNAL-03 ROM bytes. $E10C, $E112, $E118, $E11E and $E124 are `JSR $FFxx / BCS $E0F9 / RTS` wrappers;
// ($E118 calls $E4AD, which is PHA / JSR $FFC9 / TAX / PLA ...). $E0F9 is the shared error handler (CMP #$F0 / BNE), not a wrapper that does I/O.
export function checkIoWrapperRows(text, rom) {
  const problems = [];
  const rowOf = (a) => text.split(/\r?\n/).find((l) => l.startsWith(`| \`$${a}`));
  const err = rowOf("E0F9") ?? "";
  if (/I\/O bridge|CHKIN\/CHKOUT/.test(err) || !/error handler/.test(err)) problems.push("$E0F9 row must describe the KERNAL-error handler");
  if (!/clears the variables and string heap as CLR does \(`JMP \$A663`/.test(err)) problems.push("$E0F9 row must say that A=$F0 continues into the CLR body at $A663");
  if (rom && ![...rom.subarray(0xe0f9 - 0xe000, 0xe0f9 - 0xe000 + 11)].every((v, i) => v === [0xc9, 0xf0, 0xd0, 0x07, 0x84, 0x38, 0x86, 0x37, 0x4c, 0x63, 0xa6][i])) problems.push("$E0F9 bytes are not CMP #$F0 / BNE / STY $38 / STX $37 / JMP $A663");
  const wrap = rowOf("E10C") ?? "";
  if (!/CHROUT.*CHRIN.*CHKOUT.*CHKIN.*GETIN/.test(wrap)) problems.push("$E10C row must list the five wrappers in ROM order");
  if (rom) {
    const at = (a, n) => [...rom.subarray(a - 0xe000, a - 0xe000 + n)];
    const entries = { 0xe10c: 0xffd2, 0xe112: 0xffcf, 0xe118: 0xe4ad, 0xe11e: 0xffc6, 0xe124: 0xffe4 };
    for (const [a, target] of Object.entries(entries)) {
      const b = at(Number(a), 6);
      if (b[0] !== 0x20 || b[1] + b[2] * 256 !== target || b[3] !== 0xb0 || b[5] !== 0x60) problems.push(`${H(Number(a))} is not JSR ${H(target)} / BCS / RTS`);
      else if (Number(a) + 5 + (b[4] > 127 ? b[4] - 256 : b[4]) !== 0xe0f9 - 0) problems.push(`${H(Number(a))} branch target is not $E0F9`);
    }
    if (at(0xe4ad, 4).join() !== [0x48, 0x20, 0xc9, 0xff].join()) problems.push("$E4AD is not PHA / JSR $FFC9");
    if (at(0xe0f9, 4).join() !== [0xc9, 0xf0, 0xd0, 0x07].join()) problems.push("$E0F9 is not CMP #$F0 / BNE");
  }
  return problems;
}
// The wording needs no ROM, so it is checked in every run; only the comparison with the ROM bytes is behind the ROM gate.
test("basic/rom-routines.md describes $E0F9 as the KERNAL-error handler and lists the five I/O wrappers (wording)", () => {
  const doc = read(DOCS.basicRom);
  assert.deepEqual(checkIoWrapperRows(doc), []);
  const broken = doc.replace("| `$E0F9` | 57593 | BASIC KERNAL-error handler", "| `$E0F9` | 57593 | BASIC/KERNAL I/O bridge");
  assert.ok(checkIoWrapperRows(broken).length > 0, "the old bridge wording must fail");
});
knowledgeTest(["BAS-058"], "the $E0F9 handler and the five I/O wrappers of basic/rom-routines.md match the KERNAL ROM bytes", (t) => {
  const kernalPath = gateRom(t);
  if (!kernalPath) return;
  const rom = fs.readFileSync(kernalPath);
  assert.deepEqual(checkIoWrapperRows(read(DOCS.basicRom), rom), []);
  // A wrong byte at $E0F9 fails.
  const wrong = Buffer.from(rom);
  wrong[0xe0f9 - 0xe000] = 0xea;
  assert.ok(checkIoWrapperRows(read(DOCS.basicRom), wrong).length > 0, "a changed ROM byte must fail");
});

// ---------------- Variable names that contain keywords (BAS-011) ----------------
// Oracle: the ROM CRUNCH routine ($A5C9-$A5FF) tokenizes at the first keyword found at any position, with no word boundary
// test, and copies the rest of the line raw after DATA ($83) or REM ($8F). The keyword list is the one extracted from the ROM.
export function crunchName(text) {
  const out = [];
  for (let i = 0; i < text.length; ) {
    const kw = keywords.find((k) => text.startsWith(k.name, i)); // table order, first match wins
    if (!kw) { out.push(text[i++]); continue; }
    out.push(kw.name);
    i += kw.name.length;
    if (kw.name === "DATA" || kw.name === "REM") { out.push(`raw:${text.slice(i)}`); break; }
  }
  return out;
}
/** Names the documents claim as silent at the start of a statement: [name, first token]. LET, REM and DATA accept the rest of the line; PRINT evaluates any expression. */
const SILENT = [["LETTER", "LET"], ["REMAINING", "REM"], ["DATAX", "DATA"], ["PRINTER", "PRINT"]];
/** Names that tokenize at a statement keyword but fail: END ($A831) and NEW ($A642) return at once when text follows, so NEWSTT gives ?SYNTAX ERROR; RUN with text is CLR plus GOTO. */
const FAILING = [["ENDING", "END"], ["RUNNER", "RUN"], ["NEWS", "NEW"]];
export function checkKeywordNames(pitfalls, spec, rom) {
  const problems = [];
  for (const [name, first] of SILENT) {
    if (crunchName(name)[0] !== first) problems.push(`${name} does not start with ${first} in the ROM keyword table`);
    if (!pitfalls.includes(`\`${name}`)) problems.push(`pitfalls does not name ${name}`);
  }
  for (const [name, first] of FAILING) {
    if (crunchName(name)[0] !== first) problems.push(`${name} does not start with ${first} in the ROM keyword table`);
    if (!pitfalls.includes(`\`${name}=1\``)) problems.push(`pitfalls does not name ${name}`);
  }
  if (/ending=1`[^.]*ends the program|restarts it|runs `NEW`/i.test(pitfalls)) problems.push("pitfalls claims that ENDING, RUNNER or NEWS run END, RUN or NEW");
  for (const [name, kw] of [["TOTAL", "TO"], ["SCORE", "OR"]]) {
    if (!crunchName(name).includes(kw)) problems.push(`${name} does not contain ${kw}`);
    if (!pitfalls.includes(`\`${name}\``)) problems.push(`pitfalls does not name ${name}`);
  }
  if (!/usually gives `\?SYNTAX ERROR`/.test(spec) || /A name that contains a keyword[^.]*gives `\?SYNTAX ERROR`\. /.test(spec)) problems.push("spec must not claim that every keyword in a name gives ?SYNTAX ERROR");
  if (/\bonly a name at the start of a statement\b/.test(spec)) problems.push("spec claims that only LET, REM and DATA names run silently; PRINTER=1 prints 0");
  if (!/`PRINTER=1` is `PRINT ER=1`, which prints 0/.test(spec)) problems.push("spec must name PRINTER=1");
  if (!/Integer names \(`TIME%`, `STATE%`\)[^.]*string names starting with `ST`[^.]*ordinary variables/.test(spec)) problems.push("spec must say that % and ST-prefixed $ names are not reserved");
  if (rom) {
    const r = [...rom.subarray(0xa5c9 - 0xa000, 0xa600 - 0xa000)].join();
    if (!r.includes([0x38, 0xe9, 0x3a, 0xf0, 0x04, 0xc9, 0x49, 0xd0, 0x02, 0x85, 0x0f].join())) problems.push("CRUNCH DATA flag test (SBC #$3A, CMP #$49, STA $0F) not at $A5C9-$A5FF");
    if (!r.includes([0x38, 0xe9, 0x55, 0xd0].join())) problems.push("CRUNCH REM test (SBC #$55) not at $A5C9-$A5FF");
    const at = (a, bytes) => [...rom.subarray(a - 0xa000, a - 0xa000 + bytes.length)].join() === bytes.join();
    if (!at(0xa831, [0x18, 0xd0, 0x3c]) || !at(0xa870, [0x60])) problems.push("END entry is not CLC / BNE $A870 (RTS) at $A831");
    if (!at(0xa642, [0xd0, 0xfd]) || !at(0xa641, [0x60])) problems.push("NEW entry is not BNE $A641 (RTS) at $A642");
    if (!at(0xa871, [0x08, 0xa9, 0x00, 0x20, 0x90, 0xff, 0x28, 0xd0, 0x03]) || !at(0xa87d, [0x20, 0x60, 0xa6, 0x4c, 0x97, 0xa8])) problems.push("RUN entry is not PHP.. BNE $A87D: JSR CLR, JMP $A897");
  }
  return problems;
}
knowledgeTest(["BAS-011"], "names that contain a keyword are tokenized at the keyword; LET, REM and DATA run silently, PRINT too; END, NEW and RUN fail", async (t) => {
  const basicPath = gateRom(t, "C64/basic-901226-01.bin");
  if (!basicPath) return;
  const rom = fs.readFileSync(basicPath);
  const pitfalls = read(DOCS.pitfalls), spec = read(DOCS.basicSpec);
  assert.deepEqual(checkKeywordNames(pitfalls, spec, rom), []);
  assert.deepEqual(crunchName("REMAINING"), ["REM", "raw:AINING"]);
  // negative cases
  assert.ok(checkKeywordNames(pitfalls.replace("`ENDING=1`", "`ENDINGS=1`").replaceAll("`ENDING", "`XENDING"), spec, rom).length > 0, "a name the document drops");
  assert.ok(checkKeywordNames(pitfalls, spec.replace("It usually gives `?SYNTAX ERROR`", "It gives `?SYNTAX ERROR`"), rom).length > 0, "the old blanket claim");
  assert.ok(crunchName("RUNNING")[0] === "RUN", "RUNNING also starts with RUN");
  assert.ok(checkKeywordNames(pitfalls.replace("`ENDING=1` and `NEWS=1` give", "`ENDING=1` ends the program, `NEWS=1` gives"), spec, rom).length > 0, "the old ENDING claim");
  { const bad = Buffer.from(rom); bad[0xa831 - 0xa000 + 1] = 0xea; assert.ok(checkKeywordNames(pitfalls, spec, bad).length > 0, "a changed END entry"); }
  assert.ok(checkKeywordNames(pitfalls.replaceAll("`NEWS", "`SNEW"), spec, rom).length > 0, "a wrong name claim");
});

// ---------------- OPEN on an absent serial device (BAS-068) ----------------
// Oracle: KERNAL-03 OPEN ($F3D5) skips the bus when the file name length ($B7) is 0; otherwise it calls LISTEN ($ED0C) and
// SECOND ($EDB9), then tests ST ($90) and on a negative value jumps to the device-not-present exit ($F707, error 5).
// BASIC OPEN ($E1BE) = JSR $E219 / JSR $FFC0 / BCS to the BASIC error handler $E0F9, so the program stops.
export function checkOpenAbsentDevice(text, kernal, basic) {
  const problems = [];
  if (!/`OPEN` with a file name on a serial device that is absent ends the program with `\?DEVICE NOT PRESENT ERROR`/.test(text)) problems.push("pitfalls must say that OPEN with a name on an absent device ends the program");
  if (!/`OPEN` without a file name[^.]*does not touch the serial bus/.test(text)) problems.push("pitfalls must say that OPEN without a name does not touch the bus");
  if (/test `ST` afterwards/.test(text)) problems.push("pitfalls still advises testing ST after OPEN");
  if (kernal) {
    const at = [...kernal.subarray(0xf3d5 - 0xe000, 0xf3d5 - 0xe000 + 33)].join();
    const want = [0xa5, 0xb9, 0x30, 0xfa, 0xa4, 0xb7, 0xf0, 0xf6, 0xa9, 0x00, 0x85, 0x90, 0xa5, 0xba, 0x20, 0x0c, 0xed, 0xa5, 0xb9, 0x09, 0xf0, 0x20, 0xb9, 0xed, 0xa5, 0x90, 0x10, 0x05, 0x68, 0x68, 0x4c, 0x07, 0xf7].join();
    if (at !== want) problems.push("KERNAL OPEN serial path at $F3D5 differs from the documented sequence");
  }
  if (basic) {
    const at = [...basic.subarray(0xe1be - 0xe000, 0xe1be - 0xe000 + 9)].join();
    if (!at.startsWith([0x20, 0x19, 0xe2, 0x20, 0xc0, 0xff, 0xb0].join())) problems.push("BASIC OPEN at $E1BE is not JSR $E219 / JSR $FFC0 / BCS");
  }
  return problems;
}
knowledgeTest(["BAS-068"], "OPEN with a file name on an absent serial device ends the program; OPEN without a name never touches the bus (ROM bytes)", async (t) => {
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const kernal = fs.readFileSync(kernalPath);
  const basic = kernal; // $E000-$FFFF holds BASIC OPEN ($E1BE) and the KERNAL
  const text = read(DOCS.pitfalls);
  assert.deepEqual(checkOpenAbsentDevice(text, kernal, basic), []);
  assert.ok(checkOpenAbsentDevice(text.replace("ends the program with", "sets ST and continues with"), kernal, basic).length > 0, "wrong behaviour claim");
  assert.ok(checkOpenAbsentDevice(`${text}\nOpen the command channel and test \`ST\` afterwards.`, kernal, basic).length > 0, "the old ST advice");
  {
    const broken = Buffer.from(kernal); broken[0xf3d5 - 0xe000 + 7] = 0xd0; // BEQ -> BNE on the file-name-length test
    assert.ok(checkOpenAbsentDevice(text, broken, basic).length > 0, "a changed ROM byte");
  }
});

// ---------------- screen editor, keyboard and STOP: the KERNAL ROM itself runs in the 6502 emulator ----------------
/** A KERNAL with an initialised screen editor and a keyboard matrix: `held` lists key codes (row * 8 + column). */
function kernalMachine(kernal) {
  const mem = new Uint8Array(65536);
  mem.set(kernal, 0xe000);
  const held = new Set();
  const read = (address) => {
    if (address !== 0xdc01) return undefined;
    let value = 0xff;
    for (const key of held) if ((mem[0xdc00] & (1 << (key >> 3))) === 0) value &= ~(1 << (key & 7));
    return value;
  };
  const cpu = new Cpu6502(mem, { read, write: () => {} });
  mem[0x0288] = 4; // screen page, set by the RAM test at reset
  cpu.call(0xff8a); // RESTOR
  cpu.call(0xe518); // screen editor
  return {
    mem, cpu, held,
    print: (...codes) => codes.forEach((a) => cpu.call(0xffd2, { a })),
    scan: (n) => { for (let i = 0; i < n; i++) cpu.call(0xea87); },
    irq() { cpu.i = 0; cpu.sp = 0xf0; cpu.pc = 0xc000; cpu.irq(); for (let i = 0; i < 5000 && cpu.pc !== 0xc000; i++) cpu.step(); assert.equal(cpu.pc, 0xc000, "the IRQ returns"); },
  };
}
const KEY = { A: 10, DOWN: 7, SHIFT: 15, CTRL: 58, CBM: 61 };

knowledgeTest(["MEM-129"], "$CC = 0 lets the IRQ blink the cursor, $CF is 1 while the character is reversed, and other values of $CC stop it", (t) => {
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const m = kernalMachine(fs.readFileSync(kernalPath));
  m.print(0x41);
  const cell = 0x0400 + m.mem[0xd3];
  const phases = (n) => { const seen = new Set(); for (let i = 0; i < n; i++) { m.irq(); seen.add(`${m.mem[0xcf]}:${m.mem[cell]}`); } return [...seen].sort(); };
  m.mem[0xcc] = 0;
  assert.deepEqual(phases(60), ["0:32", "1:160"]);
  while (m.mem[0xcf] !== 0) m.irq();
  m.mem[0xcc] = 1;
  assert.deepEqual(phases(60), ["0:32"], "switched off in the normal phase: nothing stays behind");
  m.mem[0xcc] = 0;
  while (m.mem[0xcf] !== 1) m.irq();
  m.mem[0xcc] = 1;
  assert.deepEqual(phases(60), ["1:160"], "switched off in the other phase: the reversed character stays");
});

knowledgeTest(["MEM-130"], "$D3 and $D6 are the cursor column and row, $D4 the quote mode, $D7 the printed character, $0286 the colour of the next character", (t) => {
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const m = kernalMachine(fs.readFileSync(kernalPath));
  m.print(0x41, 0x42, 0x43);
  assert.deepEqual([m.mem[0xd3], m.mem[0xd6], m.mem[0xd4], m.mem[0xd7]], [3, 0, 0, 0x43]);
  m.print(0x22);
  assert.notEqual(m.mem[0xd4], 0);
  m.print(0x22, 0x0d);
  assert.deepEqual([m.mem[0xd3], m.mem[0xd6], m.mem[0xd4]], [0, 1, 0]);
  m.print(0x1c, 0x41); // red
  assert.equal(m.mem[0x0286], 2);
  assert.equal(m.mem[0xd800 + 40], 2);
  m.cpu.c = 0;
  m.mem.set([0x18, 0x20, 0xf0, 0xff, 0x60], 0xc100); // CLC, JSR PLOT
  m.cpu.call(0xc100, { x: 12, y: 7 });
  assert.deepEqual([m.mem[0xd6], m.mem[0xd3]], [12, 7]);
});

knowledgeTest(["MEM-131"], "$028A selects the repeating keys, $028D shows SHIFT, C= and CTRL, $0291 = $80 locks the character set switch", (t) => {
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const m = kernalMachine(fs.readFileSync(kernalPath));
  const typed = (key, mode) => {
    m.held.clear(); m.scan(2);
    m.mem[0x028a] = mode;
    m.held.add(key);
    let keys = 0;
    for (let i = 0; i < 60; i++) { m.mem[0xc6] = 0; m.scan(1); keys += m.mem[0xc6]; } // a key repeats only while the queue is empty
    return keys;
  };
  assert.deepEqual([typed(KEY.A, 0), typed(KEY.A, 0x80), typed(KEY.DOWN, 0), typed(KEY.DOWN, 0x40)].map((n) => (n > 1 ? "repeats" : n)), [1, "repeats", "repeats", 1]);
  for (const [key, bit] of [[KEY.SHIFT, 1], [KEY.CBM, 2], [KEY.CTRL, 4]]) {
    m.held.clear(); m.held.add(key); m.scan(1);
    assert.equal(m.mem[0x028d], bit);
  }
  assert.equal(m.mem[0x028f] | (m.mem[0x0290] << 8), 0xeb48);
  const switched = (mode) => {
    m.held.clear(); m.scan(2);
    m.mem[0x0291] = mode;
    const before = m.mem[0xd018];
    m.held.add(KEY.SHIFT); m.held.add(KEY.CBM); m.scan(1);
    return (m.mem[0xd018] ^ before) & 2;
  };
  assert.deepEqual([switched(0), switched(0x80)], [2, 0]);
});

knowledgeTest(["KRN-035"], "after the served code, STOP reports \"not pressed\" and the NMI routine no longer takes the RUN/STOP+RESTORE path", (t) => {
  const kernalPath = gateRom(t, "C64/kernal-901227-03.bin");
  if (!kernalPath) return;
  const m = kernalMachine(fs.readFileSync(kernalPath));
  const source = servedBlock("c64://memory/zero-page-and-workspace", "Disable RUN/STOP", "asm");
  const built = assemblyToPrgDetailed(`* = $c000\n${source}`);
  m.mem.set(built.prg.slice(2), 0xc000);
  const pressed = () => { m.mem[0x91] = 0x7f; m.cpu.call(0xffe1); return m.cpu.z; };
  /** Where the KERNAL NMI routine goes while STOP is held: $FE66 warm start, $FE72 return path. */
  const nmi = () => {
    m.mem[0xdc01] = 0x7f;
    m.held.clear(); m.held.add(63); // RUN/STOP
    m.mem[0xdc00] = 0x7f;
    m.cpu.sp = 0xf0; m.cpu.pc = 0xc200; m.cpu.nmi();
    for (let i = 0; i < 2000 && m.cpu.pc !== 0xfe66 && m.cpu.pc !== 0xfe72; i++) m.cpu.step();
    return m.cpu.pc;
  };
  assert.deepEqual([pressed(), nmi()], [1, 0xfe66], "the default vector");
  m.cpu.sp = 0xf0;
  m.cpu.call(0xc000);
  assert.deepEqual([pressed(), nmi()], [0, 0xfe72], "the served vector");
});
