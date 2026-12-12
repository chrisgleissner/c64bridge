// Sidecar `.cfg` of a PRG (data/gamedev/toolchain.md "MODERN packaging", data/ultimate/hardware.md "Runners"):
// REST run_prg and load_prg with file= apply the `.cfg` of the same name in the same folder; run_crt, a drive mount and the
// upload variants (POST, stored by the firmware under a generated name temp<hex> without extension) do not. The firmware cuts
// the last character off an extensionless name when it appends ".cfg", so a PRG upload applies a sidecar named like the stored
// file without its last character, and none named like the stored file.
// Method: the item "Audio Mixer / Vol Drive 1" is set to value A. The sidecar sets it to value B. After each start the
// item is read back over REST: B means the sidecar was applied, A means it was not. Value A is restored before each trial.
// Every file lives in /Temp/_kc-scratch, removed at the end. For the POST uploads the firmware keeps the temp file under a
// generated name in /Temp/cache/upload: the name of an upload is the new entry of that folder, sidecars for the next four
// names are written before the next upload, and the upload must have been stored under one of them. The upload files and
// sidecars of this case are deleted at the end.
import fs from "node:fs";
import path from "node:path";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { readItem } from "../config-item.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { buildFeatures, featureState } from "../netBuilds.mjs";
import { SCRATCH_DIR, ftp, ftpList, ftpQuote, makeScratch, removeScratch } from "../ftp.mjs";

const CAT = "Audio Mixer", ITEM = "Vol Drive 1";
const A = "-13 dB", B = "-6 dB", C = "-3 dB";

/**
 * What the sidecar of a file without extension does, by firmware state (GideonZ/1541ultimate#1189, fixed by #1191). The
 * firmware cut the last character off such a name before it added ".cfg", so "scnoext" read scnoex.cfg (value B here) and
 * ignored scnoext.cfg (value C); an upload, stored as temp<hex>, read the name without its last character. After the fix
 * the full name is used. A PRG upload applies the full-name sidecar after the fix and the shortened one before it.
 */
export function sidecarExpectation(state) {
  if (state === "fixed") return { noExtensionValue: C, uploadFullApplied: true, uploadShortApplied: false };
  if (state === "defect") return { noExtensionValue: B, uploadFullApplied: false, uploadShortApplied: true };
  return null;
}

/** Minimal 8 KB cartridge image (CBM80 signature, cold start that loops); `run_crt` accepts it. */
export function minimalCrt() {
  const header = Buffer.alloc(64);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 16);
  header.writeUInt16BE(0x0100, 20);
  header.writeUInt16BE(0, 22); // normal cartridge
  header[24] = 0; // EXROM active
  header[25] = 1; // GAME inactive: 8 KB
  header.write("KC SIDECAR", 32, "latin1");
  const chip = Buffer.alloc(16 + 0x2000);
  chip.write("CHIP", 0, "latin1");
  chip.writeUInt32BE(16 + 0x2000, 4);
  chip.writeUInt16BE(0, 8);
  chip.writeUInt16BE(0, 10);
  chip.writeUInt16BE(0x8000, 12);
  chip.writeUInt16BE(0x2000, 14);
  const rom = Buffer.alloc(0x2000, 0xff);
  Buffer.from([0x09, 0x80, 0x09, 0x80, 0xc3, 0xc2, 0xcd, 0x38, 0x30, 0x78, 0x4c, 0x0a, 0x80]).copy(rom, 0); // SEI, JMP $800A
  rom.copy(chip, 16);
  return Buffer.concat([header, chip]);
}

/** Valid-looking empty 1541 image: 683 sectors, BAM header at track 18 sector 0. */
export function minimalD64() {
  const d64 = Buffer.alloc(174848);
  d64[91392] = 18; d64[91393] = 1; d64[91394] = 0x41;
  return d64;
}

// The firmware keeps REST upload temp files in /Temp/cache/upload (firmware ea0ec543, temp cache folder on); /Temp otherwise.

/** The upload folder named by a listing of /Temp/cache/, or null while the firmware has not created it (it is created by the first upload after a start). */
export function uploadFolderOf(cacheListing) {
  return cacheListing.map((l) => l.trim()).includes("upload") ? "/Temp/cache/upload" : null;
}

/** Generated upload names of a directory listing: temp followed by four hex digits. */
export function uploadNames(listing) {
  return listing.filter((n) => /^temp[0-9a-f]{4}(_\d+)?$/i.test(n));
}

