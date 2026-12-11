// Control LOAD_REU `04 08` and SAVE_REU `04 09` (data/ultimate/uci.md Target 4, reu.md) and U64_SAVEMEM `04 0F`:
// the preload file, offset and size come from the configuration, not from the command. A 32-byte file on /Temp is loaded
// at offset 0 and read back by C64 DMA; an offset past REU Size moves 0 bytes for LOAD and answers -3 / 86 for SAVE;
// a missing image answers 85, a disabled REU 84. SAVE_REU is not run with data: it would write the whole REU back.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ftpGet, ftpQuote } from "../ftp.mjs";
import { ascii } from "../uci-asm.mjs";
import { mismatch, runGroup } from "../uci-lab.mjs";

const IMAGE = "/Temp/kcreu.bin";
const MEM = "/Temp/kcmem.bin";
const DATA = Array.from({ length: 32 }, (_, i) => (i * 9 + 4) & 255);
const nm = (s) => [...ascii(s), 0];
const CAT = "C64 and Cartridge Settings";

const fetch = (len) => ` lda #0
 sta $df02
 lda #$c9
 sta $df03
 lda #0
 sta $df04
 sta $df05
 sta $df06
 lda #${len}
 sta $df07
 lda #0
 sta $df08
 sta $df0a
 lda #$91
 sta $df01
`;

/** Reply = 4-byte little-endian count (signed), then the log text. */
export const count = (resp) => Buffer.from(resp, "latin1").readInt32LE(0);

export function judgeLoad(slot, want) {
  const bad = mismatch(slot, { status: want.status });
  if (slot.respCount < 4) bad.push(`reply of ${slot.respCount} bytes`);
  else if (count(slot.resp) !== want.count) bad.push(`count ${count(slot.resp)}, expected ${want.count}`);
  return bad;
}

const cnt = (slot) => (slot.respCount >= 4 ? count(slot.resp) : null);
/** Offset past REU Size: LOAD_REU moves 0 bytes with 00,OK; SAVE_REU answers count -3 and 86. */
export const pastOk = (load, save) => judgeLoad(load, { status: "00,OK", count: 0 }).length === 0 && save.status.startsWith("86") && cnt(save) === -3;
/** A missing preload image: status 85, count -1. */
export const missingOk = (load) => load.status.startsWith("85") && cnt(load) === -1;
/** REU disabled: status 84, count -2. */
export const disabledOk = (load) => load.status.startsWith("84") && cnt(load) === -2;
/** A LOAD_REU command shorter than 5 bytes: status 81. */
export const shortOk = (status) => status.startsWith("81");
/** U64_SAVEMEM: 00,OK, a 65536-byte file whose bytes $801.. equal the running program's, and 87,DISK ERR for a path that cannot be written. */
export const savememOk = (save, bad, file, prog) => save.status === "00,OK" && file?.length === 65536 && Buffer.from(file).subarray(0x801, 0x80b).equals(prog) && bad.status.startsWith("87,DISK ERR");

