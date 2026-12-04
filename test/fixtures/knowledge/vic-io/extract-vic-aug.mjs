#!/usr/bin/env node
// Extracts tables from Christian Bauer's VIC-II article (text revision 1996-08-28, registered as VIC-AUG) into
// vic-aug-1996-08-28.json. The article is not committed (not ours to redistribute); fetch it from
//   https://www.zimmers.net/cbmpics/cbm/c64/vic-ii.txt
// and pass its path. The script refuses a file with a different SHA-256.
// Usage: node extract-vic-aug.mjs /path/to/vic-ii.txt
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
if (!file) throw new Error("usage: extract-vic-aug.mjs /path/to/vic-ii.txt");
const buf = fs.readFileSync(file);
const SHA = "073fc5cd3572878edb9c7756809f7159d548fa76f9c27d054a58c9623af566e3";
const got = crypto.createHash("sha256").update(buf).digest("hex");
if (got !== SHA) throw new Error(`unexpected article SHA-256 ${got}`);
const text = buf.toString("latin1").replace(/\r/g, "");
const lines = text.split("\n");

// 3.2 register table
const start = lines.findIndex((l) => /^ #\| Adr\.\s+\|Bit7/.test(l));
if (start < 0) throw new Error("register table not found");
const registers = [];
for (let i = start; i < start + 100; i++) {
  const m = /^\s*(\d+)\|\s*\$(d0[0-9a-f]{2})\s*\|(.*)\|\s+(.*)$/.exec(lines[i]);
  if (!m) continue;
  const cells = m[3].split("|");
  const bits = [];
  for (const c of cells) {
    const n = Math.round((c.length + 1) / 5);
    if (5 * n - 1 !== c.length) throw new Error(`register ${m[1]}: bad cell width ${c.length}`);
    for (let k = 0; k < n; k++) bits.push(c.trim());
  }
  if (bits.length !== 8) throw new Error(`register ${m[1]}: ${bits.length} bits`);
  registers.push({ index: Number(m[1]), address: "$" + m[2], bits, function: m[4].trim() });
}
if (registers.length !== 47) throw new Error(`expected 47 registers, found ${registers.length}`);

// 3.4 chip tables
const chips = {};
const dims = /6567R56A \| NTSC-M \|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)\s*\n\s*6567R8\s+\| NTSC-M \|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)\s*\n\s*6569\s+\|\s+PAL-B\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+)/.exec(text);
if (!dims) throw new Error("chip dimension table not found");
[["6567R56A", 1], ["6567R8", 5], ["6569", 9]].forEach(([n, i]) => { chips[n] = { rasterLines: +dims[i], visibleLines: +dims[i + 1], cyclesPerLine: +dims[i + 2], visiblePixelsPerLine: +dims[i + 3] }; });
const pos = /6567R56A \|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s*\n\s*6567R8\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s*\n\s*6569\s+\|\s+(\d+)\s+\|\s+(\d+)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)/.exec(text);
if (!pos) throw new Error("chip position table not found");
[["6567R56A", 1], ["6567R8", 9], ["6569", 17]].forEach(([n, i]) => {
  Object.assign(chips[n], { firstVblankLine: +pos[i], lastVblankLine: +pos[i + 1], firstXOfLine: +pos[i + 2], firstVisibleX: +pos[i + 4], lastVisibleX: +pos[i + 6] });
});

// window dimensions and border comparison values
const rsel = [...text.matchAll(/^\s+([01]) \| (\d+) text lines\/(\d+) pixels \|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)/gm)].map((m) => ({ rsel: +m[1], rows: +m[2], pixels: +m[3], firstLine: +m[4], lastLine: +m[6] }));
const csel = [...text.matchAll(/^\s+([01]) \| (\d+) characters\/(\d+) pixels \|\s+(\d+) \(\$([0-9a-f]+)\)\s+\|\s+(\d+) \(\$([0-9a-f]+)\)/gm)].map((m) => ({ csel: +m[1], columns: +m[2], pixels: +m[3], firstX: +m[4], lastX: +m[6] }));
if (rsel.length !== 2 || csel.length !== 2) throw new Error("window tables not found");
const hc = /Left  \|\s+(\d+) \(\$[0-9a-f]+\)\s+\|\s+(\d+) \(\$[0-9a-f]+\)\s*\n\s*Right \|\s+(\d+) \(\$[0-9a-f]+\)\s+\|\s+(\d+) \(\$[0-9a-f]+\)/.exec(text);
const vc = /Top\s+\|\s+(\d+) \(\$[0-9a-f]+\)\s+\|\s+(\d+) \(\$[0-9a-f]+\)\s*\n\s*Bottom \|\s+(\d+) \(\$[0-9a-f]+\)\s+\|\s+(\d+) \(\$[0-9a-f]+\)/.exec(text);
if (!hc || !vc) throw new Error("border comparison tables not found");
const border = { horizontal: { csel0: { left: +hc[1], right: +hc[3] }, csel1: { left: +hc[2], right: +hc[4] } }, vertical: { rsel0: { top: +vc[1], bottom: +vc[3] }, rsel1: { top: +vc[2], bottom: +vc[4] } } };

