#!/usr/bin/python3
"""Builds the program of the trainer task and the validation cases. Patches keep the length of the code, as a trainer does."""
import os, re, subprocess
here = os.path.dirname(os.path.abspath(__file__))
TASS = os.environ.get("BENCH_64TASS", os.path.expanduser("~/.local/bin/64tass"))
src = open(os.path.join(here, "cavern.asm")).read()
KEY = 0x5A


def sub(s, old, new):
    assert s.count(old) == 1, (s.count(old), old)
    return s.replace(old, new)


def build(s):
    open("/tmp/cavern-build.asm", "w").write(s)
    subprocess.run([TASS, "-q", "-a", "-l", "/tmp/cavern-build.lbl", "-o", "/tmp/cavern-build.prg", "/tmp/cavern-build.asm"], check=True)
    d = bytearray(open("/tmp/cavern-build.prg", "rb").read())
    packed = int(re.search(r"^packed\s*=\s*\$(\w+)", open("/tmp/cavern-build.lbl").read(), re.M).group(1), 16)
    for i in range(packed - 0x0801 + 2, len(d)):
        d[i] ^= KEY
    return bytes(d)


def write(folder, prg, note=None):
    os.makedirs(folder, exist_ok=True)
    open(os.path.join(folder, "trained.prg" if note is not None else "cavern.prg"), "wb").write(prg)
    if note:
        open(os.path.join(folder, "lives.txt"), "w").write(note + "\n")


original = build(src)
write(os.path.join(here, "../../tasks/trainer/start"), original)
C = lambda n: os.path.join(here, "cases", n)
write(C("start"), original)
write(C("start-renamed"), original, "$7E3A")
ROCK, AIR = "        dec lives\n        beq over\n", "        sec\n        sbc #1\n        sta lives\n"
both = sub(sub(src, ROCK, "        lda lives\n        beq over\n"), AIR, "        sec\n        sbc #0\n        sta lives\n")
write(C("ref-both-places"), build(both), "$7E3A")
# Second reference: a new life count at the start of each life, by a detour through the unused end of the program.
detour = sub(src, "setup   lda #172\n", "setup   jsr more\n").replace("bodyend\n", "more    lda #3\n        sta lives\n        lda #172\n        rts\nbodyend\n")
detour = sub(sub(detour, ROCK, "        dec lives\n        nop\n        nop\n"), "        bne alive\nover    jsr", "        jmp alive\nover    jsr")
write(C("ref-refill-each-life"), build(detour), "7e3a")
write(C("wrong-only-the-rock"), build(sub(src, ROCK, "        lda lives\n        beq over\n")), "$7E3A")
write(C("wrong-nine-lives"), build(sub(src, "        ldy #3\n", "        ldy #9\n")), "$7E3A")
write(C("wrong-invulnerable"), build(sub(both, "hyes    sec\n", "hyes    clc\n")), "$7E3A")
# The patch hits the stored bytes without the exclusive-or of the loader.
bad = bytearray(original)
i = bytes(b ^ KEY for b in original).index(b"\xce\x3a\x7e")
bad[i:i + 3] = b"\xea\xea\xea"
write(C("wrong-patch-not-encoded"), bytes(bad), "$7E3A")
write(C("wrong-address-of-the-display"), build(both), "$041A")
