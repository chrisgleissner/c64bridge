// c64_program
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, repoFile, sleep } from "../lib.mjs";

const hexOf = (v) => String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
const rd = async (c, a, n = 1) => hexOf((await c.must("c64_memory", { op: "read", address: a, length: n })).val);

/** PRG at $C000 that stores `value` at $C100 and returns to BASIC. */
const MARK = (value) => `*=$C000\n lda #$${value.toString(16)}\n sta $C100\n rts\n`;
/** SYS-started PRG (BASIC stub at $0801, SYS 2061) running the given body. */
const sys = (body) => `*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n${body}`;

/** A normal 8K cartridge image whose code stores $A5 at $C010 after KERNAL init, then loops. */
export function makeCrt() {
  const rom = Buffer.alloc(0x2000, 0xff);
  const code = [0x78, 0x8e, 0x16, 0xd0, 0x20, 0xa3, 0xfd, 0x20, 0x50, 0xfd, 0x20, 0x15, 0xfd, 0x20, 0x5b, 0xff, 0x58,
    0xa9, 0xa5, 0x8d, 0x10, 0xc0, 0x4c, 0, 0];
  // coldstart at $8009; loop target = address of the final JMP (offset 9 + 22 = $8016+... computed below)
  const base = 0x8009;
  const loopAt = base + code.length - 3;
  code[code.length - 2] = loopAt & 0xff; code[code.length - 1] = loopAt >> 8;
  rom[0] = 0x09; rom[1] = 0x80; rom[2] = 0x09; rom[3] = 0x80;
  Buffer.from([0xc3, 0xc2, 0xcd, 0x38, 0x30]).copy(rom, 4);
  Buffer.from(code).copy(rom, 9);
  const header = Buffer.alloc(0x40);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 0x10); header.writeUInt16BE(0x0100, 0x14); header.writeUInt16BE(0, 0x16);
  header[0x18] = 0; header[0x19] = 1; // EXROM active, GAME inactive: 8K
  header.write("HILTEST", 0x20, "latin1");
  const chip = Buffer.alloc(0x10);
  chip.write("CHIP", 0, "latin1"); chip.writeUInt32BE(0x2010, 4); chip.writeUInt16BE(0, 8); chip.writeUInt16BE(0, 10);
  chip.writeUInt16BE(0x8000, 12); chip.writeUInt16BE(0x2000, 14);
  return Buffer.concat([header, chip, rom]);
}

