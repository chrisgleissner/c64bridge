// UCI Control target (data/ultimate/uci.md "Target 4: Control"): FREEZE, REBOOT, FINISH_CAPTURE, GET_DRVINFO, drive power,
// GET_RAMDISKINFO, DECODE_TRACK, U64_SAVEMEM with the machine halted, and a scan of every other command code.
import { ascii, commandBytes } from "../uci-asm.mjs";
import { SEND_TABLE, WAIT_IDLE, WAIT_NOT_BUSY, hex, labProgram, mismatch, runGroup } from "../uci-lab.mjs";


// Control command codes with a definition in the firmware header; every other code is scanned.
export const KNOWN = new Set([0x01, 0x02, 0x03, 0x05, 0x06, 0x08, 0x09, 0x0f, 0x11, 0x12, 0x20, 0x28, 0x29, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x40, 0x50, 0x51, 0x52, 0x53, 0x54]);
export const SCANNED = Array.from({ length: 256 }, (_, i) => i).filter((i) => !KNOWN.has(i));

/** Program that sends `04 <code>` for every scanned code and stores the first two status bytes at $4000 + code and $4100 + code. */
export function scanProgram() {
  const body = ` ldx #0
scn: stx $c8f0
 lda #0
 sta $c8f1
 ldy #0
sk: lda known,y
 cmp $c8f0
 bne sk2
 jmp scnext
sk2: iny
 cpy #${KNOWN.size}
 bne sk
 lda #4
 sta $df1d
 lda $c8f0
 sta $df1d
 lda #1
 sta $df1c
${WAIT_NOT_BUSY("sw")}
 lda $df1c
 and #$40
 beq sn1
 lda $df1f
 ldx $c8f0
 sta $4000,x
 lda $df1c
 and #$40
 beq sn1
 lda $df1f
 ldx $c8f0
 sta $4100,x
sn1: lda #$02
 sta $df1c
${WAIT_IDLE("sx")}
scnext: ldx $c8f0
 inx
 beq scdone
 jmp scn
scdone: nop`;
  const data = `known:\n .byte ${[...KNOWN].map((k) => `$${k.toString(16)}`).join(", ")}\n`;
  return labProgram({ body, data });
}

export function evaluateScan(mem) {
  const bad = SCANNED.filter((c) => !(mem[c] === 0x32 && mem[0x100 + c] === 0x31)).map((c) => `$${c.toString(16)}:${hex(mem[c])}${hex(mem[0x100 + c])}`);
  return { bad, checked: SCANNED.length };
}

export const GROUP = [
  ["finish_capture", [4, 3], { status: "00,OK" }],
  ["read_rtc", [4, 2], { status: "21,UNKNOWN COMMAND" }],
  ["decode_track.short", [4, 0x11], { status: /^81,/ }],
  ["ramdisk", [4, 0x40], { respCount: 8, status: "00,OK" }],
  ["drvinfo", [4, 0x29], { status: "00,OK" }],
  ["drvinfo.effective", [4, 0x29, 1], { status: "00,OK" }],
  ["drvinfo.configured", [4, 0x29, 0], { status: "00,OK" }],
  ["power.a", [4, 0x34], { status: "00,OK", respCount: 3 }],
  ["power.b", [4, 0x35], { status: "00,OK", respCount: 3 }],
];

/** Decode GET_DRVINFO: count, then 3 bytes per drive. */
export function drvinfo(resp) {
  const b = Buffer.from(resp, "latin1");
  const out = [];
  for (let i = 0; i < b[0]; i++) out.push({ type: b[1 + 3 * i], address: b[2 + 3 * i], power: b[3 + 3 * i] });
  return out;
}
const TYPES = { "1541": 0x00, "1571": 0x01, "1581": 0x02 };

/** Compare GET_DRVINFO with the drives REST reports: type code, bus ID and power per drive A and B. */
export function evaluateDrives(info, rest) {
  const c = [];
  const ds = rest.drives.map((o) => Object.entries(o)[0]);
  const ab = ds.filter(([k]) => k === "a" || k === "b");
  const expect = ab.map(([, d]) => ({ type: TYPES[d.type], address: d.bus_id, power: d.enabled ? 1 : 0 }));
  const got = info.slice(0, ab.length);
  c.push(["GET_DRVINFO lists drive A and B with type, IEC address and power as REST reports them, then the SoftwareIEC drive ($0F)", JSON.stringify(got) === JSON.stringify(expect) && info.some((d) => d.type === 0x0f), JSON.stringify({ got: info, expect }), "UCI-174"]);
  return c;
}

const bothDrives = (json) => json.drives.map((d) => Object.entries(d)[0]).filter(([k]) => k === "a" || k === "b");

/** FREEZE: REST shows the menu, the counter stands still while it is open, the menu button closes it and the counter runs again. */
export function freezeOk({ opened, a, b, closed, c1, c2 }) {
  return opened === 200 && a.equals(b) && closed === 404 && !c1.equals(c2);
}

