// Printer facts of data/printer/*.md against the Ultimate printer emulation source at the commit registered in
// doc/knowledge/sources.md (1541U, 8094c1661), read from a committed extract of that commit, and the BASIC ROM.
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
// The source texts come from test/fixtures/knowledge/printer/1541u-8094c166-printer.json, extracted from the pinned commit
// by extract-printer-source.mjs. The fixture keeps the source line numbers, so the tests run in CI without a clone.
const fixture = JSON.parse(read("test/fixtures/knowledge/printer/1541u-8094c166-printer.json"));
const COMMIT = "8094c1661e492b82603607576c771bbf354ca039";
assert.equal(fixture.commit, COMMIT);
/** All stored lines of a file of the pinned source, joined (a partial extract holds only the lines the tests need). */
const show = (file) => {
  const segs = fixture.files[file];
  assert.ok(segs, `${file} is not in the fixture`);
  return segs.map((g) => g.lines.join("\n")).join("\n");
};
/** Line `n` of the pinned file (undefined when the fixture does not hold it). */
const lineAt = (file, n) => fixture.files[file]?.map((g) => (n >= g.from && n < g.from + g.lines.length ? g.lines[n - g.from] : undefined)).find((x) => x !== undefined);
/** The text of one `case` label of the source up to the next `case`. */
const caseBody = (src, label) => {
  const i = src.indexOf(label);
  assert.ok(i >= 0, `${label} not found`);
  const j = src.indexOf("case 0x", i + label.length);
  return src.slice(i, j < 0 ? undefined : j);
};

knowledgeTest(["PRN-107", "PRN-108", "PRN-109", "PRN-004"], "IEC printer: disabled by default, Bus ID 4 (4..5), emulation a setting with Commodore MPS as default; documented as prerequisites", () => {
  const src = show("software/io/printer/iec_printer.cc");
  assert.match(src, /CFG_PRINTER_ENABLE,\s+CFG_TYPE_ENUM,\s+"IEC printer",\s+"%s", en_dis, 0,\s+1, 0 \}/);
  assert.match(src, /CFG_PRINTER_ID,\s+CFG_TYPE_VALUE,\s+"Bus ID",\s+"%d", NULL,\s+4,\s+5, 4 \}/);
  assert.match(src, /CFG_PRINTER_EMULATION,\s+CFG_TYPE_ENUM,\s+"Emulation",\s+"%s", pr_emu, 0,\s+3, 0 \}/);
  assert.match(src, /pr_emu\[\] = \{ "Commodore MPS", "Epson FX-80\/JX-80", "IBM Graphics Printer", "IBM Proprinter" \}/);
  const config = show("software/components/config.cc");
  assert.match(config, /en_dis\[\]\s+= \{ "Disabled", "Enabled" \}/);
  const spec = read("data/printer/printer-spec.md");
  assert.match(spec, /`IEC printer` = Disabled/);
  assert.match(spec, /`Bus ID` is 4 \(default\) or 5/);
  assert.match(spec, /`Emulation` is a device setting \(Commodore MPS by default/);
  assert.match(read("data/printer/printer-prompts.md"), /`IEC printer` must be enabled/);
});

