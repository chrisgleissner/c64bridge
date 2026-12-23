// Programs that a judge of a checked run once called faulty although they are correct, or passed although they are not
// (c64_program run_and_check). They run in the model of the C64 (test/helpers/c64Model.mjs) and most of them on VICE.

/** A raster interrupt of the program's own, as most programs set it up. */
const IRQ = (line = 251) => ` sei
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
 cli
`;
const WAIT = `frame0: lda tick
wf: cmp tick
 beq wf
`;

/**
 * Two rows scroll sideways: the interrupt sets the fine scroll and the characters from `pos`, and the main loop moves `pos`
 * once per frame with `move`. `pattern` gives the characters of the map from X, `rows` the place on the screen.
 */
export const scroller = ({ move, line = 251, pattern = " and #$1f\n ora #$20", data = "", fine = " and #7\n eor #7", column = " lsr\n lsr\n lsr" }) => `*=$c000
start: ldx #0
f: txa
${pattern}
 sta map,x
 inx
 bne f
 lda #0
 sta pos
${IRQ(line)}
main: ${WAIT}
 inc cnt
${move}
 jmp main
irq: lda #1
 sta $d019
 inc tick
 lda pos
${fine}
 ora #$c0
 sta $d016
 lda pos
${column}
 tax
 ldy #0
cp: lda map,x
 sta $0590,y
 sta $05b8,y
 inx
 iny
 cpy #40
 bne cp
 jmp $ea81
tick: !byte 0
pos: !byte 0
cnt: !byte 0
${data}
*=$c200
map: !fill 256, 0
`;
const FORWARD = (pixels) => ` lda pos\n clc\n adc #${pixels}\n sta pos`;
/** The characters of the place where the scroller was a picture ago. */
const LATE = " ldx old\n lda pos\n sta old\n txa\n lsr\n lsr\n lsr";
/** Two pixels to the left, and after 64 frames to the right. */
const TURNS = ` lda cnt
 and #$3f
 bne m1
 lda dir
 eor #1
 sta dir
m1: lda dir
 bne back
${FORWARD(2)}
 jmp main
back: lda pos
 sec
 sbc #2
 sta pos`;

/**
 * A lane at row 5 and one at row 16, each with its own fine scroll through a raster interrupt. `fits`: the fine scroll of a
 * picture belongs to the characters that were drawn below the one before; without it the lanes jump at every eighth pixel.
 */
export const lanes = ({ second = 3, fits = true, pattern = " asl\n eor #$15\n and #$1f\n ora #$20" } = {}) => `*=$c000
start: ldx #0
f: txa
${pattern}
 sta map,x
 inx
 bne f
${IRQ(60)}
main: ${WAIT}
 inc p1
 lda tick
 lsr
 bcs m
 lda p2
 sec
 sbc #${second}
 sta p2
m: jmp main
irq: lda #1
 sta $d019
 lda phase
 eor #1
 sta phase
 beq low
 lda ${fits ? "s1" : "p1"}
 and #7
 eor #7
 ora #$c0
 sta $d016
 lda #150
 sta $d012
 jmp $ea81
low: lda ${fits ? "s2" : "p2"}
 and #7
 eor #7
 ora #$c0
 sta $d016
 lda #60
 sta $d012
 lda #250
w: cmp $d012
 bne w
 lda p2
 sta s2
 lda p1
 sta s1
 lsr
 lsr
 lsr
 tax
 ldy #0
c1: lda map,x
 sta $0400+200,y
 inx
 iny
 cpy #40
 bne c1
 lda p2
 lsr
 lsr
 lsr
 tax
 ldy #0
c2: lda map,x
 sta $0400+640,y
 inx
 iny
 cpy #40
 bne c2
 inc tick
 jmp $ea81
phase: !byte 0
tick: !byte 0
p1: !byte 0
p2: !byte 0
s1: !byte 0
s2: !byte 0
*=$c200
map: !fill 256, 0
`;

/**
 * A road that scrolls down smoothly in rows 12 to 19: most rows are equal, every fourth has a mark in the middle. With
 * `late` the characters move a picture after the fine scroll has started again.
 */
export const road = ({ late = false } = {}) => `*=$c000
start: lda #0
 sta pos
 sta turn
${IRQ(251)}
main: jmp main
irq: lda #1
 sta $d019
 inc pos
 lda pos
 and #7
 ora #$18
 sta $d011
 and #7
 cmp #${late ? 1 : 0}
 bne done
 inc turn
 lda #<$05e0
 sta $fb
 lda #>$05e0
 sta $fc
 ldx #8
row: txa
 clc
 adc turn
 and #3
 beq mark
 ldy #39
l1: lda side,y
 sta ($fb),y
 dey
 bpl l1
 jmp next
mark: ldy #39
l2: lda middle,y
 sta ($fb),y
 dey
 bpl l2
next: lda $fb
 clc
 adc #40
 sta $fb
 bcc n2
 inc $fc
n2: dex
 bne row
done: jmp $ea81
pos: !byte 0
turn: !byte 0
side: !scr "##..##  ||                  ||  ##..## #"
middle: !scr "##..##  ||     <= == =>     ||  ##..## #"
`;

