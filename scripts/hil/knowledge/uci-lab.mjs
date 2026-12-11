// Building blocks for the UCI knowledge cases that need more than the command table of uciProgram: free-form 6502
// bodies with a bounded start-up, a bounded wait for idle, CIA 2 timer sampling, and a runner that loads the program,
// waits for the end marker and reads the result area. Every wait in the generated code is bounded.
import { BASIC_STUB } from "./device.mjs";
import { FRAMES_50, UCI_ABORT_DONE, UCI_RECOVER, UCI_ROUTINE, UCI_ZP, parseSlot, uciProgram } from "./uci-asm.mjs";

export const hex = (b, w = 2) => `$${Number(b).toString(16).toUpperCase().padStart(w, "0")}`;

/**
 * Program with `body` run after the start-up of uciProgram (50 frames, recovery, ABORT_P wait). `data` holds labels
 * and tables. The body must not use $C000-$C7FF (uciProgram slots) unless it calls `uci`; results go to $C800 and up.
 * $CFFF = $A5 marks the end.
 */
export function labProgram({ body, data = "", recover = true }) {
  return `${BASIC_STUB}${UCI_ZP}
start: sei
 lda #0
 sta $cfff
${recover ? `${FRAMES_50}\n${UCI_RECOVER("rcv")}\n${UCI_ABORT_DONE("rcw")}` : ""}
${body}
 lda #$a5
 sta $cfff
lhang: jmp lhang
${UCI_ROUTINE}
${data}
`;
}

/** Wait (bounded by 65536 polls) until STATE of $DF1C is idle. */
export const WAIT_IDLE = (tag) => ` ldx #0
 ldy #0
${tag}: lda $df1c
 and #$30
 beq ${tag}d
 dex
 bne ${tag}
 dey
 bne ${tag}
${tag}d:`;

/**
 * Wait (bounded by 65536 polls) until CMD_BUSY (bit 0 of $DF1C) is clear, and count the polls that saw it set in the
 * 16-bit counter at `countAt` (the caller clears it first). The public firmware accepts the command (clears CMD_BUSY)
 * before it copies the reply (at most 895 + 255 bytes) and validates it (CommandInterface::reply_to_command,
 * copy_result), so a data STATE should never show CMD_BUSY; once a C64U read it (status $61). The bound is a limit,
 * not an estimate of the copy time: one poll takes at least 12 cycles (about 12 microseconds), so the bound is at
 * least 0.78 s, far above any copy of 1150 bytes. When it is reached the following read still shows the busy bit, and
 * the caller's check fails. The count is recorded so that a busy read is visible in the ledger, not hidden.
 */
export const WAIT_BUSY_CLEAR = (tag, countAt) => ` ldx #0
 ldy #0
${tag}: lda $df1c
 and #$01
 beq ${tag}d
${countAt ? ` inc ${countAt}
 bne ${tag}c
 inc ${countAt}+1
${tag}c:` : ""} dex
 bne ${tag}
 dey
 bne ${tag}
${tag}d:`;

/** Wait (bounded by 2^24 polls) while STATE is busy ($10). */
export const WAIT_NOT_BUSY = (tag) => ` ldx #0
 ldy #0
 lda #0
 sta $f6
${tag}: lda $df1c
 and #$30
 cmp #$10
 bne ${tag}d
 dex
 bne ${tag}
 dey
 bne ${tag}
 inc $f6
 lda $f6
 cmp #$40
 bne ${tag}
${tag}d:`;

