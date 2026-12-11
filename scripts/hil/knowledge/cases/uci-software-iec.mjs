// UCI SoftwareIEC target (data/ultimate/uci.md "Target 5": LOAD_SU, LOAD_EX, SAVE, CLOSE, CHKOUT, partition commands,
// binary status codes, the flat RAM view, the 64 KB limit) and the halted machine during a copy (UCI-057, with U64_SAVEMEM).
// Files live in the first partition of the IEC drive (REST /v1/drives, normally /Temp/); the case removes them.
import fs from "node:fs";
import path from "node:path";
import { HOSTS } from "../device.mjs";
import { ascii, commandBytes } from "../uci-asm.mjs";
import { ftp, ftpGet, ftpQuote } from "../ftp.mjs";
import { DRAIN_ROUTINE, SAMPLE, SEND_TABLE, TIMERS_ON, WAIT_IDLE, WAIT_NOT_BUSY, elapsed, labProgram, runGroup, runLab, mismatch } from "../uci-lab.mjs";

const nm = (s) => [...ascii(s), 0];
export const PAYLOAD = Array.from({ length: 300 }, (_, i) => (i * 11 + 5) & 255);
export const BIG = 40000;
const prg = (addr, data) => Buffer.from([addr & 255, addr >> 8, ...data]);

export const GROUP_A = [
  ["su.header", [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("kcl.prg")], { resp: "\0@", statusHex: "00" }],
  ["ex.load", [5, 0x11, 1, 0], { statusHex: "002c41" }],
  ["su.addr", [5, 0x10, 0, 0, 0, 0x50, 0, 0, ...nm("kcl.prg")], { resp: "\0@", statusHex: "00" }],
  ["ex.addr", [5, 0x11, 0, 0], { statusHex: "002c51" }],
  ["su.missing", [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("nofile.prg")], { statusHex: "01" }],
  ["su.verify_bad", [5, 0x10, 0, 1, 0, 0x60, 0, 0, ...nm("kcl.prg")], { statusHex: "00" }],
  ["ex.verify_bad", [5, 0x11, 0, 1], { statusHex: "80" }],
  ["su.verify_ok", [5, 0x10, 1, 1, 0, 0, 0, 0, ...nm("kcl.prg")], { statusHex: "00" }],
  ["ex.verify_ok", [5, 0x11, 1, 1], { statusHex: "00" }],
  ["save", [5, 0x12, 0, 1, 0, 0x40, 0x2c, 0x41, ...nm("kcs.prg")], { statusHex: "00" }],
  ["save.err", [5, 0x12, 0, 1, 0, 0x40, 0x2c, 0x41, ...nm("nodir/kcs.prg")], { statusHex: "02" }],
  ["open.w", [5, 0x16, 0xf2, 0, ...ascii("kcw.seq,s,w")], { status: "00,OK" }],
  ["chkout", [5, 0x16, 2, 0, ...ascii("HELLO")], { status: "00,OK" }],
  ["chkout.close", [5, 0x16, 0xe2, 0], { status: "00,OK" }],
  ["close", [5, 0x14, 2, 0], { status: "00,OK" }],
  ["part.add", [5, 0x20], { statusHex: "06" }],
  ["part.del", [5, 0x21], { statusHex: "06" }],
  ["part.fat", [5, 0x22], { statusHex: "06" }],
  ["part.iec", [5, 0x23], { statusHex: "06" }],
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
export const GROUP_B = [
  ["su.io", [5, 0x10, 0, 0, 0, 0xd0, 0, 0, ...nm("kcl.prg")], { statusHex: "00" }],
  { label: "ex.io", bytes: [5, 0x11, 0, 0], exp: { statusHex: "002cd1" }, after: SEE("$d000", 0xc900) },
  ["su.rom", [5, 0x10, 0, 0, 0, 0xe0, 0, 0, ...nm("kcl.prg")], { statusHex: "00" }],
  { label: "ex.rom", bytes: [5, 0x11, 0, 0], exp: { statusHex: "002ce1" }, after: SEE("$e000", 0xc910) },
  ["su.top", [5, 0x10, 0, 0, 0, 0xff, 0, 0, ...nm("kcl.prg")], { statusHex: "00" }],
  ["ex.top", [5, 0x11, 0, 0], { statusHex: "000000" }],
];
const entry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1], exp: e[2] } : e);

