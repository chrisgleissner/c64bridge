// data/drive/drive-spec.md and printer-spec.md against the 1541 DOS 2.6 ROM (error table decoded as the ROM routine does),
// the VICE c1541 tool (disk layout), cc65 (KERNAL jump table names) and arithmetic. VICE drive experiment: vicCiaVice.test.mjs.
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { skipOrFail } from "../helpers/knowledgeVice.mjs";
import { fx, md, tableRows } from "./vicIoSupport.mjs";

const drive = md("data/drive/drive-spec.md");
const printer = md("data/printer/printer-spec.md");
const dos = fx("dos1541-errors.json");
const names = fx("cc65-kernal-names.json").names;

knowledgeTest(["DRV-036", "DRV-037", "DRV-038", "DRV-039", "DRV-040", "DRV-041", "DRV-042", "DRV-043", "DRV-044", "DRV-045", "DRV-046", "DRV-047", "DRV-048", "DRV-049", "DRV-050", "DRV-051", "DRV-052", "DRV-053", "DRV-054", "DRV-055", "DRV-056", "DRV-057"], "error message table equals the texts the 1541 DOS 2.6 ROM builds, for every code", () => {
  const rows = tableRows(drive).filter((r) => /^\d\d(, \d\d)*$/.test(r[0]) && r.length === 2);
  const seen = new Set();
  for (const r of rows) {
    const text = r[1].replace(/ \(.*\)$/, "").replace(/^`|`$/g, "");
    for (const code of r[0].split(", ")) { assert.equal(dos.messages[code], text, `error ${code}`); seen.add(code); }
  }
  assert.deepEqual([...seen].sort(), Object.keys(dos.messages).sort(), "every ROM message is documented");
  assert.notEqual(dos.messages["62"], "FILE NOT FOUND", "the ROM text has a leading space (a token inserts a space)");
});

knowledgeTest(["DRV-002", "DRV-003", "DRV-089", "DRV-090", "DRV-091", "DRV-092", "DRV-093", "DRV-007", "DRV-009", "DRV-005", "DRV-066", "DRV-067", "DRV-074", "DRV-075", "DRV-085", "DRV-086", "DRV-087", "DRV-088"], "disk geometry and capacities follow from the track layout", () => {
  const zones = tableRows(drive).filter((r) => /^(1–17|18–24|25–30|31–35)$/.test(r[0]));
  const spt = { "1–17": [17, 21], "18–24": [7, 19], "25–30": [6, 18], "31–35": [5, 17] };
  let total = 0;
  for (const r of zones) { const [n, s] = spt[r[0]]; assert.equal(Number(r[1].split(" ")[0]), s); assert.equal(Number(r[2]), n * s); total += n * s; }
  assert.equal(total, 683, "the zone rows add up to the stated total"); assert.equal(683 * 256, 174848);
  assert.equal((683 - 19) * 256, 169984); assert.equal(683 - 19, 664);
  assert.equal(664 * 254, 168656); assert.equal((664 - 6) * 254, 167132);
  assert.equal(18 * 8, 144);
  assert.equal(2 * 683, 1366); assert.equal(1366 * 256, 349696);
  assert.equal(80 * 40, 3200); assert.equal(3200 * 256, 819200); assert.equal(3200 - 40, 3160);
  assert.equal(80 * 2 * 10 * 512, 819200);
  for (const frag of ["174 848", "169 984", "168 656", "167 132", "349 696", "819 200"]) assert.ok(drive.includes(frag), frag);
  assert.notEqual(664 * 254, 167132);
});

