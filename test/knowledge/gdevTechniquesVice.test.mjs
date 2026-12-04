// VICE 3.10 experiments for data/gamedev/techniques.md (domain GDEV). One program per video model assembles
// code taken from the document, runs it in x64sc and returns what it measured. Gating (x64sc, ROM images, 64tass, KNOWLEDGE_VICE) is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { assemble64tass, blockWith, readDoc, runVice } from "./gdevSupport.mjs";

const doc = readDoc("techniques.md");

const TIMERS = `
tmp = $fb
cnt = $02                 ; outside tmp..tmp+3 ($fb-$fe), which readt overwrites
startt: lda #$ff          ; CIA 2 timers A and B chained: a 32-bit down counter of cycles
        sta $dd04
        sta $dd05
        sta $dd06
        sta $dd07
        lda #$51
        sta $dd0f
        lda #$11
        sta $dd0e
        rts
readt:  lda $dd07
        sta tmp
        lda $dd06
        sta tmp+1
        lda $dd05
        sta tmp+2
        lda $dd04
        sta tmp+3
        lda $dd07
        cmp tmp
        bne readt
        rts
`;

function program() {
  const marker = "; ... work ...";
  let irq = blockWith(doc, "irq_top: pha");
  assert.ok(irq.includes(marker) && irq.includes("main:   jmp main"), "the IRQ block of the document changed shape");
  irq = irq
    .replace(marker, "inc $c000")
    .replace("main:   jmp main          ; main loop; never fall through into nmi", `main:   lda $c000
        beq main
        jsr readt
        ldx #3
-       lda tmp,x
        sta $c010,x
        dex
        bpl -
w2:     lda $c000
        cmp #101
        bcc w2
        jsr readt
        ldx #3
-       lda tmp,x
        sta $c014,x
        dex
        bpl -
done:   jmp done
irq_next: pha
        lda #$ff
        sta $d019
        lda #<irq_top
        sta $fffe
        lda #>irq_top
        sta $ffff
        lda #50
        sta $d012
        pla
        rti`);
  const detect = blockWith(doc, "detect: lda $d011");
  const speed = blockWith(doc, "speed:  lda #$fa");
  return `* = $0810
        lda #0
        sta $c000
        lda $d031
        sta $c027              ; unused VIC-II address
        lda $d030
        sta $c028
        jsr detect
        sta $c020              ; PAL = 1, NTSC = 0 (document's routine)
        lda $02a6
        sta $c021              ; KERNAL PAL flag
        ; highest raster line seen over more than one frame, as a 9-bit value
        lda #0
        sta $c024
        sta $c025
        sta $fd
        sta $fe
scan:   lda $d011
        and #$80
        asl
        lda #0
        rol
        sta $c026              ; bit 8 of this reading
        lda $d012
        tax
        lda $c026
        cmp $c025
        bcc nomax
        bne newmax
        cpx $c024
        bcc nomax
newmax: stx $c024
        sta $c025
nomax:  inc $fd
        bne scan
        inc $fe
        lda $fe
        cmp #$30
        bcc scan
        sei
        jsr speed
        sta $c022              ; speed probe result at 1 MHz
        jsr startt
        jmp begin
${detect}
${speed}
${TIMERS}
begin:
${irq}
`;
}

const results = new Map();
async function measure(model) {
  if (!results.has(model)) {
    const { prg, labels } = assemble64tass(program());
    const [out] = await runVice({ prg, done: labels.get("done"), ranges: [{ from: 0xc000, length: 0x30 }], args: [model] });
    const ticks = (b) => ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    results.set(model, {
      detect: out[0x20],
      kernalFlag: out[0x21],
      speed: out[0x22],
      d031: out[0x27],
      d030: out[0x28],
      maxLine: out[0x24] | (out[0x25] << 8),
      period: (ticks(out.subarray(0x10, 0x14)) - ticks(out.subarray(0x14, 0x18))) / 100,
    });
  }
  return results.get(model);
}

const MODELS = [
  { arg: "-pal", cycles: 63, lines: 312, pal: 1 },
  { arg: "-ntsc", cycles: 65, lines: 263, pal: 0 },
  { arg: "-ntscold", cycles: 64, lines: 262, pal: 0 },
];

viceKnowledgeTest(["GDEV-001", "GDEV-002", "GDEV-003", "GDEV-004"], "the document's raster IRQ setup (hardware vectors, KERNAL off, chain) runs once per frame: cycles per frame of each VICE video model", { tools: ["64tass"] }, async () => {
  for (const m of MODELS) {
    const r = await measure(m.arg);
    assert.ok(Math.abs(r.period - m.cycles * m.lines) < 1.5, `${m.arg}: period ${r.period}, expected ${m.cycles * m.lines}`);
  }
});

