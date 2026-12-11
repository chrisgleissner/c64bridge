// Helpers for the Ultimate Audio sampler cases: register lists, a table-driven 6510 program that performs register
// writes and reads on request of the host, and signal analysis of the UDP audio stream.
import { BASIC_STUB } from './device.mjs';

export const voiceAddress = (n, offset = 0) => 0xdf20 + 32 * n + offset;
export const REU_BASE = 0x1000000;
const TICK = 6.25e6;
/** k of the period formula per target (data/ultimate/hardware.md): U64 3/4, C64U 1/2, U2 and U2+L 1. */
export const PRESCALE = { u64: 0.75, c64u: 0.5, u2: 1 };

/** Ticks of 6.25 MHz per sample: divider + 1 + f k, f = 1 for 8-bit data and 2 for 16-bit data. */
export const periodTicks = (divider, bits, target) => divider + 1 + (bits / 8) * PRESCALE[target];
/** Seconds that `length` samples take. */
export const playSeconds = (length, divider, bits, target) => (length * periodTicks(divider, bits, target)) / TICK;
export const playbackRate = (divider, bits, target) => TICK / periodTicks(divider, bits, target);

/**
 * Register writes [offset, value] of one voice in the order of the documented layout, control last. `regs`: control,
 * volume, pan, start (26 bit address), length (24 bit), divider (16 bit), repeatA, repeatB (24 bit each); a missing
 * field is not written. `controlFirst` is not offered: the documentation says to write every register before the control byte.
 */
export function voiceWrites(regs) {
  const w = [];
  const put = (o, v) => w.push([o, v & 255]);
  if (regs.volume !== undefined) put(0x01, regs.volume);
  if (regs.pan !== undefined) put(0x02, regs.pan);
  if (regs.start !== undefined) { put(0x04, Math.floor(regs.start / 2 ** 24)); put(0x05, regs.start >> 16); put(0x06, regs.start >> 8); put(0x07, regs.start); }
  if (regs.length !== undefined) { put(0x09, regs.length >> 16); put(0x0a, regs.length >> 8); put(0x0b, regs.length); }
  if (regs.divider !== undefined) { put(0x0e, regs.divider >> 8); put(0x0f, regs.divider); }
  if (regs.repeatA !== undefined) { put(0x11, regs.repeatA >> 16); put(0x12, regs.repeatA >> 8); put(0x13, regs.repeatA); }
  if (regs.repeatB !== undefined) { put(0x15, regs.repeatB >> 16); put(0x16, regs.repeatB >> 8); put(0x17, regs.repeatB); }
  if (regs.control !== undefined) put(0x00, regs.control);
  return w;
}

// Table interpreter: entries of four bytes at TABLE, run when the host writes 1 to GO; the program writes 0 to GO and
// increments DONE when the table has been executed. Operations: 0 write (lo, hi, value), 1 read (lo, hi) into the
// result area, 2 end, 4 REU address (lo, mid, hi), 5 REU length (lo, hi) and stash $4000 to the REU.
export const TABLE = 0x9000, RESULT = 0x8000, GO = 0xcf00, DONE = 0xcf01, READY = 0xcffe, DATA = 0x4000;

