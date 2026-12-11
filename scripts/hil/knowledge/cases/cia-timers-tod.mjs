// CIA timer latches, counter readback and TOD (data/io/cia-spec.md: TAHI write while stopped and running, force load, underflow
// reload, the read of the running counter, TODHR write halt and read latch, alarm write). One program on CIA 1 and CIA 2 timers A and B
// and on the CIA 1 TOD, with every result stored in RAM; the host reads it back. No configuration is changed.
// Timer section (per timer, results at $C000 + 16 n): latch $FFFF, low-byte write while stopped ($11: the counter must keep its low
// byte), high-byte write while stopped ($22: the counter loads the latch $2211), latch $01F0 and start, high-byte write $7F while it
// runs (the counter high byte must stay $01 and not become $7F), wait for the underflow (the counter reloads the latch $7FF0),
// stop, force load (CR bit 4: the counter equals the latch $7FF0 although it had counted on).
// Readback section: CIA 1 timer A, latch $1000, 256 loops that read high, low, high and store the three bytes ($C400, $C500, $C600).
// TOD section ($C080): AM/PM bit of TODHR, TODHR write halt in time mode and restart by the tenths write, TODHR read latch, and a TODHR
// write in alarm mode (CRB bit 7). Waits are 0.5 s by CIA 2 (timer B counts 8 underflows of timer A).
import { BASIC_STUB } from "../device.mjs";

/** A timer macro: `cia` = $DC00 or $DD00, `timer` = "A" or "B", `r` = result offset at $C000, `n` unique label suffix. */
export function timerCode(cia, timer, r, n) {
  const lo = cia + (timer === "A" ? 4 : 6), hi = lo + 1, cr = cia + (timer === "A" ? 0x0e : 0x0f), icr = cia + 0x0d, bit = timer === "A" ? 1 : 2;
  const h = (v) => `$${v.toString(16)}`;
  const res = (k) => `$c000+${r + k}`;
  return ` lda #0
 sta ${h(cr)}
 lda ${h(icr)}
 lda #$ff
 sta ${h(lo)}
 sta ${h(hi)}
 lda #$11
 sta ${h(lo)}
 lda ${h(lo)}
 sta ${res(0)}
 lda #$22
 sta ${h(hi)}
 lda ${h(hi)}
 sta ${res(1)}
 lda ${h(lo)}
 sta ${res(2)}
 lda #$f0
 sta ${h(lo)}
 lda #$01
 sta ${h(hi)}
 lda ${h(icr)}
 lda #$01
 sta ${h(cr)}
 lda #$7f
 sta ${h(hi)}
 lda ${h(hi)}
 sta ${res(3)}
 ldx #0
 ldy #0
tw${n}: lda ${h(icr)}
 and #${bit}
 bne tu${n}
 dex
 bne tw${n}
 dey
 bne tw${n}
tu${n}: lda ${h(hi)}
 sta ${res(4)}
 lda #0
 sta ${h(cr)}
 lda ${h(lo)}
 sta ${res(5)}
 lda #$10
 sta ${h(cr)}
 lda ${h(hi)}
 sta ${res(6)}
 lda ${h(lo)}
 sta ${res(7)}
`;
}

const WAIT = `wait: lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 lda #$07
 sta $dd06
 lda #$00
 sta $dd07
 lda $dd0d
 lda #$51
 sta $dd0f
 lda #$11
 sta $dd0e
w1: lda $dd0d
 and #$02
 beq w1
 lda #0
 sta $dd0e
 sta $dd0f
 rts
`;

export const TIMERS = [["$dc00", "A", 0x00], ["$dc00", "B", 0x10], ["$dd00", "A", 0x20], ["$dd00", "B", 0x30]];
export const TOD_AT = 0xc080;

const todProgram = ` lda #0
 sta $dc0f
 lda #$91
 sta $dc0b
 lda #0
 sta $dc0a
 sta $dc09
 sta $dc08
 jsr wait
 lda $dc0b
 sta $c080
 lda $dc08
 lda #$11
 sta $dc0b
 lda #0
 sta $dc08
 lda $dc0b
 sta $c081
 lda $dc08
 jsr wait
 lda #$05
 sta $dc0b
 lda $dc09
 sta $c082
 lda $dc08
 sta $c083
 jsr wait
 lda $dc09
 sta $c084
 lda $dc08
 sta $c085
 lda #0
 sta $dc08
 jsr wait
 lda $dc09
 sta $c086
 lda $dc08
 sta $c087
 lda $dc0b
 jsr wait
 lda $dc09
 sta $c088
 lda $dc08
 sta $c089
 lda $dc0b
 lda $dc09
 sta $c08a
 lda $dc08
 sta $c08b
 lda #$80
 sta $dc0f
 lda #$07
 sta $dc0b
 lda #0
 sta $dc0f
 lda $dc09
 sta $c08c
 lda $dc08
 sta $c08d
 jsr wait
 lda $dc09
 sta $c08e
 lda $dc08
 sta $c08f
 rts
`;

