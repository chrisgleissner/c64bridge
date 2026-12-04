// VICE x64sc 3.10 experiments (no display; each program stashes its results into a REU image, see test/helpers/viceProgram.mjs):
// VIC-II registers (unused bits, mirrors, collision and interrupt latches), $D018 and CHR$(14)/CHR$(142), PETSCII to screen codes,
// frame length and raster range for PAL/NTSC/old NTSC, CIA 1 ICR read-clears and mask writes, TOD hour latch, DOS status texts of the
// 1541 ROM in a true-drive VICE. Gating (x64sc, ROM images, c1541, KNOWLEDGE_VICE) is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { runViceProgram } from "../helpers/viceProgram.mjs";
import * as P from "../helpers/viceVicCiaPrograms.mjs";
import { fx } from "./vicIoSupport.mjs";

const vice = fx("vice-3.10-vic-cia.json");
const kernal = fx("kernal-petscii-keyboard.json");
const dos = fx("dos1541-errors.json");

let regs;
const regsRun = () => (regs ??= runViceProgram({ source: P.vicRegistersProgram, resultAddress: "$c000", resultLength: P.vicRegistersResultLength }).result);

viceKnowledgeTest(["VIC-033", "VIC-034", "VIC-035", "VIC-036", "VIC-099", "VIC-100"], "VICE: unused VIC-II register bits read 1, $d02f-$d03f read $ff, registers repeat every $40, $d01e is cleared by a read, $d019 latch bits are cleared by writing 1 and bit 7 follows the enabled sources", {}, () => {
  const r = regsRun();
  for (let i = 0; i < 0x40; i++) {
    const m = vice.vicRegisterUnusedMask[i];
    if (i === 0x12 || i === 0x11 && false) continue;
    if (i === 0x19) { assert.equal(r[i] & 0x70, 0x70); continue; }
    assert.equal(r[i] & m, m, `register $d0${i.toString(16)} reads ${r[i].toString(16)}, unused mask ${m.toString(16)}`);
  }
  for (let i = 0x2f; i < 0x40; i++) assert.equal(r[i], 0xff);
  assert.deepEqual([r[0x40], r[0x41], r[0x42]], [r[0x20], r[0x20], r[0x20]], "$d060, $d0a0, $d3e0 mirror $d020");
  assert.equal(r[0x43], r[0x21]); assert.equal(r[0x44], r[0x21]);
  assert.equal(r[0x50] & 0xf4, 0x74, "IMMC latched while no source is enabled, bit 7 clear");
  assert.equal(r[0x51], 0x03, "first read of $d01e returns both sprites"); assert.equal(r[0x52], 0, "second read returns 0");
  assert.equal(r[0x53] & 0x84, 0x84, "bit 7 set once IMMC is enabled");
  assert.equal(r[0x54] & 0x84, 0, "writing 1 clears the latch and bit 7 drops");
  assert.notEqual(r[0x51], r[0x52]);
});

viceKnowledgeTest(["VIC-017", "VIC-018", "VIC-019"], "VICE: $D018 reads $15 after reset, $17 after CHR$(14), $15 after CHR$(142)", {}, () => {
  const r = regsRun();
  assert.deepEqual([r[0x60], r[0x61], r[0x62]], [0x15, 0x17, 0x15]);
});

viceKnowledgeTest(["PET-007", "PET-008", "PET-009", "PET-010", "PET-011", "PET-012", "PET-013", "PET-014"], "VICE: PETSCII codes $20-$7F and $A0-$FF printed with CHROUT land as the screen codes of the KERNAL fixture", {}, () => {
  const r = regsRun();
  const codes = [...Array.from({ length: 96 }, (_, i) => 0x20 + i), ...Array.from({ length: 96 }, (_, i) => 0xa0 + i)];
  codes.forEach((c, i) => assert.equal(r[0x100 + i], kernal.petsciiToScreen[c].plainScreen, `PETSCII $${c.toString(16)}`));
});

viceKnowledgeTest(["VIC-045", "VIC-046", "VIC-047", "VIC-037", "VIC-001"], "VICE: 50 frames take lines x cycles x 50 cycles and the highest raster line is 311 (PAL), 262 (NTSC) or 261 (old NTSC)", {}, () => {
  const cases = [["pal", 63, 312], ["ntsc", 65, 263], ["ntscold", 64, 262]];
  for (const [video, cpl, lines] of cases) {
    const { result: r } = runViceProgram({ source: P.frameProgram, resultAddress: "$c000", resultLength: P.frameResultLength, video });
    const elapsed = (s) => { const tb = 0xffff - (r[s + 1] * 256 + r[s]); const ta = 0xffff - (r[s + 3] * 256 + r[s + 2]); return tb * 65536 + ta; };
    const per = (elapsed(8) - elapsed(0)) / 50;
    assert.ok(Math.abs(per - cpl * lines) < 1, `${video}: ${per} cycles per frame, expected ${cpl * lines}`);
    assert.equal(256 + r[16] + 1, lines, `${video} highest raster line`);
  }
});