export const rigSource = () => `${BASIC_STUB}
start: sei
 lda #0
 sta $${GO.toString(16)}
 sta $${DONE.toString(16)}
 lda #$5a
 sta $${READY.toString(16)}
main: lda $${GO.toString(16)}
 beq main
 lda #<$${TABLE.toString(16)}
 sta $fb
 lda #>$${TABLE.toString(16)}
 sta $fc
 lda #<$${RESULT.toString(16)}
 sta $fd
 lda #>$${RESULT.toString(16)}
 sta $fe
next: ldy #0
 lda ($fb),y
 cmp #2
 beq finish
 cmp #0
 beq dowrite
 cmp #1
 beq doread
 cmp #4
 beq dostash1
 cmp #5
 beq dostash2
finish: jmp done
dowrite: jsr setptr
 iny
 lda ($fb),y
 ldy #0
 sta ($f7),y
 jmp advance
doread: jsr setptr
 ldy #0
 lda ($f7),y
 sta ($fd),y
 inc $fd
 bne advance
 inc $fe
 jmp advance
dostash1: ldy #1
 lda ($fb),y
 sta $df04
 iny
 lda ($fb),y
 sta $df05
 iny
 lda ($fb),y
 sta $df06
 jmp advance
dostash2: ldy #1
 lda ($fb),y
 sta $df07
 iny
 lda ($fb),y
 sta $df08
 lda #0
 sta $df02
 sta $df09
 sta $df0a
 lda #>$${DATA.toString(16)}
 sta $df03
 lda #$90
 sta $df01
advance: clc
 lda $fb
 adc #4
 sta $fb
 bcc next
 inc $fc
 jmp next
setptr: ldy #1
 lda ($fb),y
 sta $f7
 iny
 lda ($fb),y
 sta $f8
 rts
done: lda #0
 sta $${GO.toString(16)}
 inc $${DONE.toString(16)}
 jmp main
`;

/** Table bytes for operations [{ op: 'w'|'r', address, value } | { op: 'stash', reu, length }]. */
export function tableBytes(ops) {
  const out = [];
  for (const o of ops) {
    if (o.op === 'w') out.push(0, o.address & 255, o.address >> 8, o.value & 255);
    else if (o.op === 'r') out.push(1, o.address & 255, o.address >> 8, 0);
    else if (o.op === 'stash') out.push(4, o.reu & 255, (o.reu >> 8) & 255, (o.reu >> 16) & 255, 5, o.length & 255, (o.length >> 8) & 255, 0);
    else throw new Error(`unknown operation ${o.op}`);
  }
  out.push(2, 0, 0, 0);
  return Buffer.from(out);
}

/** Operations that write `voiceWrites(regs)` to voice n. */
export const voiceOps = (n, regs) => voiceWrites(regs).map(([o, v]) => ({ op: 'w', address: voiceAddress(n, o), value: v }));

// ---- signal analysis -------------------------------------------------------------------------------------------

/** Mean of a channel and its AC rms. */
export function meanRms(x) {
  let s = 0;
  for (const v of x) s += v;
  const mean = s / x.length;
  let q = 0;
  for (const v of x) q += (v - mean) ** 2;
  return { mean, rms: Math.sqrt(q / x.length) };
}

/** Number of steps between neighbouring samples whose size exceeds `threshold`, and the number of samples. */
export function jumps(x, threshold) {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (Math.abs(x[i] - x[i - 1]) > threshold) n++;
  return n;
}

/** Complex amplitude (re, im) of x at f Hz for sample rate fs: sum of x e^{-j w n} times 2 / N. */
export function complexAt(x, fs, f) {
  const w = (2 * Math.PI * f) / fs;
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) { re += x[i] * Math.cos(w * i); im -= x[i] * Math.sin(w * i); }
  return { re: (2 * re) / x.length, im: (2 * im) / x.length };
}

/** Phase of `b` minus phase of `a` at f Hz, in degrees from -180 to 180. */
export function phaseDifference(a, b, fs, f) {
  const pa = complexAt(a, fs, f), pb = complexAt(b, fs, f);
  let d = ((Math.atan2(pb.im, pb.re) - Math.atan2(pa.im, pa.re)) * 180) / Math.PI;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return d;
}

/** Peak frequency in [lo, hi] Hz by a fine scan of complexAt: { hz, amplitude }. */
export function scanPeak(x, fs, lo, hi, steps = 400) {
  let best = { hz: lo, amplitude: 0 };
  for (let k = 0; k <= steps; k++) {
    const f = lo + ((hi - lo) * k) / steps;
    const c = complexAt(x, fs, f), a = Math.hypot(c.re, c.im);
    if (a > best.amplitude) best = { hz: f, amplitude: a };
  }
  return best;
}

// ---- looped stereo buffer (converter fixture) -------------------------------------------------------------------

