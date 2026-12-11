// UCI DOS target commands and status codes (data/ultimate/uci.md "Target 1 and 2: DOS", status table of target 1):
// directories, files, READ_DATA blocks, FILE_SEEK, FILE_INFO and FILE_STAT records, RENAME, COPY, DELETE, GET_PATH,
// the home path, time commands, mount and unmount, ECHO, and the status codes that these commands can trigger.
// Everything happens in /Temp/_kc-scratch (RAM disk), created and removed over FTP.
import { HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftpQuote, makeScratch } from "../ftp.mjs";
import { ascii } from "../uci-asm.mjs";
import { mismatch, runGroup } from "../uci-lab.mjs";
import { execFileSync } from "node:child_process";

const D = `/Temp/${SCRATCH_DIR}`;
const nm = (s) => [...ascii(s), 0];
const pat = (n, from = 0) => Array.from({ length: n }, (_, i) => (i + from) * 7 + 3 & 255);

/** Group 1: current directory, file basics and the error codes of commands without an open file. Names relative to the current directory. */
export const GROUP1 = [
  ["cd", [1, 0x11, ...nm(D)], { status: "00,OK" }],
  ["path", [1, 0x12], { resp: new RegExp(`^${D}/?$`), status: "00,OK" }],
  ["echo", [1, 0xf0, 1, 2, 3, 4, 5, 6, 7, 8, 9], { resp: "\u0001ð\u0001\u0002\u0003\u0004\u0005\u0006\u0007\b\t", status: "00,OK" }],
  ["mkdir", [1, 0x16, ...nm("kz")], { status: "00,OK" }],
  ["cd.sub", [1, 0x11, ...nm("kz")], { status: "00,OK" }],
  ["path.sub", [1, 0x12], { resp: new RegExp(`^${D}/kz/?$`) }],
  ["open_dir.empty", [1, 0x13], { status: /^01,/ }],
  ["create", [1, 2, 0x06, ...nm("a.bin")], { status: "00,OK" }],
  ["write4", [1, 5, 0, 0, 0x41, 0x42, 0x43, 0x44], { status: "00,OK" }],
  ["close", [1, 3], { status: "00,OK" }],
  ["stat", [1, 8, ...nm("a.bin")], { status: "00,OK", respCount: 17 }],
  ["stat.missing", [1, 8, ...nm("nofile.bin")], { status: /^82,/ }],
  ["open.read", [1, 2, 0x01, ...nm("a.bin")], { status: "00,OK" }],
  ["info", [1, 7], { status: "00,OK", respCount: 17 }],
  ["seek2", [1, 6, 2, 0, 0, 0], { status: "00,OK" }],
  ["read100", [1, 4, 100, 0], { resp: "CD", respCount: 2, statusHex: "" }],
  ["close2", [1, 3], { status: "00,OK" }],
  ["cd.missing", [1, 0x11, ...nm("nodir")], { status: /^83,/ }],
  ["close.none", [1, 3], { status: /^84,/ }],
  ["read.nofile", [1, 4, 1, 0], { status: /^85,/ }],
  ["seek.nofile", [1, 6, 0, 0, 0, 0], { status: /^85,/ }],
  ["info.nofile", [1, 7], { status: /^85,/ }],
];