/** Write the bytes of the table at `label` ($00 length marker is not used: `len` bytes) to $DF1D. */
export const SEND_TABLE = (tag, label, len) => {
  let out = "";
  for (let off = 0, k = 0; off < len; off += 256, k++) {
    const n = Math.min(256, len - off);
    out += ` ldx #0
${tag}${k}: lda ${label}+${off},x
 sta $df1d
 inx
${n < 256 ? ` cpx #${n}\n` : ""} bne ${tag}${k}
`;
  }
  return out;
};

/** Start CIA 2 timer A (latch $FFFF) and timer B counting its underflows: a 32-bit down counter of phi2 cycles. */
export const TIMERS_ON = ` lda #0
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
`;

/**
 * Store the four timer bytes (TA lo, TA hi, TB lo, TB hi) at `addr`. The first read comes 4 cycles after the
 * previous instruction, so the sample is taken as soon as the CPU runs again.
 */
let sampleN = 0;
export const SAMPLE = (addr) => {
  const t = `sm${sampleN++}`;
  // TB lo is read before and after TA: a TA underflow between the reads changes it, and the sample is taken again.
  return ` ${t}: lda $dd06
 sta $f3
 lda $dd04
 sta ${addr}
 lda $dd05
 sta ${addr}+1
 lda $dd06
 cmp $f3
 bne ${t}
 sta ${addr}+2
 lda $dd07
 sta ${addr}+3
`;
};

/** Read and drop the response and status bytes of the block in the data state (at most 256 each). */
export const DRAIN = ` jsr drain
`;
export const DRAIN_ROUTINE = `drain: ldy #0
dr1: lda $df1c
 bpl dr2
 lda $df1e
 iny
 bne dr1
dr2: ldy #0
dr3: lda $df1c
 and #$40
 beq dr4
 lda $df1f
 iny
 bne dr3
dr4: rts
`;

/** Elapsed phi2 cycles from sample `a` to sample `b` (four bytes each, as stored by SAMPLE; the timers count down). */
export function elapsed(a, b) {
  const t = (s) => (65535 - (s[2] | (s[3] << 8))) * 65536 + (65535 - (s[0] | (s[1] << 8)));
  return t(b) - t(a);
}

/** Load a program, wait for the end marker and return the result area as one buffer starting at `from`. */
export async function runLab(ctx, src, { from = 0xc800, length = 0x400, timeoutMs = 90000, firstDelayMs = 1500, artifact } = {}) {
  await ctx.runPrg(src);
  await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs, timeoutMs });
  const mem = await ctx.readmem(from, length);
  if (artifact) ctx.artifact(artifact, mem);
  return mem;
}

/** Latin-1 text of bytes up to the first NUL or `n` bytes. */
export const text = (buf, at, n) => Buffer.from(buf.subarray(at, at + n)).toString("latin1");

/**
 * Send up to 24 commands in one program and return the parsed slots by label. An entry is [label, bytes] or
 * { label, bytes, after } (`after` is assembler run after that command, see uciProgram). Commands of one group share
 * the state of the interface and of the Ultimate (current directory, handles); the next group starts after a reset.
 */
export async function runGroup(ctx, entries, { timeoutMs = 90000, ...opts } = {}) {
  const cmds = entries.map((e) => (Array.isArray(e) ? { label: e[0], bytes: e[1] } : e));
  await ctx.runPrg(uciProgram(cmds.map((c) => (c.after ? { bytes: c.bytes, after: c.after } : c.bytes)), { stub: BASIC_STUB, ...opts }));
  await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs });
  const mem = await ctx.readmem(0xc000, cmds.length * 128);
  return Object.fromEntries(cmds.map((c, i) => [c.label, parseSlot(mem.subarray(i * 128, i * 128 + 128))]));
}

/** Compare one slot with expectations { status (string or RegExp), resp (string or RegExp), state, respCount, statusHex }; returns problems. */
export function mismatch(slot, exp) {
  const bad = [];
  const eq = (got, want) => (want instanceof RegExp ? want.test(got) : got === want);
  if (slot.timeout) bad.push("timeout");
  if (exp.status !== undefined && !eq(slot.status, exp.status)) bad.push(`status "${slot.status}"`);
  if (exp.resp !== undefined && !eq(slot.resp, exp.resp)) bad.push(`response "${slot.resp}"`);
  if (exp.statusHex !== undefined && slot.statusHex !== exp.statusHex) bad.push(`status bytes ${slot.statusHex}`);
  if (exp.respCount !== undefined && slot.respCount !== exp.respCount) bad.push(`${slot.respCount} response bytes`);
  if (exp.state !== undefined && (slot.afterBusy & 0x30) !== exp.state) bad.push(`state ${hex(slot.afterBusy & 0x30)}`);
  return bad;
}
