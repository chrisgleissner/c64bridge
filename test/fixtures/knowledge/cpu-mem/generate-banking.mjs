#!/usr/bin/env node
// Generates banking-vice-3.10.json from VICE 3.10 source (src/c64/c64meminit.c, c64mem.c, c64memsc.c, c64cia2.c) and
// rom-signatures.json from the ROM images that ship with VICE. Oracle for the banking table in data/memory/memory-map.md.
// Usage: node generate-banking.mjs [--vice-src /path/to/vice-3.10] [--rom-dir /usr/local/share/vice/C64]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const src = arg("--vice-src", "/home/chris/dev/c64/vice-src/vice-3.10");
const romDir = arg("--rom-dir", "/usr/local/share/vice/C64");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const read = (f) => fs.readFileSync(path.join(src, f), "utf8");

const meminit = read("src/c64/c64meminit.c");
// 1. The mapping table in the comment of c64meminit.c: index = !GAME<<4 | !EXROM<<3 | CHAREN<<2 | HIRAM<<1 | LORAM.
const comment = /bit 4 - !game[\s\S]*?\*\//.exec(meminit)[0];
const rows = new Map();
for (const line of comment.split("\n")) {
  const m = /^\s*(\d+) 0x[0-9a-f]{2}\s*(.*)$/.exec(line);
  if (!m) continue;
  const cells = m[2].trim().split(/\s+/).filter(Boolean);
  rows.set(Number(m[1]), cells);
}
if (rows.size !== 32) throw new Error("expected 32 rows in the c64meminit.c comment table, got " + rows.size);
// 2. The three configuration arrays.
const array = (name) => {
  const body = new RegExp(`${name}\\[32\\] = \\{([^}]*)\\}`).exec(meminit)[1];
  return body.split(",").map((s) => s.trim()).filter(Boolean).map((s) => Number(s));
};
const io = array("c64meminit_io_config"), roml = array("c64meminit_roml_config"), romh = array("c64meminit_romh_config"), mapping = array("c64meminit_romh_mapping");
// 3. Which configurations map BASIC, KERNAL and the character ROM (read tables set in c64meminit.c and c64mem.c).
const listOf = (re, text) => new Set([...text.matchAll(re)].map((m) => Number(m[1])));
const basic = listOf(/mem_read_tab_set\(base \+ (\d+), i, c64memrom_basic64_read\)/g, meminit);
const kernal = listOf(/mem_read_tab_set\(base \+ (\d+), i, c64memrom_kernal64_read\)/g, meminit);
const chargen = listOf(/mem_read_tab\[(\d+)\]\[i\] = chargen_read;/g, read("src/c64/c64mem.c"));

const configs = [];
for (let i = 0; i < 32; i++) {
  const cell = rows.get(i);
  const a = { index: i, loram: i & 1, hiram: (i >> 1) & 1, charen: (i >> 2) & 1, exromLineLow: (i >> 3) & 1, gameLineLow: (i >> 4) & 1 };
  const ultimax = i >= 16 && i < 24;
  a.mode = ultimax ? "ultimax" : (i >> 3) === 0 ? "none" : (i >> 3) === 1 ? "8k" : "16k";
  // $8000: ROML; $A000: BASIC, ROMH or RAM; $D000: I/O, chargen or RAM; $E000: KERNAL, ROMH (Ultimax) or RAM
  a.d000 = io[i] === 1 ? "io" : io[i] === 2 ? "io" : chargen.has(i) ? "chargen" : "ram";
  a.roml = roml[i] === 1;
  a.a000 = ultimax ? "open" : romh[i] && mapping[i] === 0xa0 && basic.has(i) ? "basic-or-romh" : romh[i] && mapping[i] === 0xa0 ? "romh" : basic.has(i) ? "basic" : "ram";
  a.e000 = ultimax ? "romh" : kernal.has(i) ? "kernal" : "ram";
  a.open1000to7fff = ultimax;
  a.openC000 = ultimax;
  a.commentCells = cell;
  configs.push(a);
}

const c64mem = read("src/c64/c64memsc.c");
const mem_config = /mem_config = (\(\(\(~pport\.dir \| pport\.data\) & 0x7\) \| \(export\.exrom << 3\) \| \(export\.game << 4\)\));/.exec(c64mem)[1];
const vbank = /tmp = \(uint8_t\)~byte;\s*new_vbank = tmp & 3;/.test(read("src/c64/c64cia2.c"));
const chargenOpt = /vicii_set_chargen_addr_options\((0x[0-9a-f]+), (0x[0-9a-f]+)\)/.exec(c64mem);

