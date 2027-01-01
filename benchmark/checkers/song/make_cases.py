#!/usr/bin/python3
"""Writes the validation songs: two good players of different design and songs that miss one demand each."""
import os, random, subprocess
here = os.path.dirname(os.path.abspath(__file__))
TASS = os.environ.get("BENCH_64TASS", os.path.expanduser("~/.local/bin/64tass"))
HOLD, REST = 255, 0
CHORD = {"Am": (57, 60, 64), "F": (53, 57, 60), "C": (48, 52, 55), "G": (55, 59, 62), "E": (52, 56, 59), "Dm": (50, 53, 57)}
SECTIONS = {"A": "Am F C G Am F G E".split(), "B": "Dm Am E Am Dm G C E".split(), "C": "F G Am Am F G E E".split()}
SCALE = [69, 71, 72, 74, 76, 77, 79, 81, 83, 84]


def bar(chord, section, rnd):
    notes = CHORD[chord]
    rhythm = {"A": (0, 4, 6, 8, 12), "B": (0, 3, 6, 10, 12, 14), "C": (0, 2, 4, 8, 10)}[section]
    melody, bass, drum = [HOLD] * 16, [HOLD] * 16, [HOLD] * 16
    for s in rhythm:
        melody[s] = rnd.choice([n + 12 for n in notes]) if s % 4 == 0 else rnd.choice(SCALE)
    for s in {"A": range(0, 16, 4), "B": range(0, 16, 2), "C": (0, 6, 8, 14)}[section]:
        bass[s] = notes[0] - 12 if s % 8 < 4 else notes[2] - 12
    for s in range(0, 16, 2):
        drum[s] = 1 if s % 8 == 0 else 2 if s % 8 == 4 else 3
    return melody, bass, drum


def song(order, seed=7):
    rnd = random.Random(seed)
    made = {n: [bar(c, n, rnd) for c in SECTIONS[n]] for n in SECTIONS}
    voices = [[], [], []]
    for name in order:
        for b in made[name]:
            for k in range(3):
                voices[k] += b[k]
    return voices


def table(name, data):
    return name + "\n" + "".join("        .byte " + ",".join(map(str, data[i:i + 16])) + "\n" for i in range(0, len(data), 16))


def freqs():
    f = [round(440 * 2 ** ((n - 69) / 12) * 16777216 / 985248) for n in range(96)]
    return table("flo", [x & 255 for x in f]) + table("fhi", [x >> 8 for x in f])