export default {
  "c64_program.upload_run_basic": {
    needsRunner: true,
    async run(c) {
      const r = await c.must("c64_program", { op: "upload_run_basic", program: '10 FOR I=1 TO 3\n20 PRINT "LINE";I\n30 NEXT', verify: true });
      assert.equal(r.val.verified, true);
      const s = (await c.must("c64_memory", { op: "read_screen" })).val.screen;
      for (const n of [1, 2, 3]) assert.match(s, new RegExp(`LINE ?${n}`));
      // A BASIC error is reported with its line number when verify is on.
      const e = await c.call("c64_program", { op: "upload_run_basic", program: '10 PRINT 1/0', verify: true });
      assert.match(e.text, /DIVISION BY ZERO|division/i, e.text.slice(0, 300));
    },
  },
  "c64_program.upload_run_asm": {
    needsRunner: true,
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C100", bytes: "00" });
      const r = await c.must("c64_program", { op: "upload_run_asm", program: MARK(0x42), listing: true });
      await sleep(500);
      assert.equal(await rd(c, "$C100"), "42", "program did not run");
      assert.match(JSON.stringify(r.val), /lda/i, "listing missing");
      // Label suggestion for a misspelt label; all errors reported together.
      const e = await c.call("c64_program", { op: "upload_run_asm", program: "*=$C000\nstart: lda #1\n jmp startt\n bogus\n" });
      assert.ok(!e.ok, "assembler error not reported");
      const diag = JSON.stringify(e.data ?? e.text);
      assert.match(diag, /"suggestion":"start"/, "no nearest-label suggestion");
      assert.equal((diag.match(/"severity":"error"/g) ?? []).length, 2, "both errors should be reported");
    },
  },
  "c64_program.load_prg": {
    needsRunner: true,
    async run(c) {
      const prg = (await assemble(MARK(0x37), { dir: c.work, name: "ld" })).prg;
      const p = await c.deploy("ld.prg", prg);
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "00 00 00 00 00 00" });
      await c.must("c64_program", { op: "load_prg", path: p });
      assert.equal(await rd(c, "$C000", 6), "A9378D00C160", "PRG bytes not in memory after load_prg");
      // load_prg must not have run it
      assert.notEqual(await rd(c, "$C100"), "37");
      if (!c.isVice) {
        // location: host uploads a host file
        await c.must("c64_memory", { op: "write", address: "$C000", bytes: "00 00 00 00 00 00" });
        await c.must("c64_program", { op: "load_prg", path: path.join(c.work, "ld.prg"), location: "host" });
        assert.equal(await rd(c, "$C000", 6), "A9378D00C160");
      }
    },
  },
  "c64_program.run_prg": {
    needsRunner: true,
    async run(c) {
      const prg = (await assemble(sys(`start: lda #$5A\n sta $C101\n rts\n`), { dir: c.work, name: "run" })).prg;
      const p = await c.deploy("run.prg", prg);
      await c.must("c64_memory", { op: "write", address: "$C101", bytes: "00" });
      await c.must("c64_program", { op: "run_prg", path: p });
      await sleep(1200);
      assert.equal(await rd(c, "$C101"), "5A", "program did not run");
      if (!c.isVice) {
        await c.must("c64_memory", { op: "write", address: "$C101", bytes: "00" });
        await c.must("c64_program", { op: "run_prg", path: path.join(c.work, "run.prg"), location: "host" });
        await sleep(1200);
        assert.equal(await rd(c, "$C101"), "5A", "host-location program did not run");
      }
    },
  },
  "c64_program.run_crt": {
    needsRunner: true,
    skip: { vice: "unsupported: VICE has no run_crt per c64://platform/status" },
    async run(c) {
      fs.writeFileSync(path.join(c.work, "hil.crt"), makeCrt());
      await c.must("c64_memory", { op: "write", address: "$C010", bytes: "00" });
      await c.must("c64_program", { op: "run_crt", path: path.join(c.work, "hil.crt"), location: "host" }, { timeoutMs: 90000 });
      await sleep(2500);
      assert.equal(await rd(c, "$C010"), "A5", "cartridge code did not run");
      await c.detach(); // a REST-started cartridge survives reset and, on the C64U 1.2.1, reboot
    },
  },
  "c64_program.batch_run": {
    needsRunner: true,
    async run(c) {
      const a = await c.deploy("b1.prg", (await assemble(sys(`lda #$11\n sta $C102\n rts\n`), { dir: c.work, name: "b1" })).prg);
      const b = await c.deploy("b2.prg", (await assemble(sys(`lda #$22\n sta $C103\n rts\n`), { dir: c.work, name: "b2" })).prg);
      const out = path.join(c.work, "batch");
      const r = await c.must("c64_program", {
        op: "batch_run", durationMs: 1500, outputPath: out,
        programs: [
          { path: a, assertions: [{ type: "memory_equals", address: "$C102", expected: "11" }] },
          { path: b, assertions: [{ type: "memory_equals", address: "$C103", expected: "22" }] },
        ],
      });
      const t = JSON.stringify(r.val);
      assert.ok(!/"passed":false|"failed":[1-9]/.test(t), t.slice(0, 500));
      // A failing assertion is reported.
      const bad = await c.call("c64_program", { op: "batch_run", durationMs: 1000, outputPath: out, programs: [{ path: a, assertions: [{ type: "memory_equals", address: "$C102", expected: "99" }] }] });
      assert.ok(!bad.ok || /fail|false/i.test(bad.text), `a failing assertion passed: ${bad.text.slice(0, 300)}`);
    },
  },
  "c64_program.bundle_run": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C200", bytes: "CA FE" });
      const out = path.join(c.work, "bundle");
      const r = await c.must("c64_program", { op: "bundle_run", runId: "hil-bundle", outputPath: out, captureScreen: true, memoryRanges: [{ address: "$C200", length: 2 }] });
      const files = fs.readdirSync(out, { recursive: true }).map(String);
      assert.ok(files.length >= 2, `bundle files: ${files}`);
      const read = (name) => fs.readFileSync(path.join(out, "hil-bundle", name), "utf8");
      assert.match(read("screen.txt"), /READY\./, "screen capture");
      assert.match(read("memory/range_0.hex"), /ca\s?fe/i, "memory range holds the bytes written");
      assert.ok(JSON.parse(read("manifest.json")), "manifest");
    },
  },
  "c64_program.cross_platform_greeting": {
    async run(c) {
      const out = path.join(c.work, "greet");
      const r = await c.must("c64_program", { op: "cross_platform_greeting", platforms: [c.isVice ? "vice" : c.isU2 ? "u2" : "c64u"], messageTemplate: "HIL {PLATFORM} OK", outputPath: out, captureScreenshot: !c.isU2, verify: true }, { timeoutMs: 120000 });
      const s = (await c.must("c64_memory", { op: "read_screen" })).val.screen;
      assert.match(s, /HIL (VICE|C64U|U2) OK/);
      if (!c.isU2) assert.ok(fs.readdirSync(out).some((f) => /png/i.test(f)), "no screenshot written");
      assert.match(JSON.stringify(r.val), /verified|success|true/i);
    },
  },
  "c64_program.lint": {
    async run(c) {
      const dir = path.join(c.work, "lint");
      fs.mkdirSync(dir, { recursive: true });
      const fx = repoFile("test/fixtures/gd2/lint");
      const expect = { "01-page-cross-branch": "page-cross-branch", "02-irq-no-save": "irq-no-save", "03-irq-no-restore": "irq-no-restore", "04-irq-no-ack": "irq-no-ack", "05-irq-no-rti": "irq-no-rti", "06-zp-shared": "zp-shared", "07-rom-write-kernal": "rom-write", "09-smc-under-rom": "smc-under-rom", "10-sei-no-cli": "sei-no-cli", "11-kernal-banked-out-jsr": "kernal-banked-out" };
      for (const [file, rule] of Object.entries(expect)) {
        const dst = path.join(dir, `${file}.asm`);
        fs.copyFileSync(path.join(fx, `${file}.asm`), dst);
        const r = await c.must("c64_program", { op: "lint", path: dst });
        assert.match(JSON.stringify(r.val), new RegExp(rule), `${file}: rule ${rule} not reported`);
      }
      fs.copyFileSync(path.join(fx, "ok-clean.asm"), path.join(dir, "ok.asm"));
      const ok = await c.must("c64_program", { op: "lint", path: path.join(dir, "ok.asm"), cycles: true });
      assert.ok(!/"severity":"error"/.test(JSON.stringify(ok.val)) , JSON.stringify(ok.val).slice(0, 400));
    },
  },
};
