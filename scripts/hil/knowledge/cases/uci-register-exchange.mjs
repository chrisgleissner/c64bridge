// UCI registers and the exchange protocol (data/ultimate/uci.md "Registers", "Exchange"): the status and data
// registers, the control bits PUSH_CMD, DATA_ACC, ABORT, CLR_ERR, IRQ on completion, DMA and TRIGGER, the status bits,
// the six steps of an exchange, read-modify-write and indexed access, the no-reply flag, the target mask, the block
// sizes, string termination, PETSCII names and commands that run longer than any C64-side timeout.
// Five programs: A command table (uciProgram), B completion IRQ, C register trace, D bus freeze, E slow command.
import { ascii, commandBytes, parseSlot, uciProgram } from "../uci-asm.mjs";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ftpQuote } from "../ftp.mjs";
import { DRAIN_ROUTINE, SAMPLE, SEND_TABLE, TIMERS_ON, WAIT_BUSY_CLEAR, WAIT_IDLE, WAIT_NOT_BUSY, elapsed, hex, labProgram, runLab } from "../uci-lab.mjs";
import { UCI_ABORT_DONE, UCI_RECOVER } from "../uci-asm.mjs";

const name = (s) => [...ascii(s), 0];
const petscii = (s) => [...ascii(s)].map((c) => (c >= 0x61 && c <= 0x7a ? c - 0x20 + 0x80 : c >= 0x41 && c <= 0x5a ? c + 0x80 : c));
const A8 = (n) => `$${(0xc800 + n).toString(16)}`;
const TEMP_FILE = "/Temp/kcpq.dat";

// ---- Program A: command table -------------------------------------------------------------------------------------
export const TABLE = [
  ["dos.identify", [0x01, 0x01]],
  ["dos.cd_root", [0x01, 0x11, 0x2f, 0x00]],
  ["dos.open_dir", [0x01, 0x13]],
  ["dos.read_dir", [0x01, 0x14]],
  ["noreply.dos", [0x81, 0x01]],
  ["noreply.control", [0x84, 0x01]],
  ["mask.0x11", [0x11, 0x01]],
  ["mask.0x23", [0x23, 0x01]],
  ["mask.0x44", [0x44, 0x01]],
  ["mask.0x76", [0x76, 0x01]],
  ["echo895", [0x01, 0xf0, ...ascii("A".repeat(893))]],
  ["echo600", [0x01, 0xf0, ...ascii("B".repeat(598))]],
  ["tcp.localhost", [0x03, 0x07, 0x50, 0x00, ...ascii("localhost")]],
  { label: "tcp.close", bytes: [0x03, 0x09, 0x00] },
  ["file.create", [0x01, 0x02, 0x06, ...name(TEMP_FILE)]],
  ["file.close", [0x01, 0x03]],
  ["stat.ascii", [0x01, 0x08, ...name(TEMP_FILE)]],
  ["stat.petscii", [0x01, 0x08, ...name("/Temp/").slice(0, -1), ...petscii("kcpq.dat"), 0]],
  ["file.delete", [0x01, 0x09, ...name(TEMP_FILE)]],
];
const tableEntry = (e) => (Array.isArray(e) ? { label: e[0], bytes: e[1] } : e);

export function programA() {
  const cmds = TABLE.map(tableEntry);
  const iClose = cmds.findIndex((c) => c.label === "tcp.close");
  const iOpen = cmds.findIndex((c) => c.label === "tcp.localhost");
  // The handle of OPEN_TCP is the first response byte of its slot; it goes to the byte after the command of CLOSE_SOCKET.
  cmds[iOpen] = { bytes: cmds[iOpen].bytes, after: ` lda #<($c000+${iOpen * 128 + 16})\n sta $f4\n lda #>($c000+${iOpen * 128 + 16})\n sta $f5\n ldy #0\n lda ($f4),y\n sta cmd${iClose}+2\n` };
  return uciProgram(cmds, { stub: BASIC_STUB });
}

export function readTable(mem) {
  const out = {};
  TABLE.map(tableEntry).forEach((c, i) => { out[c.label] = parseSlot(mem.subarray(i * 128, i * 128 + 128)); });
  return out;
}