def player(voices, design, speed=6, envelope=("$09,$a8", "$08,$a9", "$08,$00"), at_end="loop", stay=False):
    """design 'raster': once per frame, `speed` frames a step, drums in voice 3. design 'cia': own timer, four ticks a step,
    voice 3 plays chords as arpeggios."""
    steps = len(voices[0])
    ticks = speed if design == "raster" else 4
    if design == "cia":
        third = []
        for i in range(steps):
            root = next((voices[1][j] for j in range(i - i % 16, i - i % 16 + 1) if voices[1][j] not in (HOLD, REST)), 45)
            third.append(root + 24 if i % 8 == 0 else HOLD)
        voices = [voices[0], voices[1], third]
    ad = [e.split(",") for e in envelope]
    init = "".join(f"        lda #{ad[k][0]}\n        sta $d405+{7 * k}\n        lda #{ad[k][1]}\n        sta $d406+{7 * k}\n"
                   f"        lda #$08\n        sta $d403+{7 * k}\n" for k in range(3))
    if design == "raster":
        setup = """        lda #$7f
        sta $dc0d
        lda $dc0d
        lda #$1b
        sta $d011
        lda #100
        sta $d012
        lda #1
        sta $d01a
"""
        leave = "        asl $d019\n        pla\n        tay\n        pla\n        tax\n        pla\n        rti\n"
        third = """        cmp #2
        beq snare
        bcs hat
        lda #$00
        sta $d40e
        lda #$08
        sta $d40f
        sta kick
        lda #$11
        bne drum
snare   lda #$30
        sta $d40f
        lda #$81
        bne drum
hat     lda #$f0
        sta $d40f
        lda #$81
drum    sta $d412
        sta ctrl3
        rts
"""
        # The kick drum is a falling triangle tone.
        effect = """        lda ctrl3
        cmp #$11
        bne nokick
        lda kick
        sec
        sbc #1
        sta kick
        sta $d40f
nokick
"""
        wave3 = 0x80
    else:
        setup = """        lda #<29556
        sta $dc04
        lda #>29556
        sta $dc05
        lda #$11
        sta $dc0e
"""
        leave = "        jmp $ea31\n"
        third = """        sta chord
        lda #$21
        sta ctrl3
        sta $d412
        rts
"""
        effect = """        ldx tick
        lda chord
        clc
        adc arp,x
        tay
        lda flo,y
        sta $d40e
        lda fhi,y
        sta $d40f
"""
        wave3 = 0x20
    stop = {"loop": "        lda #0\n        sta step\n        sta step+1\n        jsr pointers\n", "stop": "        lda #1\n        sta done\n",
            "release": "        lda #1\n        sta done\n        lda #$40\n        sta $d404\n        sta $d40b\n        sta $d412\n"}[at_end]
    src = f"""*=$0801
        .word nextl, 10
        .byte $9e
        .text "2061", 0
nextl   .word 0
        sei
        ldx #24
        lda #0
clr     sta $d400,x
        dex
        bpl clr
{init}        lda #15
        sta $d418
        lda #0
        sta step
        sta step+1
        sta tick
        sta done
        sta chord
        jsr pointers
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
{setup}        cli
        {"jmp *" if stay else "rts"}
irq     lda done
        bne out
        jsr play
out
{leave}
pointers
        .for k = 0, k < 3, k += 1
        lda #<(v0+k*{steps})
        sta $fa+k*2-1
        lda #>(v0+k*{steps})
        sta $fa+k*2
        .next
        rts
play    lda tick
        bne running
        ldy #0
        lda ($f9),y
        cmp #{HOLD}
        beq n1
        jsr voice1
n1      ldy #0
        lda ($fb),y
        cmp #{HOLD}
        beq n2
        jsr voice2
n2      ldy #0
        lda ($fd),y
        cmp #{HOLD}
        beq running
        cmp #{REST}
        beq running
        jsr voice3
running
{effect}        inc tick
        lda tick
        cmp #{ticks - 1}
        beq release
        cmp #{ticks}
        bne done1
        lda #0
        sta tick
        inc $f9
        bne *+4
        inc $fa
        inc $fb
        bne *+4
        inc $fc
        inc $fd
        bne *+4
        inc $fe
        inc step
        bne *+5
        inc step+1
        lda step
        cmp #<{steps}
        bne done1
        lda step+1
        cmp #>{steps}
        bne done1
{stop}done1   rts
release ldy #1
        lda ($f9),y
        cmp #{HOLD}
        beq r1
        lda #$40
        sta $d404
r1      lda ($fb),y
        cmp #{HOLD}
        beq r2
        lda #$40
        sta $d40b
r2      lda ($fd),y
        cmp #{HOLD}
        beq r3
        lda #{wave3}
        sta $d412
r3      rts
voice1  cmp #{REST}
        beq r3
        tax
        lda flo,x
        sta $d400
        lda fhi,x
        sta $d401
        lda #$41
        sta $d404
        rts
voice2  cmp #{REST}
        beq r3
        tax
        lda flo,x
        sta $d407
        lda fhi,x
        sta $d408
        lda #$41
        sta $d40b
        rts
voice3
{third}step    .word 0
tick    .byte 0
done    .byte 0
chord   .byte 0
ctrl3   .byte 0
kick    .byte 0
arp     .byte 0,3,7,12
{freqs()}{table("v0", voices[0] + [REST])[:-1]}
"""
    # The three voice tables lie one after the other, each `steps` long.
    src = src[:src.index("\nv0\n")] + "\n" + table("v0", voices[0] + voices[1] + voices[2] + [HOLD, HOLD])
    open("/tmp/song.asm", "w").write(src)
    subprocess.run([TASS, "-q", "-a", "-o", "/tmp/song.prg", "/tmp/song.asm"], check=True)
    return open("/tmp/song.prg", "rb").read()


def write(name, prg=None):
    folder = os.path.join(here, "cases", name)
    os.makedirs(folder, exist_ok=True)
    if prg:
        open(os.path.join(folder, "song.prg"), "wb").write(prg)


def main():
    os.makedirs(os.path.join(here, "../../tasks/song/start"), exist_ok=True)
    good = song("ABC")
    write("start")
    write("ref-raster-drums", player(good, "raster"))
    write("ref-timer-arpeggio", player(song("ABCA", 11), "cia", envelope=("$09,$a8", "$08,$a9", "$00,$f0")))
    write("wrong-loop-of-15-seconds", player(song("A"), "raster"))
    write("wrong-ends-after-31-seconds", player(song("AB"), "raster", at_end="release"))
    write("wrong-two-voices", player([good[0], [REST] * len(good[0]), good[2]], "raster"))
    write("wrong-silent-envelope", player(good, "raster", envelope=("$09,$a8", "$00,$00", "$08,$00")))
    write("wrong-tempo", player(good, "raster", speed=7))
    out = [[n + 1 if n not in (HOLD, REST) else n for n in v] for v in good[:2]] + [good[2]]
    write("wrong-key", player(out, "raster"))
    rnd = random.Random(3)
    one = song("A")
    same = [(v[:16]) * 24 for v in one]
    for i in range(24):
        same[0][i * 16 + 6] = rnd.choice(SCALE)
    write("wrong-one-section", player(same, "raster"))
    write("wrong-stuck-gate", player(good, "raster", at_end="stop"))
    write("wrong-basic-does-not-return", player(good, "raster", stay=True))


if __name__ == "__main__":
    main()
