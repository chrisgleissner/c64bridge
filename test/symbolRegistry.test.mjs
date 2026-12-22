import test from "#test/runner";
import assert from "#test/assert";
import { viceLabelText } from "../src/project/toolchain.js";
import { nearestSymbol } from "../src/testing/crashDiagnosis.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { clearViceSymbols, getSymbolAddress, getViceSymbol, getViceSymbols, parseViceSymbolFile, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";

test.afterEach(() => {
  clearViceSymbols();
});

test("parseViceSymbolFile accepts bare, $-prefixed, and 0x-prefixed addresses", () => {
  const symbols = parseViceSymbolFile([
    "add_label 0810 .main",
    "add_label $0811 .next",
    "add_label 0x0812 .prefixed",
    "al C:0813 .banked",
  ].join("\n"));

  assert.equal(symbols.get("main"), 0x0810);
  assert.equal(symbols.get("next"), 0x0811);
  assert.equal(symbols.get("prefixed"), 0x0812);
  assert.equal(symbols.get("banked"), 0x0813);
});

test("setViceSymbols clears old mappings before loading new ones", () => {
  setViceSymbols([["start", 0x0801]]);
  assert.equal(getViceSymbol(0x0801), "start");

  setViceSymbols([["next", 0x0810]]);

  assert.equal(getViceSymbol(0x0801), undefined);
  assert.equal(getViceSymbol(0x0810), "next");
  assert.equal(getViceSymbols().size, 1);
});

test("parseViceSymbolFile ignores comments, malformed rows, and out-of-range addresses", () => {
  const symbols = parseViceSymbolFile([
    "",
    "; comment",
    "# comment",
    "garbage row",
    "add_label 10000 .too_high",
    "add_label 0810 .valid",
  ].join("\n"));

  assert.equal(symbols.size, 1);
  assert.equal(symbols.get("valid"), 0x0810);
  assert.equal(symbols.get("too_high"), undefined);
});

test("clearViceSymbols empties the shared registry", () => {
  setViceSymbols([
    ["start", 0x0801],
    ["ignored_negative", -1],
  ]);
  assert.equal(getViceSymbols().size, 1);

  clearViceSymbols();

  assert.equal(getViceSymbols().size, 0);
  assert.equal(getViceSymbol(0x0801), undefined);
});
test("linker names such as __ZP_SIZE__ can be used by name but do not name an address", () => {
  const symbols = parseViceSymbolFile("al 00001A .__ZP_SIZE__\nal 000840 .__MAIN_START__\nal 000840 ._main\n");
  setViceSymbols(symbols);
  try {
    assert.equal(getViceSymbol(0x1a), undefined);
    assert.equal(getViceSymbol(0x840), "_main");
    assert.equal(getSymbolAddress("__ZP_SIZE__"), 0x1a);
  } finally {
    clearViceSymbols();
  }
});

const PROGRAM_LABELS = new Map([["start", 0x080d], ["draw", 0x0815]]);
const load = (constants) => {
  const symbols = parseViceSymbolFile(viceLabelText(PROGRAM_LABELS, new Map(constants)));
  setViceSymbols(symbols);
  return getViceSymbols();
};

test("a constant of a project's label file is known by name and gives no name to a place in the program", () => {
  const names = load([["BONUS", 2100], ["white", 1]]);
  assert.equal(getSymbolAddress("BONUS"), 2100);
  assert.equal(names.has(2100), false);
  assert.equal(nearestSymbol(0x0838, names), "draw+35");
  // $0001 is the CPU port, and the number 1 is a colour.
  assert.equal(names.has(1), false);
});

test("a constant names a zero-page variable or a register, but nothing above it", () => {
  const names = load([["lives", 6], ["BORDER", 0xd020]]);
  assert.equal(names.get(6), "lives");
  assert.equal(names.get(0xd020), "BORDER");
  assert.equal(nearestSymbol(6, names), "lives");
  assert.equal(nearestSymbol(0xa1, names), undefined);
});

test("two constants with one value give both names, more give none, and a label comes before a constant", () => {
  const names = load([["score", 7], ["yellow", 7], ["a", 8], ["b", 8], ["c", 8], ["limit", 0x0815]]);
  assert.equal(names.get(7), "score/yellow");
  assert.equal(names.has(8), false);
  assert.equal(names.get(0x0815), "draw");
});

test("the assembler tells constants from places, also where a place is defined with =", () => {
  const { symbols } = assemblyToPrgDetailed([
    "BONUS = 2100", "next = BONUS + $10", "bits .equ %101 * 2", " .equ letter, 'A'", " *= $c000", "table: .byte 1, 2", "second = table + 1", "here = *", " lda BONUS",
  ].join("\n"));
  assert.deepEqual([...symbols.constants].sort(), ["BONUS", "bits", "letter", "next"]);
  assert.equal(symbols.get("second"), 0xc001);
  assert.equal(symbols.get("bits"), 10);
});