const NOTES = [0x1168, 0x1271, 0x1389, 0x14b2, 0x15ed, 0x173b, 0x189c, 0x1a13, 0x1ba0, 0x1d45, 0x1f02, 0x20da];
/** A tune on voices 1 and 2. `effect` plays on voice 3 now and then; `loop` calls the player without a clock. */
export const music = ({ notes = NOTES, effect = false, shared = false, loop = false } = {}) => `*=$c000
start: lda #15
 sta $d418
 ldx #14
v: lda #$09
 sta $d405,x
 lda #$a4
 sta $d406,x
 lda #8
 sta $d403,x
 txa
 sec
 sbc #7
 tax
 bpl v
 lda #0
 sta cnt
 sta note
${loop ? "" : IRQ(251)}
main: ${loop ? ` jsr play
 ldx rnd
d1: ldy #0
d2: iny
 bne d2
 dex
 bpl d1
 lda rnd
 adc #7
 and #31
 sta rnd
 jmp main
rnd: !byte 3` : `${WAIT}
 jmp main
irq: lda #1
 sta $d019
 inc tick
 jsr play
 jmp $ea81
tick: !byte 0`}
play: inc cnt
 lda cnt
 and #7
 bne hold
 inc note
 lda note
 and #15
 tax
 ldy tune,x
 lda lo,y
 sta $d400
 lda hi,y
 sta $d401
 lda #$41
 sta $d404
 lda tune+2,x
 tay
 lda lo,y
 sta $d407
 lda hi,y
 sta $d408
 lda #$11
 sta $d40b
${effect ? ` lda note
 and #7
 bne nofx
 lda #$00
 sta ${shared ? "$d407" : "$d40e"}
 lda #$20
 sta ${shared ? "$d408" : "$d40f"}
 lda #$21
 sta ${shared ? "$d40b" : "$d412"}
nofx:` : ""}
 rts
hold: cmp #6
 bne out
 lda #$40
 sta $d404
 lda #$10
 sta $d40b
 lda #$20
 sta $d412
out: rts
cnt: !byte 0
note: !byte 0
tune: !byte 0,4,7,4,5,9,0,5,7,11,2,7,4,7,0,4,7,4
lo: !byte ${notes.map((note) => note & 255).join(",")}
hi: !byte ${notes.map((note) => note >> 8).join(",")}
`;
const ONE_WRONG = NOTES.map((note, index) => (index === 4 ? 0x1550 : note));

/** A routine whose operands a loop replaces every second frame; the byte before it is data. */
const PATCH = `*=$c000
start:
${IRQ()}
main: ${WAIT}
 lda tick
 lsr
 and #1
 beq p0
 ldx #3
pa: lda setb-1,x
 sta patch-1,x
 dex
 bne pa
 jmp go
p0: ldx #3
pb: lda seta-1,x
 sta patch-1,x
 dex
 bne pb
go: jsr patch
 jmp main
irq: lda #1
 sta $d019
 inc tick
 jmp $ea81
tick: !byte 0
seta: inc $0428
setb: dec $0429
 !byte 0
patch: inc $0428
 rts
`;

/** A game that loads six times through $DD00 while nothing on the screen moves. The interrupt ends each load after three frames. */
const LOADER = `*=$c000
start: lda #0
 sta loads
${IRQ()}
main: ${WAIT}
 inc wait
 lda wait
 cmp #20
 bne main
 lda #0
 sta wait
 lda loads
 cmp #6
 beq main
 inc loads
 jsr load
 jmp main
load: lda #3
 sta send
 ldx #0
byte: bit busy
 bmi ready
 lda $dd00
 and #$40
 sta $0400,x
 inx
 jmp byte
ready: lda #0
 sta busy
 rts
irq: lda #1
 sta $d019
 inc tick
 lda send
 beq i2
 dec send
 bne i2
 lda #$80
 sta busy
i2: jmp $ea81
send: !byte 0
busy: !byte 0
wait: !byte 0
loads: !byte 0
tick: !byte 0
`;

/** Another screen every 25 frames, which takes three frames to build; before it nothing moves. */
const LEVELS = `*=$c000
start: ldy #0
${IRQ()}
main: ${WAIT}
 inc wait
 lda wait
 cmp #25
 bne main
 lda #0
 sta wait
 inc level
 ldx #0
b: ldy #20
b2: dey
 bne b2
 txa
 eor level
 sta $0400,x
 sta $0500,x
 sta $0600,x
 inx
 bne b
 ldx #20
c: ldy #0
c2: dey
 bne c2
 dex
 bne c
 jmp main
irq: lda #1
 sta $d019
 inc tick
 jmp $ea81
wait: !byte 0
level: !byte 0
tick: !byte 0
`;

