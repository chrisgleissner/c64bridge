// Detecting an Ultimate and its model from a program (data/ultimate/hardware.md "Detecting an Ultimate and its model",
// I/O area table; uci.md GET_HWINFO). With Command Interface enabled the program reads $DF1D, $D031, $02A6, the
// highest raster line, $DF0B-$DF17 (REU registers beyond the standard set), and on hardware sends GET_HWINFO sub 0,
// 1 and 2. The REST /v1/info fields are recorded alongside. On the u2 target the U2 sits in a C64U's cartridge port
// (run.mjs sets the C64U's Cartridge Preference to External), so a precondition checks that GET_HWINFO is answered by the
// U2 and not by the C64U's own command interface; the C64-side observations ($D031, $02A6, raster lines) are the C64U's.
import { productTarget } from "../../../knowledge.mjs";
import { BASIC_STUB } from "../device.mjs";
import { parseSlot, uciProgram } from "../uci-asm.mjs";

// Highest raster line: wait for a line >= 256 ($D011 bit 7), track the maximum of $D012 until bit 7 clears.
const pre = ` lda $df1d
 sta $c900
 lda $d031
 sta $c901
 lda $02a6
 sta $c902
 ldx #0
rx: lda $df0b,x
 sta $c910,x
 inx
 cpx #13
 bne rx
 lda #0
 sta $c903
w0: lda $d011
 bpl w0
w1: lda $d012
 cmp $c903
 bcc w1c
 sta $c903
w1c: lda $d011
 bmi w1
 lda #1
 sta $c904
`;

export default {
  // ULT-064 ($D031 not $FF = turbo registers enabled) is only observed here (d031), not checked; turbo-registers checks it.
  assertions: ["A:ULT-063", "A:ULT-065", "A:ULT-066", "A:UCI-170", "A:ULT-008"],
  targets: ["u64", "c64u", "vice", "u2"],
  description: "Program-side detection: $DF1D, $D031, $02A6, highest raster line, $DF0B-$DF17, UCI GET_HWINFO sub 0/1/2, and /v1/info fields",
  timeoutMs: 120000,
  async run(ctx) {
    if (ctx.hw) await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const cmds = ctx.hw ? [[0x04, 0x28, 0x00], [0x04, 0x28, 0x01], [0x04, 0x28, 0x02]] : [];
    await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB, pre }));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
    const sp = await ctx.readmem(0xc900, 0x20);
    const h = (v) => `$${v.toString(16).padStart(2, "0")}`;
    const hi = (sp[4] ? 256 : 0) + sp[3];
    const obs = {
      df1d: h(sp[0]), d031: h(sp[1]), pal02a6: sp[2], highestRasterLine: `$${hi.toString(16)} (${hi + 1} lines)`,
      df0b_df17: Buffer.from(sp.subarray(0x10, 0x1d)).toString("hex"),
    };
    if (ctx.hw) {
      const mem = await ctx.readmem(0xc000, cmds.length * 128);
      const s = [0, 1, 2].map((k) => parseSlot(mem.subarray(k * 128, k * 128 + 128)));
      obs.hwinfo0 = { resp: s[0].resp, status: s[0].status };
      obs.hwinfo1 = { respHex: s[1].respHex, respCount: s[1].respCount, status: s[1].status };
      obs.hwinfo2 = { respHex: s[2].respHex, status: s[2].status, timeout: s[2].timeout, stateAtEnd: s[2].end };
    }
    // Field names only for the per-unit fields (unique_id, MAC addresses, hostname) so the ledger carries no unit identity.
    obs.infoFields = Object.keys(ctx.info ?? {});
    obs.info = Object.fromEntries(Object.entries(ctx.info ?? {}).filter(([k]) => !["unique_id", "ethernet_mac", "wifi_mac", "hostname"].includes(k)));
    ctx.observe("detection", obs);
    ctx.expect("detection", "UCI on: $DF1D & $7F = $49; GET_HWINFO 0 = product string, 1 = SID list (count, 5 bytes each), 2 = status 81; PAL 312 lines (highest $137); $DF0B-$DF17 read $FF");
    if (ctx.target === "u2") ctx.check("GET_HWINFO 0 is answered by the U2", productTarget(obs.hwinfo0.resp) === "u2", `${obs.hwinfo0.resp} (/v1/info ${ctx.info?.product})`);
    if (!ctx.hw) ctx.notApplicable(["ULT-008"], "no Ultimate");
    if (ctx.hw) {
      ctx.check("$DF1D & $7F = $49", (sp[0] & 0x7f) === 0x49, obs.df1d, "ULT-063");
      ctx.check("GET_HWINFO 0 product", obs.hwinfo0.resp.toLowerCase().includes("ultimate"), obs.hwinfo0.resp, ["ULT-065", "UCI-170"]);
      ctx.check("GET_HWINFO 2 = 81", obs.hwinfo2.status.startsWith("81"), obs.hwinfo2.status, "UCI-170");
      ctx.check("GET_HWINFO 1 length", obs.hwinfo1.respCount === 1 + 5 * parseInt(obs.hwinfo1.respHex.slice(0, 2), 16), `${obs.hwinfo1.respCount} bytes, ${obs.hwinfo1.respHex}`, "UCI-170");
      // ULT-008: the product string of the C64 Ultimate, from the UCI and from /v1/info; the U64-family strings come from the source.
      if (ctx.target === "c64u") ctx.check("product string is C64 Ultimate over UCI and REST", obs.hwinfo0.resp.includes("C64 Ultimate") && ctx.info?.product === "C64 Ultimate", `${obs.hwinfo0.resp} / ${ctx.info?.product}`, "ULT-008");
      else ctx.notApplicable(["ULT-008"], "the U64-family strings are from the public source; the row is measured on the C64 Ultimate");
      // ULT-066: the /v1/info fields every Ultimate returns (unique_id and the MAC fields are conditional), and core_version on
      // the U64 family, which includes the C64U; the U2 family is not stated to have core_version, so it is not required there.
      const need = ["product", "firmware_version", "git_commit_hash", "fpga_version", "hostname", ...(ctx.target === "u2" ? [] : ["core_version"])];
      ctx.check("GET /v1/info fields", need.every((k) => obs.infoFields.includes(k)), `missing ${need.filter((k) => !obs.infoFields.includes(k)).join(", ") || "none"}`, "ULT-066");
    }
  },
};
