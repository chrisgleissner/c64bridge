// Programs for the check of a whole run (c64_program run_and_check), each with one planted fault, and each beside the same
// program without it. `fault` or `seen` is what the report must say: a fault in every program, or a thing that was measured. They run in the model of the C64 (test/helpers/c64Model.mjs)
// and on VICE.

/** A raster interrupt at line 251 that calls `body` once per frame, and a main program that does nothing. */
const IRQ = (body, { line = 251, main = "main: jmp main", setup = "" } = {}) => `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #${line}
 sta $d012
 lda #$1b
 sta $d011
 lda #1
 sta $d01a
 sta $d019
${setup}
 cli
${main}
irq: lda #1
 sta $d019
${body}
 jmp $ea81
`;

/** Clears the volume, starts a note on each voice in the first call, and sets the volume at the end of call `call`. */
const MUTED_START = (call) => ` lda calls
 bne on
 lda #0
 sta $d418
 ldx #0
n1: lda #$20
 sta $d401,x
 lda #$f0
 sta $d406,x
 lda #$21
 sta $d404,x
 txa
 clc
 adc #7
 tax
 cpx #21
 bne n1
on: inc calls
 lda calls
 cmp #${call}
 bne off
 lda #15
 sta $d418
off: jmp $ea81
calls: !byte 0`;

/** A main loop that waits for line 251, does `body` and starts again. */
const LOOP = (body, { setup = "", line = 251 } = {}) => `*=$c000
start: sei
${setup}
main: lda #${line}
w1: cmp $d012
 bne w1
${body}
w2: lda $d012
 cmp #${line}
 beq w2
 jmp main
`;

/** About 1,283 cycles for each unit of X. */
const DELAY = (units) => ` ldx #${units}
d1: ldy #0
d2: dey
 bne d2
 dex
 bne d1`;

const SPRITE = ` lda #$80
 sta $07f8
 lda #$ff
 ldx #62
s1: sta $2000,x
 dex
 bpl s1
 lda #1
 sta $d015
 lda #100
 sta $d000
 sta $d001
 lda #$1b
 sta $d011`;

const NOTES = [0x1125, 0x133f, 0x1552, 0x16d0, 0x19ad, 0x1cd6, 0x205e, 0x224b];
/** Plays the eight notes of a scale (or `notes`) on voice 1, 12 frames each, with the gate open for `open` of them. */
const PLAYER = ({ notes = NOTES, sustain = "$a0", volume = 15, gate = true, call = "" } = {}) => ` dec ticks
 bne quiet
 lda #12
 sta ticks
 ldx pos
 lda lo,x
 sta $d400
 lda hi,x
 sta $d401
 lda #$09
 sta $d405
 lda #${sustain}
 sta $d406
 lda #${volume}
 sta $d418
 lda #$11
 sta $d404
 inx
 txa
 and #7
 sta pos
quiet: ${gate ? "lda ticks\n cmp #3\n bne off\n lda #$10\n sta $d404\noff:" : ""}
${call}`;
const PLAYER_DATA = (notes = NOTES) => `
ticks: !byte 1
pos: !byte 0
lo: !byte ${notes.map((note) => note & 0xff).join(",")}
hi: !byte ${notes.map((note) => note >> 8).join(",")}`;

const TEXT_ROW = `text: !scr "a scroller that says something about it "
text2: !scr "and goes on with other words after them "`;
/** Fills row 12 and scrolls it by a pixel per frame; `early` moves the characters while the beam is above, `late` far below the change of $D016. */
const SCROLLER = (between) => `*=$c000
start: sei
 ldx #39
f1: lda text,x
 sta $05e0,x
 dex
 bpl f1
 lda #7
 sta fine
 lda #$1b
 sta $d011
main: lda #251
w1: cmp $d012
 bne w1
 dec fine
 bpl set
 lda #7
 sta fine
set: lda fine
 ora #$c0
 sta $d016
${between}
 lda fine
 cmp #7
 bne w2
 ldx #0
m1: lda $05e1,x
 sta $05e0,x
 inx
 cpx #39
 bne m1
 ldy next
 lda text2,y
 sta $0607
 iny
 cpy #40
 bcc keep
 ldy #0
keep: sty next
w2: lda $d012
 cmp #251
 beq w2
 jmp main
fine: !byte 7
next: !byte 0
${TEXT_ROW}`;

