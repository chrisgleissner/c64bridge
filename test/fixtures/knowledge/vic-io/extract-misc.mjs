#!/usr/bin/env node
// Extracts (1) the error message table of the 1541 DOS 2.6 ROM (VICE DRIVES/dos1541-325302-01+901229-05.bin, registered
// as DOS1541) by decoding it the way the ROM routine at $E706 does, and (2) the KERNAL jump table names and addresses of
// cc65 asminc/cbm_kernal.inc (registered as CC65) into dos1541-errors.json and cc65-kernal-names.json.
// Table format (from the routine at $E706): the table starts at $E4FC and ends at $E60A. An entry is key bytes (bit 7
// clear), then text whose first and last byte have bit 7 set; text bytes below $20 are tokens, i.e. keys of other entries
// that are inserted after a space.
// Usage: node extract-misc.mjs [dos-rom] [cc65-dir]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const romPath = process.argv[2] ?? "/usr/local/share/vice/DRIVES/dos1541-325302-01+901229-05.bin";
const cc65 = process.argv[3] ?? "/home/chris/dev/c64/cc65";
const rom = fs.readFileSync(romPath);
const sha = crypto.createHash("sha256").update(rom).digest("hex");
if (sha !== "d1d45afb46fd4e2b48d93ca367b889d75654a3b7acf73044e51f6d880c09369e") throw new Error("unexpected DOS ROM " + sha);
const entries = [];
let p = 0xe4fc;
while (p < 0xe60a) {
  const keys = [];
  while (!(rom[p - 0xc000] & 0x80)) keys.push(rom[p++ - 0xc000]);
  const text = [rom[p++ - 0xc000] & 0x7f];
  for (;;) { const b = rom[p++ - 0xc000]; text.push(b & 0x7f); if (b & 0x80) break; }
  entries.push({ keys, text });
}
const expand = (n) => { const e = entries.find((x) => x.keys.includes(n)); return e.text.map((c) => (c < 0x20 ? " " + expand(c) : String.fromCharCode(c))).join(""); };
const messages = {};
for (const e of entries) for (const k of e.keys) if (k >= 0x20) messages[k.toString(16).padStart(2, "0")] = expand(k);
messages["00"] = expand(0);
messages["01"] = expand(1);
fs.writeFileSync(path.join(here, "dos1541-errors.json"), JSON.stringify({ rom: { name: "DOS1541", sha256: sha }, note: "keys are BCD error numbers; texts as the ROM routine builds them (a token inserts a space before its text)", messages }, null, 1) + "\n");
const inc = fs.readFileSync(path.join(cc65, "asminc/cbm_kernal.inc"), "utf8").split("\n");
const names = {};
inc.forEach((l, i) => { const m = /^\s*([A-Z]+)\s*:=\s*\$(FF[0-9A-F]{2})\s*$/.exec(l); if (m) names[m[1]] = "$" + m[2]; });
fs.writeFileSync(path.join(here, "cc65-kernal-names.json"), JSON.stringify({ source: "CC65 cc3c40c54e51b2d9a22b63c85c418a2b11763377 asminc/cbm_kernal.inc", names }, null, 1) + "\n");
console.log(Object.keys(messages).length, "messages", Object.keys(names).length, "kernal names");
