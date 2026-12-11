// UCI basics (data/ultimate/uci.md "Registers", "Exchange", "Detection", "Status strings", identification rows of
// each target): $DF1D identification, $DF1B device number, status bits, IDENTIFY per target, unknown commands and
// targets, ERROR bit on PUSH_CMD while not idle, zero-length command, and the 895-byte command limit (ECHO).
// Pilot audit entries P5 (UCI-047) and P10 (UCI-133, UCI-172, UCI-073).
import { BASIC_STUB } from "../device.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";

const COMMANDS = [
  ["dos1.identify", [0x01, 0x01], { resp: "ULTIMATE-II DOS V1.2", status: "00,OK", ids: ["UCI-080", "UCI-005", "UCI-006", "UCI-045", "UCI-064", "UCI-068"] }],
  ["dos2.identify", [0x02, 0x01], { resp: "ULTIMATE-II DOS V1.2", status: "00,OK", ids: ["UCI-080", "UCI-006", "UCI-045", "UCI-064"] }],
  ["net.identify", [0x03, 0x01], { resp: "ULTIMATE-II NETWORK INTERFACE V1.0", status: "00,OK", ids: ["UCI-131", "UCI-006", "UCI-045", "UCI-064", "UCI-068"] }],
  ["control.identify", [0x04, 0x01], { resp: "CONTROL TARGET V1.1", status: "00,OK", ids: ["UCI-164", "UCI-006", "UCI-045", "UCI-064", "UCI-068"] }],
  ["softiec.identify", [0x05, 0x01], { resp: "SOFTWARE IEC TARGET V1.0", ids: ["UCI-200", "UCI-006", "UCI-045", "UCI-064"] }],
  ["http.identify", [0x06, 0x01], { resp: "ULTIMATE HTTP TARGET V1.0", status: "000 OK", ids: ["UCI-218", "UCI-006", "UCI-045", "UCI-064", "UCI-069"] }],
  ["target7.identify", [0x07, 0x01], { resp: "NO TARGET", ids: ["UCI-046", "UCI-064"] }],
  ["target7.cmd02", [0x07, 0x02], { status: "21,UNKNOWN COMMAND", ids: ["UCI-046"] }],
  ["dos.unknown", [0x01, 0x7e], { status: "21,UNKNOWN COMMAND", ids: ["UCI-073", "UCI-007"] }],
  ["net.unknown", [0x03, 0x7e], { status: "21,UNKNOWN COMMAND", ids: ["UCI-073", "UCI-007"] }],
  ["control.unknown", [0x04, 0x7e], { status: "21,UNKNOWN COMMAND", ids: ["UCI-073", "UCI-007"] }],
  ["softiec.unknown", [0x05, 0x7f], { statusHex: "04", ids: ["UCI-073"] }],
  ["http.unknown", [0x06, 0x7f], { status: "400 BAD COMMAND", ids: ["UCI-073"] }],
  ["net.set_interface", [0x03, 0x03, 0x00], { status: "21,UNKNOWN COMMAND", ids: ["UCI-133"] }],
  ["control.encode_track", [0x04, 0x12], { status: "21,UNKNOWN COMMAND", ids: ["UCI-172"] }],
  ["dos.echo900", [0x01, 0xf0, ...ascii("A".repeat(898))], { respCount: 895, ids: ["UCI-047"] }],
  ["zero-length", [], { state: 0x20, respCount: 0, ids: ["UCI-042"] }],
];

// Specials at $C800: $DF1D, $DF1B, $DF1C at start; ERROR test; recovery; final $DF1D.
const RECOVER = (tag) => ` ldy #0
${tag}w: lda $df1c
 and #$30
 cmp #$10
 bne ${tag}r
 dey
 bne ${tag}w
${tag}r: ldy #0
${tag}l: lda $df1c
 and #$30
 cmp #$20
 bcc ${tag}d
 lda #$02
 sta $df1c
 dey
 bne ${tag}l
${tag}d: lda #$04
 sta $df1c
 lda #$08
 sta $df1c`;

