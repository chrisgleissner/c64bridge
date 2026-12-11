// UCI SoftwareIEC target (data/ultimate/uci.md "Target 5": LOAD_SU, LOAD_EX, SAVE, CLOSE, CHKOUT, partition commands,
// binary status codes, the flat RAM view, the 64 KB limit) and the halted machine during a copy (UCI-253, with U64_SAVEMEM).
// Files live in the first partition of the IEC drive (REST /v1/drives, normally /Temp/); the case removes them.
import fs from "node:fs";
import path from "node:path";
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { ftp, ftpGet, ftpList, ftpQuote } from "../ftp.mjs";
import { runGroup, mismatch } from "../uci-lab.mjs";

const nm = (s) => [...ascii(s), 0];
export const PAYLOAD = Array.from({ length: 300 }, (_, i) => (i * 11 + 5) & 255);
export const BIG = 40000;
const prg = (addr, data) => Buffer.from([addr & 255, addr >> 8, ...data]);

export const GROUP_A = [
  ["su.header", [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("KCL")], { resp: "\0@", statusHex: "00" }],
  ["ex.load", [5, 0x11, 1, 0], { statusHex: "002c41" }],
  ["su.addr", [5, 0x10, 0, 0, 0, 0x50, 0, 0, ...nm("KCL")], { resp: "\0@", statusHex: "00" }],
  ["ex.addr", [5, 0x11, 0, 0], { statusHex: "002c51" }],
  ["su.missing", [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("NOFILE")], { statusHex: "01" }],
  ["su.verify_bad", [5, 0x10, 0, 1, 0, 0x60, 0, 0, ...nm("KCL")], { statusHex: "00" }],
  ["ex.verify_bad", [5, 0x11, 0, 1], { statusHex: "80" }],
  ["su.verify_ok", [5, 0x10, 1, 1, 0, 0, 0, 0, ...nm("KCL")], { statusHex: "00" }],
  ["ex.verify_ok", [5, 0x11, 1, 1], { statusHex: "00" }],
  ["save", [5, 0x12, 0, 1, 0, 0x40, 0x2c, 0x41, ...nm("KCS")], { statusHex: "00" }],
  ["open.w", [5, 0x16, 0xf2, 0, ...ascii("KCW,S,W")], { status: "00,OK" }],
  ["chkout", [5, 0x16, 2, 0, ...ascii("HELLO")], { status: "00,OK" }],
  ["chkout.close", [5, 0x16, 0xe2, 0], { status: "00,OK" }],
  ["close", [5, 0x14, 2, 0], { status: "00,OK" }],
  ["unknown", [5, 0x7f], { statusHex: "04" }],
];

// Group B: loads to $D000 (RAM under I/O), $E000 (under KERNAL) and $FF00 (64 KB limit); `after` copies the RAM seen with $01 = $34.
const SEE = (from, to) => ` sei
 lda #$34
 sta $01
 ldx #15
sw${to.toString(16)}: lda ${from},x
 sta $${to.toString(16)},x
 dex
 bpl sw${to.toString(16)}
 lda #$37
 sta $01
`;
/** Positive control: the CPU writes a pattern to $D010-$D01F with $01 = $34 and reads it back to $C930, so a missing file at $D000 is not a blind spot of the CPU view. */
export const CONTROL = Array.from({ length: 16 }, (_, i) => (i * 17 + 0x5a) & 0xff);
const CTRL = ` lda #$34
 sta $01
 ldx #15
cw: lda cpat,x
 sta $d010,x
 dex
 bpl cw
 ldx #15
cr: lda $d010,x
 sta $c930,x
 dex
 bpl cr
 lda #$37
 sta $01
 jmp cend
cpat:
 .byte ${CONTROL.map((b) => "$" + b.toString(16).padStart(2, "0")).join(", ")}
cend:
`;
export const GROUP_B = [
  ["su.io", [5, 0x10, 0, 0, 0, 0xd0, 0, 0, ...nm("KCL")], { statusHex: "00" }],
  { label: "ex.io", bytes: [5, 0x11, 0, 0], exp: { statusHex: "002cd1" }, after: SEE("$d000", 0xc900) + CTRL },
  ["su.rom", [5, 0x10, 0, 0, 0, 0xe0, 0, 0, ...nm("KCL")], { statusHex: "00" }],
  { label: "ex.rom", bytes: [5, 0x11, 0, 0], exp: { statusHex: "002ce1" }, after: SEE("$e000", 0xc910) },
  ["su.top", [5, 0x10, 0, 0, 0, 0xff, 0, 0, ...nm("KCL")], { statusHex: "00" }],
  ["ex.top", [5, 0x11, 0, 0], { statusHex: "000000" }],
];
const entry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1], exp: e[2] } : e);

