// Banking, VIC bank, vectors and KERNAL-derived facts of data/memory/memory-map.md and low-memory-map.md against
// test/fixtures/knowledge/cpu-mem/banking-vice-3.10.json (VICE 3.10 source), rom-signatures.json (ROM bytes) and
// test/fixtures/knowledge/rom-facts.json.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
const banking = json("test/fixtures/knowledge/cpu-mem/banking-vice-3.10.json");
const sig = json("test/fixtures/knowledge/cpu-mem/rom-signatures.json");
const romFacts = json("test/fixtures/knowledge/rom-facts.json");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const memoryMap = read("data/memory/memory-map.md");
const lowMap = read("data/memory/low-memory-map.md");

const WORD = { RAM: "ram", "Char ROM": "chargen", "I/O": "io", BASIC: "basic", KERNAL: "kernal" };

/** Rows of the no-cartridge table: `%CHAREN HIRAM LORAM` -> {a000, d000, e000}. */
export function parseBankingTable(markdown) {
  const out = new Map();
  for (const m of markdown.matchAll(/^\| `%([01]{3})` \| (.+?) \| (.+?) \| (.+?) \|$/gm)) {
    out.set(parseInt(m[1], 2), { a000: WORD[m[2]], d000: WORD[m[3]], e000: WORD[m[4]] });
  }
  return out;
}

export function compareBankingTable(table, configs) {
  const problems = [];
  if (table.size !== 8) problems.push(`table has ${table.size} rows, expected 8`);
  for (let bits = 0; bits < 8; bits++) {
    const row = table.get(bits);
    const f = configs[bits]; // no cartridge: index = bits 2..0
    if (!row) { problems.push(`bits ${bits.toString(2).padStart(3, "0")}: missing`); continue; }
    for (const k of ["a000", "d000", "e000"]) if (row[k] !== f[k]) problems.push(`%${bits.toString(2).padStart(3, "0")} ${k}: document ${row[k]}, VICE ${f[k]}`);
  }
  return problems;
}

knowledgeTest(["MEM-004"], "banking table without cartridge: $A000, $D000 and $E000 of all 8 CPU-port modes match VICE c64meminit.c", () => {
  const table = parseBankingTable(memoryMap);
  assert.deepEqual(compareBankingTable(table, banking.configs), []);
  // negative cases: the historical mistakes (BASIC visible with HIRAM=0, I/O visible with CHAREN=0, RAM at $D000 for %001)
  const wrong = new Map(table);
  wrong.set(0b001, { ...table.get(0b001), d000: "ram" });
  assert.match(compareBankingTable(wrong, banking.configs)[0], /%001 d000: document ram, VICE chargen/);
  wrong.set(0b001, table.get(0b001));
  wrong.set(0b110, { ...table.get(0b110), a000: "basic" });
  assert.match(compareBankingTable(wrong, banking.configs)[0], /%110 a000/);
  wrong.set(0b110, table.get(0b110));
  wrong.set(0b100, { ...table.get(0b100), d000: "io" });
  assert.match(compareBankingTable(wrong, banking.configs)[0], /%100 d000: document io, VICE ram/);
});

knowledgeTest(["MEM-004", "MEM-008", "MEM-029"], "no-cartridge configurations keep $0000-$9FFF and $C000-$CFFF RAM and never map open or ROML/ROMH", () => {
  for (const c of banking.configs.filter((c) => c.mode === "none")) {
    assert.equal(c.roml, false);
    assert.ok(["ram", "basic"].includes(c.a000), `index ${c.index}: $A000 is ${c.a000}`);
    assert.equal(c.open1000to7fff, false);
  }
});