// UCI-054d: poll $DF1C bit 2 (ABORT_P) until it clears, for at most 50 frames (counted on raster line 0, so about 1 s
// on PAL at any CPU speed); $C90C gets the frames left (0 = deadline passed), $C90D the $DF1C read that ended the wait.
export const ABORT_DEADLINE_FRAMES = 50;
const ABORT_WAIT = ` ldx #${ABORT_DEADLINE_FRAMES}
ab1: lda $df1c
 and #$04
 beq abd
 lda $d012
 bne ab1
 lda $d011
 bmi ab1
ab2: lda $d012
 beq ab2
 dex
 bne ab1
abd: stx $c90c
 lda $df1c
 sta $c90d`;

// Specials at $C900: $DF1D, $DF1B, $DF1C read at once after the run_prg start ($C908-$C90A), the same after a
// 1 s wait ($C900-$C902), $DF1C after the start-up recovery ($C90B), ERROR test, recovery, final $DF1D.
const PRE = ` lda $df1d
 sta $c908
 lda $df1b
 sta $c909
 lda $df1c
 sta $c90a
 lda #$7f
 sta $dd0d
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
 lda $df1d
 sta $c900
 lda $df1b
 sta $c901
 lda $df1c
 sta $c902
${RECOVER("s")}
 lda $df1c
 sta $c90b`;
const POST = ` ldx #0
pw: lda $df1c
 and #$30
 beq pgo
 dex
 bne pw
pgo: lda #$04
 sta $df1d
 lda #$01
 sta $df1d
 lda #$01
 sta $df1c
 lda $df1c
 sta $c903
 lda #$01
 sta $df1c
 lda $df1c
 sta $c904
 lda #$08
 sta $df1c
 lda $df1c
 sta $c905
${RECOVER("e")}
 lda $df1c
 sta $c906
 lda $df1d
 sta $c907
${ABORT_WAIT}`;