/** KERNAL and BASIC off, interrupts through $FFFE. Frame 40 comes to `event`; `entry` is what the handler does first. */
const NO_KERNAL = (event, { entry = "", data = "" } = {}) => `*=$c000
start: sei
 lda #$35
 sta $01
 lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #1
 sta $d01a
 lda #$fa
 sta $d012
 lda #$1b
 sta $d011
 asl $d019
 cli
main: lda ticks
m1: cmp ticks
 beq m1
 lda ticks
 cmp #40
 bne main
${event}
irq: pha
${entry}
 asl $d019
 inc ticks
 pla
nmi: rti
ticks: !byte 0
${data}
`;

/** Tests the B flag of the status on the stack, as a program with calls through BRK does. */
const B_TEST = ` txa
 pha
 tsx
 lda $0103,x
 and #$10
 beq hardware
 inc calls
 pla
 tax
 pla
 rti
hardware: pla
 tax`;

/** A figure that walks 2 pixels per frame and rests one frame of `step`; its last position is one frame long. */
const walker = (step) => `*=$c000
start: lda #$80
 sta $07f8
 lda #$ff
 ldx #62
s: sta $2000,x
 dex
 bpl s
 lda #1
 sta $d015
 lda #60
 sta $d000
 sta $d001
 lda #$1b
 sta $d011
main: lda #251
w: cmp $d012
 bne w
 inc n
 lda n
 cmp #${step}
 bne go
 lda #0
 sta n
 beq w2
go: inc $d000
 inc $d000
w2: lda $d012
 cmp #251
 beq w2
 jmp main
n: !byte 0
`;

/** What is right, and was called faulty by the first judges or could be by the next ones. */
export const RIGHT = {
  "a scroller that turns round": scroller({ move: TURNS, data: "dir: !byte 0" }),
  "a scroller of four pixels per frame": scroller({ move: FORWARD(4) }),
  "a scroller of a whole character per frame": scroller({ move: FORWARD(8) }),
  "a scroller of two and three pixels in turn": scroller({ move: ` lda cnt\n lsr\n${FORWARD(2).replace(" clc\n adc #2", " adc #2").replace(" lda pos", " lda pos")}` }),
  "a scroller that rests a frame now and then": scroller({ move: ` lda cnt\n and #15\n beq m2\n${FORWARD(3)}\nm2:` }),
  "a scroller that gets faster and slower": scroller({ move: ` ldx cnt\n lda speed,x\n clc\n adc pos\n sta pos`, data: `speed: !byte ${Array.from({ length: 256 }, (_, frame) => Math.round(3 * Math.sin(frame / 12)) & 255).join(",")}` }),
  "a scroller by whole characters": scroller({ move: ` lda cnt\n and #3\n bne m2\n${FORWARD(8)}\nm2:`, fine: " lda #0" }),
  "a brick pattern that scrolls to the right": scroller({ move: ` lda pos\n sec\n sbc #1\n sta pos`, pattern: " and #1\n tay\n lda bricks,y", data: "bricks: !byte $23, $2d" }),
  "a text that shakes": scroller({ move: " lda cnt\n and #7\n sta pos", column: " lda #0" }),
  "lanes of one and three pixels in both directions": lanes(),
  "lanes of one and two pixels in both directions": lanes({ second: 2 }),
  "lanes with a row of equal cars": lanes({ second: 2, pattern: " and #3\n tay\n lda car,y", data: "" }).replace("tick: !byte 0", "tick: !byte 0\ncar: !byte $20, $3c, $3d, $3e"),
  "a road of equal rows that scrolls down": road(),
  "a tune with an effect on its own voice": music({ effect: true }),
  "a tune with an effect that borrows a voice": music({ effect: true, shared: true }),
  "a loop that patches a routine": PATCH,
  "a loader that polls the drive": LOADER,
  "another screen now and then": LEVELS,
  "a figure that rests after each character": walker(9),
  "a figure that rests in every sixteenth frame": walker(16),
  "calls through BRK": NO_KERNAL(" brk\n nop\n jmp main", { entry: B_TEST, data: "calls: !byte 0" }),
  "tasks that change with BRK": NO_KERNAL(" brk\n nop\n jmp main", { entry: " txa\n pha\n tsx\n stx sp\n ldx sp\n txs\n pla\n tax", data: "sp: !byte 0" }),
};

