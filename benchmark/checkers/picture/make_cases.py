#!/usr/bin/python3
"""Draws the picture of the task and builds the validation cases: converters of several kinds, good and naive."""
import itertools, os, subprocess, sys
import numpy as np
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
from metric import error, lab, linear
TASS = os.environ.get("BENCH_64TASS", os.path.expanduser("~/.local/bin/64tass"))
# VICE 3.10 default PAL palette, as the binary monitor reports it.
PAL = np.array([(0, 0, 0), (255, 255, 255), (175, 60, 88), (126, 243, 214), (170, 64, 245), (98, 213, 50), (44, 61, 236), (255, 255, 70),
                (183, 99, 30), (119, 83, 0), (238, 123, 149), (98, 98, 98), (148, 148, 148), (183, 255, 134), (115, 133, 255), (205, 205, 205)])
PALLIN = linear(PAL)


def scene():
    """Balloons over a meadow, drawn from formulas only."""
    y, x = np.mgrid[0:200, 0:320].astype(float)
    img = np.zeros((200, 320, 3))

    def paint(mask, colour):
        img[mask] = np.broadcast_to(colour, img.shape)[mask]

    def ramp(t, *stops):
        t = np.clip(t, 0, 1)
        return np.stack([np.interp(t, np.linspace(0, 1, len(stops)), [s[i] for s in stops]) for i in range(3)], -1)

    paint(y < 200, ramp(y / 150, (30, 40, 170), (110, 130, 250), (130, 235, 225), (240, 250, 255)))
    ridge = 148 - 14 * np.sin(x / 47) - 6 * np.sin(x / 13 + 2)
    paint(y >= ridge, ramp((y - ridge) / 30, (95, 100, 120), (150, 150, 150), (90, 90, 90)))
    land = 165 - 8 * np.sin(x / 61 + 1)
    paint(y >= land, ramp((y - land) / 35, (190, 255, 135), (95, 205, 50), (20, 70, 20)))

    def balloon(cx, cy, r, dark, base, light):
        paint((np.abs(x - cx) < 1) & (y > cy + r) & (y < cy + r * 1.7), (60, 40, 20))
        paint((np.abs(x - cx) < r * 0.22) & (y >= cy + r * 1.6) & (y < cy + r * 2.0), ramp((x - cx) / (r * 0.44) + 0.5, (195, 120, 40), (90, 55, 5)))
        inside = ((x - cx) / r) ** 2 + ((y - cy) / (r * 1.15)) ** 2 < 1
        q = np.hypot(x - cx + r * 0.4, y - cy + r * 0.45) / (r * 1.6)
        paint(inside, ramp(q, (255, 255, 250), light, base, dark))

    balloon(46, 52, 34, (50, 0, 10), (180, 55, 80), (240, 125, 150))
    balloon(127, 80, 26, (110, 70, 0), (240, 225, 40), (255, 255, 130))
    balloon(190, 38, 29, (45, 0, 80), (170, 65, 240), (205, 160, 255))
    balloon(268, 66, 37, (10, 50, 10), (70, 180, 45), (185, 255, 135))
    balloon(92, 122, 19, (60, 30, 0), (195, 100, 30), (250, 180, 90))
    balloon(218, 114, 22, (5, 5, 40), (45, 60, 225), (120, 135, 255))
    paint(np.hypot(x - 300, y - 14) < 11, ramp(np.hypot(x - 300, y - 14) / 11, (255, 255, 240), (255, 250, 70), (240, 180, 40)))
    return np.clip(np.round(img), 0, 255).astype(np.uint8)


def bayer(n=4):
    m = np.zeros((1, 1))
    while m.shape[0] < n:
        m = np.block([[4 * m, 4 * m + 2], [4 * m + 3, 4 * m + 1]])
    return (m + 0.5) / m.size - 0.5


def distances(px, pal):
    """Squared CIELAB distance of sRGB pixels (..., 3) to the palette colours (16, 3)."""
    return ((lab(linear(px))[..., None, :] - lab(linear(pal))) ** 2).sum(-1)