export default {
  // UCI-033 (CMD_BUSY, DATA_ACC, ABORT_P) and UCI-036 (STAT_AV, DATA_AV) are recorded in the status bytes but not checked.
  assertions: ["A:UCI-005", "A:UCI-006", "A:UCI-007", "A:UCI-009", "A:UCI-045", "A:UCI-064", "A:UCI-068", "A:UCI-069", "A:UCI-019", "A:UCI-017", "A:UCI-034", "A:UCI-035", "A:UCI-042", "A:UCI-046", "A:UCI-047", "A:UCI-054", "A:UCI-054b", "A:UCI-054d", "A:UCI-062", "A:UCI-073", "A:UCI-080", "A:UCI-131", "A:UCI-133", "A:UCI-164", "A:UCI-172", "A:UCI-200", "A:UCI-218"],
  // On u2 the U2 cartridge answers in the C64U's cartridge port; UCI-054b names the C64U and the U64 only.
  targets: ["u64", "c64u", "u2"],
  description: "UCI registers and replies with Command Interface enabled: $DF1D, $DF1B, status bits, IDENTIFY of targets 1-7, unknown commands, ERROR bit, zero-length command, 900-byte ECHO",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    // With IEC Drive Disabled every SoftwareIEC command answers $05 (UCI-212), so UCI-200 and the SoftwareIEC row of UCI-073
    // need the drive on: a Disabled drive is enabled for the case (restored by the runner). The bench U2 has it Disabled.
    const iecFound = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    if (iecFound === "Disabled") await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const iec = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    const busId = await ctx.configGet("SoftIEC Drive Settings", "Soft Drive Bus ID");
    await ctx.runPrg(uciProgram(COMMANDS.map((c) => c[1]), { pre: PRE, post: POST, stub: BASIC_STUB, recover: false }));
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000 });
    const mem = await ctx.readmem(0xc000, 0xa00);
    ctx.artifact("uci-c000.bin", mem);
    const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
    const sp = mem.subarray(0x900, 0x90e);
    const special = { df1dStart: h(sp[0]), df1b: sp[1], df1cStart: h(sp[2]), afterPush: h(sp[3]), afterSecondPush: h(sp[4]), afterClrErr: h(sp[5]), afterRecovery: h(sp[6]), df1dEnd: h(sp[7]),
      immediatelyAfterStart: { df1d: h(sp[8]), df1b: sp[9], df1c: h(sp[10]) }, afterStartupRecovery: h(sp[11]),
      abortWait: { framesLeft: sp[12], deadlineFrames: ABORT_DEADLINE_FRAMES, df1c: h(sp[13]) } };
    ctx.observe("registers", { ...special, iecDrive: iec, iecDriveFound: iecFound, softDriveBusId: busId });
    // UCI-017 states the $DF1B value for IEC Drive = Enabled only. With UCI Only or Disabled the value depends on the
    // firmware (master: bus ID or 31, UCI-239; 3.15a: bus ID, UCI-240), so the read is recorded and not checked.
    const iecEnabled = iec === "Enabled";
    ctx.expect("registers", { df1dStart: "$C9", df1b: iecEnabled ? Number(busId) : "not checked", afterStartupRecovery: "$00", afterSecondPush: "bit 3 set", afterClrErr: "bit 3 clear" });
    ctx.check("$DF1D", sp[0] === 0xc9 && sp[7] === 0xc9, `${special.df1dStart} / ${special.df1dEnd}`, ["UCI-019", "UCI-062", "UCI-009"]);
    if (iecEnabled) ctx.check("$DF1B", sp[1] === Number(busId), `read ${sp[1]}, IEC Drive ${iec}, bus ID ${busId}`, "UCI-017");
    else ctx.notApplicable(["UCI-017"], `IEC Drive ${iec}: UCI-017 states the value for Enabled only; $DF1B read ${sp[1]} is recorded`);
    // UCI-054 recovery ($02 until STATE < data-last, $04, $08): STATE idle and ERROR clear; ABORT_P (bit 2) is recorded.
    ctx.check("idle after start-up recovery", (sp[11] & 0x38) === 0, special.afterStartupRecovery, ["UCI-054", "UCI-035"]);
    ctx.check("ERROR after PUSH_CMD while not idle", (sp[4] & 0x08) !== 0, special.afterSecondPush, "UCI-034");
    ctx.check("CLR_ERR clears ERROR", (sp[5] & 0x08) === 0, special.afterClrErr, "UCI-034");
    ctx.check("recovery leaves idle without error", (sp[6] & 0x38) === 0, special.afterRecovery, ["UCI-054", "UCI-035"]);
    // UCI-054b: after the sequence $DF1C reads $04 (ABORT_P set, STATE idle, ERROR clear); the commands below must still work.
    if (ctx.target === "u2") ctx.notApplicable("UCI-054b", `stated for the C64U and the U64; the U2 values are recorded (registers: ${special.afterRecovery} / start-up ${special.afterStartupRecovery})`);
    else ctx.check("$DF1C reads $04 after the recovery sequence", sp[6] === 0x04 && sp[11] === 0x04, `${special.afterRecovery} / start-up ${special.afterStartupRecovery}`, "UCI-054b");
    ctx.check(`ABORT_P clears within ${ABORT_DEADLINE_FRAMES} frames after the recovery sequence`, sp[12] > 0 && (sp[13] & 0x04) === 0, `${sp[12]} of ${ABORT_DEADLINE_FRAMES} frames left, $DF1C ${special.abortWait.df1c}`, "UCI-054d");
    const replies = {};
    COMMANDS.forEach(([name, , exp], i) => {
      const s = parseSlot(mem.subarray(i * 128, i * 128 + 128));
      replies[name] = { state: h(s.afterBusy & 0x30), resp: s.resp, respCount: s.respCount, status: s.status, statusHex: s.statusHex, afterPush: h(s.afterPush), end: h(s.end), timeout: s.timeout, blocks: s.blocks };
      const bad = [];
      if (s.timeout) bad.push("timeout");
      if (exp.resp !== undefined && s.resp !== exp.resp) bad.push(`response "${s.resp}"`);
      if (exp.status !== undefined && s.status !== exp.status) bad.push(`status "${s.status}"`);
      if (exp.statusHex !== undefined && s.statusHex !== exp.statusHex) bad.push(`status bytes ${s.statusHex}`);
      if (exp.respCount !== undefined && s.respCount !== exp.respCount) bad.push(`${s.respCount} response bytes`);
      if (exp.state !== undefined && (s.afterBusy & 0x30) !== exp.state) bad.push(`state ${h(s.afterBusy & 0x30)}`);
      if (s.end !== 0) bad.push(`end status ${h(s.end)}`);
      ctx.check(`${name} [${exp.ids.join(" ")}]`, bad.length === 0, bad.join(", "), exp.ids);
    });
    ctx.observe("replies", replies);
    ctx.expect("replies", Object.fromEntries(COMMANDS.map(([n, , e]) => [n, e])));
  },
};