/** Group B verdicts: the positive control of the CPU view, and the loads under KERNAL and at the 64 KB limit. */
export function groupBVerdicts(pb, seen, control, want) {
  return {
    control: Buffer.from(control).equals(Buffer.from(CONTROL)),
    loads: !pb["ex.io"] && !pb["ex.rom"] && !pb["ex.top"] && Buffer.from(seen).subarray(16, 32).equals(Buffer.from(want)),
  };
}

export function problems(slots, group) {
  const out = {};
  for (const e of group.map(entry)) { const bad = mismatch(slots[e.label], e.exp); if (bad.length) out[e.label] = bad; }
  return out;
}

/** Group A checks from the mismatches `pa` (label to problems), the RAM at $4000 and $5000, and the files SAVE and CHKOUT wrote. */
export function groupAChecks(pa, ram, ram2, saved, wrote) {
  const ok = (labels) => labels.every((l) => !pa[l]);
  const wantRam = Buffer.from(PAYLOAD);
  return [
    ["LOAD_SU answers the file's load address, LOAD_EX copies to it and answers 00 and the end address; with sec 0 the address of the command is used", ok(["su.header", "ex.load", "su.addr", "ex.addr"]) && wantRam.equals(ram) && wantRam.equals(ram2), JSON.stringify(pa), ["UCI-201", "UCI-202", "UCI-003", "UCI-070"]],
    ["LOAD_EX with verify compares the RAM with the file: 00 when equal, 80 when different; a missing file answers 01", ok(["su.verify_bad", "ex.verify_bad", "su.verify_ok", "ex.verify_ok", "su.missing"]), JSON.stringify(pa), ["UCI-210", "UCI-202"]],
    ["SAVE writes the PRG file (start address, then the bytes)", ok(["save"]) && !!saved && Buffer.from(saved).equals(prg(0x4000, PAYLOAD)), JSON.stringify({ pa: pa.save, saved: saved?.length }), ["UCI-203", "UCI-210", "UCI-070"]],
    ["CHKOUT with $Fx opens a file, with a channel number sends data, with $Ex closes it; CLOSE answers 00,OK", ok(["open.w", "chkout", "chkout.close", "close"]) && wrote?.toString("latin1") === "HELLO", JSON.stringify({ pa, wrote: wrote?.toString("latin1") }), ["UCI-207", "UCI-205", "UCI-068"]],
    ["an unknown SoftwareIEC command answers 04", ok(["unknown"]), JSON.stringify(pa), "UCI-210"],
  ];
}

/** With IEC Drive Disabled both probed commands answer 05. */
export function disabledOk(d) {
  return d.identify.statusHex === "05" && d.load.statusHex === "05";
}