const IDENT = { dos: "ULTIMATE-II DOS V1.2", net: "ULTIMATE-II NETWORK INTERFACE V1.0", control: "CONTROL TARGET V1.1", http: "ULTIMATE HTTP TARGET V1.0" };

/** Checks on the replies of program A. `r` = readTable(mem). */
export function evaluateTable(r) {
  const c = [];
  const id = r["dos.identify"];
  c.push(["IDENTIFY answers the response string at $DF1E and the status string at $DF1F, in data-last state", id.resp === IDENT.dos && id.status === "00,OK" && (id.afterBusy & 0x30) === 0x20 && !id.timeout && id.end === 0, JSON.stringify({ resp: id.resp, status: id.status, state: hex(id.afterBusy) }), ["UCI-020", "UCI-021", "UCI-022", "UCI-037"]]);
  const rd = r["dos.read_dir"];
  c.push(["READ_DIR of the root: several blocks, idle at the end, last block status 00,OK", rd.blocks >= 2 && rd.end === 0 && rd.status === "00,OK" && !rd.timeout, JSON.stringify({ state: hex(rd.afterBusy), blocks: rd.blocks, end: hex(rd.end), status: rd.status }), ["UCI-023", "UCI-038"]]);
  const nr = [r["noreply.dos"], r["noreply.control"]];
  c.push(["a command with bit 7 of the first byte set has no data phase: STATE returns to idle, no response, no status", nr.every((s) => (s.afterBusy & 0x30) === 0 && s.respCount === 0 && s.statCount === 0 && !s.timeout) && (id.afterBusy & 0x30) === 0x20, JSON.stringify(nr.map((s) => ({ state: hex(s.afterBusy), resp: s.respCount, status: s.statCount }))), "UCI-041"]);
  const mask = [["mask.0x11", IDENT.dos], ["mask.0x23", IDENT.net], ["mask.0x44", IDENT.control], ["mask.0x76", IDENT.http]];
  c.push(["the target is the first byte & $0F: $11, $23, $44, $76 reach DOS, Network, Control, HTTP", mask.every(([k, v]) => r[k].resp === v), JSON.stringify(mask.map(([k]) => r[k].resp)), "UCI-044"]);
  c.push(["a response block holds 895 bytes", r.echo895.respCount === 895 && r.echo895.resp.startsWith("\u0001ð"), `${r.echo895.respCount} response bytes`, "UCI-049"]);
  // The command buffer still holds 'B' after the 600-byte ECHO: a name without terminator would read "localhostBBB...".
  const t = r["tcp.localhost"];
  c.push(["a network string without terminator is terminated by the firmware: 'localhost' resolves although the buffer behind it holds other bytes", r.echo600.respCount === 600 && !t.status.startsWith("84") && (t.respCount === 1 || t.status.startsWith("11")), JSON.stringify({ status: t.status, respCount: t.respCount }), "UCI-050"]);
  c.push(["a name in ASCII is found; the same letters as PETSCII (shifted codes) are not", r["file.create"].status === "00,OK" && r["stat.ascii"].status === "00,OK" && r["stat.petscii"].status.startsWith("82") && r["file.delete"].status === "00,OK", JSON.stringify({ ascii: r["stat.ascii"].status, petscii: r["stat.petscii"].status }), "UCI-053"]);
  return c;
}

