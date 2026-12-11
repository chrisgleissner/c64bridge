// 6510 interrupt behaviour and undocumented opcodes, measured with programs that run with their own IRQ and NMI handlers
// (the vectors in RAM under the ROMs, $01 = $35). The screen is off (DEN = 0) while a program counts cycles, so no bad line stalls the CPU.
//  1. flags: with the decimal flag set, an IRQ from CIA 1, an NMI from CIA 2 and a BRK run the handler; the handler stores the status
//     register as the handler sees it (D still set?), the status byte that the interrupt pushed (bit 4 = B), and the result of
//     CLC / LDA #$09 / ADC #$01 without CLD ($10 in decimal mode). CPU-005b, GDEV-014.
//  2. cost: the cycles that one IRQ adds to a loop timed by CIA 2: loop with the IRQ minus the same loop without it. The handler
//     (INC zero page, LDA $DC0D, RTI) takes 15 cycles, so the sequence is the rest; one one-shot IRQ at several phases. GDEV-015.
//  3. branch: IRQ every P cycles while a loop of LDA #1 / BNE next (taken, no page crossing) / NOP / NOP / JMP runs. The handler counts
//     the low byte of the return address pushed by the IRQ. P is chosen so that the IRQ meets every cycle of the loop equally often
//     (loop length L; the loop advances by P minus the handler time per IRQ), so the number of IRQs per return address follows from
//     the polling rule. A second loop with LDA #0 (BNE not taken) is the control. GDEV-016.
//  4. undocumented opcodes (VICE only): each stable opcode with fixed inputs against a model of the semantics column of
//     data/assembly/assembly-spec.md; XAA and LXA with A=$00 and the operand $FF give the magic constant. CPU-017.
import { BASIC_STUB } from "../device.mjs";

const hex2 = (n) => `$${(n & 255).toString(16).padStart(2, "0")}`;
const SCREEN_OFF = ` lda $d011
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
`;
const SETUP = (irq, nmi) => ` sei
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #$34
 sta $01
 lda #<${irq}
 sta $fffe
 lda #>${irq}
 sta $ffff
 lda #<${nmi}
 sta $fffa
 lda #>${nmi}
 sta $fffb
 lda #$35
 sta $01
${SCREEN_OFF}`;
const FINISH = ` lda #$a5
 sta $cfff
hang: jmp hang
`;
const wrap = (body) => `${BASIC_STUB}
start: ldx #0
 txa
zc: sta $c000,x
 sta $c100,x
 inx
 bne zc
 sta $cfff
${body}`;

// 1. flags. Tables per handler n (0 = IRQ, 1 = BRK for the IRQ handler; 0 = NMI): handler status $C010+n, pushed status $C020+n, ADC result $C030+n.
export const flagsProgram = () => wrap(`${SETUP("hirq", "hnmi")}
 sed
 lda #$40
 sta $dc04
 lda #0
 sta $dc05
 lda #$81
 sta $dc0d
 lda #$19
 sta $dc0e
 cli
w1: lda $c008
 beq w1
 sei
 lda #$40
 sta $dd04
 lda #0
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$19
 sta $dd0e
 cli
w2: lda $c009
 beq w2
 brk
 nop
 sei
 cld
${FINISH}hirq: pha
 txa
 pha
 php
 pla
 sta $fb
 tsx
 lda $0103,x
 ldy $c008
 sta $c020,y
 lda $fb
 sta $c010,y
 clc
 lda #$09
 adc #$01
 sta $c030,y
 lda $dc0d
 inc $c008
 pla
 tax
 pla
 rti
hnmi: pha
 txa
 pha
 php
 pla
 sta $c050
 tsx
 lda $0103,x
 sta $c060
 clc
 lda #$09
 adc #$01
 sta $c070
 lda $dd0d
 inc $c009
 pla
 tax
 pla
 rti
`);

