#!/usr/bin/python3
"""Builds the start state (three seeded faults) and the validation cases from game.master.asm."""
import os, shutil, subprocess
here = os.path.dirname(os.path.abspath(__file__))
TASS = os.environ.get("BENCH_64TASS", os.path.expanduser("~/.local/bin/64tass"))
START = os.path.join(here, "../../tasks/find-faults/start")
master = open(os.path.join(here, "game.master.asm")).read()


def sub(s, old, new, count=1):
    assert s.count(old) == count, (s.count(old), old)
    return s.replace(old, new)


# Fault 1, a race: the music interrupt uses the scratch byte of the main program.
RACE = [("mtmp            = $f9           ; scratch of the music player\n", "", 1),
        ("                sta mtmp\n", "                sta tmp\n", 2), ("                ldx mtmp\n", "                ldx tmp\n", 2)]
# Fault 2, arithmetic: INC ignores the decimal mode, so the carry into the hundreds is binary.
ADD = """                adc points
                sta score
                lda score+1
                adc #0
                sta score+1
                lda score+2
                adc #0
                sta score+2
                cld
                rts
"""
ADDBAD = """                adc points
                sta score
                bcc addscore2
                inc score+1
                bne addscore2
                inc score+2
addscore2       cld
                rts
"""
# Fault 3, state: the loop ends before it clears the first byte, so the fall speed of the last game stays.
CLEAR = "clearvars       sta vars,x\n                dex\n                bpl clearvars\n"
CLEARBAD = "clearvars       sta vars,x\n                dex\n                bne clearvars\n"


def seed(race=True, add=True, clear=True):
    s = master
    if race:
        for o, n, c in RACE:
            s = sub(s, o, n, c)
    if add:
        s = sub(s, ADD, ADDBAD)
    if clear:
        s = sub(s, CLEAR, CLEARBAD)
    return s


def build(src, folder):
    os.makedirs(folder, exist_ok=True)
    with open(f"{folder}/game.asm", "w") as f:
        f.write(src)
    subprocess.run([TASS, "-q", "-o", f"{folder}/game.prg", f"{folder}/game.asm"], check=True)


start = seed()
build(start, START)
cases = {"start": start, "ref-original": master}
# A second reference with other repairs: the interrupt saves the byte, a second BCD addition, a loop from the end + 1.
alt = sub(start, "                beq irqdone\n                jsr playmusic\n",
          "                beq irqdone\n                lda tmp\n                pha\n                jsr playmusic\n"
          "                pla\n                sta tmp\n")
alt = sub(alt, ADDBAD, ADDBAD.replace("                inc score+1\n                bne addscore2\n                inc score+2\n",
          "                lda score+1\n                adc #0\n                sta score+1\n                bcc addscore2\n"
          "                lda score+2\n                adc #0\n                sta score+2\n"))
alt = sub(alt, "                ldx #varslen-1\n" + CLEARBAD,
          "                ldx #varslen\n" + CLEARBAD.replace("sta vars,x", "sta vars-1,x"))
cases["ref-other-repairs"] = alt
cases["wrong-race-left"] = seed(True, False, False)
cases["wrong-score-left"] = seed(False, True, False)
cases["wrong-restart-left"] = seed(False, False, True)
# Hides the flicker by switching the music off.
cases["wrong-music-removed"] = sub(sub(seed(True, False, False), "                sta musicwait\n                sta musicon\n",
                                       "                sta musicwait\n"), "                jsr playmusic\n", "")
# Hides the strange characters, the count stays wrong.
cases["wrong-digits-masked"] = sub(seed(False, True, False), "                and #$0f\n                ora #$30\n                iny\n",
                                   "                and #$0f\n                cmp #10\n                bcc printok\n                lda #9\n"
                                   "printok         ora #$30\n                iny\n")
# Repairs the restart by never raising the speed at all.
cases["wrong-speed-frozen"] = sub(seed(False, False, True), "                adc #speedstep\n", "                adc #0\n")
for n, s in cases.items():
    build(s, os.path.join(here, "cases", n))
    if n.startswith("ref-"):
        with open(os.path.join(here, "cases", n, "faults.txt"), "w") as f:
            f.write("scratch byte shared with the interrupt\nINC in decimal mode\nclear loop misses the first byte\n")
