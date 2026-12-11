// UCI detection with `Command Interface` = Disabled (data/ultimate/uci.md "Detection"; hardware.md "Detecting an
// Ultimate and its model"; pilot audit P14 and P4): histogram of 4096 reads of $DF1D, $DF1B and $DF1C, then the
// $D038/$D036 unlock sequence from a PRG and $DF1D afterwards. On VICE the same program shows what an emulator
// without UCI returns. Also records the /v1/info product strings.
import { BASIC_STUB } from "../device.mjs";

const HIST = (base) => ` lda #16
 sta $fd
 ldy #0
h${base}: ldx $df1d
 inc $${base}00,x
 bne n${base}
 inc $${(Number(`0x${base}`) + 1).toString(16)}00,x
n${base}: dey
 bne h${base}
 dec $fd
 bne h${base}`;

// The PRG unlock sequence of UCI-067. On the u2 target the C64 is the core of the C64U that holds the U2, so these
// writes unlock the C64U's own command interface although its Cartridge Preference is External: from then on the C64U
// answers at $DF1C-$DF1F next to the U2 (GET_HWINFO 0 "C64 Ultimate"; DOS paths, sockets and HTTP slots of the C64U)
// until the rig is left, also across a REST machine:reset of the U2 (2026-12-04). The case therefore does not write
// it on u2, where UCI-067 is not applicable.
const UNLOCK = ` lda #$ab
 sta $d038
 lda #$cd
 sta $d036
`;
const program = (unlock) => `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c7ff
 tax
clr: sta $c000,x
 sta $c100,x
 sta $c300,x
 sta $c400,x
 inx
 bne clr
 lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 lda #$11
 sta $dd0e
w1s: lda $dd06
 cmp #$f0
 bcs w1s
 lda $df1b
 sta $c200
 lda $df1c
 sta $c201
 lda $df1e
 sta $c202
 lda $df1f
 sta $c203
 ldx #0
smp: lda $df1b
 sta $c500,x
 lda $df1c
 sta $c600,x
 inx
 bne smp
${HIST("c0")}
${unlock ? UNLOCK : ""} ldx #0
 ldy #0
ul: dex
 bne ul
 dey
 bne ul
 lda $df1d
 sta $c210
 ldx #0
 ldy #0
ul2: dex
 bne ul2
 dey
 bne ul2
 lda $df1d
 sta $c211
${HIST("c3")}
 lda #$a5
 sta $c7ff
hang: jmp hang
`;

const histogram = (buf) => {
  const out = {};
  for (let v = 0; v < 256; v++) { const n = buf[v] + 256 * buf[256 + v]; if (n) out[`$${v.toString(16).toUpperCase().padStart(2, "0")}`] = n; }
  return out;
};

export default {
  // UCI-065 (cartridge software can unlock UCI) is not listed: this case runs the unlock from a PRG, which is UCI-067.
  assertions: ["A:UCI-009", "A:UCI-062", "A:UCI-063", "A:UCI-063b", "A:UCI-067"],
  // u2: UCI-063b and UCI-067 name other targets; the U2 check is UCI-062/UCI-063 with the U2's interface off.
  targets: ["u64", "c64u", "vice", "u2"],
  description: "$DF1D, $DF1B, $DF1C with Command Interface Disabled (4096-read histogram of $DF1D), and $DF1D after the $D038/$D036 unlock sequence written by a PRG",
  timeoutMs: 60000,
  async run(ctx) {
    if (ctx.hw) {
      const info = (await ctx.rest("GET", "/v1/info")).json;
      ctx.observe("info", { product: info.product, firmware: info.firmware_version, core: info.core_version, fpga: info.fpga_version });
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Disabled");
    }
    const unlock = ctx.target !== "u2";
    await ctx.runPrg(program(unlock));
    await ctx.waitByte(0xc7ff, (b) => b === 0xa5, { firstDelayMs: 3000, timeoutMs: 40000 });
    const m = await ctx.readmem(0xc000, 0x700);
    ctx.artifact("uci-off.bin", m);
    const before = histogram(m.subarray(0, 0x200)), after = histogram(m.subarray(0x300, 0x500));
    const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
    ctx.observe("df1dHistogram4096", before);
    ctx.observe("registersUciOff", { df1b: h(m[0x200]), df1c: h(m[0x201]), df1e: h(m[0x202]), df1f: h(m[0x203]) });
    if (unlock) ctx.observe("afterUnlock", { df1dAfter0_3s: h(m[0x210]), df1dAfter0_6s: h(m[0x211]), histogram: after });
    else ctx.observe("afterUnlock", "not run on u2: the unlock writes would unlock the command interface of the C64U that holds the U2");
    const settingAfter = ctx.hw ? await ctx.configGet("C64 and Cartridge Settings", "Command Interface") : undefined;
    if (ctx.hw) ctx.observe("commandInterfaceAfterUnlock", settingAfter);
    ctx.expect("df1dHistogram4096", "no $C9 or $49 (UCI-063: open bus when off)");
    ctx.check("UCI off: no identification", !before.$C9 && !before.$49, JSON.stringify(before), ctx.target === "u2" ? ["UCI-062", "UCI-063", "UCI-009"] : ctx.hw ? ["UCI-062", "UCI-063", "UCI-063b", "UCI-009"] : ["UCI-063b"]);
    // UCI-063b: $DF1B and $DF1C are not driven while the interface is off, so 256 reads of each return more than one
    // value (C64U 1.2.1: bus values such as $11, $44, $55; VICE 3.10: $00 and $FF). Not checked on the U64.
    const values = (buf) => [...new Set(buf)].sort((a, b) => a - b).map(h);
    const df1b = values(m.subarray(0x500, 0x600)), df1c = values(m.subarray(0x600, 0x700));
    ctx.observe("df1bDf1cValues256", { df1b, df1c });
    if (ctx.target === "c64u" || ctx.target === "vice") ctx.check("UCI off: 256 reads each of $DF1B and $DF1C are not one constant value", df1b.length > 1 && df1c.length > 1, `$DF1B ${df1b.join(" ")}; $DF1C ${df1c.join(" ")}`, "UCI-063b");
    ctx.expect("afterUnlock", "UCI-067: the PRG unlock enables UCI on the C64U 1.2.1 and has no effect on U64 ea0ec543");
    const unlocked = Object.keys(after).every((k) => k === "$C9" || k === "$49") && (after.$C9 ?? 0) + (after.$49 ?? 0) === 4096;
    if (ctx.target === "c64u") {
      ctx.check("C64U: the PRG unlock makes $DF1D read $C9", unlocked && m[0x210] === 0xc9, `${h(m[0x210])} ${JSON.stringify(after)}`, "UCI-067");
      ctx.check("C64U: the Command Interface setting still reads Disabled after the unlock", settingAfter === "Disabled", JSON.stringify(settingAfter), "UCI-067");
    }
    else if (ctx.target === "u64") ctx.check("U64: the PRG unlock has no effect", !after.$C9 && !after.$49, JSON.stringify(after), "UCI-067");
    else if (ctx.target === "u2") ctx.notApplicable(["UCI-063b", "UCI-067"], "stated for the C64U, the U64 and VICE; the U2 reads are recorded (df1bDf1cValues256); the unlock is not written on u2, because it would unlock the C64U's own command interface");
    else ctx.notApplicable(["UCI-009", "UCI-062", "UCI-063", "UCI-067"], "Ultimate command interface; VICE has none (the VICE reads are recorded)");
  },
};
