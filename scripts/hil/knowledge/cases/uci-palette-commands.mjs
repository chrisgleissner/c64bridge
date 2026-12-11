// UCI palette commands $51-$54 of the Control target (data/ultimate/uci.md "Palette"): message lengths, one byte per
// channel, single colour update, reset to the built-in colours, RAM only, and the Command Interface requirement.
// U2 family: the commands answer 21. Oracle for the reset: `default_colors` of software/u64/u64_config.cc (1541U source).
import { SEND_TABLE, hex, labProgram, mismatch, runGroup, runLab } from "../uci-lab.mjs";
import { commandBytes } from "../uci-asm.mjs";

export const DEFAULT_COLORS = [
  [0x00, 0x00, 0x00], [0xf7, 0xf7, 0xf7], [0x8d, 0x2f, 0x34], [0x6a, 0xd4, 0xcd], [0x98, 0x35, 0xa4], [0x4c, 0xb4, 0x42], [0x2c, 0x29, 0xb1], [0xef, 0xef, 0x5d],
  [0x98, 0x4e, 0x20], [0x5b, 0x38, 0x00], [0xd1, 0x67, 0x6d], [0x4a, 0x4a, 0x4a], [0x7b, 0x7b, 0x7b], [0x9f, 0xef, 0x93], [0x6d, 0x6a, 0xef], [0xb2, 0xb2, 0xb2],
].flat();

const bytes = (s) => Buffer.from(s.respHex, "hex");
const MARKER = [0x12, 0x34, 0x56];

/** Commands of the group; `marker` is a colour unlike every default colour. */
export const WRONG_LENGTH = new Set(["get.long", "set.short", "set.long", "color.short", "color.long", "color.index16", "reset.long"]);
/** `probes` false (C64U 1.2.1, closed build): no wrong-length or out-of-range message is sent. */
export function commands(base, probes = true) {
  const set = (n) => [4, 0x52, ...Array.from({ length: n }, (_, i) => (i * 5 + 1) & 255)];
  return [
    ["get", [4, 0x51]], ["get.long", [4, 0x51, 0]],
    ["set.short", set(47)], ["set.long", set(49)], ["set.ok", [4, 0x52, ...base]], ["get.after_set", [4, 0x51]],
    ["color.short", [4, 0x53, 2, 1, 2]], ["color.long", [4, 0x53, 2, 1, 2, 3, 4]], ["color.index16", [4, 0x53, 16, 1, 2, 3]],
    ["color", [4, 0x53, 2, 0xff, 0xff, 0xff]], ["get.after_color", [4, 0x51]],
    ["color.marker", [4, 0x53, 9, ...MARKER]], ["get.after_marker", [4, 0x51]],
    ["reset.long", [4, 0x54, 0]], ["reset", [4, 0x54]], ["get.after_reset", [4, 0x51]],
  ].filter(([label]) => probes || !WRONG_LENGTH.has(label));
}

export function evaluate(r, base, probes = true) {
  const c = [];
  const st = (k) => r[k].status;
  const get = (k) => bytes(r[k]);
  const lenOk = (k) => !probes || st(k).startsWith("81,");
  c.push(["GET_PALETTE answers 48 bytes (16 x R,G,B) for a message of length 2 and 81 for another length", get("get").length === 48 && st("get") === "00,OK" && lenOk("get.long"), `${st("get")} ${get("get").length} / ${probes ? st("get.long") : "not sent"}`, ["UCI-178", "UCI-003"]]);
  c.push(["SET_PALETTE needs a message of length 50: 47 and 49 colour bytes answer 81, 48 bytes are applied", lenOk("set.short") && lenOk("set.long") && st("set.ok") === "00,OK" && get("get.after_set").equals(Buffer.from(base)), `${probes ? st("set.short") : "not sent"} / ${st("set.ok")}`, "UCI-179"]);
  const afterColor = get("get.after_color"), afterSet = get("get.after_set");
  const only2 = afterColor.every((v, i) => v === (i >= 6 && i < 9 ? 0xff : afterSet[i]));
  c.push(["SET_PALETTE_COLOR needs a message of length 6 and an index below 16; colour 2 set to $FF $FF $FF changes only those three bytes", lenOk("color.short") && lenOk("color.long") && lenOk("color.index16") && st("color") === "00,OK" && only2, `${probes ? st("color.short") : "not sent"} / only colour 2 changed: ${only2}`, ["UCI-180", "UCI-188", "UCI-184"]]);
  const m = get("get.after_marker");
  c.push(["each channel is one byte: a colour set to $12 $34 $56 reads back as the same three bytes", [...m.subarray(27, 30)].join() === MARKER.join(), [...m.subarray(27, 30)].map((x) => hex(x)).join(" "), "UCI-184"]);
  c.push(["RESET_PALETTE needs a message of length 2 and restores default_colors of the firmware source", lenOk("reset.long") && st("reset") === "00,OK" && get("get.after_reset").equals(Buffer.from(DEFAULT_COLORS)), `${probes ? st("reset.long") : "not sent"} / ${st("reset")} / ${get("get.after_reset").toString("hex")}`, "UCI-181"]);
  return c;
}