// Bytes per loop: 3 x (lda abs 4 + sta abs,x 5) + inx 2 + bit $00 3 + bne 3 = 35 cycles, which is odd: the low byte of the counter
// has another phase in each loop, so some loops read the high byte before and after a borrow.
export const LOOP_CYCLES = 35;
// Screen off (DEN = 0): no bad line stalls the CPU, so every loop takes the same number of cycles.
const readbackProgram = ` lda $d011
 and #$ef
 sta $d011
 ldx #2
wf: lda $d012
 cmp #$80
 bne wf
wg: lda $d012
 cmp #$80
 beq wg
 dex
 bne wf
 lda #0
 sta $dc0e
 sta $dc04
 lda #$10
 sta $dc05
 lda $dc0d
 lda #1
 sta $dc0e
 ldx #0
rb: lda $dc05
 sta $c400,x
 lda $dc04
 sta $c500,x
 lda $dc05
 sta $c600,x
 bit $00
 inx
 bne rb
 lda #0
 sta $dc0e
 rts
`;

export const program = () => `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #0
 sta $cfff
${TIMERS.map(([cia, t, r], i) => timerCode(Number.parseInt(cia.slice(1), 16), t, r, i)).join("")} jsr readback
 jsr tod
 lda #$a5
 sta $cfff
hang: jmp hang
readback:
${readbackProgram}tod:
${todProgram}${WAIT}`;

/** Failures of one timer's eight result bytes. */
export function timerFailures(name, b) {
  const f = [];
  const h = (v) => `$${v.toString(16).padStart(2, "0")}`;
  if (b[0] !== 0xff) f.push(`${name}: counter low after a low-byte write while stopped ${h(b[0])}, expected $ff (unchanged)`);
  if (b[1] !== 0x22 || b[2] !== 0x11) f.push(`${name}: counter after the high-byte write while stopped ${h(b[1])}${h(b[2]).slice(1)}, expected $2211`);
  if (b[3] !== 0x01) f.push(`${name}: counter high while running after a high-byte write of $7f ${h(b[3])}, expected $01 (latch only)`);
  if (b[4] !== 0x7f) f.push(`${name}: counter high after the underflow ${h(b[4])}, expected $7f (reload from the latch)`);
  if (b[5] === 0xf0) f.push(`${name}: the counter had not counted on before the force load (low ${h(b[5])})`);
  if (b[6] !== 0x7f || b[7] !== 0xf0) f.push(`${name}: counter after the force load ${h(b[6])}${h(b[7]).slice(1)}, expected $7ff0`);
  return f;
}

/**
 * Failures of the counter readback. `h1`, `lo`, `h2` are the 256 loops of the program; the counter has period 4097 (latch $1000) and
 * each loop takes LOOP_CYCLES. A loop whose two high reads agree has the exact counter value at the low read, so these values step by
 * LOOP_CYCLES (mod 4097) from loop to loop; a loop with different high bytes is a borrow between the reads (the second high byte is
 * one lower, or $10 or $0F when the counter reloaded the latch $1000 between the reads); the first high byte with the low byte then is wrong by 256 in some of them.
 */
export function readbackFailures({ h1, lo, h2 }, period = 4097, step = LOOP_CYCLES) {
  const f = [];
  const n = h1.length;
  const torn = [], value = [];
  for (let i = 0; i < n; i++) {
    value.push(h1[i] * 256 + lo[i]);
    torn.push(h1[i] !== h2[i]);
  }
  const mod = (x) => ((x % period) + period) % period;
  if (!torn.some(Boolean)) f.push("no loop saw a borrow between the high-byte reads: the counter did not change between them");
  for (let i = 0; i < n; i++) {
    if (torn[i] && !(h2[i] === ((h1[i] - 1) & 0xff) || (h1[i] === 0 && (h2[i] === 0x10 || h2[i] === 0x0f)))) f.push(`loop ${i}: high bytes ${h1[i]} then ${h2[i]}`);
  }
  let ok = 0, bad = 0;
  const first = value.findIndex((_, i) => !torn[i]);
  for (let i = 0; i < n; i++) {
    if (torn[i] || first < 0) continue;
    if (mod(value[i] - (value[first] - (i - first) * step)) === 0) ok++; else bad++;
  }
  if (!(ok > 0 && bad === 0)) f.push(`loops with equal high bytes: ${ok} follow the ${step}-cycle step, ${bad} do not`);
  const wrong = value.filter((v, i) => torn[i] && first >= 0 && Math.abs(mod(v - (value[first] - (i - first) * step))) === 256 % period).length;
  if (wrong === 0) f.push("no loop with a borrow had a first high byte with the low byte wrong by 256");
  return f;
}

const bcd = (b) => (b >> 4) * 10 + (b & 15);
const stamp = (m, o) => bcd(m[o]) * 10 + bcd(m[o + 1]);