export function problems(slots, group) {
  const out = {};
  for (const e of group.map(entry)) { const bad = mismatch(slots[e.label], e.exp); if (bad.length) out[e.label] = bad; }
  return out;
}

/** Program H: elapsed cycles from the sample before PUSH_CMD to the sample after it, for IDENTIFY, LOAD_EX and U64_SAVEMEM. Samples at $C800 + 16 i. */
export function haltProgram({ save }) {
  const measure = (i, label, len) => `${WAIT_IDLE(`hi${i}`)}
${SEND_TABLE(`hs${i}`, label, len)}${SAMPLE(`$${(0xc800 + 16 * i).toString(16)}`)} lda #1
 sta $df1c
${SAMPLE(`$${(0xc804 + 16 * i).toString(16)}`)}${WAIT_NOT_BUSY(`hb${i}`)}
 jsr drain
 lda #$02
 sta $df1c
${WAIT_IDLE(`hf${i}`)}`;
  const body = `${TIMERS_ON}
${measure(0, "ident", 2)}
${SEND_TABLE("su", "lsu", 14)} lda #1
 sta $df1c
${WAIT_NOT_BUSY("sb")}
 jsr drain
 lda #$02
 sta $df1c
${WAIT_IDLE("sf")}
${measure(1, "lex", 4)}
${save ? measure(2, "sav", 22) : ""}`;
  const data = `${DRAIN_ROUTINE}ident:\n${commandBytes([5, 1])}\nlsu:\n${commandBytes([5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("kbig.prg")])}\nlex:\n${commandBytes([5, 0x11, 1, 0])}\nsav:\n${commandBytes([4, 0x0f, ...nm("/Temp/_kc-scratch/kcsave.bin")])}\n`;
  return labProgram({ body, data });
}

export function evaluateHalt(m, save) {
  const smp = (i, k) => m.subarray(16 * i + 4 * k, 16 * i + 4 * k + 4);
  const span = (i) => elapsed(smp(i, 0), smp(i, 1));
  const control = span(0);
  const c = [];
  const rows = [["LOAD_EX", span(1)], ...(save ? [["U64_SAVEMEM", span(2)]] : [])];
  // The control (IDENTIFY) shows the cost of the same instructions on a CPU that keeps running; a halted CPU resumes only
  // when the command is done, so its span is a multiple of the control.
  c.push([`the CPU does not run during ${rows.map(([n]) => n).join(" and ")}: the span from before PUSH_CMD to the first instruction after it is at least 10 times that of IDENTIFY`, rows.every(([, s]) => s >= 10 * control), JSON.stringify({ control, spans: Object.fromEntries(rows) }), "UCI-057"]);
  return { checks: c, observed: { control, spans: Object.fromEntries(rows) } };
}

