#!/usr/bin/env node
// Extracts the entry headings of Mapping the Commodore 64 for $0000-$03FF ("<dec> $<hex> LABEL") into map64-labels-0000-03ff.json.
// Only addresses, ranges and label names are kept (facts), not MAP64's text. Oracle for the low-memory tables.
// Usage: node generate-map64-labels.mjs [path/to/Computes_Mapping_the_Commodore_64.pdf]   (needs pdftotext)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pdf = process.argv[2] ?? "/home/chris/dev/c64/books/Computes_Mapping_the_Commodore_64.pdf";
const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8", maxBuffer: 64 << 20 });
const entries = [];
for (const line of text.split("\n")) {
  const m = /^(\d+)(?:-(\d+))?\s+\$([0-9A-F]+)(?:-\$([0-9A-F]+))?\s{2,}([A-Z][A-Z0-9]{1,8})\b/.exec(line);
  if (!m) continue;
  const start = parseInt(m[3], 16);
  if (start > 0x3ff || Number(m[1]) !== start) continue;
  const end = m[4] ? parseInt(m[4], 16) : start;
  if (/^(BNE|INC|BCS|CMP|BEQ|SEC|SBC|POINTB|EXIT)$/.test(m[5])) continue; // lines of the CHRGET listing
  entries.push({ start, end, label: m[5] });
  if (m[5] === "TBUFFER") break; // last entry of the low-memory section; keyword tables follow
}
// Headings that pdftotext garbles (OCR of the scanned book): "$14-$ 15", "CMPO", "$B2$B3", labels on the following line.
// Each was checked against the PDF text; the range is the one MAP64 prints.
const CORRECTIONS = [
  { start: 0x14, end: 0x15, label: "LINNUM" }, { start: 0x17, end: 0x18, label: "LASTPT" }, { start: 0x6f, end: 0x6f, label: "ARISGN" },
  { start: 0xa3, end: 0xa3, label: "TSFCNT" }, { start: 0xa4, end: 0xa4, label: "TBTCNT" },
  { start: 0xb0, end: 0xb1, label: "CMP0" }, { start: 0xb2, end: 0xb3, label: "TAPE1" },
  { start: 0x283, end: 0x284, label: "MEMSIZ" }, { start: 0x289, end: 0x289, label: "XMAX" },
];
for (const c of CORRECTIONS) if (!entries.some((e) => e.start === c.start && e.label === c.label)) entries.push(c);
entries.sort((a, b) => a.start - b.start);
const seen = new Set();
const unique = entries.filter((e) => { const k = `${e.start}-${e.label}`; if (seen.has(k)) return false; seen.add(k); return true; });
fs.writeFileSync(path.join(here, "map64-labels-0000-03ff.json"), JSON.stringify({
  schema: 1, generator: "test/fixtures/knowledge/cpu-mem/generate-map64-labels.mjs",
  source: { code: "MAP64", pdfSha256: crypto.createHash("sha256").update(fs.readFileSync(pdf)).digest("hex") },
  note: "label headings of MAP64 entries at $0000-$03FF; MAP64 has typos in some ranges (for example JMPER 84-85 $54-$56, MEMSIZ $282-$284)",
  entries: unique,
}, null, 1) + "\n");
console.log("entries:", unique.length);
