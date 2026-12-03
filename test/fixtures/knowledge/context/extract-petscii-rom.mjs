// Regenerates petscii-rom-bytes.json: bytes of the BASIC, KERNAL and character ROM images (SHA-256 in doc/knowledge/sources.md)
// that data/context/bootstrap.md relies on. Usage: node extract-petscii-rom.mjs [ROM directory, default /usr/local/share/vice/C64]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2] ?? "/usr/local/share/vice/C64";
const img = (f) => fs.readFileSync(path.join(dir, f));
const basic = img("basic-901226-01.bin"), kernal = img("kernal-901227-03.bin"), chargen = img("chargen-901225-01.bin");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const hex = (b, base, addr, n) => b.subarray(addr - base, addr - base + n).toString("hex");
const out = {
  schema: 1, generator: "test/fixtures/knowledge/context/extract-petscii-rom.mjs",
  sha256: { BASIC: sha(basic), "KERNAL-03": sha(kernal), CHARGEN: sha(chargen) },
  kernal: {
    "$E8DA": hex(kernal, 0xe000, 0xe8da, 16), // colour code table, in VIC colour order (index 2 = red)
    "$E785": hex(kernal, 0xe000, 0xe785, 6), // CMP #$12 / BNE / STA $C7: reverse on
    "$EC44": hex(kernal, 0xe000, 0xec44, 24), // CMP #$0E / BNE / LDA $D018 / ORA #$02 / BNE / ... / STA $D018: lower case
    "$E72A": hex(kernal, 0xe000, 0xe72a, 7), // CMP #$0D / BNE / JMP $E891: RETURN
  },
  basic: { "$B487": hex(basic, 0xa000, 0xb487, 30) }, // STRLIT: terminators $22 and 0 only
  chargen: Object.fromEntries([0x1c, 0x1e].map((c) => [`screenCode${c.toString(16).toUpperCase()}`, { set1: hex(chargen, 0, c * 8, 8), set2: hex(chargen, 0, 0x800 + c * 8, 8) }])),
};
fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "petscii-rom-bytes.json"), JSON.stringify(out, null, 1) + "\n");