// ---- Program B: completion IRQ ------------------------------------------------------------------------------------
// Results: mode m (0 read $DF1E, 1 read $DF1F, 2 write $02 in the handler) at $C800 + 8 m: +0 and +1 $DF1D read twice
// with IRQs masked, +2 handler entries that saw $49, +3 $DF1D afterwards, +4 $DF1C before CLI, +5 $DF1C after.
// $C8E0 plain PUSH_CMD, $C8E1 $20 written after the push, $C8E2 $20 written before the push: $DF1D in data-last state.
// $C8F0 NMI count.
export function programB() {
  const cmd = ` lda #1\n sta $df1d\n sta $df1d\n`;
  const modes = [0, 1, 2].map((m) => ` lda #${m}
 sta $c8f2
${WAIT_IDLE(`bi${m}`)}
${cmd} lda #$21
 sta $df1c
${WAIT_NOT_BUSY(`bn${m}`)}
 lda $df1d
 sta ${A8(8 * m)}
 lda $df1d
 sta ${A8(8 * m + 1)}
 lda $df1c
 sta ${A8(8 * m + 4)}
 lda #0
 sta $c8f1
 cli
 lda $a2
 clc
 adc #4
 sta $c8f3
wj${m}: lda $a2
 cmp $c8f3
 bne wj${m}
 sei
 lda $c8f1
 sta ${A8(8 * m + 2)}
 lda $df1d
 sta ${A8(8 * m + 3)}
 lda $df1c
 sta ${A8(8 * m + 5)}
 lda #$02
 sta $df1c
${WAIT_IDLE(`bf${m}`)}`).join("\n");
  const variants = [
    { addr: 0xe0, pre: "", push: "$01", post: "" },
    { addr: 0xe1, pre: "", push: "$01", post: " lda #$20\n sta $df1c\n" },
    { addr: 0xe2, pre: " lda #$20\n sta $df1c\n", push: "$01", post: "" },
  ].map((v, i) => ` ${WAIT_IDLE(`vi${i}`)}
${cmd}${v.pre} lda #${v.push}
 sta $df1c
${WAIT_NOT_BUSY(`vn${i}`)}
${v.post} lda $df1d
 sta $c8${v.addr.toString(16)}
 lda #$02
 sta $df1c
${WAIT_IDLE(`vf${i}`)}`).join("\n");
  const body = ` lda #<irqh
 sta $0314
 lda #>irqh
 sta $0315
 lda #<nmih
 sta $0318
 lda #>nmih
 sta $0319
 lda #0
 sta $c8f0
 sta $c8f1
${modes}
${variants}`;
  const data = `irqh: lda $df1d
 cmp #$49
 bne irqx
 inc $c8f1
 lda $c8f2
 beq iackE
 cmp #1
 beq iackF
 lda #$02
 sta $df1c
 jmp irqx
iackE: lda $df1e
 jmp irqx
iackF: lda $df1f
irqx: jmp $ea31
nmih: inc $c8f0
 rti
`;
  return labProgram({ body, data });
}

export function evaluateIrq(m) {
  const c = [];
  const modes = [0, 1, 2].map((i) => ({ first: m[8 * i], second: m[8 * i + 1], entries: m[8 * i + 2], after: m[8 * i + 3], stateBefore: m[8 * i + 4] }));
  const named = ["a read of $DF1E", "a read of $DF1F", "DATA_ACC ($02)"];
  c.push(["PUSH_CMD with $20 ($21): $DF1D reads $49 in data-last state and stays $49 until the IRQ is acknowledged", modes.every((x) => x.first === 0x49 && x.second === 0x49 && (x.stateBefore & 0x30) === 0x20), JSON.stringify(modes.map((x) => [hex(x.first), hex(x.second), hex(x.stateBefore)])), ["UCI-026", "UCI-030", "UCI-009"]]);
  c.push(["the IRQ handler is entered once (IRQ, not NMI) and the NMI handler is not entered", modes.every((x) => x.entries === 1) && m[0xf0] === 0, `handler entries ${modes.map((x) => x.entries)}, NMI ${m[0xf0]}`, "UCI-028"]);
  c.push([`${named.join(", ")} each clear the IRQ ($DF1D reads $C9 again)`, modes.every((x) => x.after === 0xc9), JSON.stringify(modes.map((x) => hex(x.after))), "UCI-029"]);
  c.push(["without $20 in the PUSH_CMD write there is no IRQ: $20 after the push, or before it, leaves $DF1D at $C9", m[0xe0] === 0xc9 && m[0xe1] === 0xc9 && m[0xe2] === 0xc9, JSON.stringify([m[0xe0], m[0xe1], m[0xe2]].map((x) => hex(x))), "UCI-027"]);
  return c;
}

