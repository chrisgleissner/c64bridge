// UCI DOS file commands on the device's storage (data/ultimate/uci.md target 1 table, WRITE_DATA defect section;
// pilot audit P1: OPEN flags $0E on an existing file, and P12 / issue #238: WRITE_DATA of 600 bytes from offset 0
// against two WRITE_DATA of 508 bytes, read back over FTP, per storage). All files live in a folder `_kc-scratch`
// that the case creates over FTP on each writable storage and deletes afterwards.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR as DIR, ftp, ftpGet, makeScratch, removeScratch } from "../ftp.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";

// File names carry a per-run suffix: a file locked by a leaked handle (3.15a) cannot be deleted until the next power cycle.
const RUN = Date.now().toString(36).slice(-4);
const pattern = (n, from = 0) => Array.from({ length: n }, (_, i) => ((i + from) * 7 + 3) & 255);
const name = (p) => [...ascii(p), 0];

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
  assertions: ["A:UCI-118", "A:UCI-120", "A:UCI-121", "A:UCI-117"],
  targets: ["u64", "c64u"],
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
    usable.sort((a, b) => (/usb/i.test(b) ? 1 : 0) - (/usb/i.test(a) ? 1 : 0));
    ctx.observe("storages", { listed: roots, writable: usable });
    const results = {};
    try {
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
        const left = removeScratch(host, root, [`t${RUN}.bin`, `w600${RUN}.bin`, `w508${RUN}.bin`], leftovers[root] ?? []);
        ctx.check(`cleanup ${root}`, left.length === 0, `left in ${root}/${DIR}: ${left.join(", ")}`);
      }
    }
    ctx.artifact("dos-files.json", results);
    ctx.observe("results", results);
    const first = results[usable[0]];
    if (first) {
      const r = first.replies;
      ctx.expect("P1", "open 0E on existing file: FILE EXISTS; close: 84,NO FILE TO CLOSE; open 0A: 00,OK; FILE_STAT size 3");
      ctx.check("P1 open 0E", /EXISTS/i.test(r["P1 open 0E existing"].status), r["P1 open 0E existing"].status);
      ctx.check("P1 close after 0E", r["P1 close after 0E"].status.startsWith("84"), r["P1 close after 0E"].status);
      ctx.check("P1 open 0A", r["P1 open 0A existing"].status === "00,OK", r["P1 open 0A existing"].status);
      ctx.check("P1 size 3", first.tbin === "ABC", JSON.stringify(first.tbin));
    }
    ctx.expect("WRITE_DATA", "uci.md: on USB a WRITE_DATA covering a whole 512-byte sector stores other data (#238); /Temp is fine; 2 x 508 fine");
  },
};