/** The configuration category read before and after the palette commands must be identical (RAM only). */
export const ramOnly = (before, after) => before === after;
/** With Command Interface Disabled the colour 9 command changes nothing: colour 9 (bytes 27-29) still has the reset default. */
export const disabledNoEffect = (palette) => Buffer.from(palette).subarray(27, 30).equals(Buffer.from(DEFAULT_COLORS.slice(27, 30)));

export const U2_COMMANDS = [["get", [4, 0x51]], ["set", [4, 0x52, ...new Array(48).fill(0)]], ["color", [4, 0x53, 2, 1, 2, 3]], ["reset", [4, 0x54]]];

export default {
  assertions: ["A:UCI-003", "A:UCI-178", "A:UCI-179", "A:UCI-180", "A:UCI-181", "A:UCI-183", "A:UCI-184", "A:UCI-188", "A:UPIC-016"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI palette commands: message lengths, one byte per channel, one colour, reset to default_colors, no change in configuration, no effect with Command Interface Disabled; U2 answers 21",
  timeoutMs: 240000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    if (ctx.target === "u2") {
      const r = await runGroup(ctx, U2_COMMANDS.map(([label, bytes]) => ({ label, bytes })));
      const bad = Object.fromEntries(U2_COMMANDS.map(([l]) => [l, mismatch(r[l], { status: "21,UNKNOWN COMMAND" })]).filter(([, b]) => b.length));
      ctx.observe("u2", Object.fromEntries(Object.entries(r).map(([k, s]) => [k, s.status])));
      ctx.check("the palette commands $51-$54 answer 21,UNKNOWN COMMAND on the U2 family", Object.keys(bad).length === 0, JSON.stringify(bad), "UCI-183");
      ctx.notApplicable(["UCI-003", "UCI-178", "UCI-179", "UCI-180", "UCI-181", "UCI-184", "UCI-188", "UPIC-016"], "U64 family only");
      return;
    }
    ctx.notApplicable(["UCI-183"], "the U2 family answer is measured on the U2");
    const cat = "U64 Specific Settings";
    const cfg = async () => JSON.stringify((await ctx.rest("GET", `/v1/configs/${encodeURIComponent(cat)}`)).json);
    const before = await cfg();
    const original = bytes((await runGroup(ctx, [{ label: "get", bytes: [4, 0x51] }])).get);
    if (original.length !== 48) throw new Error("cannot capture the original palette");
    try {
      const probes = ctx.target !== "c64u";
      ctx.observe("probes", probes ? "wrong-length and out-of-range messages sent" : "not sent: C64U 1.2.1 is a closed build");
      const r = await runGroup(ctx, commands(original, probes).map(([label, b]) => ({ label, bytes: b })));
      ctx.observe("palette", Object.fromEntries(Object.entries(r).map(([k, s]) => [k, { status: s.status, resp: s.respHex.slice(0, 24) }])));
      for (const [k, ok, detail, ids] of evaluate(r, original, probes)) ctx.check(k, ok, detail, ids);
      ctx.check("the palette commands left the stored configuration unchanged (RAM only, nothing saved)", ramOnly(before, await cfg()), "configuration category differs", "UCI-184");
      // Command Interface Disabled: the registers are not there, so a SET_PALETTE_COLOR written to them changes nothing.
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Disabled");
      const body = ` ${SEND_TABLE("pd", "pc", 6)} lda #1
 sta $df1c
 ldx #0
 ldy #0
pw: dex
 bne pw
 dey
 bne pw
`;
      await runLab(ctx, labProgram({ body: ` lda #0\n sta $cfff\n${body}`, data: `pc:\n${commandBytes([4, 0x53, 9, 0xaa, 0xbb, 0xcc])}\n`, recover: false }), { length: 16, timeoutMs: 60000 });
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
      const after = bytes((await runGroup(ctx, [{ label: "get", bytes: [4, 0x51] }])).get);
      ctx.observe("disabled", { colour9: [...after.subarray(27, 30)].map((x) => hex(x)) });
      ctx.check("with Command Interface Disabled the palette command has no effect (colour 9 is still the reset default)", disabledNoEffect(after), [...after.subarray(27, 30)].join(), "UPIC-016");
    } finally {
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
      const r = await runGroup(ctx, [{ label: "set", bytes: [4, 0x52, ...original] }, { label: "get", bytes: [4, 0x51] }]);
      ctx.check("original palette restored", r.set.status === "00,OK" && bytes(r.get).equals(original), bytes(r.get).toString("hex"));
    }
  },
};
