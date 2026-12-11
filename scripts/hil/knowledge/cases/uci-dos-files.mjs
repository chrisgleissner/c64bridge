// UCI DOS file commands on the device's storage (data/ultimate/uci.md target 1 table, WRITE_DATA defect section;
// pilot audit P1: OPEN flags $0E on an existing file, and P12 / issue #238: WRITE_DATA of 600 bytes from offset 0
// against two WRITE_DATA of 508 bytes, read back over FTP, per storage). All files live in a folder `_kc-scratch`
// that the case creates over FTP on each writable storage and deletes afterwards.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR as DIR, ftp, ftpGet, makeScratch, removeScratch } from "../ftp.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";

// File names carry a per-run suffix: a file locked by a leaked handle (3.15a) cannot be deleted until the next power cycle.
const RUN = `${Date.now().toString(36)}${process.pid.toString(36)}`;
const pattern = (n, from = 0, alt = false) => Array.from({ length: n }, (_, i) => (alt ? (i + from) * 13 + 5 : (i + from) * 7 + 3) & 255);
const name = (p) => [...ascii(p), 0];

export function compareBytes(got, expected) {
  if (!got) return null;
  const wrong = [];
  for (let i = 0; i < Math.max(got.length, expected.length); i++) if (got[i] !== expected[i]) wrong.push(i);
  return { length: got.length, wrong };
}

function commands(root, withP1) {
  const f = (n) => `${root}/${DIR}/${n}`;
  // A CLOSE first: firmware 3.15a keeps a file open across a reset (UCI-060), so a file left open by an interrupted run
  // would otherwise stay locked.
  const list = [["close leftover", [0x01, 0x03]]];
  if (withP1) {
    list.push(
      ["P1 open 06 new", [0x01, 0x02, 0x06, ...name(f(`t${RUN}.bin`))]],
      ["P1 close", [0x01, 0x03]],
      ["P1 open 0E existing", [0x01, 0x02, 0x0e, ...name(f(`t${RUN}.bin`))]],
      ["P1 close after 0E", [0x01, 0x03]],
      ["P1 open 0A existing", [0x01, 0x02, 0x0a, ...name(f(`t${RUN}.bin`))]],
      ["P1 write ABC", [0x01, 0x05, 0x00, 0x00, 0x41, 0x42, 0x43]],
      ["P1 close 2", [0x01, 0x03]],
      ["P1 file_stat", [0x01, 0x08, ...name(f(`t${RUN}.bin`))]],
    );
  }
  list.push(
    ["w600 open", [0x01, 0x02, 0x06, ...name(f(`w600${RUN}.bin`))]],
    ["w600 write 600", [0x01, 0x05, 0x00, 0x00, ...pattern(600)]],
    ["w600 close", [0x01, 0x03]],
    ["w508 open", [0x01, 0x02, 0x06, ...name(f(`w508${RUN}.bin`))]],
    ["w508 write 508", [0x01, 0x05, 0x00, 0x00, ...pattern(508)]],
    ["w508 write 508 more", [0x01, 0x05, 0x00, 0x00, ...pattern(508, 508)]],
    ["w508 close", [0x01, 0x03]],
  );
  return list;
}