/** Group 2: a 1200-byte file, READ_DATA blocks, RENAME, COPY, DELETE and a directory listing with one entry. */
export const GROUP2 = [
  ["cd", [1, 0x11, ...nm(`${D}/kz`)], { status: "00,OK" }],
  ["create", [1, 2, 0x06, ...nm("b.bin")], { status: "00,OK" }],
  ["w1", [1, 5, 0, 0, ...pat(400, 0)], { status: "00,OK" }],
  ["w2", [1, 5, 0, 0, ...pat(400, 400)], { status: "00,OK" }],
  ["w3", [1, 5, 0, 0, ...pat(400, 800)], { status: "00,OK" }],
  ["close", [1, 3], { status: "00,OK" }],
  ["open.read", [1, 2, 0x01, ...nm("b.bin")], { status: "00,OK" }],
  ["read1200", [1, 4, 0xb0, 0x04], { respCount: 1200, statusHex: "" }],
  ["read1024", [1, 6, 0, 0, 0, 0], {}],
  ["read1024b", [1, 4, 0x00, 0x04], { respCount: 1024, statusHex: "" }],
  ["close", [1, 3], { status: "00,OK" }],
  ["rename", [1, 0x0a, ...nm("b.bin"), ...nm("c.bin")], { status: "00,OK" }],
  ["stat.old", [1, 8, ...nm("b.bin")], { status: /^82,/ }],
  ["stat.new", [1, 8, ...nm("c.bin")], { status: "00,OK", respCount: 17 }],
  ["mkdir.sub", [1, 0x16, ...nm("sd")], { status: "00,OK" }],
  ["copy", [1, 0x0b, ...nm("c.bin"), ...nm(`${D}/kz/sd`)], { status: "00,OK" }],
  ["stat.copy", [1, 8, ...nm("sd/c.bin")], { status: "00,OK", respCount: 17 }],
  ["copy.nonfolder", [1, 0x0b, ...nm("c.bin"), ...nm(`${D}/kz/sd/c.bin`)], { status: /^(NO FILESYSTEM|PATH DOESN'T EXIST)/ }],
  ["delete.c", [1, 0x09, ...nm("c.bin")], { status: "00,OK" }],
  ["delete.d", [1, 0x09, ...nm("sd/c.bin")], { status: "00,OK" }],
  ["delete.a", [1, 0x09, ...nm("a.bin")], { status: "00,OK" }],
  ["stat.deleted", [1, 8, ...nm("c.bin")], { status: /^82,/ }],
  ["open_dir", [1, 0x13], { status: "00,OK" }],
  ["read_dir", [1, 0x14], { resp: "\u0010sd", status: "00,OK" }],
];

/** Group 3: not a disk image, drive not present, not implemented, home path, time. */
export const GROUP3 = [
  ["create.txt", [1, 2, 0x06, ...nm(`${D}/kz/x.txt`)], { status: "00,OK" }],
  ["close", [1, 3], { status: "00,OK" }],
  ["mount.text", [1, 0x23, 8, ...nm(`${D}/kz/x.txt`)], { status: /^89,/ }],
  ["mount.noid", [1, 0x23, 30, ...nm(`${D}/kz/x.txt`)], { status: /^90,/ }],
  ["umount.noid", [1, 0x24, 30], { status: /^90,/ }],
  ["swap.noid", [1, 0x25, 30], { status: /^90,/ }],
  ["ui_path", [1, 0x15], { status: /^99,/ }],
  ["cd.away", [1, 0x11, ...nm("/Temp")], { status: "00,OK" }],
  ["path.before", [1, 0x12], { resp: /^\/Temp\/?$/ }],
  ["home", [1, 0x17], { status: "00,OK" }],
  ["home.path", [1, 0x12], { status: "00,OK" }],
  ["time", [1, 0x26], { status: "00,OK", respCount: 19 }],
  ["time.weekday", [1, 0x26, 1], { status: "00,OK", respCount: 23 }],
  ["time.bad", [1, 0x26, 2], { status: /^21,/ }],
  ["settime.short", [1, 0x27, 1, 2, 3], { status: /^21,/, resp: "05" }],
  ["ramdisk.nofile", [1, 0x41, 0, ...nm("nofile.d64")], { status: /^82,/ }],
  ["delete.txt", [1, 0x09, ...nm(`${D}/kz/x.txt`)], { status: "00,OK" }],
];

const run = async (ctx, group) => {
  const slots = await runGroup(ctx, group.map(([label, bytes]) => ({ label, bytes })));
  return Object.fromEntries(group.map(([label, , exp]) => [label, { slot: slots[label], exp }]));
};

/** Checks of one group: every command must match its expectation; returns the problems per label. */
export function problems(results) {
  const out = {};
  for (const [label, { slot, exp }] of Object.entries(results)) { const bad = mismatch(slot, exp); if (bad.length) out[label] = bad; }
  return out;
}

const hex2 = (s) => Buffer.from(s, "latin1");
/** Properties of the info record of FILE_STAT / FILE_INFO of a 4-byte file named a.bin: size, ext, attrib, name. */
export function infoRecord(resp) {
  const b = hex2(resp);
  if (b.length < 12) return { size: null, ext: null, attrib: null, name: null };
  return { size: b.readUInt32LE(0), ext: b.subarray(8, 11).toString("latin1"), attrib: b[11], name: b.subarray(12).toString("latin1") };
}

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
/** `WDY yyyy/mm/dd hh:mm:ss` whose weekday name belongs to the date (dos.cc wdnames). */
export function weekdayPrefixOk(text) {
  const m = /^([A-Z]{3}) (\d{4})\/(\d\d)\/(\d\d) \d\d:\d\d:\d\d$/.exec(text);
  return Boolean(m) && WEEKDAYS[new Date(Date.UTC(+m[2], +m[3] - 1, +m[4])).getUTCDay()] === m[1];
}

export function evaluate(r, homeConfig = "") {
  const homeConfigEmpty = String(homeConfig).trim() === "";
  const c = [];
  const bad = (g, ...labels) => labels.filter((l) => g[l] !== undefined).length;
  const ok = (labels, g) => labels.every((l) => !g[l]);
  const p1 = problems(r.g1), p2 = problems(r.g2), p3 = problems(r.g3);
  const rec = infoRecord(r.g1.stat.slot.resp), recInfo = infoRecord(r.g1.info.slot.resp);
  const rec2 = infoRecord(r.g2["stat.new"].slot.resp);
  const d = (g, l) => JSON.stringify(g[l] ?? "ok");
  c.push(["GET_PATH returns the current path; CHANGE_DIR, CREATE_DIR and a sub-directory change it", ok(["cd", "path", "mkdir", "cd.sub", "path.sub"], p1), `${d(p1, "path")} ${d(p1, "path.sub")}`, ["UCI-090", "UCI-093"]]);
  c.push(["OPEN_DIR of an empty directory answers status 01", ok(["open_dir.empty"], p1), d(p1, "open_dir.empty"), ["UCI-091", "UCI-074"]]);
  c.push(["OPEN_FILE, WRITE_DATA and CLOSE_FILE answer 00,OK", ok(["create", "write4", "close", "open.read", "close2"], p1) && ok(["create", "w1", "w2", "w3", "close"], p2), JSON.stringify([p1.create, p1.write4, p2.w1]), ["UCI-082", "UCI-084"]]);
  c.push(["FILE_STAT answers an info record (size, FAT date and time, extension, attribute, name) and 82 for a missing file", ok(["stat", "stat.missing"], p1) && rec.size === 4 && rec.ext === "BIN" && rec.name === "a.bin" && (rec.attrib & 0x20) !== 0, JSON.stringify({ rec, p: p1.stat }), ["UCI-087", "UCI-123"]]);
  c.push(["FILE_INFO of the open file answers the same record; the reply is 12 bytes plus the name", ok(["info"], p1) && recInfo.size === 4 && recInfo.name === "a.bin" && r.g1.info.slot.respCount === 12 + 5, JSON.stringify(recInfo), ["UCI-086", "UCI-123"]]);
  c.push(["FILE_SEEK to 2 then READ_DATA of 100 returns the last two bytes without status bytes", ok(["seek2", "read100"], p1), JSON.stringify([p1.seek2, p1.read100]), ["UCI-083", "UCI-085", "UCI-068"]]);
  c.push(["READ_DATA of 1200 bytes arrives in 512-byte blocks (three blocks), of 1024 bytes in two, without status bytes", ok(["read1200", "read1024b"], p2) && r.g2.read1200.slot.blocks === 3 && r.g2.read1024b.slot.blocks === 2, JSON.stringify({ blocks: [r.g2.read1200.slot.blocks, r.g2.read1024b.slot.blocks], p: [p2.read1200, p2.read1024b] }), "UCI-083"]);
  c.push(["RENAME moves a file, COPY puts a copy of the same size in a destination folder and fails with a file-system error (NO FILESYSTEM or PATH DOESN'T EXIST) for a destination that is a file, DELETE removes it", ok(["rename", "stat.old", "stat.new", "copy", "stat.copy", "copy.nonfolder", "delete.c", "delete.d", "delete.a", "stat.deleted"], p2) && rec2.size === 1200 && infoRecord(r.g2["stat.copy"].slot.resp).size === 1200, JSON.stringify(p2), "UCI-088"]);
  c.push(["READ_DIR answers one block per entry: attribute byte and long name, the last block carries 00,OK", ok(["mkdir.sub", "open_dir", "read_dir"], p2), d(p2, "read_dir"), ["UCI-092", "UCI-091"]]);
  c.push(["ECHO returns the command bytes", ok(["echo"], p1), d(p1, "echo"), "UCI-102"]);
  const homeSame = r.g3.home.slot.resp === r.g3["home.path"].slot.resp;
  const unchanged = r.g3["path.before"].slot.resp.replace(/\/$/, "") === r.g3["home.path"].slot.resp.replace(/\/$/, "");
  // With an empty Home Directory the directory stays where it was (observed). A set Home Directory could be tested through REST configSet; this case does not do it, so "17 enters the home path" is not claimed.
  c.push(["COPY_UI_PATH answers 99; COPY_HOME_PATH answers the path that GET_PATH then returns (whether a set Home Directory is entered is not measured; with an empty one the directory is unchanged)", ok(["ui_path", "cd.away", "path.before", "home", "home.path"], p3) && homeSame && (!homeConfigEmpty || unchanged), JSON.stringify([p3.ui_path, p3.home, r.g3["path.before"].slot.resp, r.g3.home.slot.resp, r.g3["home.path"].slot.resp, { homeConfig }]), "UCI-094"]);
  c.push(["GET_TIME answers 19 bytes yyyy/mm/dd hh:mm:ss, with format 1 23 bytes with a weekday prefix", ok(["time", "time.weekday", "time.bad"], p3) && /^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d$/.test(r.g3.time.slot.resp) && weekdayPrefixOk(r.g3["time.weekday"].slot.resp), JSON.stringify([r.g3.time.slot.resp, r.g3["time.weekday"].slot.resp]), "UCI-099"]);
  c.push(["SET_TIME with a message of the wrong length answers status 21 and the length as two digits", ok(["settime.short"], p3), d(p3, "settime.short"), "UCI-100"]);
  c.push(["DOS status codes: 01 empty directory, 82 file not found, 83 no such directory, 84 no file to close, 85 no file open, 89 not a disk image, 90 drive not present, 99 not implemented", ok(["open_dir.empty", "stat.missing", "cd.missing", "close.none", "read.nofile", "seek.nofile", "info.nofile"], p1) && ok(["mount.text", "mount.noid", "ui_path"], p3), JSON.stringify([p1, p3]), "UCI-074"]);
  c.push(["MOUNT_DISK, UMOUNT_DISK and SWAP_DISK with an IEC address that no drive has answer 90", ok(["mount.noid", "umount.noid", "swap.noid"], p3), JSON.stringify(p3), ["UCI-097", "UCI-098"]]);
  c.push(["LOAD_INTO_RAMDISK is a DOS command (a missing file answers 82, not 21)", ok(["ramdisk.nofile"], p3), d(p3, "ramdisk.nofile"), "UCI-101"]);
  return c;
}

export default {
  assertions: ["A:UCI-068", "A:UCI-074", "A:UCI-083", "A:UCI-084", "A:UCI-085", "A:UCI-086", "A:UCI-087", "A:UCI-088", "A:UCI-090", "A:UCI-091", "A:UCI-092", "A:UCI-093", "A:UCI-094", "A:UCI-097", "A:UCI-098", "A:UCI-099", "A:UCI-100", "A:UCI-101", "A:UCI-102", "A:UCI-082", "A:UCI-123"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI DOS commands in /Temp: directories, files, READ_DATA blocks, seek, info records, rename, copy, delete, home path, time, mount errors and status codes",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const left = makeScratch(host, "/Temp");
    ctx.check("scratch folder", left, "cannot create /Temp scratch folder");
    if (left?.includes("kz")) throw new Error(`leftover folder kz in ${D}`);
    const before = left || [];
    const r = {};
    try {
      // The scratch folder must hold only this run's files: a sub-folder `kd` that the case itself removes.
      r.g1 = await run(ctx, GROUP1);
      r.g2 = await run(ctx, GROUP2);
      r.g3 = await run(ctx, GROUP3);
    } finally {
      for (const f of ["kz/sd/c.bin", "kz/sd", "kz/a.bin", "kz/b.bin", "kz/c.bin", "kz/d.bin", "kz/x.txt", "kz"]) ftpQuote(host, `${/\./.test(f) ? "DELE" : "RMD"} ${D}/${f}`);
      const rest = execFileSync("curl", ["-s", "-m", "15", `ftp://${host}${D}/`, "--list-only"]).toString().split(/\r?\n/).filter(Boolean);
      if (before.length === 0) ftpQuote(host, `RMD ${D}`);
      const mine = rest.filter((n) => !before.includes(n));
      ctx.check("cleanup", mine.length === 0, `left: ${mine.join(", ")}`);
    }
    ctx.observe("problems", { g1: problems(r.g1), g2: problems(r.g2), g3: problems(r.g3) });
    ctx.observe("records", { stat: infoRecord(r.g1.stat.slot.resp), home: r.g3.home.slot.resp, time: r.g3.time.slot.resp, weekday: r.g3["time.weekday"].slot.resp, copyToFile: r.g2["copy.nonfolder"].slot.status });
    const homeConfig = await ctx.configGet("User Interface Settings", "Home Directory").catch(() => "");
    ctx.observe("homeDirectoryConfig", homeConfig);
    for (const [k, ok, detail, ids] of evaluate(r, homeConfig)) ctx.check(k, ok, detail, ids);
  },
};
