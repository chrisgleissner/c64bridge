// Arguments that change behaviour: program, disk, drive, printer, config and system operations.
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, repoFile, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);
const hexOf = (v) => String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
const rd = async (c, a, n = 1) => hexOf((await c.must("c64_memory", { op: "read", address: a, length: n })).val);
const SYS = (body) => `*=$0801\n .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00\n${body}`;
const screenText = async (c) => (await c.must("c64_memory", { op: "read_screen" })).val.screen;
const size = (r) => Number(J(r).match(/"(?:bytes|size|bytes_written)":\s*(\d+)/)?.[1]);

async function ensureDir(c) {
  const f = path.join(c.work, "keep.txt");
  fs.writeFileSync(f, "x\n");
  await c.must("c64_disk", { op: "upload", inputPath: f, path: c.deviceDir, overwrite: true });
}

export default {
  "(args) program: verify, autoFix, symbolsFile, lint rules and source, batch and bundle options": {
    needsRunner: true,
    timeoutMs: 240000,
    async run(c) {
      // upload_run_basic autoFix: the default repairs a missing closing quote; autoFix false reports the unverified run.
      const fixed = (await c.must("c64_program", { op: "upload_run_basic", program: "10 PRINT (1+2", verify: true })).val;
      assert.equal(fixed.verified, true);
      assert.match(await screenText(c), /\n 3\s*\n/, "the repaired program did not print 3");
      const raw = await c.call("c64_program", { op: "upload_run_basic", program: "10 PRINT (1+2", verify: true, autoFix: false });
      assert.ok(!raw.ok && /SYNTAX/i.test(raw.text), `autoFix false should report the syntax error: ${raw.text.slice(0, 200)}`);
      // upload_run_asm verify: a program that changes the screen is confirmed, one that changes nothing is not.
      const shown = (await c.must("c64_program", { op: "upload_run_asm", program: "*=$C000\n lda #$01\n sta $0400\n rts\n", verify: true })).val;
      assert.notEqual(shown.execution, "unconfirmed", J(shown).slice(0, 300));
      // run_prg symbolsFile: labels become usable as addresses.
      const built = await assemble(SYS("start: lda #$3C\n sta $C110\n rts\ndata: .byte 1,2,3\n"), { dir: c.work, name: "sym" });
      const p = await c.deploy("sym.prg", built.prg);
      await c.must("c64_program", { op: "run_prg", path: p, symbolsFile: built.symbolsFile, ...(c.isVice ? {} : {}) });
      await sleep(1200);
      assert.equal(await rd(c, "data", 3), "010203", "the label data was not resolved through symbolsFile");
      // run_prg machine (VICE and hardware): a profile with PAL video applies and the program runs.
      await c.must("c64_program", { op: "run_prg", path: p, machine: { videoStandard: "PAL" } });
      await sleep(1200);
      assert.equal(await rd(c, "$C110"), "3C");
      // lint: source and rules. An IRQ handler without register saves is found by its rule and ignored by another rule.
      const bad = fs.readFileSync(repoFile("test/fixtures/gd2/lint/02-irq-no-save.asm"), "utf8");
      const only = (await c.must("c64_program", { op: "lint", source: bad, rules: ["irq-no-save"] })).val;
      assert.ok(only.findings.length >= 1 && only.findings.every((f) => f.rule === "irq-no-save"), J(only).slice(0, 300));
      const other = (await c.must("c64_program", { op: "lint", source: bad, rules: ["rom-write"] })).val;
      assert.equal(other.clean, true, "a different rule reported the irq-no-save finding");
      // batch_run: continueOnError runs the second program after a failed assertion; resetDelayMs is accepted.
      const a = await c.deploy("ba.prg", (await assemble(SYS("lda #$11\n sta $C120\n rts\n"))).prg);
      const b = await c.deploy("bb.prg", (await assemble(SYS("lda #$22\n sta $C121\n rts\n"))).prg);
      await c.must("c64_memory", { op: "write", address: "$C121", bytes: "00" });
      const stopped = await c.call("c64_program", { op: "batch_run", durationMs: 1000, resetDelayMs: 50, outputPath: path.join(c.work, "b1"), programs: [{ path: a, assertions: [{ type: "memory_equals", address: "$C120", expected: "99" }] }, { path: b, assertions: [{ type: "memory_equals", address: "$C121", expected: "22" }] }] });
      assert.equal(await rd(c, "$C121"), "00", `without continueOnError the second program ran: ${stopped.text.slice(0, 200)}`);
      await c.call("c64_program", { op: "batch_run", durationMs: 1000, continueOnError: true, resetDelayMs: 50, outputPath: path.join(c.work, "b2"), programs: [{ path: a, assertions: [{ type: "memory_equals", address: "$C120", expected: "99" }] }, { path: b, assertions: [{ type: "memory_equals", address: "$C121", expected: "22" }] }] });
      assert.equal(await rd(c, "$C121"), "22", "continueOnError did not run the second program");
      // bundle_run captureDebugReg false leaves the debug register out of the bundle.
      const bun = path.join(c.work, "bun");
      await c.must("c64_program", { op: "bundle_run", runId: "nodbg", outputPath: bun, captureDebugReg: false });
      assert.ok(!fs.existsSync(path.join(bun, "nodbg", "debugreg.txt")) && !/debugreg/i.test(fs.readdirSync(path.join(bun, "nodbg")).join(",")), "debug register captured although captureDebugReg is false");
      if (!c.isVice && !c.isU2) {
        await c.must("c64_program", { op: "bundle_run", runId: "dbg", outputPath: bun, captureDebugReg: true });
        assert.match(fs.readdirSync(path.join(bun, "dbg")).join(","), /debug/i, "captureDebugReg true wrote no debug register file");
      }
      // cross_platform_greeting options.
      const g = await c.must("c64_program", { op: "cross_platform_greeting", platforms: [c.isVice ? "vice" : c.isU2 ? "u2" : "c64u"], messageTemplate: "OPTS {platform}", captureScreenshot: false, verify: true, timeoutMs: 3000, pollIntervalMs: 60, restoreActiveBackend: false, outputPath: path.join(c.work, "greet2") }, { timeoutMs: 120000 });
      assert.match(J(g.val), /opts (vice|c64u|u2)/i);
    },
  },
  "(args) disk: image sizes, mount modes and retries, host mount, find options": {
    skip: { vice: "image creation, FTP and the find ops are unsupported on VICE per c64://platform/status" },
    timeoutMs: 240000,
    async run(c) {
      await ensureDir(c);
      const stamp = Date.now();
      // create_image tracks: a 40-track D64 is larger than a 35-track one.
      const d35 = `${c.deviceDir}/t35-${stamp}.d64`, d40 = `${c.deviceDir}/t40-${stamp}.d64`;
      await c.must("c64_disk", { op: "create_image", format: "d64", path: d35, diskname: "T35", tracks: 35 });
      await c.must("c64_disk", { op: "create_image", format: "d64", path: d40, diskname: "T40", tracks: 40 });
      const s35 = size((await c.must("c64_disk", { op: "file_info", path: d35 })).val), s40 = size((await c.must("c64_disk", { op: "file_info", path: d40 })).val);
      assert.equal(s35, 174848); assert.equal(s40, 196608);
      await c.must("c64_disk", { op: "create_image", format: "dnp", path: `${c.deviceDir}/n-${stamp}.dnp`, diskname: "NP", tracks: 4 });
      // mount: verify workflow with its options, read-only attachment, type override, drive mode.
      const orig = (await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a");
      try {
        const rejected = await c.mustFail("c64_disk", { op: "mount", drive: "a", image: d35, verify: true, type: "d64" }, /not applied by the verified mount workflow/);
        assert.ok(rejected.text.length > 20);
        await c.must("c64_disk", { op: "mount", drive: "a", image: d35, verify: true, powerOnIfNeeded: true, resetAfterMount: true, maxRetries: 2, retryDelayMs: 200, driveMode: "1541" }, { timeoutMs: 120000 });
        assert.match(J((await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a")), /t35-/);
        await c.must("c64_disk", { op: "unmount", drive: "a" });
        await c.must("c64_disk", { op: "mount", drive: "a", image: d35, attachmentMode: "readonly", type: "d64", verify: false });
        assert.match(J((await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a")), /t35-/);
        await c.must("c64_disk", { op: "unmount", drive: "a" });
        // location host: the image comes from this machine.
        const hostImg = path.join(c.work, "host.d64");
        const b = Buffer.alloc(174848); b[0x16500] = 18; b[0x16501] = 1; b[0x16502] = 0x41;
        fs.writeFileSync(hostImg, b);
        await c.must("c64_disk", { op: "mount", drive: "a", image: hostImg, location: "host", verify: false }, { timeoutMs: 120000 });
        const mounted = (await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a");
        assert.ok(mounted.image && /\.d64$/i.test(mounted.image), `host image not mounted: ${J(mounted).slice(0, 200)}`);
        assert.ok(!mounted.image.startsWith(path.sep + "home"), "the host path was passed to the device instead of an upload");
      } finally {
        await c.call("c64_disk", { op: "unmount", drive: "a" });
        // The verified mount powers the drive on; put the power state back (the U2's drive A is off).
        if (orig && (await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a").power !== orig.power) await c.call("c64_drive", { op: orig.power === "on" ? "power_on" : "power_off", drive: "a" });
        if (orig && orig.type !== (await c.must("c64_disk", { op: "list_drives" })).val.drives.find((d) => d.id === "a").type) await c.call("c64_drive", { op: "set_mode", drive: "a", mode: orig.type });
      }
      // find_paths: caseInsensitive and extensions.
      const ci = (await c.must("c64_disk", { op: "find_paths", root: c.deviceDir, nameContains: "T35-", caseInsensitive: true, extensions: ["d64"] }, { timeoutMs: 90000 })).val;
      assert.ok(ci.results.length >= 1, J(ci));
      const cs = (await c.must("c64_disk", { op: "find_paths", root: c.deviceDir, nameContains: "T35-", caseInsensitive: false }, { timeoutMs: 90000 })).val;
      assert.equal(cs.results.length, 0, "an exact-case search for T35- matched lower-case names");
      const ext = (await c.must("c64_disk", { op: "find_paths", root: c.deviceDir, nameContains: "-", extensions: ["dnp"] }, { timeoutMs: 90000 })).val;
      assert.ok(ext.results.length === 1 && /\.dnp$/i.test(String(ext.results[0])), J(ext));
      // find_and_run: sort, caseInsensitive, captureCandidates (two programs with the same stem).
      await c.deploy("zzfind-b.prg", (await assemble(SYS("lda #$B2\n sta $C130\n rts\n"))).prg);
      await c.deploy("zzfind-a.prg", (await assemble(SYS("lda #$A1\n sta $C130\n rts\n"))).prg);
      await c.must("c64_memory", { op: "write", address: "$C130", bytes: "00" });
      const fr = (await c.must("c64_disk", { op: "find_and_run", root: c.deviceDir, nameContains: "ZZFIND", extensions: ["prg"], caseInsensitive: true, sort: "alphabetical", captureCandidates: 5, waitMs: 1500 }, { timeoutMs: 90000 })).val;
      // The firmware lookup returns one file per extension, so the candidate list holds the one match; the run result names it.
      assert.match(fr.matchedPath, /zzfind-[ab]\.prg$/i);
      assert.deepEqual(fr.candidates, [fr.matchedPath], "captureCandidates must list the matched file");
      const upper = await c.call("c64_disk", { op: "find_and_run", root: c.deviceDir, nameContains: "ZZFIND", extensions: ["prg"], caseInsensitive: false, waitMs: 300 }, { timeoutMs: 90000 });
      assert.ok(!upper.ok, "an exact-case search for ZZFIND matched the lower-case names");
      const marker = fr.matchedPath.endsWith("zzfind-a.prg") ? "A1" : "B2";
      await sleep(800);
      assert.equal(await rd(c, "$C130"), marker);
    },
  },
  "(args) printer: secondary address, form feed, bitmap options": {
    skip: { vice: "printer ops are unsupported on VICE per c64://platform/status" },
    needsRunner: true,
    timeoutMs: 240000,
    async run(c) {
      await ensureDir(c);
      const cat = "Printer Settings";
      const orig = {};
      for (const k of ["IEC printer", "Output type", "Output file"]) orig[k] = (await c.must("c64_config", { op: "get", category: cat, item: k })).val.value[cat][k].current;
      try {
        await c.must("c64_config", { op: "set", category: cat, item: "IEC printer", value: "Enabled" });
        await c.must("c64_config", { op: "set", category: cat, item: "Output type", value: "ASCII" });
        const done = async (label) => {
          await sleep(3000);
          const s = await screenText(c);
          assert.doesNotMatch(s, /\?[A-Z ]*ERROR/, `${label}: ${s}`);
          assert.match(s, /READY\.\s*$/, `${label}: the job did not end at READY.: ${s}`);
        };
        const jobs = [
          { op: "print_text", text: "SA7 LOWER", target: "commodore", secondaryAddress: 7, formFeed: true },
          { op: "print_text", text: "EPSON TEXT", target: "epson", secondaryAddress: 0 },
          { op: "print_bitmap", printer: "commodore", columns: [1, 2, 4, 8], repeats: 3, useSubRepeat: 2, secondaryAddress: 0, ensureMsb: false, timesPerLine: 2 },
          { op: "print_bitmap", printer: "epson", columns: [1, 3, 7, 15], mode: "*", density: 1, timesPerLine: 1 },
          { op: "define_chars", firstChar: 66, secondaryAddress: 7, chars: [{ columns: [1, 2, 4, 8, 16, 32, 64, 128, 64, 32, 16] }] },
        ];
        for (const j of jobs) {
          await c.must("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 20000 });
          const r = await c.must("c64_printer", j, { timeoutMs: 60000 });
          if (r.val.deviceCheck !== undefined) assert.equal(r.val.deviceCheck, "no_error", `${j.op}: ${J(r.val).slice(0, 200)}`);
          await done(j.op + " " + (j.target ?? j.printer ?? ""));
        }
      } finally {
        for (const [k, v] of Object.entries(orig)) await c.call("c64_config", { op: "set", category: cat, item: k, value: v });
      }
    },
  },
  "(args) config and system: applyToFlash, shuffle resetDelayMs, performance_report options": {
    async run(c) {
      // performance_report: includeTimeline and maxEntries.
      await c.must("c64_memory", { op: "read", address: "$0400", length: 1 });
      const full = (await c.must("c64_system", { op: "performance_report", scope: "current", includeTimeline: true, maxEntries: 50 })).val;
      const one = (await c.must("c64_system", { op: "performance_report", scope: "current", includeTimeline: true, maxEntries: 1 })).val;
      assert.ok(one.topSpans.length <= 1 && full.topSpans.length >= one.topSpans.length, `maxEntries 1 gave ${one.topSpans.length} spans`);
      assert.ok(Array.isArray(full.timeline) && full.timeline.length > (one.timeline?.length ?? 0), "includeTimeline returned no timeline tail");
      const latest = (await c.must("c64_system", { op: "performance_report", scope: "latest" })).val;
      assert.ok(latest.eventCount > 0);
      // restore applyToFlash (Ultimate hardware): the restored value is also in flash afterwards.
      if (!c.isVice) {
        const cat = "Printer Settings", item = "Page top margin (default is 5)";
        const get = async () => Number((await c.must("c64_config", { op: "get", category: cat, item })).val.value[cat][item].current);
        const orig = await get();
        const snap = path.join(c.work, "flash-orig.json");
        const changed = path.join(c.work, "flash-changed.json");
        try {
          await c.must("c64_config", { op: "snapshot", path: snap });
          await c.must("c64_config", { op: "set", category: cat, item, value: orig + 2 });
          await c.must("c64_config", { op: "snapshot", path: changed });
          await c.must("c64_config", { op: "set", category: cat, item, value: orig });
          const r = await c.call("c64_config", { op: "restore", path: changed, applyToFlash: true }, { timeoutMs: 60000 });
          if (c.isU2) { assert.ok(r.ok || /requires backend/.test(r.text)); }
          else {
            assert.ok(r.ok, r.text.slice(0, 300));
            await c.must("c64_config", { op: "set", category: cat, item, value: orig });
            await c.must("c64_config", { op: "load_flash", category: cat });
            assert.equal(await get(), orig + 2, "applyToFlash did not persist the restored value");
          }
        } finally {
          await c.call("c64_config", { op: "restore", path: snap, applyToFlash: true }, { timeoutMs: 60000 });
          await c.call("c64_config", { op: "set", category: cat, item, value: orig });
          await c.call("c64_config", { op: "save_flash", category: cat }).catch(() => {});
        }
      }
    },
  },
};