viceKnowledgeTest(["GDEV-005", "GDEV-082"], "PAL/NTSC detection: the document's raster routine, the KERNAL flag $02A6 and the highest raster line agree in VICE", { tools: ["64tass"] }, async () => {
  for (const m of MODELS) {
    const r = await measure(m.arg);
    assert.equal(r.detect, m.pal, `${m.arg}: detect routine`);
    assert.equal(r.kernalFlag, m.pal, `${m.arg}: $02A6`);
    assert.equal(r.maxLine, m.lines - 1, `${m.arg}: highest raster line`);
  }
});

viceKnowledgeTest(["GDEV-007"], "the speed probe of the document returns 4 at 1 MHz in VICE 3.10 (PAL, NTSC and old NTSC)", { tools: ["64tass"] }, async () => {
  for (const m of MODELS) assert.equal((await measure(m.arg)).speed, 4, m.arg);
});

viceKnowledgeTest(["GDEV-086"], "$D030 and $D031 read $FF in VICE (unused VIC-II addresses), so $FF from $D031 means no Ultimate turbo registers", { tools: ["64tass"] }, async () => {
  const r = await measure("-pal");
  assert.equal(r.d031, 0xff);
  assert.equal(r.d030, 0xff);
});

// KERNAL on, raster interrupt through $0314, handler ends with jmp $EA81 (which does not read $DC0D). The handler counts
// its entries and reads the CIA 2 cycle counter at entry 20 and entry 120.
// Expected values from first principles, not from the document:
// - CIA 1 off: one entry per raster interrupt, so 100 entries take 100 PAL frames, 100 x 63 x 312 = 1,965,600 cycles.
// - CIA 1 timer A interrupt left on (the KERNAL enables it at reset, $FF6E): $EA81 leaves its flag set, the 6510 IRQ
//   input is level-sensitive (Bauer 3.12), so the interrupt is taken again right after each RTI. One entry is the IRQ
//   sequence (7) + KERNAL entry $FF48-$FF58 (pha, txa, pha, tya, pha, tsx, lda $0104,x, and #$10, beq, jmp ($0314):
//   3+2+3+2+3+2+4+2+3+5 = 29) + this handler (lda #, sta, inc zp, lda zp, cmp #, beq, cmp #, beq, jmp: 2+4+5+3+2+2+2+2+3
//   = 25) + $EA81 (pla, tay, pla, tax, pla, rti: 4+2+4+2+4+6 = 22) = 83 cycles (86 if the main loop's jmp runs between
//   the RTI and the next entry); 100 entries take 8,300 to 8,600 cycles plus the bad-line stalls of about 135 lines
//   (17 bad lines of at most 43 cycles), well under half a frame.
function ea81Program(ciaOff) {
  return `* = $0810
        sei
${ciaOff ? `        lda #$7f
        sta $dc0d
        lda $dc0d
` : ""}        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #0
        sta cnt
        lda #$1b
        sta $d011
        lda #250
        sta $d012
        lda #$01
        sta $d01a
        jsr startt
        cli
main:   jmp main
irq:    lda #$01
        sta $d019
        inc cnt
        lda cnt
        cmp #20
        beq first
        cmp #120
        beq last
        jmp $ea81
first:  jsr readt
        ldx #3
-       lda tmp,x
        sta $c010,x
        dex
        bpl -
        jmp $ea81
last:   jsr readt
        ldx #3
-       lda tmp,x
        sta $c014,x
        dex
        bpl -
done:   jmp done
${TIMERS}
`;
}

viceKnowledgeTest(["GDEV-701", "GDEV-012"], "KERNAL on, raster handler ending with jmp $EA81: once per frame with the CIA 1 interrupts off, re-entered at once with the CIA 1 timer interrupt left on", { tools: ["64tass"] }, async () => {
  const ticks = (b) => ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const elapsed = async (ciaOff) => {
    const { prg, labels } = assemble64tass(ea81Program(ciaOff));
    const [out] = await runVice({ prg, done: labels.get("done"), ranges: [{ from: 0xc010, length: 8 }], args: ["-pal"] });
    return ticks(out.subarray(0, 4)) - ticks(out.subarray(4, 8));
  };
  const off = await elapsed(true);
  assert.ok(Math.abs(off - 100 * 63 * 312) < 200, `CIA 1 off: 100 entries in ${off} cycles, expected 1,965,600`);
  const on = await elapsed(false);
  assert.ok(on >= 8300 && on < 63 * 312 / 2, `CIA 1 timer left on: 100 entries in ${on} cycles, expected 8,300 to 8,600 plus bad-line stalls`);
});