knowledgeTest(["MEM-005"], "cartridge table: ROML, ROMH, Ultimax and the %001 exception match VICE", () => {
  const rows = new Map();
  for (const m of memoryMap.matchAll(/^\| (8K|16K|Ultimax) \| (.+?) \| (.+?) \| (.+?) \| (.+?) \|$/gm)) rows.set(m[1], { lines: m[2], roml: m[3], a000: m[4], rest: m[5] });
  assert.equal(rows.size, 3);
  const pred = (text, cfg) => {
    if (/^ROML at any/.test(text)) return true;
    const m = /^ROML if (.+?), else RAM$/.exec(text) ?? /^ROMH if (.+?), else RAM$/.exec(text);
    assert.ok(m, "unparsable condition: " + text);
    return m[1].split(" and ").every((cond) => cfg[cond.split("=")[0].toLowerCase()] === Number(cond.split("=")[1]));
  };
  const modeOf = { "8K": "8k", "16K": "16k", Ultimax: "ultimax" };
  for (const [name, row] of rows) {
    for (const cfg of banking.configs.filter((c) => c.mode === modeOf[name])) {
      assert.equal(pred(row.roml, cfg), cfg.roml, `${name} index ${cfg.index}: ROML`);
      if (name === "16K") assert.equal(pred(row.a000, cfg), cfg.a000 === "romh", `16K index ${cfg.index}: ROMH`);
      if (name === "8K") assert.ok(cfg.a000 === "basic" || cfg.a000 === "ram", `8K index ${cfg.index}: no ROMH`);
      if (name === "Ultimax") { assert.equal(cfg.a000, "open"); assert.equal(cfg.e000, "romh"); assert.equal(cfg.d000, "io"); assert.equal(cfg.open1000to7fff, true); assert.equal(cfg.openC000, true); }
    }
  }
  // lines: 8K = EXROM low only, 16K = both low, Ultimax = GAME low only (index bit 3 = EXROM low, bit 4 = GAME low)
  assert.match(rows.get("8K").lines, /EXROM low, GAME high/);
  assert.deepEqual(banking.configs.filter((c) => c.mode === "8k").map((c) => [c.exromLineLow, c.gameLineLow]).flat(), new Array(8).fill([1, 0]).flat());
  assert.match(rows.get("16K").lines, /EXROM and GAME low/);
  assert.deepEqual(banking.configs.filter((c) => c.mode === "16k").map((c) => [c.exromLineLow, c.gameLineLow]).flat(), new Array(8).fill([1, 1]).flat());
  assert.match(rows.get("Ultimax").lines, /GAME low, EXROM high/);
  assert.deepEqual(banking.configs.filter((c) => c.mode === "ultimax").map((c) => [c.exromLineLow, c.gameLineLow]).flat(), new Array(8).fill([0, 1]).flat());
  // the %001 exception of the 16K row
  assert.match(rows.get("16K").rest, /except `%001`: RAM at `\$D000`/);
  const diffs = [0, 1, 2, 3, 4, 5, 6, 7].filter((b) => banking.configs[24 + b].d000 !== banking.configs[b].d000 || banking.configs[24 + b].e000 !== banking.configs[b].e000);
  assert.deepEqual(diffs, [1]);
  assert.equal(banking.configs[25].d000, "ram");
  // a wrong rule is detected: ROMH on the 8K row would not match VICE
  assert.equal(pred("ROMH if HIRAM=1, else RAM", banking.configs[10]), true);
  assert.notEqual(pred("ROMH if HIRAM=1, else RAM", banking.configs[10]), banking.configs[10].a000 === "romh");
});

knowledgeTest(["MEM-006"], "banking input is (~DDR | DATA) & 7 with EXROM and GAME as bits 3 and 4 (VICE mem_pla_config_changed)", () => {
  assert.equal(banking.portToIndexExpression, "(((~pport.dir | pport.data) & 0x7) | (export.exrom << 3) | (export.game << 4))");
  // after power-on DDR = DATA = 0: every banking bit counts as 1, which is mode %111 (the table row with BASIC, I/O, KERNAL)
  const mode = (ddr, data) => (~ddr | data) & 7;
  assert.equal(mode(0, 0), 7);
  assert.equal(mode(0x2f, 0x37), 7);
  assert.equal(mode(0x2f, 0x34), 4);
  assert.match(memoryMap, /`\(~DDR \| DATA\) & 7`/);
});