// ---- Program C: register trace ------------------------------------------------------------------------------------
// Results at $C800: 00 idle $DF1C, 01 $DF1E in idle, 02 $DF1F in idle, 03 $DF1C right after PUSH_CMD, 04 $DF1C after busy,
// 05 count of $DF1E reads while bit 7, 06 $DF1C after them, 07 count of $DF1F reads while bit 6, 08 $DF1C after them,
// 09 $DF1C after DATA_ACC, 0A $DF1C after ABORT in data-last, 0B $DF1E then, 0C $DF1C when ABORT_P cleared, 0D first
// response byte of the next IDENTIFY, 0E $DF1C after DATA_ACC in data-more, 0F state after that block, 10 first byte after
// `inc $DF1C`, 11 state after it, 12 first byte after an indexed store to $DF1E (dummy read), 13 after an absolute store,
// 14 $DF1C after PUSH in data-last (ERROR), 15 after CLR_ERR.  Response bytes at $C900.., status bytes at $C980...
const IDENT_BYTES = (tag) => ` lda #1
 sta $df1d
 sta $df1d
${WAIT_IDLE(`${tag}i`)}`;
export function programC() {
  const push = (tag, at) => ` lda #$01
 sta $df1c
${at !== undefined ? ` lda $df1c\n sta ${A8(at)}\n` : ""}${WAIT_NOT_BUSY(tag)}`;
  const body = ` lda $df1c
 sta ${A8(0)}
 lda $df1e
 sta ${A8(1)}
 lda $df1f
 sta ${A8(2)}
 lda #1
 sta $df1d
 sta $df1d
${push("c1", 3)}
${WAIT_BUSY_CLEAR("c1b", A8(0x17))}
 lda $df1c
 sta ${A8(4)}
 ldy #0
rr: lda $df1c
 bpl rrd
 lda $df1e
 sta $c900,y
 iny
 cpy #64
 bne rr
rrd: sty ${A8(5)}
 lda $df1c
 sta ${A8(6)}
 ldy #0
rs: lda $df1c
 and #$40
 beq rsd
 lda $df1f
 sta $c980,y
 iny
 cpy #64
 bne rs
rsd: sty ${A8(7)}
 lda $df1c
 sta ${A8(8)}
 lda #$02
 sta $df1c
 lda $df1c
 sta ${A8(9)}
${WAIT_IDLE("c2")}
 lda #1
 sta $df1d
 sta $df1d
${push("c3")}
 lda #$04
 sta $df1c
 lda $df1c
 sta ${A8(0xa)}
 lda $df1e
 sta ${A8(0xb)}
${UCI_ABORT_DONE("c4")}
 lda $df1c
 sta ${A8(0xc)}
 lda #1
 sta $df1d
 sta $df1d
${push("c5")}
 lda $df1e
 sta ${A8(0xd)}
 lda #$02
 sta $df1c
${WAIT_IDLE("c6")}
${SEND_TABLE("rc", "cdroot", 4)}${push("ka")}
 jsr drain
 lda #$02
 sta $df1c
${WAIT_IDLE("kb")}
${SEND_TABLE("ro", "opendir", 2)}${push("kc")}
 jsr drain
 lda #$02
 sta $df1c
${WAIT_IDLE("kd")}
${SEND_TABLE("rr2", "readdir", 2)}${push("c7")}
 lda $df1c
 sta ${A8(0x16)}
 jsr drain
 lda #$02
 sta $df1c
 lda $df1c
 sta ${A8(0xe)}
${WAIT_NOT_BUSY("c8")}
 lda $df1c
 sta ${A8(0xf)}
${UCI_RECOVER("c9")}
${UCI_ABORT_DONE("ca")}
 lda #1
 sta $df1d
 sta $df1d
 lda $df1c
 sta $c8fe
 inc $df1c
${WAIT_NOT_BUSY("cb")}
 ldx #0
 ldy #0
cbv: lda $df1c
 bmi cbvd
 dex
 bne cbv
 dey
 bne cbv
cbvd: lda $df1c
 sta ${A8(0x11)}
 lda $df1e
 sta ${A8(0x10)}
 lda #$02
 sta $df1c
${WAIT_IDLE("cc")}
 lda #1
 sta $df1d
 sta $df1d
${push("cd")}
 ldx #$1e
 sta $df00,x
 lda $df1e
 sta ${A8(0x12)}
 lda #$02
 sta $df1c
${WAIT_IDLE("ce")}
 lda #1
 sta $df1d
 sta $df1d
${push("cf")}
 sta $df1e
 lda $df1e
 sta ${A8(0x13)}
 lda #1
 sta $df1c
 lda $df1c
 sta ${A8(0x14)}
 lda #$08
 sta $df1c
 lda $df1c
 sta ${A8(0x15)}
${UCI_RECOVER("cg")}
${UCI_ABORT_DONE("ch")}`;
  const data = `${DRAIN_ROUTINE}cdroot:\n${commandBytes([1, 0x11, 0x2f, 0])}\nopendir:\n${commandBytes([1, 0x13])}\nreaddir:\n${commandBytes([1, 0x14])}\n`;
  return labProgram({ body, data });
}