/** Fills a page with the display off, `rounds` times or for ever (0), before the main loop begins. */
export const START_UP = (rounds, { body = "" } = {}) => `*=$c000
start: lda #$0b
 sta $d011
 ldy #0
 lda #${rounds}
 sta left
 ldx #0
b: lda $2000,x
 eor #$5a
 sta $2000,x
 inx
 bne b
 iny
 bne b
${body}
 lda left
 beq b
 dec left
 bne b
 lda #$1b
 sta $d011
main: lda #251
w: cmp $d012
 bne w
 inc $0400
w2: cmp $d012
 beq w2
 jmp main
left: !byte 0
`;

/** A line of text below an empty one is erased and drawn again at a time that drifts, so the beam meets both. */
export const ERASED = `*=$c000
start: lda #$1b
 sta $d011
 ldx #39
b: lda #$20
 sta $0400,x
 dex
 bpl b
main: ldx #39
 lda #$20
c: sta $0428,x
 dex
 bpl c
 ldx #39
d: lda text,x
 sta $0428,x
 dex
 bpl d
 ldx #0
e: inx
 bne e
 inc $fb
 jmp main
text: !scr "score 001200   lives 3   level 7 bonus 9"
`;

/** What is wrong, with the text that must name it, and was passed without a word. */
export const WRONG = {
  "lanes that move the characters from the old position": {
    source: lanes({ fits: false }),
    named: /^The scroller jumps: it moves 1 pixel per frame, but in \d+ frames from row 5 on 7 pixels .*\$D016 at .*\) and the characters \(at c1\+3 \(\$C0[0-9A-F]{2}\)\) belong to different positions/m,
  },
  "a road whose rows move a picture late": {
    source: road({ late: true }),
    named: /^The scroller jumps: it moves 1 pixel per frame, but in \d+ frames from row 1[23] on 7 pixels .*\$D011 at .*\) and the characters/m,
  },
  ...Object.fromEntries([1, 2, 3, 4].map((pixels) => [`a scroller of ${pixels} pixels whose characters come a picture late`, {
    source: scroller({ move: FORWARD(pixels), column: LATE, data: "old: !byte 0" }),
    named: new RegExp(`^The scroller jumps: it moves ${pixels} pixels? per frame, but in \\d+ frames from row 10 on ${8 - pixels} pixels`, "m"),
  }])),
  "a scroller that is copied under the beam": {
    source: scroller({ move: FORWARD(2), line: 122 }),
    named: /^The scroller is torn: in \d+ frames the beam reads rows? 10.* while cp\+\d \(\$C0[0-9A-F]{2}\) copies the characters \(line 131, first in frame \d+\)/m,
  },
  "one wrong note that the tune plays all the time": {
    source: music({ notes: ONE_WRONG }), frames: 300,
    named: /^Voice 1 is out of tune: frequency \$1550 is 4\d cents below E-4, \d+ times on voice 1, 2, .*written at play\+\d+/m,
  },
  "a BRK that the interrupt handler takes for an interrupt": {
    source: NO_KERNAL("bad: ldx #3\n stx $d021\n brk\n brk\n brk\n jmp bad"),
    summary: /^The program crashed with BRK in frame 39: 1 fault\.$/,
    named: /^(?!.*JAM).*BRK.* bad\+5 \(\$C0[0-9A-F]{2}\).* The interrupt handler irq \(\$C0[0-9A-F]{2}\) took it for an interrupt, because it does not test the B flag\.$/,
  },
  "a wait for a raster line that does not exist": {
    source: `*=$c000\nstart: sei\n lda #$1b\n sta $d011\n lda #0\n sta n\nmain: bit $d011\n bpl main\n lda $d012\n cmp #$40\n bne main\nw2: bit $d011\n bmi w2\n inc n\n jmp main\nn: !byte 0`,
    named: /^The program stands still: since frame \d its main program waits at main \(\$C0[0-9A-F]{2}\) for the raster beam, and no line lets it go on\. PAL has lines 0 to 311\.$/m,
  },
  "a raster line that an interrupt hides": {
    source: `*=$c000\nstart: sei\n lda #<irq\n sta $0314\n lda #>irq\n sta $0315\n lda #$1b\n sta $d011\n cli\nmain: lda #251\nw: cmp $d012\n bne w\n inc $0400\nw2: cmp $d012\n beq w2\n jmp main\nirq: ldx #100\nd: dex\n bne d\n jmp $ea31`,
    named: /^The main loop misses raster line 251 \d+ times, first in frame \d+, and comes a frame later: the interrupt at irq \(\$C0[0-9A-F]{2}\) runs while the wait at w \(\$C0[0-9A-F]{2}\) should see the line\. Its own work is not the cause: wait for a range of lines\.$/m,
  },
};

/** A tune without a clock: the notes come at uneven times, but effects would as well. */
export const NO_CLOCK = music({ loop: true });