/** Decoded results of the flags program: IRQ, BRK and NMI. `inHandler` is the status as the handler sees it, `pushed` the pushed one. */
export function decodeFlags(m) {
  const row = (inHandler, pushed, adc) => ({ inHandler, pushed, adc });
  return { irq: row(m[0x10], m[0x20], m[0x30]), brk: row(m[0x11], m[0x21], m[0x31]), nmi: row(m[0x50], m[0x60], m[0x70]) };
}

/** Failures of the B flag (CPU-005b): bit 4 of the pushed status is 0 for IRQ and NMI and 1 for BRK; bit 5 is 1 in all three. */
export function bFlagFailures(f) {
  const out = [];
  if (f.irq.pushed & 0x10) out.push(`IRQ pushed ${hex2(f.irq.pushed)}: B set`);
  if (f.nmi.pushed & 0x10) out.push(`NMI pushed ${hex2(f.nmi.pushed)}: B set`);
  if (!(f.brk.pushed & 0x10)) out.push(`BRK pushed ${hex2(f.brk.pushed)}: B clear`);
  for (const k of ["irq", "nmi", "brk"]) if (!(f[k].pushed & 0x20)) out.push(`${k} pushed ${hex2(f[k].pushed)}: bit 5 clear`);
  return out;
}

/** Failures of the decimal flag (GDEV-014): D set when the interrupt arrives stays set in the handler, and the pushed copy has it. */
export function decimalFailures(f) {
  const out = [];
  for (const k of ["irq", "nmi", "brk"]) {
    if (!(f[k].inHandler & 0x08)) out.push(`${k}: D clear in the handler (${hex2(f[k].inHandler)})`);
    if (!(f[k].inHandler & 0x04)) out.push(`${k}: I clear in the handler (${hex2(f[k].inHandler)})`);
    if (!(f[k].pushed & 0x08)) out.push(`${k}: pushed status ${hex2(f[k].pushed)} has D clear`);
    if (f[k].adc !== 0x10) out.push(`${k}: CLC/LDA #$09/ADC #$01 gave ${hex2(f[k].adc)}, $10 in decimal mode`);
  }
  return out;
}

// 2. cost. One trial: loop without IRQ, then with a one-shot IRQ at latch L; results $C100 + 16 t (E0: TB hi,lo of the 32-bit CIA 2 counter, E1).
export const COST_LATCHES = [400, 437, 474, 511, 548, 585];
const TIMELOOP = `timeloop: lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 ldx #200
 lda #$11
 sta $dd0e
tl: dex
 bne tl
 lda #0
 sta $dd0e
 sta $dd0f
 ldy #0
 lda $dd07
 sta ($fc),y
 iny
 lda $dd06
 sta ($fc),y
 iny
 lda $dd05
 sta ($fc),y
 iny
 lda $dd04
 sta ($fc),y
 rts
`;
export const costProgram = () => wrap(`${SETUP("hcost", "hdummy")}
 lda #$c1
 sta $fd
${COST_LATCHES.map((l, t) => ` lda #$${(t * 16).toString(16).padStart(2, "0")}
 sta $fc
 lda #0
 sta $fb
 jsr timeloop
 lda #$${((t * 16) + 4).toString(16).padStart(2, "0")}
 sta $fc
 lda #<${l}
 sta $dc04
 lda #>${l}
 sta $dc05
 lda $dc0d
 lda #$81
 sta $dc0d
 lda #$19
 sta $dc0e
 cli
 jsr timeloop
 sei
 lda #$7f
 sta $dc0d
 lda $fb
 sta $c1${(0xa0 + t).toString(16)}`).join("\n")}
${FINISH}${TIMELOOP}hcost: inc $fb
 lda $dc0d
 rti
hdummy: rti
`);

/** Cycles that the CIA 2 counter shows for the timed loop at $C100 + `o`. */
const elapsed = (m, o) => (0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2));

/** Per trial: loop cycles without IRQ, with one IRQ, their difference and the IRQ count. */
export function decodeCost(m) {
  return COST_LATCHES.map((_, t) => ({ without: elapsed(m, t * 16), withIrq: elapsed(m, t * 16 + 4), irqs: m[0xa0 + t] })).map((r) => ({ ...r, extra: r.withIrq - r.without }));
}

