// VICE 3.10 experiments for data/gamedev/techniques.md (domain GDEV). One program per video model assembles
// code taken from the document, runs it in x64sc and returns what it measured. Skipped without x64sc/64tass.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemble64tass, blockWith, have64tass, haveVice, readDoc, runVice } from "./gdevSupport.mjs";

const skip = !(have64tass && haveVice) ? "x64sc and 64tass are required" : false;
const doc = readDoc("techniques.md");

const TIMERS = `
tmp = $fb
cnt = $fc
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

knowledgeTest(["GDEV-001", "GDEV-002", "GDEV-003", "GDEV-004"], "the document's raster IRQ setup (hardware vectors, KERNAL off, chain) runs once per frame: cycles per frame of each VICE video model", async (t) => {
  if (skip) return t.skip(skip);
  for (const m of MODELS) {
    const r = await measure(m.arg);
    assert.ok(Math.abs(r.period - m.cycles * m.lines) < 1.5, `${m.arg}: period ${r.period}, expected ${m.cycles * m.lines}`);
  }
});

knowledgeTest(["GDEV-005", "GDEV-082"], "PAL/NTSC detection: the document's raster routine, the KERNAL flag $02A6 and the highest raster line agree in VICE", async (t) => {
  if (skip) return t.skip(skip);
  for (const m of MODELS) {
    const r = await measure(m.arg);
    assert.equal(r.detect, m.pal, `${m.arg}: detect routine`);
    assert.equal(r.kernalFlag, m.pal, `${m.arg}: $02A6`);
    assert.equal(r.maxLine, m.lines - 1, `${m.arg}: highest raster line`);
  }
});

knowledgeTest(["GDEV-007"], "the speed probe of the document returns 4 at 1 MHz in VICE 3.10 (PAL, NTSC and old NTSC)", async (t) => {
  if (skip) return t.skip(skip);
  for (const m of MODELS) assert.equal((await measure(m.arg)).speed, 4, m.arg);
});

knowledgeTest(["GDEV-086"], "$D030 and $D031 read $FF in VICE (unused VIC-II addresses), so $FF from $D031 means no Ultimate turbo registers", async (t) => {
  if (skip) return t.skip(skip);
  const r = await measure("-pal");
  assert.equal(r.d031, 0xff);
  assert.equal(r.d030, 0xff);
});