/** Decoded TOD results: `m` = $C080..$C08F. Times are seconds*10 + tenths. */
export function decodeTod(m) {
  return { pm: m[0], am: m[1], halted: [stamp(m, 2), stamp(m, 4)], restarted: stamp(m, 6), latched: stamp(m, 8), fresh: stamp(m, 10), alarmBefore: stamp(m, 12), alarmAfter: stamp(m, 14), restartedFrom: bcd(m[4]) * 10 };
}

/**
 * Failures of the TOD results. A wait is 0.5 s, so the clock advances at least 4 tenths when it runs (a tick boundary is crossed
 * floor(0.51 / 0.1) times at least, with a 20 percent margin for the 50/60 Hz divider); it advances 0 when halted.
 */
export function todFailures(t, minTenths = 4) {
  const f = [];
  if (t.pm !== 0x91) f.push(`TODHR read $${t.pm.toString(16)} after writing $91 (PM, 11)`);
  if (t.am !== 0x11) f.push(`TODHR read $${t.am.toString(16)} after writing $11 (AM, 11)`);
  if (t.halted[1] !== t.halted[0]) f.push(`the clock moved ${t.halted[1] - t.halted[0]} tenths in 0.5 s after a TODHR write in time mode (halt expected)`);
  if (!(t.restarted - t.restartedFrom >= minTenths)) f.push(`after the tenths write the clock advanced ${t.restarted - t.restartedFrom} tenths in 0.5 s (expected at least ${minTenths})`);
  if (!(t.fresh - t.latched >= minTenths)) f.push(`the registers read after a TODHR read and 0.5 s differed by ${t.fresh - t.latched} tenths from a fresh read (latch expected, at least ${minTenths})`);
  if (!(t.alarmAfter - t.alarmBefore >= minTenths)) f.push(`the clock advanced ${t.alarmAfter - t.alarmBefore} tenths in 0.5 s after a TODHR write in alarm mode (no halt expected, at least ${minTenths})`);
  return f;
}

export default {
  assertions: ["A:CIA-012", "A:CIA-029", "A:CIA-041", "A:CIA-044", "A:CIA-018", "A:CIA-048b"],
  targets: ["vice", "u64", "c64u"],
  description: "CIA timer latch rules (TAHI write stopped and running, force load, underflow), counter readback, TOD hours halt and read latch, alarm write",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.writemem(0xcfff, [0]);
    await ctx.runPrg(program());
    await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 4000, timeoutMs: 60000, intervalMs: 500 });
    const t = Buffer.from(await ctx.readmem(0xc000, 0x40));
    const sample = Buffer.from(await ctx.readmem(0xc400, 0x300));
    const todBytes = Buffer.from(await ctx.readmem(TOD_AT, 16));
    const names = ["CIA 1 timer A", "CIA 1 timer B", "CIA 2 timer A", "CIA 2 timer B"];
    const timers = TIMERS.map((_, i) => [...t.subarray(i * 16, i * 16 + 8)]);
    const rb = { h1: [...sample.subarray(0, 256)], lo: [...sample.subarray(256, 512)], h2: [...sample.subarray(512, 768)] };
    const tod = decodeTod(todBytes);
    ctx.observe("timers", Object.fromEntries(names.map((n, i) => [n, timers[i].map((b) => b.toString(16).padStart(2, "0")).join(" ")])));
    ctx.observe("readback", { torn: rb.h1.filter((v, i) => v !== rb.h2[i]).length, firstLoops: rb.h1.slice(0, 8).map((v, i) => `${v.toString(16)}:${rb.lo[i].toString(16)}:${rb.h2[i].toString(16)}`) });
    ctx.observe("tod", tod);
    ctx.artifact("cia-timers-tod.json", { timers, rb, tod });
    const failures = timers.map((b, i) => timerFailures(names[i], b));
    ctx.check("CIA 1 timer A: a high-byte write loads the counter while stopped and changes only the latch while running", failures[0].length === 0, failures[0].join("; "), ["CIA-012", "CIA-041"]);
    ctx.check("CIA 2 timer A: a high-byte write loads the counter while stopped and changes only the latch while running", failures[2].length === 0, failures[2].join("; "), ["CIA-029", "CIA-041"]);
    ctx.check("timer B of both CIAs: the same latch rules, underflow reload and force load", failures[1].length === 0 && failures[3].length === 0, [...failures[1], ...failures[3]].join("; "), "CIA-041");
    const rf = readbackFailures(rb);
    ctx.check("the counter keeps running between the reads of the high and the low byte; high, low, high with equal high bytes gives an exact value", rf.length === 0, rf.join("; "), "CIA-044");
    const tf = todFailures(tod);
    const only = (re) => tf.filter((x) => re.test(x));
    ctx.check("TODHR: bit 7 is AM/PM; a write in time mode halts the clock until the tenths write; a read latches until the tenths read", only(/TODHR read|moved|after the tenths|latch expected/).length === 0, only(/TODHR read|moved|after the tenths|latch expected/).join("; "), "CIA-018");
    ctx.check("a TODHR write in alarm mode does not halt the clock", only(/alarm mode/).length === 0, only(/alarm mode/).join("; "), "CIA-048b");
  },
};
