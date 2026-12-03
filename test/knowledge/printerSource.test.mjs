// Printer facts of data/printer/*.md against the Ultimate printer emulation source at the commit registered in
// doc/knowledge/sources.md (1541U, 8094c1661), read with `git show` from a local clone, and the BASIC ROM.
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const repo = process.env.U1541_REPO ?? "/home/chris/dev/c64/1541ultimate";
const COMMIT = "8094c1661e492b82603607576c771bbf354ca039";
const show = (file) => {
  const r = spawnSync("git", ["-C", repo, "show", `${COMMIT}:${file}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
};
/** The text of one `case` label of the source up to the next `case`. */
const caseBody = (src, label) => {
  const i = src.indexOf(label);
  assert.ok(i >= 0, `${label} not found`);
  const j = src.indexOf("case 0x", i + label.length);
  return src.slice(i, j < 0 ? undefined : j);
};

knowledgeTest(["PRN-107", "PRN-108", "PRN-109", "PRN-004"], "IEC printer: disabled by default, Bus ID 4 (4..5), emulation a setting with Commodore MPS as default; documented as prerequisites", (t) => {
  const src = show("software/io/printer/iec_printer.cc");
  if (!src) { t.skip(`no 1541ultimate clone at ${repo}`); return; }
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

knowledgeTest(["PRN-110", "PRN-111"], "Epson emulation: CR does not advance, LF does; BASIC PRINT# sends LF only for file numbers above 127, so the Epson examples add CHR$(10)", (t) => {
  const src = show("software/io/printer/mps_printer_epson.cc");
  if (!src) { t.skip(`no 1541ultimate clone at ${repo}`); return; }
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
  const basic = fs.readFileSync(process.env.BASIC_ROM ?? "/usr/local/share/vice/C64/basic-901226-01.bin");
  assert.equal(basic.subarray(0xaad7 - 0xa000, 0xaad7 - 0xa000 + 13).toString("hex"), "a90d2047ab24131005a90a2047");
  const spec = read("data/printer/printer-spec.md");
  const epson = spec.slice(spec.indexOf("### Epson FX BASIC"), spec.indexOf("## ✳️"));
  const lines = epson.split("\n").filter((l) => /^(20|30) PRINT#1,/.test(l));
  assert.equal(lines.length, 2);
  for (const l of lines) assert.match(l, /CHR\$\(10\)$/, "every text line of the Epson example ends with LF");
  assert.match(epson, /`OPEN129,4`/);
  assert.ok(!/DIP switch 2-4 can add the line feed automatically/.test(spec));
});

knowledgeTest(["PRN-113"], "Epson double width: SO and ESC SO set it; DC4, ESC W, ESC ! and ESC @ (Init) clear it; LF, CR and FF do not", (t) => {
  const src = show("software/io/printer/mps_printer_epson.cc");
  const base = show("software/io/printer/mps_printer.cc");
  if (!src || !base) { t.skip(`no 1541ultimate clone at ${repo}`); return; }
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

knowledgeTest(["PRN-065"], "MPS column positioning moves the head only to the right (source: new column x 24 must exceed head_x)", (t) => {
  const src = show("software/io/printer/mps_printer_cbm.cc");
  if (!src) { t.skip(`no 1541ultimate clone at ${repo}`); return; }
  assert.match(src, /param_build < 80 && \(param_build \* 24 \) > head_x/);
  assert.match(read("data/printer/printer-commodore.md"), /moves the head only to the right: a column at or left of the current head position is ignored/);
});