// 3.12 interrupt sources
const irq = [...text.matchAll(/^\s+([0-3]) \| (RST|MBC|MMC|LP )\|/gm)].map((m) => ({ bit: +m[1], name: m[2].trim() }));

// statements used by the document (checked by text search, recorded with the section they come from)
const flat = text.replace(/[\s|]+/g, " ");
const has = (s) => flat.includes(s.replace(/[\s|]+/g, " "));
const statements = {
  unusedBitsReadOne: has("are not connected and give \"1\" on reading"),
  mirroredEvery64: has("repeated each 64 bytes in the area $d000-$d3ff"),
  unusedAddressesReadFF: has("The unused addresses $d02f-$d03f give $ff on reading"),
  collisionRegistersClearedOnRead: has("The registers $d01e and $d01f cannot be written and are automatically"),
  rasterCompareCycle: has("The test for reaching the\n    |    | interrupt raster line is done in cycle 0 of every line (for line\n    |    | 0, in cycle 1)"),
  irqBit7: has("The bit 7 in the latch $d019 reflects the inverted state of the IRQ output"),
  badLineCondition: has("RASTER >= $30 and RASTER\n <= $f7 and the lower three bits of RASTER are equal to YSCROLL and if the\n DEN bit was set during an arbitrary cycle of raster line $30"),
  badLineStuns40to43: has("stun\" the processor for 40-43 cycles"),
  cAccessCycles15to54: has("one c-access is done in the second\n   phase of every clock cycle in the range 15-54"),
  baFromCycle12: has("If there is a Bad Line Condition in cycles 12-54, BA is set low"),
  sprite2CyclesPerSprite: has("in the second case it needs 2 cycles per sprite"),
  cycleNumbersOnly6569: has("the cycle numbers are only valid for the 6569"),
  refresh5PerLine: has("five read accesses in every raster line for the refresh"),
  refreshResetFFLine0: has("The counter is reset to $ff in raster line 0"),
  pollutedColorRamUpper: has("The upper 4 bits are\nopen and have \"random\" values on reading"),
  de00ReadsVicFetchOnSome: has("on some C64, this data is not \"random\" at all but rather identical to"),
  lightPenOneEdgePerFrame: has("Only one negative edge on LP is recognized per frame"),
  lightPenCiaPortBBit4: has("This is done with bit 4 of port B of CIA A ($dc01/$dc03)"),
  colourRamAddressedBy10Bits: has("The Color RAM is addressed by the lower 10 bits of\nthe VIC address bus"),
  charRomVicAddress1000InBanks0And2: has("The Char ROM is mapped in at the VIC addresses $1000-$1fff in banks 0 and\n2"),
  firstCollisionOnlyIrq: has("only the first collision will trigger an\ninterrupt"),
  videoMatrixIs1000: has("an area of 1000 video addresses"),
  rcIncrementedInDisplayState: has("If the video logic is in display state afterwards (this is always the case\n   if there is a Bad Line Condition), RC is incremented."),
  spriteRule3Cycles55And56: has("In the first phases of cycle 55 and 56, the VIC checks for every sprite"),
  spriteRule4Cycle58: has("In the first phase of cycle 58, the MC of every sprite is loaded from"),
};
for (const [k, v] of Object.entries(statements)) if (!v) throw new Error("statement not found in article: " + k);

const out = {
  schema: 1,
  generator: "test/fixtures/knowledge/vic-io/extract-vic-aug.mjs",
  source: "VIC-AUG: Christian Bauer, The MOS 6567/6569 video controller (VIC-II) and its application in the Commodore 64, text revision 1996-08-28",
  articleSha256: SHA,
  sections: { registers: "3.2", chips: "3.4", windows: "3.4", border: "3.9", interrupts: "3.12", statements: "various" },
  registers, chips, windowRows: rsel, windowColumns: csel, border, interruptSources: irq, statements,
};
fs.writeFileSync(path.join(here, "vic-aug-1996-08-28.json"), JSON.stringify(out, null, 1) + "\n");
console.log("wrote vic-aug-1996-08-28.json", registers.length, "registers", JSON.stringify(chips));