/** Signed PCM bytes after the `snd_pcm:` label of the fixture source (`.byte $xx,...` lines). */
export function fixturePcm(source) {
  const after = source.slice(source.indexOf('snd_pcm:') + 'snd_pcm:'.length);
  const out = [];
  for (const line of after.split('\n')) {
    const m = /^\s*\.byte\s+(.*)$/.exec(line);
    if (!m) { if (out.length) break; continue; }
    for (const t of m[1].split(',')) { const v = parseInt(t.trim().replace('$', ''), 16); out.push(v > 127 ? v - 256 : v); }
  }
  return out;
}

/** DFT line k of x (length N): sum of x[n] e^{-j 2 pi k n / N} as { re, im }. */
export function dftLine(x, k) {
  let re = 0, im = 0;
  for (let n = 0; n < x.length; n++) { re += x[n] * Math.cos((2 * Math.PI * k * n) / x.length); im -= x[n] * Math.sin((2 * Math.PI * k * n) / x.length); }
  return { re, im };
}

/** Expected line k of a looped interleaved stereo buffer: amplitudes and phase of right minus left in degrees. */
export function bufferLine(pcm, k) {
  const left = pcm.filter((_, i) => i % 2 === 0), right = pcm.filter((_, i) => i % 2 === 1);
  const l = dftLine(left, k), r = dftLine(right, k);
  let d = ((Math.atan2(r.im, r.re) - Math.atan2(l.im, l.re)) * 180) / Math.PI;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return { left: Math.hypot(l.re, l.im), right: Math.hypot(r.re, r.im), phaseDeg: d };
}

/** Line k of the stream: the strongest complex amplitude of the left channel within 1.5 % of k * loopHz, and the right channel at that frequency. */
export function streamLine(left, right, fs, loopHz, k) {
  const pk = scanPeak(left, fs, k * loopHz * 0.985, k * loopHz * 1.015, 300);
  const l = complexAt(left, fs, pk.hz), r = complexAt(right, fs, pk.hz);
  return { hz: pk.hz, left: Math.hypot(l.re, l.im), right: Math.hypot(r.re, r.im), phaseDeg: phaseDifference(left, right, fs, pk.hz) };
}

/**
 * Checks of the looped fixture stream against the buffer: `spectrum` (the two strongest lines of the left channel are 2 and
 * 3 times loopHz within 0.5 %, and line 3 relative to line 2 is the buffer DFT value within 10 %) and `stereo` (at lines 2
 * and 3 the right-to-left amplitude equals the buffer's within 10 % and the phase of right minus left within 11.25 degrees).
 */
export function fixtureAnalysis(left, right, fs, loopHz, pcm) {
  const lines = [1, 2, 3, 4, 5].map((k) => ({ k, stream: streamLine(left, right, fs, loopHz, k), buffer: bufferLine(pcm, k) }));
  const at = (k) => lines.find((l) => l.k === k);
  const strongest = [...lines].sort((a, b) => b.stream.left - a.stream.left).slice(0, 2).map((l) => l.k).sort();
  const lineErr = (k) => Math.abs(at(k).stream.hz / (k * loopHz) - 1);
  const rel = (k) => at(k).stream.left / at(2).stream.left / (at(k).buffer.left / at(2).buffer.left);
  const phaseErr = (k) => Math.abs(((at(k).stream.phaseDeg - at(k).buffer.phaseDeg + 540) % 360) - 180);
  const spectrum = pcm.length === 128 && JSON.stringify(strongest) === '[2,3]' && lineErr(2) < 0.005 && lineErr(3) < 0.005 && Math.abs(rel(3) - 1) < 0.1;
  const stereo = [2, 3].every((k) => Math.abs(at(k).stream.right / at(k).stream.left / (at(k).buffer.right / at(k).buffer.left) - 1) < 0.1 && phaseErr(k) < 11.25);
  return { loopHz, pcmBytes: pcm.length, strongest, lines, spectrum, stereo };
}