export default {
  // UCI-117 (SD cards are not affected) is a source statement; neither bench device has an SD card, so it is not listed.
  assertions: ["A:UCI-003", "A:UCI-061", "A:UCI-106", "A:UCI-118", "A:UCI-115b", "A:UCI-116", "A:UCI-120", "A:UCI-121", "A:UCI-079", "A:UCI-107", "A:UCI-108", "A:UCI-109", "A:UCI-110", "A:UCI-111", "A:UCI-112", "A:UCI-113", "A:UCI-114", "A:UCI-115"],
  // u2: UCI-115b and UCI-116 name the C64U and the U64 only; the U2 storages are tested for UCI-118, UCI-120, UCI-121.
  targets: ["u64", "c64u", "u2"],
  description: "UCI DOS: OPEN $06/$0E/$0A on new and existing files, FILE_STAT size, and WRITE_DATA 600 bytes vs 2 x 508 bytes per storage, read back over FTP (#238)",
  timeoutMs: 180000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const roots = String(ftp(host, [`ftp://${host}/`, "--list-only"])).split(/\r?\n/).filter((r) => /^(usb\d|sd|temp)$/i.test(r));
    const usable = [];
    // A folder left over from an interrupted run is reused (MKD fails on an existing folder); it is removed at the end.
    const leftovers = {};
    for (const r of roots) {
      const left = makeScratch(host, `/${r}`);
      if (left) { usable.push(`/${r}`); if (left.length) leftovers[`/${r}`] = left; }
    }
    if (Object.keys(leftovers).length) ctx.observe("scratchLeftover", leftovers);
    if (Object.values(leftovers).some((files) => files.some((file) => file.includes(RUN)))) throw new Error("scratch filename collision");
    usable.sort((a, b) => (/usb/i.test(b) ? 1 : 0) - (/usb/i.test(a) ? 1 : 0));
    ctx.observe("storages", { listed: roots, writable: usable });
    const results = {};
    const extraNames = [];
    try {
      if (ctx.target === "u64" || ctx.target === "c64u") {
        const rootCmds = [[1, 0x11, 0x2f, 0], [1, 0x13], [1, 0x14]];
        await ctx.runPrg(uciProgram(rootCmds, { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500 });
        const dir = parseSlot((await ctx.readmem(0xc000, 384)).subarray(256));
        ctx.observe("uciRoot", dir);
        if (ctx.target === "u64") ctx.check("UCI root reports USB2", dir.resp.toUpperCase().includes("USB2"), JSON.stringify(dir), "UCI-079");
        else ctx.notApplicable(["UCI-079"], "measured on the U64");
        const root = usable.find((r) => /usb/i.test(r));
        if (!root) throw new Error("no writable USB drive");
        // "512x" sends 512 bytes of another pattern: the replaced sector must not depend on the data sent.
        const scenarios = [[100], [508], [511], [512], [600], [891], [300,300], [508,508], [891,891], [512,100], [100,512], [512, "x"]];
        const measured = {};
        for (const [i, spec] of scenarios.entries()) {
          const alt = spec[1] === "x";
          const sizes = alt ? [spec[0]] : spec;
          const file = `e${RUN}${i}.bin`;
          extraNames.push(file);
          let offset = 0;
          const cmds = [[1, 3], [1, 2, 6, ...name(`${root}/${DIR}/${file}`)]];
          for (const size of sizes) { cmds.push([1, 5, 0, 0, ...pattern(size, offset, alt)]); offset += size; }
          cmds.push([1, 3]);
          await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
          await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000 });
          const mem = await ctx.readmem(0xc000, cmds.length * 128);
          const statuses = cmds.slice(2, -1).map((_, j) => parseSlot(mem.subarray((j + 2) * 128, (j + 3) * 128)).status);
          const stored = ftpGet(host, `${root}/${DIR}/${file}`);
          const comparison = compareBytes(stored, pattern(offset, 0, alt));
          measured[alt ? `${sizes[0]}x` : sizes.join('+')] = { statuses, comparison, stored };
        }
        // Bytes that equal the data sent by chance are not "wrong" bytes, so the claim "the sector is replaced" is checked
        // against the stored content: sector 0 must hold the same 512 bytes in every corrupted file, also in the file
        // written with another data pattern, and no byte outside the replaced sectors may differ.
        const sector = (key, at) => measured[key]?.stored?.subarray(at, at + 512);
        const reference = sector("512", 0);
        ctx.observe("writeScenarios", Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, { statuses: v.statuses, differing: v.comparison?.wrong.length, differingBeyond511: v.comparison?.wrong.filter((n) => n > 511).length, sector0: v.stored?.subarray(0, 8).toString("hex"), sector2: v.stored?.length > 1535 ? v.stored.subarray(1024, 1032).toString("hex") : undefined }])));
        const check = (id, keys, ranges, more = []) => {
          const ok = keys.every((key) => {
            const v = measured[key]?.comparison;
            if (!v) return false;
            if (!ranges) return v.wrong.length === 0;
            const inRanges = v.wrong.every((n) => ranges.some(([a,b]) => n >= a && n <= b));
            // Sector 0 holds the same 512 bytes in every file (also with another data pattern), so it is replaced, not
            // corrupted by the data. Bytes of the replaced sector that equal the data sent are not counted as differing:
            // random content matches about 2 of 512 bytes (P(more than 7 of 512) = 0.001), so each replaced sector
            // must differ from the data sent in at least 505 bytes.
            const replaced = ranges.every(([a, b]) => {
              const differing = v.wrong.filter((n) => n >= a && n <= b).length;
              const same = a !== 0 || (sector(key, 0) && reference && sector(key, 0).equals(reference));
              return differing >= 505 && same;
            });
            return inRanges && replaced;
          });
          ctx.check(`${id} write corruption`, ok, JSON.stringify(Object.fromEntries(keys.map((k) => [k, { statuses: measured[k]?.statuses, wrong: measured[k]?.comparison?.wrong.length, beyond511: measured[k]?.comparison?.wrong.filter((n) => n > 511).length }]))),[id, ...more]);
        };
        ctx.check("writes report 00,OK", Object.values(measured).every((v) => v.statuses.every((s) => s === "00,OK")), JSON.stringify(Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, v.statuses]))), "UCI-107");
        check("UCI-108", ["100", "508", "511"]);
        check("UCI-109", ["512", "512x"], [[0,511]]);
        check("UCI-110", ["600", "891"], [[0,511]], ["UCI-106"]);
        check("UCI-111", ["300+300", "508+508"]);
        check("UCI-112", ["891+891"], [[0,511],[1024,1535]]);
        check("UCI-113", ["512+100"], [[0,511]], ["UCI-106"]);
        check("UCI-114", ["100+512"]);
        // UCI-115: the replaced sector holds the same 512 bytes in every corrupted file (also the one written with other data),
        // and it is not the data sent (at most 7 of 512 bytes coincide, P(more than 7) = 0.001 for unrelated bytes).
        const corrupted = ["512", "512x", "600", "891", "891+891", "512+100"];
        const heads = Object.fromEntries(corrupted.map((k) => [k, sector(k, 0)?.subarray(0, 8).toString("hex")]));
        ctx.observe("replacedSector", { heads, referenceHead: reference?.subarray(0, 8).toString("hex") });
        ctx.check("the replaced sector is the same in every corrupted file and differs from the data sent", Boolean(reference) && corrupted.every((k) => sector(k, 0)?.equals(reference)) && reference.filter((b, i) => b === pattern(512)[i]).length <= 7, JSON.stringify(heads), "UCI-115");
      } else {
        ctx.notApplicable(["UCI-079", "UCI-107", "UCI-108", "UCI-109", "UCI-110", "UCI-111", "UCI-112", "UCI-113", "UCI-114", "UCI-115", "UCI-106"], "measured on the U64 and the C64U");
      }
      for (const [i, root] of usable.entries()) {
        const cmds = commands(root, i === 0);
        await ctx.runPrg(uciProgram(cmds.map((c) => c[1]), { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000 });
        const mem = await ctx.readmem(0xc000, cmds.length * 128);
        const replies = Object.fromEntries(cmds.map(([label], k) => {
          const s = parseSlot(mem.subarray(k * 128, k * 128 + 128));
          return [label, { status: s.status, respHex: s.respHex.slice(0, 24), respCount: s.respCount, timeout: s.timeout }];
        }));
        const w600 = ftpGet(host, `${root}/${DIR}/w600${RUN}.bin`), w508 = ftpGet(host, `${root}/${DIR}/w508${RUN}.bin`);
        const diff = (got, exp) => {
          if (!got) return "not readable over FTP";
          const bad = [];
          for (let k = 0; k < Math.max(got.length, exp.length); k++) if (got[k] !== exp[k]) bad.push(k);
          if (!bad.length) return `${got.length} bytes, identical`;
          // Where the stored bytes came from: the offset in the written data at which the first 16 stored bytes occur.
          const head = got.subarray(0, 16), sent = Buffer.from(exp);
          return `${got.length} bytes, ${bad.length} differ (first ${bad[0]}, last ${bad.at(-1)}); stored head ${head.toString("hex")}, found in the written data at ${sent.indexOf(head)}`;
        };
        results[root] = { replies, w600: diff(w600, pattern(600)), w508: diff(w508, pattern(1016)) };
        if (i === 0) {
          const t = ftpGet(host, `${root}/${DIR}/t${RUN}.bin`);
          results[root].tbin = t ? t.toString("latin1") : null;
        }
      }
    } finally {
      for (const root of usable) {
        const owned = [`t${RUN}.bin`, `w600${RUN}.bin`, `w508${RUN}.bin`, ...extraNames].filter((file) => !(leftovers[root] ?? []).includes(file));
        const left = removeScratch(host, root, owned, leftovers[root] ?? []);
        ctx.check(`cleanup ${root}`, left.length === 0, `left in ${root}/${DIR}: ${left.join(", ")}`);
      }
    }
    ctx.artifact("dos-files.json", results);
    ctx.observe("results", results);
    const first = results[usable[0]];
    if (first) {
      const r = first.replies;
      ctx.expect("P1", "open 0E on existing file: FILE EXISTS; close: 84,NO FILE TO CLOSE; open 0A: 00,OK; FILE_STAT size 3");
      ctx.check("P1 open 0E", /EXISTS/i.test(r["P1 open 0E existing"].status), r["P1 open 0E existing"].status, ["UCI-120", "UCI-121"]);
      ctx.check("P1 close after 0E", r["P1 close after 0E"].status.startsWith("84"), r["P1 close after 0E"].status, ["UCI-121", "UCI-061"]);
      ctx.check("P1 open 0A", r["P1 open 0A existing"].status === "00,OK", r["P1 open 0A existing"].status, ["UCI-121", "UCI-003"]);
      ctx.check("P1 size 3", first.tbin === "ABC", JSON.stringify(first.tbin), "UCI-120");
    }
    ctx.expect("WRITE_DATA", "uci.md: on USB a WRITE_DATA covering a whole 512-byte sector stores other data (#238); /Temp is fine; 2 x 508 fine");
    const usb = usable.filter((r) => /usb/i.test(r));
    for (const root of usb) {
      ctx.check(`${root}: 2 x 508-byte WRITE_DATA stored intact`, /identical$/.test(results[root].w508), results[root].w508, "UCI-118");
      ctx.check(`${root}: one 600-byte WRITE_DATA is not stored intact (the reason for the 508-byte limit)`, !/identical$/.test(results[root].w600), results[root].w600, "UCI-118");
      // UCI-115b: only bytes 0-511 (the first sector) are wrong; 512-599 are correct.
      const last = /differ \(first \d+, last (\d+)\)/.exec(results[root].w600);
      if (ctx.target !== "u2") ctx.check(`${root}: the 600-byte write is wrong only in bytes 0-511`, last !== null && Number(last[1]) < 512, results[root].w600, "UCI-115b");
    }
    const temp = usable.find((r) => /^\/?temp$/i.test(r));
    if (ctx.target === "u2") ctx.notApplicable(["UCI-115b", "UCI-116"], "stated for the C64U and the U64; the U2 results are recorded (results)");
    else if (temp) ctx.check(`${temp}: the RAM disk stores the 600-byte and 2 x 508-byte writes intact`, /identical$/.test(results[temp].w600) && /identical$/.test(results[temp].w508), `${results[temp].w600}; ${results[temp].w508}`, "UCI-116");
    else ctx.check("the RAM disk /Temp is writable", false, `writable: ${usable.join(", ") || "none"}`, "UCI-116");
    if (!usb.length) ctx.check("a USB drive is writable", false, `writable: ${usable.join(", ") || "none"}`, ctx.target === "u2" ? ["UCI-118"] : ["UCI-118", "UCI-115b"]);
  },
};