export default {
  assertions: ["A:UCI-168", "A:UCI-169", "A:UCI-076"],
  targets: ["u64", "c64u", "u2"],
  description: "Control LOAD_REU and SAVE_REU from the preload settings (data, offset past the size, missing image, disabled REU) and U64_SAVEMEM",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CAT, "Command Interface", "Enabled");
    await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
    await ctx.configSet(CAT, "REU Size", "512 KB");
    await ctx.configSet(CAT, "REU Preload Image", IMAGE);
    await ctx.configSet(CAT, "REU Preload Offset", "0 KB");
    await ctx.configSet(CAT, "REU Preload", "Disabled");
    const out = {};
    try {
      const make = await runGroup(ctx, [{ label: "create", bytes: [1, 2, 6, ...nm(IMAGE)] }, { label: "write", bytes: [1, 5, 0, 0, ...DATA] }, { label: "close", bytes: [1, 3] }]);
      ctx.check("the preload image was written", make.write.status === "00,OK" && make.close.status === "00,OK", JSON.stringify([make.write.status, make.close.status]));
      const l1 = await runGroup(ctx, [{ label: "load", bytes: [4, 8, 0, 0, 0], after: fetch(32) }]);
      const dma = await ctx.readmem(0xc900, 32);
      out.load = { status: l1.load.status, count: l1.load.respCount >= 4 ? count(l1.load.resp) : null, log: l1.load.resp.slice(4, 60) };
      ctx.check("LOAD_REU `04 08` loads the image named in REU Preload Image into the REU at the preload offset: 00,OK, count 32, and C64 DMA reads the 32 bytes back from REU offset 0", judgeLoad(l1.load, { status: "00,OK", count: 32 }).length === 0 && Buffer.from(DATA).equals(dma), JSON.stringify({ ...out.load, dma: dma.toString("hex") }), "UCI-168");
      await ctx.configSet(CAT, "REU Preload Offset", "1 MB");
      const l3 = await runGroup(ctx, [{ label: "load", bytes: [4, 8, 0, 0, 0] }, { label: "save", bytes: [4, 9, 0, 0, 0] }]);
      out.past = { load: [l3.load.status, count(l3.load.resp)], save: [l3.save.status, count(l3.save.resp)] };
      ctx.check("an offset past REU Size: LOAD_REU moves 0 bytes with status 00,OK; SAVE_REU answers count -3 and status 86", pastOk(l3.load, l3.save), JSON.stringify(out.past), ["UCI-168", "UCI-076"]);
      await ctx.configSet(CAT, "REU Preload Offset", "0 KB");
      await ctx.configSet(CAT, "REU Preload Image", "/Temp/kcmissing.bin");
      const l4 = await runGroup(ctx, [{ label: "load", bytes: [4, 8, 0, 0, 0] }]);
      out.missing = [l4.load.status, l4.load.respCount >= 4 ? count(l4.load.resp) : null];
      ctx.check("a missing preload image answers status 85 with count -1", missingOk(l4.load), JSON.stringify(out.missing), ["UCI-168", "UCI-076"]);
      await ctx.configSet(CAT, "REU Preload Image", IMAGE);
      await ctx.configSet(CAT, "RAM Expansion Unit", "Disabled");
      const l5 = await runGroup(ctx, [{ label: "load", bytes: [4, 8, 0, 0, 0] }]);
      out.disabled = [l5.load.status, l5.load.respCount >= 4 ? count(l5.load.resp) : null];
      ctx.check("with the REU disabled LOAD_REU answers status 84 with count -2", disabledOk(l5.load), JSON.stringify(out.disabled), ["UCI-168", "UCI-076"]);
      await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
      if (ctx.target !== "c64u") {
        const short = await runGroup(ctx, [{ label: "short", bytes: [4, 8, 0] }]);
        out.short = short.short.status;
        ctx.check("a LOAD_REU command shorter than 5 bytes answers 81", shortOk(short.short.status), short.short.status, "UCI-168");
      }
      if (ctx.target !== "u2") {
        const sv = await runGroup(ctx, [{ label: "save", bytes: [4, 0x0f, ...nm(MEM)] }, { label: "bad", bytes: [4, 0x0f, ...nm("/Nonexistent/x.bin")] }]);
        const file = ftpGet(host, MEM);
        const prog = await ctx.readmem(0x0801, 10);
        out.savemem = { status: sv.save.status, bad: sv.bad.status, size: file?.length };
        ctx.check("U64_SAVEMEM writes the 64 KB RAM to the named file (65536 bytes, holding the running BASIC stub) and answers 00,OK; a path that cannot be written answers 87,DISK ERR", savememOk(sv.save, sv.bad, file, prog), JSON.stringify(out.savemem), ["UCI-169", "UCI-076"]);
      } else ctx.notApplicable(["UCI-169"], "U64 family only");
    } finally {
      ftpQuote(host, `DELE ${IMAGE}`);
      ftpQuote(host, `DELE ${MEM}`);
    }
    ctx.observe("results", out);
  },
};