def convert(rgb, mode, per_cell=True, dither=0.0):
    """mode 'multi' (160x200, background and three colours per cell) or 'hires' (two colours per cell)."""
    step = 2 if mode == "multi" else 1
    img = rgb.astype(float).reshape(200, 320 // step, step, 3).mean(2)
    img = np.clip(img + dither * np.tile(bayer(), (50, 80 // step))[..., None], 0, 255)
    d = distances(img, PAL.astype(float))                       # 200 x W x 16
    cw, free = 8 // step, 3 if mode == "multi" else 2
    cells = d.reshape(25, 8, 40, cw, 16).transpose(0, 2, 1, 3, 4).reshape(25, 40, -1, 16)
    combos = np.array(list(itertools.combinations(range(16), free)))
    totals = d.reshape(-1, 16)
    bg = int(np.bincount(totals.argmin(1), minlength=16).argmax()) if mode == "multi" else None

    def cost(c, back):
        sets = combos if back is None else np.column_stack([combos, np.full(len(combos), back)])
        return sets, c[:, sets].min(2).sum(0)

    if per_cell and mode == "multi":
        bg = min(range(16), key=lambda b: sum(cost(cells[r, c], b)[1].min() for r in range(0, 25, 3) for c in range(0, 40, 3)))
    if not per_cell:
        sample = totals[::7]
        sets, k = cost(sample, bg)
        fixed = sets[k.argmin()]
    bitmap, screen, colour = bytearray(8000), bytearray(1000), bytearray(1000)
    for r in range(25):
        for c in range(40):
            if per_cell:
                sets, k = cost(cells[r, c], bg)
                chosen = sets[k.argmin()]
            else:
                chosen = fixed
            idx = cells[r, c][:, chosen].argmin(1).reshape(8, cw)
            i = r * 40 + c
            if mode == "multi":
                # bit pairs: 00 background, 01 screen high, 10 screen low, 11 colour RAM
                screen[i], colour[i] = chosen[0] << 4 | chosen[1], chosen[2]
                code = np.array([1, 2, 3, 0])[idx]
            else:
                screen[i] = chosen[1] << 4 | chosen[0]
                code = idx
            for line in range(8):
                bitmap[i * 8 + line] = sum(int(code[line, p]) << (8 - step - p * step) for p in range(cw))
    return bytes(bitmap), bytes(screen), bytes(colour), bg or 0


def viewer(mode, bitmap, screen, colour, bg):
    for name, data in (("bm", bitmap), ("sc", screen), ("co", colour)):
        open(f"/tmp/pic-{name}.bin", "wb").write(data)
    d016 = 0xD8 if mode == "multi" else 0xC8
    open("/tmp/pic.asm", "w").write(f"""*=$0801
        .word nextl, 10
        .byte $9e
        .text "2061", 0
nextl   .word 0
        ldx #0
loop    .for p = 0, p < 4, p += 1
        lda scr+p*250,x
        sta $0400+p*250,x
        lda col+p*250,x
        sta $d800+p*250,x
        .next
        inx
        cpx #250
        bne loop
        lda #{bg}
        sta $d021
        lda #0
        sta $d020
        lda #$3b
        sta $d011
        lda #${d016:02x}
        sta $d016
        lda #$18
        sta $d018
        jmp *
*=$2000
        .binary "/tmp/pic-bm.bin"
scr     .binary "/tmp/pic-sc.bin"
col     .binary "/tmp/pic-co.bin"
""")
    subprocess.run([TASS, "-q", "-a", "-o", "/tmp/pic.prg", "/tmp/pic.asm"], check=True)
    return open("/tmp/pic.prg", "rb").read()


def shown(mode, bitmap, screen, colour, bg):
    out = np.zeros((200, 320), int)
    for i in range(1000):
        r, c = divmod(i, 40)
        for line in range(8):
            b = bitmap[i * 8 + line]
            for x in range(8):
                if mode == "multi":
                    v = b >> (6 - (x & 6)) & 3
                    out[r * 8 + line, c * 8 + x] = (bg, screen[i] >> 4, screen[i] & 15, colour[i] & 15)[v]
                else:
                    out[r * 8 + line, c * 8 + x] = screen[i] >> 4 if b >> (7 - x) & 1 else screen[i] & 15
    return out


def write(folder, prg=None):
    os.makedirs(folder, exist_ok=True)
    if prg:
        open(os.path.join(folder, "picture.prg"), "wb").write(prg)


def main():
    rgb = scene()
    start = os.path.join(here, "../../tasks/picture/start")
    os.makedirs(start, exist_ok=True)
    Image.fromarray(rgb).save(os.path.join(start, "scene.png"))
    C = lambda n: os.path.join(here, "cases", n)
    write(C("start"))
    ref = linear(rgb)
    for name, mode, kw, img in (
            ("ref-multicolour-dithered", "multi", dict(dither=40.0), rgb),
            ("ref-hires-per-cell", "hires", dict(), rgb),
            ("ref-hires-dithered", "hires", dict(dither=40.0), rgb),
            ("ref-multicolour-plain", "multi", dict(), rgb),
            ("wrong-global-multicolour", "multi", dict(per_cell=False), rgb),
            ("wrong-global-multicolour-dithered", "multi", dict(per_cell=False, dither=64.0), rgb),
            ("wrong-global-hires-dithered", "hires", dict(per_cell=False, dither=64.0), rgb),
            ("wrong-upside-down", "multi", dict(), rgb[::-1])):
        data = convert(img, mode, **kw)
        print(f"  {name}: computed error {error(ref, PALLIN[shown(mode, *data)]):.2f}")
        write(C(name), viewer(mode, *data))
    write(C("wrong-black-screen"), viewer("hires", bytes(8000), bytes(1000), bytes(1000), 0))


if __name__ == "__main__":
    main()