/** The handler is INC zp (5) + LDA abs (4) + RTI (6) = 15 cycles; the interrupt sequence is the remainder of the extra cycles. */
export const HANDLER_CYCLES = 15;
export function costFailures(trials) {
  const out = [];
  for (const [t, r] of trials.entries()) {
    if (r.irqs !== 1) out.push(`trial ${t}: ${r.irqs} IRQs, expected 1`);
    else if (r.extra - HANDLER_CYCLES !== 7) out.push(`trial ${t}: the IRQ added ${r.extra} cycles, ${r.extra - HANDLER_CYCLES} for the interrupt sequence, expected 7`);
  }
  return out;
}

// 3. branch. The loops sit at $0A00 so that no branch crosses a page. Histogram of the pushed PCL at $C400 + PCL; the handler stops the timer after 240 IRQs.
export const BRANCH_LOOP = { taken: { init: "lda #1", cycles: 12, period: 1067, irqs: 240 }, notTaken: { init: "lda #0", cycles: 11, period: 1067, irqs: 242 } };
export const branchProgram = (variant) => wrap(`${SETUP("hbr", "hdummy")}
 ldx #0
fill: lda #1
 cpx #${BRANCH_LOOP[variant].irqs - 1}
 bcc put
 lda #0
put: sta $c600,x
 inx
 bne fill
 lda #0
 sta $fb
 tax
clr: sta $c400,x
 inx
 bne clr
 lda #<${BRANCH_LOOP[variant].period - 1}
 sta $dc04
 lda #>${BRANCH_LOOP[variant].period - 1}
 sta $dc05
 lda #$81
 sta $dc0d
 lda #$11
 sta $dc0e
 cli
 jmp loop
hdummy: rti
hbr: pha
 txa
 pha
 tsx
 lda $0104,x
 tay
 ldx $fb
 inc $fb
 lda $c600,x
 sta $dc0e
 lda $dc0d
 tya
 tax
 inc $c400,x
 pla
 tax
 pla
 rti
* = $0a00
loop: ${BRANCH_LOOP[variant].init}
 bne t
t: nop
 nop
 jmp loop
`);

/**
 * Expected IRQs per return address low byte. The loop is `lda` (2 cycles), `bne` (3 taken, 2 not taken), `nop`, `nop`, `jmp` (3). An
 * IRQ asserted up to the second-to-last cycle of an instruction is taken after it. A taken branch without page crossing is
 * the exception: only an IRQ asserted in its first cycle is taken after it, one asserted in its second or third cycle is taken after
 * the next instruction (the first NOP). Return addresses: $02 after LDA, $04 after BNE, $05 after the first NOP, $06 after the second
 * NOP, $00 after JMP. `n` IRQs, equally many per cycle of the loop: taken 2, 2, 3, 2, 3 of 12 cycles, not taken 2, 2, 2, 2, 3 of 11.
 */
export function branchExpected(variant, n = BRANCH_LOOP[variant].irqs) {
  const L = BRANCH_LOOP[variant].cycles, k = n / L;
  const phases = variant === "taken" ? { 0x02: 2, 0x04: 2, 0x05: 3, 0x06: 2, 0x00: 3 } : { 0x02: 2, 0x04: 2, 0x05: 2, 0x06: 2, 0x00: 3 };
  return Object.fromEntries(Object.entries(phases).map(([pcl, c]) => [Number(pcl), c * k]));
}