/** Polls of the wait after the busy wait that still saw CMD_BUSY set (16 bit at index $17). */
export const busyPolls = (m) => m[0x17] | (m[0x18] << 8);

export function evaluateRegisters(m) {
  const c = [];
  const s = (i) => m[i];
  c.push(["in idle STATE is 0 and neither DATA_AV nor STAT_AV is set; $DF1E and $DF1F read $00 without data", (s(0) & 0xf0) === 0 && s(1) === 0 && s(2) === 0, `${hex(s(0))} ${hex(s(1))} ${hex(s(2))}`, ["UCI-018", "UCI-036"]]);
  c.push(["right after PUSH_CMD the status reads STATE busy with CMD_BUSY set", (s(3) & 0x31) === 0x11, hex(s(3)), ["UCI-018", "UCI-033"]]);
  c.push(["the wait for CMD_BUSY to clear in data-last ended before its bound of 65536 polls", busyPolls(m) < 0xffff, `${busyPolls(m)} polls saw CMD_BUSY set`, ["UCI-018", "UCI-033"]]);
  c.push(["in data-last STATE is $20, DATA_AV (bit 7) and STAT_AV (bit 6) are set and CMD_BUSY is clear", (s(4) & 0xf1) === 0xe0, hex(s(4)), ["UCI-033", "UCI-036"]]);
  const resp = Buffer.from(m.subarray(0x100, 0x100 + s(5))).toString("latin1"), stat = Buffer.from(m.subarray(0x180, 0x180 + s(7))).toString("latin1");
  c.push(["$DF1E returns the 20 response bytes while DATA_AV is set, then DATA_AV clears and STAT_AV stays set", resp === "ULTIMATE-II DOS V1.2" && (s(6) & 0xc0) === 0x40, JSON.stringify({ resp, status: hex(s(6)) }), ["UCI-020", "UCI-036"]]);
  c.push(["$DF1F returns the status bytes while STAT_AV is set, then STAT_AV clears", stat === "00,OK" && (s(8) & 0xc0) === 0 && (s(8) & 0x30) === 0x20, JSON.stringify({ stat, status: hex(s(8)) }), ["UCI-021", "UCI-036"]]);
  c.push(["DATA_ACC ($02) in data-last returns STATE to idle", (s(9) & 0x30) === 0, hex(s(9)), ["UCI-023", "UCI-038"]]);
  c.push(["ABORT ($04) in data-last: ABORT_P (bit 2) set, DATA_AV and STAT_AV clear, $DF1E reads $00", (s(0xa) & 0xc4) === 0x04 && s(0xb) === 0, `${hex(s(0xa))} ${hex(s(0xb))}`, ["UCI-024", "UCI-033", "UCI-036"]]);
  c.push(["after the abort ABORT_P clears, STATE is idle, and the next IDENTIFY answers 'U'", (s(0xc) & 0x3f) === 0 && s(0xd) === 0x55, `${hex(s(0xc))} ${hex(s(0xd))}`, "UCI-024"]);
  c.push(["DATA_ACC in data-more (STATE $30 after the first READ_DIR block): STATE busy with DATA_ACC (bit 1) set, then the next block", (s(0x16) & 0x30) === 0x30 && (s(0xe) & 0x33) === 0x12 && (s(0xf) & 0x20) !== 0, `first block ${hex(s(0x16))}, after DATA_ACC ${hex(s(0xe))}, then ${hex(s(0xf))}`, ["UCI-023", "UCI-033", "UCI-038"]]);
  c.push(["PUSH_CMD while STATE is not idle sets ERROR (bit 3); CLR_ERR ($08) clears it", (s(0x14) & 0x08) !== 0 && (s(0x15) & 0x08) === 0, `${hex(s(0x14))} ${hex(s(0x15))}`, "UCI-025"]);
  c.push(["inc $DF1C writes the old status $00 and then $01: it pushes the command that was waiting, so reads of $DF1C are not control values", s(0xfe) === 0 && s(0x10) === 0x55, `status before ${hex(s(0xfe))}, first response byte ${hex(s(0x10))}`, ["UCI-039", "UCI-018"]]);
  c.push(["an indexed store to $DF1E reads it first and advances the response pointer ('L' instead of 'U'); an absolute store does not", s(0x12) === 0x4c && s(0x13) === 0x55, `indexed ${hex(s(0x12))}, absolute ${hex(s(0x13))}`, "UCI-040"]);
  return c;
}

