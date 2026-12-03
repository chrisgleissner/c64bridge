// Regenerates 1541u-8094c166-printer.json from a clone of the 1541ultimate repository at the pinned commit
// (doc/knowledge/sources.md, "1541U") and the BASIC ROM image 901226-01 (SHA-256 in sources.md).
// Usage: node extract-printer-source.mjs <path to 1541ultimate clone> [ROM directory, default /usr/local/share/vice/C64]
// The fixture keeps the line numbers of the pinned source, so registry citations (`src:1541U:<file>:<lines>`) can be checked.
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = "8094c1661e492b82603607576c771bbf354ca039";
const repo = process.argv[2];
if (!repo) { console.error("usage: extract-printer-source.mjs <1541ultimate clone>"); process.exit(2); }
const P = "software/io/printer/";
const show = (f) => {
  const r = spawnSync("git", ["-C", repo, "show", `${COMMIT}:${f}`], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git show ${COMMIT}:${f} failed: ${r.stderr}`);
  return r.stdout.split("\n");
};
/** `ranges`: "all", an array of [from, to] (1-based, inclusive), or { grep: RegExp } for every matching line. */
const files = {
  [`${P}mps_printer_epson.cc`]: "all",
  [`${P}mps_printer_cbm.cc`]: "all",
  [`${P}mps_printer.h`]: "all",
  [`${P}mps_printer.cc`]: [[640, 720], [935, 955]],
  [`${P}iec_printer.cc`]: [[60, 100], [205, 215]],
  [`${P}iec_printer.h`]: [[40, 50]],
  "software/components/config.cc": [[960, 966]],
  [`${P}mps_printer_ibmgp.cc`]: { grep: "auto_lf" },
  [`${P}mps_printer_ibmpp.cc`]: { grep: "auto_lf" },
};
const out = { schema: 1, source: "1541U", commit: COMMIT, generator: "test/fixtures/knowledge/printer/extract-printer-source.mjs", files: {} };
for (const [f, spec] of Object.entries(files)) {
  const lines = show(f);
  let segs;
  if (spec === "all") segs = [[1, lines.length]];
  else if (Array.isArray(spec)) segs = spec;
  else segs = lines.map((l, i) => (new RegExp(spec.grep).test(l) ? [i + 1, i + 1] : null)).filter(Boolean);
  out.files[f] = segs.map(([from, to]) => ({ from, lines: lines.slice(from - 1, to) }));
}
const romDir = process.argv[3] ?? "/usr/local/share/vice/C64";
const basic = fs.readFileSync(path.join(romDir, "basic-901226-01.bin"));
// BASIC $AAD7 (PRINT# end of line): LDA #$0D, JSR $AB47, BIT $13, BPL +5, LDA #$0A, JSR $AB47
out.rom = { BASIC: { sha256: crypto.createHash("sha256").update(basic).digest("hex"), bytes: { "$AAD7": basic.subarray(0xaad7 - 0xa000, 0xaad7 - 0xa000 + 13).toString("hex") } } };
const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "1541u-8094c166-printer.json");
fs.writeFileSync(dest, JSON.stringify(out, null, 1) + "\n");
console.log(`wrote ${dest}`);
