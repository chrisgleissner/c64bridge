// c64_disk, c64_drive, c64_printer, c64_extract
import fs from "node:fs";
import path from "node:path";
import { assert, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

/** A blank D64 (35 tracks) with a valid BAM header, for VICE host mounts. */
function blankD64() {
  const b = Buffer.alloc(174848);
  const bam = 0x16500;
  b[bam] = 18; b[bam + 1] = 1; b[bam + 2] = 0x41;
  Buffer.from("HIL TEST DISK".padEnd(16, "\xa0"), "latin1").copy(b, bam + 0x90);
  return b;
}

/** Drive ids: a/b on Ultimate hardware, drive8/drive9 on VICE. The harness uses "a" and "b" and maps them here. */
const did = (c, id) => (c.isVice ? { a: "drive8", b: "drive9" }[id] : id);

/** Run fn with the IEC printer emulation on (so device 4 answers), writing text into the harness folder; settings are put back afterwards. */
async function withPrinter(c, fn) {
  await ensureDeviceDir(c);
  const cat = "Printer Settings";
  const items = { "IEC printer": "Enabled", "Output type": "ASCII", "Output file": `${c.deviceDir.replace(/^\/(USB\d|SD)/i, (m) => "/" + m.slice(1, 2).toUpperCase() + m.slice(2).toLowerCase())}/printer` };
  const cur = async (item) => {
    const v = (await c.must("c64_config", { op: "get", category: cat, item })).val.value[cat][item].current;
    return v;
  };
  const orig = {};
  for (const k of Object.keys(items)) orig[k] = await cur(k);
  try {
    for (const [k, v] of Object.entries(items)) await c.must("c64_config", { op: "set", category: cat, item: k, value: v });
    await fn();
  } finally {
    for (const [k, v] of Object.entries(orig)) await c.call("c64_config", { op: "set", category: cat, item: k, value: v });
  }
}

/** The printer ops generate a BASIC job: the tool reports its bounded device check, and the screen must show no error. */
async function noPrinterError(c, r) {
  if (r.val.deviceCheck !== undefined) assert.equal(r.val.deviceCheck, "no_error", J(r.val).slice(0, 300));
  // The job runs after the tool returns: wait until the program has ended (a second READY. after RUN).
  await c.must("c64_memory", { op: "wait_for_text", pattern: "RUN[\\s\\S]*READY\\.", isRegex: true, timeoutMs: 20000 });
  const screen = (await c.must("c64_memory", { op: "read_screen" })).val.screen;
  assert.doesNotMatch(screen, /\?[A-Z ]*ERROR/, screen);
}

async function drives(c) {
  const r = await c.must("c64_disk", { op: "list_drives" });
  const byId = Object.fromEntries(r.val.drives.map((d) => [d.id, { ...d, type: String(d.type) }]));
  if (c.isVice) { byId.a = byId.drive8; byId.b = byId.drive9; }
  return byId;
}

/** Make sure the harness folder exists on the device (an upload creates it). */
async function ensureDeviceDir(c) {
  if (c.shared.devDir) return;
  const f = path.join(c.work, "keep.txt");
  fs.writeFileSync(f, "hil\n");
  await c.must("c64_disk", { op: "upload", inputPath: f, path: c.deviceDir, overwrite: true });
  c.shared.devDir = true;
}

/** Run fn with the drive's original power state and mode restored afterwards. */
async function keepDrive(c, id, fn) {
  const orig = (await drives(c))[id];
  try { await fn(orig); } finally {
    const cur = (await drives(c))[id];
    // VICE reports a 1541-II as type 1542; set_mode has no such mode, so 1541 stands in for it.
    const origMode = orig.type === "1542" ? "1541" : orig.type;
    if (cur?.type !== orig.type && ["1541", "1571", "1581"].includes(origMode)) await c.call("c64_drive", { op: "set_mode", drive: did(c, id), mode: origMode });
    if ((await drives(c))[id].power !== orig.power) await c.call("c64_drive", { op: orig.power === "on" ? "power_on" : "power_off", drive: did(c, id) });
    await c.call("c64_disk", { op: "unmount", drive: did(c, id) });
  }
}

export default {
  "c64_disk.list_drives": {
    async run(c) {
      const d = await drives(c);
      assert.ok(d.a, "drive a missing: " + Object.keys(d));
      assert.ok(["on", "off"].includes(d.a.power));
    },
  },
  "c64_disk.upload": {
    skip: { vice: "unsupported: VICE has no FTP server (c64://platform/status)" },
    async run(c) {
      const f = path.join(c.work, "up.txt");
      fs.writeFileSync(f, "hello hil upload\n");
      const r = await c.must("c64_disk", { op: "upload", inputPath: f, path: c.deviceDir, overwrite: true });
      assert.match(J(r.val), /up\.txt/);
      // Independent check through FTP: the file is on the device with the right content.
      const { execFileSync } = await import("node:child_process");
      const got = execFileSync("curl", ["-s", "-m", "15", `ftp://${c.deviceHost}${c.deviceDir}/up.txt`], { encoding: "utf8" });
      assert.equal(got, "hello hil upload\n");
      await c.mustFail("c64_disk", { op: "upload", inputPath: f, path: c.deviceDir }, /exist|overwrite/i);
      await c.mustFail("c64_disk", { op: "upload", inputPath: f, path: "/Temp" }, /Temp|refus/i);
      await c.mustFail("c64_disk", { op: "upload", inputPath: f, path: "/Flash" }, /Flash|refus/i);
      // A folder uploads as path/<folder>/...
      const dir = path.join(c.work, "upfolder");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "a.txt"), "A");
      fs.writeFileSync(path.join(dir, "b.txt"), "BB");
      const rf = await c.must("c64_disk", { op: "upload", inputPath: dir, path: c.deviceDir, overwrite: true });
      assert.match(J(rf.val), /upfolder/);
      assert.equal(execFileSync("curl", ["-s", "-m", "15", `ftp://${c.deviceHost}${c.deviceDir}/upfolder/b.txt`], { encoding: "utf8" }), "BB");
    },
  },
  "c64_disk.create_image": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await ensureDeviceDir(c);
      const p = `${c.deviceDir}/hil-${Date.now()}.d64`;
      await c.must("c64_disk", { op: "create_image", format: "d64", path: p, diskname: "HILDISK" });
      const info = await c.must("c64_disk", { op: "file_info", path: p });
      assert.match(J(info.val), /174848|d64/i);
      await c.mustFail("c64_disk", { op: "create_image", format: "d64", path: p }, /exist/i);
      const p81 = `${c.deviceDir}/hil-${Date.now()}.d81`;
      await c.must("c64_disk", { op: "create_image", format: "d81", path: p81, diskname: "HIL81" });
      assert.match(J((await c.must("c64_disk", { op: "file_info", path: p81 })).val), /819200|d81/i);
    },
  },
  "c64_disk.file_info": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await ensureDeviceDir(c);
      const info = await c.must("c64_disk", { op: "file_info", path: `${c.deviceDir}/keep.txt` });
      assert.match(J(info.val), /4\b|size/i);
      await c.mustFail("c64_disk", { op: "file_info", path: `${c.deviceDir}/does-not-exist.d64` });
    },
  },
  "c64_disk.mount": {
    async run(c) {
      await keepDrive(c, "a", async () => {
        let image;
        if (c.isVice) { image = path.join(c.work, "m.d64"); fs.writeFileSync(image, blankD64()); } else {
          await ensureDeviceDir(c);
          image = `${c.deviceDir}/hilmount-${Date.now()}.d64`;
          await c.must("c64_disk", { op: "create_image", format: "d64", path: image, diskname: "MOUNTME" });
        }
        // power_on of a drive that is already on makes the following LOAD hang on the C64U 1.2.1 (see product notes), so only switch on an off drive.
        if ((await drives(c)).a.power !== "on") await c.must("c64_drive", { op: "power_on", drive: did(c, "a") });
        await c.must("c64_disk", { op: "mount", drive: did(c, "a"), image, verify: false }, { timeoutMs: 60000 });
        const d = (await drives(c)).a;
        assert.match(J(d), /hil|m\.d64|mount/i, J(d).slice(0, 300));
        if (!c.isVice) {
          // The image really is attached: DOS reads its directory.
          await c.must("c64_input", { op: "write_text", text: 'LOAD "$",8\n' });
          const w = await c.must("c64_memory", { op: "wait_for_text", pattern: "LOADING[\\s\\S]*READY\\.", isRegex: true, timeoutMs: 20000 });
          assert.ok(w.ok);
          await c.must("c64_input", { op: "write_text", text: "LIST\n" });
          await c.must("c64_memory", { op: "wait_for_text", pattern: "MOUNTME", timeoutMs: 15000 });
        }
      });
    },
  },
  "c64_disk.unmount": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await ensureDeviceDir(c);
      const image = `${c.deviceDir}/hilunmount-${Date.now()}.d64`;
      await keepDrive(c, "a", async () => {
        await c.must("c64_disk", { op: "create_image", format: "d64", path: image, diskname: "UNMOUNT" });
        await c.must("c64_disk", { op: "mount", drive: did(c, "a"), image, verify: false }, { timeoutMs: 60000 });
        assert.ok((await drives(c)).a.image, "image not mounted");
        await c.must("c64_disk", { op: "unmount", drive: did(c, "a") });
        assert.ok(!(await drives(c)).a.image, "image still mounted after unmount");
      });
    },
  },
  "c64_disk.find_paths": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await ensureDeviceDir(c);
      const r = await c.must("c64_disk", { op: "find_paths", root: c.deviceDir, nameContains: "keep", maxResults: 5 }, { timeoutMs: 90000 });
      assert.match(J(r.val), /keep\.txt/);
      const none = await c.must("c64_disk", { op: "find_paths", root: c.deviceDir, nameContains: "zzz-nothing-zzz" }, { timeoutMs: 90000 });
      assert.deepEqual(none.val.results, []);
    },
  },
  "c64_disk.find_and_run": {
    needsRunner: true,
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const { assemble } = await import("../lib.mjs");
      const src = `*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n lda #$6C\n sta $C104\n rts\n`;
      await c.deploy("hilfindrun.prg", (await assemble(src)).prg);
      await c.must("c64_memory", { op: "write", address: "$C104", bytes: "00" });
      const r = await c.must("c64_disk", { op: "find_and_run", root: c.deviceDir, nameContains: "hilfindrun", extensions: ["prg"], waitMs: 1500 }, { timeoutMs: 90000 });
      assert.match(J(r.val), /hilfindrun/i);
      await sleep(1000);
      const v = (await c.must("c64_memory", { op: "read", address: "$C104", length: 1 })).val.hexData;
      assert.match(v, /6C/i, "found program did not run");
    },
  },

  // ---- c64_drive
  "c64_drive.power_off": {
    async run(c) {
      await keepDrive(c, "b", async () => {
        await c.must("c64_drive", { op: "power_on", drive: did(c, "b") });
        await c.must("c64_drive", { op: "power_off", drive: did(c, "b") });
        assert.equal((await drives(c)).b.power, "off");
      });
    },
  },
  "c64_drive.power_on": {
    async run(c) {
      await keepDrive(c, "b", async () => {
        await c.must("c64_drive", { op: "power_off", drive: did(c, "b") });
        await c.must("c64_drive", { op: "power_on", drive: did(c, "b") });
        assert.equal((await drives(c)).b.power, "on");
      });
    },
  },
  "c64_drive.reset": {
    async run(c) {
      await keepDrive(c, "a", async () => {
        await c.must("c64_drive", { op: "power_on", drive: did(c, "a") });
        const r = await c.must("c64_drive", { op: "reset", drive: did(c, "a") });
        assert.ok(r.ok);
        assert.equal((await drives(c)).a.power, "on");
      });
    },
  },
  "c64_drive.set_mode": {
    async run(c) {
      await keepDrive(c, "a", async (orig) => {
        const target = orig.type === "1581" ? "1571" : "1581";
        await c.must("c64_drive", { op: "set_mode", drive: did(c, "a"), mode: target });
        assert.equal((await drives(c)).a.type, target);
      });
    },
  },
  "c64_drive.load_rom": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await keepDrive(c, "a", async () => {
        await c.must("c64_drive", { op: "load_rom", drive: did(c, "a"), path: "/Flash/roms/1541.rom" }, { timeoutMs: 60000 });
        assert.equal((await drives(c)).a.type, "1541");
      });
    },
  },

  // ---- c64_printer
  "c64_printer.print_text": {
    weak: "the printer output itself is not checked (the file was not produced on the U64 with the printer enabled); the device error check and screen are",
    needsRunner: true,
    async run(c) {
      await withPrinter(c, async () => {
        const r = await c.must("c64_printer", { op: "print_text", text: "HIL PRINT TEST", target: "commodore" }, { timeoutMs: 60000 });
        await noPrinterError(c, r);
      });
    },
  },
  "c64_printer.print_bitmap": {
    weak: "the printer output itself is not checked (the file was not produced on the U64 with the printer enabled); the device error check and screen are",
    needsRunner: true,
    async run(c) {
      await withPrinter(c, async () => {
        const r = await c.must("c64_printer", { op: "print_bitmap", printer: "commodore", columns: [0x81, 0x42, 0x24, 0x18], repeats: 2 }, { timeoutMs: 60000 });
        await noPrinterError(c, r);
      });
    },
  },
  "c64_printer.define_chars": {
    weak: "the printer output itself is not checked (the file was not produced on the U64 with the printer enabled); the device error check and screen are",
    needsRunner: true,
    async run(c) {
      await withPrinter(c, async () => {
        const r = await c.must("c64_printer", { op: "define_chars", firstChar: 65, chars: [{ columns: [1, 2, 4, 8, 16, 32, 64, 128, 64, 32, 16] }] }, { timeoutMs: 60000 });
        await noPrinterError(c, r);
      });
    },
  },

  // ---- c64_extract
  "c64_extract.memory_dump": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "01 02 03 04 05 06 07 08" });
      const bin = path.join(c.work, "dump.bin");
      await c.must("c64_extract", { op: "memory_dump", address: "$C000", length: 8, outputPath: bin, format: "binary" });
      assert.equal(fs.readFileSync(bin).toString("hex"), "0102030405060708");
      const hx = path.join(c.work, "dump.hex");
      await c.must("c64_extract", { op: "memory_dump", address: "$C000", length: 8, outputPath: hx, format: "hex" });
      assert.match(fs.readFileSync(hx, "utf8"), /01\s?02\s?03/i);
    },
  },
  "c64_extract.sprites": {
    async run(c) {
      const spr = Array(63).fill(0).map((_, i) => (i % 3 === 0 ? 0xaa : 0x55));
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: spr.map((b) => b.toString(16).padStart(2, "0")).join(" ") });
      const dir = path.join(c.work, "sprites");
      const r = await c.must("c64_extract", { op: "sprites", address: "$C000", length: 64, outputDir: dir, maxSprites: 4 });
      assert.match(J(r.val), /C000/i);
      assert.ok(fs.readdirSync(dir).some((f) => f.endsWith(".spr")), "no .spr written");
    },
  },
  "c64_extract.charset": {
    async run(c) {
      const out = path.join(c.work, "chars.bin");
      // A recognisable charset copy in RAM: the character ROM glyphs are not visible to DMA, so write 2 KB of patterned glyphs.
      const bytes = Array.from({ length: 2048 }, (_, i) => ((i * 37) ^ (i >> 3)) & 0xff);
      for (let o = 0; o < 2048; o += 256) await c.must("c64_memory", { op: "write", address: "$" + (0xc800 + o).toString(16), bytes: bytes.slice(o, o + 256).map((b) => b.toString(16).padStart(2, "0")).join("") });
      const r = await c.must("c64_extract", { op: "charset", address: "$C800", outputPath: out });
      assert.equal(fs.statSync(out).size, 2048);
      assert.equal(fs.readFileSync(out).toString("hex"), Buffer.from(bytes).toString("hex"));
      assert.ok(J(r.val).length > 20);
    },
  },
  "c64_extract.fs_stats": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await ensureDeviceDir(c);
      const r = await c.must("c64_extract", { op: "fs_stats", root: c.deviceDir });
      assert.ok(r.val.totals.files >= 1, J(r.val.totals));
    },
  },
  "c64_extract.firmware_health": {
    skip: { vice: undefined },
    async run(c) {
      const r = await c.must("c64_extract", { op: "firmware_health" });
      assert.equal(r.val.isHealthy, true, J(r.val).slice(0, 300));
    },
  },
};