// ---- Program D: DMA and TRIGGER ----------------------------------------------------------------------------------
// Four variants send OPEN_TCP to 192.0.2.1 (TEST-NET-1: nobody answers, the command stays busy for seconds). Samples (4 bytes) at $C800 + 16 i: before the write to $DF1C, right after it, then
// after the command (variant 0: PUSH_CMD $01; 1: $81; 2: $41 then a write to $FF00; 3: $80 and $40 written alone, then $01).
export function programD() {
  const send = (tag) => `${SEND_TABLE(tag, "echo", 13)}\n`;
  const v = (i, push, between) => `${WAIT_IDLE(`di${i}`)}
${send(`ds${i}`)}${SAMPLE(A8(16 * i))} lda #${push}
 sta $df1c
${SAMPLE(A8(16 * i + 4))}${between}${WAIT_NOT_BUSY(`dn${i}`)}
${SAMPLE(A8(16 * i + 8))} lda #$02
 sta $df1c`;
  // Variant 3: $80 and $40 alone and a write to $FF00 between the first two samples, then a plain PUSH_CMD.
  const v3 = `${WAIT_IDLE("di3")}
${send("ds3")}${SAMPLE(A8(48))} lda #$80
 sta $df1c
 lda #$40
 sta $df1c
 sta $ff00
${SAMPLE(A8(52))} lda #$01
 sta $df1c
${WAIT_NOT_BUSY("dn3")}
${SAMPLE(A8(56))} lda #$02
 sta $df1c`;
  const body = `${TIMERS_ON}
${v(0, "$01", "")}
${v(1, "$81", "")}
${v(2, "$41", `${SAMPLE(A8(16 * 2 + 12))} lda #0\n sta $ff00\n${SAMPLE(A8(0x80))}`)}
${v3}
${WAIT_IDLE("dz")}`;
  const data = `echo:\n${commandBytes([0x03, 0x07, 0x50, 0x00, ...ascii("192.0.2.1")])}\n`;
  return labProgram({ body, data });
}

/** Evaluate the samples of program D. */
export function evaluateFreeze(m) {
  const smp = (at) => m.subarray(at, at + 4);
  const dur = (i) => ({ push: elapsed(smp(16 * i), smp(16 * i + 4)), rest: elapsed(smp(16 * i + 4), smp(16 * i + 8)) });
  const v = [0, 1, 2, 3].map(dur);
  v[3].push = elapsed(smp(48), smp(52));
  const ref = v[0].push + v[0].rest; // command duration as seen with PUSH_CMD $01
  const c = [];
  // A CPU that runs on spends a few hundred cycles on the instructions between two samples (each access to the cartridge
  // port takes wait states), far below 1 % of a command of seconds; a frozen CPU waits for the command. Mechanism: DMA freezes the CPU at once, so the instructions after the write to $DF1C resume when the command is done
  // (the stall covers most of the command time and nothing is left to wait for); without it they run at once.
  c.push(["precondition: the command takes long enough to measure a stall", ref > 1_000_000, `reference ${ref}`]);
  c.push(["PUSH_CMD $01 does not stop the CPU: the next instructions run in a few cycles while the command is busy", v[0].push < ref / 100, JSON.stringify(v[0]) + ` reference ${ref}`, "UCI-031"]);
  c.push(["PUSH_CMD $81 (DMA) stops the CPU at once until the command is done", v[1].push >= ref / 2 && v[1].rest < ref / 4, JSON.stringify(v[1]) + ` reference ${ref}`, "UCI-031"]);
  const trig = { before: elapsed(smp(16 * 2 + 4), smp(16 * 2 + 12)), atWrite: elapsed(smp(16 * 2 + 12), smp(0x80)), rest: v[2].rest };
  c.push(["PUSH_CMD $41 (TRIGGER) runs the CPU until the write to $FF00 and stops it there until the command is done", v[2].push < ref / 100 && trig.atWrite >= ref / 2, JSON.stringify(trig) + ` reference ${ref}`, "UCI-031"]);
  c.push(["$80 and $40 written alone, without PUSH_CMD, and a write to $FF00 do not stop the CPU", v[3].push < ref / 100, JSON.stringify(v[3]), "UCI-031"]);
  return { checks: c, observed: { variants: v, reference: ref, trigger: trig } };
}

// ---- Program E: a command that runs longer than any C64 timeout ---------------------------------------------------
// OPEN_TCP to 192.0.2.1 (TEST-NET-1, nobody answers) with interrupts enabled. $C800: 00-03 timer sample before,
// 04 jiffy before, 05 $DF1C after 10 jiffies, 06 jiffy then, 07 $DF1C after a PUSH_CMD while busy, 08 after CLR_ERR,
// 09 $DF1C at the end, 0A response count, 0B status count; 10-13 timer sample at the end; status text at $C900.
export function programE() {
  const body = `${SEND_TABLE("es", "tcp", 13)}${TIMERS_ON}${SAMPLE(A8(0))}
 lda $a2
 sta ${A8(4)}
 lda #$01
 sta $df1c
 cli
 lda $a2
 clc
 adc #10
 sta $c8f3
ew: lda $a2
 cmp $c8f3
 bne ew
 lda $df1c
 sta ${A8(5)}
 lda $a2
 sta ${A8(6)}
 lda #$01
 sta $df1c
 lda $df1c
 sta ${A8(7)}
 lda #$08
 sta $df1c
 lda $df1c
 sta ${A8(8)}
 lda $a2
 sta $f4
 lda $a1
 sta $f5
 clc
 lda $f4
 adc #$60
 sta $f4
 lda $f5
 adc #$09
 sta $f5
eb: lda $df1c
 and #$30
 cmp #$10
 bne ebd
 lda $a2
 cmp $f4
 lda $a1
 sbc $f5
 bcc eb
ebd: sei
${SAMPLE(A8(0x10))} lda $df1c
 sta ${A8(9)}
 ldy #0
er: lda $df1c
 bpl erd
 lda $df1e
 iny
 bne er
erd: sty ${A8(0xa)}
 ldy #0
es2: lda $df1c
 and #$40
 beq esd
 lda $df1f
 sta $c900,y
 iny
 cpy #64
 bne es2
esd: sty ${A8(0xb)}
 lda #$02
 sta $df1c
${WAIT_IDLE("ei")}`;
  const data = `tcp:\n${commandBytes([0x03, 0x07, 0x50, 0x00, ...ascii("192.0.2.1")])}\n`;
  return labProgram({ body, data });
}

export function evaluateSlow(m) {
  const smp = (at) => m.subarray(at, at + 4);
  const cycles = elapsed(smp(0), smp(0x10));
  const status = Buffer.from(m.subarray(0x100, 0x100 + Math.min(64, m[0xb]))).toString("latin1");
  const c = [];
  // The connect to an address that does not answer takes the TCP connect time of the Ultimate (seconds), far above the
  // 1 s a poll loop of a game would allow; the status stays busy and the C64 sees no timeout.
  c.push(["a TCP connect to an address that does not answer keeps the command busy for seconds and ends with a status, not a timeout", (m[5] & 0x30) === 0x10 && cycles > 1_000_000 && status.startsWith("11,"), JSON.stringify({ stateAfter10Jiffies: hex(m[5]), cycles, status }), "UCI-055"]);
  c.push(["the KERNAL IRQ handler keeps running while the command is in flight (the jiffy clock advances by 10)", ((m[6] - m[4]) & 255) >= 10, `${m[4]} -> ${m[6]}`, "UCI-056"]);
  c.push(["a PUSH_CMD while a command is in flight sets ERROR and does not start a second command; the first command's status arrives", (m[7] & 0x08) !== 0 && (m[8] & 0x08) === 0 && status.startsWith("11,"), `${hex(m[7])} ${hex(m[8])} ${status}`, "UCI-056"]);
  return { checks: c, observed: { cycles, status } };
}

export default {
  assertions: ["A:UCI-009", "A:UCI-018", "A:UCI-020", "A:UCI-021", "A:UCI-022", "A:UCI-023", "A:UCI-024", "A:UCI-025", "A:UCI-026", "A:UCI-027", "A:UCI-028", "A:UCI-029", "A:UCI-030", "A:UCI-031", "A:UCI-033", "A:UCI-036", "A:UCI-037", "A:UCI-038", "A:UCI-039", "A:UCI-040", "A:UCI-041", "A:UCI-044", "A:UCI-049", "A:UCI-050", "A:UCI-053", "A:UCI-055", "A:UCI-056"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI registers and exchange: status and data registers, PUSH_CMD, DATA_ACC, ABORT, CLR_ERR, completion IRQ, DMA and TRIGGER, no-reply flag, target mask, block sizes, string termination, ASCII names, slow commands",
  timeoutMs: 300000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const add = (checks) => { for (const [k, ok, detail, ids] of checks) ctx.check(k, ok, detail, ids); };
    try {
      const tableMem = await runLab(ctx, programA(), { from: 0xc000, length: TABLE.length * 128, artifact: "table.bin" });
      const table = readTable(tableMem);
      ctx.observe("table", Object.fromEntries(Object.entries(table).map(([k, s]) => [k, { state: hex(s.afterBusy & 0x30), resp: s.resp.slice(0, 40), respCount: s.respCount, status: s.status, blocks: s.blocks }])));
      add(evaluateTable(table));
      const irq = await runLab(ctx, programB(), { artifact: "irq.bin" });
      ctx.observe("irq", { modes: [0, 1, 2].map((i) => [...irq.subarray(8 * i, 8 * i + 6)].map((b) => hex(b))), plain: [0xe0, 0xe1, 0xe2].map((i) => hex(irq[i])), nmi: irq[0xf0] });
      add(evaluateIrq(irq));
      const regs = await runLab(ctx, programC(), { artifact: "registers.bin" });
      ctx.observe("registers", [...regs.subarray(0, 0x16)].map((b) => hex(b)));
      ctx.observe("busyPollsInDataLast", busyPolls(regs));
      add(evaluateRegisters(regs));
      // First poll after 85 s: the program sends four OPEN_TCP to 192.0.2.1, each ending at the lwIP connect timeout
        // (18.0 to 18.3 s measured, UCI-155 on the U64, three runs), so at most 4 x 18.3 s = 73.2 s, plus the 50-frame start
        // wait (1 s) and the program start (about 2 s): 76.2 s. 85 s leaves 8.8 s (12 %).
        // Only the U64 timeouts were measured (3 runs); the connect timeout is the same lwIP code on the other builds that have public
        // source, and the C64U 1.2.1 and U2+L runs ended inside the 85 s (observed, not a bound).
        // No REST read happens before it, because a read while the bus is frozen times out on the U2.
        const dma = await runLab(ctx, programD(), { artifact: "freeze.bin", firstDelayMs: 85000, timeoutMs: 180000 });
      const fz = evaluateFreeze(dma);
      ctx.observe("freeze", fz.observed);
      add(fz.checks);
      const slow = await runLab(ctx, programE(), { artifact: "slow.bin", timeoutMs: 120000 });
      const sl = evaluateSlow(slow);
      ctx.observe("slowCommand", sl.observed);
      add(sl.checks);
    } finally {
      ftpQuote(HOSTS[ctx.target], `DELE ${TEMP_FILE}`);
    }
  },
};