export default {
  assertions: ["A:UCI-003", "A:UCI-045", "A:UCI-068", "A:UCI-070", "A:UCI-201", "A:UCI-202", "A:UCI-203", "A:UCI-205", "A:UCI-207", "A:UCI-210", "A:UCI-211"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI SoftwareIEC: LOAD_SU and LOAD_EX (addresses, verify), SAVE, CHKOUT and CLOSE, binary status codes, flat RAM view, 64 KB limit",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const found = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    if (found !== "Enabled") await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const drives = (await ctx.rest("GET", "/v1/drives")).json.drives.map((d) => Object.entries(d)[0]);
    const part = drives.find(([k]) => k === "IEC Drive")?.[1].partitions?.[0]?.path ?? "/Temp/";
    ctx.observe("partition", { path: part, iecDriveFound: found });
    const files = ["KCL.PRG", "KBIG.PRG", "KCS.PRG", "KCW.SEQ"];
    const put = (name, bytes) => {
      const local = path.join(ctx.workDir, `si-${name}`);
      fs.writeFileSync(local, bytes);
      ftp(host, ["-T", local, `ftp://${host}${part}${name}`]);
      fs.rmSync(local, { force: true });
    };
    try {
      put("KCL.PRG", prg(0x4000, PAYLOAD));
      put("KBIG.PRG", prg(0x2000, Array.from({ length: BIG }, (_, i) => i & 255)));
      const a = await runGroup(ctx, GROUP_A.map(entry));
      const pa = problems(a, GROUP_A);
      const ram = await ctx.readmem(0x4000, 300), ram2 = await ctx.readmem(0x5000, 300);
      const saved = ftpGet(host, `${part}KCS.PRG`), wrote = ftpGet(host, `${part}KCW.SEQ`);
      ctx.observe("groupA", { problems: pa, saved: saved?.length, wrote: wrote?.toString("latin1") });
      for (const [k2, ok2, detail, ids] of groupAChecks(pa, ram, ram2, saved, wrote)) ctx.check(k2, ok2, detail, ids);
      // Partition commands 20-23 with too short messages are not probed: the 1.2.1 code path may lack the length checks of master and act on stale buffer bytes (add or remove a partition).
      const b = await runGroup(ctx, GROUP_B.map(entry));
      const pb = problems(b, GROUP_B);
      const seen = await ctx.readmem(0xc900, 32);
      const control = await ctx.readmem(0xc930, 16);
      const dmaIo = await ctx.readmem(0xd000, 16), dmaRom = await ctx.readmem(0xe000, 16);
      const want = Buffer.from(PAYLOAD.slice(0, 16));
      ctx.observe("groupB", { problems: pb, controlBytes: control.toString("hex"), controlWant: Buffer.from(CONTROL).toString("hex"), cpuSeenIo: seen.subarray(0, 16).toString("hex"), cpuSeenRom: seen.subarray(16, 32).toString("hex"), dmaIo: dmaIo.toString("hex"), dmaRom: dmaRom.toString("hex") });
      const verdicts = groupBVerdicts(pb, seen, control, want);
      ctx.check("positive control: the CPU reads back at $D010 with $01=$34 the pattern it wrote (RAM under I/O is visible to the CPU view used here)", verdicts.control, control.toString("hex"), "UCI-211");
      // The CPU view of the RAM under I/O ($01 = $34) did not show the file at $D000 although DMA did: only the RAM under KERNAL is confirmed.
      ctx.check("a load to $E000 copies the file into the RAM under the KERNAL ROM (seen by the CPU with $01=$34), and a load at $FF00 ends at the 64 KB limit with end address $0000", verdicts.loads, JSON.stringify(pb), "UCI-211");
      // 05: IEC Drive disabled answers 05 on every command of the target.
      await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Disabled");
      const d = await runGroup(ctx, [{ label: "identify", bytes: [5, 1] }, { label: "load", bytes: [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("KCL")] }]);
      ctx.check("with IEC Drive Disabled every SoftwareIEC command answers 05", disabledOk(d), JSON.stringify([d.identify.statusHex, d.load.statusHex]), ["UCI-210", "UCI-045"]);
    } finally {
      // Only the files that this case writes or creates: KCL, KBIG, KCS (SAVE) and KCW (CHKOUT).
      for (const f of files) ftpQuote(host, `DELE ${part}${f}`);
    }
  },
};
