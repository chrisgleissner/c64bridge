import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildRomFacts, findRomDir, romHashesFromSources } from "../scripts/knowledge.mjs";

const facts = JSON.parse(readFileSync(new URL("./fixtures/knowledge/rom-facts.json", import.meta.url), "utf8"));
const sources = readFileSync(new URL("../doc/knowledge/sources.md", import.meta.url), "utf8");

test("rom-facts fixture records the ROM hashes registered in sources.md", () => {
  const expected = romHashesFromSources(sources);
  // The fixture holds the four C64 ROM images; sources.md may register further images (e.g. DOS1541).
  assert.deepEqual(Object.keys(facts.sources).sort(), ["BASIC", "CHARGEN", "KERNAL-02", "KERNAL-03"]);
  for (const [code, { sha256 }] of Object.entries(facts.sources)) assert.equal(sha256, expected[code], code);
});

test("rom-facts fixture structure: KERNAL jump table, vectors, RAM vectors", () => {
  for (const k of ["KERNAL-03", "KERNAL-02"]) {
    const f = facts.kernal[k];
    assert.equal(f.jumpTable.length, 39, `${k} jump table entries $FF81-$FFF3`);
    assert.equal(f.jumpTable[0].addr, "$FF81");
    assert.equal(f.jumpTable.at(-1).addr, "$FFF3");
    assert.ok(f.jumpTable.every((e) => e.opcode === "$4C" || e.opcode === "$6C"), `${k} entries are JMP`);
    assert.deepEqual(Object.keys(f.hardwareVectors), ["nmi", "reset", "irq"]);
    assert.equal(f.ramVectors.found, true);
    assert.equal(f.ramVectors.entries.length, 16);
    assert.equal(f.ramVectors.entries[0].ram, "$0314");
  }
  const chrout = facts.kernal["KERNAL-03"].jumpTable.find((e) => e.addr === "$FFD2");
  assert.equal(chrout.opcode, "$6C", "CHROUT jumps through the RAM vector");
});

test("rom-facts fixture structure: BASIC tables and CHARGEN glyph hashes", () => {
  assert.equal(facts.basic.keywords.length, 76);
  assert.equal(facts.basic.keywords[0].name, "END");
  assert.equal(facts.basic.keywords[75].name, "GO");
  assert.equal(facts.basic.dispatchVerified, true);
  assert.equal(facts.basic.statementDispatch.length, 35);
  assert.equal(facts.basic.functionDispatch.length, 23);
  for (const set of [facts.chargen.set1, facts.chargen.set2]) {
    assert.equal(set.length, 256);
    assert.ok(set.every((h) => /^[0-9a-f]{64}$/.test(h)));
  }
  assert.notEqual(facts.chargen.set1.join(), facts.chargen.set2.join());
});

// The structure tests above pass for a hand-edited value; this one re-derives every value from the ROM bytes. It needs
// the ROM images (node scripts/fetch-vice-roms.mjs); under KNOWLEDGE_VICE=1 (CI) a missing image fails the test.
test("rom-facts fixture equals a fresh extraction from the ROM images", (t) => {
  const dir = findRomDir();
  if (!dir) {
    if (process.env.KNOWLEDGE_VICE === "1") assert.fail("KNOWLEDGE_VICE=1 but the ROM images were not found (KNOWLEDGE_ROM_DIR, node scripts/fetch-vice-roms.mjs)");
    t.skip("ROM images not found (set KNOWLEDGE_ROM_DIR or run node scripts/fetch-vice-roms.mjs)");
    return;
  }
  const fresh = buildRomFacts((f) => readFileSync(path.join(dir, f)), romHashesFromSources(sources));
  assert.deepEqual(facts, JSON.parse(JSON.stringify(fresh)), `test/fixtures/knowledge/rom-facts.json differs from the ROM images in ${dir}; run npm run knowledge:fixtures`);
});