export default {
  assertions: ["A:GDEV-128", "A:ULT-093", "A:GDEV-130", "A:ULT-044", "A:GDEV-127", "A:GDEV-131"],
  targets: ["u64", "c64u"],
  description: "Sidecar .cfg: applied by REST run_prg/load_prg with file=, not by run_crt, drive mount or the POST uploads",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    const dir = `/Temp/${SCRATCH_DIR}`;
    const state = featureState(buildFeatures(ctx.info?.git_commit_hash).sidecarFullName);
    const expectation = sidecarExpectation(state);
    ctx.observe("build", { hash: ctx.info?.git_commit_hash, sidecarFullName: state });
    const files = [];
    const put = (name, bytes, remote = `${dir}/${name}`) => {
      const local = path.join(ctx.workDir, `sc-${name}`);
      fs.writeFileSync(local, bytes);
      ftp(host, ["-T", local, `ftp://${host}${remote}`]);
      fs.rmSync(local, { force: true });
    };
    const cfgText = `[${CAT}]\r\n${ITEM}=${B}\r\n`;
    const uploads = [];
    const cleanup = { dir: null, initial: null, placed: [] }; // for the cleanup, also after an exception
    const octet = { "Content-Type": "application/octet-stream" };
    try {
      await ctx.configSet(CAT, ITEM, A);
      const { prg } = await ctx.assemble("* = $c000\n sei\nloop: jmp loop\n");
      put("sc.prg", prg); files.push("sc.prg");
      put("sc.cfg", cfgText); files.push("sc.cfg");
      // Control for the uploads, whose stored names have no extension. The firmware builds the sidecar name with
      // set_extension(name, ".cfg") into a buffer of length(name) + 4: without an extension the last character of the name
      // is cut off, so the sidecar of "scnoext" is "scnoex.cfg" (and that of an upload "temp0484" is "temp048.cfg").
      put("scnoext", prg); files.push("scnoext");
      put("scnoex.cfg", cfgText); files.push("scnoex.cfg");
      put("scnoext.cfg", `[${CAT}]\r\n${ITEM}=${C}\r\n`); files.push("scnoext.cfg");
      // GDEV-131: the .usr of the same name is used when there is no .cfg, and the .cfg wins when both exist.
      put("us.prg", prg); files.push("us.prg");
      put("us.usr", `[${CAT}]\r\n${ITEM}=${B}\r\n`); files.push("us.usr");
      put("ub.prg", prg); files.push("ub.prg");
      put("ub.cfg", cfgText); files.push("ub.cfg");
      put("ub.usr", `[${CAT}]\r\n${ITEM}=${C}\r\n`); files.push("ub.usr");
      put("sc.crt", minimalCrt()); files.push("sc.crt");
      put("sc.d64", minimalD64()); files.push("sc.d64");
      const q = encodeURIComponent(`${dir}/sc.prg`);
      const results = {};
      const trial = async (key, start) => {
        await ctx.configSet(CAT, ITEM, A);
        const before = await ctx.configGet(CAT, ITEM);
        const r = await start();
        if (r.status >= 300) throw new Error(`${key}: HTTP ${r.status} ${r.text.slice(0, 120)}`);
        // The sidecar is read while the start command runs; three seconds are far longer than the start itself.
        await ctx.sleep(3000);
        results[key] = { before, after: await ctx.configGet(CAT, ITEM), http: r.status };
      };
      await trial("PUT run_prg file=", () => ctx.rest("PUT", `/v1/runners:run_prg?file=${q}`));
      await trial("PUT run_prg file= (no extension)", () => ctx.rest("PUT", `/v1/runners:run_prg?file=${encodeURIComponent(`${dir}/scnoext`)}`));
      await trial("PUT load_prg file=", () => ctx.rest("PUT", `/v1/runners:load_prg?file=${q}`));
      await trial("PUT run_prg file= (.usr only)", () => ctx.rest("PUT", `/v1/runners:run_prg?file=${encodeURIComponent(`${dir}/us.prg`)}`));
      await trial("PUT run_prg file= (.cfg and .usr)", () => ctx.rest("PUT", `/v1/runners:run_prg?file=${encodeURIComponent(`${dir}/ub.prg`)}`));
      await trial("PUT run_crt file=", () => ctx.rest("PUT", `/v1/runners:run_crt?file=${encodeURIComponent(`${dir}/sc.crt`)}`));
      await trial("drive a mount", async () => {
        const r = await ctx.rest("PUT", `/v1/drives/a:mount?image=${encodeURIComponent(`${dir}/sc.d64`)}`);
        return r;
      });
      await ctx.rest("PUT", "/v1/drives/a:remove").catch(() => {});
      let lastSeq = null;
      // The folder does not exist on a firmware that has just been started (a RAM load over JTAG): one upload creates it.
      let uploadDir = uploadFolderOf(String(ftpList(host, "/Temp/cache/") ?? "").split(/\r?\n/));
      if (uploadDir === null) {
        await ctx.rest("POST", "/v1/runners:run_prg", { body: prg, headers: octet, timeoutMs: 20000 });
        await ctx.sleep(3000);
        uploadDir = uploadFolderOf(String(ftpList(host, "/Temp/cache/") ?? "").split(/\r?\n/)) ?? "/Temp";
        // The folder did not exist, so everything in it is the warm-up upload; remove it.
        if (uploadDir !== "/Temp") for (const n of uploadNames(String(ftpList(host, `${uploadDir}/`) ?? "").split(/\r?\n/))) ftpQuote(host, `DELE ${uploadDir}/${n}`);
      }
      cleanup.dir = uploadDir;
      const names = () => uploadNames(String(ftpList(host, `${uploadDir}/`) ?? "").split(/\r?\n/));
      cleanup.initial = new Set(names());
      // Diagnostic: which folder holds the uploads and how many names it listed before the first POST (an empty listing makes every upload check fail).
      ctx.observe("uploadFolder", { uploadDir, listed: cleanup.initial.size });
      const created = [];
      // `seed`: "full" writes <name>.cfg, "derived" writes <name without its last character>.cfg, "both" writes both.
      const post = async (key, path, body, seed) => {
        const seeded = [];
        if (lastSeq !== null) {
          const cfgs = new Set();
          for (let n = lastSeq + 1; n <= lastSeq + 4; n++) {
            const nm = `temp${n.toString(16).padStart(4, "0")}`;
            seeded.push(nm);
            if (seed !== "derived") cfgs.add(nm);
            if (seed !== "full") cfgs.add(nm.slice(0, -1));
          }
          for (const c of cfgs) { put(`${c}.cfg`, cfgText, `${uploadDir}/${c}.cfg`); uploads.push(`${uploadDir}/${c}.cfg`); cleanup.placed.push(`${uploadDir}/${c}.cfg`); }
        }
        const before = new Set(names());
        await trial(key, () => ctx.rest("POST", path, { body, headers: octet, timeoutMs: 20000 }));
        const generated = names().filter((n) => !before.has(n));
        for (const n of generated) { created.push(`${uploadDir}/${n}`); uploads.push(`${uploadDir}/${n}`); }
        const seqs = generated.map((n) => parseInt(n.slice(4, 8), 16));
        if (seqs.length) lastSeq = Math.max(...seqs);
        results[key].seed = seed;
        results[key].generatedNames = generated;
        results[key].sidecarsPlacedFor = seeded;
        results[key].uploadMatchedASidecar = seeded.length > 0 && generated.some((n) => seeded.includes(n.toLowerCase().replace(/_\d+$/, "")));
        // The seeded cfgs of this trial are removed before the next one: a derived name covers 16 stored names.
        for (const c of [...uploads].filter((u) => u.endsWith(".cfg") && u.startsWith(uploadDir))) { ftpQuote(host, `DELE ${c}`); }
        uploads.length = 0;
        for (const n of created) uploads.push(n);
      };
      await post("POST run_prg (probe)", "/v1/runners:run_prg", prg, "none");
      await post("POST run_prg", "/v1/runners:run_prg", prg, "full");
      await post("POST load_prg", "/v1/runners:load_prg", prg, "full");
      await post("POST run_crt", "/v1/runners:run_crt", minimalCrt(), "both");
      await post("POST run_prg (derived name)", "/v1/runners:run_prg", prg, "derived");
      await post("POST load_prg (derived name)", "/v1/runners:load_prg", prg, "derived");
      ctx.observe("sidecar", { applied: B, notApplied: A, results });
      ctx.expect("sidecar", `${CAT}/${ITEM} reads ${B} after run_prg/load_prg with file= (GDEV-128, ULT-093) and ${A} after run_crt, drive mount and the POST uploads (a PRG upload: unless the sidecar is named like the stored file without its last character)`);
      const applied = (k) => results[k]?.after === B;
      const notApplied = (k) => results[k]?.after === A && results[k]?.before === A;
      const e = expectation;
      ctx.check(`build state ${state}: the firmware build is decided`, e !== null, JSON.stringify({ hash: ctx.info?.git_commit_hash, state }));
      const ex = results["PUT run_prg file= (no extension)"];
      ctx.check("run_prg and load_prg with file= apply the sidecar of the same name", applied("PUT run_prg file=") && applied("PUT load_prg file="), JSON.stringify(results), ["GDEV-128", "ULT-093", "GDEV-127"]);
      ctx.check(`run_prg with file= of a name without extension (scnoext, with scnoex.cfg = ${B} and scnoext.cfg = ${C}) applies ${e?.noExtensionValue === C ? "scnoext.cfg, its full name" : "scnoex.cfg, the name without its last character"}`, e !== null && ex?.after === e.noExtensionValue, JSON.stringify({ state, expected: e?.noExtensionValue, result: ex }), ["GDEV-128", "ULT-093"]);
      ctx.check("run_prg with file= applies the .usr of the same name when there is no .cfg, and the .cfg when both exist", applied("PUT run_prg file= (.usr only)") && applied("PUT run_prg file= (.cfg and .usr)"), JSON.stringify([results["PUT run_prg file= (.usr only)"], results["PUT run_prg file= (.cfg and .usr)"]]), "GDEV-131");
      ctx.check("run_crt with file= does not apply the sidecar", notApplied("PUT run_crt file="), JSON.stringify(results["PUT run_crt file="]), ["GDEV-128", "ULT-093", "GDEV-127"]);
      ctx.check("a REST drive mount does not apply the sidecar", notApplied("drive a mount"), JSON.stringify(results["drive a mount"]), "GDEV-128");
      // The sidecar is read by a name derived from the stored file name; a check counts only if the upload was stored
      // under a name for which a sidecar was placed (the folder listing gives the name).
      const full = ["POST run_prg", "POST load_prg"], short = ["POST run_prg (derived name)", "POST load_prg (derived name)"];
      ctx.check("a POST upload of run_crt applies no sidecar", notApplied("POST run_crt") && results["POST run_crt"].uploadMatchedASidecar, JSON.stringify(results["POST run_crt"]), ["GDEV-128", "ULT-093"]);
      ctx.check(`a PRG upload (stored as temp<hex>) ${e?.uploadFullApplied ? "applies" : "does not apply"} the sidecar named like the stored file`, e !== null && full.every((k) => (e.uploadFullApplied ? applied(k) : notApplied(k)) && results[k].uploadMatchedASidecar), JSON.stringify({ state, results: full.map((k) => results[k]) }), ["GDEV-128", "ULT-093"]);
      ctx.check(`a PRG upload ${e?.uploadShortApplied ? "applies" : "does not apply"} the sidecar named like the stored file without its last character`, e !== null && short.every((k) => (e.uploadShortApplied ? applied(k) : notApplied(k)) && results[k].uploadMatchedASidecar), JSON.stringify({ state, results: short.map((k) => results[k]) }), ["GDEV-128", "ULT-093"]);
      if (ctx.target === "c64u") {
        // GDEV-130 and ULT-044 (C64 Ultimate): the .cfg of the sidecar path and of UCI LOAD_CONFIG. `Badline Timing` is the
        // item the files change besides `Turbo Control`; it has two values without leading blanks.
        const TURBO = "U64 Specific Settings";
        await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
        const turbo = await readItem(ctx, TURBO, "Turbo Control");
        const badline = await readItem(ctx, TURBO, "Badline Timing");
        ctx.observe("turboControlValues", turbo.values);
        ctx.check("Turbo Control lists Off, Manual, C64U Turbo Registers, TurboEnable Bit", JSON.stringify(turbo.values) === JSON.stringify(["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"]), JSON.stringify(turbo.values), "GDEV-130");
        const wrong = await ctx.rest("GET", "/v1/configs/C64U%20Specific%20Settings/Turbo%20Control");
        ctx.check("GET /v1/configs/C64U Specific Settings/Turbo Control answers 404", wrong.status === 404, `HTTP ${wrong.status}`, "GDEV-130");
        const initial = await ctx.configGet(TURBO, "Badline Timing");
        const other = badline.values?.find((v) => v !== initial);
        ctx.check("Badline Timing has a second value", Boolean(other), JSON.stringify(badline.values));
        const dirq = (n) => encodeURIComponent(`${dir}/${n}`);
        put("tc.prg", prg); files.push("tc.prg");
        put("tc.cfg", `[${TURBO}]\r\nTurbo Control=U64 Turbo Registers\r\nTurbo Control=C64U Turbo Registers\r\nBadline Timing=${other}\r\n`); files.push("tc.cfg");
        put("tw.cfg", `[${TURBO}]\r\nTurbo Control=U64 Turbo Registers\r\nBadline Timing=${other}\r\n`); files.push("tw.cfg");
        put("al.prg", prg); files.push("al.prg");
        put("al.cfg", `[C64U Specific Settings]\r\nBadline Timing=${other}\r\n`); files.push("al.cfg");
        const reset = async () => { await ctx.configSet(TURBO, "Turbo Control", "Off"); await ctx.configSet(TURBO, "Badline Timing", initial); };
        const state = async () => ({ turbo: await ctx.configGet(TURBO, "Turbo Control"), badline: await ctx.configGet(TURBO, "Badline Timing") });
        const loadConfig = async (name) => {
          await ctx.runPrg(uciProgram([[0x04, 0x50, ...ascii(`${dir}/${name}`), 0]], { stub: BASIC_STUB }));
          await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
          return parseSlot(await ctx.readmem(0xc000, 128)).status;
        };
        await reset();
        const r1 = await ctx.rest("PUT", `/v1/runners:run_prg?file=${dirq("tc.prg")}`);
        await ctx.sleep(3000);
        const sidecar = { http: r1.status, ...(await state()) };
        await reset();
        const lc = await loadConfig("tc.cfg");
        const loaded = { status: lc, ...(await state()) };
        await reset();
        const wrongOnly = { status: await loadConfig("tw.cfg"), ...(await state()) };
        await reset();
        const r2 = await ctx.rest("PUT", `/v1/runners:run_prg?file=${dirq("al.prg")}`);
        await ctx.sleep(3000);
        const aliasSidecar = { http: r2.status, ...(await state()) };
        await reset();
        const aliasLoad = { status: await loadConfig("al.cfg"), ...(await state()) };
        ctx.observe("c64uCfg", { initial, other, sidecar, loaded, wrongOnly, aliasSidecar, aliasLoad });
        ctx.check("sidecar with two Turbo Control lines: the wrong label is skipped, the valid line and the rest of the store apply", sidecar.turbo === "C64U Turbo Registers" && sidecar.badline === other, JSON.stringify(sidecar), "GDEV-130");
        ctx.check("LOAD_CONFIG answers 89 (CONFIG FILE HAD ERRORS) for a Turbo Control line with the other product's label: that line is not applied, the valid lines of the file are", wrongOnly.status.startsWith("89") && wrongOnly.turbo === "Off" && wrongOnly.badline === other && loaded.status.startsWith("89") && loaded.turbo === "C64U Turbo Registers" && loaded.badline === other, JSON.stringify({ wrongOnly, loaded }), "GDEV-130");
        ctx.check("[C64U Specific Settings] is accepted as the store name by the sidecar path and by LOAD_CONFIG", aliasSidecar.badline === other && aliasLoad.status === "00,OK" && aliasLoad.badline === other, JSON.stringify({ aliasSidecar, aliasLoad }), "ULT-044");
      } else ctx.notApplicable(["GDEV-130", "ULT-044"], "measured on the C64 Ultimate");
    } finally {
      // Stop the loop of sc.prg, then remove every seeded sidecar and every upload this run created.
      await ctx.reset().catch(() => {});
      if (cleanup.dir && cleanup.initial) {
        const now = uploadNames(String(ftpList(host, `${cleanup.dir}/`) ?? "").split(/\r?\n/));
        for (const n of now) if (!cleanup.initial.has(n)) uploads.push(`${cleanup.dir}/${n}`);
      }
      uploads.push(...cleanup.placed);
      await ctx.rest("PUT", "/v1/drives/a:remove").catch(() => {});
      const left = removeScratch(host, "/Temp", files, leftover || []);
      for (const n of [...new Set(uploads)]) ftpQuote(host, `DELE ${n.startsWith("/") ? n : `/Temp/${n}`}`);
      ctx.check("cleanup", left.length === 0, `left: ${left.join(", ")}`);
    }
  },
};