/** Failures of one histogram `hist` (256 counts): the counts of the return addresses are `branchExpected` within `tolerance` IRQs. */
export function branchFailures(variant, hist, n = BRANCH_LOOP[variant].irqs, tolerance = 1) {
  const out = [];
  const total = hist.reduce((a, b) => a + b, 0);
  if (total !== n) out.push(`${variant}: ${total} IRQs counted, expected ${n}`);
  const want = branchExpected(variant, n);
  for (const pcl of new Set([...Object.keys(want).map(Number), ...hist.map((c, i) => (c ? i : -1)).filter((i) => i >= 0)])) {
    const w = want[pcl] ?? 0;
    if (Math.abs((hist[pcl] ?? 0) - w) > tolerance) out.push(`${variant}: return address low byte ${hex2(pcl)} seen ${hist[pcl] ?? 0} times, expected ${w}`);
  }
  return out;
}

// 4. undocumented opcodes. A vector: opcode, operand (immediate or zero-page value at $FB), A, X, initial status (N Z C V bits only).
const mask = 0xc3;
const nz = (v) => (v & 0x80) | (v === 0 ? 2 : 0);
export function model(op, { a, x, m, p }) {
  let A = a, X = x, M = m, C = p & 1, V = p & 0x40;
  const flags = (extra = 0, keep = 0) => ((p & keep) | extra) & mask;
  const adc = (v) => { const s = A + v + C; V = (~(A ^ v) & (A ^ s) & 0x80) ? 0x40 : 0; C = s > 255 ? 1 : 0; A = s & 255; };
  const sbc = (v) => adc(v ^ 0xff);
  switch (op) {
    case "SLO": C = M >> 7; M = (M << 1) & 255; A |= M; return { A, X, M, P: flags(nz(A) | C, 0x40) };
    case "RLA": { const c = C; C = M >> 7; M = ((M << 1) | c) & 255; A &= M; return { A, X, M, P: flags(nz(A) | C, 0x40) }; }
    case "SRE": C = M & 1; M >>= 1; A ^= M; return { A, X, M, P: flags(nz(A) | C, 0x40) };
    case "RRA": { const c = C; C = M & 1; M = (M >> 1) | (c << 7); adc(M); return { A, X, M, P: flags(nz(A) | C | V) }; }
    case "SAX": return { A, X, M: A & X, P: p & mask };
    case "LAX": return { A: M, X: M, M, P: flags(nz(M) | C, 0x40) };
    case "DCP": { M = (M - 1) & 255; const d = (A - M) & 255; return { A, X, M, P: flags(nz(d) | (A >= M ? 1 : 0), 0x40) }; }
    case "ISC": M = (M + 1) & 255; sbc(M); return { A, X, M, P: flags(nz(A) | C | V) };
    case "ANC": A &= M; return { A, X, M, P: flags(nz(A) | (A >> 7), 0x40) };
    case "ALR": A &= M; C = A & 1; A >>= 1; return { A, X, M, P: flags(nz(A) | C, 0x40) };
    case "ARR": { A &= M; A = (A >> 1) | (C << 7); const b6 = (A >> 6) & 1, b5 = (A >> 5) & 1; return { A, X, M, P: flags(nz(A) | b6 | ((b6 ^ b5) << 6)) }; }
    case "AXS": { const t = A & X; X = (t - M) & 255; return { A, X, M, P: flags(nz(X) | (t >= M ? 1 : 0), 0x40) }; }
    default: throw new Error(`no model for ${op}`);
  }
}