export const CHECKED = {
  late_loop: {
    seen: /Main loop: \d+ passes took longer than a frame, up to \d\.\d \(frame \d+\), first in frame \d+, \d+% of it in d2/,
    good: LOOP(` inc tick\n lda tick\n and #31\n bne w2\n${DELAY(10)}`) + "tick: !byte 0",
    bad: LOOP(` inc tick\n lda tick\n and #31\n bne w2\n${DELAY(17)}`) + "tick: !byte 0",
  },
  late_interrupt: {
    seen: /Interrupt irq .*: came late \d+ times, first in frame \d+, up to 2\.\d frames after the one before instead of 1\.0/,
    good: IRQ(" inc $0400", { main: `main: inc $fb\n bne main\n inc $fc\n lda $fc\n and #127\n bne main\n${DELAY(17)}\n jmp main` }),
    bad: IRQ(" inc $0400", { main: `main: inc $fb\n bne main\n inc $fc\n lda $fc\n and #127\n bne main\n sei\n${DELAY(17)}\n cli\n jmp main` }),
  },
  jitter: {
    seen: /\$D021 in line 10\d \(\S+ \(\$[0-9A-F]{4}\), \d+ frames\).*: written while the line is drawn, at a cycle that differs by up to \d+ \(\d+ pixels\) from frame to frame \(a tested routine without this: c64:\/\/gamedev\/techniques#stable-raster\)/,
    good: IRQ(` ldx #6\nd1: dex\n bne d1\n lda #2\n sta $d021\n lda #6\n ldx #100\nd2: dex\n bne d2\n sta $d020`, { line: 250 }),
    // The main program executes instructions of 2 to 7 cycles in loops of another length each time, so the interrupt comes at another cycle in each frame.
    bad: IRQ(` lda #2\n sta $d021\n ldx #100\nd2: dex\n bne d2\n lda #6\n sta $d021`, { line: 100, main: "main: inc $fb\n ldx $fb\nm1: inc $c100,x\n dex\n bne m1\n jmp main" }),
  },
  torn_sprite: {
    seen: /Sprite 0: mv\S* .* moves it sideways while the beam draws it, in \d+ frames/,
    good: LOOP(" inc $d000\n inc $d000", { setup: SPRITE }),
    bad: LOOP("mv: inc $d000\n inc $d000", { setup: SPRITE, line: 110 }),
  },
  uneven_sprite: {
    seen: /Sprite 0: moves 2 pixels per frame sideways, but not at all in \d+ single frames/,
    good: LOOP(" inc $d000\n inc $d000", { setup: SPRITE }),
    bad: LOOP(" inc tick\n lda tick\n and #31\n cmp #7\n beq w2\n cmp #18\n beq w2\n inc $d000\n inc $d000", { setup: SPRITE }) + "tick: !byte 0",
  },
  flicker: {
    seen: /Text: \S+ \(\$[0-9A-F]{4}\) erases \d+ characters, which are drawn again only after the beam has passed them, in \d+ frames/,
    good: LOOP(` ldx #15\n lda #$20\nc1: sta $0400,x\n dex\n bpl c1\n ldx #15\nc2: lda msg,x\n sta $0400,x\n dex\n bpl c2`, { setup: " lda #$1b\n sta $d011" }) + "msg: !scr \"score 0000 lives\"",
    bad: LOOP(` ldx #15\n lda #$20\nc1: sta $0400,x\n dex\n bpl c1\n${DELAY(6)}\n ldx #15\nc2: lda msg,x\n sta $0400,x\n dex\n bpl c2`, { setup: " lda #$1b\n sta $d011" }) + "msg: !scr \"score 0000 lives\"",
  },
  scroller: {
    seen: /Row 12: 1 pixel per frame, but 7 pixels back in \d+ frames .*\$D016 at set/,
    good: SCROLLER(""),
    bad: SCROLLER(DELAY(12)),
  },
  stray_store: {
    fault: /BRK\)? at work .*The instruction at work \(\$[0-9A-F]{4}\) had been overwritten by c1\+?\d* .*\(\$[0-9A-F]{2} -> \$00\)/,
    good: LOOP(` jsr work\n ldx #0\n lda #0\nc1: sta buffer,x\n inx\n cpx #8\n bne c1`) + "buffer: !fill 8,1\nwork: nop\n inc $fb\n rts",
    bad: LOOP(` jsr work\n lda tick\n bne w2\n ldx #0\n lda #$00\nc1: sta buffer,x\n inx\n cpx #9\n bne c1\n inc tick`) + "tick: !byte 0\nbuffer: !fill 8,1\nwork: nop\n inc $fb\n rts",
  },
  // The interrupt of the KERNAL clears $C0, the switch of the cassette motor, every time.
  kernal_zero_page: {
    seen: /\$C0 was changed by the ROM/,
    good: `*=$c000\nstart: lda #5\n sta $fb\nmain: ldx #0\nl1: inx\n bne l1\n lda $fb\n sta $0400\n lda #5\n sta $fb\n jmp main`,
    bad: `*=$c000\nstart: lda #5\n sta $c0\nmain: ldx #0\nl1: inx\n bne l1\n lda $c0\n sta $0400\n lda #5\n sta $c0\n jmp main`,
  },
  long_interrupt: {
    seen: /Interrupt irq .*: takes \d\.\d frames on average/,
    good: IRQ(" ldx #0\nd1: dex\n bne d1"),
    bad: IRQ(" ldy #20\nd2: ldx #0\nd1: dex\n bne d1\n dey\n bne d2"),
  },
  stack: {
    seen: /The stack grows/,
    good: LOOP(" lda #1\n pha\n pla"),
    bad: LOOP(" lda #1\n pha"),
  },
  crash: {
    fault: /BRK\)? at w1\+13/,
    good: LOOP(" inc $fb"),
    bad: LOOP(" inc $fb\n lda $fb\n cmp #40\n bne w2\n brk"),
  },
  out_of_tune: {
    seen: /Voice 1: frequency \$1910 \d+ times?, .*written at \S+ \(\$[0-9A-F]{4}\)\)\. That is \d+ cents below /,
    good: IRQ(PLAYER()) + PLAYER_DATA(),
    bad: IRQ(PLAYER()) + PLAYER_DATA(NOTES.map((note, index) => (index === 4 ? 0x1910 : note))),
  },
  no_volume: {
    seen: /Voice 1 is started, but the volume in \$D418 stays 0/,
    good: IRQ(PLAYER()) + PLAYER_DATA(),
    bad: IRQ(PLAYER({ volume: 0 })) + PLAYER_DATA(),
  },
  // The clean program starts three notes and sets the volume at the end of the same call, as many players do: nothing is lost.
  muted_start: {
    seen: /3 notes are started while the volume is 0, since /,
    good: IRQ(MUTED_START(1)),
    bad: IRQ(MUTED_START(20)),
  },
  gate_open: {
    seen: /Voice 1 plays \d+ notes, but its gate .* is opened once and never closed.*with sustain 0 the others are silent/,
    good: IRQ(PLAYER({ sustain: "$00" })) + PLAYER_DATA(),
    bad: IRQ(PLAYER({ sustain: "$00", gate: false })) + PLAYER_DATA(),
  },
  tempo: {
    seen: /The main program writes to the SID at intervals from \d\.\d to \d\.\d frames/,
    good: LOOP(" lda #15\n sta $d418\n sta $d401\n sta $d405\n lda #$11\n sta $d404"),
    bad: `*=$c000\nstart: sei\nmain: lda #15\n sta $d418\n sta $d401\n sta $d405\n lda #$11\n sta $d404\n inc tick\n lda tick\n and #15\n clc\n adc #10\n tax\nd1: ldy #0\nd2: dey\n bne d2\n dex\n bne d1\n jmp main\ntick: !byte 0`,
  },
};