/** REBOOT: the counter stands still (the program is gone) and the KERNAL has put the IRQ vector back to $EA31. */
export function rebootOk({ r1, r2, vec }) {
  return r1.equals(r2) && vec[0] === 0x31 && vec[1] === 0xea;
}

/** Checks of the table group; `bad` maps a label to its mismatches. DECODE_TRACK with a short message is not sent to the C64U. */
export function tableChecks(bad, slots, target) {
  const c = [
    ["FINISH_CAPTURE answers 00,OK", !bad.finish_capture, JSON.stringify(bad.finish_capture), ["UCI-167", "UCI-068"]],
    ["GET_RAMDISKINFO answers 8 bytes", !bad.ramdisk, JSON.stringify(bad.ramdisk), "UCI-176"],
    ["READ_RTC ($02) answers 21", !bad.read_rtc, JSON.stringify(bad.read_rtc), "UCI-182"],
    ["GET_DRVINFO without a mode and with mode 1 return the effective addresses", slots.drvinfo.resp === slots["drvinfo.effective"].resp && !bad.drvinfo && !bad["drvinfo.configured"], "modes differ", "UCI-174"],
  ];
  if (target !== "c64u") c.splice(1, 0, ["DECODE_TRACK is a Control command: a message of the wrong length answers 81,INVALID PARAMS", !bad["decode_track.short"], JSON.stringify(bad["decode_track.short"]), "UCI-171"]);
  return c;
}

/** Drive power: every switch answered 00,OK, the read-back shows the new state ('off' / 'on ') and REST shows it. `state` maps a drive to its enabled flag before the switch. */
export function powerOk(keys, state, sw, after) {
  return keys.every((k) => sw[`${k}.flip`].status === "00,OK" && sw[`${k}.read`].resp === (state[k] ? "off" : "on ") && bothDrives(after).find(([n]) => n === k)[1].enabled === !state[k]);
}

/** After the switch back every drive has the enabled flag it had before. */
export function powerRestored(json, state) {
  return bothDrives(json).every(([k, d]) => d.enabled === state[k]);
}

