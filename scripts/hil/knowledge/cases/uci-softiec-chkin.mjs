// SoftwareIEC CHKIN (data/ultimate/uci.md "Target 5", UCI-206): the reply holds the bytes read from the channel, 32 in the
// first block and 256 in each further block, with status bytes at the end. Sequential files of 31, 32, 33, 288, 289 and 600
// bytes are opened on channel 2 and read with one CHKIN exchange each (the exchange routine counts the blocks and the
// response bytes); a CHKIN on a channel without a file gives the status without data.
import fs from "node:fs";
import path from "node:path";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { ftp, ftpQuote } from "../ftp.mjs";

export const SIZES = [31, 32, 33, 288, 289, 600];
export const fileData = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 5 + 17) & 255));
/** Blocks a read of `n` bytes needs: 32 in the first, 256 in each further one. */
export const blocksFor = (n) => 1 + Math.ceil(Math.max(0, n - 32) / 256);

/** Every byte of each file is returned, in 1 + ceil((size - 32) / 256) blocks. */
export const judgeBlocks = (rows) => rows.every((r) => !r.timeout && r.respCount === r.size && r.blocks === blocksFor(r.size));
/** The first block has no status byte; each further block ends with one $00. */
export const judgeStatus = (rows) => rows.every((r) => r.statCount === r.blocks - 1 && r.statusHex === "00".repeat(r.blocks - 1));

export default {
  assertions: ["A:UCI-206"],
  targets: ["u64", "c64u", "u2"],
  description: "SoftwareIEC CHKIN: reply size per block (32, then 256) and the status bytes, for files of 31 to 600 bytes and for a channel without a file",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const found = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    if (found !== "Enabled") await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const drives = (await ctx.rest("GET", "/v1/drives")).json.drives.map((d) => Object.entries(d)[0]);
    const part = drives.find(([k]) => k === "IEC Drive")?.[1].partitions?.[0]?.path ?? "/Temp/";
    const names = SIZES.map((n) => `KCR${n}`);
    const cmds = [];
    for (const n of SIZES) cmds.push([5, 0x13, 2, 0, ...ascii(`KCR${n},S,R`)], [5, 0x15, 2, 0], [5, 0x14, 2, 0]);
    cmds.push([5, 0x15, 5, 0]);
    const put = (n) => { const local = path.join(ctx.workDir, `kc-r${n}`); fs.writeFileSync(local, fileData(n)); const r = ftp(host, ["-T", local, `ftp://${host}${part}KCR${n}.SEQ`], { allowFail: true }); fs.rmSync(local, { force: true }); return r !== null; };
    try {
      for (const n of SIZES) ctx.check(`upload KCR${n}.SEQ`, put(n), "FTP upload failed");
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 60000 });
      const mem = await ctx.readmem(0xc000, cmds.length * 128);
      const slot = (k) => parseSlot(mem.subarray(k * 128, k * 128 + 128));
      const rows = SIZES.map((n, i) => { const o = slot(3 * i), c = slot(3 * i + 1); return { size: n, openStatusCount: o.statCount, blocks: c.blocks, respCount: c.respCount, statusHex: c.statusHex, statCount: c.statCount, respHex: c.respHex.slice(0, 8), timeout: c.timeout }; });
      const none = slot(3 * SIZES.length);
      ctx.observe("chkin", { rows, noChannel: { respCount: none.respCount, respHex: none.respHex, statusHex: none.statusHex, blocks: none.blocks } });
      ctx.expect("chkin", "UCI-206: 32 bytes in the first block, then 256 per block; status byte $00 after each further block ($03 is the status of a continuation without CHKIN: source only)");
      ctx.check("CHKIN returns every byte of the file, in 1 + ceil((size - 32) / 256) blocks (32 in the first block, then 256 per block)", judgeBlocks(rows), JSON.stringify(rows), "UCI-206");
      ctx.check("the first block has no status bytes; every further block ends with one status byte $00", judgeStatus(rows), JSON.stringify(rows.map((r) => [r.size, r.blocks, r.statusHex])), "UCI-206");
    } finally {
      for (const n of SIZES) ftpQuote(host, `DELE ${part}KCR${n}.SEQ`);
      const left = names.filter((nm) => String(ftp(host, [`ftp://${host}${part}`, "--list-only"], { allowFail: true }) ?? "").includes(nm));
      ctx.check("cleanup", left.length === 0, `left on the device: ${left.join(", ")}`);
    }
  },
};
