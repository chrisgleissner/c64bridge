#!/usr/bin/python3
"""Builds the validation cases: ref-* must pass, start and wrong-* must fail."""
import os, struct
here = os.path.dirname(os.path.abspath(__file__))
T = b"GOOD MORNING, C64!"


def prg(line, load=0x0801):
    nxt = 0x0801 + 4 + len(line) + 1
    return struct.pack("<HHH", load, nxt, 10) + line + b"\0\0\0"


ML = bytes([0x9E]) + b"2061"  # 10 SYS2061
def ml(text, end=b"\x60"):
    code = bytes([0xA2, 0, 0xBD, 0x1B + len(end) - 1, 0x08, 0xF0, 6, 0x20, 0xD2, 0xFF, 0xE8, 0xD0, 0xF5]) + end + text + b"\0"
    return prg(ML) + code


cases = {
    "ref-basic": prg(b'\x99"' + T + b'"'),
    "ref-machine-code": ml(b"\r" + T + b"\r"),
    "start": None,
    "wrong-ascii-lower-case": prg(b'\x99"' + T.lower().replace(b"g", bytes([0x67])) + b'"'),
    "wrong-endless-loop": prg(b'\x99"' + T + b'":\x8910'),
    "wrong-text-typo": prg(b'\x99"' + T.replace(b",", b"") + b'"'),
    "wrong-load-address": prg(b'\x99"' + T + b'"', 0xC000),
    "wrong-no-return": ml(b"\r" + T + b"\r", b"\x4c\x1a\x08"),
}
for n, d in cases.items():
    os.makedirs(f"{here}/cases/{n}", exist_ok=True)
    if d:
        open(f"{here}/cases/{n}/greeting.prg", "wb").write(d)