export default {
  assertions: ["A:UCI-003", "A:UCI-068", "A:UCI-165", "A:UCI-166", "A:UCI-043", "A:UCI-167", "A:UCI-171", "A:UCI-174", "A:UCI-175", "A:UCI-176", "A:UCI-182"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI Control target: FREEZE opens the menu, REBOOT restarts the C64, FINISH_CAPTURE, GET_DRVINFO against REST, drive power commands, GET_RAMDISKINFO, DECODE_TRACK parameter check, every other command code answers 21",
  timeoutMs: 240000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const add = (checks) => { for (const [k, ok, detail, ids] of checks) ctx.check(k, ok, detail, ids); };
    // FREEZE: no-reply command; the C64 stops and the menu opens (menu_screen 200); the menu button closes it.
    const menuStatus = async () => (await ctx.rest("GET", "/v1/machine:menu_screen")).status;
    ctx.check("menu closed at start", (await menuStatus()) === 404, "menu open before the case");
    const counter = ` lda #$5a
 sta $c8f2
${SEND_TABLE("fz", "frz", 2)} lda #1
 sta $df1c
fl: inc $c8f0
 bne fl
 inc $c8f1
 jmp fl`;
    await ctx.runPrg(labProgram({ body: counter, data: `frz:\n${commandBytes([0x84, 0x05])}\n` }));
    await ctx.waitByte(0xc8f2, (b) => b === 0x5a, { firstDelayMs: 1500 });
    let opened = 404;
    for (let i = 0; i < 20 && opened !== 200; i++) { await ctx.sleep(250); opened = await menuStatus(); }
    const a = await ctx.readmem(0xc8f0, 2); await ctx.sleep(400); const b = await ctx.readmem(0xc8f0, 2);
    if (opened === 200) await ctx.rest("PUT", "/v1/machine:menu_button");
    let closed = 200;
    for (let i = 0; i < 20 && closed !== 404; i++) { await ctx.sleep(250); closed = await menuStatus(); }
    await ctx.sleep(300);
    const c1 = await ctx.readmem(0xc8f0, 2); await ctx.sleep(300); const c2 = await ctx.readmem(0xc8f0, 2);
    ctx.observe("freeze", { menuAfterFreeze: opened, counterWhileOpen: [[...a], [...b]], menuAfterButton: closed, counterAfterClose: [[...c1], [...c2]] });
    ctx.check("FREEZE as no-reply command opens the Ultimate menu and stops the C64; the menu button closes it and the program runs on", freezeOk({ opened, a, b, closed, c1, c2 }), JSON.stringify({ opened, closed }), "UCI-165");
    // REBOOT: the program sees no end of the exchange; the KERNAL starts again and restores the IRQ vector.
    const reboot = ` lda #$34
 sta $0314
 lda #$12
 sta $0315
 lda #$5a
 sta $c8f2
${SEND_TABLE("rb", "rbt", 2)} lda #1
 sta $df1c
rl: inc $c8f0
 bne rl
 inc $c8f1
 jmp rl`;
    await ctx.runPrg(labProgram({ body: reboot, data: `rbt:\n${commandBytes([0x04, 0x06])}\n` }));
    await ctx.waitByte(0xc8f2, (x) => x === 0x5a, { firstDelayMs: 1500 });
    await ctx.sleep(4000);
    const r1 = await ctx.readmem(0xc8f0, 2), vec = await ctx.readmem(0x0314, 2); await ctx.sleep(500); const r2 = await ctx.readmem(0xc8f0, 2);
    ctx.observe("reboot", { counter: [[...r1], [...r2]], irqVector: [...vec].map((x) => hex(x)) });
    ctx.check("REBOOT restarts the C64: the program's loop stops and the KERNAL has restored the IRQ vector to $EA31", rebootOk({ r1, r2, vec }), `counter ${[...r1]} / ${[...r2]}, vector ${[...vec]}`, ["UCI-166", "UCI-043", "UCI-003"]);
    // Table group.
    // DECODE_TRACK with a wrong message length is a malformed message: not sent to the C64U 1.2.1 (closed build).
    const group = GROUP.filter(([l]) => ctx.target !== "c64u" || l !== "decode_track.short");
    const slots = await runGroup(ctx, group.map(([label, bytes]) => ({ label, bytes })));
    const bad = Object.fromEntries(group.map(([l, , e]) => [l, mismatch(slots[l], e)]).filter(([, m]) => m.length));
    if (ctx.target === "c64u") ctx.notApplicable(["UCI-171"], "the wrong-length probe is not sent to the C64U 1.2.1 (closed build)");
    add(tableChecks(bad, slots, ctx.target));
    const rest = (await ctx.rest("GET", "/v1/drives")).json;
    ctx.observe("drives", { rest: rest.drives.map((d) => Object.entries(d)[0]).map(([k, d]) => [k, d.type, d.bus_id, d.enabled]), drvinfo: drvinfo(slots.drvinfo.resp), configured: drvinfo(slots["drvinfo.configured"].resp), power: [slots["power.a"].resp, slots["power.b"].resp] });
    add(evaluateDrives(drvinfo(slots.drvinfo.resp), rest));
    // Drive power: switch A and B to the opposite state, compare with REST, switch back.
    const state = Object.fromEntries(rest.drives.map((d) => Object.entries(d)[0]).filter(([k]) => k === "a" || k === "b").map(([k, d]) => [k, d.enabled]));
    const flip = (k) => (k === "a" ? (state.a ? 0x31 : 0x30) : (state.b ? 0x33 : 0x32));
    const back = (k) => (k === "a" ? (state.a ? 0x30 : 0x31) : (state.b ? 0x32 : 0x33));
    const keys = Object.keys(state);
    let power;
    try {
      const sw = await runGroup(ctx, keys.flatMap((k) => [{ label: `${k}.flip`, bytes: [4, flip(k)] }, { label: `${k}.read`, bytes: [4, k === "a" ? 0x34 : 0x35] }]));
      const after = (await ctx.rest("GET", "/v1/drives")).json;
      power = { sw: Object.fromEntries(Object.entries(sw).map(([k, s]) => [k, [s.status, s.resp]])), after: after.drives.map((d) => Object.entries(d)[0]).filter(([k]) => k === "a" || k === "b").map(([k, d]) => [k, d.enabled]) };
      ctx.observe("power", power);
      const ok = powerOk(keys, state, sw, after);
      ctx.check("drive power commands switch drive A and B ($30/$31, $32/$33), $34/$35 read the new state ('off' / 'on ') and REST shows it", ok, JSON.stringify(power), "UCI-175");
    } finally {
      await runGroup(ctx, keys.map((k) => ({ label: `${k}.back`, bytes: [4, back(k)] })));
    }
    const restored = powerRestored((await ctx.rest("GET", "/v1/drives")).json, state);
    ctx.check("drive power restored", restored, JSON.stringify(state));
    // Scan: 231 undocumented codes. Not sent to the C64U: its 1.2.1 firmware is a closed build, so an undefined code is a blind probe.
    if (ctx.target === "c64u") {
      ctx.observe("scan", "not run: C64U 1.2.1 is a closed build (blind probe of undefined codes)");
      return;
    }
    await ctx.runPrg(scanProgram());
    await ctx.waitByte(0xcfff, (x) => x === 0xa5, { firstDelayMs: 1500, timeoutMs: 120000 });
    const t = Buffer.concat([await ctx.readmem(0x4000, 256), await ctx.readmem(0x4100, 256)]);
    const scan = evaluateScan(t);
    ctx.observe("scan", scan);
    ctx.check(`every Control command code without a definition (${scan.checked} codes) answers 21,UNKNOWN COMMAND`, scan.bad.length === 0, scan.bad.join(" "), "UCI-182");
  },
};
