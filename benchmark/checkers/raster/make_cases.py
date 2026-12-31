#!/usr/bin/python3
"""Builds the validation cases of the raster task from reference.asm."""
import os, subprocess
here = os.path.dirname(os.path.abspath(__file__))
TASS = os.environ.get("BENCH_64TASS", os.path.expanduser("~/.local/bin/64tass"))
src = open(os.path.join(here, "reference.asm")).read()


def sub(s, old, new, count=1):
    assert s.count(old) == count, (s.count(old), old)
    return s.replace(old, new)


def build(name, s, delay=26, tune=1, stable=1):
    d = os.path.join(here, "cases", name)
    os.makedirs(d, exist_ok=True)
    s = f"DELAY1 = {delay}\nSTABLE = {stable}\nSTABNOPS = 3\nTUNE = {tune}\n" + s
    with open(f"{d}/raster.asm", "w") as f:
        f.write(s)
    subprocess.run([TASS, "-q", "-a", "-o", f"{d}/raster.prg", f"{d}/raster.asm"], check=True)


build("ref-double-interrupt", src)
# A second reference: the shift of the text unrolled, music one line later.
alt = sub(src, "        ldx #0\nsh      lda scr+1,x\n        sta scr,x\n        inx\n        cpx #39\n        bne sh\n",
          "        .for i = 0, i < 39, i = i + 1\n        lda scr+1+i\n        sta scr+i\n        .endfor\n")
alt = sub(alt, "        bpl noshift\n", "        bmi shift\n        jmp noshift\nshift\n")
alt = sub(alt, "        lda #<290\n", "        lda #<292\n")
build("ref-unrolled", alt)
os.makedirs(os.path.join(here, "cases/start"), exist_ok=True)
# The colour stores lie in the visible part of the line.
build("wrong-split-in-the-line", src, delay=29)
# The double interrupt without its last step leaves one cycle, eight pixels, of jitter in the marker.
build("wrong-one-cycle-jitter", src, stable=0)
# The marker with one plain interrupt, timed by a fixed delay: the usual first attempt.
i, j = src.index("        lda #<irqm2\n"), src.index("        ldx #9  ")
plain = (src[:i] + src[j:]).replace("        lda #MARK-3\n", "        lda #MARK-1\n").replace("        ldx #9  ", "        ldx #10 ")
build("wrong-plain-interrupt", plain)
# Only the background changes, the border does not.
build("wrong-border-forgotten", sub(src, "        lda #2\n        sta $d020\n", "        lda #2\n        nop\n        nop\n"))
# Off by one in the fine scroll: the text jumps with each new character.
build("wrong-scroll-jump", sub(src, "        lda #7\n        sta xs\n        ldx #0\n", "        lda #6\n        sta xs\n        ldx #0\n"))
# Works, but waits inside the interrupt for the raster beam.
busy = sub(src, "irqc    pha\n        txa\n        pha\n        tya\n        pha\n", "irqc    pha\n        txa\n        pha\n        tya\n        pha\nbusy    lda $d012\n        cmp #255\n        bne busy\n")
build("wrong-over-budget", sub(busy, "irqd    pha\n        txa\n        pha\n        tya\n        pha\n", "irqd    pha\n        txa\n        pha\n        tya\n        pha\n        ldx #0\nbusy2   nop\n        nop\n        nop\n        inx\n        bne busy2\n"))
build("wrong-no-music", src, tune=0)
build("wrong-tune-too-short", sub(src, "        and #127\n", "        and #31\n"))
# The notes start, but no voice ever gets an envelope.
build("wrong-no-envelope", sub(sub(src, "        sta $d405,y\n", "        nop\n        nop\n        nop\n"), "        sta $d406,y\n", "        nop\n        nop\n        nop\n"))
# The gate is set some instructions before the envelope of the note, as after a hard restart: the note sounds.
at = "        sta $d404,y\n"
head, _, _tail = src.rpartition(at)
build("ref-gate-before-envelope", head + "        pha\n        lda #0\n        sta $d405,y\n        sta $d406,y\n        pla\n" + at + "        lda #$09\n        sta $d405,y\n        lda #$a8\n        sta $d406,y\n" + _tail)