viceKnowledgeTest(["CIA-020", "CIA-043", "CIA-055", "CIA-054", "CIA-048", "VIC-010"], "VICE: CIA1 ICR read clears the flags, bit 7 appears only with the mask bit set, a write with bit 7 clear removes the mask, a one-shot timer stops, a TOD hour read freezes the registers until tenths are read, $DD00 bits 1-0 are %11", {}, () => {
  const { result: r } = runViceProgram({ source: P.ciaProgram, resultAddress: "$c000", resultLength: P.ciaResultLength });
  assert.equal(r[0], 0x01, "no mask: flag only"); assert.equal(r[1], 0x00, "second read is clear");
  assert.equal(r[2] & 0x09, 0x08, "one-shot: start bit cleared, one-shot bit kept");
  assert.equal(r[3], 0x81, "mask set: bit 7 and flag"); assert.equal(r[4], 0);
  assert.equal(r[5], 0x01, "mask removed by writing $01: flag without bit 7");
  assert.equal(r[8], 0x01, "hours"); assert.equal(r[9], 0x00, "tenths are frozen at the value when the hours were read");
  assert.ok(r[10] >= 1 && r[10] <= 9, `tenths after the release: ${r[10]}`); assert.equal(r[11], 3);
  assert.equal(r[12] & 3, 3);
});

viceKnowledgeTest(["DRV-035", "DRV-036", "DRV-037", "DRV-042", "DRV-043", "DRV-038", "DRV-056", "DRV-026", "DRV-027"], "VICE true drive with the 1541 ROM: status texts of the DOS equal the ROM table (power-up 73, I0, syntax error, file not found, scratch, UI0, read error without a disk)", { tools: ["c1541"] }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drv-vice-"));
  try {
    const d64 = path.join(dir, "t.d64");
    spawnSync("c1541", ["-format", "test,01", "d64", d64]);
    const cmds = ["I0", "XX", "R0:A=B", "C0:A=B", "S0:NOFILE", "UI0"];
    const base = ["-drive8type", "1541", "-drive8truedrive", "-autostartprgmode", "1"];
    const out = runViceProgram({ source: P.driveStatusProgram(cmds), resultAddress: "$c000", resultLength: 40 * (cmds.length + 1), extraArgs: [...base, "-8", d64], limitCycles: 120_000_000 }).result;
    const line = (i) => Buffer.from(out.slice(i * 40, i * 40 + 40)).toString("latin1").split("\0")[0];
    const expect = (i, code, tt, ss) => assert.equal(line(i), `${code},${dos.messages[code]},${tt},${ss}`.replace(/^(\d\d),/, "$1,"), `status ${i}`);
    expect(0, "73", "00", "00"); expect(1, "00", "00", "00"); expect(2, "31", "00", "00"); expect(3, "62", "00", "00");
    expect(4, "62", "00", "00"); expect(5, "01", "00", "00"); expect(6, "73", "00", "00");
    assert.equal(line(3), "62, FILE NOT FOUND,00,00", "a token at the start of a message inserts a space");
    const nodisk = runViceProgram({ source: P.driveStatusProgram(["I0"]), resultAddress: "$c000", resultLength: 80, extraArgs: base, limitCycles: 120_000_000 }).result;
    assert.equal(Buffer.from(nodisk.slice(40, 80)).toString("latin1").split("\0")[0], `21,${dos.messages["21"]},18,00`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Oracles: the file count written with c1541 (three files) and c1541's directory listing of the image after the run.
viceKnowledgeTest(["DRV-030"], "VICE true drive with the 1541 ROM: S0:* scratches every file on the disk (status 01 with the count 3, the directory is empty afterwards)", { tools: ["c1541"] }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drv-vice-"));
  try {
    const d64 = path.join(dir, "t.d64");
    const src = path.join(dir, "f.bin");
    fs.writeFileSync(src, Buffer.from([0x01, 0x08, 0x00]));
    spawnSync("c1541", ["-format", "test,01", "d64", d64, "-write", src, "one", "-write", src, "two", "-write", src, "three"]);
    const files = () => spawnSync("c1541", ["-attach", d64, "-list"], { encoding: "latin1" }).stdout.split("\n").filter((l) => /^\d+\s+".*"\s+(prg|seq|usr|rel|del)\b/i.test(l.trim()));
    assert.equal(files().length, 3, "precondition: three files on the image");
    const base = ["-drive8type", "1541", "-drive8truedrive", "-autostartprgmode", "1"];
    const out = runViceProgram({ source: P.driveStatusProgram(["S0:*"]), resultAddress: "$c000", resultLength: 80, extraArgs: [...base, "-8", d64], limitCycles: 120_000_000 }).result;
    assert.equal(Buffer.from(out.slice(40, 80)).toString("latin1").split("\0")[0], `01,${dos.messages["01"]},03,00`);
    assert.deepEqual(files(), [], "no file left in the directory");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