const out = {
  schema: 1,
  generator: "test/fixtures/knowledge/cpu-mem/generate-banking.mjs",
  source: { code: "VICE", version: "3.10", files: ["src/c64/c64meminit.c", "src/c64/c64mem.c", "src/c64/c64memsc.c", "src/c64/c64cia2.c"], hashes: Object.fromEntries(["src/c64/c64meminit.c", "src/c64/c64mem.c", "src/c64/c64memsc.c", "src/c64/c64cia2.c"].map((f) => [f, sha(fs.readFileSync(path.join(src, f)))])) },
  indexFormula: "index = (!GAME line)<<4 | (!EXROM line)<<3 | CHAREN<<2 | HIRAM<<1 | LORAM  (bits 3 and 4 are 1 when the cartridge pulls EXROM / GAME low)",
  portToIndexExpression: mem_config,
  cpuPortLinesFollowDirectionRegister: "an input bit of $00 (DDR=0) acts as 1 for LORAM, HIRAM and CHAREN: (~DDR | DATA) & 7",
  vicBank: { formula: "bank = (~$DD00) & 3 (bits 1..0 of CIA2 port A are inverted)", sourceMatches: vbank, chargenAddrMask: chargenOpt[1], chargenAddrValue: chargenOpt[2], meaning: "the VIC reads the character ROM instead of RAM when (VIC address & 0x7000) == 0x1000, i.e. $1000-$1FFF in banks 0 and 2" },
  configs,
};
fs.writeFileSync(path.join(here, "banking-vice-3.10.json"), JSON.stringify(out, null, 1) + "\n");

// ROM signatures: the first bytes of each ROM (what the CPU sees at $A000, $D000 and $E000) and the bytes of the reset and IOINIT code.
const rom = (f) => fs.readFileSync(path.join(romDir, f));
const basicRom = rom("basic-901226-01.bin"), kernalRom = rom("kernal-901227-03.bin"), chargenRom = rom("chargen-901225-01.bin");
const hexRange = (b, from, n) => [...b.subarray(from, from + n)].map((x) => x.toString(16).padStart(2, "0").toUpperCase()).join("");
fs.writeFileSync(path.join(here, "rom-signatures.json"), JSON.stringify({
  schema: 1, generator: "test/fixtures/knowledge/cpu-mem/generate-banking.mjs",
  sha256: { BASIC: sha(basicRom), "KERNAL-03": sha(kernalRom), CHARGEN: sha(chargenRom) },
  basicAtA000: hexRange(basicRom, 0, 8), kernalAtE000: hexRange(kernalRom, 0, 8), chargenAtD000: hexRange(chargenRom, 0, 8),
  basicBytes: {
    "$AC1C (READ/INPUT/GET: LDA $7A, LDY $7B, STA $4B, STY $4C)": hexRange(basicRom, 0xac1c - 0xa000, 8),
    "$ACA5 (LDA $4B, LDY $4C, STA $7A: TXTPTR restored)": hexRange(basicRom, 0xaca5 - 0xa000, 6),
    "$ADB4 (OPMASK: LDA #0, STA $4D, JSR CHRGOT, SEC, SBC #$B1, BCC, CMP #3, BCS, CMP #1, ROL, EOR #1, EOR $4D)": hexRange(basicRom, 0xadb4 - 0xa000, 26),
  },
  kernalBytes: {
    "$FCE2 (RESET: LDX #$FF, SEI, TXS, CLD)": hexRange(kernalRom, 0xfce2 - 0xe000, 5),
    "$FDD5 (IOINIT: LDA #$E7, STA $01, LDA #$2F, STA $00)": hexRange(kernalRom, 0xfdd5 - 0xe000, 8),
    "$FDDD (IOINIT: LDA $02A6, BEQ +10, LDA #$25: PAL timer value when $02A6 is not 0)": hexRange(kernalRom, 0xfddd - 0xe000, 8),
    "$FCCA (cassette motor off: LDA $01, ORA #$20, STA $01, RTS)": hexRange(kernalRom, 0xfcca - 0xe000, 7),
    "$FF48 (IRQ entry: PHA, TXA, PHA, TYA, PHA, TSX, LDA $0104,X, AND #$10, BEQ, JMP ($0316), JMP ($0314))": hexRange(kernalRom, 0xff48 - 0xe000, 19),
    "$EA7E (LDA $DC0D; at $EA81: PLA, TAY, PLA, TAX, PLA, RTI)": hexRange(kernalRom, 0xea7e - 0xe000, 9),
    "$FF6E (LDA #$81, STA $DC0D: CIA1 timer A interrupt enabled; LDA $DC0E, AND #$80, ORA #$11, STA $DC0E: timer A started)": hexRange(kernalRom, 0xff6e - 0xe000, 15),
    "$FDA3 (IOINIT: LDA #$7F, STA $DC0D, STA $DD0D)": hexRange(kernalRom, 0xfda3 - 0xe000, 8),
    "$EA31 (JSR $FFEA: UDTIM, the jiffy clock)": hexRange(kernalRom, 0xea31 - 0xe000, 3),
    "$FFEA (UDTIM vector: JMP $F69B)": hexRange(kernalRom, 0xffea - 0xe000, 3),
    "$FAEF (tape pass 1 error log: LDX #$3D, CPX $9E, BCC, LDX $9E, LDA $AD, STA $0101,X, LDA $AC, STA $0100,X, INX, INX, STX $9E)": hexRange(kernalRom, 0xfaef - 0xe000, 22),
    "$E3A2 (CHRGET image, 29 bytes copied to $0073)": hexRange(kernalRom, 0xe3a2 - 0xe000, 29),
    "$E3BF (BASIC init: ADRAY2 $B391 and ADRAY1 $B1AA)": hexRange(kernalRom, 0xe3bf - 0xe000, 0x2c),
    "$E447 (BASIC vector table copied to $0300, 12 bytes)": hexRange(kernalRom, 0xe447 - 0xe000, 12),
  },
}, null, 1) + "\n");
console.log("wrote banking-vice-3.10.json and rom-signatures.json");
