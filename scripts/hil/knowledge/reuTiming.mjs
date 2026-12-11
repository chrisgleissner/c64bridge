// Program and decoder of the case reu-timing. CIA 2 timer A counts PHI2 ticks at 1 MHz whatever the CPU speed, so it is the
// clock for REU transfers and for the CPU speed itself (a loop of known CPU cycles).
import { bytesAt, dma, hex, reuProgram } from "./reuProgram.mjs";

export const LENGTHS = [1000, 2000];
/** Commands measured: name, $DF01 value, C64 address, REU address. */
export const COMMANDS = [
  { name: "stash", cmd: 0x90, c64: 0x2000, reu: 0x020000 },
  { name: "fetch", cmd: 0x91, c64: 0x4000, reu: 0x020000 },
  { name: "verify", cmd: 0x93, c64: 0x2000, reu: 0x020000 },
  { name: "swap", cmd: 0x92, c64: 0x4000, reu: 0x030000 },
];
export const SLOT = 0xc000; // 8 bytes per experiment: t0 hi, t0 lo, t1 hi, t1 lo, status after, 3 unused
export const LEN_BYTES = 0x100;
export const CAL = 0xc0f0; // calibration: timer value after 1279 CPU cycles (hi, lo)
export const CAL_CYCLES = 1281; // ldx #0 (2), 255 x (dex 2 + bne taken 3), dex 2 + bne not taken 2 = 1281 CPU cycles
export const PAL_LINE = 63;
/** Experiment k: commands in order, each with every length, then the screen-on fetch of 1000 bytes. */
export const experiments = () => [...COMMANDS.flatMap((c) => LENGTHS.map((n) => ({ ...c, n, screen: false }))), { ...COMMANDS[1], n: 1000, screen: true }];

/** Read CIA 2 timer A consistently into $addr (hi) and $addr+1 (lo). */
const readTimer = (addr, tag) => `${tag}: lda $dd05
 ldx $dd04
 cmp $dd05
 bne ${tag}
 sta $${hex(addr, 4)}
 stx $${hex(addr + 1, 4)}`;

/** The program. `waitFrames`: frames to wait before the measurements (the forced 1 MHz window of a started program). */
export function timingProgram({ waitFrames }) {
  const exps = experiments();
  const frame = (tag) => ` lda $d012
${tag}a: cmp $d012
 beq ${tag}a
${tag}b: lda $d012
 bne ${tag}b`;
  const body = exps.map((e, k) => `${e.screen ? ` lda #$1b
 sta $d011
sy${k}: lda $d011
 bmi sy${k}
 lda $d012
 cmp #56
 bne sy${k}` : ""}
${dma({ cmd: 0x00, c64: e.c64, reu: e.reu, len: e.n })}
 lda #$11
 sta $dd0e
${readTimer(SLOT + 8 * k, `t0${k}`)}
 lda #$${hex(e.cmd)}
 sta $df01
 lda $df00
 sta $${hex(SLOT + 8 * k + 4, 4)}
${readTimer(SLOT + 8 * k + 2, `t1${k}`)}
${e.screen ? ` lda #$0b
 sta $d011` : ""}`).join("\n");
  return reuProgram(` lda #$7f
 sta $dd0d
 lda $dd0d
 lda #$0b
 sta $d011
 lda #0
 sta $dd0e
 lda #$ff
 sta $dd04
 sta $dd05
 ldy #${waitFrames & 255}
 ldx #${waitFrames >> 8}
wf: ${frame("wr")}
 dey
 bne wf
 cpx #0
 beq wd
 dex
 jmp wf
wd:
 lda #$11
 sta $dd0e
 ldx #0
cal: dex
 bne cal
${readTimer(CAL, "ct")}
${bytesAt(0x2000, [1, 2, 3, 4])}
${body}`);
}

const word = (m, a) => (m[a - SLOT] << 8) | m[a - SLOT + 1];
/** Decode the result block: speed (CPU cycles per PHI2 tick), per experiment ticks and status. */
export function decodeTiming(mem) {
  const calTicks = (0xffff - word(mem, CAL)) & 0xffff;
  const speed = CAL_CYCLES / calTicks;
  const rows = experiments().map((e, k) => {
    const t0 = word(mem, SLOT + 8 * k), t1 = word(mem, SLOT + 8 * k + 2);
    return { ...e, ticks: (t0 - t1) & 0xffff, status: mem[SLOT + 8 * k + 4 - SLOT] };
  });
  return { calTicks, speed, rows };
}

/**
 * Per-command cost: slope in PHI2 ticks per byte between the two lengths (the fixed overhead cancels), CPU cycles per byte
 * (slope x speed) and bytes per tick.
 */
export function costs(t) {
  const out = {};
  for (const c of COMMANDS) {
    const [a, b] = LENGTHS.map((n) => t.rows.find((r) => r.name === c.name && r.n === n && !r.screen));
    const slope = (b.ticks - a.ticks) / (b.n - a.n);
    out[c.name] = { slope, cyclesPerByte: slope * t.speed, bytesPerTick: 1 / slope, ticks: [a.ticks, b.ticks], linesPer1000: (slope * 1000) / PAL_LINE, statusAfter: [a.status, b.status] };
  }
  const on = t.rows.find((r) => r.screen), off = t.rows.find((r) => r.name === "fetch" && r.n === 1000 && !r.screen);
  out.screen = { onTicks: on.ticks, offTicks: off.ticks };
  return out;
}