export default {
  assertions: ["A:UCI-057", "A:UCI-201", "A:UCI-202", "A:UCI-203", "A:UCI-205", "A:UCI-207", "A:UCI-208", "A:UCI-210", "A:UCI-211"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI SoftwareIEC: LOAD_SU and LOAD_EX (addresses, verify), SAVE, CHKOUT and CLOSE, partition command parameters, binary status codes, flat RAM view, 64 KB limit, halted CPU during a load and U64_SAVEMEM",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const found = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    if (found !== "Enabled") await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const drives = (await ctx.rest("GET", "/v1/drives")).json.drives.map((d) => Object.entries(d)[0]);
    const part = drives.find(([k]) => k === "IEC Drive")?.[1].partitions?.[0]?.path ?? "/Temp/";
    ctx.observe("partition", { path: part, iecDriveFound: found });
    const files = ["kcl.prg", "kcbig.prg", "kbig.prg", "kcs.prg", "kcw.seq", "kcsave.bin"];
    const put = (name, bytes) => {
      const local = path.join(ctx.workDir, `si-${name}`);
      fs.writeFileSync(local, bytes);
      ftp(host, ["-T", local, `ftp://${host}${part}${name}`]);
      fs.rmSync(local, { force: true });
    };
    const save = ctx.target !== "u2";
    try {
      put("kcl.prg", prg(0x4000, PAYLOAD));
      put("kbig.prg", prg(0x2000, Array.from({ length: BIG }, (_, i) => i & 255)));
      const a = await runGroup(ctx, GROUP_A.map(entry));
      const pa = problems(a, GROUP_A);
      const ram = await ctx.readmem(0x4000, 300), ram2 = await ctx.readmem(0x5000, 300), ram3 = await ctx.readmem(0x6000, 16);
      const saved = ftpGet(host, `${part}kcs.prg`), wrote = ftpGet(host, `${part}kcw.seq`);
      ctx.observe("groupA", { problems: pa, saved: saved?.length, wrote: wrote?.toString("latin1") });
      const ok = (labels) => labels.every((l) => !pa[l]);
      ctx.check("LOAD_SU answers the file's load address, LOAD_EX copies to it and answers 00 and the end address; with sec 0 the address of the command is used", ok(["su.header", "ex.load", "su.addr", "ex.addr"]) && Buffer.from(PAYLOAD).equals(ram) && Buffer.from(PAYLOAD).equals(ram2), JSON.stringify(pa), ["UCI-201", "UCI-202"]);
      ctx.check("LOAD_EX with verify compares the RAM with the file: 00 when equal, 80 when different; a missing file answers 01 and RAM stays", ok(["su.verify_bad", "ex.verify_bad", "su.verify_ok", "ex.verify_ok", "su.missing"]) && ram3.every((b) => b === 0), JSON.stringify(pa), ["UCI-210", "UCI-202"]);
      ctx.check("SAVE writes the PRG file (start address, then the bytes); a name in a missing folder answers 02", ok(["save", "save.err"]) && saved && Buffer.from(saved).equals(prg(0x4000, PAYLOAD)), JSON.stringify({ pa: pa.save, err: pa["save.err"], saved: saved?.length }), ["UCI-203", "UCI-210"]);
      ctx.check("CHKOUT with $Fx opens a file, with a channel number sends data, with $Ex closes it; CLOSE answers 00,OK", ok(["open.w", "chkout", "chkout.close", "close"]) && wrote?.toString("latin1") === "HELLO", JSON.stringify({ pa, wrote: wrote?.toString("latin1") }), ["UCI-207", "UCI-205"]);
      ctx.check("the partition commands 20-23 exist and check their parameters (06 for a message that is too short); an unknown command answers 04", ok(["part.add", "part.del", "part.fat", "part.iec", "unknown"]), JSON.stringify(pa), ["UCI-208", "UCI-210"]);
      const b = await runGroup(ctx, GROUP_B.map(entry));
      const pb = problems(b, GROUP_B);
      const seen = await ctx.readmem(0xc900, 32);
      ctx.observe("groupB", { problems: pb, seenIo: seen.subarray(0, 16).toString("hex"), seenRom: seen.subarray(16, 32).toString("hex") });
      ctx.check("a load to $D000 and to $E000 writes the RAM below I/O and ROM; a load at $FF00 stops at the end of the 64 KB (end address $0000)", !pb["ex.io"] && !pb["ex.rom"] && !pb["ex.top"] && seen.subarray(0, 16).equals(Buffer.from(PAYLOAD.slice(0, 16))) && seen.subarray(16, 32).equals(Buffer.from(PAYLOAD.slice(0, 16))), JSON.stringify(pb), "UCI-211");
      if (ctx.target !== "u2") ftpQuote(host, "MKD /Temp/_kc-scratch");
      const h = await runLab(ctx, haltProgram({ save }), { length: 64, timeoutMs: 120000, artifact: "halt.bin" });
      const ev = evaluateHalt(h, save);
      ctx.observe("halt", ev.observed);
      for (const [k, okk, detail, ids] of ev.checks) ctx.check(k, okk, detail, ids);
      // 05: IEC Drive disabled answers 05 on every command of the target.
      await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Disabled");
      const d = await runGroup(ctx, [{ label: "identify", bytes: [5, 1] }, { label: "load", bytes: [5, 0x10, 1, 0, 0, 0, 0, 0, ...nm("kcl.prg")] }]);
      ctx.check("with IEC Drive Disabled every SoftwareIEC command answers 05", d.identify.statusHex === "05" && d.load.statusHex === "05", JSON.stringify([d.identify.statusHex, d.load.statusHex]), "UCI-210");
    } finally {
      for (const f of files) ftpQuote(host, `DELE ${part}${f}`);
      if (save) { ftpQuote(host, "DELE /Temp/_kc-scratch/kcsave.bin"); ftpQuote(host, "RMD /Temp/_kc-scratch"); }
    }
  },
};