knowledgeTest(["MEM-009", "MEM-010"], "VIC bank = (~$DD00) & 3; the VIC sees the character ROM at VIC address $1000-$1FFF in banks 0 and 2 only", () => {
  assert.equal(banking.vicBank.sourceMatches, true);
  const bank = (dd00) => ~dd00 & 3;
  const table = [...memoryMap.matchAll(/`%([01]{2})` = bank (\d) \(`\$([0-9A-F]{4})-\$([0-9A-F]{4})`\)/g)].map((m) => [parseInt(m[1], 2), Number(m[2]), parseInt(m[3], 16)]);
  assert.equal(table.length, 4);
  for (const [bits, b, start] of table) { assert.equal(bank(bits), b); assert.equal(b * 0x4000, start); }
  const mask = Number(banking.vicBank.chargenAddrMask), value = Number(banking.vicBank.chargenAddrValue);
  const romBanks = [0, 1, 2, 3].filter((b) => ((b * 0x4000 + 0x1000) & mask) === value && ((b * 0x4000 + 0x1fff) & mask) === value);
  assert.deepEqual(romBanks, [0, 2]);
  assert.match(memoryMap, /banks 0 and 2 \(CPU addresses `\$1000-\$1FFF` and `\$9000-\$9FFF`\)/);
  assert.deepEqual(romBanks.map((b) => b * 0x4000 + 0x1000), [0x1000, 0x9000]);
});

knowledgeTest(["MEM-010"], "the document qualifies the character ROM and 'never sees' statements with Ultimax cartridge mode", () => {
  assert.match(memoryMap, /Outside Ultimax cartridge mode, the VIC sees the character ROM/);
  assert.match(memoryMap, /Outside Ultimax cartridge mode, VIC accesses never see BASIC, KERNAL or I\/O/);
  assert.match(memoryMap, /In Ultimax cartridge mode \(VICE 3\.10 emulation, not tested on hardware\) the VIC reads cartridge ROMH at VIC addresses `\$3000-\$3FFF`/);
});