knowledgeTest(["DRV-004", "DRV-013", "DRV-015", "DRV-014", "DRV-016", "DRV-017", "DRV-018", "DRV-019", "DRV-020", "DRV-021", "DRV-022", "DRV-023"], "BAM and directory entry layout equal a disk written by the VICE c1541 tool", (t) => {
  const probe = spawnSync("c1541", ["-version"], { encoding: "utf8" });
  if (probe.error) return skipOrFail(t, "c1541 not installed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drv-c1541-"));
  try {
    fs.writeFileSync(path.join(dir, "f.txt"), "hi\n");
    const d64 = path.join(dir, "t.d64");
    spawnSync("c1541", ["-format", "test,01", "d64", d64]);
    spawnSync("c1541", [d64, "-write", path.join(dir, "f.txt"), "f1"]);
    const d = fs.readFileSync(d64);
    const zone = [...Array(17).fill(21), ...Array(7).fill(19), ...Array(6).fill(18), ...Array(5).fill(17)];
    const off = (tr, s) => (zone.slice(0, tr - 1).reduce((a, b) => a + b, 0) + s) * 256;
    const bam = d.subarray(off(18, 0), off(18, 0) + 256);
    assert.deepEqual([bam[0], bam[1], bam[2]], [18, 1, 0x41]);
    assert.equal(Buffer.from(bam.subarray(0x90, 0xa0)).toString("latin1"), "TEST".padEnd(16, "\xa0"));
    assert.equal(Buffer.from(bam.subarray(0xa2, 0xa4)).toString("latin1"), "01");
    assert.equal(Buffer.from(bam.subarray(0xa5, 0xa7)).toString("latin1"), "2A");
    assert.equal(bam[0x04], 21, "track 1 has 21 free sectors"); assert.equal(bam[0x04 + 17 * 4], 17, "track 18: 19 sectors minus the BAM and first directory sector");
    assert.equal(bam[0x04 + 24 * 4], 18 - 0, "track 25 has 18 sectors"); assert.equal(bam[0x04 + 30 * 4], 17, "track 31 has 17 sectors");
    const e = d.subarray(off(18, 1), off(18, 1) + 32);
    assert.deepEqual([e[0], e[1]], [0, 0xff], "link of the last directory sector");
    assert.equal(e[2], 0x82, "closed PRG: bit 7 and type 2");
    assert.deepEqual([e[3], e[4]], [17, 0]);
    assert.equal(Buffer.from(e.subarray(5, 21)).toString("latin1"), "F1".padEnd(16, "\xa0"));
    assert.equal(e[0x1e] | (e[0x1f] << 8), 1);
    assert.equal(off(36, 0), 174848, "35 tracks end at byte 174848");
    assert.ok(spawnSync("c1541", [d64, "-list"], { encoding: "utf8" }).stdout.includes("663 blocks free"), "664 minus the one block of the file");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

knowledgeTest(["DRV-058", "DRV-059", "DRV-060", "DRV-061", "DRV-062", "DRV-063", "DRV-064", "PRN-005", "PRN-006", "PRN-007", "PRN-008", "PRN-009", "PRN-010", "PRN-011", "PRN-012"], "KERNAL entry addresses in drive-spec.md and printer-spec.md equal the cc65 KERNAL jump table", () => {
  const check = (text) => {
    for (const r of tableRows(text)) {
      const routines = r.filter((c) => /^`[A-Z]+`( \/ `[A-Z]+`)*$/.test(c));
      const addrs = r.find((c) => /^\$FF[0-9A-F]{2}( \/ \$FF[0-9A-F]{2})*$/.test(c));
      if (!routines.length || !addrs) continue;
      const ns = routines.at(-1).replace(/`/g, "").split(" / "); const as = addrs.split(" / ");
      if (ns.length !== as.length) continue;
      ns.forEach((n, i) => assert.equal(as[i], names[n], n));
    }
    for (const m of text.matchAll(/\| \*\*([A-Z]+)\*\* \| `(\$FF[0-9A-F]{2})` \|/g)) assert.equal(m[2], names[m[1]], m[1]);
  };
  check(drive); check(printer);
  // the eight printer-spec.md rows (PRN-005..012) are all present and each address is the jump table address of its name
  const rows = [...printer.matchAll(/\| \*\*([A-Z]+)\*\* \| `(\$FF[0-9A-F]{2})` \|/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["SETLFS", "SETNAM", "OPEN", "CHKOUT", "CHROUT", "CLRCHN", "CLOSE", "READST"]);
  assert.equal(names.SETLFS, "$FFBA"); assert.equal(names.CHROUT, "$FFD2");
  assert.notEqual(names.CHKIN, names.CHRIN);
});

knowledgeTest(["DRV-024", "DRV-025", "DRV-026", "DRV-027", "DRV-028", "DRV-029", "DRV-030", "DRV-031", "DRV-033", "DRV-035"], "command table: only the commands run on the 1541 ROM in vicCiaVice.test.mjs (I0, UI0, S0) are unmarked; the others say 'not verified'; the S0 example does not scratch every file", () => {
  const section = drive.slice(drive.indexOf("Commands\u202f(via"), drive.indexOf("### Error messages"));
  const rows = tableRows(section).filter((r) => r.length === 3 && /`/.test(r[1]));
  const exercised = new Set(["I0", "UI0", "S0:mask"]); // the commands of vicCiaVice.test.mjs that succeed or give the documented status
  const flagged = (r) => /not verified/.test(r[2]);
  for (const r of rows) {
    const command = r[1].replace(/`/g, "");
    if (/^(N0|V0|C0|R0|M-W)/.test(command)) assert.ok(flagged(r), `${command} is not verified and must say so`);
    if (exercised.has(command)) assert.ok(!flagged(r), `${command} was run`);
  }
  assert.ok(rows.some((r) => r[1] === "`S0:mask`"));
  assert.ok(!/"S0:\*"/.test(section), "the example must not scratch every file");
  assert.match(section, /`S0:\*` scratches every file/);
  assert.match(section, /`I0`, `UI0` and `S0` were checked against drive responses in VICE/);
  assert.ok(!/the commands above are checked against drive responses/.test(section));
});