knowledgeTest(["PRN-110", "PRN-111"], "Epson emulation: CR does not advance, LF does; BASIC PRINT# sends LF only for file numbers above 127, so the Epson examples add CHR$(10)", () => {
  const src = show("software/io/printer/mps_printer_epson.cc");
  const cr = caseBody(src, "case 0x0D:");
  assert.match(cr, /head_x\s+= margin_left/);
  assert.ok(!/head_y/.test(cr));
  const lf = caseBody(src, "case 0x0A:");
  assert.match(lf, /head_y \+= interline/);
  assert.match(lf, /head_x\s+= margin_left/);
  // the automatic LF exists only in the IBM Proprinter source
  const all = ["mps_printer_cbm.cc", "mps_printer_epson.cc", "mps_printer_ibmgp.cc", "mps_printer_ibmpp.cc"].map((f) => show(`software/io/printer/${f}`));
  assert.deepEqual(all.map((s) => /auto_lf/.test(s)), [false, false, false, true]);
  // BASIC ROM $AAD7: LDA #$0D, JSR $AB47, BIT $13, BPL +5, LDA #$0A, JSR $AB47 (the LF is sent only when bit 7 of $13 is set)
  assert.equal(fixture.rom.BASIC.bytes["$AAD7"], "a90d2047ab24131005a90a2047");
  const spec = read("data/printer/printer-spec.md");
  const epson = spec.slice(spec.indexOf("### Epson FX BASIC"), spec.indexOf("## ✳️"));
  const lines = epson.split("\n").filter((l) => /^(20|30) PRINT#1,/.test(l));
  assert.equal(lines.length, 2);
  for (const l of lines) assert.match(l, /CHR\$\(10\)$/, "every text line of the Epson example ends with LF");
  assert.match(epson, /`OPEN129,4`/);
  assert.ok(!/DIP switch 2-4 can add the line feed automatically/.test(spec));
});

knowledgeTest(["PRN-113"], "Epson double width: SO and ESC SO set it; DC4, ESC W, ESC ! and ESC @ (Init) clear it; LF, CR and FF do not", () => {
  const src = show("software/io/printer/mps_printer_epson.cc");
  const base = show("software/io/printer/mps_printer.cc");
  for (const label of ["case 0x0A:", "case 0x0C:", "case 0x0D:"]) assert.ok(!/double_width/.test(caseBody(src, label)), label);
  assert.match(caseBody(src, "case 0x0E:"), /double_width = true/);
  assert.match(caseBody(src, "case 0x14:"), /double_width = false/);
  assert.match(src, /case 0x40:\s+\/\/ ESC @[^\n]*\n\s+Init\(\);/);
  const init = base.slice(base.indexOf("MpsPrinter::Init(void)"));
  assert.match(init.slice(0, init.indexOf("\n}\n")), /double_width\s+= false;/);
  assert.match(src, /double_width = \(input & 0x20\)/);
  assert.match(src, /double_width = \(input & 1\)/);
  const doc = read("data/printer/printer-epson.md");
  assert.match(doc, /`SO` and `ESC W 1` stay on until `DC4`, `ESC W 0`, `ESC !` with bit 5 clear or `ESC @`/);
  assert.ok(!/`SO` ends with the line/.test(doc));
});

knowledgeTest(["PRN-065"], "MPS column positioning moves the head only to the right (source: new column x 24 must exceed head_x)", () => {
  const src = show("software/io/printer/mps_printer_cbm.cc");
  assert.match(src, /param_build < 80 && \(param_build \* 24 \) > head_x/);
  assert.match(read("data/printer/printer-commodore.md"), /moves the head only to the right: a column at or left of the current head position is ignored/);
});

const EPSON = "software/io/printer/mps_printer_epson.cc";
const CBM = "software/io/printer/mps_printer_cbm.cc";

knowledgeTest(["PRN-114"], "Epson ESC ^ ends after n + 256*m bytes (two per column) and sets the 9th pin for any non-zero second byte; ESC K/L/Y/Z/* count columns", () => {
  const src = show(EPSON);
  // the ESC ^ parameter handler (line 868 of the pinned file): the data state ends at param_count >= param_build + 3
  assert.match(lineAt(EPSON, 868), /case 0x5E:\s+\/\/ ESC \^/);
  const caret = caseBody(src.slice(src.indexOf("case 0x5E:  // ESC ^ : 9-dot high strips BIM printing", src.indexOf("EpsonBim(input)"))), "case 0x5E:");
  assert.match(caret, /param_build = input;[\s\S]*param_build \|= input<<8;/);
  assert.match(caret, /if \(param_count >= param_build \+3\)\s+state = MPS_PRINTER_STATE_INITIAL;/);
  assert.match(caret, /EpsonBim9\(keep, input\)/); // one call per byte pair
  // ESC K ... ESC Y: one EpsonBim call per byte and the end test is param_count - 2 >= param_build, so the count is columns
  const y = caseBody(src.slice(src.lastIndexOf("case 0x59:  // ESC Y")), "case 0x59:");
  assert.match(y, /head_x \+= EpsonBim\(input\);\s+if \(param_count - 2 >= param_build\)/);
  // the 9th pin: any non-zero low byte
  const bim9 = src.slice(src.indexOf("MpsPrinter::EpsonBim9"));
  assert.match(bim9.slice(0, bim9.indexOf("\n}\n")), /if \(low\)\s+\{\s+Dot\(head_x, head_y\+spacing_y\[MPS_PRINTER_SCRIPT_NORMAL\]\[8\], true\);/);
  const doc = read("data/printer/printer-epson-bitmap.md");
  assert.match(doc, /For `ESC \^`, the Ultimate emulation takes `n \+ 256\*m` \*\*bytes\*\*/);
  assert.match(doc, /any non-zero `b2`/);
  assert.ok(!/bit 7 of `b2`/.test(doc));
});

knowledgeTest(["PRN-115"], "ESC Y and ESC L use the same 120 dpi spacing (density table rows 1 and 2 are equal)", () => {
  const src = show(EPSON);
  const table = src.slice(src.indexOf("static uint8_t density_tab[7][3]"));
  const rows = [...table.slice(0, table.indexOf("};")).matchAll(/\{ (\d), (\d), (\d) \}/g)].map((m) => m.slice(1).join(","));
  assert.equal(rows[1], rows[2]);
  assert.equal(rows[1], "2,2,2");
  const base = show("software/io/printer/mps_printer.cc");
  assert.match(base, /bim_L_density   = 1;/);
  assert.match(base, /bim_Y_density   = 2;/);
});

knowledgeTest(["PRN-073", "PRN-068"], "Commodore bit image: CHR$(15) leaves the mode, a printable byte below 128 does too, bytes of 128 and up are data", () => {
  const src = show(CBM);
  assert.match(lineAt(CBM, 238), /if \(bim_mode && \(input & 0x80\)\)/);
  assert.match(caseBody(src, "case 0x0F:"), /bim_mode = false;/);
  const dflt = src.slice(src.indexOf("default:    // maybe a printable character"));
  assert.match(dflt, /if \(bim_mode && \(input & 0x80\)\)\s+\{\s+head_x \+= CBMBim\(input & 0x7F\);/);
  assert.match(dflt.slice(0, 700), /if \(IsPrintable\(input\)\)\s+\{\s+bim_mode = false;/);
  assert.match(read("data/printer/printer-commodore-bitmap.md"), /\| Exit Bit Image \| `CHR\$\(15\)` \| Ultimate emulation: also a printable byte below 128/);
});

knowledgeTest(["PRN-102", "PRN-116"], "Commodore ESC = is parsed and ignored; FF ejects the page; the printer buffer is 256 bytes", () => {
  const src = show(CBM);
  assert.match(lineAt(CBM, 397), /case 0x3D:\s+\/\/ ESC = : Down Line Loading/);
  assert.match(lineAt(CBM, 510), /case 0x3D:.*\(parse but ignore\)/);
  assert.match(caseBody(src.slice(src.indexOf(lineAt(CBM, 510))), "case 0x3D:"), /param_count == param_build\+2\)\)\s+state = MPS_PRINTER_STATE_INITIAL;/);
  assert.match(caseBody(src, "case 0x0C:"), /FormFeed\(\);/);
  assert.match(caseBody(show(EPSON), "case 0x0C:"), /FormFeed\(\);/);
  assert.match(show("software/io/printer/iec_printer.h"), /#define IEC_PRINTER_BUFFERSIZE\s+256/);
});

knowledgeTest(["PRN-013", "PRN-023", "PRN-028", "PRN-029", "PRN-096"], "Epson ESC handlers cited in the cheat sheet (ESC @, ESC E, ESC Q, ESC l, ESC ^) lie within the cited line ranges 322-580 and 868-885", () => {
  const at = (n, re) => assert.match(lineAt(EPSON, n), re, `line ${n}`);
  at(433, /case 0x40:\s+\/\/ ESC @/);
  at(454, /case 0x45:\s+\/\/ ESC E/);
  at(508, /case 0x51:\s+\/\/ ESC Q/);
  at(557, /case 0x6C:\s+\/\/ ESC l/);
  at(541, /case 0x5E:\s+\/\/ ESC \^/);
  at(868, /case 0x5E:\s+\/\/ ESC \^/);
});

knowledgeTest(["PRN-117", "PRN-118"], "Output type setting and Epson ESC & are present in the pinned source; the Commodore interpreter has no ESC &", () => {
  const src = show("software/io/printer/iec_printer.cc");
  assert.match(src, /pr_typ\[\] = \{ "RAW", "ASCII", "PNG B&W", "PNG COLOR" \}/);
  assert.match(src, /CFG_PRINTER_TYPE,\s+CFG_TYPE_ENUM,\s+"Output type",\s+"%s", pr_typ, 0,\s+3, 2 \}/);
  assert.match(src, /CFG_PRINTER_FILENAME,\s+CFG_TYPE_STRING,\s+"Output file",[^\n]*"printer"/);
  assert.match(lineAt(EPSON, 345), /case 0x26:\s+\/\/ ESC &/);
  assert.match(lineAt(EPSON, 611), /case 0x26:\s+\/\/ ESC &/);
  assert.ok(!/case 0x26:/.test(show(CBM)), "Commodore interpreter has no ESC &");
  const spec = read("data/printer/printer-spec.md");
  assert.match(spec, /`Output type` must be PNG B&W \(default\) or PNG COLOR/);
  assert.match(spec, /`Output file` \(default `printer`\)/);
});