knowledgeTest(["MEM-122"], "VIC: ROMH at VIC $3000-$3FFF in Ultimax mode (VICE 3.10 fetch_phi1), read from a local VICE source tree", (t) => {
  // Local-only check of the `source` row MEM-122 (the row says so): the CI image carries the VICE binaries but not the
  // VICE source tree, so requiring it under KNOWLEDGE_VICE=1 would fail CI for a reason unrelated to the document. The
  // skip is therefore allowed in every mode, and knowledge:check does not count this test as CI protection (bare t.skip).
  const file = path.join(process.env.VICE_SOURCE_DIR ?? "/home/chris/dev/c64/vice-src/vice-3.10", "src/viciisc/vicii-fetch.c");
  if (!fs.existsSync(file)) { t.skip(`${file} not available (set VICE_SOURCE_DIR to a VICE 3.10 source tree)`); return; }
  const src = fs.readFileSync(file, "utf8");
  const fetch = src.slice(src.indexOf("fetch_phi1(int addr)"), src.indexOf("fetch_phi2(int addr)"));
  // with export.ultimax_phi1 and a ROMH hit: addresses with (addr & 0x3fff) >= 0x3000 return the ROMH byte read at 0x1000 + (addr & 0xfff), others RAM
  assert.match(fetch, /if \(export\.ultimax_phi1\)/);
  assert.match(fetch, /ultimax_romh_phi1_read\(\(uint16_t\)\(0x1000 \+ \(addr & 0xfff\)\)/);
  assert.match(fetch, /\(addr & 0x3fff\) >= 0x3000/);
  // the character ROM test comes after that branch, so the Ultimax return precedes it
  assert.ok(fetch.indexOf("ultimax_romh_phi1_read") < fetch.indexOf("vaddr_chargen_mask_phi1"));
});

knowledgeTest(["MEM-022", "MEM-023"], "hardware vectors and the IRQ, BRK, NMI RAM vector defaults match the KERNAL ROM facts", () => {
  for (const rom of ["KERNAL-03", "KERNAL-02"]) {
    const k = romFacts.kernal[rom];
    assert.equal(k.hardwareVectors.nmi, "$FE43");
    assert.equal(k.hardwareVectors.reset, "$FCE2");
    assert.equal(k.hardwareVectors.irq, "$FF48");
    const ram = Object.fromEntries(k.ramVectors.entries.map((e) => [e.ram, e.value]));
    assert.equal(ram.$0314, "$EA31");
    assert.equal(ram.$0316, "$FE66");
    assert.equal(ram.$0318, "$FE47");
  }
  const text = memoryMap;
  assert.match(text, /NMI `\$FFFA\/B` = `\$FE43`, RESET `\$FFFC\/D` = `\$FCE2`, IRQ\/BRK `\$FFFE\/F` = `\$FF48`/);
  assert.match(text, /`\$0314\/\$0315` \(default `\$EA31`\), `\$0316\/\$0317` \(default `\$FE66`\) and `\$0318\/\$0319` \(default `\$FE47`\)/);
  assert.match(read("data/context/bootstrap.md"), /\$0314\/\$0315 IRQ, \$0316\/\$0317 BRK, \$0318\/\$0319 NMI/);
  assert.match(read("data/assembly/assembly-spec.md"), /NMI `\$FFFA\/B`, RESET `\$FFFC\/D`, IRQ\/BRK `\$FFFE\/F`/);
  // a wrong value would be caught: the IRQ vector is not the NMI routine
  assert.notEqual(romFacts.kernal["KERNAL-03"].hardwareVectors.irq, "$FE43");
});

knowledgeTest(["MEM-001", "MEM-002"], "KERNAL IOINIT writes $E7 to $01 and $2F to $00; the motor-off routine sets bit 5 of $01", () => {
  const b = sig.kernalBytes;
  assert.equal(b["$FDD5 (IOINIT: LDA #$E7, STA $01, LDA #$2F, STA $00)"], "A9E78501A92F8500");
  assert.equal(b["$FCCA (cassette motor off: LDA $01, ORA #$20, STA $01, RTS)"], "A5010920850160");
  assert.match(memoryMap, /writes `\$2F` to it .* after writing `\$E7` to `\$0001`/);
  assert.match(memoryMap, /5 cassette motor control \(output, 0 = motor on, 1 = motor off\)/);
  assert.match(lowMap, /0 after reset; the KERNAL then writes `\$2F`/);
  assert.match(lowMap, /5=cassette motor \(0 = on\)/);
  assert.equal(b["$FCE2 (RESET: LDX #$FF, SEI, TXS, CLD)"], "A2FF789AD8");
  assert.match(read("data/assembly/assembly-spec.md"), /KERNAL reset code executes `CLD`/);
});

knowledgeTest(["MEM-011", "MEM-012"], "BASIC and zero-page defaults stated in the memory docs: CHRGET image at $E3A2, ADRAY1/ADRAY2, USR default, BASIC vector table at $E447", () => {
  const b = sig.kernalBytes;
  const chrget = b["$E3A2 (CHRGET image, 29 bytes copied to $0073)"];
  assert.equal(chrget.length, 29 * 2);
  assert.equal(chrget.slice(0, 6), "E67AD0"); // INC $7A, BNE: CHRGET at $0073
  const init = b["$E3BF (BASIC init: ADRAY2 $B391 and ADRAY1 $B1AA)"];
  assert.match(init, /A991A0B385058406/); // LDA #$91 LDY #$B3 STA $05 STY $06: ADRAY2 = $B391
  assert.match(init, /A9AAA0B185038404/); // ADRAY1 = $B1AA
  assert.match(init, /A94C85548D1003A948A0B28D11038C1203/); // JMP opcode at $0310, USR address $B248
  assert.equal(b["$E447 (BASIC vector table copied to $0300, 12 bytes)"], "8BE383A47CA51AA7E4A786AE");
  assert.match(lowMap, /Points to `\$B1AA`/);
  assert.match(lowMap, /Points to `\$B391`/);
  assert.match(lowMap, /Copied from ROM @ \$E3A2/);
  assert.match(lowMap, /Copied from ROM @ \$E447/);
  assert.match(lowMap, /Default address `\$B248`/);
  assert.match(memoryMap, /ADRAY1 \| \$0003-\$0004 \/ 3-4 \| FAC → integer jump vector \(\$B1AA\)/);
  assert.match(memoryMap, /ADRAY2 \| \$0005-\$0006 \/ 5-6 \| Integer → FAC jump vector \(\$B391\)/);
});

knowledgeTest(["MEM-011"], "BASIC READ/INPUT/GET saves TXTPTR in $4B/$4C and restores it from there", () => {
  assert.equal(sig.basicBytes["$AC1C (READ/INPUT/GET: LDA $7A, LDY $7B, STA $4B, STY $4C)"], "A57AA47B854B844C");
  assert.equal(sig.basicBytes["$ACA5 (LDA $4B, LDY $4C, STA $7A: TXTPTR restored)"], "A54BA44C857A");
  assert.match(memoryMap, /OPPTR \| \$004B-\$004C \/ 75-76 \| Operator table offset; also TXTPTR save for READ\/INPUT\/GET/);
});

knowledgeTest(["MEM-015"], "$02A6 selects the PAL or NTSC CIA1 timer value in IOINIT", () => {
  assert.equal(sig.kernalBytes["$FDDD (IOINIT: LDA $02A6, BEQ +10, LDA #$25: PAL timer value when $02A6 is not 0)"], "ADA602F00AA9258D");
  assert.match(memoryMap, /\$02A6: PAL\/NTSC flag; .* \(0 = NTSC\)/);
});

knowledgeTest(["MEM-034"], "KERNAL IRQ entry pushes A, X, Y before jumping through $0314/$0316; $EA7E reads $DC0D, $EA81 pops and RTI", () => {
  const b = sig.kernalBytes;
  assert.equal(b["$FF48 (IRQ entry: PHA, TXA, PHA, TYA, PHA, TSX, LDA $0104,X, AND #$10, BEQ, JMP ($0316), JMP ($0314))"], "488A489848BABD04012910F0036C16036C1403");
  assert.equal(b["$EA7E (LDA $DC0D; at $EA81: PLA, TAY, PLA, TAX, PLA, RTI)"], "AD0DDC68A868AA6840");
  const boot = read("data/context/bootstrap.md");
  assert.match(boot, /leave through `JMP \$EA81`, which restores A, X, Y and executes `RTI`/);
  assert.match(boot, /`\$EA7E` is the tail of `\$EA31`: it reads `\$DC0D`, then restores the registers and executes `RTI`/);
  assert.ok(!/to clear and `RTI`/.test(boot));
});

knowledgeTest(["MEM-118", "MEM-119"], "raster IRQ recipe: the KERNAL enables CIA1 timer A at reset, so the recipe disables it with $DC0D=$7F; $EA31 runs UDTIM on every call", () => {
  const b = sig.kernalBytes;
  // ROM bytes: IOINIT clears the CIA interrupt mask ($7F) but $FF6E then sets bit 7+0 ($81: timer A) and starts timer A ($DC0E |= $11)
  assert.equal(b["$FF6E (LDA #$81, STA $DC0D: CIA1 timer A interrupt enabled; LDA $DC0E, AND #$80, ORA #$11, STA $DC0E: timer A started)"], "A9818D0DDCAD0EDC298009118D0EDC");
  assert.equal(b["$FDA3 (IOINIT: LDA #$7F, STA $DC0D, STA $DD0D)"], "A97F8D0DDC8D0DDD");
  // $EA31 begins with JSR $FFEA, whose vector jumps to UDTIM at $F69B (the jiffy clock): once per call of $EA31
  assert.equal(b["$EA31 (JSR $FFEA: UDTIM, the jiffy clock)"], "20EAFF");
  assert.equal(b["$FFEA (UDTIM vector: JMP $F69B)"], "4C9BF6");
  const boot = read("data/context/bootstrap.md");
  const steps = boot.slice(boot.indexOf("## Raster IRQ Setup"), boot.indexOf("## Image & Sprites"));
  assert.match(steps, /`LDA #\$7F` \/ `STA \$DC0D`, then `LDA \$DC0D`/);
  assert.match(steps, /`JMP \$EA31` instead runs the KERNAL keyboard scan and the jiffy clock on every call/);
  assert.match(steps, /with two raster IRQs per frame the clock and key repeat run twice as fast/);
  // the CIA step comes before the step that enables the raster IRQ (CLI)
  assert.ok(steps.indexOf("`STA $DC0D`") < steps.indexOf("execute `CLI`"));
});