// opcode (zero page forms for memory operations, immediate for the others), inputs.
export const UNDOC = [
  ["SLO", 0x07, { a: 0x35, x: 0, m: 0xc1, p: 0x00 }], ["SLO", 0x07, { a: 0x00, x: 0, m: 0x80, p: 0x41 }],
  ["RLA", 0x27, { a: 0xf3, x: 0, m: 0x95, p: 0x01 }], ["RLA", 0x27, { a: 0x0f, x: 0, m: 0x40, p: 0x00 }],
  ["SRE", 0x47, { a: 0x5a, x: 0, m: 0x03, p: 0x00 }], ["SRE", 0x47, { a: 0x01, x: 0, m: 0x02, p: 0x41 }],
  ["RRA", 0x67, { a: 0x40, x: 0, m: 0x41, p: 0x00 }], ["RRA", 0x67, { a: 0x7f, x: 0, m: 0x02, p: 0x01 }], ["RRA", 0x67, { a: 0x80, x: 0, m: 0x80, p: 0x00 }],
  ["SAX", 0x87, { a: 0xf0, x: 0x3c, m: 0x00, p: 0x41 }],
  ["LAX", 0xa7, { a: 0x00, x: 0, m: 0x80, p: 0x01 }], ["LAX", 0xa7, { a: 0x55, x: 0, m: 0x00, p: 0x00 }],
  ["DCP", 0xc7, { a: 0x40, x: 0, m: 0x41, p: 0x00 }], ["DCP", 0xc7, { a: 0x10, x: 0, m: 0x21, p: 0x01 }], ["DCP", 0xc7, { a: 0x00, x: 0, m: 0x00, p: 0x01 }],
  ["ISC", 0xe7, { a: 0x10, x: 0, m: 0x0f, p: 0x01 }], ["ISC", 0xe7, { a: 0x00, x: 0, m: 0xff, p: 0x00 }], ["ISC", 0xe7, { a: 0x80, x: 0, m: 0x00, p: 0x01 }],
  ["ANC", 0x0b, { a: 0xff, x: 0, m: 0x80, p: 0x00 }], ["ANC", 0x2b, { a: 0x7f, x: 0, m: 0x80, p: 0x01 }],
  ["ALR", 0x4b, { a: 0xff, x: 0, m: 0x07, p: 0x00 }], ["ALR", 0x4b, { a: 0x03, x: 0, m: 0x01, p: 0x01 }],
  ["ARR", 0x6b, { a: 0xff, x: 0, m: 0xc0, p: 0x01 }], ["ARR", 0x6b, { a: 0x7f, x: 0, m: 0x40, p: 0x00 }], ["ARR", 0x6b, { a: 0x3f, x: 0, m: 0xff, p: 0x01 }],
  ["AXS", 0xcb, { a: 0xff, x: 0x0f, m: 0x05, p: 0x00 }], ["AXS", 0xcb, { a: 0x33, x: 0x0f, m: 0x04, p: 0x41 }], ["AXS", 0xcb, { a: 0xf0, x: 0xf0, m: 0xf1, p: 0x00 }],
];
const IMMEDIATE = new Set(["ANC", "ALR", "ARR", "AXS"]);

/** Program: for each vector set M ($FB), X, status and A, run the opcode, then store A, X, status and M at $C000 + 4 i. */
export const undocProgram = () => wrap(`${SETUP("hdummy", "hdummy")}
${UNDOC.map(([name, op, v], i) => ` lda #${v.m}
 sta $fb
 ldx #${v.x}
 lda #${v.p}
 pha
 lda #${v.a}
 plp
 .byte ${op}, ${IMMEDIATE.has(name) ? v.m : "$fb"}
 php
 sta $c000+${i * 4}
 stx $c001+${i * 4}
 pla
 sta $c002+${i * 4}
 lda $fb
 sta $c003+${i * 4}`).join("\n")}
 ; XAA ($8B) and LXA ($AB) with A=$00, X=$FF, operand $FF
 ldx #$ff
 lda #$00
 .byte $8b, $ff
 sta $c200
 ldx #$ff
 lda #$00
 .byte $ab, $ff
 sta $c201
 stx $c202
${FINISH}hdummy: rti
`);

/** Failures of the undocumented opcodes against the model; `m` = bytes at $C000. */
export function undocFailures(m) {
  const out = [];
  for (const [i, [name, op, v]] of UNDOC.entries()) {
    const want = model(name, v), got = { A: m[i * 4], X: m[i * 4 + 1], P: m[i * 4 + 2] & mask, M: m[i * 4 + 3] };
    for (const k of ["A", "X", "P", "M"]) if (got[k] !== want[k]) out.push(`${name} $${op.toString(16)} with ${JSON.stringify(v)}: ${k} = ${hex2(got[k])}, model ${hex2(want[k])}`);
  }
  return out;
}

