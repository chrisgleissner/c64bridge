// DOS LOAD_REU with a REU smaller than 16 MB (data/ultimate/uci.md UCI-127 "The command addresses a 16 MB REU
// whatever REU Size says"; pilot audit P9). With REU Size 512 KB the C64 sees REU address $080000 as $000000. The
// program zeroes REU $000000, loads a 16-byte file (random bytes per run) to REU $080000 with LOAD_REU, and fetches
// REU $000000 by C64 DMA. A second program, run after REU Size is set to 16 MB, fetches $080000 and $000000.
// If the data appears at $000000 under 512 KB, LOAD_REU wraps like the C64's view; if it appears only at $080000
// with 16 MB, LOAD_REU wrote beyond the configured size.
import { randomBytes } from "node:crypto";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, makeScratch, removeScratch } from "../ftp.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";

// REU DMA between C64 `c64` and REU `reu` (24 bit), 16 bytes; cmd $90 stash, $91 fetch.
const dma = (cmd, c64, reu) => ` lda #${c64 & 255}
 sta $df02
 lda #${c64 >> 8}
 sta $df03
 lda #${reu & 255}
 sta $df04
 lda #${(reu >> 8) & 255}
 sta $df05
 lda #${reu >> 16}
 sta $df06
 lda #16
 sta $df07
 lda #0
 sta $df08
 sta $df0a
 lda #$${cmd.toString(16)}
 sta $df01`;

const fetchProgram = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
${dma(0x91, 0xc810, 0x080000)}
${dma(0x91, 0xc820, 0x000000)}
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

export default {
  // UCI-126 (address bits and truncation above 16 MB) is not exercised by this transfer, so it is not listed.
  assertions: ["A:UCI-127", "A:UCI-095"],
  // u2: the U2's REU and command interface in the C64U's cartridge port.
  targets: ["u64", "c64u", "u2"],
  description: "DOS LOAD_REU to $080000 with REU Size 512 KB: where the 16 bytes land (C64 view under 512 KB and 16 MB)",
  timeoutMs: 120000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const data = [...randomBytes(16)];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    await ctx.configSet("C64 and Cartridge Settings", "RAM Expansion Unit", "Enabled");
    await ctx.configSet("C64 and Cartridge Settings", "REU Size", "512 KB");
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    if (leftover?.length) ctx.observe("scratchLeftover", leftover);
    const file = [...ascii(`/Temp/${SCRATCH_DIR}/reu.bin`), 0];
    try {
      const cmds = [
        ["create", [0x01, 0x02, 0x06, ...file]], ["write 16", [0x01, 0x05, 0x00, 0x00, ...data]], ["close", [0x01, 0x03]],
        ["open read", [0x01, 0x02, 0x01, ...file]],
        ["LOAD_REU $080000 16", [0x01, 0x21, 0x00, 0x00, 0x08, 0x00, 0x10, 0x00, 0x00, 0x00]],
        ["close 2", [0x01, 0x03]], ["delete", [0x01, 0x09, ...file]],
      ];
      // pre: 16 zero bytes at $C800 stashed to REU $000000 (= $080000 under 512 KB). post: fetch $000000 to $C820.
      const pre = ` lda #0\n ldx #15\nz: sta $c800,x\n dex\n bpl z\n${dma(0x90, 0xc800, 0x000000)}`;
      const post = `${dma(0x91, 0xc920, 0x000000)}`;
      await ctx.runPrg(uciProgram(cmds.map((c) => c[1]), { stub: BASIC_STUB, pre, post }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const mem = await ctx.readmem(0xc000, cmds.length * 128);
      const replies = cmds.map(([label], k) => { const s = parseSlot(mem.subarray(k * 128, k * 128 + 128)); return `${label}: ${JSON.stringify(s.status)} ${s.resp.trim()}`; });
      const at0small = [...(await ctx.readmem(0xc920, 16))];
      await ctx.configSet("C64 and Cartridge Settings", "REU Size", "16 MB");
      await ctx.runPrg(fetchProgram);
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      const big = await ctx.readmem(0xc810, 32);
      const hx = (b) => Buffer.from(b).toString("hex");
      const res = { data: hx(data), reuSize512_at000000: hx(at0small), reuSize16M_at080000: hx(big.subarray(0, 16)), reuSize16M_at000000: hx(big.subarray(16, 32)) };
      ctx.observe("replies", replies);
      ctx.observe("reu", res);
      const verdict = res.reuSize512_at000000 === res.data ? "wraps to the configured size" : res.reuSize16M_at080000 === res.data ? "written at $080000 of a 16 MB REU (beyond the configured 512 KB)" : "data not found";
      ctx.observe("verdict", verdict);
      ctx.expect("reu", "UCI-127: LOAD_REU addresses a 16 MB REU whatever REU Size says");
      ctx.check("LOAD_REU status text", /\$000010 BYTES LOADED TO REU \$080000/.test(replies[4]), replies[4], "UCI-095");
      ctx.check("LOAD_REU to $080000 lands at $080000 of a 16 MB REU although REU Size is 512 KB", res.reuSize16M_at080000 === res.data && res.reuSize512_at000000 !== res.data, verdict, "UCI-127");
    } finally {
      const left = removeScratch(host, "/Temp", ["reu.bin"], leftover || []);
      ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
    }
  },
};