export function magic(m) {
  return { xaa: m[0x00], lxaA: m[0x01], lxaX: m[0x02] };
}
export const MAGIC_VICE = { xaa: 0xef, lxa: 0xee };

export default {
  assertions: ["A:CPU-005b", "A:GDEV-014", "A:GDEV-015", "A:GDEV-016", "A:CPU-017"],
  targets: ["vice", "u64", "c64u"],
  description: "B and D flags of IRQ, NMI and BRK, the cycles of the interrupt sequence, the IRQ after a taken branch, and (VICE) undocumented opcodes with the XAA and LXA constants",
  timeoutMs: 180000,
  async run(ctx) {
    const go = async (src, wait = 3000) => {
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(src);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: wait, timeoutMs: 60000, intervalMs: 500 });
    };
    await go(flagsProgram());
    const flags = decodeFlags(Buffer.from(await ctx.readmem(0xc000, 0x80)));
    ctx.observe("flags", Object.fromEntries(Object.entries(flags).map(([k, r]) => [k, { inHandler: hex2(r.inHandler), pushed: hex2(r.pushed), adc: hex2(r.adc) }])));
    const b = bFlagFailures(flags), d = decimalFailures(flags);
    ctx.check("the status pushed by an IRQ and an NMI has B = 0, the one pushed by BRK has B = 1", b.length === 0, b.join("; "), "CPU-005b");
    ctx.check("an interrupt leaves the decimal flag set: the handler sees D, the pushed status has it, ADC without CLD adds in decimal mode", d.length === 0, d.join("; "), "GDEV-014");

    await go(costProgram(), 4000);
    const cost = decodeCost(Buffer.from(await ctx.readmem(0xc100, 0xb0)));
    ctx.observe("cost", cost);
    const cf = costFailures(cost);
    ctx.check("one IRQ adds 7 cycles of interrupt sequence to a timed loop besides its 15-cycle handler, at six phases", cf.length === 0, cf.join("; "), "GDEV-015");

    // The branch programs run their loop for ever: the IRQ count at $FB (the handler stops the timer after the last IRQ) says when they are done.
    const hists = {};
    for (const variant of ["taken", "notTaken"]) {
      await ctx.runPrg(branchProgram(variant));
      await ctx.waitByte(0x00fb, (b) => b === BRANCH_LOOP[variant].irqs, { firstDelayMs: 3000, timeoutMs: 30000, intervalMs: 1000 });
      await ctx.sleep(500);
      hists[variant] = [...(await ctx.readmem(0xc400, 256))];
    }
    ctx.observe("branchHistogram", Object.fromEntries(Object.entries(hists).map(([k, h]) => [k, Object.fromEntries(h.map((c, i) => [hex2(i), c]).filter(([, c]) => c))])));
    const bf = [...branchFailures("taken", hists.taken), ...branchFailures("notTaken", hists.notTaken)];
    ctx.check("an IRQ asserted in the second or third cycle of a taken branch without page crossing is taken after the next instruction; with the branch not taken the IRQ is taken after the branch", bf.length === 0, bf.join("; "), "GDEV-016");

    if (ctx.target === "vice") {
      await go(undocProgram(), 3000);
      const m = Buffer.from(await ctx.readmem(0xc000, 0x210));
      const uf = undocFailures(m);
      const mg = magic(m.subarray(0x200));
      ctx.observe("magic", mg);
      ctx.check("undocumented opcodes give the results of their semantics column; XAA with A=$00 and operand $FF gives $EF, LXA $EE", uf.length === 0 && mg.xaa === MAGIC_VICE.xaa && mg.lxaA === MAGIC_VICE.lxa && mg.lxaX === MAGIC_VICE.lxa, `${uf.join("; ")} ${JSON.stringify(mg)}`, "CPU-017");
    } else ctx.notApplicable(["CPU-017"], "stated for VICE 3.10; the Ultimate cores are not measured");
  },
};
